# Levels and speech metrics

How a sound's level, the level at a listener, the speech transmission index (STI) and the sound pressure level (SPL)
are defined and computed. Decisions and reasons: `docs/decisions/2026-12-dba-at-1m-replaces-dbfs.md` and
`docs/decisions/2026-12-own-room-acoustics-analyser.md`. Saved fields: `docs/reference/project-file.md`. Plan:
`docs/plans/2026-12-18-calibrated-levels-speech-sti.md`.

Every constant below has one home on each side; the backend one and the frontend one mirror each other.

## Level scale

A sound has one level, `level_dba`: dB(A) at 1 m from its source. A global room tone (no origin) has dB(A) in the room,
the same at every listener. dBFS is only the calibration base of a file and the playback gain derived from the level.

| Constant | Value | Where |
| --- | --- | --- |
| `SOURCE_LEVEL.SPL_AT_0_DBFS` / `SPL_AT_0_DBFS` | 98 dB(A) at 1 m for a sound at 0 dBFS (fixed anchor) | [`frontend/src/utils/constants.ts`](../../frontend/src/utils/constants.ts), [`backend/config/constants.py`](../../backend/config/constants.py) |
| `LEVEL_DBA` / `LEVEL_DBA_MIN`, `LEVEL_DBA_MAX` | 20 to 110 dB(A) | same |
| `LEVEL_DBA.CLAMP` / `LEVEL_DBA_CLAMP` | speech 35-85, event 30-105, background 20-80 | same |
| `LEVEL_DBA.DEFAULTS` / `LEVEL_DBA_DEFAULTS` | speech 60, event 65, background 40 | same |
| `LEVEL_DBA.MAX_GAIN_OVER_BASE_DB` | playback gain is at most +30 dB over the file | `constants.ts` |
| `DEFAULT_DBFS` | -18: calibration base of the files (`globalBaseDbfs`) | `constants.ts` |
| `TARGET_LOUDNESS_LUFS` | -20 LUFS: loudness of a calibrated file | `constants.py` |
| `LISTENING_GAIN` | new scene +20 dB, range -20 to +40 dB | `constants.ts` |

## Playback gain

[`frontend/src/lib/audio/utils/calibrated-level.ts`](../../frontend/src/lib/audio/utils/calibrated-level.ts),
`playbackGainDb` and `playbackGain`:

    gain_db = (level_dba - 98) - base_dbfs - a_correction_db        (linear gain = 10^(min(gain_db, 30) / 20), never below 0)

`a_correction_db` is 0 until the file's level profile is measured. With 0 the gain equals the old
`volume_dbfs - base`, so `level_dba = volume_dbfs + 98` (`legacyDbfsToDbA`) keeps a migrated scene sounding the same.

The per-sound level playback applies is `levelResolver` in the same file: the sound's fader (`soundVolumes`), else a
variant of the same prompt, else its own `level_dba`, plus the relative dB of its sound group's fader.

Signal chain after the gain: mode master, scene listening gain (`AudioOrchestrator`, a gain node right before the
limiter; ramp `AUDIO_CONTROL.LISTENING_GAIN_RAMP_SEC`), limiter (`AUDIO_CONTROL.LIMITER`), output. The master slider
stops at unity (`MASTER_VOLUME.MAX = 1`), which is why the listening gain exists. A raw ambisonic export skips the
listening gain (`mixExportListeningGainDb` in
[`mix-export-order.ts`](../../frontend/src/lib/audio/utils/mix-export-order.ts)).

## Level profile of a file

[`backend/utils/loudness.py`](../../backend/utils/loudness.py), `measure_level_profile`, served by
`POST /api/sounds/level-profiles` (at most `LEVEL_PROFILES_MAX_FILES` = 200 files; the frontend asks
`LEVEL_PROFILE.BATCH_FILES` = 20 at a time). Both numbers are measured over the same gated blocks as
`measure_loudness_lufs` (BS.1770; absolute gate `LOUDNESS_ABSOLUTE_GATE_LUFS` = -70 LUFS), so the silences of a sparse
sound count as little as they do in its calibration:

- `a_correction_db` = A-weighted level of the active blocks minus their gated LUFS. A 1 kHz tone gives 0.
- `octave_db[k]` = unweighted level of octave band k (125 Hz to 8 kHz, the bank of `room_acoustics/filters.py`, filtered
  causally) minus the A-weighted level. `null` for every band when the sampling rate cannot hold the 8 kHz band.
- Both are rounded to `LEVEL_PROFILE_DECIMALS` = 2. A tiny noise (`LEVEL_PROFILE_DITHER_RMS` = 1e-20) is added first, so
  digital silence does not slow the filters through subnormal numbers.

