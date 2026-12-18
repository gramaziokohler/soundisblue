# backend/tests/test_room_acoustics.py
"""The app's own room acoustics analyser (utils.room_acoustics) against the compas_acoustics Analyser.

``tests/fixtures/room_acoustics/ca_reference.json`` holds what the CA Analyser (with PR 67) gave on four
reference IRs (decaying noise of 0.3 / 1.2 / 2.5 s and a simulated 5 x 4 x 3 m shoebox), recorded once by
``record_ca_reference.py``. The analyser must give the same numbers without CA installed:

* the octave bank's SOS to 1e-12 and its ring lengths;
* the onset (20 dB criterion), EDT / T20 / T30 / C50 per band and overall to their 2 decimals, the modulation
  transfer indices to 2, the STI to 4, the MTF to 1e-9, the reliability flags equal;
* a band limit blanks the bands above it; a silent IR is refused; a unit impulse has 0 dB band gains;
* it is fast: an absolute budget, and not slower than CA's ``analyse()`` when CA is installed.
"""

import json
import time

import numpy as np
import pytest

from tests.fixtures.room_acoustics.signals import DECAYS, FS, REFERENCE_JSON, decaying_noise, reference_irs, sha256
from utils.room_acoustics import RoomAnalyser
from utils.room_acoustics.energy import band_gains
from utils.room_acoustics.filters import OCTAVE_BANDS_HZ, octave_bank_sos
from utils.room_acoustics.sti import sti_from_mtf

REFERENCE = json.loads(REFERENCE_JSON.read_text(encoding="utf-8"))
IRS = reference_irs()
NAMES = sorted(REFERENCE["irs"])
ROUNDED = 0.01 + 1e-9   # one unit of the last of 2 decimals
STI_TOL = 1e-4 + 1e-12
SPEED_IR = "decay_rt1.2"   # the 2.5 s IR
SPEED_BUDGET_S = 1.0       # the whole analysis of a 2.5 s IR at 48 kHz
SPEED_RUNS = 3


def _values(xs):
    return np.array([np.nan if x is None else x for x in xs], dtype=float)


def _close(ours, ref, tol):
    ours, ref = _values(ours), _values(ref)
    assert np.array_equal(np.isnan(ours), np.isnan(ref)), (ours, ref)
    finite = ~np.isnan(ref)
    assert np.all(np.abs(ours[finite] - ref[finite]) <= tol), (ours, ref)


def _analysis(name):
    analyser = RoomAnalyser(IRS[name], FS)
    return analyser, analyser.analyse(parameters=("EDT", "T20", "T30", "C50", "STI"))


def test_the_reference_irs_are_the_recorded_ones():
    # The stored shoebox must be the recorded file, bit for bit. The decays are regenerated: their exp() differs
    # in the last bit between platforms (Windows recorded them, CI runs Linux), so their SHA-256 only holds on the
    # recording platform; a change of numpy's generator still shows up in every metric test below.
    assert set(NAMES) == set(IRS)
    decay_names = {name for name, *_ in DECAYS}
    for name, rt, length, seed in DECAYS:
        assert np.array_equal(decaying_noise(rt, length, seed), decaying_noise(rt, length, seed)), name
        assert decaying_noise(rt, length, seed).size == int(round(length * FS)), name
    for name in NAMES:
        if name not in decay_names:
            assert sha256(IRS[name]) == REFERENCE["irs"][name]["sha256"], name


def test_the_octave_bank_is_cas():
    bank = octave_bank_sos(FS)
    assert list(bank) == list(OCTAVE_BANDS_HZ) == [int(f) for f in REFERENCE["octave_sos"]]
    for f, (sos, ring) in bank.items():
        np.testing.assert_allclose(sos, np.asarray(REFERENCE["octave_sos"][str(f)]), rtol=0, atol=1e-12)
        assert ring == REFERENCE["ring_length"][str(f)], f


@pytest.mark.parametrize("name", NAMES)
def test_onset_and_decay_metrics_match_ca(name):
    ref = REFERENCE["irs"][name]
    analyser, result = _analysis(name)
    assert analyser.onset == ref["onset"]
    assert result["freqs"] == list(OCTAVE_BANDS_HZ)
    for key in ("EDT", "T20", "T30", "C50"):
        _close(result[key], ref["analyse"][key], ROUNDED)
        _close([result[f"{key}_overall"]], [ref["analyse"][f"{key}_overall"]], ROUNDED)


