# Own room-acoustics analyser replaces the compas_acoustics Analyser

Decided 2026-12-18 by the user; written the same day (plan `docs/plans/2026-12-18-calibrated-levels-speech-sti.md`,
Phase 1). Status: accepted. Code on `feat/own-analyser`.

## Context

Every impulse response the app produces or receives was analysed by the compas_acoustics (CA) `Analyser`, which leans
on pyfar and pyrato for the octave bank, the onset search, Schroeder integration, the decay regression and the STI.
The app is about to stop depending on CA. The next phases also need what the Analyser does not expose: the noise-free
modulation transfer function and the band gains of each source-receiver pair, so the frontend can compute STI with
noise and SPL live from the faders, mute and solo.

The user's own PR on CA (gramaziokohler/compas_acoustics#67, `feat/analysis`) had already made the Analyser 3-5x faster
with identical results: bands filtered only until their filter has rung out, zero-phase bands cached, one filter bank
per sampling rate, the MTF for all bands at once in blocks, parameter subsets, decay curves and a reliability report.

## Decision

A numpy/scipy-only package `backend/utils/room_acoustics/` (`filters`, `decay`, `energy`, `mtf`, `sti`, `analyser`)
with `RoomAnalyser(ir, fs, band_limit_hz=None)`. It ports PR 67's design and re-implements the pyfar/pyrato parts it
needs. CA and pyfar/pyrato are MIT: each ported file keeps their copyright lines and the full permission text is in
`__init__.py`. Docstrings cite ISO 3382-1:2009, ISO 3382-2:2008, IEC 61260-1:2014, IEC 60268-16:2020, Schroeder 1965
and 1981, Houtgast & Steeneken 1985.

`utils/acoustic_measurement.py` calls it for every IR. The metric set shrinks to what an architect reads for speech
spaces: T30 (falling back to T20 when the T30 decay is too short, flagged `t30_from_t20`), EDT, C50 and STI. C80
(music), D50 (the same information as C50), G (concert-hall strength, replaced later by calibrated SPL) and the
separate T20 heatmap are removed.

## Validation

CA's outputs on four reference responses (decaying noise RT 0.3 / 1.2 / 2.5 s and a simulated 5 x 4 x 3 m shoebox)
are recorded in `backend/tests/fixtures/room_acoustics/ca_reference.json`. `tests/test_room_acoustics.py` checks the
filter bank to 1e-12 and every metric, MTF, onset and reliability flag: deviation 0.0 on all of them. The tests run
without CA installed; the speed comparison uses CA only when it imports. Analysis plus reliability, best of 5:

| IR | Ours | CA |
| --- | --- | --- |
| decay 2.0 s | 142 ms | 201 ms |
| decay 2.5 s | 200 ms | 262 ms |
| decay 4.0 s | 392 ms | 514 ms |
| shoebox 1.0 s | 87 ms | 104 ms |

## Alternatives rejected

- Keep calling the CA Analyser: the app leaves CA, and the Analyser does not expose the per-pair data the live STI needs.
- Depend on pyfar/pyrato directly: they would stay only for a few functions, and PR 67 already bypassed most of them.
- Keep C80, D50 and G: they describe music halls or repeat C50; the result card is for speech-centred spaces.

## Consequences

- Old results that still hold `c80`, `d50` or `g` load; the readers ignore those keys, and a saved heatmap selection
  of a removed metric reads as no selection.
- When T30 falls back to T20, `t30_reliable` is true and the UI marks the value "from T20".
- Still CA-bound after this change: the CA simulation engine itself and the grid point IR renderer
  (`grid_point_ir_service`, `grid_heatmap_store`), which import pyfar through CA.
