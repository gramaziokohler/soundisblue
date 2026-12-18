---
status: active
created: 2026-12-18
branch: feat/calibrated-levels
tier: strict
---
# Calibrated levels (dB(A) at 1 m), positioned beds, live speech STI, own analyser

## Goal
Every sound has one physical level: dB(A) at 1 m (or dB(A) in the field for room tone without origin).
Playback, the level at each listener and the STI all follow from it.
The app analyses impulse responses with its own package, not the compas_acoustics (CA) Analyser.
The result card shows T30, EDT, C50 for the room, and live STI and SPL at each listener.

## Done when
- [ ] `backend/utils/room_acoustics/` gives T30, EDT, C50, noise-free STI and reliability flags equal to the recorded CA values on the four reference IRs, with CA uninstalled.
- [ ] `backend/utils/acoustic_measurement.py` no longer imports `compas_acoustics`, `pyfar` or `pyrato`.
- [ ] C80, D50, G, T20-as-a-map, SNR, U50 and the per-pair noise-free STI are gone from code and UI; old results and scenes still load.
- [ ] Every sound card shows and edits dB(A) at 1 m; an old scene loads and sounds the same (dB(A) = dBFS + 98).
- [ ] Each sound has a measured level profile (A-weighted correction, octave spectrum) saved with the scene.
- [ ] The foley agent gives each source a dB(A) at 1 m from a reference ladder; speech level comes from its style (ISO 9921) plus Lombard; no venue list anywhere.
- [ ] A background sound with an origin is a positioned source; "Global" is only for room tone and plays at the same level everywhere.
- [ ] Each simulated pair stores its noise-free MTF (7 x 14) and band gains re 1 m; grid points store the same compactly.
- [ ] "At the listeners" block: one row per receiver with live STI and SPL, per-talker breakdown, reacts to faders, mute, solo, category and timeline.
- [ ] Grid heatmap dropdown offers STI and SPL (dB(A)), live.
- [ ] `speech-metrics.ts` and `sti.py` pass the same shared test vectors.
- [ ] Two ADRs and the docs listed in Phase 7 are written; all gates in AGENTS.md § Gates and tests exit 0.

## Design

### Data
**Level scale (one place each side).** Backend `config/constants.py`, frontend `utils/constants.ts`:
- `SOURCE_LEVEL.SPL_AT_0_DBFS = 98` stays (constants.ts:2277). It is the fixed anchor.
- New `LEVEL_DBA = { MIN: 20, MAX: 110 }`, per-category clamps and defaults: speech 35-85 (default 60), event 30-105 (default 65), background 20-80 (default 40).
- New `SPEECH_EFFORT_LEVELS_DBA` replaces `SPEECH_STYLE_LEVELS` (constants.py:100): same keyword rows, values in dB(A) at 1 m per ISO 9921:2003 Table A.1: relaxed 54, normal 60, raised 66, loud 72, shouted (very loud) 78. Whisper is not in ISO 9921: use 45 and name the source in the comment (see R7).
- New `LOMBARD = { ONSET_DBA: 45, SLOPE_DB_PER_DB: 0.5, MAX_RAISE_DB: 12 }`. Cite Lazarus 1986 (Applied Acoustics 19) and ISO 9921:2003 Annex A.
- Removed: `BACKGROUND_BED_DBFS_*`, `EVENT_DBFS_*`, `SPEECH_DBFS_*` (constants.py:79-93), `BACKGROUND_AUTO_LEVEL` (constants.ts:1490), `crowdBedDbfs` (constants.ts:704-708).
- `DEFAULT_DBFS`, `DBFS_MIN/MAX` stay only for the file calibration base (`base_dbfs`).

**Playback gain.** `gain_db = (level_dba - 98) - base_dbfs - a_correction_db`. `base_dbfs` is the level the file was calibrated to (`globalBaseDbfs`, default -18). With `a_correction_db = 0` this equals today's `volume_dbfs - base`, so migrated scenes sound the same.

**Level profile of a file** (new, measured by the backend on the calibrated file, saved on the sound event):
`level_profile = { a_correction_db, octave_db: [7] }`.
- `a_correction_db` = A-weighted Leq over the active part (same BS.1770 gating blocks as `measure_loudness_lufs`) minus the gated LUFS.
- `octave_db[k]` = unweighted octave band level 125 Hz-8 kHz minus the file's LAeq. Used only by the analysis.

