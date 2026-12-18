# backend/tests/test_sti.py
"""The STI with speech and noise levels (utils.room_acoustics.sti, IEC 60268-16:2020 Annex A).

``tests/fixtures/room_acoustics/sti_vectors.json`` holds the shared vectors (also read by the frontend's
``lib/acoustics/speech-metrics.ts``), computed from the standard's tables by ``gen_sti_vectors.py`` and
cross-checked against pyrato where it agrees with the standard: noise-free (CA's recorded STI), 0 dB SNR in every
band, speech below the reception threshold, auditory masking at high levels (below and above 100 dB), the levels
of the AIJ benchmark's worked example, and a band-limited response (no STI).
"""

import json
from pathlib import Path

import numpy as np
import pytest

from utils.room_acoustics.sti import (
    auditory_masking_db,
    corrected_mtf,
    level_factors,
    modulation_transfer_indices,
    sti_from_mtf,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "room_acoustics"
VECTORS = json.loads((FIXTURES / "sti_vectors.json").read_text(encoding="utf-8"))["cases"]
CA = json.loads((FIXTURES / "ca_reference.json").read_text(encoding="utf-8"))["irs"]
TOL = 1e-9


def _array(rows):
    return np.array([[np.nan] * 14 if row is None else row for row in rows], dtype=float)


def _levels(values):
    return None if values is None else np.asarray(values, dtype=float)


@pytest.mark.parametrize("case", VECTORS, ids=[c["name"] for c in VECTORS])
def test_the_shared_vectors(case):
    mtf, speech, noise = _array(case["mtf"]), _levels(case["speech_db"]), _levels(case["noise_db"])
    mti = modulation_transfer_indices(mtf, speech, noise)
    expected_mti = np.array([np.nan if v is None else v for v in case["expected_mti"]], dtype=float)
    np.testing.assert_allclose(mti, expected_mti, rtol=0, atol=TOL)
    sti = sti_from_mtf(mtf, speech, noise)
    if case["expected_sti"] is None:
        assert np.isnan(sti)
    else:
        assert sti == pytest.approx(case["expected_sti"], abs=TOL)


def test_the_vectors_cover_the_cases_the_frontend_mirrors():
    names = {c["name"] for c in VECTORS}
    assert {"noise_free", "snr_0db_all_bands", "speech_below_reception_threshold", "high_level_auditory_masking",
            "band_limited"} <= names


def test_noise_free_is_cas_sti():
    for name, ref in CA.items():
        assert sti_from_mtf(np.asarray(ref["mtf"])) == pytest.approx(ref["analyse"]["STI_overall"], abs=1e-4), name


def test_noise_lowers_the_sti_and_0_db_halves_the_mtf():
    mtf = np.asarray(CA["decay_rt1.2"]["mtf"])
    quiet = sti_from_mtf(mtf, np.full(7, 60.0), np.full(7, 20.0))
    loud = sti_from_mtf(mtf, np.full(7, 60.0), np.full(7, 60.0))
    assert loud < quiet < sti_from_mtf(mtf)
    # at 60 dB, masking and threshold are small next to the speech: the noise term 1 / (1 + 10^0) = 0.5 is left
    factors = level_factors(np.full(7, 60.0), np.full(7, 60.0))
    np.testing.assert_allclose(factors / level_factors(np.full(7, 60.0)), 0.5, rtol=0.05)


def test_masking_levels_of_table_a2():
    np.testing.assert_allclose(auditory_masking_db(np.array([50.0, 63.0, 65.0, 67.0, 80.0, 100.0, 120.0])),
                               [-40.0, -33.5, -29.9, -26.3, -19.8, -10.0, -10.0], atol=1e-9)


def test_the_aij_benchmarks_worked_example():
    """AIJ benchmark B32 (IEC 60268-16:2020): band levels 50 ... 26 dB (speech + noise) give masking levels -40, -44,
    -47.5, -49, -50, -51 dB, a masking intensity of 10 at 250 Hz and a level factor of 0.715 at 125 Hz."""
    total = np.array([50.0, 42.0, 35.0, 32.0, 30.0, 28.0, 26.0])
    noise = np.array([48.0, 40.0, 34.0, 30.0, 27.0, 25.0, 23.0])
    np.testing.assert_allclose(auditory_masking_db(total[:-1]), [-40.0, -44.0, -47.5, -49.0, -50.0, -51.0])
    speech = 10 * np.log10(10 ** (total / 10) - 10 ** (noise / 10))
    noise_term = 1 / (1 + 10 ** (-(speech - noise) / 10))
    assert level_factors(speech, noise)[0] / noise_term[0] == pytest.approx(0.715, abs=5e-4)


def test_noise_levels_alone_are_refused_and_shapes_are_checked():
    mtf = np.asarray(CA["decay_rt1.2"]["mtf"])
    with pytest.raises(ValueError):
        sti_from_mtf(mtf, noise_db=np.full(7, 30.0))
    with pytest.raises(ValueError):
        sti_from_mtf(mtf[:6], np.full(7, 60.0))
    with pytest.raises(ValueError):
        sti_from_mtf(mtf, np.full(6, 60.0))
    assert np.all(corrected_mtf(mtf * 2.0) <= 1.0)
