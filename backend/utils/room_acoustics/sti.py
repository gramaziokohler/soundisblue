# Ported from compas_acoustics (analyser.py: Analyser.speech_transmission_index, the modulation transfer indices;
# gramaziokohler/compas_acoustics PR 67), Copyright (c) 2025 Gramazio Kohler Research, ETH Zurich, MIT License;
# the reduction and the level terms after pyrato (parameters._sti_calc, _ambient_noise_correction), Copyright (c)
# 2021-2023 Marco Berzborn - Institute of Technical Acoustics, Copyright (c) 2023 The pyfar developers, MIT License.
# Permission notice: utils/room_acoustics/__init__.py.
"""The speech transmission index of a modulation transfer function, with speech and noise levels.

T. Houtgast and H. J. M. Steeneken, "A review of the MTF concept in room acoustics and its use for estimating
speech intelligibility in auditoria", J. Acoust. Soc. Am. 77(3), 1985; IEC 60268-16:2020 Annex A:

* ambient noise (A.2.3): ``m' = m / (1 + 10^(-SNR_k / 10))`` per octave band k;
* auditory masking and reception threshold (A.2.4, Tables A.2 and A.3): ``m'' = m' I_k / (I_k + I_am,k + I_rt,k)``,
  ``I_k`` the speech plus noise intensity of band k, ``I_am,k = I_k-1 10^(L_a,k / 10)`` the masking by the band
  below, whose masking level ``L_a,k`` follows the level of band k-1 (:data:`MASKING_LEVEL_PIECES`), and
  ``I_rt,k = 10^(A_k / 10)`` the absolute speech reception threshold (:data:`RECEPTION_THRESHOLD_DB`); the result
  is limited to [0, 1];
* reduction (A.2.1): each value gives an effective signal-to-noise ratio ``10 log10(m / (1 - m))``, clipped to
  +-15 dB and mapped to a transmission index ``(SNR + 15) / 30``; their mean per band is the modulation transfer
  index (MTI); the STI is the MTIs weighted by the male octave weights alpha minus the redundancy correction beta
  between adjacent bands (Table A.1), at most 1.

The worked example of the Architectural Institute of Japan's benchmark B32 (IEC 60268-16:2020) reads the tables
the same way; tests/fixtures/room_acoustics/gen_sti_vectors.py computes the shared test vectors from them and
cross-checks pyrato where it agrees with the standard.
"""

from __future__ import annotations

from typing import Optional

import numpy as np

# IEC 60268-16:2020 Table A.1: male speech, octave weights alpha (125 Hz - 8 kHz) and redundancy factors beta
# between adjacent bands
MALE_ALPHA = np.array([0.085, 0.127, 0.230, 0.233, 0.309, 0.224, 0.173])
MALE_BETA = np.array([0.085, 0.078, 0.065, 0.011, 0.047, 0.095])
# IEC 60268-16:2020 Table A.2: level-dependent auditory masking. ``(upper bound of the level of band k-1 in dB,
# slope, offset)``: the masking level of band k is ``slope L_k-1 + offset`` dB in the first range holding L_k-1
# (below 63 dB, 63 to 67 dB, 67 to 100 dB, from 100 dB: -10 dB)
MASKING_LEVEL_PIECES = ((63.0, 0.5, -65.0), (67.0, 1.8, -146.9), (100.0, 0.5, -59.8), (np.inf, 0.0, -10.0))
# IEC 60268-16:2020 Table A.3: absolute speech reception threshold per octave band 125 Hz - 8 kHz, dB SPL
RECEPTION_THRESHOLD_DB = np.array([46.0, 27.0, 12.0, 6.5, 7.5, 8.0, 12.0])
# IEC 60268-16:2020 A.2.1: the effective signal-to-noise ratio is clipped to +-15 dB
_SNR_LIMIT_DB = 15.0
_N_BANDS = MALE_ALPHA.size
_N_MODULATION = 14


def auditory_masking_db(level_below_db: np.ndarray) -> np.ndarray:
    """The masking level ``L_a,k`` (dB) of Table A.2 for the levels ``L_k-1`` of the bands below."""
    level = np.asarray(level_below_db, dtype=float)
    out = np.empty_like(level)
    lower = -np.inf
    for upper, slope, offset in MASKING_LEVEL_PIECES:
        inside = (level >= lower) & (level < upper)
        out[inside] = slope * level[inside] + offset
        lower = upper
    return out