**Persistence (additive, version stays readable by old code).** `soundscape-serializer.ts` and `models/schemas.py`:
- `SoundscapeSoundConfig.level_dba`, `SoundscapeSoundEvent.level_dba`, `current_level_dba`, `level_profile`. All optional.
- Legacy `dbfs`, `volume_dbfs`, `current_volume_dbfs` stay in the schema. The saver keeps writing them (`level_dba - 98`) so a rollback build still plays the scene.
- Load rule: `level_dba ?? (volume_dbfs + 98)`. Document `version` goes `'1.0'` → `'1.1'` (serializer line 666); the loader accepts both.
- Background configs of a `'1.0'` scene with `global_playback` unset get `global_playback: true` on load, so old global beds stay global when the default flips.
- New scene field `global_settings.listening_gain_db` (optional; absent = 0 dB).

**Per pair, once per simulation** (third block returned by `measure_ir`, next to `acoustic_parameters` and `acoustic_parameters_bands`):
`speech_transfer = { bands: [125..8000], mtf: [7][14], gain_db: [7] }`.
- `mtf` is noise-free, 3 decimals.
- `gain_db[k]` = band energy of the IR divided by the band energy of a unit impulse through the same filter. 0 dB in every band for the free field at 1 m.
- Band-limited IRs (PFFDTD `band_limit_hz`): bands above the limit are `null`.

**Grid points.** Per grid, one binary file `speech.bin` next to the heatmap (`services/grid_heatmap_store.py`): header JSON (sources, point count, bands, quantisation) + `uint8` MTF (value x 255), shape (sources, points, 7, 14). About 0.5 MB for 1000 points x 5 sources. Band gains are the existing `bands.spl` rows of the heatmap document. The MTF comes from the 4 ms energy bins: `m(F) = |Σ E(t) e^(-j2πFt)| / Σ E(t)`.

**Own analyser.** `backend/utils/room_acoustics/`:
- `filters.py`: octave bank 125 Hz-8 kHz (Butterworth order 14, IEC 61260-1:2014), `octave_bank_sos(fs)`, `ring_length`, `filter_until_rung_out`, `unit_impulse_band_energy(fs)`, A-weights (IEC 61672-1).
- `decay.py`: onset (20 dB criterion, ISO 3382-1:2009), zero-phase bands from the onset, Schroeder integration, `reverberation_times`, `decay_curves`, `reliability`, `decay_end`.
- `energy.py`: `clarity_c50`, `band_gains`.
- `mtf.py`: `mtf_from_ir` (all bands at once, blocks of 65536 samples), `mtf_from_binned_energy`.
- `sti.py`: `sti_from_mtf(mtf, speech_db=None, noise_db=None)`: noise term, auditory masking, reception threshold, male weights and redundancy (IEC 60268-16:2020).
- `analyser.py`: class `RoomAnalyser(ir, fs)` with `analyse(parameters=...)`, cached bands per instance, one bank per rate.
- Only numpy and scipy. Each ported file carries the CA MIT notice (Copyright (c) 2025 Gramazio Kohler Research, ETH Zurich), credits gramaziokohler/compas_acoustics PR 67, and the pyfar / pyrato MIT notices for the parts taken from them. Docstrings cite Schroeder 1965, ISO 3382-1:2009, ISO 3382-2:2008, IEC 61260-1:2014, Schroeder 1981, Houtgast & Steeneken 1985, IEC 60268-16:2020, Bradley/Reich/Norcross 1999, ISO 9921:2003.

### Flow
1. **File** → calibrated to -20 LUFS as today → `POST /api/sounds/level-profiles` measures the profile → frontend stores it on the event.
2. **LLM** → foley gives `levelDbA` per sound (reference ladder), speech agent gives `style` → code maps style to dB(A), clamps per category, writes `OrchestrateEntry.spl` as `"62 dB(A)"` → frontend parses it into `level_dba`.
3. **Lombard** (frontend, after orchestration, where the bed auto-level ran): background level at each talker = energy sum of continuous non-speech sources at free-field distance loss, plus global room tone. Raise = `clamp(0.5 x (L_bg - 45), 0, 12)` for normal and raised styles only. Skipped when the user moved the fader.
4. **Playback** → per-sound gain from the formula above (clamp raised to +30 dB) → mode master → listening gain → limiter (exists, `AUDIO_CONTROL.LIMITER`) → output.
5. **Simulation** → each pair gets `speech_transfer`; each grid gets `speech.bin`.
6. **Live at a receiver r** (`speech-metrics.ts`, pure):
   - Band level of sound n: `L_n + octave_db[k] + gain_db(s(n)→r)[k]`. A global room tone uses gain 0.
   - SPL = A-weighted energy sum over bands and audible sounds (all categories), each weighted by its share of the scene time (LAeq over the scene).
   - Talker = one speech card (all its lines). Its position picks the pair. Several talkers at one position share the pair data.
   - For talker T: speech = its band levels; noise = every other audible sound, other talkers included, weighted by `overlap = |T active ∩ n active| / |T active|`.
   - `m_k(F) = mtf_k(F) / (1 + N_k/S_k)`, then masking, threshold, STI.
   - Receiver STI = mean over talkers weighted by speaking time. Rows keep the per-talker values.
