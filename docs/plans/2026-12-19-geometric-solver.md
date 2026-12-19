---
status: active
created: 2026-12-19
branch: feat/geo-solver (one branch per phase, named in the Log)
tier: strict
---

# Own geometric solver on pyroomacoustics 0.11

## Context

The last production run on compas_acoustics (job `372724bd`, "Ray-tracing simulation 5", 52 sources x 2
listeners, first-order Ambisonics, 40,000 rays, image sources to order 2, 2,344 walls, about 17,400 m3) took
31,759 s (8.8 h) and returned 50 silent responses out of 104. What the run showed:

| Finding | Evidence |
| --- | --- |
| Ray tracing is 82 % of the CPU time, image sources 15 % | per-part stage times in the cpu worker log |
| libroom 0.10.1 tests every wall at every bounce | `room.cpp`, linear scan |
| Every part with a silent pair was traced two to three times | `backend/services/compas_acoustics_engine.py`, `_without_silent_pairs` (code reading; the log does not count passes) |
| Sources were traced, never listeners | `reference_settings` forces `reciprocity: False` for ambisonic output |
| Parts are balanced by count, not cost: first part done at 3.4 h, last at 8.8 h | worker log |
| The model check found every pair in one air volume (0 `no_acoustic_path` errors), yet 50 pairs came out silent | preflight log line `45ccbcad`, results file |
| Direct sound blocked on 90 of 104 pairs; without diffraction their first arrival is a reflection, 20 to 80 ms late, from the wrong direction | measured on the exported WAVs |
| Playback: one mono convolver per Ambisonic channel per source, no sharing of late tails; a listener switch keeps the old bank for up to 4 s | `frontend/src/lib/audio/modes/AmbisonicIRMode.ts`, `releaseLink` |
| The results file repeats the same scattering map in each of the 104 pairs (9.9 of 12.3 MB) | `backend/services/pyroomacoustics_worker.py`, `_export_pair` |

## Decisions taken (user, 2026-12-19)

1. pyroomacoustics is used as released: no fork, no patch. Everything else is on our side.
2. "Realistic" means within one just noticeable difference. No run-time target: as fast as possible.
3. A source with no path to a listener is skipped and reported, but the solver must use enough rays, or a
   large enough detection sphere, for the room's volume, so that a source that would have contributed is
   not missed. The model check must not get slower for it.
4. Diffraction: only on the direct sound, very simple. Acceptance scenes: BRAS RS5 and RS6.
   compas_acoustics' diffraction overestimates (`docs/reports/diffraction/diffraction_findings.md`).
5. Image sources stay at order 2 for every pair (assumed from the user's "no" to dropping to order 1 for
   occluded pairs; to confirm).
6. Late tails can be merged for convolution: an optional slider on the simulation card sets the largest
   distance between sources that may share a tail; within it, tails merge only when acoustically similar.
7. Direct sound and early reflections are rendered at Ambisonic order 2 or 3. The late field may stay first
   order.
8. Directivity: to be supported if reciprocity holds; the user measured cases where it did not.
9. No cap on the convolver count. The audible glitch on a listener switch with 100+ convolutions must go.
10. The new solver is built apart from compas_acoustics, which stays selectable for comparison. The hybrid
    wave run and the grid heatmaps move to it later, not on day 1.
11. The tracer emits from the smaller set (listeners or sources). Rays stop 70 dB below their start by
    default, with a setting to go further.
12. The SH-moments late field (`hybrid/moments.py` in the fork) is the user's own work, not
    compas_acoustics'. Code that is compas_acoustics' is reused only with a citation.

## Goal

A simulation card can run on a third engine, the app's own solver, which returns for every source-listener
pair a direct sound (diffracted when blocked), image sources to order 2 at Ambisonic order 2 or 3, and a
late field synthesised from ray energy and its SH moments. It runs in minutes where compas_acoustics takes
hours on large scenes, stays within one JND of its own converged result, never returns a silent response for
a source that has a path, and plays back without a glitch on a listener switch.

