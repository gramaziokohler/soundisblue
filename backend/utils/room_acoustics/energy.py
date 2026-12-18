# Ported from compas_acoustics (analyser.py: Analyser.clarity_definition, C50 only; _level_ratio;
# gramaziokohler/compas_acoustics PR 67), Copyright (c) 2025 Gramazio Kohler Research, ETH Zurich, MIT License.
# Permission notice: utils/room_acoustics/__init__.py.
"""Energy ratios of an impulse response per octave band: clarity C50 and the band gains."""

from __future__ import annotations

from typing import Optional

import numpy as np

from utils.room_acoustics.filters import OCTAVE_BANDS_HZ, band_energies, unit_impulse_band_energy

# ISO 3382-1:2009 A.2.4: C50 splits the energy 50 ms after the direct sound
_C50_SPLIT_S = 0.05


def level_ratio(first: float, second: float) -> float:
    """``10 log10(first / second)`` to 2 decimals; NaN when either energy is zero."""
    if first > 0 and second > 0:
        return round(float(10.0 * np.log10(first / second)), 2)
    return np.nan


def clarity_c50(ir: np.ndarray, onset: int, fs: int) -> list:
    """C50 per band in :data:`OCTAVE_BANDS_HZ` order, dB to 2 decimals (ISO 3382-1:2009 A.2.4).

    The early (onset to 50 ms after it) and late parts are cut from the broadband response before causal band
    filtering, so filter delay and ringing stay with the part they belong to (compas_acoustics' choice).
    """
    ir = np.asarray(ir, dtype=float)
    split = onset + int(round(_C50_SPLIT_S * fs))
    early, late = band_energies(ir[onset:split], fs), band_energies(ir[split:], fs)
    return [level_ratio(early[f], late[f]) for f in OCTAVE_BANDS_HZ]


def gains_db(energies, fs: int) -> list[Optional[float]]:
    """Band energies (in :data:`OCTAVE_BANDS_HZ` order) over those of a unit impulse through the same filters, in
    dB; None for a band without energy.

    On the app's 1/r scale a unit impulse is the free field at 1 m, so this is the gain of the path re 1 m, 0 dB
    in every band for the free field at 1 m.
    """
    reference = unit_impulse_band_energy(fs)
    return [float(10.0 * np.log10(e / ref)) if e > 0 else None for e, ref in zip(energies, reference)]


def band_gains(ir: np.ndarray, fs: int) -> list[Optional[float]]:
    """:func:`gains_db` of the octave bands of ``ir``."""
    energies = band_energies(np.asarray(ir, dtype=float), fs)
    return gains_db([energies[f] for f in OCTAVE_BANDS_HZ], fs)
