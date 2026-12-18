# Ported from compas_acoustics (analyser.py: Analyser._modulation_transfer_function, speech_transmission_index;
# gramaziokohler/compas_acoustics PR 67), Copyright (c) 2025 Gramazio Kohler Research, ETH Zurich, MIT License;
# after pyrato (parameters.modulation_transfer_function), Copyright (c) 2021-2023 Marco Berzborn - Institute of
# Technical Acoustics, Copyright (c) 2023 The pyfar developers, MIT License.
# Permission notice: utils/room_acoustics/__init__.py.
"""The modulation transfer function of an impulse response, noise-free.

Schroeder's relation (M. R. Schroeder, "Modulation transfer functions: definition and measurement", Acustica 49,
1981) gives the MTF of a linear system from its impulse response: per octave band k and modulation frequency F,

    m_k(F) = | sum_t h_k(t)^2 exp(-j 2 pi F t) | / sum_t h_k(t)^2,

the indirect method of IEC 60268-16:2020 (Section 6.1, the 7 octave bands 125 Hz - 8 kHz and 14 modulation
frequencies 0.63 - 12.5 Hz in third octaves). Without noise or level terms: the speech and noise levels enter in
:mod:`utils.room_acoustics.sti`.

A grid point of a ray-tracing run has no IR, only its energy per band in short time bins: the same sum over the
bins (:func:`mtf_from_binned_energy`) gives the MTF; a bin of width d smooths it by sinc(F d), below 0.5 % at
12.5 Hz for 4 ms bins.
"""

from __future__ import annotations

from typing import Optional

import numpy as np

from utils.room_acoustics.filters import filter_until_rung_out, octave_bank_sos

# IEC 60268-16:2020 Section 6.1: the 14 modulation frequencies, Hz
MODULATION_FREQUENCIES_HZ = np.array([0.63, 0.80, 1.0, 1.25, 1.60, 2.0, 2.5, 3.15, 4.0, 5.0, 6.3, 8.0, 10.0, 12.5])
# IEC 60268-16:2020 Section 6.2: the response analysed lasts at least 1.6 s (zero-padded: a full decay assumed)
MIN_LENGTH_S = 1.6
# Samples per block of the sum over time, which keeps the complex exponentials small (compas_acoustics PR 67)
_BLOCK = 1 << 16


def mtf_padded_length(n_samples: int, fs: int) -> int:
    """The length the MTF is computed over: the response, zero-padded to :data:`MIN_LENGTH_S`."""
    return max(int(n_samples), int(np.ceil(MIN_LENGTH_S * fs)))


def mtf_from_bands(bands: np.ndarray, fs: int) -> np.ndarray:
    """(7, 14) MTF of the causal octave bands ``bands`` (7, samples) of a response: one complex exponential per
    modulation frequency and sample for all bands at once (a matrix product, in blocks), clipped to [0, 1]; NaN
    in a band without energy."""
    energy = np.asarray(bands, dtype=float) ** 2
    last = np.flatnonzero(np.any(energy > 0, axis=0))
    stop = int(last[-1]) + 1 if last.size else 0
    numerator = np.zeros((energy.shape[0], MODULATION_FREQUENCIES_HZ.size), dtype=complex)
    for start in range(0, stop, _BLOCK):
        end = min(stop, start + _BLOCK)
        times = np.arange(start, end) / fs
        numerator += energy[:, start:end] @ np.exp(-2j * np.pi * MODULATION_FREQUENCIES_HZ[:, None] * times).T
    with np.errstate(divide="ignore", invalid="ignore"):
        mtf = np.abs(numerator) / np.sum(energy, axis=-1)[:, None]
    return np.clip(mtf, 0, 1)


def mtf_from_ir(ir: np.ndarray, fs: int, bands: Optional[np.ndarray] = None) -> np.ndarray:
    """(7 octave bands 125 Hz - 8 kHz, 14 modulation frequencies) noise-free MTF of ``ir`` (IEC 60268-16:2020,
    indirect method), with each band filtered only until it has rung out.

    ``bands``: the causal octave bands of ``ir`` already filtered (7, any length), reused instead of filtering
    again; they are cut or zero-padded to :func:`mtf_padded_length`.
    """
    ir = np.asarray(ir, dtype=float)
    n = mtf_padded_length(ir.size, fs)
    if bands is None:
        padded = np.pad(ir, (0, n - ir.size))
        bands = np.stack([filter_until_rung_out(sos, ring, padded) for sos, ring in octave_bank_sos(fs).values()])
    else:
        bands = np.asarray(bands, dtype=float)[:, :n]
        bands = np.pad(bands, ((0, 0), (0, n - bands.shape[1])))
    return mtf_from_bands(bands, fs)


def mtf_from_binned_energy(energy: np.ndarray, bin_size: float) -> np.ndarray:
    """Noise-free MTF of energies in time bins: ``(..., bins)`` -> ``(..., 14)``, e.g. (7 bands, bins) -> (7, 14).

    ``m(F) = |sum_i E_i exp(-j 2 pi F t_i)| / sum_i E_i`` with ``t_i`` the centre of bin i, clipped to [0, 1]; NaN
    where there is no energy. Any energy scale: the MTF is a ratio.
    """
    energy = np.asarray(energy, dtype=float)
    times = (np.arange(energy.shape[-1]) + 0.5) * float(bin_size)
    numerator = energy @ np.exp(-2j * np.pi * MODULATION_FREQUENCIES_HZ[:, None] * times).T
    with np.errstate(divide="ignore", invalid="ignore"):
        mtf = np.abs(numerator) / np.sum(energy, axis=-1)[..., None]
    return np.clip(mtf, 0, 1)