7. **UI** → "Room" block (T30, EDT, C50, bands) and "At the listeners" block (STI, SPL per receiver, live). Grid heatmap: STI and SPL options.

Headroom: normal speech at 60 dB(A) plays 20 dB lower than a default sound today. The master slider tops at unity (`MASTER_VOLUME.MAX = 1.0`). So a scene-level listening gain is added on the master bus: +20 dB for new scenes, 0 dB for migrated ones. The limiter catches peaks; the output meter shows "limiting: levels not true" while it works.

### Alternatives rejected
- Rename nothing and reinterpret `volume_dbfs` as dB(A): a stale value read in the wrong unit plays 98 dB off. New field names let `tsc` find every use.
- Measure the level profile inside each of the seven file writers: seven call paths, and old files still need a backfill. One route on the stored file gives the same number.
- Keep `pyfar` / `pyrato` as direct dependencies: they leave with CA, and PR 67 already bypasses most of them.
- Store early and late band energies per pair: nothing reads them once U50 is dropped (see R5).
- Live STI computed in the backend: every fader move would need a request.
- Simultaneous variants for wide windows: one bed entry split by code into 2-4 cards is enough and needs no new timeline concept.
- Venue list for ambience: refused by the user. The ladder gives anchor levels of sources, not of places.
- Separate speech-level and background-level parameters, SNR, U50: the user chose one SPL of all categories plus STI.

## Steps

