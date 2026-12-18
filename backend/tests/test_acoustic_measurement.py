# backend/tests/test_acoustic_measurement.py
"""The app's one analysis of an IR (utils.acoustic_measurement.measure_ir, the app's own
analyser utils.room_acoustics) and the decay-based export trim (utils.audio_processing.trim_ir).

* the single numbers are the ISO 3382-1 values: mean of the 500 Hz and 1 kHz bands of the same
  per-band analysis, so the card and the per-band table can never disagree;
* the metric set is T30, EDT, C50 and STI (no C80, D50 or G);
* a known exponential decay gives its T30 back; an unreliable T30 falls back to a reliable T20;
* a band-limited IR (PFFDTD) leaves out the bands above its limit, and the single numbers that
  need them;
* an ambisonic IR is measured on its W channel;
* ``speech_transfer``: the noise-free MTF (3 decimals) and the band gains re the free field at 1 m (0 dB for a
  unit impulse), null above a band limit, no gains for an IR of unknown scale;
* the trim follows the energy decay (not the direct sound's level) and fades out.
"""

import numpy as np
import pytest

from utils.acoustic_measurement import measure_ir, try_measure_ir
from utils.audio_processing import trim_ir
from utils.room_acoustics import RoomAnalyser
from utils.room_acoustics.energy import band_gains
from utils.room_acoustics.sti import sti_from_mtf

FS = 48000


def _decay_ir(t60: float, duration_s: float = 3.0, delay_s: float = 0.02, seed: int = 0) -> np.ndarray:
    """Propagation delay, a direct spike, then exponentially decaying noise (60 dB in t60)."""
    rng = np.random.default_rng(seed)
    n = int(duration_s * FS)
    t = np.arange(n) / FS
    rir = np.exp(-6.907755278982137 / t60 * t) * rng.standard_normal(n) * 0.3
    i_delay = int(delay_s * FS)
    rir[:i_delay] = 0.0
    rir[i_delay] += 1.0
    return rir


def test_headline_is_the_iso_mean_of_the_500_and_1000_hz_bands():
    out = measure_ir(_decay_ir(1.2), FS)
    head, bands = out["acoustic_parameters"], out["acoustic_parameters_bands"]
    freqs = bands["frequency_bands"]
    i500, i1k = freqs.index(500), freqs.index(1000)
    for head_key, band_key in (("t30", "T30"), ("edt", "EDT"), ("c50", "C50")):
        expected = (bands[band_key][i500] + bands[band_key][i1k]) / 2
        assert head[head_key] == pytest.approx(expected, abs=0.011), head_key
        assert bands[f"{band_key}_overall"] == pytest.approx(head[head_key])
    assert 0.0 < head["sti"] < 1.0
    assert set(head) == {"t30", "edt", "c50", "sti", "t30_reliable", "edt_reliable", "t30_from_t20"}
    assert head["t30_from_t20"] is False


def test_known_decay_time_is_recovered_and_reliable():
    out = measure_ir(_decay_ir(1.2), FS)
    head = out["acoustic_parameters"]
    assert head["t30"] == pytest.approx(1.2, rel=0.1)
    assert head["edt"] == pytest.approx(1.2, rel=0.2)
    assert head["t30_reliable"] and head["edt_reliable"]
    bands = out["acoustic_parameters_bands"]
    assert set(bands) >= {"frequency_bands", "T30", "EDT", "C50", "STI", "reliability"}
    assert not {"C80", "D50", "G", "C80_overall", "D50_overall"} & set(bands)


def test_a_short_record_is_flagged_unreliable():
    # cut after 0.3 s of a 1.2 s decay: about 15 dB of decay, T30 needs 45
    head = measure_ir(_decay_ir(1.2, duration_s=0.3), FS)["acoustic_parameters"]
    assert head["t30_reliable"] is False


def test_an_unreliable_t30_falls_back_to_a_reliable_t20():
    # cut after 0.9 s of a 1.2 s decay: about 40 dB of usable decay, T20 needs 35, T30 45
    ir = _decay_ir(1.2, duration_s=0.9)
    out = measure_ir(ir, FS)
    head, bands = out["acoustic_parameters"], out["acoustic_parameters_bands"]
    flags = bands["reliability"]
    freqs = bands["frequency_bands"]
    i500, i1k = freqs.index(500), freqs.index(1000)
    assert flags["T20_reliable"][i500] and flags["T20_reliable"][i1k]
    assert not (flags["T30_reliable"][i500] and flags["T30_reliable"][i1k])
    assert head["t30_from_t20"] is True and head["t30_reliable"] is True
    assert head["t30"] == pytest.approx(RoomAnalyser(ir, FS).analyse(parameters=("T20",))["T20_overall"])
    assert head["t30"] == pytest.approx(1.2, rel=0.1)
    # the per-band T30 row stays the T30
    assert bands["T30_overall"] == pytest.approx((bands["T30"][i500] + bands["T30"][i1k]) / 2, abs=0.011)


