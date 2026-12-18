# Ported from compas_acoustics (analyser.py: Analyser.__init__ onset, _band_from_onset, reverberation_times,
# decay_curves, reliability, _nonlinearity, decay_end; gramaziokohler/compas_acoustics PR 67), Copyright (c) 2025
# Gramazio Kohler Research, ETH Zurich, MIT License; the onset from pyfar (dsp.find_impulse_response_start),
# Copyright (c) 2020 The pyfar developers, MIT License; the Schroeder integration and the regression from pyrato
# (edc.schroeder_integration, parameters.reverberation_time_linear_regression), Copyright (c) 2021-2023 Marco
# Berzborn - Institute of Technical Acoustics, Copyright (c) 2023 The pyfar developers, MIT License.
# Permission notice: utils/room_acoustics/__init__.py.
"""The energy decay of an impulse response: onset, decay curves, decay times and their reliability.

* Onset: the last sample before the first one within 20 dB of the squared maximum, the 20 dB criterion of
  ISO 3382-1:2009 (p. 22, A.3.4).
* Decay curve: Schroeder's backward integration (M. R. Schroeder, "New method of measuring reverberation time",
  J. Acoust. Soc. Am. 37(3), 1965) of a zero-phase octave band from the direct sound.
* Decay times: least-squares line over EDT 0 to -10 dB (taken as -0.1 to -10.1 dB, after pyrato), T20 -5 to
  -25 dB, T30 -5 to -35 dB, extrapolated to 60 dB (ISO 3382-1:2009, 3.4 and A.2).
* Reliability: the usable decay range and the non-linearity ``xi = 1000 (1 - r^2)`` of ISO 3382-2:2008 Annex B.
"""

from __future__ import annotations

import numpy as np

from utils.room_acoustics.filters import RING_PAD_S, filter_until_rung_out

# ISO 3382-1:2009 p. 22: the direct sound starts where the squared response first comes within 20 dB of its peak
ONSET_THRESHOLD_DB = 20.0
# The lead of the zero-phase bands before the response, so that their two-sided ringing is kept (CA's choice), s
_ZERO_PHASE_LEAD_S = 0.1
# Regression ranges in dB re the start of the decay curve (pyrato's EDT range; ISO 3382-1:2009 for T20 / T30)
DECAY_RANGES_DB = {"EDT": (-0.1, -10.1), "T20": (-5.0, -25.0), "T30": (-5.0, -35.0)}
_DECAY_DB = 60.0
# Reliability (compas_acoustics' margins): the drop a decay time needs at 90 % of the curve, and the lower end of
# the non-linearity's range per decay time (ISO 3382-2:2008 Annex B)
_USABLE_AT = 0.9
RELIABLE_RANGE_DB = {"EDT": 20.0, "T20": 35.0, "T30": 45.0}
_NONLINEARITY_RANGE_DB = {"T20": (-5.0, -25.0), "T30": (-5.0, -35.0)}
NONLINEARITY_LIMIT = 10.0   # per mille, ISO 3382-2:2008 Annex B


def impulse_response_start(ir: np.ndarray, threshold_db: float = ONSET_THRESHOLD_DB) -> int:
    """The sample before the first one whose energy is within ``threshold_db`` of the peak energy (0 when that
    is the first sample): the start of an impulse response by ISO 3382-1:2009's 20 dB criterion, as pyfar's
    ``find_impulse_response_start``."""
    energy = np.asarray(ir, dtype=float) ** 2
    peak_index = int(np.argmax(energy))
    if peak_index == 0:
        return 0
    before = energy[: peak_index + 1] / energy[peak_index]
    above = np.flatnonzero(before >= 10.0 ** (-threshold_db / 10.0))
    return max(0, int(above[0]) - 1) if above.size else 0


def zero_phase_band(ir: np.ndarray, sos: np.ndarray, ring: int, fs: int) -> tuple[np.ndarray, np.ndarray, int]:
    """The causal and the zero-phase (forward-backward) octave band of ``ir`` from ``_ZERO_PHASE_LEAD_S`` before
    it, padded :data:`RING_PAD_S` after it.

    Returns:
        ``(forward, zero_phase, lead)``: both over the padded length, and the lead in samples. ``forward[lead:]``
        is the causal band of ``ir`` itself, bit for bit: the filter starts from rest on the leading zeros.
    """
    lead = int(round(_ZERO_PHASE_LEAD_S * fs))
    padded = np.concatenate([np.zeros(lead), np.asarray(ir, dtype=float), np.zeros(int(RING_PAD_S * fs))])
    forward = filter_until_rung_out(sos, ring, padded)
    zero_phase = filter_until_rung_out(sos, ring, forward[::-1])[::-1]
    return forward, zero_phase, lead


def schroeder_curve(band: np.ndarray) -> np.ndarray:
    """The energy left after each sample, ``sum_{t' >= t} h(t')^2`` (Schroeder 1965), as pyrato's
    ``schroeder_integration``."""
    return np.flip(np.nancumsum(np.flip(np.abs(band) ** 2)))


