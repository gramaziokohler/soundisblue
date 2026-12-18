"""Loudness calibration (utils/loudness.py): BS.1770 measurement, gating, limiter."""

import numpy as np
import pytest

from config.constants import DEFAULT_DBFS, TARGET_LOUDNESS_LUFS, TRUE_PEAK_CEILING_DBTP
from utils.loudness import (
    _biquad_high_pass,
    _biquad_high_shelf,
    calibrate_loudness,
    measure_level_profile,
    measure_loudness_lufs,
    true_peak_envelope,
)
from utils.room_acoustics.filters import OCTAVE_BANDS_HZ, a_weighting_sos

SR = 48000


def _sine(freq: float, seconds: float, amplitude: float = 1.0) -> np.ndarray:
    t = np.arange(int(seconds * SR)) / SR
    return amplitude * np.sin(2 * np.pi * freq * t)


def _db(x: float) -> float:
    return 20 * np.log10(x)


def test_k_weighting_matches_bs1770_coefficients_at_48k():
    b1, a1 = _biquad_high_shelf(SR)
    b2, a2 = _biquad_high_pass(SR)
    np.testing.assert_allclose(b1, [1.53512485958697, -2.69169618940638, 1.19839281085285], atol=1e-8)
    np.testing.assert_allclose(a1, [1.0, -1.69065929318241, 0.73248077421585], atol=1e-8)
    np.testing.assert_allclose(b2, [1.0, -2.0, 1.0], atol=1e-12)
    np.testing.assert_allclose(a2, [1.0, -1.99004745483398, 0.99007225036621], atol=1e-8)


def test_bs1770_reference_tone():
    # BS.1770: a 997 Hz sine at 0 dBFS peak reads -3.01 LUFS.
    assert measure_loudness_lufs(_sine(997, 5.0), SR) == pytest.approx(-3.01, abs=0.05)


def test_k_weighting_follows_hearing():
    # Same RMS: 4 kHz is weighted up (high shelf), 40 Hz weighted down (high-pass).
    mid = measure_loudness_lufs(_sine(1000, 3.0, 0.1), SR)
    assert measure_loudness_lufs(_sine(4000, 3.0, 0.1), SR) > mid + 2.0
    assert measure_loudness_lufs(_sine(40, 3.0, 0.1), SR) < mid - 1.0


def test_gating_ignores_silence():
    # A sparse event measures close to its active part (edge blocks that straddle a
    # burst count, per BS.1770), not diluted by the gaps like whole-file RMS (-10 dB).
    burst = _sine(1000, 2.0, 0.3)
    sparse = np.concatenate([burst, np.zeros(18 * SR), burst, np.zeros(18 * SR)])
    assert measure_loudness_lufs(sparse, SR) == pytest.approx(measure_loudness_lufs(burst, SR), abs=0.6)


def test_silence_is_left_untouched():
    out, report = calibrate_loudness(np.zeros(SR), SR)
    assert report.measured_lufs is None
    assert not out.any()


def test_short_clip_is_measured():
    assert measure_loudness_lufs(_sine(1000, 0.1, 0.5), SR) is not None


def test_calibrates_steady_sound_to_target():
    rng = np.random.default_rng(0)
    noise = 0.01 * rng.standard_normal(10 * SR)
    out, report = calibrate_loudness(noise, SR)
    assert report.limiter_reduction_db == 0.0
    assert measure_loudness_lufs(out, SR) == pytest.approx(TARGET_LOUDNESS_LUFS, abs=0.1)


def test_target_dbfs_is_a_pure_offset():
    rng = np.random.default_rng(1)
    noise = 0.05 * rng.standard_normal(5 * SR)
    quiet, _ = calibrate_loudness(noise, SR, target_dbfs=DEFAULT_DBFS - 12)
    assert measure_loudness_lufs(quiet, SR) == pytest.approx(TARGET_LOUDNESS_LUFS - 12, abs=0.1)