A-weighting: `a_weighting_sos` (IEC 61672-1:2013 Annex E, bilinear transform; within 0.05 dB of the standard up to 4 kHz
at 48 kHz, 0.5 dB under at 8 kHz). The browser uses the nominal octave values `SPEECH_METRICS.A_WEIGHTING_DB`
(-16.1, -8.6, -3.2, 0, +1.2, +1.0, -1.1 dB; IEC 61672-1:2013 Table 3).

A sound without a complete profile is taken as flat in the live metrics: the same value in every band, such that the
A-weighted sum equals its level (about its level minus 7 dB per band).

## Where the levels come from

### Foley agent: reference ladder

`LEVEL_REFERENCE_LADDER_DBA` in [`backend/config/constants.py`](../../backend/config/constants.py) is quoted in the foley
prompt (`llm_service._level_ladder_rules`). Typical A-weighted levels at 1 m, dB(A): HVAC supply grille 35-45,
refrigerator or fan 40-50, keyboard typing 50-60, footsteps on a hard floor 55-65, cup or plate set on a table 60-70,
coffee machine 65-75, street traffic outside a window 65-75, door closing 70-80, door slam 80-90. They anchor sources,
not places; the agent interpolates for any other source. The rule: the level at 1 m from the source, not at the listener.

An outdoor sound heard through an opening is the outdoor level minus `OPENING_REDUCTION_DB`: closed window 30 dB, tilted
window 15 dB, open window 10 dB. These are orders of magnitude of a facade's insulation, not measurements of a given
window. The agent's `levelDbA` is clamped to the category band; an older result without it keeps its `spl` text
(`parseLevelDbA`: "62 dB(A)", or "-18 dBFS" read as 80).

### Positioned beds

A bed with an origin has a position at the grille, window or machine. An opening wider than `FOLEY_WIDE_OPENING_M` = 3 m
comes with 2 to `FOLEY_POINTS_MAX` = 4 points. [`backend/utils/foley_points.py`](../../backend/utils/foley_points.py),
`split_foley_points`, makes one entry per point at `level - 10·log10(N)` (rounded to `FOLEY_POINT_LEVEL_DECIMALS` = 1),
so the energy sum of the N uncorrelated parts is the agent's level; each part after the first gets
`FOLEY_POINT_PROMPT_DETAIL` added to its prompt so the files differ.

The crowd murmur bed ([`frontend/src/utils/crowdBed.ts`](../../frontend/src/utils/crowdBed.ts), `crowdLevelDbA`) is
`CROWD_BED.PERSON_LEVEL_DBA` (60, normal effort) + `10·log10(N)` dB(A) at 1 m for N silent people, clamped to the
background band, split over up to `CROWD_BED.MAX_POINTS` = 3 points spread over the speakers' places, each at
`-10·log10(points)`.

A global room tone (`GLOBAL_SOURCE.DEFAULT_ENABLED` = false: only an explicit "Room tone (no origin)") is encoded
omnidirectionally. With an IR, the W filter is scaled to unit energy (`toOmniFilter` in
[`global-source.ts`](../../frontend/src/lib/audio/utils/global-source.ts)) times `GLOBAL_SOURCE.OMNI_LEVEL_GAIN` per
ambisonic order: the room adds colour and reverb, not level, so the level is the same for every listener.

### Speech: vocal effort and Lombard effect

`SPEECH_EFFORT_LEVELS_DBA` (`backend/config/constants.py`) maps a delivery style to a vocal effort, by keyword in the
lower-cased style (first matching row; no keyword = normal):

| Effort | dB(A) at 1 m | Source |
| --- | --- | --- |
| whisper | 45 | placeholder, not in ISO 9921 (see Open checks) |
| relaxed | 54 | ISO 9921:2003 Table A.1 |
| normal | 60 | ISO 9921:2003 Table A.1 |
| raised | 66 | ISO 9921:2003 Table A.1 |
| loud | 72 | ISO 9921:2003 Table A.1 |
| shouted (very loud) | 78 | ISO 9921:2003 Table A.1 |

The effort key goes to the frontend as `OrchestrateEntry.effort`. Then
[`frontend/src/lib/acoustics/lombard.ts`](../../frontend/src/lib/acoustics/lombard.ts) raises normal and raised speech
(`LOMBARD.EFFORTS`), called from `applyLombardRaise` in `soundscapeStore.ts`, per scene, and skipped when the user moved
the fader of the card:

    L_bg  = 10·log10 Σ 10^((L_n - 20·log10(max(1 m, d))) / 10)     over the continuous background sources of the scene
                                                                   (a global room tone: no distance loss)
    raise = clamp(0.5 · (L_bg - 45), 0, 12)  dB                    LOMBARD: SLOPE_DB_PER_DB, ONSET_DBA, MAX_RAISE_DB