## Done when

- [ ] The scene of job `372724bd` (52 sources x 2 listeners) runs end to end on the new engine in minutes
      (ray tracing: about 1 min at 200,000 rays, Phase 0; the rest is measured in Phase 1), and no pair is
      silent unless the solver states the bound under which its level lies.
- [ ] Convergence: with the default settings, T30, EDT, C50 and level per octave band are within one JND
      (5 %, 5 %, 1 dB, 1 dB) of a run with 20 times the rays and a 120 dB stop, on three test rooms.
- [ ] Reciprocity: listener-centric and source-centric runs of the same pairs agree within the seed-to-seed
      spread, omnidirectional and with a cardioid source.
- [ ] Energy: the reverberant-to-direct ratio in a shoebox with uniform absorption matches the diffuse-field
      value within 0.5 dB for scattering 0, 0.5 and 1.
- [ ] BRAS: on line-of-sight pairs the result equals the run without diffraction; on the shadowed pairs of
      RS5 and RS6 every pair has a direct sound and the mean level error meets the target fixed in Phase 3.
- [ ] Listener switch with 100+ convolutions: no underrun reported by the instrumentation of Phase 5.
- [ ] Gates: ruff, vulture and the API-surface check, the touched pytest files, tsc, vitest, knip; the solver's
      own tests in its environment.

## Design

### Process and environment

compas_acoustics 0.2.0 requires `pyroomacoustics<0.11`, so the two cannot share an environment. The solver
runs in its own isolated environment (working name `soundisblue-geo`: pyroomacoustics 0.11, numpy, scipy,
soundfile), called as a child process the way `backend/services/pffdtd_job.py` calls `PFFDTD_PYTHON`.

- The main process prepares the mesh as today (`SimulationMeshService.prepare`) and writes a job folder:
  wall triangles, absorption and scattering per band, emitters, detectors, settings. Plain arrays only.
- The solver package (`backend/geo_solver/`, new) imports neither compas_acoustics nor any service. It reads
  the job folder and writes WAVs, a results JSON and a progress file.
- The mesh preparation itself still comes from compas_acoustics' geometry module in the main environment.
  Moving it into the app is a later phase.

### Emitter and detector

One abstraction for both directions: the emitter launches rays, detectors are spheres that log energy.

- The smaller set emits (decision 11). The per-bounce cost is one closest-hit query plus one shadow ray per
  detector, so emitting from the smaller set always saves the closest-hit queries and never costs more.
- Reciprocity alone does not remove the shadow rays: there are sources x listeners of them per bounce in
  either direction (libroom `scat_ray_impl` loops over every microphone). Measured in Phase 0: a trace costs
  0.15 s plus 0.11 s per detector (40,000 rays, 8 threads), and the shadow rays are about 95 % of a
  52-detector trace. Emitting from the 2 listeners is 1.65 times faster than from the 52 sources (12.7 s
  against 21.0 s), not 26 times.
- Both directions take seconds, so nothing is done to reduce the detector count (no source clustering in the
  trace).
- Sources within one 1 m cell are already simulated once (`SIMULATION_POSITION_MATCH_THRESHOLD`).

### Trace

- Engine calls only: `room_engine.ray_tracing(directions, energies, position, threads)`, the detectors'
  histograms, `reset_mics()`. `Room.compute_rir` is not used, so pyroomacoustics' own tail synthesis and its
  bias do not apply.
- Stop rule: setting kept (`ray_energy_threshold_db`). Decision 11 asks for 70 dB by default. Evidence to
  weigh before fixing the default: a recorded measurement (`CA_RAY_ENERGY_THRESHOLD_DB_DEFAULT` comment,
  2026-11-28) found that at 70 dB the decay bent into a plateau and T30 read 1.2 to 2.4 s against 0.8 s; in
  Phase 0, 120 dB cost 35 % more (0.61 s against 0.45 s per trace), T30 moved by 5 % on one listener and 2 %
  on the other (one seed), and the level rose by 0.5 to 0.6 dB. The convergence test of Phase 2 decides; the
  tail beyond the rays is continued at the fitted decay, as the moments code already does.
