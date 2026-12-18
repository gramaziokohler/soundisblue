# Ported from compas_acoustics (analyser.py: Analyser.speech_transmission_index, the modulation transfer indices;
# gramaziokohler/compas_acoustics PR 67), Copyright (c) 2025 Gramazio Kohler Research, ETH Zurich, MIT License;
# the reduction from pyrato (parameters._sti_calc), Copyright (c) 2021-2023 Marco Berzborn - Institute of Technical
# Acoustics, Copyright (c) 2023 The pyfar developers, MIT License.
# Permission notice: utils/room_acoustics/__init__.py.
"""The speech transmission index of a modulation transfer function.

T. Houtgast and H. J. M. Steeneken, "A review of the MTF concept in room acoustics and its use for estimating
speech intelligibility in auditoria", J. Acoust. Soc. Am. 77(3), 1985; IEC 60268-16:2020 Annex A.2.1: each
modulation transfer value gives an effective signal-to-noise ratio ``10 log10(m / (1 - m))``, clipped to
+-15 dB and mapped to a transmission index ``(SNR + 15) / 30``; their mean per band is the modulation transfer
index (MTI); the STI is the MTIs weighted by the male octave weights alpha minus the redundancy correction beta
between adjacent bands (Table A.1), at most 1.
"""

from __future__ import annotations

from typing import Optional

import numpy as np

# IEC 60268-16:2020 Table A.1: male speech, octave weights alpha (125 Hz - 8 kHz) and redundancy factors beta
# between adjacent bands
MALE_ALPHA = np.array([0.085, 0.127, 0.230, 0.233, 0.309, 0.224, 0.173])
MALE_BETA = np.array([0.085, 0.078, 0.065, 0.011, 0.047, 0.095])
# IEC 60268-16:2020 A.2.1: the effective signal-to-noise ratio is clipped to +-15 dB
_SNR_LIMIT_DB = 15.0
# The guard of compas_acoustics' per-band indices against m = 0 and m = 1
_EPSILON = 1e-12


def modulation_transfer_indices(mtf: np.ndarray) -> np.ndarray:
    """The MTI per octave band of a (7, 14) MTF (IEC 60268-16:2020 A.2.1), as compas_acoustics reports them per
    band."""
    snr = 10.0 * np.log10(mtf / (1.0 - mtf + _EPSILON) + _EPSILON)
    return np.mean(np.clip((snr + _SNR_LIMIT_DB) / (2 * _SNR_LIMIT_DB), 0, 1), axis=-1)


def sti_from_mtf(mtf: np.ndarray, speech_db: Optional[np.ndarray] = None, noise_db: Optional[np.ndarray] = None) -> float:
    """The STI of a (7 octave bands, 14 modulation frequencies) MTF (IEC 60268-16:2020 A.2.1, male weights).

    Args:
        mtf: The noise-free MTF, e.g. :func:`utils.room_acoustics.mtf.mtf_from_ir`.
        speech_db, noise_db: Octave band levels of the speech and of the noise at the listener (7,). The noise
            term, auditory masking and the reception threshold (IEC 60268-16:2020 A.2.2 - A.2.4) are not there
            yet: only the noise-free STI (both None).
    """
    if speech_db is not None or noise_db is not None:
        raise NotImplementedError("the STI with speech and noise levels (IEC 60268-16:2020 A.2.2 - A.2.4)")
    mtf = np.asarray(mtf, dtype=float)
    if mtf.shape != (MALE_ALPHA.size, 14):
        raise ValueError(f"the MTF must be (7 octave bands, 14 modulation frequencies), got {mtf.shape}")
    with np.errstate(divide="ignore"):
        snr = np.clip(10.0 * np.log10(mtf / (1.0 - mtf)), -_SNR_LIMIT_DB, _SNR_LIMIT_DB)
    mti = np.mean((snr + _SNR_LIMIT_DB) / (2 * _SNR_LIMIT_DB), axis=-1)
    sti = np.sum(MALE_ALPHA * mti) - np.sum(MALE_BETA * np.sqrt(mti[:-1] * mti[1:]))
    return float(min(sti, 1.0))