def decay_time(edc: np.ndarray, fs: int, key: str) -> float:
    """``key`` (EDT, T20, T30) of a decay curve normalised to 1 at its start: the least-squares line between the
    samples nearest the range's two ends, extrapolated to 60 dB (pyrato's
    ``reverberation_time_linear_regression``). Raises ValueError when the curve has no energy or is too short."""
    upper, lower = DECAY_RANGES_DB[key]
    with np.errstate(divide="ignore", invalid="ignore"):
        edc_db = 10.0 * np.log10(np.abs(edc))
    times = np.arange(edc.size) / fs
    i_upper = int(np.nanargmin(np.abs(upper - edc_db)))
    i_lower = int(np.nanargmin(np.abs(lower - edc_db)))
    design = np.vstack([times[i_upper:i_lower], np.ones(i_lower - i_upper)]).T
    gradient, _ = np.linalg.lstsq(design, edc_db[i_upper:i_lower], rcond=None)[0]
    with np.errstate(divide="ignore"):
        return float(-_DECAY_DB / gradient)


def reverberation_times(bands: list, fs: int, length: int) -> dict:
    """EDT, T20 and T30 per band (ISO 3382-1:2009), each to 2 decimals, NaN where the band cannot give them.

    ``bands`` holds per band the zero-phase band from the onset and the index of the direct sound in it;
    ``length`` is the number of samples from the onset to the last non-zero sample of the response. The Schroeder
    curve runs from the direct sound over ``length`` samples, normalised to 1 at its start; no noise compensation.
    """
    keys = ("EDT", "T20", "T30")
    results = {key: [] for key in keys}
    for band, direct in bands:
        edc = schroeder_curve(band[direct : direct + length])
        with np.errstate(divide="ignore", invalid="ignore"):
            edc = edc / edc[:1]
            try:
                values = [round(decay_time(edc, fs, key), 2) for key in keys]
            except (ValueError, IndexError, np.linalg.LinAlgError):
                # a band without energy, or too short to hold the regression range
                values = [np.nan] * len(keys)
        for key, value in zip(keys, values):
            results[key].append(value)
    return results


def decay_curves(bands: list, fs: int, length: int) -> list:
    """The decay curve per band that :func:`reverberation_times` evaluates, in dB, 0 at the direct sound."""
    curves = []
    for band, direct in bands:
        energy = np.cumsum(band[direct : direct + length][::-1] ** 2)[::-1]
        with np.errstate(divide="ignore", invalid="ignore"):
            curves.append(10.0 * np.log10(energy / energy[0]) if energy.size and energy[0] > 0 else np.full(energy.size, -np.inf))
    return curves


def nonlinearity(edc_db: np.ndarray, fs: int, high: float, low: float) -> float:
    """ISO 3382-2:2008 Annex B non-linearity, ``1000 (1 - r^2)`` per mille, of the decay curve between ``high``
    and ``low`` dB, to 2 decimals; NaN when the curve does not fall below ``low`` or holds fewer than three samples
    in the range."""
    inside = np.flatnonzero((edc_db <= high) & (edc_db >= low))
    if inside.size < 3 or not np.any(edc_db < low):
        return float("nan")
    r = np.corrcoef(inside / float(fs), edc_db[inside])[0, 1]
    return round(float(1000.0 * (1.0 - r * r)), 2)


def reliability(curves: list, fs: int, nonlinearity_limit: float = NONLINEARITY_LIMIT) -> dict:
    """How far each band's decay supports EDT, T20 and T30 (ISO 3382-1:2009; ISO 3382-2:2008 Annex B).

    A response cut at a fixed length bends its decay curve down at the end, so the usable range is the drop
    reached at 90 % of the curve. EDT needs 20 dB of it, T20 35 dB and T30 45 dB (the range and 10 dB to spare,
    compas_acoustics' margins); T20 and T30 also need a non-linearity at most ``nonlinearity_limit`` per mille.

    Returns:
        Per band ``range_db``, ``T20_xi`` and ``T30_xi`` (NaN where the range is not reached), ``EDT_reliable``,
        ``T20_reliable`` and ``T30_reliable``.
    """
    out = {"range_db": [], "T20_xi": [], "T30_xi": [], "EDT_reliable": [], "T20_reliable": [], "T30_reliable": []}
    for edc in curves:
        finite = edc[np.isfinite(edc)]
        usable = float(-edc[min(int(_USABLE_AT * edc.size), edc.size - 1)]) if edc.size else 0.0
        usable = usable if np.isfinite(usable) else (float(-finite.min()) if finite.size else 0.0)
        out["range_db"].append(round(usable, 1))
        for key, (high, low) in _NONLINEARITY_RANGE_DB.items():
            xi = nonlinearity(edc, fs, high, low)
            out[f"{key}_xi"].append(xi)
            out[f"{key}_reliable"].append(bool(usable >= RELIABLE_RANGE_DB[key] and np.isfinite(xi) and xi <= nonlinearity_limit))
        out["EDT_reliable"].append(bool(usable >= RELIABLE_RANGE_DB["EDT"]))
    return out


def decay_end(ir: np.ndarray, trim_db: float, margin: float = 0.05) -> int:
    """Samples of ``ir`` (channels, samples) until the Schroeder curve of all channels falls ``trim_db`` below
    its start, lengthened by the fraction ``margin``; the whole length when it never does.

    The length to keep of a response whose reverberation has decayed by ``trim_db``: it follows the room's decay,
    not the level of the direct sound.
    """
    ir = np.atleast_2d(np.asarray(ir, dtype=float))
    remaining = np.cumsum(np.sum(ir**2, axis=0)[::-1])[::-1]
    if remaining[0] == 0:
        return ir.shape[1]
    below = np.flatnonzero(remaining <= remaining[0] * 10 ** (-trim_db / 10))
    if not len(below):
        return ir.shape[1]
    return min(ir.shape[1], int(np.ceil(below[0] * (1 + margin))))