The raised level is clamped to the speech band. Source: Lazarus 1986 (Applied Acoustics 19) and ISO 9921:2003 Annex A
(see Open checks).

## Pair data of a simulation

Each source-receiver pair returns, from `measure_ir` in
[`backend/utils/acoustic_measurement.py`](../../backend/utils/acoustic_measurement.py), next to `acoustic_parameters`
and `acoustic_parameters_bands`, a block `speech_transfer = { bands, mtf, gain_db }`:

- `bands`: 125, 250, 500, 1000, 2000, 4000, 8000 Hz.
- `mtf`: noise-free modulation transfer function, 7 bands x 14 modulation frequencies (0.63 to 12.5 Hz in thirds of an
  octave; IEC 60268-16:2020), 3 decimals (`SPEECH_TRANSFER_MTF_DECIMALS`). Indirect method of Schroeder 1981:
  `m_k(F) = |Σ_t h_k(t)² e^(-j2πFt)| / Σ_t h_k(t)²`
  ([`mtf.py`](../../backend/utils/room_acoustics/mtf.py), `mtf_from_ir`; the response is zero-padded to 1.6 s).
- `gain_db[k]`: band energy of the IR divided by the band energy of a unit impulse through the same filter
  ([`energy.py`](../../backend/utils/room_acoustics/energy.py), `band_gains`), 2 decimals. On the app's 1/r scale a unit
  impulse is the free field at 1 m: 0 dB in every band there.
- A band above a band limit (PFFDTD `band_limit_hz`), or without energy, is `null`. An uploaded IR has no `gain_db`
  (its scale is unknown).

A grid point has no IR but its energy per band in 4 ms bins: `mtf_from_binned_energy` gives the same sum over the bins
(a bin of width d smooths the MTF by sinc(F·d), below 0.5 % at 12.5 Hz for 4 ms; the test bounds the error at 0.02).
Per grid one file `grid_<grid id>_speech.bin` (`write_speech` in
[`grid_heatmap_store.py`](../../backend/services/grid_heatmap_store.py)): a little-endian uint32 with the header's
length, the header (UTF-8 JSON: format `sib-grid-speech-1`, sources, points, bands, modulation frequencies, shape,
quantisation), then uint8 values in C order (sources, points, 7, 14), each `round(m · 254)`, 255 for missing
(`GRID_SPEECH_SCALE`, `GRID_SPEECH_MISSING`). Band gains of a grid are the `bands.spl` rows of the heatmap document.
Route: `GET /api/pyroomacoustics/grid-speech/{simulation_id}/{grid_id}`.

## Live metrics at a listener

[`frontend/src/lib/acoustics/speech-metrics.ts`](../../frontend/src/lib/acoustics/speech-metrics.ts) is pure; the hook
`useListenerMetrics` gathers the scene (mute, solo, selected variants, category, timeline) and the pairs of the active
run. A fader, mute, solo or timeline change only recomputes numbers.

**Band level of sound n at listener r**, per octave band k:

    L(n,k) = level_dba(n) + octave_db(n,k) + gain_db(s(n) → r, k)

`level_dba(n)` is the level as playback resolves it. A global room tone uses gain 0 in every band.

**SPL** (dB(A), LAeq over the scene) of every audible sound of every category:

    SPL(r) = 10·log10 Σ_n share(n) Σ_k 10^((L(n,k) + A_k) / 10)

`share(n)` is the part of the scene time in which n plays
([`sound-activity.ts`](../../frontend/src/lib/acoustics/sound-activity.ts)).

**Talker.** One speech card (all its lines) at one simulated source; its position picks the pair. Several talkers at
one source (a dialog) share the pair.

**STI for talker T at r.** Speech S_k = T's band levels over its speaking time. Noise N_k = every other audible sound,
other talkers included, each weighted by `overlap = |T active ∩ n active| / |T active|`: a continuous bed has overlap 1,
a turn-taking partner about 0. Then per band and modulation frequency, with the terms of IEC 60268-16:2020 Annex A:

1. Ambient noise (A.2.3): `m' = mtf_k(F) / (1 + N_k / S_k)`.
2. Auditory masking and absolute reception threshold (A.2.4, Tables A.2 and A.3):
   `m'' = m' · I_k / (I_k + I_am,k + I_rt,k)`, with `I_k` the speech plus noise intensity of band k,
   `I_am,k = I_(k-1) · 10^(L_a,k / 10)` the masking by the band below (none at 125 Hz), `L_a,k` from the level of band
   k-1: `0.5 L - 65` below 63 dB, `1.8 L - 146.9` from 63 to 67 dB, `0.5 L - 59.8` from 67 to 100 dB, -10 from 100 dB;
   `I_rt,k = 10^(A_k / 10)` with A_k = 46, 27, 12, 6.5, 7.5, 8, 12 dB (125 Hz to 8 kHz). `m''` is limited to [0, 1].
