"""Decode an audio file only within limits: an uploaded or user-named file is never trusted to be small.

A few hundred KB of FLAC can hold hours of silence, which decodes into gigabytes. So the header is read first (channels,
sample rate, frames) and a file above the limits is refused before anything is decoded; then the samples are decoded
in blocks of AUDIO_DECODE_BLOCK_FRAMES with a running count, because a header can lie or give no length at all (some
FLAC and MP3 files, the ffmpeg fallback). Refusals raise ``AudioTooLargeError`` with a text for the user; the API
answers it with 413 (services/audio_decode.py), a worker fails the job with it.

Every function blocks: the API runs them through ``services.audio_decode.run_decode``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

import numpy as np
import soundfile as sf

from config.constants import (
    AUDIO_DECODE_BLOCK_FRAMES,
    AUDIO_DECODE_MAX_CHANNELS,
    AUDIO_DECODE_MAX_SAMPLE_RATE,
    AUDIO_DECODE_MAX_SAMPLES,
    AUDIO_DECODE_MAX_SECONDS,
)

# libsndfile reports a length it does not know as a huge count; anything this large is "unknown", not a length.
_UNKNOWN_FRAMES = 2**53
_SECONDS_PER_MINUTE = 60


class AudioTooLargeError(ValueError):
    """The file is above a decode limit; the message is for the user."""


@dataclass(frozen=True)
class AudioLimits:
    max_seconds: float = AUDIO_DECODE_MAX_SECONDS
    max_channels: int = AUDIO_DECODE_MAX_CHANNELS
    max_sample_rate: int = AUDIO_DECODE_MAX_SAMPLE_RATE
    max_samples: int = AUDIO_DECODE_MAX_SAMPLES  # frames x channels

    def max_frames(self, channels: int, sample_rate: int) -> int:
        return int(min(self.max_seconds * sample_rate, self.max_samples // max(1, channels)))


DEFAULT_LIMITS = AudioLimits()


def _too_long(limits: AudioLimits) -> AudioTooLargeError:
    return AudioTooLargeError(
        f"This audio file is too long to process (at most {limits.max_seconds / _SECONDS_PER_MINUTE:g} minutes, "
        f"{limits.max_samples // 1_000_000} million samples over all channels). Use a shorter file.")


def _header_frames(frames: Optional[int]) -> Optional[int]:
    """The length a header states, or None when it states none."""
    if frames is None or frames < 0 or frames >= _UNKNOWN_FRAMES:
        return None
    return int(frames)


def _check(channels: int, sample_rate: int, frames: Optional[int], limits: AudioLimits) -> None:
    if channels < 1 or channels > limits.max_channels:
        raise AudioTooLargeError(f"This audio file has {channels} channels; at most {limits.max_channels} are "
                                 "accepted.")
    if sample_rate < 1 or sample_rate > limits.max_sample_rate:
        raise AudioTooLargeError(f"This audio file's sample rate ({sample_rate} Hz) is above "
                                 f"{limits.max_sample_rate} Hz.")
    known = _header_frames(frames)
    if known is not None and known > limits.max_frames(channels, sample_rate):
        raise _too_long(limits)


def check_header(source: Any, limits: AudioLimits = DEFAULT_LIMITS) -> None:
    """Refuse a file whose header is above the limits, without decoding it. ``source``: a path or a file object.
    A file soundfile cannot open passes (the decode that follows reports it)."""
    try:
        with sf.SoundFile(source) as f:
            _check(f.channels, f.samplerate, f.frames, limits)
    except sf.LibsndfileError:
        return
    finally:
        if hasattr(source, "seek"):
            source.seek(0)


def _decode_blocks(f: Any, limits: AudioLimits, dtype: str) -> np.ndarray:
    """All frames of an open file as (frames, channels), refused as soon as the count passes the cap."""
    cap = limits.max_frames(f.channels, f.samplerate)
    blocks: list[np.ndarray] = []
    total = 0
    while True:
        block = f.read(AUDIO_DECODE_BLOCK_FRAMES, dtype=dtype, always_2d=True)
        if not len(block):
            break
        total += len(block)
        if total > cap:
            raise _too_long(limits)
        blocks.append(block)
        if len(block) < AUDIO_DECODE_BLOCK_FRAMES:
            break
    if not blocks:
        return np.zeros((0, f.channels), dtype=dtype)
    return np.concatenate(blocks) if len(blocks) > 1 else blocks[0]


def read_audio(source: Any, limits: AudioLimits = DEFAULT_LIMITS, *, dtype: str = "float64",
               always_2d: bool = False) -> tuple[np.ndarray, int]:
    """``soundfile.read`` within ``limits``: (data, sample rate); data is (frames,) for mono unless ``always_2d``,
    else (frames, channels). Raises AudioTooLargeError, or what soundfile raises for a file it cannot read."""
    with sf.SoundFile(source) as f:
        _check(f.channels, f.samplerate, f.frames, limits)
        data = _decode_blocks(f, limits, dtype)
        rate = f.samplerate
    if not always_2d and data.shape[1] == 1:
        data = data[:, 0]
    return data, rate


def _read_with_ffmpeg(path: str, limits: AudioLimits) -> tuple[np.ndarray, int]:
    """Formats libsndfile cannot read (m4a, aac, webm) through audioread, block by block with the same cap."""
    import audioread  # librosa's own fallback; only needed for these formats

    with audioread.audio_open(path) as f:
        channels, rate = int(f.channels), int(f.samplerate)
        _check(channels, rate, None, limits)  # its duration is an estimate: the running count decides
        cap = limits.max_frames(channels, rate) * channels
        parts: list[np.ndarray] = []
        total = 0
        for buffer in f:
            samples = np.frombuffer(buffer, dtype="<i2")
            total += samples.size
            if total > cap:
                raise _too_long(limits)
            parts.append(samples)
    pcm = np.concatenate(parts) if parts else np.zeros(0, dtype="<i2")
    pcm = pcm[: pcm.size - pcm.size % channels].reshape(-1, channels)
    return (pcm.astype(np.float32) / np.float32(32768.0)).mean(axis=1), rate


def read_mono(path: str, limits: AudioLimits = DEFAULT_LIMITS) -> tuple[np.ndarray, int]:
    """Mono float32 at the file's own rate (what ``librosa.load(path, sr=None, mono=True)`` gave), within
    ``limits``; formats libsndfile cannot read go through ffmpeg like librosa's fallback."""
    try:
        data, rate = read_audio(path, limits, dtype="float32", always_2d=True)
    except sf.LibsndfileError:
        return _read_with_ffmpeg(path, limits)
    return data.mean(axis=1, dtype=np.float32) if data.shape[1] > 1 else data[:, 0], rate