### Phase 1 — Own analyser + metric trim (PR `feat/own-analyser`)
1. [x] Record CA reference. Files: new `backend/tests/fixtures/room_acoustics/record_ca_reference.py`, `ca_reference.json`, `shoebox_5x4x3.npy`. Run once with CA on `engine-integration`. Stores, per IR (decaying noise RT 0.3 / 1.2 / 2.5 s from a fixed seed with a SHA-256 of the samples; the simulated 5x4x3 m shoebox): onset, T30, EDT, C50 per band and overall, STI, MTF, reliability flags, the bank's SOS at 48 kHz, CA wall time. Check: files committed; script header says it needs CA. Parallel: no.
2. [x] Failing tests. Files: new `backend/tests/test_room_acoustics.py`. Cases: SOS equal to the recorded bank (1e-12); T30/EDT/C50 equal to 2 decimals; STI to 4; flags equal; `band_limit_hz` blanks bands; silent IR raises; unit impulse gives `gain_db` 0 in every band. Check: `"$PY" -m pytest tests/test_room_acoustics.py -q` fails on import. Parallel: no.
3. [x] Implement `backend/utils/room_acoustics/{__init__,filters,decay,energy,mtf,sti,analyser}.py`. Port from the CA clone's `src/compas_acoustics/analyser.py`: `_octave_bank_sos`, `_ring_length`, `_filter_until_rung_out`, `_band_from_onset`, `reverberation_times`, `decay_curves`, `reliability`, `_nonlinearity`, `clarity_definition` (C50 only), `_modulation_transfer_function`, `decay_end`. Re-implement in scipy what CA takes from pyfar / pyrato (band design, 20 dB onset, Schroeder integration, regression, STI reduction). Check: step 2 passes. Parallel: yes (filters+decay / mtf+sti) once step 2 exists.
4. [x] Switch `backend/utils/acoustic_measurement.py` to `RoomAnalyser`. Remove `_analyser`, the `generation` argument and `CA_TO_APP_LEVEL_SCALE` use; update the caller `services/compas_acoustics_engine.py::pair_metrics`. T30 falls back to T20 when T30 is unreliable and T20 is reliable; add `t30_from_t20`. Headline keys become `t30, edt, c50, sti, t30_reliable, edt_reliable, t30_from_t20`. Check: `tests/test_acoustic_measurement.py` updated first (no `c80`/`d50`, fallback case), then passes. Parallel: no.
5. [x] Backend metric trim. `config/constants.py`: `ACOUSTIC_METRIC_PARAMETERS = ("T30","EDT","C50","STI")`, `GRID_HEATMAP_PARAMETERS = ("spl","t30","edt","c50")`, drop `GRID_HEATMAP_G_REFERENCE_DB`, keep T20 range only for the fallback. `utils/energy_parameters.py`: drop `g`, `c80`, `d50`; `t30` falls back to `t20`. Add `utils.room_acoustics.analyser` to `WARM_CPU_PRELOAD`. Tests first in `tests/test_grid_heatmap.py`. Check: touched tests pass; vulture and `scripts/check_api_surface.py` exit 0. Parallel: yes with step 4.
6. [x] Frontend trim of the removed keys (so no empty options). Files: `utils/acousticMetrics.ts` (`ACOUSTIC_PARAMETER_KEYS`, `AcousticParameters`, `headlineBands`), `lib/acoustics/band-metrics.ts` (`BandMetricKey`), `lib/acoustics/grid-heatmap.ts` (`LEVEL_PARAMETERS`, `gridAverageMetrics`, D50 scaling), `types/gridHeatmap.ts`, `types/audio.ts`, `types/card.ts`, `store/uiStore.ts`, `utils/constants.ts` (`GRID_HEATMAP.PARAMETERS`), `AcousticMetricsTable.tsx` (`ACOUSTIC_METRICS`), `SimulationResultContent.tsx`, and their tests. A saved metric key `c80`/`d50` reads as no selection (already how `acousticMetricMeta` treats `rt60`). Old heatmap documents with extra parameters load. Check: tsc, `vitest run --changed`, knip exit 0; a test loads an old results JSON with `c80`/`d50`. Parallel: yes with 4-5.
7. [x] Timing test: `tests/test_room_acoustics.py::test_speed` asserts an absolute budget on the 2.5 s IR and, when CA imports, that ours is not slower than CA (`pytest.importorskip`). Check: passes with and without CA. Parallel: no.
8. [ ] ADR `docs/decisions/2026-12-own-room-acoustics-analyser.md`. Update `.cursor/rules/acoustic-results.mdc`, `acoustic-engines.mdc`, then `"$PY" scripts/sync_claude_rules.py`. `git add` new files, then the four doc checks. `/code-review`, then publish. Parallel: yes.

### Phase 2 — Per-pair speech data (PR `feat/speech-transfer`)
9. [x] Failing tests. `tests/test_room_acoustics.py`: `mtf_from_binned_energy` equals `mtf_from_ir` within 0.02 on a decaying-noise IR binned at 4 ms; exponential decay gives the closed form `1/sqrt(1+(2πF·T/13.8)²)`. New `tests/test_sti.py`: reads new `backend/tests/fixtures/room_acoustics/sti_vectors.json` (cases: noise-free, 0 dB SNR in all bands, low level under threshold, high level with masking, band-limited). Vectors come from hand calculation per the standard's worked values and from pyrato's level-dependent STI where available (recorded once, script next to the fixture). Parallel: no.
10. [x] `sti.py` full version (noise, masking, threshold) and `measure_ir` returns `speech_transfer`. Check each caller passes the block through: `compas_acoustics_engine.py`, `hybrid_job.py`, `hybrid_single_part.py`, `pffdtd_job.py`, `pffdtd_free.py`, `pyroomacoustics_worker.py`, `impulse_response_service.py` (uploads: `gain_db` omitted, scale unknown). Check: step 9 passes; `tests/test_compas_acoustics_engine.py`, `tests/test_hybrid_pipeline.py` pass. Parallel: no.
11. [x] Grid: `services/grid_heatmap_service.py::heatmap_document` computes the MTF per source and point; `services/grid_heatmap_store.py` writes and reads `speech.bin`, and `save_grids` / `restore_grids` carry it. New route `GET /api/pyroomacoustics/grid-speech/{simulation_id}/{grid_id}` in `routers/pyroomacoustics.py` (octet-stream, same scoping as `get_grid_heatmap`) and its public twin if the share view shows heatmaps (check `services/share_filter.py:248`). Frontend caller `services/api.ts` + `hooks/useGridHeatmapDocs` sibling, so the API-surface check passes. Tests first in `tests/test_grid_heatmap.py` (round trip, size bound). Parallel: yes with 10.
12. [x] Frontend types: `IRMetricBlocks.speech_transfer` in `types/audio.ts`; `metricBlocksByPair` keeps it. Gates, `/code-review`, publish. Parallel: yes.

