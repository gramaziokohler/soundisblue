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
| The 50 silent responses are zeros written by the ambisonic render, not missing paths: the FDN late field is driven only by image sources of the last order, and a pair with no visible image source up to order 2 gets no drive, so no tail and no early part. The ray-traced reference of those pairs is not silent | compas_acoustics `hybrid/synthesis.py`, `prepare` (`driving_set`); 50 "nothing drives the late field" warnings in the cpu worker's error log; reproduced on the test pair and on a synthetic U-corridor |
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
5. Image sources stay at order 2 for every pair (confirmed).
6. Late tails can be merged for convolution: an optional slider on the simulation card sets the largest
   distance between sources that may share a tail; within it, tails merge only when acoustically similar.
   What "similar" can mean was benchmarked (third benchmark below) and the rule changed accordingly.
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
13. The default stop level is set by the convergence test, not fixed at 70 dB in advance.
14. Comparisons with the wave solver are made only where they are reasonable: not in the low-frequency
    range, where a geometric solver will never be within 1 dB of it.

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
- The diffuse rain of 0.11.0 is cut at the absolute value of the threshold while a ray starts at
  2 / (rays in the call), so what it adds depends on the ray count: a bias of +0.4 to +0.6 dB at 10,000 rays
  that fades by 200,000, and +0.5 to +0.8 dB when the cut is removed (the scattered energy is then counted
  twice). The launch energies are ours to set: the solver passes them scaled down, so the rain adds nothing
  at any ray count, and divides the histograms afterwards. Measured: that variant equals the 400,000 to
  1,000,000-ray reference within 0.04 dB at 200,000 rays, and no pair is empty without the rain, down to
  10,000 rays. The diffuse reflection itself stays (without it T30 is off by 30 to 175 %).
- The rain still costs its shadow rays: 85 to 94 % of the trace time, and stock pyroomacoustics cannot keep
  the diffuse reflection without it (one flag per wall turns on both). Measured ways to pay less, on the
  test scene: detection radius 1.0 m with a quarter of the rays gives the same late-level noise in a quarter
  of the time; a time threshold of 1.5 s instead of 3 s saves 22 % with errors inside the noise. To verify
  when pyroomacoustics releases its fix (the energy logic changes there): the energy test of Phase 2.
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
  other. The guard is on levels only: after one broadband gain, the late level in three band groups (62.5
  to 250 Hz, 500 Hz to 2 kHz, 4 kHz and above) differs by at most 1 dB. The first proposal, 1 dB in every
  octave band and 5 % on the decay time, does not work: in the furnished and occluded rooms of the third
  benchmark its verdict is ray noise (the decay time of one source moves by 10 to 21 % between seeds), and it
  merges almost nothing there (50 tails for 52 sources in the test scene).
- The group plays through the late tail of its strongest member, each source with its own gain (spread up to
  7.5 dB inside a group) and no per-source delay: the members' late parts are cut at the same absolute time,
  because shifting a shared tail misplaces the air absorption of the top band.
- The grouping is computed in the browser from numbers stored with the results, so moving the slider does
  not re-run anything. The value is saved with the card.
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
  The loss is in the ambisonic render with the FDN late field (see Context): 9 of the 106 saved results
  files have such pairs, all compas_acoustics first-order runs at image-source order 2. A late field built
  from the rays' own energy, as in this plan, cannot lose a pair that way. Verified on the current engine:
  the same pair run through the app path with the tail set to "moments" (4,000 rays) is audible, 23.6 dB
  below the same source at the other listener. Until the new solver exists, the moments tail is the
  workaround for first-order runs.
- The ray count can be chosen for convergence, not for time.

Scripts and raw numbers: session scratchpad, folder `bench` (not kept in the repository).

### Second benchmark: eight rooms, image sources, both directions, what the rain buys

Same environment, 4 threads, on the test scene plus seven rooms of the compas_acoustics benchmark set
(shoebox, small office, hall, open L-corridor, lecture room HIL D 24.1, coupled rooms, atrium). Level and
T30 on the sum of the 500 Hz to 4 kHz bands.