- The level depends on the threshold because of a defect of 0.11.0: the diffuse rain is cut at the absolute
  value of the threshold while a ray starts at 2 / (rays in the call). The launch energies are ours to set,
  so the solver passes them scaled up and divides the histograms afterwards; the cut then no longer depends
  on the ray count or on batching. To verify in Phase 1a.
- Seeds: `pra.random.seed` does not reach the C++ generator; `libroom.set_rng_seed` does. Fixed thread count,
  so a seed gives the same result on both machines.
- Ray count from the volume. In a mixed field a ray crosses a sphere of radius r about `c * pi * r^2 / V`
  times per second: 0.0155 per ray-second for r = 0.5 m in 17,400 m3, so 40,000 rays give about 620
  crossings per detector over a 1 s response, and only about 6 for a space coupled 20 dB down. The shadow
  rays add a contribution at every bounce that sees the detector, which is what finds the weak pairs: in
  Phase 0 all 104 pairs had energy at 40,000 rays in both directions. The solver sets `N * r^2` proportional
  to V; the constant comes from the convergence test, and with a trace costing seconds it can be generous
  (200,000 rays: 62 s for the whole test scene).
- Missed-source guard, inside the trace and not in the model check: a pair still empty after the first batch
  gets more rays for its emitter (doubling, up to a cap) before it is declared without a path. The report
  gives the level under which the missing source lies, from the ray count ("rule of three").

### Direction at the listener

- Source-centric: the listener's detector logs per arrival direction (`set_directions`), and the moments
  come from that grid, as today. 480 directions on a few listener detectors is affordable; on 52 detectors
  it held 2.5 GB at peak, so the fine grid is for listeners only.
- Listener-centric: the arrival direction at the listener is the ray's launch direction. The SH weights are
  carried as extra energy bands of the same trace: each moment is one group of bands whose launch energy is
  weighted by its harmonic. Measured in Phase 0: the engine accepts 81 bands (9 x 9), the groups come out
  exactly as launched, and the trace takes 3 % longer than with 9 bands.
- The alternative, rays launched in 48 direction-sector calls, also works and costs no extra time, but each
  call needs rescaling and the level shifted by 0.6 dB through the rain cut above. Kept as a fallback.
- First order needs the moments to order 2 (9 values per band and time bin).

### Early part

- Image sources to order 2 from the emitting side. In listener-centric mode the images are the listener's;
  the direction at the listener is the last segment mirrored back through the walls.
- Each arrival is encoded at the output order (2 by default, 3 optional): delay, octave-band gains, SH gains.
- The early part and the late part are written as two files per pair: early at order 2 or 3 and short, late
  at first order. The first four channels of both follow the same convention (ACN, SN3D, forward -Y).

### Direct-sound diffraction

Only when the direct path is blocked, and nothing is added on a line-of-sight pair, which removes the
over-counting found in the lit zone.

- Detour: in a set of planes that contain the source-listener line, the shortest path over the obstacle's
  section (the taut string over its hull). This covers a thin panel (RS5) and a thick body crossed over two
  edges (RS6) with the same code.
- Level: attenuation per octave band from the path difference (Maekawa-type barrier formula), delayed by the
  detour and encoded from the direction of the last bend. Paths over the top and around the sides add in
  energy.
- Reference for the approach: Pisha et al., "Approximate diffraction modeling for real-time sound
  propagation simulation", JASA 2020 (VDaT).
- Not covered: diffraction of reflections, and the level of early reflections behind obstacles.

### Directivity and reciprocity