def test_punchy_sound_respects_ceiling_and_beats_whole_file_scaling():
    # Decaying noise hits every 0.5 s (footsteps / knocks): high crest factor. The old
    # path scaled the WHOLE file down until its peak fit, so punchy sounds ended far
    # below steady beds; the limiter only reduces the peaks.
    signal = np.zeros(6 * SR)
    rng = np.random.default_rng(2)
    hit = int(0.15 * SR)
    for start in range(0, signal.size - hit, SR // 2):
        signal[start:start + hit] = rng.standard_normal(hit) * np.exp(-np.arange(hit) / (0.03 * SR))
    out, report = calibrate_loudness(signal, SR)

    assert report.limiter_reduction_db > 0
    assert _db(true_peak_envelope(out).max()) <= TRUE_PEAK_CEILING_DBTP + 0.3
    assert out.dtype == np.float32 and out.shape == signal.shape

    # Old behaviour: gain to target, then scale the whole file to a 0.99 peak.
    gained = signal * 10 ** ((TARGET_LOUDNESS_LUFS - measure_loudness_lufs(signal, SR)) / 20)
    old = gained * min(1.0, 0.99 / np.abs(gained).max())
    assert measure_loudness_lufs(out, SR) > measure_loudness_lufs(old, SR) + 1.5
    assert measure_loudness_lufs(out, SR) == pytest.approx(TARGET_LOUDNESS_LUFS, abs=1.0)


def test_shape_is_preserved_for_channel_first_input():
    out, _ = calibrate_loudness(_sine(500, 1.0, 0.2)[None, :], SR)
    assert out.shape == (1, SR)


# ── Level profile (A-weighted correction, octave spectrum) ───────────────────

def _pink(seconds: float, seed: int = 3) -> np.ndarray:
    """Pink noise (power 1/f, equal energy per octave) from shaped white noise."""
    n = int(seconds * SR)
    spectrum = np.fft.rfft(np.random.default_rng(seed).standard_normal(n))
    freqs = np.fft.rfftfreq(n, 1 / SR)
    spectrum[1:] /= np.sqrt(freqs[1:])
    spectrum[0] = 0.0
    pink = np.fft.irfft(spectrum, n)
    return 0.1 * pink / np.sqrt(np.mean(pink**2))


def test_a_weighting_is_0_db_at_1_khz_and_follows_iec_61672():
    from scipy.signal import sosfreqz

    # IEC 61672-1:2013 Table 3 (A-weighting, dB): 63 Hz -26.2, 125 Hz -16.1, 1 kHz 0.0, 4 kHz +1.0
    _, h = sosfreqz(a_weighting_sos(SR), worN=np.array([63.0, 125.0, 1000.0, 4000.0]), fs=SR)
    np.testing.assert_allclose(20 * np.log10(np.abs(h)), [-26.2, -16.1, 0.0, 1.0], atol=0.1)


def test_a_1_khz_tone_has_no_a_correction_and_all_its_level_in_the_1_khz_band():
    # At 1 kHz the A-weighting is 0 dB and the K-weighting +0.691 dB, which BS.1770's -0.691
    # offset cancels: the A-weighted level and the loudness of a 1 kHz tone are equal.
    profile = measure_level_profile(_sine(1000, 5.0, 0.3), SR)
    assert profile["a_correction_db"] == pytest.approx(0.0, abs=0.3)
    octave = dict(zip(OCTAVE_BANDS_HZ, profile["octave_db"]))
    assert octave[1000] == pytest.approx(0.0, abs=0.2)
    assert all(level < -10 for band, level in octave.items() if band != 1000)


def test_pink_noise_has_a_flat_octave_spectrum():
    # Equal energy per octave: the seven bands within 1 dB of each other. Each sits about 7 dB
    # under the LAeq, the A-weighted sum of seven equal bands (-16.1 ... +1.2 dB).
    profile = measure_level_profile(_pink(20.0), SR)
    bands = np.array(profile["octave_db"])
    assert bands.max() - bands.min() < 1.0
    assert bands.mean() == pytest.approx(-7.2, abs=1.0)
    # The A-weighting cuts the low end of pink noise much more than the K-weighting does.
    assert profile["a_correction_db"] < -2


def test_the_profile_of_sparse_bursts_is_that_of_the_burst():
    # The profile is measured over the gated blocks, like the loudness: silences between
    # the bursts do not move it.
    burst = _pink(2.0, seed=4)
    sparse = np.concatenate([burst, np.zeros(18 * SR), burst, np.zeros(18 * SR)])
    alone, spread = measure_level_profile(burst, SR), measure_level_profile(sparse, SR)
    assert spread["a_correction_db"] == pytest.approx(alone["a_correction_db"], abs=0.2)
    np.testing.assert_allclose(spread["octave_db"], alone["octave_db"], atol=0.3)


def test_silence_has_no_profile():
    assert measure_level_profile(np.zeros(SR), SR) is None
    assert measure_level_profile(np.zeros(0), SR) is None


def test_a_rate_too_low_for_the_octave_bank_gives_no_octaves():
    profile = measure_level_profile(_sine(1000, 2.0, 0.3)[::6], SR // 6)
    assert profile["octave_db"] == [None] * len(OCTAVE_BANDS_HZ)
    assert profile["a_correction_db"] == pytest.approx(0.0, abs=0.3)