def test_band_limit_drops_the_bands_above_it():
    out = measure_ir(_decay_ir(1.0), FS, band_limit_hz=2000.0)
    bands, head = out["acoustic_parameters_bands"], out["acoustic_parameters"]
    for f, t30 in zip(bands["frequency_bands"], bands["T30"]):
        assert (t30 is None) == (f * np.sqrt(2) > 2000.0), f
    assert head["t30"] is not None            # 500 Hz and 1 kHz are inside the limit
    assert head["sti"] is None                # STI needs every band
    low = measure_ir(_decay_ir(1.0), FS, band_limit_hz=1000.0)["acoustic_parameters"]
    assert low["t30"] is None and low["t30_reliable"] is False


def test_an_ambisonic_ir_is_measured_on_w():
    w = _decay_ir(0.8)
    foa = np.column_stack([w, 0.5 * _decay_ir(3.0, seed=1), np.zeros_like(w), np.zeros_like(w)])
    assert measure_ir(foa, FS)["acoustic_parameters"]["t30"] == pytest.approx(
        measure_ir(w, FS)["acoustic_parameters"]["t30"])


def test_silence_is_not_measured():
    with pytest.raises(ValueError):
        measure_ir(np.zeros(FS), FS)
    assert try_measure_ir(np.zeros(FS), FS) == {}


def test_trim_follows_the_energy_decay_and_fades_out():
    t60 = 1.0
    ir = _decay_ir(t60, duration_s=3.0, delay_s=0.0)
    out = trim_ir(ir, FS)
    # -60 dB of the energy decay is reached about t60 after the start (+5 % margin)
    assert out.size / FS == pytest.approx(t60 * 1.05, rel=0.1)
    assert out[-1] == 0.0 and np.allclose(out[: FS // 2], ir[: FS // 2])
    # a near listener (direct sound 40 dB above the reverberation) keeps its whole decay: the cut
    # does not follow the direct sound's peak
    near = ir * 0.01
    near[0] = 1.0
    assert trim_ir(near, FS).size / FS > 0.6


def test_trim_keeps_channels_and_leaves_silence_alone():
    ir = _decay_ir(0.5, duration_s=2.0)
    stacked = np.column_stack([ir, 0.5 * ir]).astype(np.float32)
    out = trim_ir(stacked, FS)
    assert out.ndim == 2 and out.shape[1] == 2 and out.dtype == np.float32
    assert out.shape[0] < stacked.shape[0]
    silent = np.zeros(100)
    assert trim_ir(silent, FS) is silent


def test_speech_transfer_holds_the_noise_free_mtf_and_the_band_gains_re_1_m():
    ir = _decay_ir(1.2)
    speech = measure_ir(ir, FS)["speech_transfer"]
    assert speech["bands"] == [125, 250, 500, 1000, 2000, 4000, 8000]
    analyser = RoomAnalyser(ir, FS)
    assert np.array(speech["mtf"]).shape == (7, 14)
    np.testing.assert_allclose(speech["mtf"], np.round(analyser.mtf(), 3), atol=1e-12)
    np.testing.assert_allclose(speech["gain_db"], np.round(band_gains(ir, FS), 2), atol=1e-12)


def test_the_free_field_at_1_m_has_0_db_gains_and_an_almost_perfect_mtf():
    impulse = np.zeros(FS // 2)
    impulse[int(0.003 * FS)] = 1.0          # 1 m away on the app's 1/r scale
    speech = measure_ir(impulse, FS)["speech_transfer"]
    assert speech["gain_db"] == [0.0] * 7
    # only the octave filters' own ringing lowers it (most at 125 Hz, 12.5 Hz)
    assert sti_from_mtf(np.array(speech["mtf"])) > 0.99
    np.testing.assert_allclose(speech["mtf"][3:], 1.0, atol=0.02)


def test_speech_transfer_leaves_out_the_bands_above_a_band_limit():
    speech = measure_ir(_decay_ir(1.0), FS, band_limit_hz=2000.0)["speech_transfer"]
    for f, row, gain in zip(speech["bands"], speech["mtf"], speech["gain_db"]):
        above = f * np.sqrt(2) > 2000.0
        assert (row is None) == above and (gain is None) == above, f


def test_an_ir_of_unknown_scale_keeps_its_mtf_but_no_gains():
    speech = measure_ir(_decay_ir(1.0), FS, known_scale=False)["speech_transfer"]
    assert "gain_db" not in speech and len(speech["mtf"]) == 7
