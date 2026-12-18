# Every sound's level is dB(A) at 1 m; dBFS is only the derived playback gain

Decided 2026-12-18 by the user in one design session; written the same day (plan
`docs/plans/2026-12-18-calibrated-levels-speech-sti.md`, Phase 3, step 21; extended for Phases 4-6). Status: accepted.
Code on `feat/calibrated-levels`, `feat/llm-calibrated-levels`, `feat/positioned-beds`, `feat/live-speech-sti`
(merged into `feat/live-speech-sti`). Formulas and constants: `docs/reference/levels-and-speech-metrics.md`.

## Context

A sound's level was a fader in dBFS: `volume_dbfs`, `dbfs`, `current_volume_dbfs`. Files are calibrated to -20 LUFS,
so the fader says how far below digital full scale a sound plays, not how loud it is in the room. Three things followed:

- The orchestrator LLM was asked for an SPL, then code turned it into dBFS with per-category tables
  (`BACKGROUND_BED_DBFS_*`, `EVENT_DBFS_*`, `SPEECH_DBFS_*`, a bed auto-level, `crowdBedDbfs`). Nothing tied a number to
  a physical level, so nothing could say how loud a sound is at a listener.
- The heatmap `spl` summed seven bands that are each 0 dB at 1 m, which reads +8.5 dB too high in the free field at 1 m
  (plan R4), and every sound counted as if it played at once.
- Speech intelligibility needs the speech level and the noise level at the listener. With dBFS faders there was no
  noise level, so only a noise-free STI per pair existed.

The user also wanted the foley agent to estimate levels without a list of venues, and background sounds that come from
somewhere (a grille, a window, a machine) to play from there, not everywhere at once.

## Decision

1. **One level scale.** Every sound has `level_dba`: dB(A) at 1 m from its source. A global room tone (no origin) has
   dB(A) in the room, the same for every listener. Per-category bands and defaults: speech 35-85 (60), event 30-105
   (65), background 20-80 (40) (`LEVEL_DBA`).
2. **dBFS is derived.** The playback gain is `(level_dba - 98) - base_dbfs - a_correction_db`. The anchor
   `SPL_AT_0_DBFS = 98` is fixed: a sound at 0 dBFS is 98 dB(A) at 1 m. `base_dbfs` is the level the file was calibrated
   to. With no correction the gain equals the old `volume_dbfs - base`, so a migrated scene sounds the same.