### Phase 3 — Calibrated dB(A) levels (PR `feat/calibrated-levels`)
13. [x] Failing backend tests. `tests/test_loudness.py`: `measure_level_profile` on a 1 kHz sine gives `a_correction_db` ≈ 0 and the 1 kHz band at 0 dB; pink noise gives known band steps; sparse bursts equal the continuous burst (gating). New cases in the scene save test for `level_dba` round trip and for a `'1.0'` scene (`tests/fixtures/soundscape_before_project_id.json` style fixture). Parallel: no.
14. [x] Backend. `utils/loudness.py::measure_level_profile` (uses `room_acoustics.filters`). New route `POST /api/sounds/level-profiles` in `routers/sounds.py` (file names → profiles, paths through `utils/safe_path.file_in`, work in `asyncio.to_thread`). `models/schemas.py`: additive fields from Design; `SoundGenerationRequest` sound dicts take `level_dba` (`routers/sounds.py::_level`), responses return `level_dba`. `routers/project_scene.py` / `services/project_scene_service.py` unchanged unless they whitelist fields; check `services/share_filter.py` passes `level_dba` and `level_profile`. Check: step 13 passes; vulture + API surface exit 0. Parallel: no.
15. [x] Failing frontend tests. New `frontend/src/lib/audio/utils/calibrated-level.test.ts` (`playbackGain`, legacy conversion, clamp). `utils/soundscape-serializer` tests: `'1.0'` scene → `level_dba = volume_dbfs + 98`; background with unset `global_playback` → `true`; save writes both new and legacy fields; `listening_gain_db` absent → 0. Parallel: yes with 13.
16. [x] Frontend level model. New `lib/audio/utils/calibrated-level.ts` (`playbackGain(levelDbA, baseDbfs, correctionDb)`, `legacyDbfsToDbA`). Rename in-memory fields `volume_dbfs` → `level_dba` and config `dbfs` → `level_dba` (35 + ~70 uses in 15+ files; tsc lists them). `soundVolumes` values become dB(A); bump the `audioControlsStore` persist version with a migrate that converts or drops old values if the map is in localStorage. Replace both gain sites: `components/scene/hooks/useSpeckleAudioSync.ts:55-63` and `useSpeckleTimeline.ts:284-289` (they differ today in their fallback). `lib/acoustics/source-levels.ts::soundLevelAt1m` becomes the identity on `level_dba`. Fetch missing profiles once per event (`services/api.ts`) and store them. Check: step 15 passes; tsc 0. Parallel: no (wide rename; one implementer).
17. [x] Headroom. `AudioOrchestrator.ts`: one listening-gain node before the limiter; `store/audioControlsStore.ts` + serializer field `listening_gain_db`; constant `LISTENING_GAIN = { NEW_SCENE_DB: 20, MIN: -20, MAX: 40 }`. `SoundscapeExporter.ts` applies the same gain. Output meter flag "limiting". Parallel: yes after 16.
18. [x] Remove IR peak normalisation: `AmbisonicIRMode.setNormalize` (line 1398), `normalizeEnabled`, `normGainNode`, `hooks/useAudioNormalization.ts`, the toggle in `AdvancedSettingsSection.tsx`, `normalizeImpulseResponses` in `audioControlsStore`, `lib/user-preferences-sync.ts`, `types/preferences.ts`, `types/components.ts`, `services/api.ts`, `hooks/useLowOutputHints.ts`. Backend preference field `normalize_impulse_responses` (schemas.py ~1555): keep readable, stop writing. Parallel: yes after 16.
19. [x] UI (Flexible, gated by `useCanEdit`). `SoundCardBody.tsx:150` slider: unit "dB(A)", label "Level at 1 m" ("Level in the room" for a global room tone), range `LEVEL_DBA`. `UI_VOLUME_SLIDER` (constants.ts:1267) follows. `AdvancedSettingsSection.tsx:1044`: "Base Level" slider replaced by "Listening gain" (see R8). DAW faders and `SoundEditorWindow.tsx`, `SoundResultContent.tsx` labels. Parallel: yes after 16.
20. [x] Scene edit chat: `services/scene_edit_service.py` prompt line 63 and clamps (266-271, 345-347, 392-395) use dB(A) at 1 m; `SceneEditOp.db` comment (schemas.py ~1257); `utils/speech_style.py` returns dB(A) (`speech_level_band`, `proposed_speech_level`). Frontend `utils/sceneEdit/applyMix.ts`, `opLabels.ts`, tests. Tests first. Parallel: yes after 16.
21. [x] ADR `docs/decisions/2026-12-dba-at-1m-replaces-dbfs.md`; gates; `/code-review`; publish. Parallel: no.

