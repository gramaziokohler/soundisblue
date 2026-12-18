# Ported from compas_acoustics (analyser.py: _octave_bank, _octave_bank_sos, _ring_length,
# _filter_until_rung_out; gramaziokohler/compas_acoustics PR 67), Copyright (c) 2025 Gramazio Kohler Research,
# ETH Zurich, MIT License; the band design from pyfar (dsp.filter.fractional_octave_bands,
# constants.fractional_octave_frequencies_exact), Copyright (c) 2020 The pyfar developers, MIT License.
# Permission notice: utils/room_acoustics/__init__.py.
"""The octave filter bank 125 Hz - 8 kHz and filtering until a band has rung out.

The bank is pyfar's energy-preserving fractional octave bank: per band, a Butterworth band-pass of order 14 in
second-order sections between the exact -3 dB cut-off frequencies of IEC 61260-1:2014 (Eq. 1-5, base-ten
octave ratio G = 10^(3/10), reference 1 kHz), a high-pass when the upper edge is above Nyquist. It meets class 1
of IEC 61260-1:2014 and is the bank of pyrato's STI (IEC 60268-16:2020) as well.
"""

from __future__ import annotations

from functools import lru_cache

import numpy as np
from scipy.signal import butter, sosfilt

# The octave bands of every parameter, nominal centres in Hz (IEC 61260-1:2014)
OCTAVE_BANDS_HZ = (125, 250, 500, 1000, 2000, 4000, 8000)
# Butterworth order of each band-pass (pyfar's default; IEC 61260-1:2014 class 1 from order 5 on)
_ORDER = 14
# IEC 61260-1:2014 Eq. (1): the octave frequency ratio, base ten, and the reference frequency
_OCTAVE_RATIO = 10.0 ** (3.0 / 10.0)
_REFERENCE_HZ = 1000.0
# A band filter has rung out once its impulse response is this far below its peak (-300 dB): the energy left
# after that is below 1e-30 of what came before, far under any metric's rounding (compas_acoustics' choice)
RING_OUT = 1e-15
# The zero padding after a filtered segment, so that the filters ring out (and the longest ring-out kept), s
RING_PAD_S = 0.5


def octave_band_edges() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Exact centre, lower and upper -3 dB frequencies of :data:`OCTAVE_BANDS_HZ` (IEC 61260-1:2014 Eq. 2, 4, 5;
    pyfar ``fractional_octave_frequencies_exact`` for one fraction)."""
    lowest, highest = OCTAVE_BANDS_HZ[0], OCTAVE_BANDS_HZ[-1]
    n_min = np.rint((10.0 / 3.0) * np.log10(lowest / _REFERENCE_HZ))
    n_max = np.rint((10.0 / 3.0) * np.log10(highest / _REFERENCE_HZ))
    centres = _REFERENCE_HZ * _OCTAVE_RATIO ** np.arange(n_min, n_max + 1)
    return centres, centres * _OCTAVE_RATIO ** (-1 / 2), centres * _OCTAVE_RATIO ** (1 / 2)


def _band_sos(fs: int) -> np.ndarray:
    """(bands, order, 6) second-order sections of the bank at ``fs`` (pyfar
    ``_coefficients_fractional_octave_bands``): a band-pass per band, a high-pass padded with pass-through
    sections when the upper edge is above Nyquist."""
    _, lower, upper = octave_band_edges()
    normalised = np.vstack((lower, upper)).T / fs * 2
    if np.any(normalised[:, 0] >= 1):
        raise ValueError(f"{fs} Hz cannot hold the octave bands up to {OCTAVE_BANDS_HZ[-1]} Hz")
    sos = np.zeros((len(OCTAVE_BANDS_HZ), _ORDER, 6))
    for k, edges in enumerate(normalised):
        if edges[1] > 1:
            high = butter(_ORDER, edges[0], btype="highpass", output="sos")
            through = np.zeros((_ORDER - high.shape[0], 6))
            through[:, 0] = through[:, 3] = 1.0
            sos[k] = np.vstack((high, through))
        else:
            sos[k] = butter(_ORDER, edges, btype="bandpass", output="sos")
    return sos


def ring_length(sos: np.ndarray, fs: int) -> int:
    """Samples until the filter ``sos`` has rung out after an impulse (:data:`RING_OUT`), at most
    :data:`RING_PAD_S`."""
    impulse = np.zeros(int(round(RING_PAD_S * fs)))
    impulse[0] = 1.0
    response = np.abs(sosfilt(sos, impulse))
    above = np.flatnonzero(response > RING_OUT * response.max())
    return int(above[-1]) + 1 if above.size else impulse.size


@lru_cache(maxsize=None)
def octave_bank_sos(fs: int) -> dict:
    """``{centre frequency: (sos, ring length)}`` of the bank at ``fs``; one design per rate (the filters keep no
    state)."""
    return {f: (np.ascontiguousarray(sos), ring_length(sos, fs)) for f, sos in zip(OCTAVE_BANDS_HZ, _band_sos(int(fs)))}


def filter_until_rung_out(sos: np.ndarray, ring: int, signal: np.ndarray) -> np.ndarray:
    """``sosfilt(sos, signal)`` computed only until the filter has rung out after the last non-zero sample, and
    zero after.

    Past that point the exact output is below :data:`RING_OUT` of the filter's peak response, and computing it
    means arithmetic on subnormal numbers, which costs 20 to 80 times a normal sample (compas_acoustics PR 67).
    """
    signal = np.asarray(signal, dtype=float)
    out = np.zeros(signal.size)
    nonzero = np.flatnonzero(signal)
    if not nonzero.size:
        return out
    stop = min(signal.size, int(nonzero[-1]) + 1 + ring)
    out[:stop] = sosfilt(sos, signal[:stop])
    return out


def band_signals(segment: np.ndarray, fs: int) -> dict:
    """Causal octave bands of a time segment by centre frequency, padded :data:`RING_PAD_S` so that the filters
    ring out: filter delay and ringing stay with the segment."""
    padded = np.concatenate([np.asarray(segment, dtype=float), np.zeros(int(RING_PAD_S * fs))])
    return {f: filter_until_rung_out(sos, ring, padded) for f, (sos, ring) in octave_bank_sos(fs).items()}


def band_energies(segment: np.ndarray, fs: int) -> dict:
    """Energy of each of :func:`band_signals`."""
    return {f: float(np.sum(band**2)) for f, band in band_signals(segment, fs).items()}


@lru_cache(maxsize=None)
def unit_impulse_band_energy(fs: int) -> tuple:
    """:func:`band_energies` of a unit impulse, per band in :data:`OCTAVE_BANDS_HZ` order: the reference of the
    band gains (the free field at 1 m on the app's 1/r scale)."""
    energies = band_energies(np.ones(1), fs)
    return tuple(energies[f] for f in OCTAVE_BANDS_HZ)