3. **Files keep their LUFS calibration and get a measured level profile.** `a_correction_db` (A-weighted level minus
   gated loudness) and `octave_db` (seven octave bands, 125 Hz - 8 kHz, relative to the file's LAeq). The backend
   measures it on the stored file through one route (`POST /api/sounds/level-profiles`), not inside each of the file
   writers; the frontend saves it with the sound event.
4. **Listening gain on the master bus.** Speech at 60 dB(A) plays 20 dB under a default sound of the old scale, and the
   master slider stops at unity. A scene-level `listening_gain_db` sits on the master bus before the limiter: +20 dB for
   a new scene, 0 dB for a migrated one. The Base Level slider, which cancelled out in playback, is replaced by it.
5. **IR peak normalisation is removed.** A level that follows from dB(A) and the pair's band gain cannot be rescaled by
   the peak of the IR. The preference `normalize_impulse_responses` stays readable and is no longer written.
6. **The foley agent estimates levels from a reference ladder of sources** (`LEVEL_REFERENCE_LADDER_DBA`: HVAC grille
   35-45 dB(A) up to a door slam 80-90) and the level reduction of an opening (`OPENING_REDUCTION_DB`: closed window 30,
   tilted 15, open 10). The ladder gives anchors of sources, not of places. There is no list of venues anywhere.
7. **Speech level comes from the delivery style and the noise around it.** The style picks a vocal effort of ISO 9921
   (`SPEECH_EFFORT_LEVELS_DBA`: relaxed 54, normal 60, raised 66, loud 72, shouted 78; whisper 45 is a placeholder). The
   Lombard effect raises normal and raised speech over the continuous background at the talker
   (`LOMBARD`: onset 45 dB(A), 0.5 dB per dB, at most 12 dB), unless the user moved the fader.
8. **A background sound with an origin is a positioned source.** `GLOBAL_SOURCE.DEFAULT_ENABLED` is false; "Global" is
   only for room tone without origin. An opening wider than 3 m gets 2-4 points, each at the level minus
   `10 log10(N)`. A global room tone is encoded with the W filter scaled to unit energy, so it plays at its level in
   the room whatever the listener. The crowd murmur bed is split the same way over the speakers' places.
9. **STI is per talker; SPL is the LAeq of everything audible.** A talker is a speech card. Its speech is its band levels
   at the listener; its noise is every other audible sound, other talkers included, each weighted by the share of the
   talker's speaking time it overlaps. The listener's STI is the talkers' mean weighted by speaking time. SPL is the
   A-weighted energy sum of all audible sounds of all categories, each weighted by its share of the scene time. Both
   are computed in the browser (`lib/acoustics/speech-metrics.ts`) from the pair data each simulation stores
   (`speech_transfer`: noise-free MTF and band gains re 1 m; for grids `speech.bin`), so a fader, mute, solo, category
   or timeline change needs no new simulation.
10. **Metric set: T30, EDT, C50, STI, SPL.** C80, D50, G, the separate T20 map, SNR, U50 and the per-pair noise-free STI
    are gone (see also `2026-12-own-room-acoustics-analyser.md`).

## Validation

Run 2026-12-18 on commit `ffbda069` (branch `feat/live-speech-sti`, worktree `calibrated-levels-p3`):

| Command (folder) | Result |
| --- | --- |
| `"$PY" -m pytest tests/test_loudness.py tests/test_sti.py tests/test_room_acoustics.py tests/test_llm_levels.py tests/test_level_profiles.py tests/test_foley_points.py tests/test_speech_style.py -q -p no:xdist` (`backend/`) | 92 passed in 19 s |
| `./node_modules/.bin/vitest run src/lib/audio/utils/calibrated-level.test.ts src/lib/acoustics/speech-metrics.test.ts src/lib/acoustics/lombard.test.ts src/lib/audio/utils/global-source.test.ts src/lib/acoustics/sound-activity.test.ts` (`frontend/`) | 5 files, 72 tests passed |

`$PY` is the dev PC's `soundisblue` env interpreter. `speech-metrics.test.ts` and `tests/test_sti.py` read the same
vectors, `backend/tests/fixtures/room_acoustics/sti_vectors.json`, and agree to 1e-4. The full suites, tsc, knip and
vulture run in CI on each PR (`AGENTS.md` § Gates and tests); they were not rerun for this document.

Not validated against the standards' text: whisper at 45 dB(A), the Lombard slope and onset, and the IEC 60268-16
tables (plan R7; `docs/reference/levels-and-speech-metrics.md` § Open checks).

## Alternatives rejected

- **Reinterpret `volume_dbfs` as dB(A) without renaming:** a stale value read in the wrong unit plays 98 dB off. New
  field names let `tsc` find every use.
- **Measure the level profile inside each of the seven file writers:** seven call paths, and old files still need a
  backfill. One route on the stored file gives the same number.
- **A list of venues with ambience levels:** refused by the user. The scenarist stays free text; the ladder anchors
  sources.
- **Separate speech-level and background-level parameters with an SNR, and U50:** the user chose one SPL of all
  categories plus STI.
- **Store early and late band energies per pair (for U50):** nothing reads them once U50 is dropped; C50 per band plus
  the band gain give them back (plan R5).
- **Live STI computed in the backend:** every fader move would need a request.
- **Simultaneous variants for wide windows:** one bed entry split by code into 2-4 positioned entries is enough and
  needs no new timeline concept.
- **Keep C80, D50 and G:** C80 is for music, D50 repeats C50, G is replaced by the calibrated SPL.

## Consequences

- **Old scenes migrate.** A `'1.0'` scene loads with `level_dba = volume_dbfs + 98` and sounds the same.
  `global_playback` unset on its background cards becomes `true`, so old global beds stay global. The first level
  profile of such a sound adds its A correction to the level once (the number becomes a true dB(A) at 1 m, the playback
  gain does not change); until then it is saved as dBFS only (`level_from_dbfs`). The document `version` is `'1.1'`;
  the saver still writes the legacy dBFS fields, so a rollback build plays a new scene. Details:
  `docs/reference/project-file.md`.
- **Old SPL maps read lower** (plan R4): the new chain filters the file's spectrum by the band gain instead of adding
  seven 0 dB bands. A heatmap saved before `speech.bin` has no STI values (`gridHeatmapValues` returns none without it).
- **Old runs without `speech_transfer` show no "At the listeners" block;** an uploaded IR has no known scale (no
  `gain_db`) and gives no SPL or STI; a band-limited wave run (null bands above its limit) gives none either.
- **Headroom is physical** (plan R9). A door slam at 90 dB(A) next to speech at 60 dB(A) reaches the limiter
  (`AUDIO_CONTROL.LIMITER`) at a comfortable speech loudness. The limiter catches the peaks; the plan's "limiting"
  mark on the output meter is not in the code (no match in `frontend/src`, checked 2026-12-18).
- **Raw ambisonic export skips the listening gain** (`mixExportListeningGainDb`): it has no limiter and is written as
  24-bit integers, so +20 dB would clip. Decoded exports (mono, binaural) apply it; the dry-stem manifest publishes it
  as `listening_gain`.
- **Share view:** the "At the listeners" block is read-only and reads the filtered scene. The grid speech route exists
  only under `/api/pyroomacoustics/grid-speech/…`; the share router has no grid heatmap route, so the shared view
  has none of it.
- The backend comment and docs that named dBFS levels, bed bands, the bed auto-level, C80/D50/G or the CA Analyser in
  `.cursor/rules/*.mdc` are still to be updated by the main session (plan steps 8, 26, 32, 39).