### Phase 4 — LLM levels (PR `feat/llm-calibrated-levels`)
22. [x] Failing tests in `tests/test_scenario_spatial.py` or a new `tests/test_llm_levels.py`: foley entry without level gets the category default; out-of-range is clamped; speech `style` "whispering" → 45, "shouting" → 78, neutral → 60; passthrough writes `"NN dB(A)"`. Frontend: `soundscapeStore` parse test accepts `"62 dB(A)"` and legacy `"-18 dBFS"` (→ 80). Parallel: no.
23. [x] Backend. `FoleySoundEvent.levelDbA: float` (required, like `FoleyCrowdChoice.prompt`). `_build_foley_prompts` (llm_service.py:2235): REFERENCE LADDER of source levels at 1 m (HVAC grille 35-45, street outside 65-75, window reductions closed about -30 / tilted -15 / open -10, footsteps, door slam, typing, cup, machines) with the rule "level at 1 m from the source, not at the listener". `_build_orchestrate_prompts`: delete the SPL section (lines ~3041-3052) and `OrchestrateLLMEntry.spl`; `_build_orchestrate_passthrough` fills `OrchestrateEntry.spl` from the foley level or the style table. Delete `_bed_dbfs`, `_bed_spl`, `_clamped_spl`, `_entry_spl`, `_bed_level_guidance`, `style_level_guidance` and replace with one `_entry_level_dba`. Legacy foley entries without a level emit `spl: ""` so the card keeps its level. Parallel: no.
24. [x] Frontend. `store/soundscapeStore.ts` ~790-825: parse unit, clamp to `LEVEL_DBA`. Delete `applyBackgroundAutoLevels`, `lib/audio/utils/bed-auto-level.ts` and its test; move `activeSeconds` into new `lib/acoustics/sound-activity.ts` (intervals of a sound on the timeline, share of the scene, overlap; tests first). New `lib/acoustics/lombard.ts` + test, called where the bed auto-level was. `types/analysis.ts`: `levelDbA`. Parallel: yes with 23.
25. [x] Crowd bed. `utils/crowdBed.ts`: level = 60 + 10·log10(N silent people), split over up to 3 points spread over the speakers' positions (each -10·log10(points)); test first. Remove `crowdBedDbfs`. Parallel: yes.
26. [ ] `.cursor/rules/audio-generation.mdc`; gates; `/code-review`; publish.

### Phase 5 — Positioned background sources (PR `feat/positioned-beds`)
27. [x] Failing tests: `global-source.test.ts` (default off; unit-energy omni filter has W energy 1); `tests/test_llm_levels.py` (a bed with 3 `points` becomes 3 entries, each -4.8 dB, distinct ids). Parallel: no.
28. [x] `GLOBAL_SOURCE.DEFAULT_ENABLED = false`; toggle in `SoundGenerationSection.tsx:1093` relabelled "Room tone (no origin)". `page.tsx:1157` explicit `global_playback: false` can go. Parallel: no.
29. [x] Foley: `FoleySoundEvent.points: list[list[float]] = []` for wide openings; prompt rules: every bed with an origin gets a position at the grille, window or machine; outdoor sound = outdoor level minus window reduction; opening wider than about 3 m → 2-4 points. Code splits the entry (new helper in `backend/utils/`, called after `_expand_foley_recurrences`). Room tone without origin keeps `spatial: false`. Parallel: yes with 28.
30. [x] Global room tone at field level: `toOmniFilter` scales the W filter to unit energy; `AmbisonicIRMode` omni bank, `AnechoicMode`, `ResonanceMode`, `SoundscapeExporter` use the same rule. Parallel: yes.
31. [x] Optional HVAC calibration: pure `levelForRoomTarget(targetDbA, gains, profile)` in `lib/acoustics/speech-metrics.ts`; action on a background sound card when the active simulation holds its source ("Set for NR 30 ≈ 35 dB(A) at the listeners"). Test first. Depends on Phase 2 data. Parallel: yes.
32. [ ] `.cursor/rules/sound-rendering.mdc`; gates; `/code-review`; publish.