3. Reduction (A.2.1): effective SNR `10·log10(m'' / (1 - m''))` clipped to +-15 dB, transmission index
   `(SNR + 15) / 30`, modulation transfer index MTI_k = mean over the 14 modulation frequencies.
4. `STI = Σ α_k MTI_k - Σ β_k √(MTI_k MTI_(k+1))`, at most 1. Male weights (Table A.1): α = 0.085, 0.127, 0.230, 0.233,
   0.309, 0.224, 0.173; redundancy β = 0.085, 0.078, 0.065, 0.011, 0.047, 0.095.

**Listener STI** = the talkers' mean weighted by speaking time; the per-talker values stay in the result. A pair with a
`null` band gives no STI or SPL (`band-limited`); a pair without `gain_db` gives neither (`unknown-scale`); a sound at no
simulated source is left out and listed in `unplacedIds`.

The same terms exist in two languages, constant for constant: `backend/utils/room_acoustics/sti.py`
(`MALE_ALPHA`, `MALE_BETA`, `MASKING_LEVEL_PIECES`, `RECEPTION_THRESHOLD_DB`) and `SPEECH_METRICS` in `constants.ts`.
Both pass `backend/tests/fixtures/room_acoustics/sti_vectors.json` (made by `gen_sti_vectors.py` next to it) to 1e-4.

**Set a level for a room target** (`levelForRoomTarget`): the level at 1 m a positioned background source needs for the
mean SPL over the listeners, from it alone, to be a target (default `ROOM_TARGET_LEVEL.DEFAULT_DBA` = 35 dB(A), "NR 30").

## Room parameters

T30 (falling back to T20, flagged `t30_from_t20`), EDT and C50 per octave band come from `RoomAnalyser`
([`backend/utils/room_acoustics/`](../../backend/utils/room_acoustics/)): octave bank order 14 (IEC 61260-1:2014), onset
by the 20 dB criterion, Schroeder integration (Schroeder 1965), regression per ISO 3382-1:2009 and ISO 3382-2:2008.
Validation against the recorded compas_acoustics values:
`docs/decisions/2026-12-own-room-acoustics-analyser.md`.

## Sources

- ISO 9921:2003, Ergonomics: Assessment of speech communication (Annex A: vocal effort levels, Lombard effect).
- IEC 60268-16:2020, Sound system equipment: Objective rating of speech intelligibility by speech transmission index
  (Annex A: STI computation; Section 6: MTF, indirect method).
- IEC 61672-1:2013, Electroacoustics: Sound level meters (A-weighting).
- IEC 61260-1:2014, Octave-band and fractional-octave-band filters.
- ISO 3382-1:2009, ISO 3382-2:2008, Acoustics: Measurement of room acoustic parameters.
- ITU-R BS.1770: loudness measurement and gating (as used by `measure_loudness_lufs`).
- Lazarus, H. 1986, Applied Acoustics 19 (the Lombard slope; title and page not checked, see Open checks).
- Schroeder, M. R. 1965, "New method of measuring reverberation time", J. Acoust. Soc. Am. 37; 1981, "Modulation transfer
  functions: definition and measurement", Acustica 49.
- Houtgast, T. and Steeneken, H. J. M. 1985, "A review of the MTF concept in room acoustics and its use for estimating
  speech intelligibility in auditoria", J. Acoust. Soc. Am. 77.

## Open checks

Plan risk R7. Nobody has compared these with the text of the standards; the standards are not in the repository.

- **Whisper, 45 dB(A) at 1 m, is a placeholder.** ISO 9921 has no whisper level. It is 15 dB under normal talk, an
  assumption. A source or the user's value should replace it (`SPEECH_EFFORT_LEVELS_DBA`).
- **The Lombard slope and onset** (0.5 dB per dB above 45 dB(A), at most 12 dB) are the commonly cited values, attributed
  to Lazarus 1986 and ISO 9921 Annex A in the code comments. They were not checked against either text. The 12 dB
  ceiling and the restriction to normal and raised effort are this project's choices.
- **The IEC 60268-16:2020 tables** (A.1 weights, A.2 masking, A.3 thresholds) were written from the tables as the author knew
  them, and agree with the worked example of the Architectural Institute of Japan benchmark B32 (see `gen_sti_vectors.py`). The
  pyrato implementation reads the masking differently (from the speech level of band k itself, and `L - 10` from
  100 dB), so only the cases where both agree are cross-checked; the others are the script's own. The shared vectors
  show that the two implementations here agree with each other, not that they equal the standard.
- **Opening reductions and the source ladder** are orders of magnitude, not measured values.
- **Band-limited wave runs** (PFFDTD below its max frequency) cannot give an STI; the row shows "-" with a reason.
