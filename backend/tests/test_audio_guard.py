"""Audio bombs: an uploaded or user-named file is decoded only within limits (utils/audio_guard.py), and the routes
answer 413 with a plain text instead of expanding a few hundred KB of FLAC into gigabytes."""

import asyncio
import io

import numpy as np
import pytest
import soundfile as sf

from services import audio_decode
from services.api_errors import ApiError
from utils import audio_guard
from utils.audio_guard import AudioLimits, AudioTooLargeError

SMALL = AudioLimits(max_seconds=2.0, max_channels=4, max_sample_rate=48_000, max_samples=200_000)


def _flac(path, seconds: float, rate: int = 8000, channels: int = 1) -> str:
    frames = int(seconds * rate)
    sf.write(str(path), np.zeros((frames, channels), dtype="float32"), rate, format="FLAC")
    return str(path)


def test_a_flac_of_silence_is_tiny_on_disk_but_refused_by_its_header(tmp_path):
    path = _flac(tmp_path / "bomb.flac", seconds=60)
    assert (tmp_path / "bomb.flac").stat().st_size < 64 * 1024  # a minute of silence packs into almost nothing
    with pytest.raises(AudioTooLargeError, match="too long"):
        audio_guard.read_audio(path, limits=SMALL)


def test_too_many_channels_or_a_too_high_rate_are_refused(tmp_path):
    with pytest.raises(AudioTooLargeError, match="channels"):
        audio_guard.read_audio(_flac(tmp_path / "c.flac", 0.1, channels=6), limits=SMALL)
    path = tmp_path / "r.wav"
    sf.write(str(path), np.zeros(100, dtype="float32"), 96_000)
    with pytest.raises(AudioTooLargeError, match="sample rate"):
        audio_guard.read_audio(str(path), limits=SMALL)


def test_a_file_within_the_limits_reads_like_soundfile(tmp_path):
    path = tmp_path / "ok.wav"
    data = np.random.default_rng(1).uniform(-0.5, 0.5, (8000, 2)).astype("float32")
    sf.write(str(path), data, 8000, subtype="FLOAT")
    got, rate = audio_guard.read_audio(str(path), limits=SMALL)
    expected, _ = sf.read(str(path))
    assert rate == 8000 and got.shape == expected.shape and np.allclose(got, expected)
    mono, _ = audio_guard.read_audio(str(path), limits=SMALL, always_2d=True, dtype="float32")
    assert mono.shape == (8000, 2) and mono.dtype == np.float32
    one, _ = audio_guard.read_mono(str(path), limits=SMALL)
    assert one.ndim == 1 and np.allclose(one, expected.mean(axis=1), atol=1e-6)


class _LyingFile:
    """A decoder whose header says one second but which keeps giving frames (a header that lies, or none)."""

    channels, samplerate, frames = 1, 8000, 8000

    def __init__(self):
        self.read_calls = 0

    def read(self, frames, dtype="float64", always_2d=True):
        self.read_calls += 1
        return np.zeros((frames, 1), dtype=dtype)


def test_a_header_that_lies_is_cut_off_while_decoding():
    liar = _LyingFile()
    with pytest.raises(AudioTooLargeError, match="too long"):
        audio_guard._decode_blocks(liar, SMALL, "float64")
    # Cut off soon after the cap (2 s at 8 kHz), not after decoding everything
    assert liar.read_calls * audio_guard.AUDIO_DECODE_BLOCK_FRAMES <= SMALL.max_seconds * 8000 + 2 * (
        audio_guard.AUDIO_DECODE_BLOCK_FRAMES)


def test_an_unknown_length_is_not_taken_for_too_long(tmp_path):
    path = _flac(tmp_path / "short.flac", 0.5)
    with sf.SoundFile(path) as f:
        assert audio_guard._header_frames(f.frames) == f.frames
    assert audio_guard._header_frames(2**62) is None  # libsndfile's "unknown"


def test_check_header_refuses_without_decoding(tmp_path, monkeypatch):
    path = _flac(tmp_path / "long.flac", 30)

    def no_decode(*_args, **_kwargs):
        raise AssertionError("decoded")

    monkeypatch.setattr(audio_guard, "_decode_blocks", no_decode)
    with pytest.raises(AudioTooLargeError):
        audio_guard.check_header(path, limits=SMALL)


def test_the_api_runs_decodes_a_few_at_a_time_and_answers_413(tmp_path):
    path = _flac(tmp_path / "long.flac", 30)

    async def run():
        return await audio_decode.run_decode("space", audio_guard.read_audio, path, limits=SMALL)

    with pytest.raises(ApiError) as caught:
        asyncio.run(run())
    assert caught.value.status_code == 413 and caught.value.code == "too_large"
    assert audio_decode._pool._max_workers == audio_decode.AUDIO_DECODE_MAX_PARALLEL


def test_reprocess_refuses_an_unbounded_list_of_sounds():
    from pydantic import ValidationError

    from routers.reprocess import ReprocessRequest
    from config.constants import REPROCESS_SOUNDS_MAX

    ReprocessRequest(sound_urls=["a.wav"] * REPROCESS_SOUNDS_MAX, apply_denoising=True)
    with pytest.raises(ValidationError):
        ReprocessRequest(sound_urls=["a.wav"] * (REPROCESS_SOUNDS_MAX + 1), apply_denoising=True)


def test_the_audio_routes_of_the_api_process_decode_through_the_guard():
    """Every decode of user audio in the API process and the workers reads through utils/audio_guard.py."""
    import inspect

    from routers import sed_extract
    from services import audio_service, impulse_response_service, stable_audio_service
    from utils import audio_processing, sed_processing

    for module in (sed_extract, audio_service, impulse_response_service, stable_audio_service, audio_processing,
                   sed_processing):
        source = inspect.getsource(module)
        assert "sf.read(" not in source and "librosa.load(" not in source, module.__name__


def test_bytes_in_memory_are_never_decoded_without_the_guard():
    buffer = io.BytesIO()
    sf.write(buffer, np.zeros((8000 * 30, 1), dtype="float32"), 8000, format="FLAC")
    buffer.seek(0)
    with pytest.raises(AudioTooLargeError):
        audio_guard.read_audio(buffer, limits=SMALL)