### Phase 6 — Live STI and SPL (PR `feat/live-speech-sti`)
33. [x] Failing tests. New `frontend/src/lib/acoustics/speech-metrics.test.ts`: reads `backend/tests/fixtures/room_acoustics/sti_vectors.json` and matches `sti.py` to 1e-4; talker reclassified as background leaves the talkers and stays as noise; muted sound leaves both; turn-taking partner has overlap ≈ 0; continuous bed overlap 1; two talkers at one source share the pair; band-limited pair gives null. Add the fixture path to the frontend path filter in `.github/workflows/pr-checks.yml`. Parallel: no.
34. [x] `lib/acoustics/speech-metrics.ts` (pure): `bandLevelsAtReceiver`, `receiverSpl`, `talkerSti`, `receiverSti`, mirrors `sti.py` constant for constant. New hook `hooks/useListenerMetrics.ts` built like `useSourceLevels` (`computeMuteSolo`, `collapseVariantsToOne`, `soundsAtSources`, `sound-activity.ts`). Parallel: no.
35. [x] Result card. New `components/layout/sidebar/acoustics/ListenerMetricsBlock.tsx`: headline mean over receivers, "live" mark, one row per receiver (STI, SPL), selected pair from `useAcousticPathsStore` highlights the row and expands per-talker rows, talkers at the selected source marked. `SimulationResultContent.tsx`: "Room" = `AcousticMetricsTable` without STI; block hidden with a "re-run to get STI and SPL" note when the run has no `speech_transfer`; hidden for import-IR cards. Parallel: yes after 34.
36. [x] Grid heatmap. `types/gridHeatmap.ts`, `GRID_HEATMAP.PARAMETERS` gain `sti` and relabel `spl` "SPL dB(A)"; `grid-heatmap.ts::gridHeatmapValues` computes both through `speech-metrics.ts`; `GridHeatmapResults.tsx`, `ColorScale`; `hooks/useGridRunState.ts` loads `speech.bin`. STI option disabled on old documents. Parallel: yes after 34.
37. [x] Remove the per-pair noise-free STI: `sti` leaves `acoustic_parameters` output, `ACOUSTIC_METRICS`, `AcousticParameters`, `BandMetricKey`, IR preview. Old results with `sti` load. knip + vulture exit 0. Parallel: yes.
38. [x] Share view: the block is read-only and uses only `/api/public/*` data; test with `filter_soundscape`. Gates; `/code-review`; publish.

### Phase 7 — Docs (with the PR that makes each true)
39. [ ] `ARCHITECTURE.md` § Key data flows: level chain and live listener metrics. New `docs/reference/levels-and-speech-metrics.md` (formulas, constants, sources). `docs/reference/project-file.md`: new scene fields, version 1.1. `.cursor/rules/`: `audio-generation.mdc`, `sound-rendering.mdc`, `acoustic-results.mdc`, `acoustic-sim.mdc`, `acoustic-engines.mdc`, `daw-timeline.mdc`, `persistence.mdc`, `share-view.mdc` where they name dBFS levels, bed bands, the bed auto-level, C80/D50/G or the CA Analyser; then `scripts/sync_claude_rules.py`. Ask before adding glossary rows ("level at 1 m", "listener metrics", "room acoustics analyser"). Nothing about CA's future in `AGENTS.md`. Run `check_doc_paths.py`, `check_css_tokens.py`, `gen_code_map.py --check` (after `git add`), `sync_claude_rules.py --check`.

Order: Phase 1 → 2 → 6 need each other. 3 → 4 → 5. Phase 6 needs 2, 3 and 5. Phases 1-2 and 3-4 can run in two worktrees at once.

