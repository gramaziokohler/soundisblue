# backend/utils/ir_band_limit.py
"""Upper band limit of an impulse response, read off its spectrum.

A wave-based (PFFDTD) IR carries nothing above its fmax. Its peak is then lower than a broadband
IR's by about fmax / Nyquist although every band it has is at the right level, so level checks on
the peak (the "Low energy" tag) must know the limit.
"""
from __future__ import annotations

from typing import Optional

import numpy as np

from config.constants import IR_BAND_LIMIT_ENERGY_FRACTION, IR_BAND_LIMIT_MAX_NYQUIST_FRACTION


def detect_band_limit_hz(samples: np.ndarray, sample_rate: int) -> Optional[float]:
    """Frequency below which IR_BAND_LIMIT_ENERGY_FRACTION of the energy lies, or None for a
    broadband response (that frequency above IR_BAND_LIMIT_MAX_NYQUIST_FRACTION of Nyquist) or silence."""
    x = np.asarray(samples, dtype=np.float64).ravel()
    if x.size < 2:
        return None
    power = np.abs(np.fft.rfft(x)) ** 2
    total = float(power.sum())
    if not np.isfinite(total) or total <= 0.0:
        return None
    index = int(np.searchsorted(np.cumsum(power), IR_BAND_LIMIT_ENERGY_FRACTION * total))
    limit = index * sample_rate / x.size
    nyquist = sample_rate / 2.0
    return float(limit) if 0.0 < limit <= IR_BAND_LIMIT_MAX_NYQUIST_FRACTION * nyquist else None