Reciprocity holds for a directive source when the pattern stays at its position: the source's pattern becomes
the pattern of the detector that stands in for it, with the same orientation. It fails in practice when:

1. the pattern is left on the emitter after the swap, or the detector cannot carry one (the legacy rule in
   `backend/utils/reciprocity.py` refuses the swap for that reason);
2. the detection sphere around a source near a surface is cut by the wall, which a point emitter is not;
3. the scattering model is not reciprocal (the ray bending of 0.10.x; the Lambert-or-specular draw of 0.11 is);
4. the beam is narrow: rays from the listener are not aimed along the pattern, so the result is noisier, not
   biased.

Design: in listener-centric mode the detector at a source logs per arrival direction (32 directions: 0.1 s
more per trace and 0.7 GB at peak for 52 detectors in Phase 0), and the pattern is applied afterwards per
band, so a pattern or orientation change needs no new trace. Image sources apply the pattern exactly, from
the direction of the first segment at the source. A source whose pattern is too narrow for the reverse trace
is traced from its own position. Phase 2 measures cases 2 and 4 before directivity is switched on.

Omnidirectional reciprocity in Phase 0 (200,000 rays each way, 7 pairs): total energy agreed within 0.1 dB
on four pairs and differed by 0.4 to 0.8 dB on three, against a seed-to-seed spread of 0.1 to 0.25 dB. That
is inside one JND but not pure noise; Phase 2 finds the cause (case 2 is the first suspect).

### Playback

- Late merge slider (simulation card, default off). Value: the largest distance in metres between sources
  that may share a late tail. Sources are grouped so that every member is within that distance of every
  other, and only when their late fields are alike within one JND (level per octave band after one gain,
  decay time). The group plays through the late tail of its strongest member, each source with its own gain
  and delay. The grouping is computed in the browser from numbers stored with the results, so moving the
  slider does not re-run anything. The value is saved with the card.
- The convolver banks already share one bank between chains with the same buffer; the late tail becomes its
  own bank.
- Listener switch. Instrument first (`[dbg:irswap]`: convolvers alive, time spent assigning buffers, audio
  underruns), then fix. Expected fix: build the new banks a few per frame before the fade starts, switch the
  direct and early banks together, and swap the late banks one after another.

### Alternatives rejected

- Forking libroom to send diffuse rain to a random subset of detectors: the largest remaining gain according
  to the rendering literature, excluded by decision 1 and not needed at 0.11 s per detector.
- Merging sources into shared detectors for the trace (the published fix for many sources): not needed for
  the same reason.
- compas_acoustics' UDFA or BTMS for occluded sources: overestimates, see the diffraction findings.
- A cap on the convolver count: decision 9.
- Transmission through partitions for sources with no air path: not in this plan.

## Phase 0 results (benchmark of stock pyroomacoustics 0.11 on the model of job `372724bd`)

Run on the production host on 2026-12-19, in a throwaway environment (Python 3.11, pyroomacoustics 0.11.0
from PyPI), on the room compas_acoustics built for the job: 2,973 polygon walls (629 two-sided faces stored
as two opposite walls), 9 octave bands, the job's materials. Ray tracing only: no image sources, no air
absorption, no synthesis. Energy threshold 70 dB, detection radius 0.5 m, 4 ms bins unless stated. All
numbers are measured except the 0.10.1 time, which is extrapolated from 4,000 rays.

