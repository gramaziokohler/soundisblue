"""Room-acoustic parameters of binned energy (a grid point's energy map), without an impulse response.

The heatmap of a grid listener (services/grid_heatmap_service.py) has, per point and source, the energy per
octave band in time bins (the ray tracer's 4 ms bins, the image sources added at their arrival). ISO 3382-1's
energy parameters read straight off it:

* decay times from the backward-integrated energy (Schroeder) fitted by least squares over a range
  (EDT 0 to -10 dB, T30 -5 to -35 dB), scaled to 60 dB; T30 falls back to T20 (-5 to -25 dB) where the
  curve does not reach -35 dB, as ``acoustic_parameters``;
* C50 (dB) split at 50 ms after the first arrival, the bin holding the split counted pro rata;
* the level of a 0 dB source at 1 m (package scale: the free field at 1 m is 1 / (16 pi^2)).

The bins limit the split time to 4 ms; the IR rendered for a point is measured on its own by the
app's analyser (utils/acoustic_measurement.py) when it is selected.
"""

from __future__ import annotations

from typing import Optional, Sequence

import numpy as np

# The package-scale free field of a 0 dB source at 1 m: 10 log10 of energy times this is its level in dB
PACKAGE_LEVEL_FACTOR = 16.0 * np.pi**2


def decay_time(edc_db: np.ndarray, times: np.ndarray, start_db: float, stop_db: float) -> Optional[float]:
    """The 60 dB decay time of a backward-integrated curve (dB re its start) fitted from -``start_db`` to
    -``stop_db``; None when the curve does not reach the range's end or does not decay."""
    if not np.isfinite(edc_db).any() or np.nanmin(edc_db) > -stop_db:
        return None
    fit = (edc_db <= -start_db) & (edc_db >= -stop_db)
    if np.count_nonzero(fit) < 2:
        return None
    slope = float(np.polyfit(times[fit], edc_db[fit], 1)[0])
    return -60.0 / slope if slope < 0.0 else None


def _split(row: np.ndarray, bin_size: float, at: float) -> tuple[float, float]:
    """``(energy before at, energy after)`` of one band's bins, the bin holding ``at`` split pro rata."""
    k = at / bin_size
    whole = int(np.floor(k))
    if whole >= row.size:
        return float(row.sum()), 0.0
    early = float(row[:whole].sum() + row[whole] * (k - whole))
    return early, float(row.sum()) - early


def _ratio_db(early: float, late: float) -> Optional[float]:
    return 10.0 * np.log10(early / late) if early > 0.0 and late > 0.0 else None


def band_parameters(energy: np.ndarray, bin_size: float, t0: float, decay_ranges: dict) -> dict:
    """Per band, ``spl``, ``t30``, ``edt`` and ``c50`` of ``energy`` (bands, bins) whose time zero is ``t0``
    (s): ``{name: [value or None per band]}``. ``decay_ranges`` holds the ``edt``, ``t20`` and ``t30`` ranges;
    T20 only stands in for T30 where the curve does not reach the T30 range's end."""
    energy = np.asarray(energy, dtype=float)
    first = int(np.floor(t0 / bin_size))
    times = (np.arange(energy.shape[1]) + 0.5) * bin_size
    out: dict = {name: [] for name in ("spl", "t30", "edt", "c50")}
    for row in energy:
        total = float(row.sum())
        out["spl"].append(10.0 * np.log10(total * PACKAGE_LEVEL_FACTOR) if total > 0.0 else None)
        tail = row[first:]
        edc = np.cumsum(tail[::-1])[::-1]
        with np.errstate(divide="ignore", invalid="ignore"):
            edc_db = 10.0 * np.log10(edc / edc[0]) if edc.size and edc[0] > 0.0 else np.full(tail.size, np.nan)
        decay = {name: decay_time(edc_db, times[: tail.size], start, stop) for name, (start, stop) in decay_ranges.items()}
        out["t30"].append(decay["t30"] if decay["t30"] is not None else decay["t20"])
        out["edt"].append(decay["edt"])
        # the bins from the first arrival's on, with the split in seconds after it
        e50, l50 = _split(tail, bin_size, t0 - first * bin_size + 0.050)
        out["c50"].append(_ratio_db(e50, l50))
    return out


def single_numbers(bands: dict, centres: Sequence[float], over: Sequence[float]) -> dict:
    """The single numbers of :func:`band_parameters`' rows: the mean over the ``over`` bands (dB parameters and
    decay times alike, as the analyser), None when any of them is missing. The level is broadband: every band's
    energy added."""
    index = [int(np.argmin(np.abs(np.asarray(centres, dtype=float) - f))) for f in over]
    out = {}
    for name, rows in bands.items():
        if name == "spl":
            present = [v for v in rows if v is not None]
            out[name] = float(10.0 * np.log10(np.sum(10.0 ** (np.asarray(present) / 10.0)))) if present else None
            continue
        values = [rows[i] for i in index]
        if any(v is None for v in values):
            out[name] = None
            continue
        out[name] = float(np.mean(values))
    return out