| Question | Result |
| --- | --- |
| Image sources to order 2 | single-threaded; time grows with walls squared. Test scene: 0.70 s per source, 6.0 s per listener, so 36 s when the 52 sources emit and 12 s when the 2 listeners emit. Lecture room (274 walls): 5 to 61 ms. Other rooms: under 2 ms |
| Listeners emit against sources emit, image sources included | 16 sources x 2 listeners, measured: 1.6 to 2.3 times faster in every room. 300 x 5, extrapolated from the fits: 1.3 to 1.8 times |
| Test scene, 52 x 2, listeners emit, 40,000 rays | 22.5 s of tracing and 12.0 s of image sources |
| Trace with scattering 0 on every wall | 6 to 16 times faster, but T30 off by 30 to 175 % at any ray count: a bias, not noise |
| Empty pairs | none, in any room, with or without scattering, from 10,000 to 1,000,000 rays |
| Rays for the level within 1 dB (90th percentile) | 10,000 in three rooms; 40,000 for the test scene's line-of-sight pairs; its weakest occluded pairs (down to -54 dB) are still 3.7 dB off at 200,000 |
| Rays for T30 within 5 % | reached only in the coupled rooms, at 200,000. Elsewhere 26 to 54 % at 200,000. Not understood: the estimate is taken from the raw histogram of one pair, against a single-seed reference, with rays stopped at 70 dB and 3 s |
| Fewer detectors: sources within 2 m share one | 29 detectors instead of 52, 1.7 times faster; level error up to 0.8 dB with line of sight, 2.3 dB occluded |

Consequences: image sources are no longer a cost outside very large models; the direction of emission is
worth a factor of 1.3 to 2.3 on a run of about a minute; T30 does not converge from raw histograms at these
ray counts, which Phase 2 has to explain before a ray count or a stop level is fixed.

Scripts and raw numbers: session scratchpad, folders `bench2` and `rooms`.

### Third benchmark: do close sources have similar late tails

Same eight rooms, 60 sources per room (12 clusters of 4 within 1.5 m, 12 isolated) and 2 listeners; the test
scene with its own 52 x 2. Listener emits, 200,000 rays (400,000 on the test scene), two seeds. Late part:
later than 80 ms after the first arrival.

| Question | Result |
| --- | --- |
| Late level in 3 band groups, after one broadband gain | within 1 dB for 99 % of source pairs up to 4 m apart (all rooms pooled), 84 % at 8 to 16 m, 46 % beyond 16 m |
| Late level in all 9 octave bands | within 1 dB for 85 % at 2 to 4 m, 49 % at 4 to 8 m. Outside the test scene almost every failure is the 16 kHz band, an artefact of cutting each tail at its own onset |
| Decay time of the same source, seed against seed | under 2 % in the shoebox, atrium and hall, 3 % in the coupled rooms, 10 to 13 % in the office, lecture room and corridor, 21 % in the test scene |
| Strict gate (1 dB in 9 bands and 5 % decay) | verdict agrees between two seeds for 55 to 70 % of pairs under 2 m in the furnished and occluded rooms; leaves 50 of 52 tails in the test scene |
| Distance only, 4 m: error of a member against its group's strongest (90th percentile / worst) | shoebox, atrium: about 1 dB, 1 to 2 % decay. Lecture room, corridor: 1.4 / 2.8 dB. Coupled rooms: worst 6.4 dB, across the door. Test scene: 4.2 / 13 dB, at its noise floor (5.3 dB seed to seed at the 90th percentile) |
| Unlimited distance with the level guard | shoebox and atrium collapse to one tail; the coupled rooms to one tail for the listener in the reverberant room; other rooms keep 5 to 28 tails per listener |
| Hall (T60 about 7 s in the mid bands) | decay not measurable within the 3 s limit |

Consequences: close sources do share a late level shape, up to about 4 m, except across a partition, which
the level guard catches. Whether they share a decay time cannot be told at these ray counts outside diffuse
rooms. The decay noise is itself a problem for the solver, independent of the slider: a few long-lived
specular paths move the decay of every source at a listener by 10 to 20 % between seeds, which is two to
four JND.

Scripts and raw numbers: session scratchpad, folder `bench3`.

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
- **Decay time does not converge to one JND.** Two benchmarks agree: T30 is 26 to 54 % off at 200,000 rays
  in three rooms of four, and the decay time of one source moves by 10 to 21 % between seeds in furnished
  and occluded rooms. First task of Phase 2, before any ray count, stop level or time limit is fixed.
  Candidates: more rays (1,000,000 rays is minutes), a deeper stop and a longer time limit, a decay model
  fitted per band, decay rates shared by the sources of one listener and room.
- **Which side emits** (decision 11). Measured gain of listeners emitting: 1.3 to 2.3 times on a run of
  about a minute. Recommendation to confirm: build the source-emitting direction first, where directivity is
  native and the listener's direction grid is cheap, and add the listener-emitting direction later behind
  the same interface. The sections above describe both.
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
- 2026-12-19: user confirmed decisions 5, 13 and 14. Three more investigations on eight rooms (results
  above): the old run's silence is the FDN late field with no image source to drive it, and the moments tail
  avoids it; image sources are cheap in 0.11; the rain costs 85 to 94 % of the trace and adds no energy once
  the launch energies are scaled down; the first similarity gate for the slider is replaced by a level
  guard; the decay time does not converge to one JND from raw histograms.