def level_factors(speech_db, noise_db=None) -> np.ndarray:
    """Per octave band, the factor the levels apply to the MTF: ``I_s / (I_k + I_am,k + I_rt,k)``, the noise term
    of A.2.3 times the masking and threshold term of A.2.4 (``I_k = I_s + I_n``).

    Args:
        speech_db: (7,) speech levels at the listener, dB SPL per octave band 125 Hz - 8 kHz.
        noise_db: (7,) noise levels there, or None for none.
    """
    speech = 10.0 ** (np.asarray(speech_db, dtype=float) / 10.0)
    noise = np.zeros(_N_BANDS) if noise_db is None else 10.0 ** (np.asarray(noise_db, dtype=float) / 10.0)
    if speech.shape != (_N_BANDS,) or noise.shape != (_N_BANDS,):
        raise ValueError(f"speech and noise levels are one value per octave band ({_N_BANDS})")
    total = speech + noise
    masking = np.zeros(_N_BANDS)   # no band below 125 Hz
    masking[1:] = total[:-1] * 10.0 ** (auditory_masking_db(10.0 * np.log10(total[:-1])) / 10.0)
    threshold = 10.0 ** (RECEPTION_THRESHOLD_DB / 10.0)
    return speech / (total + masking + threshold)


def corrected_mtf(mtf, speech_db=None, noise_db=None) -> np.ndarray:
    """The (7, 14) MTF with the level terms applied (none without ``speech_db``), limited to [0, 1]. A band of
    ``mtf`` that is NaN (outside a band-limited response) stays NaN."""
    mtf = np.asarray(mtf, dtype=float)
    if mtf.shape != (_N_BANDS, _N_MODULATION):
        raise ValueError(f"the MTF must be (7 octave bands, 14 modulation frequencies), got {mtf.shape}")
    if speech_db is None:
        if noise_db is not None:
            raise ValueError("noise levels need the speech levels: the noise term is their ratio")
        return np.clip(mtf, 0.0, 1.0)
    return np.clip(mtf * level_factors(speech_db, noise_db)[:, None], 0.0, 1.0)


def modulation_transfer_indices(mtf, speech_db=None, noise_db=None) -> np.ndarray:
    """The (7,) MTI per octave band (IEC 60268-16:2020 A.2.1) of :func:`corrected_mtf`; NaN for a NaN band."""
    m = corrected_mtf(mtf, speech_db, noise_db)
    with np.errstate(divide="ignore"):
        snr = np.clip(10.0 * np.log10(m / (1.0 - m)), -_SNR_LIMIT_DB, _SNR_LIMIT_DB)
    return np.mean((snr + _SNR_LIMIT_DB) / (2 * _SNR_LIMIT_DB), axis=-1)


def sti_from_mti(mti) -> float:
    """The STI of (7,) MTIs (Table A.1, male), at most 1; NaN when a band is missing (it needs every band)."""
    mti = np.asarray(mti, dtype=float)
    if np.any(np.isnan(mti)):
        return float("nan")
    sti = np.sum(MALE_ALPHA * mti) - np.sum(MALE_BETA * np.sqrt(mti[:-1] * mti[1:]))
    return float(min(sti, 1.0))


def sti_from_mtf(mtf, speech_db: Optional[np.ndarray] = None, noise_db: Optional[np.ndarray] = None) -> float:
    """The STI of a (7 octave bands, 14 modulation frequencies) MTF (IEC 60268-16:2020 Annex A, male weights).

    Args:
        mtf: The noise-free MTF, e.g. :func:`utils.room_acoustics.mtf.mtf_from_ir`; NaN rows for bands outside a
            band-limited response (the STI is then NaN).
        speech_db: Octave band levels of the speech at the listener, dB SPL (7,). Without them the STI is the
            noise-free one: no noise, masking or threshold term.
        noise_db: Octave band levels of the noise at the listener (7,), with ``speech_db`` only.
    """
    return sti_from_mti(modulation_transfer_indices(mtf, speech_db, noise_db))