| Question | Result |
| --- | --- |
| Room build | 0.12 s from polygon walls, 0.60 s through `Room.from_mesh` (5,940 triangles); 5 s in 0.10.1. Polygon walls use the BVH too, and two-sided faces as two walls are accepted |
| One trace from a source, 40,000 rays, 2 detectors | 0.10.1: about 1,300 s on one thread. 0.11: 2.66 s on one thread, 0.46 s on 8 threads |
| Cost per detector (listener emits, 8 threads) | 0.30 / 0.37 / 1.74 / 2.80 / 6.06 s for 1 / 2 / 13 / 26 / 52 detectors: 0.15 s + 0.11 s per detector. With scattering 0: 0.35 s for 52 detectors |
| Whole scene, 40,000 rays | listeners emit: 12.7 s; sources emit: 21.0 s |
| Whole scene, 200,000 rays | listeners emit: 62 s; sources emit: 103 s |
| Silent pairs | 0 of 104, in both directions, at 40,000 and at 200,000 rays. The 50 pairs the job exported silent carry -30 to -8 dB (median -18 dB), against -19 to +3 dB (median -8 dB) for the 54 others |
| Stop at 120 dB instead of 70 dB | +35 % time; T30 1.43 s against 1.50 s and 1.96 s against 1.92 s; level +0.6 and +0.5 dB |
| Reciprocity, 200,000 rays each way | total energy within 0.1 dB on 4 pairs, 0.4 to 0.8 dB apart on 3; seed spread 0.1 to 0.25 dB |
| 48 sector calls instead of one | same time; the sum must be rescaled per call; level +0.6 dB (rain cut) |
| 81 bands instead of 9 | accepted; +3 % time; groups exactly as launched |
| Per-direction histograms on 52 detectors | 32 directions: +0.1 s, 0.7 GB peak. 480 directions: +2.2 s, 2.5 GB peak |

Consequences for the design:

- Tracing stops being the cost. The time of a run will be set by the image sources, the synthesis and the
  export, none of which is measured yet; Phase 1 measures them first.
- The 50 silent responses of the job were sources with a path, 10 dB weaker on median than the others. The
  tracer is not the cause: pyroomacoustics 0.10.1 alone, on the same room with 4,000 rays, gives -21.2 dB
  for a pair the job exported silent (`pos_142.00_44.00_17.00` to the second listener; 0.11 gives -19.4 dB).
  The loss happens above the tracer, in compas_acoustics' hybrid run or in the wrapper's silent-pair
  handling; where exactly is not pinned down. Every compas_acoustics result with occluded sources is
  suspect until it is.
- The ray count can be chosen for convergence, not for time.

Scripts and raw numbers: session scratchpad, folder `bench` (not kept in the repository).

## Steps

Phase 1 to 3 are the solver, testable without the app. Phase 4 and 5 touch the app.

1. [x] **Phase 0: benchmark.** Scripts in the session scratchpad; results in this file.
2. [ ] **Phase 1a: solver skeleton and environment.** Files: `backend/geo_solver/` (new: `room.py`,
       `trace.py`, `bands.py`, `pipeline.py`), a requirements file for the environment, `deploy/README.md`.
       Check: a shoebox job folder in, histograms out; the energy test of "Done when". Parallel: no.
3. [ ] **Phase 1b: moments and late field.** Files: `backend/geo_solver/moments.py`, `late.py`. Before
       copying anything from the fork, list per module who wrote it (git log in the fork); cite
       compas_acoustics for theirs. Check: channel energy decay and inter-channel covariance of a synthesised
       tail against the histogram moments. Parallel: with 1c.
4. [ ] **Phase 1c: image sources and early encoding.** Files: `backend/geo_solver/images.py`, `early.py`.
       Check: arrival times, levels and directions against a hand-computed shoebox, both directions.
       Parallel: with 1b.
5. [ ] **Phase 2: validation.** Files: `backend/geo_solver/tests/`, a CI job for the solver environment
       (`.github/workflows/pr-checks.yml`), the BRAS harness entry (`BRAS_GA_ENGINE`). Check: convergence,
       reciprocity (omni and cardioid) and energy tests of "Done when"; a report in `docs/reports/`.
6. [ ] **Phase 3: direct-sound diffraction.** Files: `backend/geo_solver/diffraction.py`, tests. Failing test
       first: RS5 and RS6 shadowed pairs have no direct sound. Check: the BRAS criterion of "Done when".
