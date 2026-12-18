# backend/utils/audio_processing.py
# Audio Processing Utilities

"""Audio helpers: mono conversion, loudness calibration, denoising, noise and loop region detection, IR trimming."""

import torch
import numpy as np
import librosa
from utils.audio_guard import read_audio
from utils.loudness import calibrate_loudness
from config.constants import (
    AUDIO_SAMPLE_RATE,
    DEFAULT_DBFS,
    DENOISING_REDUCTION_STRENGTH,
    DENOISING_NOISE_PROFILE_DURATION,
    DENOISING_NOISE_PROFILE_MIN_DURATION,
    DENOISING_NOISE_PROFILE_RATIO,
    DENOISING_MIN_PEAK_AMPLITUDE,
    DENOISING_ONSET_HOP_LENGTH,
    DENOISING_ONSET_PRE_MARGIN,
    DENOISING_TRIM_MERGE_THRESHOLD,
    IR_TRIM_DECAY_DB,
    IR_TRIM_FADE_S,
    LOOP_FINDER_HOP_SEC,
    LOOP_FINDER_MIN_LOOP_SEC,
    LOOP_FINDER_MAX_SCAN_SEC,
    LOOP_FINDER_ALIGN_REPEATS,
    LOOP_FINDER_MIN_MATCH_SCORE,
    LOOP_FINDER_LENGTH_PENALTY,
    TRIM_SILENCE_DB,
    TRIM_NOISE_FLOOR_MARGIN_DB,
    TRIM_MIN_DYNAMIC_DB,
    TRIM_RELEASE_S,
    TRIM_FRAME_LENGTH,
)

try:
    import noisereduce as nr
    NOISEREDUCE_AVAILABLE = True
except ImportError:
    NOISEREDUCE_AVAILABLE = False
    print("Warning: noisereduce library not available. Denoising feature will be disabled.")


def ensure_mono(audio_np: np.ndarray) -> np.ndarray:
    """Convert multi-channel audio to mono by averaging all channels.

    If the input is already mono (1-D), it is returned unchanged.
    For stereo or multi-channel input (shape ``samples × channels``),
    channels are averaged into a single 1-D array.

    Args:
        audio_np: NumPy array of shape ``(samples,)`` or ``(samples, channels)``.

    Returns:
        Mono audio as 1-D NumPy array of shape ``(samples,)``.
    """
    if audio_np.ndim == 1:
        return audio_np.copy()
    if audio_np.ndim == 2:
        return np.mean(audio_np, axis=1).astype(audio_np.dtype)
    raise ValueError(f"Unexpected audio array shape: {audio_np.shape}")


def trim_ir(
    ir_data: np.ndarray,
    fs: int,
    decay_db: float = IR_TRIM_DECAY_DB,
    fade_s: float = IR_TRIM_FADE_S,
) -> np.ndarray:
    """Cut an impulse response where its reverberation has decayed, with a short fade-out.

    The end is where the backward-integrated energy of all channels (Schroeder curve) has fallen
    ``decay_db`` below its start, lengthened 5 % (``utils.room_acoustics.decay.decay_end``), so the cut
    follows the decay of the room, not the level of the direct sound. The last ``fade_s`` seconds
    are faded out with a raised cosine so the cut is inaudible.

    Args:
        ir_data: (samples,) or (samples, channels).
        fs: Sample rate in Hz.
        decay_db: Energy decay at which the response ends.
        fade_s: Fade-out length in seconds.

    Returns:
        A trimmed copy with the same number of dimensions (the input itself when empty or silent).
    """
    from utils.room_acoustics.decay import decay_end

    if ir_data.size == 0 or not np.any(ir_data):
        return ir_data
    channels_first = np.atleast_2d(np.asarray(ir_data, dtype=np.float64).T)
    end = decay_end(channels_first, decay_db)
    out = np.array(ir_data[:end], copy=True)
    n_fade = min(int(round(fade_s * fs)), len(out))
    if n_fade > 0:
        ramp = 0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, n_fade)))
        out[-n_fade:] = (out[-n_fade:].T * ramp).T.astype(out.dtype, copy=False)
    return out