## Risks / open questions
- R1. Levels come from the orchestrator LLM today (`OrchestrateLLMEntry.spl`), not from foley; `FoleySoundEvent` has no level field. The plan moves the estimate to foley and lets code fill `spl`. The orchestrator LLM then sets no level. Confirm.
- R2. Scenario beds are already positioned (`page.tsx:1157` sets `global_playback: false`), and simulations already take every scene sound as a source. `DEFAULT_ENABLED: true` only affects hand-made background cards. Phase 5 is smaller than expected.
- R3. A global bed in IR mode is convolved with the W channel of its own pair IR, so its level changes with the listener. "Same everywhere" needs the unit-energy filter of step 30.
- R4. The heatmap's single `spl` sums seven bands that are each 0 dB at 1 m: +8.5 dB in the free field at 1 m. The new per-band chain (file spectrum x band gain) removes this. Old SPL maps will read lower.
- R5. Early and late band energies were discussed, but nothing uses them once U50 is dropped, and C50 per band plus the band gain give them back. The plan does not store them.
- R6. The CA Analyser leans on pyfar and pyrato (band design, onset search, Schroeder integration, regression, STI reduction). Matching "to rounding" means porting those parts too; the onset search is the delicate one. Fixtures record onsets and SOS so a mismatch is located fast.
- R7. Whisper has no level in ISO 9921. 45 dB(A) is a placeholder; cite a source or the user picks the value. The Lombard slope source (Lazarus 1986; ISO 9921 Annex A) must be checked against the text before it goes in a docstring. Same for the masking and threshold tables of IEC 60268-16:2020 Annex A.
- R8. Base Level is the digital calibration level of files and cancels out in playback. The plan hides it and adds "Listening gain" instead. Confirm.
- R9. Headroom is physical: a door slam at 90 next to speech at 60 will hit the limiter at a comfortable speech loudness. The plan shows "limiting" but does not prevent it.
- R10. SPL is defined here as LAeq over the scene (time shares). The current map adds all sounds as if they played at once. Confirm LAeq.
- R11. Band-limited wave runs (PFFDTD below fmax) cannot give STI; the row shows "–" with a reason. Uploaded IRs have no known scale: no SPL or STI.
- The 4 ms bins of grid points limit MTF accuracy at 12.5 Hz slightly; step 9 bounds the error at 0.02.
- Talker = speech card. Speech cards use one variant per line, so the "selected variant only" rule of `useSourceLevels` must not silence the other lines in the STI.
- The level profile is measured on the stored file through one route, not inside each writer. A trim or FX save makes a new file and a new measurement.
- Removing "Normalize IR" may hurt import-IR cards with odd scales; check the import gain slider covers it.
- `soundVolumes` unit change: check whether the map is persisted in localStorage before choosing migrate or drop.
- Backend comment at constants.py:98 names `TTS_STYLE_PRESETS` in the frontend; it does not exist. Fix the comment.
- Production: no new package. Removing CA itself is not part of this plan.

## Log
- 2026-12-18: plan written (Fable planner) from the decisions taken with the user in one design session. No code yet. User decisions: dB(A) at 1 m for all sounds, positioned beds (global only for room tone), free scenarist with a reference ladder (no venue list), per-sound talker detection, other talkers count as noise weighted by speaking-time overlap, metric set T30/EDT/C50/STI + one SPL of all categories, own analyser ported from compas_acoustics PR 67, nothing added to AGENTS.md.
- 2026-12-18: Phases 1-6 done and merged into `feat/live-speech-sti`: PR #134 (phase 1, own analyser), #136 (phase 2, per-pair speech data), #137 (phase 3, calibrated dB(A) levels), #138 (phase 4, LLM levels), #140 (phase 5, positioned beds), #141 (phase 6, live STI and SPL), each with its review fixes (old scenes keep their balance when level profiles load, a level awaiting its A correction is saved as dBFS only, raw ambisonic exports skip the listening gain, one prompt per part of a wide opening and of the crowd bed). Step 31 (room target) landed in phase 6.
- 2026-12-18: Docs written (Phase 7): ADR `docs/decisions/2026-12-dba-at-1m-replaces-dbfs.md` (step 21), `docs/reference/levels-and-speech-metrics.md`, `ARCHITECTURE.md` § Key data flows ("Levels and listener metrics"), `docs/reference/project-file.md` (scene version 1.1). Still open: the `.cursor/rules` edits of steps 8, 26, 32 and 39 (`audio-generation`, `sound-rendering`, `acoustic-results`, `acoustic-sim`, `acoustic-engines`, `daw-timeline`, `persistence`, `share-view`, then `sync_claude_rules.py`), the glossary rows (ask the user first), and R7 (whisper 45 dB(A), Lombard slope and IEC 60268-16 tables not checked against the texts). Status stays active.
