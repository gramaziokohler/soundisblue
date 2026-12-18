"""Write ``sti_vectors.json``: the STI test vectors shared by ``utils/room_acoustics/sti.py`` (tests/test_sti.py)
and the frontend's ``lib/acoustics/speech-metrics.ts``.

NEEDS numpy; pyrato and pyfar (the ``soundisblue`` env has them) for the cross-check, skipped without them. Run from
``backend/``, once, when the standard's tables or the cases change:

    "$PY" tests/fixtures/room_acoustics/gen_sti_vectors.py

The expected values are computed here, straight from IEC 60268-16:2020 Annex A, one band and one modulation
frequency at a time, without importing the app's ``sti.py``:

* A.2.3 / Eq. for the ambient noise: ``m' = m / (1 + 10^(-SNR_k / 10))``;
* Table A.2, level-dependent auditory masking: the masking level ``L_a,k`` set by the level ``L_k-1`` (speech plus
  noise) of the band below: ``0.5 L - 65`` below 63 dB, ``1.8 L - 146.9`` from 63 to 67 dB, ``0.5 L - 59.8`` from
  67 to 100 dB, ``-10`` from 100 dB; ``I_am,k = I_k-1 10^(L_a,k / 10)``, none for 125 Hz;
* Table A.3, absolute speech reception threshold ``A_k``: 46, 27, 12, 6.5, 7.5, 8, 12 dB (125 Hz - 8 kHz),
  ``I_rt,k = 10^(A_k / 10)``;
* ``m'' = m' I_k / (I_k + I_am,k + I_rt,k)`` with ``I_k`` the speech plus noise intensity, limited to [0, 1];
* A.2.1: effective SNR ``10 log10(m / (1 - m))`` clipped to +-15 dB, ``TI = (SNR + 15) / 30``, MTI the mean over the
  14 modulation frequencies; Table A.1, male weights alpha and redundancy beta:
  ``STI = sum alpha_k MTI_k - sum beta_k sqrt(MTI_k MTI_k+1)``, at most 1.

The tables and the worked example of the Architectural Institute of Japan's benchmark B32 (IEC 60268-16:2020 STI,
https://news-sv.aij.or.jp/kankyo/s24/benchmark/b32/b32.html) agree with these: its band levels make the
``aij_benchmark_levels`` case, and tests/test_sti.py checks its masking levels and 125 Hz factor.

Cross-check against pyrato 0.4 (``parameters._ambient_noise_correction`` and ``_sti_calc``, given the same MTF):
pyrato reads the masking slope off the speech level of band k itself, not off the total level of band k-1, and
gives ``L - 10`` instead of ``-10`` from 100 dB. Both readings agree for equal levels in every band below 100 dB
without noise, so only those cases are cross-checked; the others are this script's own.

The input MTF is the noise-free MTF the compas_acoustics Analyser recorded for the 1.2 s decaying noise
(``ca_reference.json``, ``decay_rt1.2``): the noise-free case reproduces CA's STI.

JSON shape (read by Python and TypeScript alike): ``{"cases": [{"name", "mtf": 7 x 14 (a row null for a band
outside a band-limited response), "speech_db": 7 | null, "noise_db": 7 | null, "expected_sti": float | null,
"expected_mti": 7 (null where a band is missing)}]}``.
"""

from __future__ import annotations

import json
import math
import warnings
from pathlib import Path

HERE = Path(__file__).resolve().parent
REFERENCE_JSON = HERE / "ca_reference.json"
VECTORS_JSON = HERE / "sti_vectors.json"
SOURCE_IR = "decay_rt1.2"

ALPHA = [0.085, 0.127, 0.230, 0.233, 0.309, 0.224, 0.173]     # Table A.1, male
BETA = [0.085, 0.078, 0.065, 0.011, 0.047, 0.095]             # Table A.1, male
THRESHOLD_DB = [46.0, 27.0, 12.0, 6.5, 7.5, 8.0, 12.0]        # Table A.3
SNR_LIMIT_DB = 15.0                                           # A.2.1
N_BANDS = 7
CROSS_CHECK_TOL = 1e-9


def masking_level_db(level_below: float) -> float:
    """Table A.2: ``L_a,k`` from the level of band k-1."""
    if level_below < 63.0:
        return 0.5 * level_below - 65.0
    if level_below < 67.0:
        return 1.8 * level_below - 146.9
    if level_below < 100.0:
        return 0.5 * level_below - 59.8
    return -10.0