def calibrate_audio_loudness(
    audio_tensor: torch.Tensor,
    sample_rate: int,
    target_dbfs: float = DEFAULT_DBFS,
    limit: bool = True,
    label: str = "",
) -> torch.Tensor:
    """Loudness-calibrate a mono tensor (see `utils.loudness.calibrate_loudness`).

    Gated BS.1770 loudness → gain to the anchor (shifted by target_dbfs - DEFAULT_DBFS)
    → true-peak limiter. `limit=False` gives a gain-only normalization, used before
    denoising so the denoiser sees a consistent level; the final call re-measures.

    Args:
        audio_tensor: Mono audio, shape (1, samples) or (samples,)
        sample_rate: Sample rate of the tensor
        target_dbfs: Calibration level (normally the global base anchor)
        limit: Apply the true-peak limiter (final step)
        label: Name printed with the loudness report

    Returns:
        Calibrated tensor, same shape and device as the input
    """
    audio_np = audio_tensor.detach().cpu().numpy()
    calibrated, report = calibrate_loudness(audio_np, sample_rate, target_dbfs=target_dbfs, limit=limit)
    if limit:
        print(f"[loudness] {label or 'audio'}: {report.describe()}")
    return torch.from_numpy(calibrated).to(audio_tensor.device)


def _try_extract_noise_from_gap(
    channel_1d: np.ndarray,
    gap_start: int,
    gap_end: int,
    peak: float,
    desired_noise_samples: int,
    min_noise_samples: int,
) -> np.ndarray | None:
    """Try to extract a valid noise profile from a single silence gap.

    Windows of decreasing size (desired → half-desired → min) are scanned
    backward from *gap_end* (the silent side) so that SFX bleed near the
    previous onset is naturally avoided.
    """
    gap_duration = gap_end - gap_start
    for win_samples in (desired_noise_samples, desired_noise_samples // 2, min_noise_samples):
        if win_samples > gap_duration:
            continue
        # Scan backward from the silent end of the gap
        for offset in range(0, gap_duration - win_samples + 1, win_samples // 2):
            candidate_start = gap_end - win_samples - offset
            if candidate_start < gap_start:
                break
            noise_segment = channel_1d[candidate_start : candidate_start + win_samples]
            noise_rms = float(np.sqrt(np.mean(noise_segment ** 2)))
            if noise_rms < DENOISING_NOISE_PROFILE_RATIO * peak:
                return noise_segment
    return None


def _find_all_noise_gaps(
    channel_1d: np.ndarray, sample_rate: int
) -> tuple[list[tuple[int, int]], np.ndarray | None]:
    """Identify every background-noise gap and return the best noise profile.

    Uses spectral-flux onset detection to locate sound events, then tests the
    preamble and every inter-onset gap.  Returns all gap intervals that qualify
    as background noise, plus a noise-profile array extracted from the first
    valid gap (or ``None``).

    Args:
        channel_1d: 1-D numpy array (mono channel).
        sample_rate: Sample rate in Hz.

    Returns:
        ``(noise_gaps, noise_profile)`` — ``noise_gaps`` is a list of
        ``(start_sample, end_sample)`` tuples; ``noise_profile`` is a numpy
        array or ``None``.
    """
    peak = float(np.max(np.abs(channel_1d)))
    if peak < DENOISING_MIN_PEAK_AMPLITUDE:
        return [], None

    hop_samples = DENOISING_ONSET_HOP_LENGTH

    onsets = librosa.onset.onset_detect(
        y=channel_1d,
        sr=sample_rate,
        hop_length=hop_samples,
        backtrack=True,
    )

    if len(onsets) == 0:
        return [], None

    margin_samples = int(DENOISING_ONSET_PRE_MARGIN * sample_rate)
    desired_noise_samples = int(DENOISING_NOISE_PROFILE_DURATION * sample_rate)
    min_noise_samples = int(DENOISING_NOISE_PROFILE_MIN_DURATION * sample_rate)

    onset_samples = [int(frame) * hop_samples for frame in onsets]

    # Build all candidate silence gaps
    gaps = []
    preamble_end = onset_samples[0] - margin_samples
    if preamble_end >= min_noise_samples:
        gaps.append((0, preamble_end))
    for i in range(1, len(onsets)):
        gap_start = onset_samples[i - 1] + margin_samples
        gap_end = onset_samples[i] - margin_samples
        if gap_end - gap_start >= min_noise_samples:
            gaps.append((gap_start, gap_end))

    noise_gaps = []
    noise_profile = None

    for gs, ge in gaps:
        profile = _try_extract_noise_from_gap(
            channel_1d, gs, ge, peak, desired_noise_samples, min_noise_samples
        )
        if profile is not None:
            noise_gaps.append((gs, ge))
            if noise_profile is None:
                noise_profile = profile

    return noise_gaps, noise_profile


def _longest_sfx_region_samples(
    noise_gaps: list[tuple[int, int]],
    merge_threshold_samples: int,
    total_samples: int,
) -> tuple[int, int] | None:
    """Return the longest continuous SFX region as ``(start, end)`` sample indices.

    Noise gaps shorter than *merge_threshold_samples* are treated as part of
    the surrounding SFX (short pauses are not real separators).  Returns
    ``None`` when no region can be derived (e.g. the gaps span the whole file).
    """
    # Only gaps at least as long as the merge threshold actually separate regions
    significant = [(s, e) for s, e in noise_gaps if e - s >= merge_threshold_samples]

    keep_regions = []
    cursor = 0
    for gs, ge in sorted(significant):
        if gs > cursor:
            keep_regions.append((cursor, gs))
        cursor = max(cursor, ge)  # gaps may overlap (trailing gap vs. inter-onset gaps)
    if cursor < total_samples:
        keep_regions.append((cursor, total_samples))

    if not keep_regions:
        return None

    return max(keep_regions, key=lambda r: r[1] - r[0])


def _loud_frames(audio_1d: np.ndarray) -> np.ndarray | None:
    """Per-frame "not silent" mask on the RMS envelope (hop ``DENOISING_ONSET_HOP_LENGTH``).

    Silent = below ``TRIM_SILENCE_DB`` re the loudest frame and below the clip's
    noise floor + ``TRIM_NOISE_FLOOR_MARGIN_DB``. ``None`` when the clip has no
    silence at all (floor within ``TRIM_MIN_DYNAMIC_DB`` of the loudest frame).
    """
    rms = librosa.feature.rms(
        y=audio_1d, frame_length=TRIM_FRAME_LENGTH, hop_length=DENOISING_ONSET_HOP_LENGTH, center=True,
    )[0]
    if rms.size == 0:
        return None
    loudest = float(np.max(rms))
    if loudest <= 0.0:
        return None
    noise_floor = float(np.percentile(rms, 10))
    if noise_floor > loudest * 10.0 ** (-TRIM_MIN_DYNAMIC_DB / 20.0):
        return None
    threshold = max(
        loudest * 10.0 ** (TRIM_SILENCE_DB / 20.0),
        noise_floor * 10.0 ** (TRIM_NOISE_FLOOR_MARGIN_DB / 20.0),
    )
    return rms >= threshold


def _frame_end_sample(frame: int) -> int:
    """Last sample covered by RMS frame ``frame`` (center=True framing)."""
    return frame * DENOISING_ONSET_HOP_LENGTH + TRIM_FRAME_LENGTH // 2


def _confirmed_silence_gaps(
    audio_1d: np.ndarray,
    sample_rate: int,
    onset_gaps: list[tuple[int, int]],
) -> list[tuple[int, int]]:
    """Silence gaps for the trim region, confirmed on the RMS envelope.

    An onset gap only proves that ONE window inside it is quiet, so a spurious
    onset in a silent tail made the whole sound before it look like a gap (the
    sound got trimmed away). Each onset gap therefore starts after the last loud
    frame inside it (+ ``TRIM_RELEASE_S``). The tail after the last sound, which
    onset gaps never cover, is added the same way.
    """
    loud = _loud_frames(audio_1d)
    if loud is None:
        return []
    total = len(audio_1d)
    release = int(TRIM_RELEASE_S * sample_rate)
    min_gap = int(DENOISING_TRIM_MERGE_THRESHOLD * sample_rate)
    frame_ends = np.array([_frame_end_sample(i) for i in range(loud.size)])

    confirmed: list[tuple[int, int]] = []
    # (0, total) = the trailing gap: it starts after the last loud frame of the clip.
    for gs, ge in [*onset_gaps, (0, total)]:
        # Loud frames ending inside the gap belong to the sound before it (its decay);
        # frames reaching past `ge` belong to the next sound and must not cancel the gap.
        inside = np.flatnonzero(loud & (frame_ends > gs) & (frame_ends <= ge))
        if inside.size:
            gs = max(gs, int(frame_ends[inside[-1]]) + release)
        if ge - gs >= min_gap:
            confirmed.append((gs, ge))
    return confirmed


def compute_noise_trim_region(
    audio_1d: np.ndarray,
    sample_rate: int,
) -> tuple[float, float] | None:
    """Detect the trim region of an audio clip as ``(start, end)`` fractions (0-1).

    Starts from the same onset gaps as denoising (:func:`_find_all_noise_gaps`,
    librosa spectral-flux onset detection), confirms each on the RMS envelope
    and adds the trailing silence after the last sound
    (:func:`_confirmed_silence_gaps`). Only the longest continuous SFX region is
    kept (interior gaps < ``DENOISING_TRIM_MERGE_THRESHOLD`` are merged).

    Returns ``None`` when no usable trim region is found (no noise profile, or the
    region spans essentially the whole file).
    """
    if audio_1d.ndim != 1:
        audio_1d = ensure_mono(audio_1d)

    if float(np.max(np.abs(audio_1d), initial=0.0)) < DENOISING_MIN_PEAK_AMPLITUDE:
        return None
    onset_gaps, _ = _find_all_noise_gaps(audio_1d, sample_rate)
    noise_gaps = _confirmed_silence_gaps(audio_1d, sample_rate, onset_gaps)
    if not noise_gaps:
        return None

    merge_samples = int(DENOISING_TRIM_MERGE_THRESHOLD * sample_rate)
    region = _longest_sfx_region_samples(noise_gaps, merge_samples, len(audio_1d))
    if region is None:
        return None

    start, end = region
    start_frac = start / len(audio_1d)
    end_frac = end / len(audio_1d)

    # Nothing meaningfully trimmed — whole clip is SFX
    if start_frac <= 0.001 and end_frac >= 0.999:
        return None

    return round(start_frac, 4), round(end_frac, 4)


def compute_noise_trim_region_from_file(file_path: str) -> tuple[float, float] | None:
    """Detect the trim region of a WAV/audio file on disk as fractions (0-1).

    Convenience wrapper around :func:`compute_noise_trim_region` for files that
    were already written (generation, calibration, reprocessing).
    """
    audio_np, sample_rate = read_audio(file_path)
    return compute_noise_trim_region(audio_np, sample_rate)


def compute_loop_region(
    audio_1d: np.ndarray,
    sample_rate: int,
) -> dict | None:
    """Detect a seamless loop region as ``(start, end)`` fractions (0-1).

    This is the loop counterpart of :func:`compute_noise_trim_region`: instead of
    finding silence it finds the strongest *period* in the audio and returns the
    window that repeats seamlessly.

    The search runs on a decimated block-RMS energy envelope
    (``LOOP_FINDER_HOP_SEC`` per block) rather than the raw waveform. Scanning
    candidate periods in the decimated domain is O(decimated²) — microseconds to
    milliseconds even for a 60 s clip — which is why this lives server-side: the
    equivalent full-rate brute force on the client took minutes.

    Returns ``None`` when no usable periodic region is found. Otherwise a dict
    with ``start``/``end`` fractions (0-1), plus ``length_sec`` and
    ``match_score`` for the UI.
    """
    if audio_1d.ndim != 1:
        audio_1d = ensure_mono(audio_1d)
    audio_1d = np.asarray(audio_1d, dtype=np.float64)

    n = len(audio_1d)
    if n <= 0:
        return None
    duration = n / sample_rate

    hop = max(1, int(round(LOOP_FINDER_HOP_SEC * sample_rate)))
    n_blocks = max(1, n // hop)
    env = np.zeros(n_blocks, dtype=np.float64)
    for b in range(n_blocks):
        seg = audio_1d[b * hop:(b + 1) * hop]
        env[b] = float(np.sqrt(np.mean(np.square(seg))))
    peak = float(env.max()) if env.size else 0.0
    if peak <= 1e-9:
        return None
    env /= peak

    min_len_bins = max(2, int(round(LOOP_FINDER_MIN_LOOP_SEC / LOOP_FINDER_HOP_SEC)))
    max_len_bins = min(n_blocks, int(round(LOOP_FINDER_MAX_SCAN_SEC / LOOP_FINDER_HOP_SEC)))
    if max_len_bins <= min_len_bins:
        return None

    best_period: int | None = None
    best_score = 0.0
    for period in range(min_len_bins, max_len_bins + 1):
        samples = min(n_blocks - period, period * LOOP_FINDER_ALIGN_REPEATS)
        if samples <= 0:
            continue
        a = env[:samples]
        b = env[period:period + samples]
        num = float(np.dot(a, b))
        denom = float(np.linalg.norm(a) * np.linalg.norm(b))
        if denom < 1e-12:
            continue
        score = num / denom
        # Mild length penalty: any multiple of a good period also correlates
        # perfectly (longer windows average out more noise), so without a bias
        # the scan would pick a large multiple instead of the tight fundamental.
        adjusted = score * (1.0 - LOOP_FINDER_LENGTH_PENALTY * (period / max_len_bins))
        if adjusted > best_score:
            best_score = adjusted
            best_period = period

    if best_period is None or best_score < LOOP_FINDER_MIN_MATCH_SCORE:
        return None

    # One decimated bin spans `hop` raw samples — convert back to seconds via
    # the real sample rate, not the nominal LOOP_FINDER_HOP_SEC.
    end_sec = best_period * hop / sample_rate
    start_frac = 0.0
    end_frac = min(1.0, end_sec / duration)

    return {
        "start": round(start_frac, 4),
        "end": round(end_frac, 4),
        "length_sec": round(end_sec, 3),
        "match_score": round(best_score, 4),
    }


def compute_loop_region_from_file(file_path: str) -> dict | None:
    """Detect the seamless loop region of an audio file on disk.

    Convenience wrapper around :func:`compute_loop_region` mirroring
    :func:`compute_noise_trim_region_from_file`.
    """
    audio_np, sample_rate = read_audio(file_path)
    return compute_loop_region(audio_np, sample_rate)


def apply_denoising(
    audio_tensor: torch.Tensor,
    sample_rate: int = AUDIO_SAMPLE_RATE,
    reduction: float = DENOISING_REDUCTION_STRENGTH,
) -> torch.Tensor:
    """Apply noise reduction to audio using spectral gating.

    Automatically detects background-noise segments via onset detection.
    If found, a noise profile is passed to the algorithm.
    If no usable noise profile can be extracted the audio is returned unchanged.

    Trimming is intentionally NOT performed here — the detected noise gaps can be
    surfaced non-destructively via :func:`compute_noise_trim_region`.

    Args:
        audio_tensor: Audio tensor of shape (channels, samples).
        sample_rate: Sample rate in Hz (default AUDIO_SAMPLE_RATE).
        reduction: Spectral-gating strength (``noisereduce`` ``prop_decrease``),
            clamped to [0, 1]. Defaults to ``DENOISING_REDUCTION_STRENGTH``.

    Returns:
        Denoised audio tensor.
    """
    if not NOISEREDUCE_AVAILABLE:
        print("Warning: noisereduce not available, returning original audio")
        return audio_tensor

    prop_decrease = float(max(0.0, min(1.0, reduction)))

    try:
        original_device = audio_tensor.device
        original_dtype = audio_tensor.dtype

        audio_np = audio_tensor.cpu().float().numpy()

        print(f"Denoising audio shape: {audio_np.shape}, dtype: {audio_np.dtype}")

        if audio_np.ndim > 1 and audio_np.shape[0] > 1:
            # Stereo: Process each channel separately
            denoised_channels = []
            for channel_idx in range(audio_np.shape[0]):
                channel_data = audio_np[channel_idx]
                try:
                    noise_gaps, noise_profile = _find_all_noise_gaps(
                        channel_data, sample_rate
                    )
                    if noise_profile is not None:
                        print(
                            f"Channel {channel_idx}: noise profile ({len(noise_profile)} samples), "
                            f"{len(noise_gaps)} noise gap(s)"
                        )
                        denoised_channel = nr.reduce_noise(
                            y=channel_data,
                            sr=sample_rate,
                            y_noise=noise_profile,
                            prop_decrease=prop_decrease,
                        )
                    else:
                        print(f"Channel {channel_idx}: no noise profile found, returning original")
                        denoised_channel = channel_data
                    denoised_channels.append(denoised_channel)
                except Exception as e:
                    print(f"Error denoising channel {channel_idx}: {e}")
                    denoised_channels.append(channel_data)
            denoised_audio = np.stack(denoised_channels)
        else:
            # Mono-like audio — ensure 1D
            was_multidim = audio_np.ndim > 1
            if was_multidim:
                audio_1d = audio_np.squeeze()
            else:
                audio_1d = audio_np

            noise_gaps, noise_profile = _find_all_noise_gaps(
                audio_1d, sample_rate
            )
            if noise_profile is not None:
                print(
                    f"Noise profile ({len(noise_profile)} samples), "
                    f"{len(noise_gaps)} noise gap(s)"
                )
                denoised_audio = nr.reduce_noise(
                    y=audio_1d,
                    sr=sample_rate,
                    y_noise=noise_profile,
                    prop_decrease=prop_decrease,
                )
            else:
                print("No noise profile found, returning original audio")
                denoised_audio = audio_1d

            if was_multidim:
                denoised_audio = denoised_audio[np.newaxis, ...]

        denoised_tensor = torch.from_numpy(denoised_audio).to(
            dtype=original_dtype, device=original_device
        )
        print("Denoising completed successfully")
        return denoised_tensor

    except Exception as e:
        print(f"Error during denoising: {e}")
        print("Returning original audio without denoising")
        import traceback
        traceback.print_exc()
        return audio_tensor


def trim_to_noise_region(
    audio: np.ndarray,
    sample_rate: int,
) -> np.ndarray:
    """Destructively trim audio to its longest continuous SFX region.

    Uses the same onset-based noise-gap detection as
    :func:`compute_noise_trim_region` and returns the sliced samples. When no
    usable trim region is found the input is returned unchanged.

    Args:
        audio: Audio array of shape ``(samples,)`` or ``(samples, channels)``.
        sample_rate: Sample rate in Hz.

    Returns:
        The trimmed array (stereo channels preserved for 2-D input).
    """
    audio_1d = ensure_mono(audio)
    region = compute_noise_trim_region(audio_1d, sample_rate)
    if region is None:
        return audio

    start_frac, end_frac = region
    n = audio.shape[0]
    start = max(0, min(n, int(round(start_frac * n))))
    end = max(start + 1, min(n, int(round(end_frac * n))))
    return audio[start:end]