@pytest.mark.parametrize("name", NAMES)
def test_mtf_and_sti_match_ca(name):
    ref = REFERENCE["irs"][name]
    analyser, result = _analysis(name)
    np.testing.assert_allclose(analyser.mtf(), np.asarray(ref["mtf"]), rtol=0, atol=1e-9)
    _close(result["STI"], ref["analyse"]["STI"], ROUNDED)
    _close([result["STI_overall"]], [ref["analyse"]["STI_overall"]], STI_TOL)
    assert sti_from_mtf(np.asarray(ref["mtf"])) == pytest.approx(ref["analyse"]["STI_overall"], abs=STI_TOL)


@pytest.mark.parametrize("name", NAMES)
def test_reliability_matches_ca(name):
    ref = REFERENCE["irs"][name]["reliability"]
    analyser, _ = _analysis(name)
    ours = analyser.reliability()
    for flag in ("EDT_reliable", "T20_reliable", "T30_reliable"):
        assert ours[flag] == ref[flag], flag
    _close(ours["range_db"], ref["range_db"], 0.1 + 1e-9)
    for key in ("T20_xi", "T30_xi"):
        _close(ours[key], ref[key], ROUNDED)


def test_a_band_limit_blanks_the_bands_above_it():
    analyser = RoomAnalyser(IRS["decay_rt1.2"], FS, band_limit_hz=2000.0)
    result = analyser.analyse(parameters=("T30", "EDT", "C50", "STI"))
    reliability = analyser.reliability()
    for i, f in enumerate(OCTAVE_BANDS_HZ):
        above = f * np.sqrt(2.0) > 2000.0
        for key in ("T30", "EDT", "C50", "STI"):
            assert np.isnan(result[key][i]) == above, (key, f)
        assert (reliability["T30_reliable"][i] is False) or not above
    assert np.isfinite(result["T30_overall"])      # 500 Hz and 1 kHz are inside the limit
    assert np.isnan(result["STI_overall"])         # the STI needs every band
    low = RoomAnalyser(IRS["decay_rt1.2"], FS, band_limit_hz=1000.0).analyse(parameters=("T30",))
    assert np.isnan(low["T30_overall"])


def test_an_unknown_parameter_is_refused():
    with pytest.raises(ValueError):
        RoomAnalyser(IRS["decay_rt0.3"], FS).analyse(parameters=("C80",))


def test_a_silent_ir_is_refused():
    with pytest.raises(ValueError):
        RoomAnalyser(np.zeros(FS), FS)
    with pytest.raises(ValueError):
        RoomAnalyser(np.zeros(0), FS)


def test_a_unit_impulse_has_0_db_in_every_band():
    impulse = np.zeros(FS // 2)
    impulse[100] = 1.0
    gains = band_gains(impulse, FS)
    assert len(gains) == len(OCTAVE_BANDS_HZ)
    np.testing.assert_allclose(gains, 0.0, atol=1e-9)
    # twice the pressure: +6 dB everywhere
    np.testing.assert_allclose(band_gains(2.0 * impulse, FS), 20.0 * np.log10(2.0), atol=1e-9)


def test_sti_levels_come_in_phase_2():
    mtf = np.asarray(REFERENCE["irs"]["decay_rt1.2"]["mtf"])
    with pytest.raises(NotImplementedError):
        sti_from_mtf(mtf, speech_db=np.full(7, 60.0))
    with pytest.raises(NotImplementedError):
        sti_from_mtf(mtf, noise_db=np.full(7, 30.0))


def test_an_ambisonic_ir_is_analysed_on_channel_0():
    w = IRS["decay_rt0.3"]
    foa = np.column_stack([w, 0.5 * IRS["decay_rt1.2"][: w.size], np.zeros_like(w), np.zeros_like(w)])
    assert RoomAnalyser(foa, FS).analyse(parameters=("T30",))["T30"] == RoomAnalyser(w, FS).analyse(parameters=("T30",))["T30"]


def _best_time(run) -> float:
    best = np.inf
    for _ in range(SPEED_RUNS):
        start = time.perf_counter()
        run()
        best = min(best, time.perf_counter() - start)
    return best


def _ours(ir):
    analyser = RoomAnalyser(ir, FS)
    analyser.analyse(parameters=("T30", "EDT", "C50", "STI"))
    analyser.reliability()


def test_speed():
    ir = IRS[SPEED_IR]
    _ours(ir)   # the bank's design is cached once per rate
    ours = _best_time(lambda: _ours(ir))
    assert ours < SPEED_BUDGET_S, ours
    ca = pytest.importorskip("compas_acoustics")

    def theirs():
        import warnings

        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            analyser = ca.Analyser(ir, channel=0)
            analyser.sampling_rate = FS
            analyser.analyse(parameters=("T30", "EDT", "C50", "STI"))
            analyser.reliability()

    theirs()
    assert ours <= _best_time(theirs), ours