def corrected(mtf, speech_db, noise_db):
    """``m''`` per band and modulation frequency (lists), or the input without levels."""
    if speech_db is None:
        return [None if row is None else [min(max(m, 0.0), 1.0) for m in row] for row in mtf]
    speech = [10.0 ** (s / 10.0) for s in speech_db]
    noise = [0.0] * N_BANDS if noise_db is None else [10.0 ** (n / 10.0) for n in noise_db]
    total = [s + n for s, n in zip(speech, noise)]
    out = []
    for k, row in enumerate(mtf):
        if row is None:
            out.append(None)
            continue
        noise_term = speech[k] / total[k]                                   # 1 / (1 + 10^(-SNR/10))
        masking = 0.0 if k == 0 else total[k - 1] * 10.0 ** (masking_level_db(10.0 * math.log10(total[k - 1])) / 10.0)
        threshold = 10.0 ** (THRESHOLD_DB[k] / 10.0)
        factor = noise_term * total[k] / (total[k] + masking + threshold)
        out.append([min(max(m * factor, 0.0), 1.0) for m in row])
    return out


def mti(row):
    if row is None:
        return None
    values = []
    for m in row:
        if m <= 0.0:
            snr = -SNR_LIMIT_DB
        elif m >= 1.0:
            snr = SNR_LIMIT_DB
        else:
            snr = min(max(10.0 * math.log10(m / (1.0 - m)), -SNR_LIMIT_DB), SNR_LIMIT_DB)
        values.append((snr + SNR_LIMIT_DB) / (2 * SNR_LIMIT_DB))
    return sum(values) / len(values)


def sti(indices):
    if any(i is None for i in indices):
        return None
    value = sum(a * i for a, i in zip(ALPHA, indices))
    value -= sum(b * math.sqrt(indices[k] * indices[k + 1]) for k, b in enumerate(BETA))
    return min(value, 1.0)


def _levels_from_total(total_db, noise_db):
    """The speech level of a measured speech-plus-noise level (AIJ B32 step 4)."""
    return [10.0 * math.log10(10.0 ** (t / 10.0) - 10.0 ** (n / 10.0)) for t, n in zip(total_db, noise_db)]


def cases(mtf):
    blanked = [row if k < 5 else None for k, row in enumerate(mtf)]   # a response band-limited at 2.8 kHz
    aij_total = [50.0, 42.0, 35.0, 32.0, 30.0, 28.0, 26.0]
    aij_noise = [48.0, 40.0, 34.0, 30.0, 27.0, 25.0, 23.0]
    return [
        ("noise_free", mtf, None, None, True),
        ("snr_0db_all_bands", mtf, [60.0] * N_BANDS, [60.0] * N_BANDS, False),
        ("speech_below_reception_threshold", mtf, [20.0] * N_BANDS, None, True),
        ("high_level_auditory_masking", mtf, [90.0] * N_BANDS, None, True),
        ("very_high_level_above_100db", mtf, [105.0] * N_BANDS, None, False),
        ("aij_benchmark_levels", mtf, _levels_from_total(aij_total, aij_noise), aij_noise, False),
        ("band_limited", blanked, [60.0] * N_BANDS, [40.0] * N_BANDS, False),
    ]


def pyrato_sti(mtf, speech_db):
    """pyrato's level-dependent STI of ``mtf`` (no noise), or None without pyrato."""
    try:
        import numpy as np
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            from pyrato.parameters import _ambient_noise_correction, _sti_calc
    except ImportError:
        return None
    m = np.asarray(mtf, dtype=float)
    if speech_db is not None:
        level = np.asarray(speech_db, dtype=float)
        m = _ambient_noise_correction(m, level, np.full(N_BANDS, np.inf), "acoustical")
    return float(_sti_calc(np.clip(m, 0.0, 1.0)))


def main() -> None:
    reference = json.loads(REFERENCE_JSON.read_text(encoding="utf-8"))["irs"][SOURCE_IR]
    mtf = reference["mtf"]
    out = []
    for name, case_mtf, speech_db, noise_db, cross_check in cases(mtf):
        indices = [mti(row) for row in corrected(case_mtf, speech_db, noise_db)]
        expected = sti(indices)
        if name == "noise_free":
            assert abs(expected - reference["analyse"]["STI_overall"]) <= 1e-4, (expected, reference["analyse"]["STI_overall"])
        if cross_check:
            theirs = pyrato_sti(case_mtf, speech_db)
            if theirs is None:
                print(f"{name}: pyrato not installed, no cross-check")
            else:
                assert abs(theirs - expected) <= CROSS_CHECK_TOL, (name, theirs, expected)
                print(f"{name}: STI {expected:.6f}, pyrato {theirs:.6f}")
        else:
            print(f"{name}: STI {expected if expected is None else round(expected, 6)}")
        out.append({"name": name, "mtf": case_mtf, "speech_db": speech_db, "noise_db": noise_db,
                    "expected_sti": expected, "expected_mti": indices})
    VECTORS_JSON.write_text(json.dumps({"source": f"ca_reference.json {SOURCE_IR} MTF; IEC 60268-16:2020 Annex A",
                                        "cases": out}, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {VECTORS_JSON}")


if __name__ == "__main__":
    main()