7. [ ] **Phase 4: the engine in the app.** Files: `backend/config/constants.py` (engine key, environment
       path, defaults), `backend/models/schemas.py`, `backend/services/geo_solver_job.py` (new),
       `backend/services/pyroomacoustics_worker.py` (dispatch, results header: the scattering map once),
       the simulation card's engine choice in the frontend, `deploy/PRODUCTION.md`. Installing the new
       environment on the production host needs the user's go-ahead. Check: the job `372724bd` scene end to
       end; touched pytest files.
8. [ ] **Phase 5a: split early and late in playback.** Files:
       `frontend/src/lib/audio/modes/AmbisonicIRMode.ts`, `frontend/src/lib/audio/AudioOrchestrator.ts`,
       `frontend/src/lib/audio/utils/ambisonic-convolver.ts`, `frontend/src/utils/constants.ts`. Check:
       vitest on the bank logic; a response split and summed equals the unsplit one.
9. [ ] **Phase 5b: late merge slider.** Files: a grouping utility in `frontend/src/lib/audio/utils/` with
       vitest, `frontend/src/components/layout/sidebar/AcousticsSection.tsx`,
       `frontend/src/utils/soundscape-serializer.ts` and the backend scene schema (persistence: Strict).
10. [ ] **Phase 5c: listener-switch glitch.** Instrument, reproduce with 100+ convolutions, fix, remove the
        instrumentation.
11. [ ] **Later:** grid heatmaps and the hybrid wave run on the new engine; directivity switched on; the
        mesh preparation moved out of compas_acoustics; moments at order 2 and 3 for the late field.

## Risks / open questions

- **JND against what.** One JND against the solver's own converged result is checkable. Against the BRAS
  measurements it is not reachable: on RS5 and RS6 the wave solver's own mean level error is 1.1 to 2.2 dB
  (`docs/reports/diffraction/diffraction_findings.md`, benchmark table). Proposed BRAS target, to confirm:
  line-of-sight pairs unchanged, shadowed pairs within 1 dB of the wave solver's mean error.
- **pyroomacoustics 0.11.0 energy.** The scattered energy is counted twice and the diffuse rain is cut by an
  absolute threshold (issue 507). Fixed on master on 2026-12-18 (PR 509), not yet released. Until a release,
  pin 0.11.0. The rain cut is handled by scaling the launch energies. For the double count, the energy test
  decides between waiting for the release and a correction on our side. Candidate, to verify: a second
  group of bands with scattering 0 logs only what the rays carry, which is unbiased but noisier, and gives
  the factor to apply to the low-noise histograms. The scattering draw seems to use the wall's mean over
  bands (`average_scatter`), so a third group must keep that mean unchanged.
- **Stop at 70 dB by default** (decision 11) against the evidence in "Trace": to confirm after Phase 2.
- **Early part at order 3** is 16 short convolvers per source in the browser. If that count glitches, the
  early part moves to one encoder (delay taps with SH gains) instead of convolvers.
- **Image sources at order 2** grow with the square of the wall count (2,973 walls here) and were 15 % of the
  old run. Not measured in 0.11 yet: first measurement of Phase 1c.
- **Reciprocity differences of 0.4 to 0.8 dB** on three of seven pairs: cause unknown.
- **Naming.** `geo_solver`, `soundisblue-geo` and the engine key are working names.

## Log

- 2026-12-19: analysis of job `372724bd`; user's decisions 1 to 12; rendering-literature survey (reciprocity
  saves only the primary rays; clustering is the published fix for many sources; stochastic source selection
  was not found for sound and needs a kernel change).
- 2026-12-19: Phase 0 benchmark done (results above). Tracing the test scene takes 13 to 62 s in 0.11
  against hours; no pair is silent; the listener-side direction can ride on extra bands. Open after it: the
  default stop level, the cause of the reciprocity differences, the cost of image sources in 0.11, and where
  the old run lost its 50 pairs.
