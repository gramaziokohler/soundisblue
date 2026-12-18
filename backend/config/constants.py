"""
Application Constants

Centralized configuration constants extracted from various services and utilities.
This module eliminates magic numbers and promotes consistency across the codebase.
"""

import os
from pathlib import Path

# Get the backend directory path (parent of config/)
BACKEND_DIR = Path(__file__).parent.parent.resolve()

# ============================================================================
# LLM Configuration
# ============================================================================

# Model Configuration
# Gemini LLM models — only the latest Flash (3.8) and the current Pro (3.1) are
# offered. All Gemini 2.5 and older models have been removed.
LLM_MODEL_GEMINI_FLASH = "gemini-3.8-flash"
LLM_MODEL_GEMINI_PRO = "gemini-3.1-pro-preview"
LLM_MODEL_OPENAI = "openai"
LLM_MODEL_ANTHROPIC = "anthropic"

# Latest Flash model is the default.
DEFAULT_LLM_MODEL = LLM_MODEL_GEMINI_FLASH

# Provider keys — used in /api/versions response and availability checks
LLM_PROVIDER_GOOGLE    = "google"
LLM_PROVIDER_OPENAI    = "openai"
LLM_PROVIDER_ANTHROPIC = "anthropic"

# Specific model versions mapped to each provider
LLM_MODEL_VERSIONS = {
    LLM_MODEL_GEMINI_FLASH: "gemini-3.8-flash",
    LLM_MODEL_GEMINI_PRO: "gemini-3.1-pro-preview",
    LLM_MODEL_OPENAI: "gpt-4o",
    LLM_MODEL_ANTHROPIC: "claude-3-5-sonnet-20241022",
}

# LLM Retry Configuration (for handling 503 overload errors)
LLM_MAX_RETRIES = 4  # Maximum number of retry attempts
LLM_INITIAL_RETRY_DELAY = 2.0  # Initial delay in seconds before first retry
LLM_MAX_RETRY_DELAY = 30.0  # Maximum delay in seconds between retries
LLM_BACKOFF_MULTIPLIER = 2.0  # Exponential backoff multiplier

# Live thought-summary progress (Gemini include_thoughts → job status_text)
LLM_PROGRESS_THROTTLE_S = 0.3
LLM_STATUS_TEXT_MAX_CHARS = 120
LLM_PROGRESS_THINKING_MIN = 8
LLM_PROGRESS_THINKING_MAX = 40
LLM_PROGRESS_WRITING_MIN = 40
LLM_PROGRESS_WRITING_MAX = 90

# 3D model analysis — entity grouping (utils/entity_grouping.py)
# Identical entities are collapsed into groups (G1, G2, …) so the prompt and the
# LLM's answer scale with the number of distinct object kinds, not entity count.
MODEL_ANALYSIS_MAX_INPUT_TOKENS = 20_000  # Hard cap on the text prompt (estimated)
MODEL_ANALYSIS_CHARS_PER_TOKEN = 4        # Cheap provider-agnostic token estimate
MODEL_ANALYSIS_SIZE_ROUND_M = 0.05        # Bbox-size rounding for the group signature
MODEL_ANALYSIS_PROMPT_SAMPLE_IDS = 5      # Speckle IDs kept per object in downstream agent prompts

# Default Sound Parameters (consolidated from multiple sources)
DEFAULT_DBFS = -18.0  # Default volume level in dBFS (decibels relative to full scale)
LLM_SUGGESTED_INTERVAL_SECONDS = 30.0  # LLM-suggested interval between sounds
DEFAULT_DURATION_SECONDS = 5.0  # Default sound duration in seconds

# dBFS Range (0 dBFS = digital full scale / clipping, so the range is negative)
DBFS_MIN = -60.0
DBFS_MAX = 0.0

# Calibrated levels: every sound's level is dB(A) at 1 m from its source (a global room
# tone: dB(A) in the room). Mirrors SOURCE_LEVEL and LEVEL_DBA in
# frontend/src/utils/constants.ts. A legacy dBFS level is dB(A) - SPL_AT_0_DBFS.
SPL_AT_0_DBFS = 98.0  # dB(A) at 1 m of a sound played at 0 dBFS: the fixed anchor of the scale
LEVEL_DBA_MIN = 20.0
LEVEL_DBA_MAX = 110.0
# Speech effort levels, dB(A) at 1 m (ISO 9921:2003 Table A.1: relaxed 54, normal 60,
# raised 66, loud 72, shouted (very loud) 78). A speech entry's delivery style (TTS
# `speech_metadata.style`) picks its row; no keyword = normal. First matching row wins
# (keywords are substrings of the lower-cased style). Used by utils/speech_style.py for
# the level of an orchestrated speech entry and the scene-edit level proposal; the style
# presets the user picks are TTS_STYLE in frontend/src/utils/constants.ts. The row key is
# sent to the frontend as `OrchestrateEntry.effort` (its Lombard raise: LOMBARD.EFFORTS).
SPEECH_EFFORT_NORMAL_KEY = "normal"  # effort of a style without keyword
SPEECH_EFFORT_NORMAL_DBA = 60.0
SPEECH_EFFORT_LEVELS_DBA = (
    # ISO 9921 has no whisper level: 45 dB(A) at 1 m is a placeholder (plan R7), 15 dB under normal talk.
    {"key": "whisper", "keywords": ("whisper", "under their breath", "under his breath", "under her breath", "hushed"),
     "level": 45.0},
    {"key": "shouted", "keywords": ("shout", "yell", "scream", "call out", "calling out", "bellow", "cheer"),
     "level": 78.0},
    {"key": "loud", "keywords": ("loud", "angry", "furious"),
     "level": 72.0},
    {"key": "raised", "keywords": ("raised", "projecting", "announc", "lectur", "presenting", "addressing"),
     "level": 66.0},
    {"key": "relaxed", "keywords": ("soft", "quiet", "gentle", "murmur", "mumbl", "tired", "sleepy", "sad", "shy",
                                   "subdued", "low voice", "lowered voice", "discreet"),
     "level": 54.0},
)
# Level bands and defaults per sound category, dB(A) at 1 m (= LEVEL_DBA.CLAMP / DEFAULTS in the frontend).
LEVEL_DBA_CLAMP = {"speech": (35.0, 85.0), "sound_event": (30.0, 105.0), "background": (20.0, 80.0)}
LEVEL_DBA_DEFAULTS = {"speech": SPEECH_EFFORT_NORMAL_DBA, "sound_event": 65.0, "background": 40.0}
# Reference ladder the level-estimating prompts quote (llm_service._level_ladder_rules): typical
# A-weighted levels at 1 m of common sources, dB(A) (min, max). Anchors of SOURCES, never of places:
# the scenarist stays free text and the LLM interpolates from these for any other source.
LEVEL_REFERENCE_LADDER_DBA = (
    ("HVAC supply grille", 35, 45),
    ("refrigerator or fan", 40, 50),
    ("keyboard typing", 50, 60),
    ("footsteps on a hard floor", 55, 65),
    ("cup or plate set on a table", 60, 70),
    ("coffee machine", 65, 75),
    ("street traffic outside a window", 65, 75),
    ("door closing", 70, 80),
    ("door slam", 80, 90),
)
# Level reduction of an opening for an outdoor sound heard through it, dB (outdoor level at 1 m
# minus this, at the opening). Order of magnitude of a facade's sound insulation.
OPENING_REDUCTION_DB = (("closed window", 30), ("tilted window", 15), ("open window", 10))
# Positioned background sources (foley rule 9): a bed heard along an opening wider than this gets
# 2..FOLEY_POINTS_MAX "points"; utils/foley_points.split_foley_points makes one entry per point,
# each at the level minus 10·log10(N) (rounded to FOLEY_POINT_LEVEL_DECIMALS) so the sum keeps it.
FOLEY_WIDE_OPENING_M = 3.0
FOLEY_POINTS_MAX = 4
FOLEY_POINT_LEVEL_DECIMALS = 1
# Added to the prompt of every part after the first ({k}: part number, {n}: parts): generated files are
# named by a hash of the prompt, so identical prompts in one request would give one identical clip per part.
FOLEY_POINT_PROMPT_DETAIL = "another stretch of the same opening, part {k} of {n}"
# Level profile of a sound file (utils/loudness.measure_level_profile, POST /api/sounds/level-profiles)
LEVEL_PROFILE_DECIMALS = 2
# White noise this far under full scale (RMS) is added before the filters: a file with digital
# silence otherwise drives the filter states into subnormal numbers, 60 times slower to compute
# (a 30 s file with 25 s of silence: 12.7 s instead of 0.2 s). It is 1e-40 in power, far under
# the BS.1770 absolute gate.
LEVEL_PROFILE_DITHER_RMS = 1e-20
LEVEL_PROFILE_DITHER_SEED = 0
LEVEL_PROFILES_MAX_FILES = 200  # files of one POST /api/sounds/level-profiles
TTS_STYLE_MAX_CHARS = 200  # delivery-style instruction sent with a TTS request

# Speed of sound (shared by all simulation methods)
DEFAULT_SPEED_OF_SOUND = 343.0  # m/s

# Interval Range (seconds)
INTERVAL_MIN = 5.0
INTERVAL_MAX = 300.0

# Duration Range (seconds)
DURATION_MIN = 5.0
DURATION_MAX = 25.0

# Foley Artist Configuration
# "Sound detail" level: how finely the foley agent splits scenario actions into
# distinct sound-event cards. `max_events` is an indicative ceiling for a busy
# scenario (discrete "sound event" entries only — background beds and speech are
# not counted); a quiet scenario still yields few events. Mirrors
# FOLEY_SOUND_DETAIL_OPTIONS in frontend/src/utils/constants.ts.
FOLEY_SOUND_DETAIL_LEVELS = {
    "essential": {
        "max_events": 5,
        "granularity": (
            "Merge broadly: one entry per broad sound category (e.g. all footsteps together, "
            "all furniture handling together, all tableware together)."
        ),
    },
    "balanced": {
        "max_events": 10,
        "granularity": (
            "Split only when the sound source or the action clearly differs "
            "(e.g. chair scraping vs. chair creaking are two entries; footsteps stay one entry)."
        ),
    },
    "detailed": {
        "max_events": 16,
        "granularity": (
            "Split by sound source, action AND material/surface "
            "(e.g. footsteps on carpet vs. footsteps on parquet, ceramic cup vs. glass placed on a table)."
        ),
    },
    "exhaustive": {
        "max_events": 24,
        "granularity": (
            "Give every distinct audible interaction its own entry; only merge true repeats of the "
            "same source, action and material."
        ),
    },
}
DEFAULT_FOLEY_SOUND_DETAIL = "balanced"

# Most distinct audio copies generated for one sound (frontend MAX_SEED_COPIES).
MAX_SEED_COPIES = 5

# Scene "Atmosphere" (calm / normal / lively): how busy the generated scene is.
# One row feeds every agent — the scenarist's activity level, the foley agent's
# off-screen venue sources and recurrence rates, the speech agent's dialogue
# density — and the frontend crowd-bed rule (mirrored as SCENE_LIVELINESS_OPTIONS
# in frontend/src/utils/constants.ts).
SCENE_LIVELINESS_LEVELS = {
    "calm": {
        "activity": (
            "Calm: people are unhurried and mostly quiet; activities are slow and rarely overlap."
        ),
        "rate_multiplier": 0.45,
        "venue_sources": "at most one off-screen venue source",
        "speech_lines_per_speaker_per_30s": 2,
        "speech_max_group_gap_s": 12,
    },
    "normal": {
        "activity": (
            "Normal: an ordinary, believable level of activity for this kind of place and time."
        ),
        "rate_multiplier": 0.7,
        "venue_sources": "one or two off-screen venue sources",
        "speech_lines_per_speaker_per_30s": 3,
        "speech_max_group_gap_s": 8,
    },
    "lively": {
        "activity": (
            "Lively: the place is busy; people move, handle things and talk a lot, and several "
            "activities overlap at any moment."
        ),
        "rate_multiplier": 1.0,
        "venue_sources": "two or three off-screen venue sources",
        "speech_lines_per_speaker_per_30s": 5,
        "speech_max_group_gap_s": 4,
    },
}
DEFAULT_SCENE_LIVELINESS = "normal"

# Recurring activities (foley `recurrence`, expanded in utils/recurrence.py):
# an ongoing action (reading, typing, sipping…) is given a rate instead of hand-
# listed times; code spreads its occurrences with seeded, irregular gaps.
RECURRENCE_MIN_GAP_S = 0.4           # shortest end-to-start gap between two occurrences
RECURRENCE_MAX_OCCURRENCES = 24      # cap per entry (keeps the DAW and solver light)
RECURRENCE_OCCURRENCES_PER_COPY = 3  # one distinct audio copy per this many occurrences
# Gaps are drawn log-normally around the mean (mean kept), so an irregular
# activity has many short gaps, some long pauses and the odd burst.
RECURRENCE_GAP_SIGMA_STEADY = 0.2      # log-spread of a steady rhythm (walking)
RECURRENCE_GAP_SIGMA_IRREGULAR = 0.85  # log-spread of an irregular one (page turns, sips)
RECURRENCE_GAP_MAX_FACTOR = 4.0        # longest pause = this × the mean gap
RECURRENCE_FIRST_OFFSET_FACTOR = 0.6   # irregular: first occurrence up to this × mean gap after start
RECURRENCE_DEFAULT_DURATION_S = 2.0  # one occurrence's length when the entry gives none
SCENARIO_DEFAULT_DURATION_S = 150    # scene length when a request / scenario gives none


# Virtual room extents used to anchor scenario sound positions when no context
# model (3D layout analysis) is available. Speckle Z-up: X = width, Y = depth,
# Z = height, floor at z = 0. Keeps LLM-guessed [x, y, z] positions inside a
# plausible 6 x 10 x 3 m room instead of a tiny origin-centred cluster.
VIRTUAL_ROOM_DIMENSIONS = {"width": 6.0, "depth": 10.0, "height": 3.0}


def bounds_from_dimensions(width: float, depth: float, height: float) -> dict:
    """total_bounds of a width x depth x height room centred on the origin in
    X/Y with its floor at z = 0 (the virtual-room convention)."""
    return {
        "min": [-width / 2, -depth / 2, 0.0],
        "max": [width / 2, depth / 2, height],
        "width": width,
        "depth": depth,
        "height": height,
    }


VIRTUAL_ROOM_BOUNDS = bounds_from_dimensions(
    VIRTUAL_ROOM_DIMENSIONS["width"],
    VIRTUAL_ROOM_DIMENSIONS["depth"],
    VIRTUAL_ROOM_DIMENSIONS["height"],
)

# Room size the scenarist may read from the prompt / image when no model is
# loaded (e.g. "a room of 8x10x4"). Dimensions outside this range are ignored
# and the virtual room is used instead.
SCENARIO_ROOM_DIM_MIN_M = 1.0
SCENARIO_ROOM_DIM_MAX_M = 300.0

# Where the scenario agents' room extents come from (meta.room_source).
ROOM_SOURCE_MODEL = "model"        # model analysis total_bounds
ROOM_SOURCE_REQUEST = "request"    # live model / uploaded geometry bounds
ROOM_SOURCE_SCENARIO = "scenario"  # dimensions the scenarist read from the prompt
ROOM_SOURCE_DEFAULT = "default"    # VIRTUAL_ROOM_BOUNDS fallback

# LLM-guessed foley / speech positions are clamped this far inside the room
# extents, so a guess outside the room still lands in it.
SOUND_POSITION_WALL_MARGIN_M = 0.2

# Sound groups of a scene: group mute / solo / volume are keyed "<scene_id>::<group_id>"
# (frontend sceneGroupKey), so a Shared group of one scene never leaks into another.
SCENE_GROUP_KEY_SEPARATOR = "::"

# Scene scope (utils/scene_scope.py): the part of the model a scene is about.
# A drawn area cuts the object list the agents see to the objects in it, plus
# the neighbours within SCENE_SCOPE_RING_M, plus every opening (by name).
SCENE_SCOPE_RING_M = 2.0
SCENE_SCOPE_POLYGON_MAX_POINTS = 64   # vertices of a drawn area (request limit)
SCENE_SCOPE_FOCUS_MAX = 50            # focus object ids per request
SCENE_SCOPE_OPENING_WORDS = ("door", "window", "opening", "gate")
# Photo viewpoint (a listener's camera pose): which objects its frustum sees.
SCENE_VIEW_FILM_GAUGE_MM = 35.0       # THREE.PerspectiveCamera default film gauge
# The viewer's own FPS zoom when a listener has no saved focal length: the
# @speckle/viewer camera's 55° vertical FOV at 16:9 (THREE getFocalLength).
SCENE_VIEW_DEFAULT_FOCAL_MM = 18.9
SCENE_VIEW_ASPECT = 16 / 9
SCENE_VIEW_MAX_IDS = 40               # visible object ids named in the scenarist prompt
# Zones of a space split into several scenes (utils/scene_zones.py): the model
# analysis names them from spatial areas cut in code, code builds their outlines.
SCENE_ZONES_MAX = 6
# Spatial areas the analysis LLM composes zones from: at most this many in the model
# (shared between storeys by footprint), one per this much floor (m²) of a storey.
SCENE_ZONE_AREAS_MAX = 12
SCENE_ZONE_AREA_TARGET_M2 = 25.0
SCENE_ZONE_KMEANS_ITERATIONS = 30     # Lloyd steps cutting a storey into areas
SCENE_ZONE_PROMPT_GROUPS_MAX = 8      # groups named per area line in the analysis prompt
# A zone with fewer objects is dropped, its areas given to the others; an area holds at least as many.
SCENE_ZONE_MIN_OBJECTS = 2
# A member spanning more than this share of the model's width or depth is
# structure (floor, ceiling, slab, long wall): in no zone.
SCENE_ZONE_STRUCTURE_FOOTPRINT_SHARE = 0.5
# A member belongs to the highest storey whose floor is at most this far above its bottom.
SCENE_ZONE_STOREY_BELOW_M = 0.3
# A storey floor is at least this far above the one below, and a zone outline is this high.
SCENE_ZONE_STOREY_HEIGHT_M = 3.0
# Storey floors are found in height bins of this size (m) holding at least this share of the objects.
SCENE_ZONE_STOREY_BIN_M = 0.5
SCENE_ZONE_STOREY_MIN_SHARE = 0.05
# A zone outline bounds the guessed positions of its sounds (people standing, walking around
# the furniture), so the hull of the members is grown by this much (clipped to the model).
SCENE_ZONE_OUTLINE_MARGIN_M = 1.0
# Shared group of a zoned scene: the global beds of the whole space (async_shared_beds).
SCENE_SHARED_BEDS_MAX = 3
SCENE_SHARED_BED_DURATION = "00:20"   # one loop of a bed when the agent gives no duration

# ============================================================================
# Audio Processing Configuration
# ============================================================================

# Loudness calibration (utils/loudness.py) — every sound file the backend writes
# (generated, TTS, uploaded, catalog, ElevenLabs, SED extract, FX save)
# is normalized to one perceived-loudness anchor, so the per-sound dB sliders are
# pure offsets from that anchor.
# Loudness = ITU-R BS.1770 gated integrated loudness: K-weighting + 400 ms blocks
# + absolute / relative gates. The gates drop silence and quiet tails, so a sparse
# event (bark, door) is measured on its active part, not diluted by the gaps.
TARGET_LOUDNESS_LUFS = -20.0       # Loudness of a file calibrated to DEFAULT_DBFS (the anchor)
LOUDNESS_BLOCK_S = 0.4             # BS.1770 gating block
LOUDNESS_BLOCK_OVERLAP = 0.75      # BS.1770 block overlap
LOUDNESS_ABSOLUTE_GATE_LUFS = -70.0  # Blocks below this are silence; a file entirely below is left as is
LOUDNESS_RELATIVE_GATE_LU = -10.0  # Blocks this far below the ungated mean are ignored
LOUDNESS_MAX_GAIN_DB = 40.0        # Cap on the normalization boost (a near-silent file stays quiet)
# K-weighting filters (BS.1770 stage 1 high shelf + stage 2 high-pass), designed per
# sample rate with De Man's analog parameters (reproduce the BS.1770 48 kHz coefficients)
K_WEIGHT_SHELF_HZ = 1681.974450955533
K_WEIGHT_SHELF_GAIN_DB = 3.999843853973347
K_WEIGHT_SHELF_Q = 0.7071752369554196
K_WEIGHT_SHELF_VB_EXPONENT = 0.4996667741545416  # band gain Vb = Vh ** exponent
K_WEIGHT_HIGHPASS_HZ = 38.13547087602444
K_WEIGHT_HIGHPASS_Q = 0.5003270373238773
# True-peak limiter: keeps the calibrated loudness and only catches the overs,
# instead of turning the whole file down (which made punchy sounds quieter than beds).
TRUE_PEAK_CEILING_DBTP = -1.0      # Max true peak of a calibrated file
TRUE_PEAK_OVERSAMPLE = 4           # Oversampling used to measure inter-sample peaks
TRUE_PEAK_CHUNK_SAMPLES = 1 << 20  # Oversample in chunks so long uploads stay small in memory
TRUE_PEAK_CHUNK_PAD = 64           # Input samples of context on each side of a chunk
LIMITER_WINDOW_MS = 10.0           # Look-ahead hold + smoothing window of the gain envelope

# Sample Rate
AUDIO_SAMPLE_RATE = 48000  # MASTER output sample rate (Hz) for every file the backend writes.
                           # Mirror of frontend/src/utils/constants.ts AUDIO_SAMPLE_RATE (AudioContext rate).
                           # Model/solver-native rates below are resampled to this via utils/resampling.py.
RESAMPLE_MAX_DENOMINATOR = 1000  # Max up/down factor when approximating a non-integer rate ratio (resample_poly)

# Audio Processing Thresholds
DENOISING_REDUCTION_STRENGTH = 0.8  # Noise reduction strength (prop_decrease)

# Denoising – onset-based noise-profile detection
DENOISING_NOISE_PROFILE_DURATION = 0.5  # Desired duration (seconds) of noise profile to extract
DENOISING_NOISE_PROFILE_MIN_DURATION = 0.1  # Minimum silence before first onset to consider it usable
DENOISING_NOISE_PROFILE_RATIO = 0.1  # Noise clip is valid if its RMS < this fraction of overall peak amplitude
DENOISING_MIN_PEAK_AMPLITUDE = 0.001  # Below this peak the whole signal is silent — skip denoising
DENOISING_ONSET_HOP_LENGTH = 512  # Hop length (samples) for onset detection
DENOISING_ONSET_PRE_MARGIN = 0.02  # Seconds before first onset to exclude (avoids onset bleed)
DENOISING_TRIM_MERGE_THRESHOLD = 0.2  # Max silence (seconds) between SFX to merge into one continuous region
# Trim region silence test (RMS envelope). A frame is silent when it is below BOTH
# TRIM_SILENCE_DB under the loudest frame AND TRIM_NOISE_FLOOR_MARGIN_DB above the clip's own
# noise floor (10th-percentile frame) — the floor term lets hissy clips trim too. A clip whose
# floor is within TRIM_MIN_DYNAMIC_DB of its loudest frame has no silence (sustained texture).
TRIM_SILENCE_DB = -50.0
TRIM_NOISE_FLOOR_MARGIN_DB = 6.0
TRIM_MIN_DYNAMIC_DB = 20.0
TRIM_RELEASE_S = 0.1  # kept after the last loud frame so a cut never clips the decay
TRIM_FRAME_LENGTH = 2048  # RMS frame (samples); hop = DENOISING_ONSET_HOP_LENGTH

# Loop detection (seamless-loop region finder) — decimated-envelope search.
# The envelope is decimated to LOOP_FINDER_HOP_SEC resolution so the period scan
# is O(decimated²) instead of the O(n²) full-rate brute force that made the old
# client-side finder take minutes.
LOOP_FINDER_HOP_SEC = 0.01  # Decimation hop (seconds) for the energy envelope
LOOP_FINDER_MIN_LOOP_SEC = 0.5  # Shortest loop window to consider
LOOP_FINDER_MAX_SCAN_SEC = 8.0  # Longest loop window to consider
LOOP_FINDER_ALIGN_REPEATS = 3  # How many loop repeats are aligned when scoring a period
LOOP_FINDER_MIN_MATCH_SCORE = 0.5  # Normalized cross-correlation floor for an acceptable loop
LOOP_FINDER_LENGTH_PENALTY = 0.15  # Fractional score discount across the scan range, favoring shorter loops

# ============================================================================
# Audio Generation Configuration
# ============================================================================

# Audio Generation Models
AUDIO_MODEL_TANGOFLUX = "tangoflux"
AUDIO_MODEL_SA3 = "stable-audio-3"  # StabilityAI stable-audio-3 (small-sfx)
AUDIO_MODEL_ELEVENLABS = "elevenlabs"  # browser-side SFX v3 (frontend AUDIO_MODEL_ELEVENLABS); the backend only tunes LLM prompts for it
DEFAULT_AUDIO_MODEL = AUDIO_MODEL_SA3  # Default model for text-to-audio

# Device Configuration
# Set to false to force CPU mode (useful for systems with limited GPU memory)
FORCE_CPU_MODE = os.environ.get("FORCE_CPU_MODE", "false").lower() == "true"

# TangoFlux Model
TANGOFLUX_MODEL_NAME = "declare-lab/TangoFlux"
TANGOFLUX_NATIVE_SAMPLE_RATE = 44100  # TangoFlux VAE output rate (resampled to AUDIO_SAMPLE_RATE)
# Optional: "bfloat16" halves VRAM (~9-10GB vs ~18-20GB fp32) at a small quality cost.
# Leave unset (None) for full fp32 precision.
TANGOFLUX_DTYPE = os.environ.get("TANGOFLUX_DTYPE") or None
# Local weights copy. Unlike the HF hub cache (symlinks, needs Windows Developer
# Mode/admin), downloading with `local_dir` copies plain files — required on Windows.
TANGOFLUX_LOCAL_DIR = os.environ.get("TANGOFLUX_LOCAL_DIR") or str(
    BACKEND_DIR / "data" / "models" / "TangoFlux"
)
# GPU worker warm-up generation (TangoFlux only stays resident when TANGOFLUX_RESIDENT is set)
TANGOFLUX_WARMUP_DURATION_SECONDS = 1
TANGOFLUX_WARMUP_STEPS = 2
# TangoFlux is not the default model (Stable Audio 3 is) and holds ~4.3 GB of GPU memory, which the
# PFFDTD wave solver needs: by default the GPU worker loads it on its first job and frees it after
# TANGOFLUX_IDLE_UNLOAD_S without a job. TANGOFLUX_RESIDENT=true restores load-at-startup + warm-up.
TANGOFLUX_RESIDENT = os.environ.get("TANGOFLUX_RESIDENT", "false").lower() == "true"
TANGOFLUX_IDLE_UNLOAD_S = float(os.environ.get("TANGOFLUX_IDLE_UNLOAD_S", str(30 * 60)))

# GPU sharing between the PFFDTD wave solver and Stable Audio 3 (services/gpu_arbiter.py). While a PFFDTD
# pipeline runs it holds GPU_WAVE_CLAIM_KEY (TTL, refreshed). The SA3 worker moves its weights to system
# RAM (~1 s each way) when the free memory does not cover the claim's grid plus a generation peak, and
# only brings them back for a job when the free memory covers SA3 plus the grid, so a generation never
# takes memory the solve needs.
GPU_WAVE_CLAIM_KEY = "gpu:wave_claim"
GPU_WAVE_CLAIM_TTL_S = 60
GPU_WAVE_CLAIM_REFRESH_S = 20
GPU_WAVE_CLAIM_WAIT_S = 30          # the solve waits at most this long for SA3 to leave the GPU
GPU_WAVE_CLAIM_MARGIN_BYTES = int(0.4e9)   # CUDA context + engine buffers beyond the two pressure fields
SA3_GPU_STATE_KEY = "gpu:sa3_state"       # "resident" | "offloaded" (TTL: absent = no SA3 worker)
SA3_GPU_STATE_TTL_S = 30
SA3_GPU_NEED_BYTES = int(3.0e9)     # SA3 weights (2.2 GB) + generation peak (0.7 GB), measured 2026-11-22
SA3_GPU_PEAK_BYTES = int(0.8e9)     # what a generation adds above the resident weights
SA3_GPU_MOVABLE_KEY = "gpu:sa3_movable_bytes"   # GPU bytes SA3 would release by moving to RAM (TTL)
# Live wave-solve budget (services/gpu_arbiter.wave_gpu_budget): free GPU memory + what SA3 would release
# - the claim margin, times this fraction (boundary arrays and engine buffers beyond the two pressure
# fields). Falls back to PFFDTD_GPU_MEMORY_GB when nvidia-smi is not available.
PFFDTD_LIVE_BUDGET_FRACTION = 0.9
SA3_GPU_WAIT_POLL_S = 5.0

# Stable Audio 3 (StabilityAI) — text-to-audio, audio-to-audio and inpainting.
# Runs in an ISOLATED conda env (soundisblue-sa3: Python 3.10, torch 2.7.1, transformers 5)
# because small-sfx needs T5GemmaEncoderModel, which is incompatible with the
# transformers 4.44 / numpy 1.26 pinned by TangoFlux in the main env. It is executed
# by a dedicated resident worker (workers/sa3_runner.py, --role sa3) launched with
# STABLE_AUDIO_PYTHON. Never import stable_audio_3 from the API process.
STABLE_AUDIO_MODEL_NAME = os.environ.get("STABLE_AUDIO_MODEL", "small-sfx")
# Interpreter of the isolated env that has `stable_audio_3` installed. Empty =
# resolved at launch time from the user's conda envs (see workers/sa3_runner.py).
STABLE_AUDIO_PYTHON = os.environ.get("STABLE_AUDIO_PYTHON", "")
# Local weights cache root (mirrors TANGOFLUX_LOCAL_DIR). Optional.
STABLE_AUDIO_LOCAL_DIR = os.environ.get("STABLE_AUDIO_LOCAL_DIR", "")
# Generation defaults (see backend/stable_audio_3_test.py)
# Steps default to the app-wide diffusion-steps value (advanced settings);
# guidance is Stable Audio 3's CFG scale, kept in [0, 1] (0.9 recommended).
STABLE_AUDIO_DEFAULT_STEPS = 25
STABLE_AUDIO_DEFAULT_GUIDANCE = 0.9
STABLE_AUDIO_GUIDANCE_MIN = 0.0
STABLE_AUDIO_GUIDANCE_MAX = 1.0
STABLE_AUDIO_DEFAULT_INIT_NOISE_LEVEL = 0.9
STABLE_AUDIO_DEFAULT_DURATION_PADDING_S = 6.0
STABLE_AUDIO_DEFAULT_SAMPLER = "pingpong"
# small-sfx generates at most its 5,292,032-sample window (StableAudioModel.generate sample_size): 120 s
# at 44.1 kHz. Longer requests were silently clamped to 120 s (a 380 s request returned 120 s). Above
# 114 s the duration padding is squeezed into what is left of the window.
STABLE_AUDIO_MAX_DURATION_S = 120.0
# Generation modes
STABLE_AUDIO_MODE_TEXT = "text"
STABLE_AUDIO_MODE_RESTYLE = "restyle"  # audio-to-audio (init_audio + init_noise_level)
STABLE_AUDIO_MODE_INPAINT = "inpaint"  # regenerate masked region(s)
STABLE_AUDIO_MODE_EXTEND = "extend"  # continuation: inpaint a region reaching the tail
# Inpaint regions are [start_seconds, end_seconds] pairs; the mask is 0 (regenerate)
# inside each region and 1 (keep) elsewhere.
STABLE_AUDIO_MAX_INPAINT_REGIONS = 8
# Directory where the API stages uploaded source audio for a transform job.
STABLE_AUDIO_SOURCE_DIR = str(BACKEND_DIR / "temp" / "sa3_sources")

# Gemini TTS Configuration — Gemini 3.8 TTS only (2.5 and 3.1-preview removed).
# Both models share the same schema (Interactions API, WAV unary output).
TTS_MODEL_GEMINI_FLASH = "gemini-3.8-flash-tts"
TTS_MODEL_GEMINI_FLASH_LITE = "gemini-3.8-flash-lite-tts"
TTS_AVAILABLE_MODELS = (
    TTS_MODEL_GEMINI_FLASH,
    TTS_MODEL_GEMINI_FLASH_LITE,
)
DEFAULT_TTS_MODEL = TTS_MODEL_GEMINI_FLASH
TTS_MODEL_NAME = DEFAULT_TTS_MODEL  # alias used by TTSService / version info
TTS_SAMPLE_RATE = 24000  # Gemini TTS native output rate (resampled to AUDIO_SAMPLE_RATE)
TTS_DEFAULT_VOICE = "Kore"
TTS_AVAILABLE_VOICES = [
    "Kore",
    "Fenrir",
    "Puck",
    "Charon",
    "Leda",
    "Orus",
    "Achird",
    "Achernar",
    "Algenib",
    "Algieba",
    "Alnilam",
    "Aoede",
    "Autonoe",
    "Callirrhoe",
    "Despina",
    "Enceladus",
    "Erinome",
    "Gacrux",
    "Iapetus",
    "Laomedeia",
    "Pulcherrima",
    "Rasalgethi",
    "Sadachbia",
    "Sadaltager",
    "Schedar",
    "Sulafat",
    "Umbriel",
    "Vindemiatrix",
    "Zephyr",
    "Zubenelgenubi",
]
# Character display names (labels) paired with their Gemini TTS voice value.
# Mirrors TTS_VOICES in frontend/src/utils/constants.ts — keep the two in sync.
# The speech agent picks character names EXCLUSIVELY from these labels.
TTS_VOICE_CHARACTERS = {
    "Chloe": "Kore",
    "Felix": "Fenrir",
    "Max": "Puck",
    "Leo": "Charon",
    "Emma": "Leda",
    "Lucas": "Orus",
    "Alex": "Achird",
    "Sofia": "Achernar",
    "David": "Algenib",
    "Oliver": "Algieba",
    "Thomas": "Alnilam",
    "Mia": "Aoede",
    "Elena": "Callirrhoe",
    "Clara": "Despina",
    "Gabriel": "Enceladus",
    "Eva": "Erinome",
    "Luna": "Gacrux",
    "Victor": "Iapetus",
    "Lara": "Laomedeia",
    "Sara": "Autonoe",
    "Julia": "Pulcherrima",
    "Oscar": "Rasalgethi",
    "Arthur": "Sadachbia",
    "Louis": "Sadaltager",
    "Marcus": "Schedar",
    "Maya": "Sulafat",
    "Simon": "Umbriel",
    "Nina": "Vindemiatrix",
    "Zoe": "Zephyr",
    "Benjamin": "Zubenelgenubi",
}
# Allowed character names the speech agent may assign (the TTS voice labels).
TTS_CHARACTER_NAMES = list(TTS_VOICE_CHARACTERS.keys())
# Gender of each classic voice (Google's prebuilt voice list). The speech agent
# picks a name of the person's gender, and a regional/custom voice swap keeps it,
# even when the live voice library is unreachable (services/tts_voice_service.py).
TTS_VOICE_GENDER_FEMALE = "female"
TTS_VOICE_GENDER_MALE = "male"
TTS_FEMALE_VOICES = frozenset({
    "Kore", "Leda", "Achernar", "Aoede", "Autonoe", "Callirrhoe", "Despina",
    "Erinome", "Gacrux", "Laomedeia", "Pulcherrima", "Sulafat", "Vindemiatrix", "Zephyr",
})
TTS_VOICE_GENDERS = {
    voice: (TTS_VOICE_GENDER_FEMALE if voice in TTS_FEMALE_VOICES else TTS_VOICE_GENDER_MALE)
    for voice in TTS_AVAILABLE_VOICES
}
# Scene edit chat (routers/scene_edit.py, services/scene_edit_service.py).
# Mirrored in frontend/src/utils/constants.ts SCENE_EDIT.
SCENE_EDIT_INSTRUCTION_MAX_CHARS = 2000      # user message length sent to the agents
SCENE_EDIT_HISTORY_MAX_MESSAGES = 12         # earlier chat turns given to the edit agent
SCENE_EDIT_HISTORY_MESSAGE_MAX_CHARS = 600   # each earlier turn is cut to this length
SCENE_EDIT_MAX_OPS = 40                      # ops kept per turn (the rest are dropped with a warning)
SCENE_EDIT_MAX_NEW_SOUNDS = 8                # add_sound + add_speaker per turn
SCENE_EDIT_LEVEL_DELTA_MAX_DB = 24.0         # |delta_db| of one set_level op
SCENE_EDIT_MAX_VARIANTS = 5                  # set_variants upper bound (MAX_SEED_COPIES on the frontend)
SCENE_EDIT_MAX_TIMES = 40                    # occurrences per sound in one op
SCENE_EDIT_MAX_LINES = 12                    # speech lines per speaker card
SCENE_EDIT_SOUND_DURATION_RANGE_S = (0.5, 30.0)
SCENE_EDIT_SCENE_DURATION_RANGE_S = (5.0, 600.0)
SCENE_EDIT_TEMPERATURE = 0.2

# ── TTS language / dialect resolution (services/tts_voice_catalog.py,
#    utils/language_resolver.py, routers/tts_voices.py) ──────────────────────
# Gemini 3.8 rejects anything but a BCP-47 tag in speech_config.language, and the
# spoken language follows the transcript text — dialect/accent comes from the
# VOICE. The Extended Voice Library (client.voices.list) is fetched live and
# cached in Redis so new regional voices appear without a code change.
TTS_VOICE_CATALOG_REDIS_KEY = "tts:voice_catalog"
TTS_VOICE_CATALOG_TTL_SECONDS = 24 * 3600
TTS_VOICE_CATALOG_PAGE_SIZE = 100
TTS_VOICE_CATALOG_RETRY_SECONDS = 60  # back-off after a failed library fetch
# Accent of the 30 classic prebuilt voices (Kore, Puck, …). A language resolving
# to this accent keeps the characters' classic voices instead of swapping them.
TTS_CLASSIC_VOICE_ACCENT = "General American"
# Babel display-name locales used to match free text ("Swiss German",
# "Schweizerdeutsch", "suisse allemand") to a BCP-47 tag.
TTS_LANGUAGE_NAME_LOCALES = ("en", "de", "fr", "it")
TTS_CUSTOM_VOICE_GENDERS = (TTS_VOICE_GENDER_FEMALE, TTS_VOICE_GENDER_MALE)
TTS_CUSTOM_VOICE_TYPE = "prompted"
TTS_CUSTOM_VOICE_DISPLAY_NAME_MAX = 64
TTS_CUSTOM_VOICE_DESCRIPTION_MAX = 600
TTS_CUSTOM_VOICE_DESCRIPTION_TEMPLATE = (
    "Native {dialect} speaker in their 30s. Speaks everyday {dialect} "
    "with fully authentic regional pronunciation, vocabulary and intonation, "
    "never the standard written form."
)  # gender is passed separately (voices.create ``gender``)
# Gemini 3.8 inline vocal tags (speech-generation docs). Transcripts are read
# verbatim, so any other bracketed text — e.g. "[excitedly]" — is spoken aloud.
# Keep tags in English even for non-English transcripts. Only point-in-time
# vocal bursts and pauses belong inline: sustained delivery (whispering, emotion,
# pacing) is a turn-level `speech_metadata.style` per the docs, and an inline
# "<whispering>" gets read aloud by gemini-3.8-flash-tts.
TTS_INLINE_VOCAL_TAGS = (
    "<laugh>", "<chuckle>", "<giggle>", "<sigh>", "<cough>", "<throat-clearing>",
    "<gasp>", "<breath>", "<exhales>", "<yawn>", "<sneeze>", "<sob>", "<groan>",
    "<shout>", "<short pause>", "<long pause>",
)
# Language-resolution outcomes (LanguageMatch.kind). Mirrored in
# frontend/src/types/ttsLanguage.ts.
TTS_LANGUAGE_MATCH_CUSTOM = "custom"
TTS_LANGUAGE_MATCH_LIBRARY = "library"
TTS_LANGUAGE_MATCH_TAG = "tag"
TTS_LANGUAGE_MATCH_UNKNOWN = "unknown"

# Default Generation Parameters (TangoFlux)
DEFAULT_GUIDANCE_SCALE = 4.5  # Default guidance scale for generation
DEFAULT_DIFFUSION_STEPS = 50  # Default number of diffusion steps
DEFAULT_SEED_COPIES = 1  # Default number of copies per sound
DEFAULT_INTERVAL_BETWEEN_SOUNDS = 0  # Default interval between sounds (sequential playback)

# File Processing
FILENAME_MAX_LENGTH = 50  # Maximum length for filename from prompt
PARAM_HASH_LENGTH = 8  # Length of parameter hash for unique identification

# Filename Sanitization
WINDOWS_ILLEGAL_FILENAME_CHARS = r'<>:"/\|?*'  # Windows illegal filename characters

# ============================================================================
# Pyroomacoustics Acoustic Simulation Configuration
# ============================================================================

# Simulation Modes
PYROOMACOUSTICS_SIMULATION_MODE_MONO = "mono"  # Single microphone (1 channel)
PYROOMACOUSTICS_SIMULATION_MODE_FOA = "foa"  # First-Order Ambisonics (4 channels: W, X, Y, Z)
PYROOMACOUSTICS_SIMULATION_MODE_HOA = "hoa"  # Higher-order ambisonics, (order+1)^2 channels (compas_acoustics engine only)

# Geometric-acoustics engine behind /api/pyroomacoustics/*:
#   "compas_acoustics" — gramaziokohler/compas_acoustics (bouiz fork, branch engine-integration):
#       mono = Mono (ISM + ray tracing, optional UDFA diffraction), FOA/HOA = Ambisonics hybrid
#       (ISM early part + directional FDN late part, UDFA/BTMS diffraction)
#   "pyroomacoustics" — the legacy direct pyroomacoustics path (patched fork, room per emitter)
# A request may name its engine; ACOUSTICS_ENGINE (env) sets the default.
ACOUSTICS_ENGINE_COMPAS_ACOUSTICS = "compas_acoustics"
ACOUSTICS_ENGINE_PYROOMACOUSTICS = "pyroomacoustics"
ACOUSTICS_ENGINES = (ACOUSTICS_ENGINE_COMPAS_ACOUSTICS, ACOUSTICS_ENGINE_PYROOMACOUSTICS)
def _default_acoustics_engine() -> str:
    """ACOUSTICS_ENGINE (env), else compas_acoustics when it is installed, else the legacy engine
    (so a host whose env has not been updated yet keeps simulating)."""
    import importlib.util
    chosen = os.environ.get("ACOUSTICS_ENGINE")
    if chosen:
        return chosen
    installed = importlib.util.find_spec("compas_acoustics") is not None
    return ACOUSTICS_ENGINE_COMPAS_ACOUSTICS if installed else ACOUSTICS_ENGINE_PYROOMACOUSTICS


ACOUSTICS_ENGINE_DEFAULT = _default_acoustics_engine()

# compas_acoustics engine settings
CA_DIFFRACTION_OFF = "off"
CA_DIFFRACTION_MODELS = (CA_DIFFRACTION_OFF, "udfa", "btms")  # btms: ambisonic output only
CA_DIFFRACTION_DEFAULT = CA_DIFFRACTION_OFF
CA_AMBISONIC_ORDER_DEFAULT = 2  # "hoa" mode order when the request names none
CA_AMBISONIC_ORDER_MAX = 3      # the frontend decodes up to 3rd order (16 channels)
CA_AMBISONIC_NORMALIZATION = "SN3D"  # AmbiX: ACN order + SN3D, as the legacy FOA output
CA_AIR_TEMPERATURE_RANGE_C = (0.0, 30.0)  # Cramer's range in compas_acoustics.AirConditions
CA_AIR_HUMIDITY_DEFAULT = 50.0  # % relative humidity
CA_HYBRID_SCATTERING_SPLIT = False  # Ambisonics(scattering=True): specular vs scattered early part
# Ambisonic late field (EngineSettings.tail). Removed values "ray_tracing" (CA Mono defaults)
# and "legacy" (pyroomacoustics FOA capsules) alias to "auto".
# "moments": Ambisonics(late_field="moments"), noise shaped by the SH energy moments of the reference's
# own rays (compas_acoustics.hybrid.moments); every other tail runs the FDN (late_field="fdn").
CA_TAIL_MOMENTS = "moments"
CA_TAILS = ("auto", "reference", "eyring", "sabine", CA_TAIL_MOMENTS)
CA_TAIL_DEFAULT = "auto"
CA_TAIL_MOMENTS_MAX_ORDER = 1  # first order (FOA) only; disabled for SOA / TOA
CA_TAIL_ALIASES = {"ray_tracing": "auto", "legacy": "auto"}
CA_N_SLOPES_MAX = 3
CA_SEED_DEFAULT = 42
# Mono(energy_thres=10 ** (-dB / 10)): a ray ends once its energy has fallen this many dB below its start
# (EngineSettings.ray_energy_threshold_db, the card's "Ray energy cut"; pyroomacoustics' default is 70 dB). At 70 dB
# the rays still carry the 500 Hz-4 kHz tail of a furnished room, and they end together: the decay bends into a
# plateau and a cliff, T30 reads 1.2-2.4 s against 0.8 s over seeds, and every ambisonic late field (FDN and SH
# moments) follows that reference. At 120 dB the T30 spread over seeds drops from 0.3-0.5 s to about 0.1 s, for
# about 40 % more ray-tracing time (HIL D 24.1, 10 000 rays, 2026-11-28).
CA_RAY_ENERGY_THRESHOLD_DB_DEFAULT = 120.0
CA_RAY_ENERGY_THRESHOLD_DB_RANGE = (60.0, 160.0)
# Mono/Ambisonics(per_pair_seeds=True): each source's rays and each pair's ray-traced tail restart from
# the seed, so a pair's response does not depend on the other pairs of the run (the app splits pairs
# over jobs and re-runs single pairs). compas_acoustics' default (False) follows pyroomacoustics.
CA_PER_PAIR_SEEDS = True

# Hybrid wave-based + geometric simulation (services/hybrid_job.py, utils/hybrid_crossover.py)
HYBRID_CROSSOVER_MODES = ("schroeder", "manual")
HYBRID_CROSSOVER_FACTOR_DEFAULT = 1.0   # x the Schroeder frequency
HYBRID_CROSSOVER_FACTOR_MIN = 0.5
HYBRID_CROSSOVER_FACTOR_MAX = 4.0       # 4 f_s: the modal overlap is high enough for rays everywhere
HYBRID_CROSSOVER_MIN_HZ = 40.0
HYBRID_CROSSOVER_MAX_HZ = 2000.0
HYBRID_CROSSOVER_FALLBACK_HZ = 200.0    # when the room's decay time or volume is unknown
# The wave solver runs to this x the crossover: its response is low-passed at its fmax, and the
# 4th-order low branch is -14 dB there (cost of the wave run grows with fmax^4).
HYBRID_WAVE_FMAX_MARGIN = 1.5
HYBRID_WAVE_DURATION_T60_FACTOR = 1.2   # wave run length when not given: this x T60
HYBRID_LEVEL_MATCH_MAX_DB = 6.0
# The wave grid of a hybrid run is refined beyond its points-per-wavelength when needed: a low
# crossover (large rooms: Schroeder ~40 Hz) would otherwise give half-metre cells, too coarse for
# the room's shape and for sources near a surface (the solver needs PFFDTD_SEED_CLEARANCE_CELLS).
HYBRID_WAVE_MAX_CELL_M = 0.15
HYBRID_WAVE_SEED_CLEARANCE_MARGIN = 1.15   # cells of clearance asked for = this x the solver's minimum
# The geometric (CPU) and wave (GPU) parts run at once: the bar goes from PARTS_START to WAVE_END
# at their weighted mean (services/progress_lanes.py HybridProgress), then the join.
HYBRID_PROGRESS_PARTS_START = 10.0
HYBRID_PROGRESS_WAVE_END = 94.0
HYBRID_PROGRESS_GA_WEIGHT = 0.5
HYBRID_ROOM_SOURCE_MAX_CHARS = 120   # the card's note on where its room estimate comes from
# Which parts a hybrid run simulates (the hybrid card can switch one off; services/hybrid_single_part.py):
# both = wave below the crossover + rays above; wave = the wave solver alone up to the crossover;
# rays = compas_acoustics alone over the full band.
HYBRID_PARTS_BOTH = "both"
HYBRID_PARTS_WAVE = "wave"
HYBRID_PARTS_RAYS = "rays"
HYBRID_PARTS = (HYBRID_PARTS_BOTH, HYBRID_PARTS_WAVE, HYBRID_PARTS_RAYS)
# When the card's wave grid cannot run as set (GPU memory, a source / listener near a surface), the
# job runs a fitted parameter set instead and offers the other (utils/hybrid_wave_fit.py): the
# crossover moves on the card's step (frontend HYBRID.CROSSOVER_HZ_STEP), the points per wavelength
# never go below WAVE_FIT_PPW_MIN (coarser grids are too dispersive to be worth the band they keep).
HYBRID_CROSSOVER_STEP_HZ = 5.0
HYBRID_WAVE_FIT_PPW_MIN = 10.0
# Key of the job's progress `partial` (and of the results' hybrid header) that carries the fit
HYBRID_WAVE_ADJUSTMENT_KEY = "wave_adjustment"

# Sound paths stored with every compas_acoustics run (services/acoustic_paths_service.py), drawn in
# the 3D view for the hovered / selected IR: image sources up to this order (direct sound = 0), capped
# at the run's own image-source order, plus the first-order diffracted paths when the card asks.
ACOUSTIC_PATHS_MAX_ORDER = 1
ACOUSTIC_PATHS_DECIMALS = 4
ACOUSTIC_PATHS_MAX_PATHS_PER_PAIR = 500  # earliest arrivals kept per source-listener pair
ACOUSTIC_PATHS_MAX_EXCLUDED_EDGES = 5000
# Grid listeners of a compas_acoustics ray-tracing run (services/grid_heatmap_service.py): the grid
# points go to one EnergyMap that keeps, per point and source, what renders its IR later
# (compas_acoustics hybrid.stored). Each point's IRs render only when the point is selected or
# activated (POST /api/pyroomacoustics/grid-point-ir, CPU-light job variant "grid_point_ir").
GRID_HEATMAP_DECIMALS = 2  # rounding of the heatmap documents
GRID_HEATMAP_DIR = str(BACKEND_DIR / "temp" / "simulations" / "grid_heatmaps")  # + /<simulation id>/
# Saved with the soundscape (routers/soundscape.py): <model dir>/GRID_HEATMAP_SAVED_DIRNAME/<simulation id>/, and
# restored to GRID_HEATMAP_DIR on load, so the heatmap and the on-demand IRs outlive the temp janitor.
GRID_HEATMAP_SAVED_DIRNAME = "grid_heatmaps"
GRID_HEATMAP_RECEIVER_KIND = "grid"  # the pair field `receiver_kind` of a grid point's pairs
GRID_HEATMAP_VARIANT = "grid_point_ir"
GRID_HEATMAP_STORE_DTYPE = "float32"
# grid_<grid id>_speech.bin (services/grid_heatmap_store.write_speech): each point's noise-free MTF per source, one
# byte per value (round(m x SCALE)), MISSING where a point is outside the room or a band has no energy. Read by
# frontend/src/lib/acoustics/grid-speech.ts, which takes the quantisation from the file's header.
GRID_SPEECH_FORMAT = "sib-grid-speech-1"
GRID_SPEECH_SCALE = 254
GRID_SPEECH_MISSING = 255
# Ambisonic orders a grid run renders (MONO, FOA): the stored late field is the SH-moment one
GRID_HEATMAP_AMBISONIC_ORDERS = (0, 1)
# Octave bands of the heatmap's parameters (Hz), as the metrics table's band rows
GRID_HEATMAP_BANDS = (125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0)
# Single numbers are the mean of these bands (ISO 3382-1), as `acoustic_parameters`
GRID_HEATMAP_SINGLE_BANDS = (500.0, 1000.0)
# Parameters per point: level (dB re a 0 dB source at 1 m), decay times, clarity
GRID_HEATMAP_PARAMETERS = ("spl", "t30", "edt", "c50")
# Decay ranges (dB below the start); T20 is not a parameter: T30 falls back to it where it cannot be fitted
GRID_HEATMAP_DECAY_RANGES_DB = {"edt": (0.0, 10.0), "t20": (5.0, 25.0), "t30": (5.0, 35.0)}
# The grid phase's bar per compas_acoustics stage (services/ca_progress.Lane), as a run's pairs: the rays dominate
GRID_HEATMAP_PROGRESS_SPANS = {
    "energy map: rays": (0.0, 0.02),
    "directional histograms": (0.0, 0.02),
    "ray tracing": (0.02, 0.85),
    "energy map: image sources": (0.85, 0.87),
    "image sources": (0.87, 0.95),
}
GRID_HEATMAP_PROGRESS_PREFIX = "Grid listeners · "
# The grid phase's rows under the card's ▾ (services/ca_progress.GridProgress): compas_acoustics traces the
# sources one after another, each source's rays split over the run's processes, then searches the image
# sources at every point in one process; the job then writes one heatmap per grid.
GRID_HEATMAP_LANE_LISTENERS = "Listeners"  # the run's ordinary pairs, rendered before the grid phase
GRID_HEATMAP_LANE_IMAGES = "Image sources"
GRID_HEATMAP_LANE_HEATMAPS = "Heatmaps"
GRID_HEATMAP_IMAGE_STAGES = ("energy map: image sources", "image sources")
GRID_HEATMAP_LOCK_TIMEOUT_S = 30.0  # waiting for the results JSON while another point's IRs append
# CPU job variants run in resident, pre-warmed processes (workers/_warm_pool.py) instead of a fresh child
# each: a grid point's IRs take ~0.7 s of work against seconds of imports and first-use setup.
WARM_CPU_VARIANTS = (GRID_HEATMAP_VARIANT,)
WARM_CPU_PRELOAD = (
    "services.grid_point_ir_service", "services.pyroomacoustics_worker", "services.compas_acoustics_engine",
    "compas_acoustics.hybrid.stored", "utils.acoustic_measurement", "utils.room_acoustics.analyser",
)
WARM_CPU_WARM_UP = "services.grid_point_ir_service:warm_up"  # one tiny render + analysis per process
CHILD_POLL_S = 0.3  # how often a slot reads its job's progress (a fresh child process)
WARM_POLL_S = 0.05  # the same for a warm job, which lasts about a second
# An ambisonic response is rendered only as long as it will be kept: the exported IR is cut where its
# energy decay reaches IR_TRIM_DECAY_DB, so the render stops where the mono reference's decay is this
# many dB further still (the two differ a little), plus a short pad. compas_acoustics' own default
# (1.5 x the longest reverberation time) renders more than is kept.
CA_RENDER_MARGIN_DB = 12.0
CA_RENDER_PAD_S = 0.05
CA_RENDER_MIN_S = 0.2
# compas_acoustics writes responses at 1/(4 pi r) ("package scale"); the app's IRs (legacy engine,
# PFFDTD, saved soundscapes, playback gains) are at 1/r. Multiplied by this at export.
CA_TO_APP_LEVEL_SCALE = 4.0 * 3.141592653589793

# Live progress of a compas_acoustics run (services/ca_progress.py). compas_acoustics reports
# (stage, done, of); each stage gets a label, the unit of its counts, and the span of a part's bar
# it covers. Spans measured on a 2 x 2 pair, order-2 ambisonic run (10k rays): ray tracing ~25 %,
# image sources ~4 %, then the three rendering steps about a quarter each.
# Stage names since compas_acoustics b66a67e: Mono reports "simulating" as it starts and "simulating i/n"
# per response; the hybrids render as "simulating: <step>". The names before it ("responses", "rendering",
# "rendering: <step>") stay mapped until requirements.txt pins an engine-integration built on b66a67e.
CA_PROGRESS_STAGE_SIMULATING = "simulating"
_CA_RENDER_STEPS = {
    "early reflections": "Early reflections",
    "late reverberation": "Late reverberation",
    "ambisonic encoding": "Ambisonic encoding",
    "binaural encoding": "Binaural encoding",
}
_CA_RENDER_STEP_SPANS = {
    "early reflections": (0.42, 0.62),
    "late reverberation": (0.62, 0.8),
    "ambisonic encoding": (0.8, 1.0),
    "binaural encoding": (0.8, 1.0),
}
_CA_RENDER_PREFIXES = ("simulating: ", "rendering: ")
CA_PROGRESS_STAGE_LABELS = {
    "references": "Reference response",
    "ray tracing": "Ray tracing",
    "diffraction": "Diffraction",
    CA_PROGRESS_STAGE_SIMULATING: "Simulating",
    "responses": "Responses",
    "image sources": "Image sources",
    "directional histograms": "Directional histograms",
    "energy map: rays": "Energy map rays",
    "energy map: image sources": "Energy map image sources",
    "rendering": "Rendering",
    **{prefix + step: label for prefix in _CA_RENDER_PREFIXES for step, label in _CA_RENDER_STEPS.items()},
}
CA_PROGRESS_STAGE_UNITS = {  # "ray tracing" counts rays (sources when one process per source traces them)
    "image sources": "reflections",  # found so far, with no total
    CA_PROGRESS_STAGE_SIMULATING: "responses",
    "responses": "responses",
    "directional histograms": "sources",
    "rendering": "pairs",
    **{prefix + step: "pairs" for prefix in _CA_RENDER_PREFIXES for step in _CA_RENDER_STEPS},
}
# Stages whose span applies only to a report with counts: bare "simulating" starts a Mono run (or a hybrid's
# reference), "simulating i/n" counts its responses at the end.
CA_PROGRESS_COUNTED_ONLY = (CA_PROGRESS_STAGE_SIMULATING,)
# The collapsed line of a run split over processes: the phase of its slowest part, then the pairs done
# ("Rendering responses · 3/18 pairs"); each part's own step and counts are in its expanded row.
CA_PROGRESS_PHASES = {
    "references": "Tracing sound paths",
    "image sources": "Tracing sound paths",
    "ray tracing": "Tracing sound paths",
    "diffraction": "Tracing sound paths",
    "directional histograms": "Tracing sound paths",
    CA_PROGRESS_STAGE_SIMULATING: "Rendering responses",
    "responses": "Rendering responses",
    "rendering": "Rendering responses",
    **{prefix + step: "Rendering responses" for prefix in _CA_RENDER_PREFIXES for step in _CA_RENDER_STEPS},
}
CA_PROGRESS_PHASE_STARTING = "Starting"
CA_PROGRESS_PHASE_DONE = "Done"  # every part has finished
CA_PROGRESS_SPANS_AMBISONIC = {
    "references": (0.0, 0.02),
    "ray tracing": (0.02, 0.27),
    "diffraction": (0.27, 0.3),
    CA_PROGRESS_STAGE_SIMULATING: (0.3, 0.34),  # the reference's responses
    "responses": (0.3, 0.34),
    "image sources": (0.34, 0.38),
    "directional histograms": (0.38, 0.42),
    "rendering": (0.42, 1.0),
    **{prefix + step: span for prefix in _CA_RENDER_PREFIXES for step, span in _CA_RENDER_STEP_SPANS.items()},
}
CA_PROGRESS_SPANS_MONO = {
    "image sources": (0.0, 0.1),
    "ray tracing": (0.0, 0.6),
    "diffraction": (0.6, 0.7),
    CA_PROGRESS_STAGE_SIMULATING: (0.7, 1.0),
    "responses": (0.7, 1.0),
}
# Key of a job's ``partial`` holding the rows of its parts that run side by side (services/progress_lanes.py)
PROGRESS_LANES_PARTIAL_KEY = "progress_lanes"
# A wave run's row: its bar at each pipeline step ("solve" spans the GPU solve's 0-100 %)
WAVE_RUN_FRACTIONS = {"grid": 0.0, "prepare": 0.02, "solve": (0.05, 0.9), "post": 0.92}
CA_PROGRESS_POLL_S = 0.5    # how often the job reads its rendering processes' progress
CA_PROGRESS_WRITE_S = 0.25  # how often a rendering process writes its own (a stage change always writes)

# Default Simulation Settings
# Hybrid ISM + ray tracing (max_order=3, air absorption on) is the validated
# configuration (see pyroomacoustics_test_ach.py and acoustic-sim.mdc). Pure
# ISM at high order produces a truncated, non-diffuse tail whose Schroeder
# decay extrapolates to an inflated RT60.
PYROOMACOUSTICS_DEFAULT_MAX_ORDER = 3  # PYROOMACOUSTICS_RAY_TRACING_RECOMMENDED_MAX_ORDER
PYROOMACOUSTICS_DEFAULT_RAY_TRACING = True  # Default ray tracing state
PYROOMACOUSTICS_DEFAULT_AIR_ABSORPTION = True  # Default air absorption state
PYROOMACOUSTICS_DEFAULT_RIR_DURATION = 1.0  # seconds
PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE = PYROOMACOUSTICS_SIMULATION_MODE_MONO  # Default simulation mode

# FOA Ambisonics Configuration
# B-format microphone: Uses directivity patterns (W=omni, Y/Z/X=figure-8) via MicrophoneArray.
# The local pyroomacoustics fork applies mic and source directivities to ISM and
# ray tracing (band energies / sampled rays).

# Ray Tracing Configuration (Hybrid ISM/Ray Tracing)
PYROOMACOUSTICS_RAY_TRACING_N_RAYS = 10000  # Number of rays to shoot (default)
PYROOMACOUSTICS_RAY_TRACING_RECEIVER_RADIUS = 0.5  # Sphere radius around microphone (meters)
PYROOMACOUSTICS_RAY_TRACING_ENERGY_THRES = 1e-7  # Threshold for ray termination
PYROOMACOUSTICS_RAY_TRACING_TIME_THRES = 10.0  # Maximum ray flight time (seconds)
PYROOMACOUSTICS_RAY_TRACING_HIST_BIN_SIZE = 0.004  # Time granularity of energy bins (seconds)
PYROOMACOUSTICS_RAY_TRACING_RECOMMENDED_MAX_ORDER = 3  # Recommended max_order for hybrid simulator
# PYROOMACOUSTICS_MAX_PROCESSES (processes per simulation job) is defined with the
# worker pool sizes below: it is the machine's cores divided by CPU_WORKER_SLOTS.
PYROOMACOUSTICS_DEFAULT_PARALLEL = True  # "Parallel" toggle of the simulation card
# Swap sources and listeners when that needs fewer emitter runs (see utils/reciprocity.py)
PYROOMACOUSTICS_RECIPROCITY_ENABLED = os.environ.get("PYROOMACOUSTICS_RECIPROCITY", "1") != "0"
PYROOMACOUSTICS_DEFAULT_SCATTERING = 0.05  # Default scattering coefficient (0-1)
PYROOMACOUSTICS_DEFAULT_ABSORPTION =  1.0  # Default surface absorption coefficient (0-1)

# Custom Materials (not in pyroomacoustics built-in database)
# Each entry follows the same format as the built-in database:
#   - description: Human-readable description
#   - coeffs: Absorption coefficients at each frequency band (0-1)
#   - center_freqs: Octave band center frequencies in Hz
PYROOMACOUSTICS_CUSTOM_MATERIALS = {
    "perfect_absorber": {
        "description": "Perfect absorber (fully absorptive at all frequencies)",
        "coeffs": [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0],
        "center_freqs": [125, 250, 500, 1000, 2000, 4000, 8000],
    },
    "almost_perfect_absorber": {
        "description": "Almost perfect absorber (fully absorptive at all frequencies)",
        "coeffs": [0.99, 0.99, 0.99, 0.99, 0.99, 0.99, 0.99],
        "center_freqs": [125, 250, 500, 1000, 2000, 4000, 8000],
    },
}
# Category shown for the app's own entries above: the database key "custom" would read as the user's
# "Custom" (CUSTOM_MATERIAL_CATEGORY) materials in the picker, so it is renamed. Other keys are sent as they are.
PYROOMACOUSTICS_MATERIAL_CATEGORY_LABELS = {"custom": "Reference"}

# User-defined acoustic materials (routers/materials.py, services/custom_materials_service.py)
# Stored per user_hash in SQLite; inlined as coefficient dicts into simulation
# payloads by the routers so workers never read the database.
CUSTOM_MATERIAL_ID_PREFIX = "user_"
CUSTOM_MATERIAL_CATEGORY = "Custom"
CUSTOM_MATERIAL_CENTER_FREQS = [125, 250, 500, 1000, 2000, 4000, 8000]
CUSTOM_MATERIAL_COEFF_MIN = 0.0
CUSTOM_MATERIAL_COEFF_MAX = 1.0
CUSTOM_MATERIAL_NAME_MAX_LEN = 60
CUSTOM_MATERIAL_DESCRIPTION_MAX_LEN = 240
CUSTOM_MATERIALS_PER_USER_MAX = 200

# ============================================================================
# Source directivity (routers/directivities.py, services/directivity_*.py)
# ============================================================================
# A sound source may radiate with an analytical Cardioid-family pattern or a
# measured balloon (SOFA / BRAS front-pole CSV). Orientation uses the listener
# convention (yaw/pitch/roll radians, yaw=0 faces -Y, +pitch up; utils/orientation.py).
# Balloon source frame: +x front, +z up, +y left.
DIRECTIVITY_OMNI_ID = "omni"
# Analytical presets: id -> (label, CardioidFamily p). p=1 omni ... p=0 figure-eight.
DIRECTIVITY_ANALYTICAL_PRESETS = {
    "omni": ("Omnidirectional", 1.0),
    "subcardioid": ("Subcardioid", 0.75),
    "cardioid": ("Cardioid", 0.5),
    "supercardioid": ("Supercardioid", 0.366),
    "hypercardioid": ("Hypercardioid", 0.25),
    "figure_eight": ("Figure-eight", 0.0),
}
DIRECTIVITY_PRESET_ID_PREFIX = "preset_"  # measured built-ins
DIRECTIVITY_ID_PREFIX = "dir_"            # user library entries (dir_<hex>)
# Measured presets from the DIRPAT loudspeaker SOFA bundled with the pyroomacoustics
# fork (pyroomacoustics/data/sofa/, CC0): id -> (label in the file, display name).
DIRECTIVITY_MEASURED_PRESETS = {
    "preset_genelec_8020": ("Genelec_8020", "Genelec 8020 (studio loudspeaker)"),
    "preset_hats_4128c": ("HATS_4128C", "Human speaking (B&K HATS 4128C)"),
}
DIRECTIVITY_SOFA_DIRPAT_STEM = "LSPs_HATS_GuitarCabinets_Akustikmessplatz"
DIRECTIVITY_SOFA_PATH = os.environ.get("DIRECTIVITY_SOFA_PATH", "")  # overrides the bundled file
DIRECTIVITY_SOFA_FALLBACK_URL = "https://phaidra.kug.ac.at/api/object/o:68229/comp/COMP000003"
DIRECTIVITY_SOFA_DIRPAT_LABELS = [
    "Genelec_8020", "Lambda_labs_CX-1A", "HATS_4128C", "Tannoy_System_1200", "Neumann_KH120A",
    "Yamaha_DXR8", "BM_1x12inch_driver_closed_cabinet", "BM_1x12inch_driver_open_cabinet",
    "BM_open_stacked_on_closed_withCrossoverNetwork", "BM_open_stacked_on_closed_fullrange",
    "Palmer_1x12inch", "Vibrolux_2x10inch",
]
DIRECTIVITY_SOFA_DIRPAT_RESHAPE = 36  # the DIRPAT files flatten the mic grid wrongly (fork's _read_dirpat)
DIRECTIVITY_DATA_DIR = str(BACKEND_DIR / "data" / "directivities")            # <user_hash>/<id>.npz
DIRECTIVITY_PRESET_DIR = str(BACKEND_DIR / "data" / "directivities" / "presets")
DIRECTIVITY_UPLOAD_DIR = str(BACKEND_DIR / "temp" / "uploads" / "directivities")
DIRECTIVITY_SOUNDSCAPE_SUBDIR = "directivities"  # copies inside the project folder
DIRECTIVITY_PRESET_BUILD_MARKER_TTL_S = 1800
DIRECTIVITY_SAMPLE_RATE = AUDIO_SAMPLE_RATE
DIRECTIVITY_IR_TAPS = 512               # 10.7 ms at 48 kHz; ISM cost grows with images x taps
DIRECTIVITY_IR_PREROLL_SAMPLES = 16
DIRECTIVITY_IR_FADE_OUT_SAMPLES = 32
DIRECTIVITY_ONSET_THRESHOLD_DB = -40.0
DIRECTIVITY_BAND_CENTER_FREQS = CUSTOM_MATERIAL_CENTER_FREQS
DIRECTIVITY_NORMALIZE_BAND_HZ = (250.0, 4000.0)  # on-axis energy in this range -> 1 (1 m reference)
# Band levels are per-hertz power (mean |X(f)|^2 over the band; a unit impulse is 1 in every band) on a
# zero-padded FFT, so the fit's per-band gain is a spectral magnitude, as PFFDTD's composition expects.
# Version 1 summed |X|^2 (+3 dB/octave on the gains) over a 512-bin FFT (1 bin in the 125 Hz band).
DIRECTIVITY_BAND_NFFT = 8192
DIRECTIVITY_PROCESSING_VERSION = 2      # stored balloons below it get band levels + fit recomputed on load
DIRECTIVITY_GRID_STEP_DEG = 5           # BRAS 1 deg grid sub-sampled at import
DIRECTIVITY_BRAS_FS = 44100
DIRECTIVITY_BRAS_LINE_RE = r"^P(\d{3})T(\d{3})$"
DIRECTIVITY_MIN_GRID_POINTS = 50
DIRECTIVITY_MAX_UPLOAD_BYTES = 400 * 1024 * 1024
DIRECTIVITY_PREVIEW_POINTS = 72
DIRECTIVITY_PREVIEW_BANDS_HZ = [250, 1000, 4000]
DIRECTIVITY_NAME_MAX_LEN = 60
DIRECTIVITIES_PER_USER_MAX = 100
DIRECTIVITY_FRONT_CHECK_MAX_DEG = 30.0  # preset self-check: max-energy direction vs +x
# Real-time playback balloon (GET /api/directivities/{id}/balloon): little-endian binary
# "DIRB" + uint32 n, taps, fs + float32 directions[n*3] + float32 irs[n*taps].
DIRECTIVITY_BALLOON_MAGIC = b"DIRB"
PYROOMACOUSTICS_MESH_WELD_TOLERANCE = 1e-4  # Vertex merge tolerance in meters (0.1 mm) for welding connected meshes

# Simulation mesh preparation (services/simulation_mesh_service.py)
# The welded mesh is oriented from the AIR side: diffuse random-walk rays are
# shot from every source/receiver that sits inside the model, each face records
# which side was hit, and the result decides the pyroomacoustics normal
# (pointing away from the air), two-sided surfaces and hidden faces. The same
# preparation runs in the preflight check and in the simulation, so what the
# user inspects is exactly what is simulated.
# User-tunable mesh preparation settings (Advanced settings > Acoustics). Units
# match the UI (millimetres / degrees); the backend clamps to these ranges.
SIM_MESH_WELD_TOLERANCE_MM_DEFAULT = PYROOMACOUSTICS_MESH_WELD_TOLERANCE * 1000.0
SIM_MESH_WELD_TOLERANCE_MM_MAX = 50.0
SIM_MESH_MERGE_COPLANAR_DEFAULT = True
SIM_MESH_COPLANAR_ANGLE_DEG_DEFAULT = 1.0
SIM_MESH_COPLANAR_ANGLE_DEG_MAX = 10.0
SIM_MESH_COPLANAR_DISTANCE_MM_DEFAULT = 1.0
SIM_MESH_COPLANAR_DISTANCE_MM_MAX = 20.0
SIM_MESH_DETECT_TWO_SIDED_DEFAULT = True
SIM_MESH_VISIBILITY_QUALITY_DEFAULT = "standard"
SIM_MESH_VISIBILITY_QUALITY_FACTORS = {"fast": 0.4, "standard": 1.0, "thorough": 2.5}
SIM_MESH_ENCLOSING_OBJECT_MIN_FACES = 4        # Loose-face objects smaller than this are never "closed boxes"
SIM_MESH_ENCLOSING_OBJECT_MAX_FACES = 5000     # Skip the (quadratic) closed-box test above this
SIM_MESH_ENCLOSING_OBJECT_MIN_SHARE = 0.8      # Share of faces with an unambiguous inside for a closed box

SIM_MESH_MIN_TRIANGLE_AREA_M2 = 1e-8          # Drop sliver triangles below this area
SIM_MESH_RAY_SEED = 1234                      # Fixed RNG seed -> deterministic preparation
SIM_MESH_RAY_TEST_BUDGET = 1.5e9              # Max ray-triangle tests for the visibility walk
SIM_MESH_RAYS_PER_SEED_MAX = 4000             # Upper bound on random-walk rays per air seed
SIM_MESH_RAYS_PER_SEED_MIN = 200              # Lower bound (kept even for very heavy meshes)
SIM_MESH_WALK_BOUNCES = 12                    # Diffuse bounces per random-walk ray
SIM_MESH_RAY_EPSILON_M = 1e-5                 # Self-intersection offset for re-emitted rays
SIM_MESH_TWO_SIDED_MIN_HITS = 2               # Hits needed on the minority side to call a face two-sided
SIM_MESH_TWO_SIDED_MIN_FRACTION = 0.1         # ...and its share of the face's hits
SIM_MESH_SEED_OUTSIDE_ESCAPE_FRACTION = 0.5   # Primary-ray escape share above which a seed is outside the model
SIM_MESH_SEED_LEAKY_ESCAPE_FRACTION = 0.02    # Primary-ray escape share above which a seed sees an opening
SIM_MESH_INTERIOR_OBJECT_MAX_DEPTH_M = 1.0    # Outward probe distance below which an air-facing face is an interior object
SIM_MESH_LEAK_RAYS_MAX = 60                   # Escaping rays returned for display
SIM_MESH_LEAK_RAY_DISPLAY_LENGTH_M = 2.0      # Length of a displayed escaping ray past its exit point

# Simulation preflight (services/simulation_preflight_service.py)
PREFLIGHT_SURFACE_ERROR_DISTANCE_M = 0.05     # Source/receiver closer than this to a surface -> error
PREFLIGHT_FIX_MARGIN_M = 0.01                 # A computed seed fix lands this far beyond the issue's threshold
PREFLIGHT_FIX_MAX_ITERATIONS = 8              # Pushes tried per seed (a corner needs a few) before giving up
PREFLIGHT_FIX_ON_SURFACE_M = 1e-9             # A seed closer than this to a face is on it (no direction from the face)
PREFLIGHT_FIX_SAME_DIRECTION_COS = 0.999      # Two pushes this parallel are one (coplanar triangles of one wall)
PREFLIGHT_FIX_SIDE_PROBE_TARGETS = 2.0        # A seed on a two-sided panel probes this many targets out on each side
PREFLIGHT_LEAK_WARNING_FRACTION = 0.005       # Escaping-ray share above which leaks are a warning
PREFLIGHT_LEAK_ERROR_FRACTION = 0.05          # ...and above which they are an error
PREFLIGHT_HOLE_LEAK_MATCH_DISTANCE_M = 0.5    # Max ray-to-hole distance to attribute a leak to a hole
PREFLIGHT_ISM_PATHS_WARNING = 2e7             # Estimated image-source candidates above which ISM is slow
PREFLIGHT_ISM_PATHS_ERROR = 5e8               # ...and above which it is impractical
PREFLIGHT_MODEL_DIAGONAL_MIN_M = 1.0          # Smaller model bounding box -> units probably wrong
PREFLIGHT_MODEL_DIAGONAL_MAX_M = 1000.0       # Larger model bounding box -> units probably wrong
PREFLIGHT_MAX_LISTED_ITEMS = 25               # Max objects listed per issue
PREFLIGHT_MAX_ISSUE_FACE_IDS = 5000           # Max face ids attached to one issue (for highlighting)
PREFLIGHT_PAYLOAD_DECIMALS = 4                # Vertex rounding in the preview payload (0.1 mm)
PYROOMACOUSTICS_SAMPLE_RATE = AUDIO_SAMPLE_RATE  # Sample rate -- uses n_bands = math.floor(np.log2(SAMPLE_RATE / BASE_FREQUENCY))
PYROOMACOUSTICS_USE_RAND_ISM = False  # Use randomized ISM for better realism

# Exported IR length (utils/audio_processing.trim_ir). An IR is cut where its backward-integrated
# energy (Schroeder curve, all channels) has fallen IR_TRIM_DECAY_DB below its start, then faded out
# over IR_TRIM_FADE_S. A cut at a fraction of the peak amplitude (the old rule, -40 dB re the direct
# sound) left a near listener only 15-25 dB of reverberation and shortened every decay time.
IR_TRIM_DECAY_DB = 60.0
IR_TRIM_FADE_S = 0.01

# Acoustic metrics (utils/acoustic_measurement.measure_ir): every IR is analysed by the app's own
# analyser (utils/room_acoustics), on the untrimmed response. Per octave band 125 Hz - 8 kHz plus the
# ISO 3382-1 single numbers (mean of 500 Hz and 1 kHz; STI its own). T30 falls back to T20.
ACOUSTIC_METRIC_PARAMETERS = ("T30", "EDT", "C50", "STI")
ACOUSTIC_METRIC_HEADLINE_BANDS = (500, 1000)   # the bands whose T30 / EDT reliability the headline needs
# The third block of a pair's metrics, ``speech_transfer``: the noise-free MTF (7 octave bands x 14 modulation
# frequencies, IEC 60268-16:2020) and the band gains re the free field at 1 m (dB), from which the frontend computes
# the STI and the level at a listener for any speech and noise levels (lib/acoustics/speech-metrics.ts)
SPEECH_TRANSFER_MTF_DECIMALS = 3
SPEECH_TRANSFER_GAIN_DECIMALS = 2

# Parameter Ranges
PYROOMACOUSTICS_MAX_ORDER_MIN = 0  # Direct path only
PYROOMACOUSTICS_MAX_ORDER_MAX = 20

# Unit Scale Validation (source-to-receiver distance sanity check)
PYROOMACOUSTICS_UNIT_CHECK_MIN_DISTANCE_M = 0.05   # Below this → model likely in millimeters
PYROOMACOUSTICS_UNIT_CHECK_MAX_DISTANCE_M = 100.0  # Above this → model likely not in meters

# RIR Export
PYROOMACOUSTICS_RIR_DIR = str(BACKEND_DIR / "temp" / "static" / "pyroomacoustics_rir")
PYROOMACOUSTICS_RIR_URL_PREFIX = "/static/pyroomacoustics_rir"
# IR files are named "<prefix><simulation_id>_…" (pyroomacoustics_worker, grid_point_ir_service; pffdtd_job,
# hybrid_single_part, pffdtd_free): /static serves one only to a space that owns the simulation.
PYROOMACOUSTICS_IR_FILE_PREFIX = "sim_"
PFFDTD_IR_FILE_PREFIX = "pffdtd_"

# ============================================================================
# Directory Configuration - Temporary Files
# ============================================================================

# Parent Temporary Directory (all temp files go here)
TEMP_PARENT_DIR = str(BACKEND_DIR / "temp")

# Temporary Subdirectories (using absolute paths from BACKEND_DIR)
TEMP_UPLOADS_DIR = str(BACKEND_DIR / "temp" / "uploads")
TEMP_EXPORTS_DIR = str(BACKEND_DIR / "temp" / "exports")  # + /<space_id>/<export_id>.sibproj
TEMP_SIMULATIONS_DIR = str(BACKEND_DIR / "temp" / "simulations")
# One JSON record per finished acoustics simulation job (<space_id>/<project_id>_r<revision>_<job_id>.json),
# written by the worker so a client can apply the result after the Redis job hash
# expired (JOB_RESULT_TTL_S). Pruned by the temp janitor with the IR files it points to.
TEMP_FINISHED_SIMULATIONS_DIR = str(BACKEND_DIR / "temp" / "finished_simulations")
# Which spaces may read a simulation's files (services/simulation_owners.py): one empty file per owner,
# <simulation_id>/<space_id>, written when the run is queued or its project is loaded. Pruned by the janitor.
SIMULATION_OWNERS_DIR = str(BACKEND_DIR / "temp" / "simulation_owners")
SIMULATION_ID_PATTERN = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"  # str(uuid4()), no anchors
PREFLIGHT_PAYLOAD_DIR = str(BACKEND_DIR / "temp" / "simulations" / "preflight")  # + /<space_id>/preflight_<id>.json
TEMP_STATIC_DIR = str(BACKEND_DIR / "temp" / "static")
TEMP_ANALYSIS_DIR = str(BACKEND_DIR / "temp" / "analysis")

# Job progress/result JSON files (utils/atomic_json.py). On Windows the replace fails while the polling
# worker has the file open; attempt k waits k * delay. A progress report gives up after ~0.2 s (the next
# report supersedes it); a result keeps trying for ~4 s.
ATOMIC_JSON_RETRY_DELAY_S = 0.02
ATOMIC_JSON_PROGRESS_RETRIES = 5
ATOMIC_JSON_RESULT_RETRIES = 20
SCENE_REPLACE_RETRIES = 10  # at most about 1 s: other requests wait for the database meanwhile

# ============================================================================
# Directory Configuration - Audio
# ============================================================================

# Generated Sounds Directory
GENERATED_SOUNDS_DIR = "./temp/static/sounds/generated"
GENERATED_SOUND_URL_PREFIX = "/static/sounds/generated"  # URL path prefix for generated sounds

# ============================================================================
# Sound Event Detection (SED) Configuration
# ============================================================================

# YAMNet Model
YAMNET_MODEL_URL = 'https://www.kaggle.com/models/google/yamnet/TensorFlow2/yamnet/1'

# Sample Rate
TARGET_SAMPLE_RATE = 16000  # YAMNet requires 16kHz audio

# Detection Parameters
DETECTION_THRESHOLD = 0.1  # Score threshold for class detection
FRAME_HOP_SECONDS = 0.48  # YAMNet frame hop duration
FRAME_WINDOW_SECONDS = 0.96  # YAMNet analysis window duration
SED_MIN_CONFIDENCE = 0.05  # Minimum confidence (mean_score) threshold for returning results
YAMNET_MODEL_URL = "https://www.kaggle.com/models/google/yamnet/TensorFlow2/yamnet/1"
# TF Hub defaults to %TEMP%\tfhub_modules, which Windows temp cleanup can gut
# (leaving a folder without saved_model.pb). Keep the cache somewhere durable.
TFHUB_CACHE_DIR = os.environ.get("TFHUB_CACHE_DIR") or str(BACKEND_DIR / "data" / "tfhub_modules")

# ============================================================================
# Web Server Configuration
# ============================================================================

# CORS Configuration
# For local development, default origin is http://localhost:3000.
# Set FRONTEND_ORIGIN in .env to override (e.g., http://192.168.1.100:3000 for network access).
# Set CORS_ALLOW_ALL=true in .env to allow all origins (development only).
CORS_ALLOW_ALL = "*"  # Allow all origins (use for development with dynamic network IPs)

# Static Files
STATIC_MOUNT_PATH = "/static"
STATIC_FILES_DIRECTORY = "temp/static"

# ============================================================================
# Impulse Response Configuration
# ============================================================================

# IR Formats
IR_FORMAT_MONO = "mono"
IR_FORMAT_BINAURAL = "binaural"
IR_FORMAT_FOA = "foa"  # First-Order Ambisonics (4 channels)
IR_FORMAT_SOA = "soa"  # Second-Order Ambisonics (9 channels)
IR_FORMAT_TOA = "toa"  # Third-Order Ambisonics (16 channels)

# IR File Storage
IMPULSE_RESPONSE_DIR = "./temp/static/impulse_responses"
IMPULSE_RESPONSE_URL_PREFIX = "/static/impulse_responses"
# Band-limited IR detection (utils/ir_band_limit.py): an IR whose first channel holds this share of
# its energy below a quarter of Nyquist (6 kHz at 48 kHz; wave runs stop at PFFDTD_FMAX_MAX = 4 kHz)
# is tagged with that frequency as ``band_limit_hz``.
IR_BAND_LIMIT_ENERGY_FRACTION = 0.99
IR_BAND_LIMIT_MAX_NYQUIST_FRACTION = 0.25

# Supported IR Channel Counts
SUPPORTED_IR_CHANNELS = [1, 2, 4, 9, 16]  # Mono, Binaural, FOA, SOA, TOA

# ============================================================================
# PFFDTD (GPU finite-difference wave solver, vendored in backend/pffdtd_backend)
# ============================================================================
# The solver runs in the isolated soundisblue-pffdtd env (never imported by the API);
# the worker child process calls PFFDTD_PYTHON on backend/pffdtd_backend/pipeline.py.
# Validation (A1-A4, B1-B3): backend/pffdtd_backend/validation/REPORT.md.

PFFDTD_DIR = BACKEND_DIR / "pffdtd_backend"
PFFDTD_PIPELINE_SCRIPT = str(PFFDTD_DIR / "pipeline.py")
PFFDTD_ENGINE_EXE = str(PFFDTD_DIR / "c_cuda" / "bin" / "fdtd_main_gpu_double.exe")
PFFDTD_ENV_NAME = "soundisblue-pffdtd"
_PFFDTD_DEFAULT_PYTHON = Path.home() / ".local" / "share" / "mamba" / "envs" / PFFDTD_ENV_NAME / "python.exe"
# soundisblue-pffdtd python.exe; falls back to the default mamba env location on dev machines
PFFDTD_PYTHON = os.environ.get("PFFDTD_PYTHON", "") or (
    str(_PFFDTD_DEFAULT_PYTHON) if _PFFDTD_DEFAULT_PYTHON.exists() else ""
)
# Optional per-run extras file. Must match EXTRA_FILE in pffdtd_backend/sim_prepare.py and the name the
# engine opens (c_cuda/fdtd_data.h): an engine built before a rename ignores the file without any error.
PFFDTD_EXTRA_FILE = "soundisblue_extra.h5"
PFFDTD_VERSION = "aa319f6+soundisblue"  # upstream commit + local patches (pffdtd_backend/VENDORED.md)

PFFDTD_RIR_DIR = str(BACKEND_DIR / "temp" / "static" / "pffdtd_rir")
PFFDTD_RIR_URL_PREFIX = "/static/pffdtd_rir"
PFFDTD_TEMP_DIR = str(BACKEND_DIR / "temp" / "pffdtd_sims")
PFFDTD_MATERIAL_CACHE_DIR = str(BACKEND_DIR / "temp" / "pffdtd_materials")
# voxelisations shared by the voxel preview and the runs of the same geometry + grid
PFFDTD_VOXEL_CACHE_DIR = str(BACKEND_DIR / "temp" / "pffdtd_voxels")

# Grid / band limit. PPW counts Cartesian grid points per wavelength at fmax.
# Phase-accurate long IRs (A3: -20 dB complex error over 150 ms) need PPW >= ~28 with
# grid-aligned walls; oblique walls (conformal cut cells) need PPW >= ~34 (validation A4).
PFFDTD_DEFAULT_FMAX = 500.0          # Hz
PFFDTD_FMAX_MIN = 100.0
PFFDTD_FMAX_MAX = 4000.0
# Default 12: the grid's sound-speed error at fmax is about 1.1 / PPW^2 (0.8 %), enough for decay, clarity,
# band levels and auralisation. Checked on a 632 m3 room at fmax 1 kHz (2026-12-05): against PPW 20, T30
# within 0.05 s, EDT within 0.07 s, C80 within 0.5 dB, band levels within 0.15 dB, at 0.3x the GPU time.
# The cards show it as a grid spacing (frontend PFFDTD.RECOMMENDED_PPW).
PFFDTD_DEFAULT_PPW = 12.0
PFFDTD_PPW_MIN = 6.0
PFFDTD_PPW_MAX = 80.0
PFFDTD_PHASE_ACCURATE_PPW = 28.0
PFFDTD_DEFAULT_DURATION = 1.0        # s, IR length
PFFDTD_DURATION_MIN = 0.05
PFFDTD_DURATION_MAX = 5.0
PFFDTD_PRECISION = "double"          # callers that pass no precision (tests, validation): A3 needs double
# Wave-based / hybrid cards choose per run; double is the default (single: half the GPU memory, ~1.5x faster).
# Benchmark (tests/benchmarks/precision_rt, 2026-11-22): single matches double in band level, T30/EDT,
# C80 and the early waveform at any RT when h >= PFFDTD_SINGLE_MIN_SPACING_M; below it the 63 Hz band
# drifts (early error -28 dB at 17 mm, -17 dB at 8 mm). The precision toggle's hover text says so.
PFFDTD_PRECISIONS = ("single", "double")
PFFDTD_PRECISION_DEFAULT = "double"
PFFDTD_SINGLE_MIN_SPACING_M = 0.020
# Single precision only: extra 4th-order high-pass after the 10 Hz low-cut. The differentiated source
# that single needs leaves a sub-10 Hz drift at -53 dB re the IR peak; this takes it to ~-100 dB.
PFFDTD_SINGLE_HIGHPASS_HZ = 20.0
# Benchmark only: this env variable set to "single" runs the single-precision engine (half the GPU
# memory per node) for short anechoic IRs (tests/benchmarks/bras); unset, the app keeps PFFDTD_PRECISION.
PFFDTD_PRECISION_ENV = "PFFDTD_PRECISION_OVERRIDE"
PFFDTD_TEMPERATURE_C = 20.0          # PFFDTD c(20 degC) = 343.2 m/s
PFFDTD_RELATIVE_HUMIDITY = 50.0
PFFDTD_DEFAULT_AIR_ABSORPTION = True
# grid spacing may shrink by up to this fraction to put the bounding-box planes on cell faces
PFFDTD_ALIGN_SEARCH_FRACTION = 0.15
PFFDTD_FOA_OFFSET_CELLS = 1.0        # pressure-gradient probes at +/- this many cells
# High-order measured directivity (pffdtd_backend/directional_ho.py): a ball of probes per
# directional source instead of 7. Benchmark only: off unless this env variable is "1"
# (tests/benchmarks/bras sets it); the app keeps the first-order fit. Calibrated on the RS2 free-field
# control runs (12.5 mm grid): radius 4, order 4, floor 0.005 reproduce the balloon within 0.03 dB
# broadband relative between pairs (first-order fit: up to 0.9 dB), 0.5 dB per octave.
PFFDTD_HIGH_ORDER_DIRECTIVITY_ENV = "PFFDTD_HIGH_ORDER_DIRECTIVITY"
PFFDTD_HO_PROBE_RADIUS_CELLS = 4.0   # probe ball radius (grid cells)
PFFDTD_HO_MAX_ORDER = 4              # spherical-harmonic order cap
PFFDTD_HO_BESSEL_FLOOR = 0.005       # keep order l while max |j_l(k r)| over the ball >= this
PFFDTD_HO_BALLOON_ORDER = 8          # order of the balloon's projection (world frame)
PFFDTD_HO_TOP_FRACTION = 1.25        # compose up to this x fmax (the IR is low-passed at fmax)
# sources/receivers need this clearance: trilinear stencil (1 cell) + FOA probes (1 cell) + margin
PFFDTD_SEED_CLEARANCE_CELLS = 3.0
PFFDTD_LOWCUT_HZ = 10.0              # removes the (non-decaying) uniform-pressure mode
# IR reference: the solver's unit-sample source gives the free-field Green's function 1/(4 pi r).
# IRs are written re the free field at 1 m (direct path 1/r), the convention of the
# pyroomacoustics ISM/ray-tracing code (simulation/ism.py: att / dist) and of auralisation
# with dry sources recorded at ~1 m. Strength-G maps are ratios and do not depend on it.
PFFDTD_IR_REFERENCE_GAIN = 4.0 * 3.141592653589793
PFFDTD_LOWCUT_ORDER = 4
PFFDTD_LOWPASS_ORDER = 4             # applied forward-backward (8th-order magnitude)
PFFDTD_OBLIQUE_WALL_TOLERANCE_DEG = 1.0  # walls within this of a grid plane count as aligned

# Cost estimates (preflight): double precision keeps two fields (16 B/node) on the GPU.
PFFDTD_GPU_MEMORY_GB = float(os.environ.get("PFFDTD_GPU_MEMORY_GB", "8"))
PFFDTD_GPU_MEMORY_USABLE_FRACTION = 0.85
PFFDTD_BYTES_PER_NODE = 16
PFFDTD_GRID_PADDING_CELLS = 8        # halo cells added around the bounding box (CartGrid offset)
# Runtime estimate per source: PFFDTD_RUN_OVERHEAD_S + nodes x steps / rate. Measured on the RTX 2080 Ti
# (2026-11-22, tests/benchmarks/precision_rt): 3.4 M nodes x 89 k steps 66 s double / 44 s single,
# 7.4 M x 179 k 197 / 123 s, 31.7 M x 143 k 512 / 284 s; the fit is within ~10 %.
PFFDTD_NODE_UPDATES_PER_S = float(os.environ.get("PFFDTD_NODE_UPDATES_PER_S", "9e9"))  # double
PFFDTD_NODE_UPDATES_PER_S_SINGLE = float(os.environ.get("PFFDTD_NODE_UPDATES_PER_S_SINGLE", "1.7e10"))
PFFDTD_RUN_OVERHEAD_S = 30.0         # engine start, data load and output per run
PFFDTD_COURANT_CART = 0.999 / 3 ** 0.5
PFFDTD_SPEED_OF_SOUND = 343.2

# Field outputs: strength-G volume on a 3D lattice (every run) + on-demand wave animation on one
# horizontal plane (default height = mean listener z)
PFFDTD_FIELD_DIR = str(BACKEND_DIR / "temp" / "pffdtd_fields")  # spl / animation / mask binaries
PFFDTD_FIELD_MAX_PX = 384            # animation-plane nodes are decimated to at most this along the long side
# strength-G volume: band-passed p^2 accumulated on every Nth grid node in x, y and z. Measured on
# a 23.7 M-node model (RTX 2000 Ada): stride 4 adds +7 % GPU time (6: +2 %, 3: +15 %, 2: +52 %)
PFFDTD_SPL_VOLUME_STRIDE = 4
PFFDTD_SPL_VOLUME_MAX_NODES = 1_000_000  # the stride is raised until the lattice fits (~113 B GPU/node)
PFFDTD_SPL_REFERENCE_M = 10.0        # strength G: 0 dB = same source in free field at 10 m (ISO 3382)
PFFDTD_ANIM_FRAMES = 120
PFFDTD_DEFAULT_ANIMATION_MS = 50.0   # band-limited pulse run length (cheap next to the IR run)
# a finished run keeps only this sub-folder of its work dir (voxelisation + prepared run) so wave
# animations can be generated later; the temp janitor removes it with the results (24 h)
PFFDTD_ANIM_BASE_DIR_NAME = "anim_base"
PFFDTD_ANIMATION_MS_MIN = 10.0
PFFDTD_ANIMATION_MS_MAX = 300.0

# Voxel preview (CPU job: voxelise only, no engine)
PFFDTD_PREVIEW_MAX_POINTS = 150_000         # boundary nodes sent to the viewer (subsampled)
PFFDTD_PREVIEW_MAX_LABEL_NODES = 60_000_000  # leak / reachability labelling above this is skipped (RAM)
PFFDTD_PREVIEW_MAX_LEAK_POINTS = 2_000

# Wave-based card's geometry check (services/wave_preflight.py): mesh checks, then the voxel grid, one job.
WAVE_CHECK_STAGE_MESH_CHECKED = "mesh_checked"  # progress partial "stage": the mesh issues are in the payload
WAVE_CHECK_PROGRESS_GEOMETRY_END = 15           # geometry load
WAVE_CHECK_PROGRESS_PREPARE = 20                # weld and orient (once, for the checks and the voxeliser)
WAVE_CHECK_PROGRESS_CHECKS = 35                 # mesh checks
WAVE_CHECK_PROGRESS_MESH_CHECKED = 45           # mesh issues written; the voxeliser takes 45..98
WAVE_CHECK_PROGRESS_VOXEL_END = 98
# Mesh checks that mean nothing on a grid: topology (the grid seals gaps under one cell) and a blocked
# direct path (waves diffract round obstacles).
PREFLIGHT_WAVE_DROPPED_CODES = ("open_edges", "non_manifold", "closed_not_welded", "direct_path_blocked")
# Ray-walk leak estimates: the grid's flood fill answers them when it ran (leak_check.done).
PREFLIGHT_WAVE_LEAK_CODES = ("sound_leak", "leaking_hole", "seed_leaky", "no_acoustic_path")
# Triangle-distance seed checks: the grid's clearance (to boundary nodes) answers them.
PREFLIGHT_WAVE_SEED_CODES = ("seed_on_surface", "pffdtd_seed_clearance")
# The grid's seed problems that a move fixes.
PFFDTD_GRID_SEED_CODES = ("pffdtd_seed_clearance", "pffdtd_seed_on_boundary")
# Mesh errors that make voxelising pointless (the grid could not be built or run anyway).
PREFLIGHT_WAVE_BLOCKING_CODES = (
    "pffdtd_grid_too_large", "seed_outside", "pffdtd_directional_too_many_runs", "pffdtd_directional_free_listener",
)

# Free positioning: every run also records a 3D grid of candidate points (exact grid nodes);
# after the run a moved listener ("listener", forward runs per source) or source ("source",
# reciprocal runs per listener, x4 for an FOA listener) gets its IR from the stored signals
# (pffdtd_backend/free_runs.py, ir_server.py) instead of a new GPU run. Sources stay omni.
PFFDTD_FREE_MODE_OFF = "off"
PFFDTD_FREE_MODE_LISTENER = "listener"
PFFDTD_FREE_MODE_SOURCE = "source"
PFFDTD_FREE_MODES = (PFFDTD_FREE_MODE_OFF, PFFDTD_FREE_MODE_LISTENER, PFFDTD_FREE_MODE_SOURCE)
# Directional sources (pffdtd_backend/directional.py): the job runs reciprocally, one
# run per listener (x4 for FOA), with 7 pressure probes at every source; a first-order
# pattern per octave band is composed from them in post-processing.
PFFDTD_DIRECTIONAL_MAX_RUNS = 64
PFFDTD_DEFAULT_FREE_MODE = PFFDTD_FREE_MODE_OFF
PFFDTD_FREE_GRID_SPACING_DEFAULT = 0.5   # m; snapped to a multiple of the grid spacing h
PFFDTD_FREE_GRID_SPACING_MIN = 0.1
PFFDTD_FREE_GRID_SPACING_MAX = 2.0
PFFDTD_FREE_SNAP_RADIUS_M = 0.5          # a moved object snaps to the nearest point within this
# caps (the spacing is coarsened until both hold): engine host RAM per run (float64 rows) and
# the float32 raw store on disk for the whole job
PFFDTD_FREE_MAX_RECORD_BYTES = float(os.environ.get("PFFDTD_FREE_MAX_RECORD_GB", "4")) * 1e9
PFFDTD_FREE_MAX_DISK_BYTES = float(os.environ.get("PFFDTD_FREE_MAX_DISK_GB", "16")) * 1e9
PFFDTD_FREE_DIR = str(BACKEND_DIR / "temp" / "pffdtd_free")  # raw stores, one folder per simulation
PFFDTD_IR_SERVER_SCRIPT = str(PFFDTD_DIR / "ir_server.py")
PFFDTD_IR_SERVER_START_TIMEOUT_S = 120.0  # first start compiles numba kernels
PFFDTD_IR_SERVER_REQUEST_TIMEOUT_S = 60.0
PFFDTD_IR_SERVER_IDLE_S = 900.0          # the resident process exits after this long unused

# ============================================================================
# Soundscape Data Persistence Configuration
# ============================================================================

# Archive of the scenes saved on Speckle models, one folder per workspace and model: only scripts read it.
# Lives outside temp/ so it is NOT touched by the age-based temp janitor
SOUNDSCAPE_DATA_DIR = str(BACKEND_DIR / "data" / "soundscapes")
SOUNDSCAPE_JSON_FILENAME = "soundscape.json"

# ============================================================================
# Anechoic sample sounds (single sound source in the Simple composer)
# ============================================================================
# Recordings shipped in the compas_acoustics package, copied here at startup (backend/data/ is gitignored).
ANECHOIC_SOUNDS_DIR = str(BACKEND_DIR / "data" / "anechoic_sounds")
ANECHOIC_SOUNDS_PACKAGE = "compas_acoustics"
ANECHOIC_SOUNDS_PACKAGE_FOLDER = "anechoic_soundfiles_library"
ANECHOIC_SOUNDS_README = "README.md"
ANECHOIC_SOUND_EXTENSION = ".wav"
ANECHOIC_SOUND_MEDIA_TYPE = "audio/wav"
ANECHOIC_SOUND_DURATION_DECIMALS = 1
# Display order of the list; licences and credits come from the package README.
ANECHOIC_SOUND_CATALOGUE = (
    {"id": "viola", "label": "Viola", "licence": "CC BY 4.0", "credit": "OpenAIR, University of York"},
    {"id": "female_speech", "label": "Female speech", "licence": "CC BY-NC 4.0", "credit": "EARS dataset"},
    {"id": "male_speech", "label": "Male speech", "licence": "CC BY-NC 4.0", "credit": "EARS dataset"},
    {"id": "guitar", "label": "Guitar", "licence": "CC BY-SA 3.0", "credit": "TH K\u00f6ln Audio Group"},
    {"id": "castanets", "label": "Castanets", "licence": "CC0", "credit": "Matthias Frank, IEM Graz"},
)

# ============================================================================
# Local models (docs/plans/2026-12-14-local-models.md)
# ============================================================================
# One folder per project: <space_id>/<project_id>/ (layout in services/paths.py).
PROJECTS_DATA_DIR = str(BACKEND_DIR / "data" / "projects")
# Saved media of a project, served by a mount in main.py that lets only these two folders through
PROJECT_FILES_URL_PREFIX = "/project-files"
PROJECT_AUDIO_SUBDIR = "audio"    # sounds and scene images
PROJECT_IR_SUBDIR = "ir_files"
SCENE_AUDIO_EXTENSIONS = (".wav", ".mp3", ".flac", ".ogg", ".opus", ".m4a", ".aac", ".webm", ".aif", ".aiff")
# One sound kept in a project (POST /api/projects/{id}/scene/audio), the whole request: like the other request bodies,
# well under the 100 MB request cap of the Cloudflare tunnel. Checked while the body streams in.
SCENE_AUDIO_MAX_BYTES = 64 * 1024**2
# One upload to the audio routes (calibrate, FX post-process, sound-event analysis and extraction) and to the impulse
# response upload, the whole request. Checked while the body streams in (routers/model_deps.capped_form).
AUDIO_UPLOAD_MAX_BYTES = 90 * 1024**2
IR_UPLOAD_MAX_BYTES = 90 * 1024**2
# Decoding an uploaded or user-named audio file (utils/audio_guard.py): a few hundred KB of FLAC can hold hours of
# silence, so the header is checked first and the decode is cut off at these limits (413 "too_large"). Well above what
# the interface makes (clips of seconds to minutes, IRs of up to 16 channels and seconds): 20 minutes, 64 channels
# (7th-order ambisonics), 384 kHz, 60 million samples over all channels (480 MB as float64, about twice that while it is put together).
AUDIO_DECODE_MAX_SECONDS = float(os.environ.get("AUDIO_DECODE_MAX_SECONDS", str(20 * 60)))
AUDIO_DECODE_MAX_CHANNELS = int(os.environ.get("AUDIO_DECODE_MAX_CHANNELS", "64"))
AUDIO_DECODE_MAX_SAMPLE_RATE = int(os.environ.get("AUDIO_DECODE_MAX_SAMPLE_RATE", "384000"))
AUDIO_DECODE_MAX_SAMPLES = int(os.environ.get("AUDIO_DECODE_MAX_SAMPLES", "60000000"))
AUDIO_DECODE_BLOCK_FRAMES = 65536  # frames decoded at a time, so a file whose header lies is cut off early
# Decodes running at once in the API process (calibrate, post-process, reprocess, SED extraction, IR upload), one per
# user; the others wait their turn, users in turn (services/audio_decode.py). A user with this many decodes waiting
# already is refused (429 "rate_limited").
AUDIO_DECODE_MAX_PARALLEL = int(os.environ.get("AUDIO_DECODE_MAX_PARALLEL", "2"))
AUDIO_DECODE_QUEUE_PER_USER = int(os.environ.get("AUDIO_DECODE_QUEUE_PER_USER", "4"))
# Lists in a request whose every item costs work (a decode, a clip, a speech line, a file copy): far above what the
# interface sends (the variants of one card, the sounds of one scene), so that one request cannot hold the server.
# Reprocess: different sounds of one request (duplicates dropped; the interface sends larger lists in parts, frontend
# REPROCESS_BATCH_SIZE), each one use of a free account's FREE_AUDIO_TOOLS_PER_DAY.
REPROCESS_SOUNDS_MAX = int(os.environ.get("REPROCESS_SOUNDS_MAX", "50"))
SED_EXTRACT_SEGMENTS_MAX = int(os.environ.get("SED_EXTRACT_SEGMENTS_MAX", "500"))  # all detection segments together
GENERATE_SOUNDS_MAX = int(os.environ.get("GENERATE_SOUNDS_MAX", "500"))  # sound configs of POST /api/generate-sounds
TTS_TEXTS_MAX = int(os.environ.get("TTS_TEXTS_MAX", "500"))  # lines of POST /api/generate-tts
DELETE_SOUNDS_MAX = int(os.environ.get("DELETE_SOUNDS_MAX", "2000"))  # POST /api/delete-generated-sounds
SCENE_SAVE_REFERENCES_MAX = int(os.environ.get("SCENE_SAVE_REFERENCES_MAX", "10000"))  # each list of a scene save
# Ids are part of file paths: services/paths.py and models/schemas.py accept nothing else.
PROJECT_ID_BYTES = 8  # secrets.token_hex(8) -> 16 lowercase hex characters
PROJECT_ID_PATTERN = r"^[0-9a-f]{16}$"
SPACE_ID_PATTERN = r"^[0-9a-f]{32}$"   # uuid4 hex
MESH_HASH_PATTERN = r"^[0-9a-f]{32}$"  # first 32 characters of the blob's sha256
UPLOAD_ID_PATTERN = r"^[0-9a-f]{32}$"  # uuid4 hex
EXPORT_ID_PATTERN = r"^[0-9a-f]{32}$"  # uuid4 hex

MODEL_MESH_MAGIC = b"SBM1"  # first bytes of a mesh blob
MODEL_MANIFEST_FORMAT = 1
MODEL_FILE_EXTENSIONS = (".3dm", ".obj", ".stl", ".glb", ".ply")
PROJECT_NAME_MAX_CHARS = 200
MODEL_REVISION_MAX = 2**31 - 1  # largest revision or version number a request may name

# Geometry download (POST /api/projects/{id}/model/meshes): bytes of one response, frame headers included. The
# same figure as MODEL_MESH.BATCH_MAX_BYTES in the frontend, which splits its requests by it.
MODEL_MESH_BATCH_BYTES = 64 * 1024**2
MODEL_MESH_INDEX_CACHE_SIZE = 16  # revisions whose mesh list stays in memory; one has up to MODEL_MAX_OBJECTS

# Push channel of a project (services/project_events.py): Redis pub/sub, relayed as server-sent events
PROJECT_EVENTS_CHANNEL_PREFIX = "project-events:"
PROJECT_EVENTS_HEARTBEAT_S = 15
PROJECT_EVENTS_POLL_S = 1  # how soon an open stream notices that the server is stopping
PROJECT_EVENTS_CONNECT_TIMEOUT_S = 2  # a commit never waits longer than this for a Redis that is down
# Open streams: per user (a few tabs; the browser opens one per open project), for the whole server, and of that for
# all free accounts together (members keep the rest). Beyond a limit the stream is answered with one "busy" event
# (services/project_events.py), which the browser can read, and it asks again after PROJECT_EVENTS_RETRY_MS.
# The totals fit nginx for Windows, which serves at most 1024 connections (worker_connections; only one worker does
# work): a stream holds two of them (browser side and upstream), so 400 streams take 800 and leave about 200 for
# ordinary requests. All streams of the process share one Redis pub/sub connection, so each costs one socket: the
# API's Proactor event loop on Windows has no select() limit (uvicorn without --reload; --reload runs a selector
# loop, whose select() takes at most 512 sockets).
PROJECT_EVENTS_STREAMS_PER_USER = int(os.environ.get("PROJECT_EVENTS_STREAMS_PER_USER", "6"))
PROJECT_EVENTS_STREAMS_TOTAL = int(os.environ.get("PROJECT_EVENTS_STREAMS_TOTAL", "400"))
PROJECT_EVENTS_STREAMS_FREE_TOTAL = int(os.environ.get("PROJECT_EVENTS_STREAMS_FREE_TOTAL", "200"))
PROJECT_EVENT_BUSY = "busy"  # the only event of a refused stream; data: ProjectBusyEvent
PROJECT_EVENTS_BUSY_SERVER = "server_busy"  # reason: the server's total or the free accounts' share is used up
PROJECT_EVENTS_BUSY_TABS = "too_many_tabs"  # reason: the user's own limit
PROJECT_EVENTS_RETRY_MS = {PROJECT_EVENTS_BUSY_SERVER: 30_000, PROJECT_EVENTS_BUSY_TABS: 60_000}  # asked of the browser
PROJECT_EVENTS_QUEUE_MAX = 100  # messages waiting for one stream; a stream that does not read ends instead
PROJECT_EVENT_HEAD = "model.head"          # first event of every stream
PROJECT_EVENT_REVISION = "model.revision"  # the head moved

# Versions kept per project, and storage per space (mesh blobs + kept source files).
MODEL_VERSIONS_KEEP = 10
MODEL_STORAGE_LIMIT_BYTES = 10 * 1024**3
MODEL_DISK_MIN_FREE_GB = 20  # uploads are refused below this much free space on the data disk

# Model store file work (services/model_files.py, services/model_store.py)
# Windows scans a new file on its first read (about 5 ms each), which threads overlap: 10,000 first reads took
# 50 s with 1 thread, 6 s with 16 (dev PC, 2026-12-14).
MODEL_BLOB_IO_THREADS = 16
MODEL_BLOB_IO_CHUNK = 64  # blobs per thread task
MODEL_REPLACE_RETRIES = 5  # a target file open in another process cannot be replaced on Windows
MODEL_COMMIT_ATTEMPTS = 5  # another commit moved the head, a needed blob was swept, or the database is locked
MODEL_SWEEP_BATCH = 500  # files deleted per write lock, so other processes never wait long
MODEL_ORPHAN_MIN_AGE_S = 3600  # younger unreferenced files may belong to a commit that is still writing

# Import limits: above one of these the upload or the import job fails with the figure.
MODEL_MAX_FILE_BYTES = 500 * 1024**2
MODEL_UPLOAD_PART_BYTES = 16 * 1024**2  # well under the 100 MB request cap of the Cloudflare tunnel
# Unfinished uploads one space may have under temp/uploads (sent, failed or abandoned; the janitor clears them after
# TEMP_JANITOR_MAX_AGE_H), so one user or a retrying client cannot fill the disk reserve for everybody. The browser
# sends one file per project at a time: 20 uploads, or 10 GB announced (five project files of the largest size,
# twenty model files of the largest size, the whole model storage of a space), is far beyond what a user leaves open.
UPLOADS_OPEN_PER_SPACE_MAX = 20
UPLOADS_OPEN_PER_SPACE_MAX_BYTES = 10 * 1024**3
MODEL_FILE_NAME_MAX_CHARS = 1000  # as sent; only the part after the last separator is kept, for display
MODEL_MAX_TRIANGLES = 5_000_000
MODEL_MAX_OBJECTS = 50_000
MODEL_MAX_BLOCK_DEPTH = 32
MODEL_MAX_BLOCK_MEMBERS = 1_000_000  # members visited over all instances, so nested blocks cannot run forever
# Render materials of a revision (manifest `materials`): the viewer draws one batch per material and bucket.
MODEL_MAX_MATERIALS = 1_000
MODEL_MATERIAL_MIN_OPACITY = 0.1  # a fully transparent object could not be seen or picked
MODEL_MATERIAL_DECIMALS = 3  # opacity, roughness, metalness are rounded so that equal materials compare equal
MODEL_MATERIAL_COLOR_PATTERN = r"^#[0-9a-f]{6}$"
MODEL_MATERIAL_CHANNEL_MAX = 255  # one colour channel of #rrggbb
# Past MODEL_MAX_MATERIALS, similar materials merge: (colour channel step in 0..255, opacity/roughness/metalness
# step in 0..1), finest first; the import stops at the first step that fits.
MODEL_MATERIAL_MERGE_STEPS = ((2, 0.02), (4, 0.05), (8, 0.1), (16, 0.2), (32, 0.25), (64, 0.5))

# Longest lists a model request may carry (422 above). Sized from what the browser sends, with headroom:
# a region names objects and their tree nodes in any alias (about 4 ids per object at worst), layers at most one
# per object; placement points are the scene's listeners and free sounds; the storage dialog lists the space's
# versions (MODEL_VERSIONS_KEEP per project) and projects.
MODEL_REQUEST_MAX_REGION_IDS = 4 * MODEL_MAX_OBJECTS
MODEL_REQUEST_MAX_REGION_LAYERS = MODEL_MAX_OBJECTS
MODEL_REQUEST_MAX_POINTS = 10_000
STORAGE_REQUEST_MAX_ITEMS = 10_000

# Object, block member and layer ids (services/model_import/stable_ids.py). Part of the model format: changing the
# namespace gives every stored object a new id (docs/reference/model-format.md).
MODEL_ID_NAMESPACE = "8d8e0f05-4be8-54b4-93ff-690841510427"  # uuid5(NAMESPACE_URL, "https://soundisblue.com/model-format/1")
MODEL_ID_MATCH_MIN_SHARE = 0.01  # nearest-centre rounds stop below this share of new pairs; the rest pair in file order

MODEL_DEFAULT_LAYER = "Model"        # objects of a file, or of a part of it, that has no layers
MODEL_DEFAULT_OBJECT_NAME = "Object"
MODEL_LAYER_SEPARATOR = "/"
# Units a project can force (projects.import_units) and a manifest names (source.units), with their length in metres.
MODEL_UNITS_TO_M = {
    "um": 1e-6, "mm": 1e-3, "cm": 1e-2, "dm": 1e-1, "m": 1.0, "km": 1e3,
    "in": 0.0254, "ft": 0.3048, "yd": 0.9144, "mi": 1609.344,
}
MODEL_UP_AXES = ("y", "z")  # projects.import_up_axis
# rhino3dm.UnitSystem name -> unit above; any other unit system needs a forced unit
MODEL_RHINO_UNITS = {
    "Microns": "um", "Millimeters": "mm", "Centimeters": "cm", "Decimeters": "dm", "Meters": "m",
    "Kilometers": "km", "Inches": "in", "Feet": "ft", "Yards": "yd", "Miles": "mi",
}
# A file without units whose largest extent exceeds this is in millimetres, else in metres.
MODEL_UNITLESS_METRE_MAX_EXTENT = 200.0
# glTF extensions that hold geometry trimesh does not read: it returns wrong vertices instead of failing.
MODEL_UNSUPPORTED_GLB_EXTENSIONS = {
    "KHR_draco_mesh_compression": "Draco mesh compression",
    "EXT_meshopt_compression": "meshopt compression",
    "EXT_mesh_gpu_instancing": "GPU instancing",
}
# Warning codes of the import (ModelWarning.code) and what the user can do about each.
MODEL_IMPORT_REMEDIES = {
    "no_render_mesh": "In Rhino, set a viewport to Shaded and save (not Save Small), then upload again.",
    "partial_render_mesh": "Some faces have no mesh and are missing. In Rhino, set a viewport to Shaded and save "
                           "(not Save Small), then upload again.",
    "not_meshable": "SubD objects and single surfaces cannot be read from the file: convert them to meshes in Rhino "
                    "(command Mesh), then upload again.",
    "missing_block": "A part of the block is not in the file. In Rhino, embed linked blocks, then upload again.",
    "empty_mesh": "The object has no triangle with an area.",
    "invalid_vertices": "Triangles with invalid coordinates were left out.",
    "materials_limited": f"Even with similar colours merged, the file has more than {MODEL_MAX_MATERIALS:,} different "
                         "render materials: these objects are shown grey.",
}

# Scene reference images (composer image of a sound scene), saved with the project
# in its audio folder (served with the audio).
SCENE_IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}
SCENE_IMAGE_MAX_BYTES = 15 * 1024 * 1024
SCENE_IMAGE_FILENAME_PREFIX = "scene-image"

# Scene transfer ("Send scenes" to another project)
SCENE_TRANSFER_ATTEMPTS = 3  # merges again when the target is saved at the same moment
# Hex chars appended to a copied audio filename that clashes with a different target file.
SCENE_TRANSFER_RENAME_HEX_LEN = 6

# ============================================================================
# Job Store (Redis) Configuration
# ============================================================================

# Connection
REDIS_URL = os.environ.get("REDIS_URL", "redis://127.0.0.1:6379/0")

# Worker pool sizes (env-configurable so a single machine can be retuned
# without a code change; see deploy/README.md)
GPU_WORKER_SLOTS = int(os.environ.get("GPU_WORKER_SLOTS", "2"))
CPU_WORKER_SLOTS = int(os.environ.get("CPU_WORKER_SLOTS", "4"))
SA3_WORKER_SLOTS = int(os.environ.get("SA3_WORKER_SLOTS", "1"))
PFFDTD_WORKER_SLOTS = int(os.environ.get("PFFDTD_WORKER_SLOTS", "1"))  # one GPU solve at a time

# Processes one parallel simulation job may use: rooms (emitter + some of its listeners)
# run one per process, leftover processes split the rays of each room (fork's
# multi-process ray tracer). Default: the machine's logical cores divided by the CPU
# worker's slots, so that all slots running at once fill the machine without
# oversubscribing it (the CPU runner exports its --slots as CPU_WORKER_SLOTS to the
# job processes). PYROOMACOUSTICS_MAX_PROCESSES overrides it; capped by the core count.
_CPU_COUNT = os.cpu_count() or 1
PYROOMACOUSTICS_MAX_PROCESSES = max(1, min(
    int(os.environ.get("PYROOMACOUSTICS_MAX_PROCESSES", str(_CPU_COUNT // max(1, CPU_WORKER_SLOTS)))),
    _CPU_COUNT,
))

# Fairness / rate limiting
GPU_QUEUE_PER_SESSION_MAX = int(os.environ.get("GPU_QUEUE_PER_SESSION_MAX", "3"))

# In-process asyncio concurrency (LLM / TTS — network-bound, no subprocess)
LLM_MAX_CONCURRENT = int(os.environ.get("LLM_MAX_CONCURRENT", "8"))
# TTS jobs at once. Not a throughput limit (TTS_RPM_LIMIT is): Gemini calls
# are async and hold no thread, so this only bounds runaway job counts.
TTS_MAX_CONCURRENT = int(os.environ.get("TTS_MAX_CONCURRENT", "64"))

# Gemini TTS quota (services/rate_limiter.py). Google counts requests per minute
# and per day for each project; there is no concurrency limit. Every line of
# every job starts as soon as the shared RPM budget allows, so a user alone
# gets the whole budget. Project limits (AI Studio, Nov 2026): 1,000 RPM and
# 10,000 RPD; 950 leaves headroom for drift between our count and Google's.
# Shared by every TTS job in the API process (production runs one uvicorn process).
TTS_RPM_LIMIT = int(os.environ.get("TTS_RPM_LIMIT", "950"))
TTS_RPM_WINDOW_S = 60.0
# Per-minute 429 with no retryDelay in the response: pause every TTS call this long.
TTS_RATE_LIMIT_DEFAULT_BACKOFF_S = 10.0
# Per-minute 429s a single line may absorb before it gives up (each one waits
# for the shared back-off, so this is minutes of patience, not a hammer).
TTS_MAX_QUOTA_RETRIES = 10
# Countdown refresh while a line waits for quota (progress text updates).
TTS_RATE_LIMIT_TICK_S = 1.0

# Job lifecycle
JOB_HEARTBEAT_TIMEOUT_S = int(os.environ.get("JOB_HEARTBEAT_TIMEOUT_S", "90"))
JOB_RESULT_TTL_S = int(os.environ.get("JOB_RESULT_TTL_S", "3600"))
JOB_SCAN_COUNT = 1000  # keys per SCAN round trip when all jobs are read
# Max size of the client card-mapping attached to a job (POST /api/jobs/{id}/meta)
JOB_CLIENT_META_MAX_BYTES = 16 * 1024
JOB_REAPER_INTERVAL_S = int(os.environ.get("JOB_REAPER_INTERVAL_S", "30"))
JOB_MAX_ATTEMPTS = int(os.environ.get("JOB_MAX_ATTEMPTS", "2"))
# The reaper fails jobs still queued after this long (a lost queue entry or an IO job
# whose API process died before it started would otherwise stay "queued" forever).
JOB_QUEUED_MAX_AGE_S = int(os.environ.get("JOB_QUEUED_MAX_AGE_S", str(24 * 3600)))
JOB_QUEUED_EXPIRED_MESSAGE = "Expired: still queued after 24 h"
WORKER_HEARTBEAT_INTERVAL_S = int(os.environ.get("WORKER_HEARTBEAT_INTERVAL_S", "10"))

# ─── Project files (.sibproj, docs/reference/project-file.md) ────────────────
# Written by services/project_archive.py, read by services/project_archive_reader.py. An export is refused above the
# same caps as an import, so that every exported file can be imported.
PROJECT_ARCHIVE_EXTENSION = ".sibproj"
PROJECT_ARCHIVE_FORMAT = 1
PROJECT_ARCHIVE_HEADER = "project.json"
APP_PACKAGE_JSON = BACKEND_DIR.parent / "frontend" / "package.json"  # its version is the app's
PROJECT_ARCHIVE_MAX_BYTES = 2 * 1024**3           # the file; the largest saved scene on 2026-12-14 has 528 MB
PROJECT_ARCHIVE_MAX_UNPACKED_BYTES = 4 * 1024**3  # all entries together
PROJECT_ARCHIVE_MAX_ENTRIES = 60_000              # MODEL_MAX_OBJECTS meshes, and 10,000 files of the scene
PROJECT_ARCHIVE_MAX_DIRECTORY_BYTES = 32 * 1024**2  # the ZIP's list of entries, which is read into memory at once
# One JSON file. Parsing takes up to 26 times its size in memory; the largest saved scene has 3.5 MB, the manifest of
# MODEL_MAX_OBJECTS about 20 MB.
PROJECT_ARCHIVE_MAX_JSON_BYTES = 64 * 1024**2
# Zip bombs: an entry above MIN_BYTES may not be compressed better than this. Files that are (silence, rows of zeros)
# are exported uncompressed.
PROJECT_ARCHIVE_MAX_RATIO = 100
PROJECT_ARCHIVE_RATIO_MIN_BYTES = 1024**2
PROJECT_ARCHIVE_MAX_NAME_CHARS = 255  # one file or folder name, the limit of NTFS
PROJECT_ARCHIVE_CHUNK_BYTES = 1024**2
PROJECT_EXPORT_ATTEMPTS = 3       # files of the project vanished, or one was only half written, during the export
PROJECT_EXPORT_MESH_BATCH = 1024  # meshes in memory at once
PROJECT_EXPORT_SKIPPED_MAX = 20   # names listed in the job's result
PROJECT_DOWNLOAD_NAME_MAX_CHARS = 100
PROJECT_DOWNLOAD_NAME_FALLBACK = "project"
# The ids of the exporting user's project inside the JSON files (file URLs hold both). The space id has to stay
# unguessable, so the file carries these instead and the import fills in the new ids.
PROJECT_ARCHIVE_SPACE_TOKEN = "@@sib-space@@"
PROJECT_ARCHIVE_PROJECT_TOKEN = "@@sib-project@@"
# Folders of a project that belong to its scene -> levels of folders below, and file types. Nothing else travels: the
# project folder is served to the browser, so an imported file must never be a page or a script.
PROJECT_SCENE_FOLDERS = {
    "audio": (0, (".wav", ".mp3", ".flac", ".ogg", ".opus", ".m4a", ".aac", ".webm", ".aif", ".aiff", ".mp4",
                  ".png", ".jpg", ".jpeg", ".webp")),  # scene images are kept with the sounds
    "ir_files": (0, (".wav",)),
    "analysis": (0, (".json",)),
    DIRECTIVITY_SOUNDSCAPE_SUBDIR: (0, (".npz",)),
    GRID_HEATMAP_SAVED_DIRNAME: (1, (".npz", ".json", ".bin")),
}
# Where an imported simulation ran when that revision is not in the project. Never a real revision and, unlike 0, not
# falsy in the browser, where a missing value means "unknown, not outdated".
MODEL_REVISION_NOT_IN_PROJECT = -1

# Janitor (replaces the startup temp wipe — see utils/file_operations.py)
TEMP_JANITOR_MAX_AGE_H = int(os.environ.get("TEMP_JANITOR_MAX_AGE_H", "24"))
TEMP_JANITOR_INTERVAL_S = int(os.environ.get("TEMP_JANITOR_INTERVAL_S", "3600"))

# Job types (queue names in Redis)
JOB_TYPE_SOUND = "sound"
JOB_TYPE_SA3 = "sa3"
JOB_TYPE_PYROOMACOUSTICS = "pyroomacoustics"  # also carries the geometry preflight (variant "pyroomacoustics_preflight")
JOB_TYPE_SED = "sed"
JOB_TYPE_LOOP = "loop"
JOB_TYPE_PFFDTD = "pffdtd"
JOB_TYPE_PFFDTD_ANIMATION = "pffdtd_animation"  # on-demand wave animation of a finished run
JOB_TYPE_DIRECTIVITY_IMPORT = "directivity_import"  # parse + process a SOFA / BRAS balloon (CPU queue)
JOB_TYPE_DIRECTIVITY_PRESET_BUILD = "directivity_preset_build"  # measured presets from the bundled SOFA
JOB_TYPE_MODEL_IMPORT = "model_import"  # uploaded model file -> mesh blobs + manifest (CPU queue)
JOB_TYPE_PROJECT_EXPORT = "project_export"  # project folder -> .sibproj (CPU queue)
JOB_TYPE_PROJECT_IMPORT = "project_import"  # uploaded .sibproj -> new project (CPU queue)

# IO job types (asyncio.create_task in the API process — no queue, no worker)
JOB_TYPE_TTS = "tts"
JOB_TYPE_LLM = "llm"
JOB_TYPE_TTS_VOICE = "tts_voice"  # custom dialect voice creation (routers/tts_voices.py)
IO_JOB_TYPES = (JOB_TYPE_TTS, JOB_TYPE_LLM, JOB_TYPE_TTS_VOICE)

# Job statuses
JOB_STATUS_QUEUED = "queued"
JOB_STATUS_RUNNING = "running"
JOB_STATUS_COMPLETED = "completed"
JOB_STATUS_CANCELLED = "cancelled"
JOB_STATUS_ERROR = "error"

# Redis queue names per job type -> worker role
QUEUE_CPU = "queue:cpu"
# Short CPU jobs (preflight, path views, voxel preview, SED, loop, directivity): their own slots
# (CPU_LIGHT_SLOTS) so they never wait behind hour-long simulations.
QUEUE_CPU_LIGHT = "queue:cpu-light"
JOB_TYPE_QUEUE = {
    JOB_TYPE_SOUND: "queue:gpu",
    JOB_TYPE_SA3: "queue:sa3",
    # Card simulations go to the simulation scheduler (SIM_QUEUE_PREFIX); its other variants are light.
    JOB_TYPE_PYROOMACOUSTICS: QUEUE_CPU_LIGHT,
    JOB_TYPE_SED: QUEUE_CPU_LIGHT,
    JOB_TYPE_LOOP: QUEUE_CPU_LIGHT,
    JOB_TYPE_PFFDTD: "queue:pffdtd",
    JOB_TYPE_PFFDTD_ANIMATION: "queue:pffdtd",
    JOB_TYPE_DIRECTIVITY_IMPORT: QUEUE_CPU_LIGHT,
    JOB_TYPE_DIRECTIVITY_PRESET_BUILD: QUEUE_CPU_LIGHT,
    JOB_TYPE_MODEL_IMPORT: QUEUE_CPU_LIGHT,
    JOB_TYPE_PROJECT_EXPORT: QUEUE_CPU_LIGHT,
    JOB_TYPE_PROJECT_IMPORT: QUEUE_CPU_LIGHT,
}
CPU_LIGHT_SLOTS = int(os.environ.get("CPU_LIGHT_SLOTS", "2"))

# ─── Simulation scheduler (services/sim_scheduler.py) ────────────────────────
# Card simulations (pyroomacoustics job variants below) wait in one list per user,
# SIM_QUEUE_PREFIX + <space_id>. A CPU worker's simulation slot takes the next one from the
# user with the fewest simulations running (oldest first within one user's), at most
# SIM_MAX_CONCURRENT at once on the host. Benchmark 2026-11-21 (8-core host): one simulation
# saturates the machine at 4-8 processes; more at once barely raise throughput, delay every
# result and can run out of memory.
# "hybrid_rays": a hybrid card with its wave part off (services/hybrid_single_part.py) needs no GPU, so it
# runs here like a ray-tracing card instead of on queue:pffdtd.
HYBRID_RAYS_VARIANT = "hybrid_rays"
MODEL_SIMULATION_VARIANT = "pyroomacoustics_model"  # a ray-tracing card on a stored model revision
SIMULATION_VARIANTS = (MODEL_SIMULATION_VARIANT, "pyroomacoustics_geometry", HYBRID_RAYS_VARIANT)
SIM_QUEUE_PREFIX = "simq:"
SIM_SPACES_KEY = "sim:spaces"           # set of space ids with queued simulations
SIM_ACTIVE_KEY = "sim:active"           # hash job_id -> space id of running simulations
SIM_LEASE_LOCK_KEY = "sim:lease-lock"
SIM_LEASE_LOCK_MS = 10_000
SIM_MAX_CONCURRENT = int(os.environ.get("SIM_MAX_CONCURRENT", "2"))
# A further simulation starts only while the host has this much RAM free (the first always starts).
SIM_START_MIN_FREE_GB = float(os.environ.get("SIM_START_MIN_FREE_GB", "8"))
# Processes of a simulation, bounded by the RAM free when it starts (minus a reserve) divided by
# an estimate of one process's peak: max(MIN, PER_S * predicted response length). Calibrated on
# the benchmark: ~1-3.6 GB per process for responses under 2 s, 8.7-14.4 GB for 12 s (hall).
SIM_MEMORY_RESERVE_GB = float(os.environ.get("SIM_MEMORY_RESERVE_GB", "4"))
SIM_MEMORY_PER_PROCESS_MIN_GB = 3.6
SIM_MEMORY_GB_PER_RESPONSE_S = 1.2
# Predicted response length from Eyring's T60: factor * T60 + offset, clipped (the hybrid's
# render length was 1.4-2.5 x T60 + a little in the benchmark rooms).
SIM_RESPONSE_T60_FACTOR = 1.3
SIM_RESPONSE_OFFSET_S = 0.5
SIM_RESPONSE_MAX_S = 12.0

# GPU-style jobs share the per-session fairness cap and the pending-GPU set.
GPU_LIKE_JOB_TYPES = (JOB_TYPE_SOUND, JOB_TYPE_SA3)

JOB_CANCEL_CHANNEL = "job:cancel"

# ============================================================================
# Auth / Identity (Cloudflare Access + anonymous fallback)
# ============================================================================
# When CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD are set, every request must carry
# a valid Cloudflare Access JWT and the verified `email` claim is the user's
# identity (no custom login screen). If they are unset, the app falls back to
# the anonymous session cookie — local dev / legacy behaviour.
CF_ACCESS_TEAM_DOMAIN = os.environ.get("CF_ACCESS_TEAM_DOMAIN", "").strip()
CF_ACCESS_AUD = os.environ.get("CF_ACCESS_AUD", "").strip()
AUTH_DEV_BYPASS = os.environ.get("AUTH_DEV_BYPASS", "").lower() in ("true", "1", "yes")
DEV_USER_EMAIL = os.environ.get("DEV_USER_EMAIL", "dev@localhost").strip().lower()
# When true, requests without a valid Access JWT are rejected (401). Leave
# false during rollout so direct/local requests fall back to an anonymous
# session instead of locking anyone out; set true once the tunnel-only origin
# is confirmed. The origin should only be reachable through Cloudflare anyway.
CF_ACCESS_REQUIRE = os.environ.get("CF_ACCESS_REQUIRE", "").lower() in ("true", "1", "yes")
CF_ACCESS_JWT_HEADER = "Cf-Access-Jwt-Assertion"
CF_ACCESS_COOKIE = "CF_Authorization"
CF_ACCESS_JWKS_CACHE_TTL_S = int(os.environ.get("CF_ACCESS_JWKS_CACHE_TTL_S", "3600"))
# Tolerance for small origin<->Cloudflare clock differences when validating the
# Access JWT's `nbf`/`iat`/`exp` claims. Without it a skewed origin clock rejects
# every freshly issued token, so only older sessions resolve and new logins
# silently fall back to anonymous. Default 60 s.
CF_ACCESS_JWT_LEEWAY_S = int(os.environ.get("CF_ACCESS_JWT_LEEWAY_S", "60"))
# Administrators: comma-separated emails (case-insensitive) of verified identities that may change the server's API
# keys (POST /api/tokens). Read at request time (services/access_service.is_admin). Empty: nobody may, except in
# AUTH_MODE=dev, where everyone may.
ADMIN_EMAILS_ENV = "ADMIN_EMAILS"

# Login mode (services/access_service.auth_mode, read at request time; checked at start-up by check_auth_config):
#   cloudflare  the Cloudflare Access JWT names the user (anonymous fallback and CF_ACCESS_REQUIRE as before);
#   clerk       our own session cookie, made from a Clerk login (POST /api/auth/session); no session, no service;
#   dev         the dev bypass or an anonymous cookie, local development only (refused when Access is configured).
# Unset: "cloudflare" when CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are set, else "dev". Any other value: no start.
AUTH_MODE_ENV = "AUTH_MODE"
AUTH_MODE_CLOUDFLARE = "cloudflare"
AUTH_MODE_CLERK = "clerk"
AUTH_MODE_DEV = "dev"
AUTH_MODES = (AUTH_MODE_CLOUDFLARE, AUTH_MODE_CLERK, AUTH_MODE_DEV)
# Secure cookies (anonymous and login). Browsers treat http://localhost as secure; false only for plain-HTTP LAN tests.
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "true").lower() in ("true", "1", "yes")

# Clerk (AUTH_MODE=clerk, services/clerk_service.py). The values are read from the environment when used and are
# never logged; the API refuses to start in clerk mode while one is missing.
CLERK_ISSUER_ENV = "CLERK_ISSUER"  # https://<frontend api host>, exactly the tokens' `iss`
CLERK_SECRET_KEY_ENV = "CLERK_SECRET_KEY"  # Backend API key (sk_…)
CLERK_AUTHORIZED_PARTIES_ENV = "CLERK_AUTHORIZED_PARTIES"  # comma-separated exact origins of the app
CLERK_WEBHOOK_SECRET_ENV = "CLERK_WEBHOOK_SECRET"  # Svix signing secret (whsec_…)
# Publishable key (pk_…): public by design, handed to the browser by GET /api/public/auth-config.
CLERK_PUBLISHABLE_KEY_ENV = "CLERK_PUBLISHABLE_KEY"
CLERK_REQUIRED_ENV = (CLERK_ISSUER_ENV, CLERK_SECRET_KEY_ENV, CLERK_PUBLISHABLE_KEY_ENV, CLERK_AUTHORIZED_PARTIES_ENV,
                      CLERK_WEBHOOK_SECRET_ENV)
AUTH_PROVIDER_CLERK = "clerk"  # user_identities.provider
CLERK_JWKS_PATH = "/.well-known/jwks.json"
CLERK_JWKS_CACHE_TTL_S = 3600
CLERK_JWKS_TIMEOUT_S = 10
# Signing keys of Clerk and Cloudflare Access (services/jwks_cache.py): kept CLERK_JWKS_CACHE_TTL_S /
# CF_ACCESS_JWKS_CACHE_TTL_S; a token naming a key id the set lacks makes at most one download per issuer in this
# interval, and the id is remembered as unknown (briefly, a bounded number), so random ids cannot make every request
# download the keys.
JWKS_MIN_DOWNLOAD_INTERVAL_S = 30.0
JWKS_UNKNOWN_KID_TTL_S = 30.0
JWKS_UNKNOWN_KIDS_MAX = 1000
CF_ACCESS_JWKS_TIMEOUT_S = 10
CLERK_JWT_ALGORITHMS = ["RS256"]  # never an HMAC algorithm: the key is public
CLERK_JWT_LEEWAY_S = 10
CLERK_JWT_REQUIRED_CLAIMS = ["exp", "nbf", "iat", "iss", "sub", "sid"]
CLERK_TOKEN_MAX_CHARS = 8192
CLERK_SESSION_STATUS_PENDING = "pending"  # `sts`: signed in but a task (e.g. choosing an organisation) is open
CLERK_SESSION_STATUS_ACTIVE = "active"  # GET /v1/sessions/{id}: the only status a login may be made from
CLERK_API_BASE_URL = "https://api.clerk.com/v1"
CLERK_API_TIMEOUT_S = 10.0
CLERK_EMAIL_VERIFIED = "verified"
# Ids go into Backend API URLs and the database: nothing else is accepted.
CLERK_USER_ID_PATTERN = r"^user_[A-Za-z0-9]{1,64}$"
CLERK_SESSION_ID_PATTERN = r"^sess_[A-Za-z0-9]{1,64}$"

# Our login session (AUTH_MODE=clerk, services/auth_session_service.py): a random cookie whose SHA-256 is stored in
# auth_sessions. Not renewed by use: after AUTH_SESSION_MAX_AGE_S the browser exchanges a fresh Clerk token.
AUTH_COOKIE = "soundisblue_auth"
AUTH_SESSION_TOKEN_BYTES = 32
AUTH_SESSION_MAX_AGE_S = 12 * 60 * 60
# Sessions the API process keeps in memory. Logout, webhook revocations and blocking clear them at once in this
# process; a change made by another process (a script) is seen after at most this long.
AUTH_SESSION_CACHE_TTL_S = 30.0
AUTH_SESSION_CACHE_MAX = 10_000
# A login session is checked with Clerk again (GET /v1/sessions/{id}) at most this often, behind a request and never
# delaying it: one Clerk ended (revoked from another device, expired) is removed; Clerk not answering changes nothing.
AUTH_SESSION_RECHECK_S = float(os.environ.get("AUTH_SESSION_RECHECK_S", str(15 * 60)))
AUTH_SESSION_RECHECKS_RUNNING_MAX = 32  # checks in flight at once; beyond, the next request of a session asks again
APP_SETTING_AUTH_MODE = "auth_mode"  # app_settings: the mode of the last start (another one ends every login session)
AUTH_SESSION_PATH = "/api/auth/session"
AUTH_LOGOUT_PATH = "/api/auth/logout"
CLERK_WEBHOOK_PATH = "/api/webhooks/clerk"
HEALTHZ_PATH = "/api/healthz"
AUTH_SAFE_METHODS = ("GET", "HEAD", "OPTIONS")  # every other method needs an Origin in CLERK_AUTHORIZED_PARTIES

# Accounts (users.plan / users.status)
PLAN_FREE = "free"
PLAN_MEMBER = "member"  # every account from before Clerk, and every Cloudflare Access / dev user
USER_STATUS_ACTIVE = "active"
USER_STATUS_BLOCKED = "blocked"
USER_STATUS_DELETING = "deleting"
USER_HASH_BYTES = 32  # a random user_hash has the length of an email hash (64 hex characters)

# ─── Free plan (config/access_policy.py, services/plan_service.py, services/generation_credits.py) ───────────────
# A free account makes FREE_GENERATIONS scene generations (plus users.extra_generations, granted by an administrator):
# POST /api/scenarist reserves one, a scenario spends it, anything else refunds it. Every number can be overridden in
# the environment. Members (every account of the cloudflare and dev modes) are never counted; their daily totals are
# recorded in daily_usage.
FREE_GENERATIONS = int(os.environ.get("FREE_GENERATIONS", "3"))
FREE_GENERATIONS_PER_DAY_ALL = int(os.environ.get("FREE_GENERATIONS_PER_DAY_ALL", "100"))  # all free users together
FREE_STARTS_PER_DAY = int(os.environ.get("FREE_STARTS_PER_DAY", "10"))  # per free user, refunded starts included
# Sign-up rules (services/network_limits.py, utils/email_policy.py, services/auth_session_service.py). A "network" is
# the client address as the API derives it (client_address.client_ip: an IPv4 address, or an IPv6 /64). Per UTC day, a
# network may make this many NEW free accounts, and its free accounts together may start this many scene generations
# (a refunded one is given back). Members, and the networks of FREE_LIMIT_EXEMPT_NETWORKS, are never limited. The
# counters are keyed by an HMAC of the day and the address, never the address (NETWORK_HASH_SECRET_ENV).
FREE_SIGNUPS_PER_NETWORK_PER_DAY = int(os.environ.get("FREE_SIGNUPS_PER_NETWORK_PER_DAY", "3"))
FREE_GENERATIONS_PER_NETWORK_PER_DAY = int(os.environ.get("FREE_GENERATIONS_PER_NETWORK_PER_DAY", "6"))
# Comma-separated CIDRs. The default is ETH Zurich's networks (129.132.0.0/16, 82.130.64.0/18, 2001:67c:10ec::/48):
# one campus address is shared by hundreds of students. The operator must confirm these ranges.
FREE_LIMIT_EXEMPT_NETWORKS = tuple(
    part.strip()
    for part in os.environ.get("FREE_LIMIT_EXEMPT_NETWORKS", "129.132.0.0/16,82.130.64.0/18,2001:67c:10ec::/48").split(",")
    if part.strip()
)
# An account whose VERIFIED primary email is at one of these domains, or at a subdomain of one, is a member from its
# creation, and a free account of such an address is raised at its next sign-in.
MEMBER_EMAIL_DOMAINS = tuple(
    part.strip().lstrip("@").strip(".").lower()
    for part in os.environ.get("MEMBER_EMAIL_DOMAINS", "ethz.ch").split(",")
    if part.strip().strip("@.")
)
# ...except these domains and their subdomains: mailing-list hosts, whose addresses anyone reading the list's mail
# could verify at the login provider.
MEMBER_EMAIL_EXCLUDED_DOMAINS = tuple(
    part.strip().lstrip("@").strip(".").lower()
    for part in os.environ.get("MEMBER_EMAIL_EXCLUDED_DOMAINS", "lists.ethz.ch").split(",")
    if part.strip().strip("@.")
)
# Throwaway email domains (CC0 list, header of the file: source, licence, date): a NEW account at one is refused.
DISPOSABLE_EMAIL_DOMAINS_FILE = Path(__file__).with_name("disposable_email_domains.txt")
# Secret of the keyed hash that names a network in the counters. Without it a random one is made once and kept in
# app_settings (the counters then do not survive a database leak: set it, it can be any long random text).
NETWORK_HASH_SECRET_ENV = "NETWORK_HASH_SECRET"
APP_SETTING_NETWORK_HASH_SECRET = "network_hash_secret"
NETWORK_HASH_SECRET_BYTES = 32
NETWORK_HASH_HEX_CHARS = 32  # of the 64 an HMAC-SHA256 gives
USAGE_SCOPE_NETWORK_PREFIX = "net:"  # daily_usage scope of a network: this + the day's keyed hash
USAGE_NETWORK_SIGNUPS = "network_signups"
USAGE_NETWORK_FREE_GENERATIONS = "network_free_generations"
FREE_STEP_RUNS = int(os.environ.get("FREE_STEP_RUNS", "3"))  # runs of foley, speech and orchestrate per generation
FREE_CLIPS_PER_GENERATION = int(os.environ.get("FREE_CLIPS_PER_GENERATION", "60"))
FREE_SPEECH_LINES_PER_GENERATION = int(os.environ.get("FREE_SPEECH_LINES_PER_GENERATION", "60"))
# Calibrate, post-process, reprocess, loop analysis, export, scene audio and image uploads, together, per UTC day.
FREE_AUDIO_TOOLS_PER_DAY = int(os.environ.get("FREE_AUDIO_TOOLS_PER_DAY", "200"))
FREE_PROJECTS_MAX = int(os.environ.get("FREE_PROJECTS_MAX", "20"))
# Media a space may hold (services/media_quota.py): everything under data/projects/<space>, plus the space's generated
# sounds and impulse responses. Checked before a scene upload, a save's media copy, sending scenes, and the routes that
# make sounds (403 "storage_limit"); the scene JSON itself is still saved at the limit. Members have a limit too, so
# that one account cannot fill the disk. The sum is cached per space, raised by our writes, dropped on deletes, and
# measured again after MEDIA_USAGE_CACHE_TTL_S (workers and the temp janitor write and delete without telling).
FREE_MEDIA_MAX_BYTES = int(os.environ.get("FREE_MEDIA_MAX_BYTES", str(1024**3)))
MEDIA_STORAGE_LIMIT_BYTES = int(os.environ.get("MEDIA_STORAGE_LIMIT_BYTES", str(50 * 1024**3)))
MEDIA_USAGE_CACHE_TTL_S = float(os.environ.get("MEDIA_USAGE_CACHE_TTL_S", "600"))
# Largest scene JSON a save writes (413 above). The largest seen on the dev PC is 4.2 MB (simulation results inside).
SCENE_JSON_MAX_BYTES = int(os.environ.get("SCENE_JSON_MAX_BYTES", str(64 * 1024**2)))
# The body of a scene save (PUT /api/projects/{id}/scene), as the browser sends it (compact JSON). The largest real one
# is 1.3 MB (the 4.2 MB scene above); a parse and save cost up to about 18 times the body (tests/test_json_body_guard.py),
# so 16 MB keeps one save under 300 MB.
SCENE_SAVE_MAX_BODY_BYTES = int(os.environ.get("SCENE_SAVE_MAX_BODY_BYTES", str(16 * 1024**2)))
# What a free request may ask for (cut down on the server; the interface's defaults are well below):
FREE_CLIP_MAX_DURATION_S = float(os.environ.get("FREE_CLIP_MAX_DURATION_S", str(STABLE_AUDIO_MAX_DURATION_S)))
FREE_SEED_COPIES_MAX = int(os.environ.get("FREE_SEED_COPIES_MAX", str(MAX_SEED_COPIES)))
FREE_PROMPT_MAX_CHARS = int(os.environ.get("FREE_PROMPT_MAX_CHARS", "2000"))  # scene prompt, sound prompt, edit
FREE_TTS_LINE_MAX_CHARS = int(os.environ.get("FREE_TTS_LINE_MAX_CHARS", "1000"))
FREE_REFERENCE_IMAGES_MAX = int(os.environ.get("FREE_REFERENCE_IMAGES_MAX", "3"))
FREE_REFERENCE_IMAGE_MAX_BYTES = int(os.environ.get("FREE_REFERENCE_IMAGE_MAX_BYTES", str(SCENE_IMAGE_MAX_BYTES)))
FREE_AGENT_INPUT_MAX_CHARS = int(os.environ.get("FREE_AGENT_INPUT_MAX_CHARS", "500000"))  # orchestrate's JSON inputs
# A free scene request's numbers are cut into the ranges the interface offers (frontend SCENARIO_TIMELINE,
# SCENARIO_PEOPLE, SIMPLE_MODE.SCENARIO_LIKELINESS_*); members' are passed on as they come.
SCENARIO_DURATION_MIN_S = 30
FREE_SCENARIO_DURATION_MAX_S = int(os.environ.get("FREE_SCENARIO_DURATION_MAX_S", "600"))
FREE_SCENARIO_PEOPLE_MAX = int(os.environ.get("FREE_SCENARIO_PEOPLE_MAX", "20"))
SCENARIO_LIKELINESS_MIN = 1
SCENARIO_LIKELINESS_MAX = 10
NOISE_REDUCTION_STRENGTH_MIN = 0.0  # noisereduce prop_decrease: a fraction
NOISE_REDUCTION_STRENGTH_MAX = 1.0
# Hard limits of every generated clip, members' included (routers/sounds.py clip plans; 400 outside them, and for a
# number that is not finite). Well above what the interface offers: steps 10-100 (advanced settings), guidance 0-10
# (TangoFlux) or 0-1 (Stable Audio 3), a card's duration 1-30 s (sound beds 30 s), padding 6 s.
SOUND_STEPS_MIN = 1
SOUND_STEPS_MAX = int(os.environ.get("SOUND_STEPS_MAX", "200"))
SOUND_GUIDANCE_MIN = 0.0
SOUND_GUIDANCE_MAX = float(os.environ.get("SOUND_GUIDANCE_MAX", "20"))
SOUND_CLIP_MIN_DURATION_S = 0.1
SOUND_CLIP_MAX_DURATION_S = float(os.environ.get("SOUND_CLIP_MAX_DURATION_S", str(STABLE_AUDIO_MAX_DURATION_S)))
SOUND_DURATION_PADDING_MAX_S = float(os.environ.get("SOUND_DURATION_PADDING_MAX_S", "30"))
# The multipliers of a clip plan, checked for every sound before anything is built (400 outside): copies of one sound
# (the interface offers 1-MAX_SEED_COPIES), the clips of one request, and the texts every clip of a sound repeats in
# the job's payload (prompt, negative prompt, display name).
SOUND_SEED_COPIES_MAX = int(os.environ.get("SOUND_SEED_COPIES_MAX", str(2 * MAX_SEED_COPIES)))
SOUND_CLIPS_PER_REQUEST_MAX = int(os.environ.get("SOUND_CLIPS_PER_REQUEST_MAX", "1000"))
SOUND_TEXT_MAX_CHARS = int(os.environ.get("SOUND_TEXT_MAX_CHARS", "4000"))
REGENERATION_TOKEN_MAX_CHARS = 32  # a free sound's "_regeneration_ts" (a Date.now() value), kept for its file name hash
# Everyone: the agents read the first REFERENCE_IMAGES_USED images (services/llm_service.py), and an image larger
# than a scene may save (SCENE_IMAGE_MAX_BYTES) has no use.
REFERENCE_IMAGES_USED = 3
REFERENCE_IMAGE_MAX_BYTES = SCENE_IMAGE_MAX_BYTES
# generations.status
GENERATION_STATUS_RESERVED = "reserved"
GENERATION_STATUS_SPENT = "spent"
GENERATION_STATUS_REFUNDED = "refunded"
# A reservation older than this whose scenarist job has ended or no longer exists is refunded (with the job reaper,
# services/generation_credits.settle_stale_reservations).
GENERATION_RESERVATION_STALE_S = float(os.environ.get("GENERATION_RESERVATION_STALE_S", "120"))
# A free account's agent job (scenarist, foley, speech, orchestrate) running longer than this is stopped as a server
# failure: its credit or count is given back (routers/generation.py).
FREE_AGENT_JOB_TIMEOUT_S = float(os.environ.get("FREE_AGENT_JOB_TIMEOUT_S", "900"))
# Counted columns of a generation
GENERATION_COUNTER_FOLEY = "foley_runs"
GENERATION_COUNTER_SPEECH = "speech_runs"
GENERATION_COUNTER_ORCHESTRATE = "orchestrate_runs"
GENERATION_COUNTER_CLIPS = "clips"
GENERATION_COUNTER_SPEECH_LINES = "speech_lines"
# daily_usage(day, scope, key): UTC days; scope is a user_hash, or USAGE_SCOPE_ALL for the whole app.
USAGE_SCOPE_ALL = "all"
USAGE_GENERATION_STARTS = "generation_starts"  # per user (members too)
USAGE_FREE_GENERATION_STARTS = "free_generation_starts"  # scope "all": starts of every free user
USAGE_CLIPS = "clips"
USAGE_SPEECH_LINES = "speech_lines"
USAGE_AUDIO_TOOLS = "audio_tools"
# Free users' GPU jobs wait in "<queue>:free", which workers lease after the members' queue (services/job_store.py).
FREE_QUEUE_SUFFIX = ":free"
# A free GPU job that has waited longer than this since it was FIRST queued (job hash "first_queued_at", kept across
# clip yields and requeues) is leased before the members' queue, at most one such job between two members' jobs
# (WorkerJobStore.lease): free jobs are served later, never starved. The turn is a Redis key per members' queue,
# "<queue>" + FREE_QUEUE_TURN_SUFFIX, set while the last job leased from that pair was such a free one. A job taken
# that way runs up to FREE_STARVED_CLIPS clips before it yields its slot again (WorkerJobStore.others_waiting).
FREE_QUEUE_MAX_WAIT_S = float(os.environ.get("FREE_QUEUE_MAX_WAIT_S", "900"))
FREE_QUEUE_TURN_SUFFIX = ":free_turn"
FREE_STARVED_CLIPS = int(os.environ.get("FREE_STARVED_CLIPS", "5"))
# Free accounts' in-process jobs (services/io_jobs.py) first take a slot of their own, smaller pool, then a shared one:
# free jobs never hold every shared slot.
FREE_LLM_MAX_CONCURRENT = int(os.environ.get("FREE_LLM_MAX_CONCURRENT", "3"))
FREE_TTS_MAX_CONCURRENT = int(os.environ.get("FREE_TTS_MAX_CONCURRENT", "8"))
# Starts of foley, speech and orchestrate per free user and UTC day, counted at start and never given back: a run
# cancelled after its model started keeps its generation's count too, and this ends a start-and-cancel loop of runs
# cancelled before their model started (those give the generation's count back).
FREE_STEP_STARTS_PER_DAY = int(os.environ.get("FREE_STEP_STARTS_PER_DAY", "60"))
USAGE_STEP_STARTS = "step_starts"

# ─── Account deletion, reports of shared projects, access requests, administration ─────────────────────────────────
# DELETE /api/me (services/account_deletion_service.py): only with a login whose first factor is at most this old.
ACCOUNT_DELETION_FRESH_LOGIN_S = 600
ACCOUNT_DELETION_JOB_WAIT_S = 60.0  # how long the deletion waits for the space's running jobs to stop
ACCOUNT_DELETION_JOB_POLL_S = 1.0
ACCOUNT_DELETION_RETRY_INTERVAL_S = 3600.0  # accounts left in 'deleting' are taken up again at start and this often
# account_tombstones (the email's SHA-256 of a deleted account that was blocked or had used free generations) are
# purged this long after the deletion; the privacy page says 12 months.
ACCOUNT_TOMBSTONE_RETENTION_DAYS = int(os.environ.get("ACCOUNT_TOMBSTONE_RETENTION_DAYS", "365"))
# A user_hash: SHA-256 of an email, or USER_HASH_BYTES random bytes, both 64 hex characters.
USER_HASH_PATTERN = r"^[0-9a-f]{64}$"
# Any id an owner record of a simulation may be named by (services/simulation_owners.py accepts these).
SIMULATION_OWNER_ID_PATTERN = r"^[A-Za-z0-9_-]{1,128}$"
BUG_REPORT_ID_PATTERN = r"^[0-9a-f]{32}$"  # uuid4 hex (services/bug_report_service.py)
# Reports of shared projects (POST /api/public/share/{share_id}/report). No address is stored.
SHARE_REPORT_REASONS = ("illegal", "privacy", "copyright", "other")
SHARE_REPORT_DETAILS_MAX_CHARS = 1000
SHARE_REPORT_MAX_BODY_BYTES = 8 * 1024
SHARE_REPORT_RATE_PER_CLIENT = 5
SHARE_REPORT_RATE_GLOBAL = 200
SHARE_REPORT_RATE_WINDOW_S = 3600.0
SHARE_REPORTS_OPEN_PER_SHARE_MAX = 50  # beyond this the route still answers 204, without storing
SHARE_REPORT_STATUS_OPEN = "open"
SHARE_REPORT_STATUS_CLOSED = "closed"
# Access requests (POST /api/access-request): a free account asks for a full one.
ACCESS_REQUEST_MESSAGE_MAX_CHARS = 1000
# Email through Resend (services/email_service.py, services/notification_service.py). Plain text only, no tracking.
# RESEND_API_KEY is read when used, never logged; unset: no email is sent and the service says so once at start.
RESEND_API_KEY_ENV = "RESEND_API_KEY"
RESEND_API_URL = "https://api.resend.com/emails"
EMAIL_FROM_ENV = "EMAIL_FROM"
EMAIL_FROM_DEFAULT = "Sound is blue <noreply@soundisblue.com>"
SITE_URL_ENV = "SITE_URL"
SITE_URL_DEFAULT = "https://soundisblue.com"
EMAIL_TIMEOUT_S = 10.0
EMAIL_SEND_THREADS = 2  # sends wait on Resend off the request path; a few at a time is plenty
EMAIL_HTTP_OK_MAX = 299  # Resend answers 200 on success; any status above is a failure
CONTACT_EMAIL = "tbouizargan@ethz.ch"  # the operator, named in every email sent to a user
# At most one email to the administrators per account in this time, however often its message changes.
ACCESS_REQUEST_NOTIFY_INTERVAL_S = 86400.0
ADMIN_PAGE_PATH = "/admin"
# Administration (routers/admin.py, services/admin_service.py)
ADMIN_USERS_PAGE_SIZE = 50
ADMIN_USERS_QUERY_MAX_CHARS = 200
ADMIN_CURSOR_MAX_CHARS = 512
ADMIN_REPORTS_MAX = 200
ADMIN_EXTRA_GENERATIONS_MAX = 1000
ADMIN_LOG_DELETED_USER = "deleted"  # what admin_log keeps of a user whose account was deleted
# The "admin" of an admin_log row the server wrote itself: an account raised to member by its email's domain.
ADMIN_LOG_MEMBER_EMAIL_DOMAIN = "system:member-email-domain"

# ElevenLabs sound effects on the server (services/elevenlabs_service.py, POST /api/elevenlabs/sound-effects). The key
# is read from the environment when used (an administrator can set it like the other keys, POST /api/tokens); never
# logged nor returned. The request mirrors frontend/src/services/elevenlabs.ts.
ELEVENLABS_API_KEY_ENV = "ELEVENLABS_API_KEY"
ELEVENLABS_API_URL = "https://api.elevenlabs.io/v1/sound-generation"
ELEVENLABS_MODEL_ID = "eleven_text_to_sound_v3"  # = frontend ELEVENLABS_MODEL_ID
ELEVENLABS_DURATION_MIN_S = 0.5  # duration_seconds is sent only within this range; else the model picks the length
ELEVENLABS_DURATION_MAX_S = 30.0
ELEVENLABS_DEFAULT_PROMPT_INFLUENCE = 0.3
ELEVENLABS_PCM_CHANNELS = 2  # pcm_<rate> answers are interleaved stereo int16; the server downmixes to mono
ELEVENLABS_FORMAT_REJECTED_STATUSES = (400, 403, 422)  # a tier without PCM output: retried as the default MP3
ELEVENLABS_TEXT_MAX_CHARS = 4000
ELEVENLABS_TIMEOUT_S = 120.0
ELEVENLABS_MAX_RESPONSE_BYTES = 32 * 1024**2

# Clerk webhooks (routers/clerk_webhooks.py): Svix signatures, "v1,<base64 HMAC-SHA256>" of "<id>.<timestamp>.<body>".
CLERK_WEBHOOK_MAX_BYTES = 256 * 1024
CLERK_WEBHOOK_TOLERANCE_S = 300
# Deliveries already processed (by svix-id), acknowledged again without running: a signed delivery stays valid for the
# tolerance on either side of its timestamp, so it is remembered twice that long, at most this many.
CLERK_WEBHOOK_SEEN_KEEP_S = 2 * CLERK_WEBHOOK_TOLERANCE_S
CLERK_WEBHOOK_SEEN_MAX = 10_000
SVIX_ID_HEADER = "svix-id"
SVIX_TIMESTAMP_HEADER = "svix-timestamp"
SVIX_SIGNATURE_HEADER = "svix-signature"
SVIX_SECRET_PREFIX = "whsec_"
SVIX_SIGNATURE_VERSION = "v1"

# Rate limits (services/rate_limiter.ClientRateLimiter, 429 "rate_limited"). Per client address before login, per
# user after it. Saving the scene (every 3 s), model upload parts and mesh reads are never counted.
# Sign-in exchanges: 300 a minute per address (a class signs in behind one network address), 20 per Clerk user once
# its token verified, and an address with 60 failed exchanges in a minute is refused for the rest of it. No limit over
# all addresses: an attacker could use it up for everybody (failures cost him nothing).
AUTH_EXCHANGE_RATE_PER_CLIENT = int(os.environ.get("AUTH_EXCHANGE_RATE_PER_CLIENT", "300"))
AUTH_EXCHANGE_RATE_PER_SUBJECT = int(os.environ.get("AUTH_EXCHANGE_RATE_PER_SUBJECT", "20"))
AUTH_EXCHANGE_FAILED_PER_CLIENT = int(os.environ.get("AUTH_EXCHANGE_FAILED_PER_CLIENT", "60"))
CLERK_WEBHOOK_RATE_PER_CLIENT = 300
CLERK_WEBHOOK_RATE_GLOBAL = 1200
USER_CHANGE_RATE_PER_USER = 300
USER_CHANGE_RATE_GLOBAL = 100_000
AUTH_RATE_WINDOW_S = 60.0
AUTH_RATE_MAX_CLIENTS = 10_000
USER_CHANGE_RATE_EXEMPT = (
    ("PUT", r"^/api/projects/[^/]+/scene$"),
    ("PUT", r"^/api/uploads/[^/]+/parts/[^/]+$"),
    ("POST", r"^/api/projects/[^/]+/model/meshes$"),
)

# The `code` of a refusal ({"detail": <text for the user>, "code": <one of these>}, services/api_errors.py).
API_ERROR_SIGNED_OUT = "signed_out"
API_ERROR_BLOCKED = "blocked"
API_ERROR_DELETING = "deleting"
API_ERROR_BAD_ORIGIN = "bad_origin"
API_ERROR_RATE_LIMITED = "rate_limited"
API_ERROR_EMAIL_UNVERIFIED = "email_unverified"
API_ERROR_EMAIL_IN_USE = "email_in_use"
API_ERROR_LOGIN_UNAVAILABLE = "login_unavailable"
API_ERROR_BAD_SIGNATURE = "bad_signature"
API_ERROR_BAD_EVENT = "bad_event"
API_ERROR_TOO_LARGE = "too_large"
API_ERROR_TIMEOUT = "timeout"  # a request body that took too long to arrive
API_ERROR_NOT_FOUND = "not_found"
API_ERROR_IDENTITY_UNAVAILABLE = "identity_unavailable"
API_ERROR_NOT_LOCAL = "not_local"  # implicit dev mode: a request that is not from this computer
# The free plan (config/access_policy.py, services/generation_credits.py)
API_ERROR_MEMBERS_ONLY = "members_only"
API_ERROR_NO_CREDITS = "no_credits"
API_ERROR_DAILY_LIMIT = "daily_limit"
API_ERROR_EMAIL_NOT_ALLOWED = "email_not_allowed"  # a throwaway email domain tried to sign up (403)
API_ERROR_NETWORK_SIGNUP_LIMIT = "network_signup_limit"  # too many new accounts from one network today (429)
API_ERROR_NETWORK_LIMIT = "network_limit"  # too many free generations from one network today (429)
API_ERROR_GENERATION_RUNNING = "generation_running"
API_ERROR_GENERATION_LIMIT = "generation_limit"
API_ERROR_PROJECT_LIMIT = "project_limit"
API_ERROR_STORAGE_LIMIT = "storage_limit"
# Account deletion and administration
API_ERROR_LOGIN_NOT_FRESH = "login_not_fresh"
API_ERROR_OWN_ACCOUNT = "own_account"
API_ERROR_SHARE_BLOCKED = "share_blocked"
API_ERROR_BAD_CURSOR = "bad_cursor"
# A service of the server that is not set up, or answered with an error (services/elevenlabs_service.py)
API_ERROR_NOT_CONFIGURED = "not_configured"
API_ERROR_UPSTREAM_QUOTA = "upstream_quota"
API_ERROR_UPSTREAM = "upstream_error"

# Load testing through Cloudflare Access (scripts/loadtest/). A service-token JWT
# carries `common_name` (the token's client id) but no `email`. When that client
# id is allowlisted here, the `X-Loadtest-User` header selects one of many
# synthetic identities (`loadtest-<id>@loadtest.local`), so a single token can
# simulate N distinct users. Empty (the default) disables the feature entirely.
LOADTEST_SERVICE_TOKEN_IDS = frozenset(
    cid.strip() for cid in os.environ.get("LOADTEST_SERVICE_TOKEN_IDS", "").split(",") if cid.strip()
)
LOADTEST_USER_HEADER = "X-Loadtest-User"
LOADTEST_EMAIL_DOMAIN = "loadtest.local"
LOADTEST_USER_ID_PATTERN = r"^[A-Za-z0-9_-]{1,32}$"
# Addresses of identities no login may take over: anonymous browsers (anon+<token>@local) and load-test users.
RESERVED_EMAIL_SUFFIXES = ("@local", f"@{LOADTEST_EMAIL_DOMAIN}")

# Names an anonymous user (no Cloudflare Access, middleware/session.py). A signed-in user gets none.
SESSION_COOKIE = "soundisblue_session"
# Name used before the app was renamed. Read only as a fallback: the cookie's value is who an anonymous user
# is, so dropping it would cut older browsers off from their materials and settings. Never written.
SESSION_COOKIE_LEGACY = "compas_session"
SESSION_COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 10  # ~10 years (browsers cap it at ~400 days)
SESSION_TOKEN_BYTES = 32
# Users whose (user_hash, space_id) the API process keeps in memory, so a known user's request never waits on the
# database (middleware/session.py). An entry is a few hundred bytes: 10,000 cost a few MB and exceed the users of a
# day; a flood of new anonymous cookies only pushes out the least recent, who are looked up once more.
IDENTITY_CACHE_MAX_USERS = 10_000

# ============================================================================
# Public read-only share links (/share/<share_id>)
# ============================================================================
SHARE_ID_BYTES = 16  # secrets.token_urlsafe(16) -> 22-char unguessable id
# Unauthenticated API prefix: the session middleware skips identity + cookies
# here, and Cloudflare Access needs a Bypass application for it.
PUBLIC_API_PREFIX = "/api/public"
PUBLIC_SHARE_PREFIX = f"{PUBLIC_API_PREFIX}/share"
# Analysis-config types that are sound scenes (frontend SoundScene / scene_id).
SHARE_SCENE_CONFIG_TYPES = ("scenario", "text", "freeform")
# Keys of a shared scene card that stay with the owner (the scene-edit chat history).
SHARE_OWNER_ONLY_SCENE_KEYS = ("editChat",)
# Mounts whose addresses hold a space or session id. No text that starts with one reaches a visitor.
SHARE_PRIVATE_URL_PREFIXES = (PROJECT_FILES_URL_PREFIX, "/static", "/soundscapes")
# Results JSON (acoustic metrics) a share viewer may read for a shared simulation:
# <prefix><simulation_id><suffix>, in the project folder (saved) or TEMP_SIMULATIONS_DIR.
SHARE_RESULTS_FILE_PREFIXES = {"pyroomacoustics": "simulation_", "pffdtd": "pffdtd_"}
SIMULATION_RESULTS_FILE_SUFFIX = "_results.json"
# Every results JSON prefix a run can write (pyroomacoustics / CA "simulation_", PFFDTD and hybrid "pffdtd_");
# saving a soundscape copies whichever exists for a card's run into the model folder.
SIMULATION_RESULTS_FILE_PREFIXES = tuple(dict.fromkeys(SHARE_RESULTS_FILE_PREFIXES.values()))

# Old shared scenes moved to projects under their old link (scripts/import_shared_scene.py,
# services/shared_scene_import.py). The export of each share is <data>/share_export/<share_id>/.
SHARE_EXPORT_DIRNAME = "share_export"
SHARE_IMPORT_STAGING_DIRNAME = "share_import.partial"  # beside data/projects: same disk, so a folder rename moves it
SHARE_IMPORT_SOURCE_FORMAT = "speckle"  # ModelSource.format of a model converted from the old Speckle model
# Relink to an uploaded .3dm: an exported block definition object ("def-geo-…") is the definition member whose box,
# in the definition's own coordinates, is within this distance on every side (the export rounds to 1 µm; display
# meshes and Rhino's boxes differ by up to about a millimetre).
SHARE_IMPORT_BLOCK_BOX_TOLERANCE_M = 0.002
OLD_SCENES_URL_PREFIX = "/soundscapes"  # mount of data/soundscapes/<workspace>/<model>/ in the old app
# Id of the explorer's root node, frontend MODEL_TREE.ROOT_ID_PREFIX + project id (lib/model/model-tree.ts)
MODEL_TREE_ROOT_ID_PREFIX = "model:"
# An object id as the old scenes stored it: a Speckle hash or a GUID, with the viewer's "#<n>" for a second node
# of the same id, or its "~<n>" for the node of one block copy (@speckle/viewer getCompoundId, n counts the nodes of
# all copies). Speckle ids are 32 hex characters.
OLD_OBJECT_ID_PATTERN = (
    r"(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[#~]\d+)?")
GUID_PATTERN = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
# Scene fields that name model objects: lists of ids, and dicts keyed by id (export_shared_scenes.py names the same).
# "objectsInvolved": a scenario's or foley event's objects; "object_ids": an analysis group's objects, a dict keyed
# by id with their bounds (a list in older analyses). The same fields in analysis/*.json of the scene.
SCENE_OBJECT_ID_LIST_KEYS = (
    "geometry_ids", "selectedObjectIds", "speckle_geometry_object_ids", "hidden_ids", "isolated_ids", "excluded_ids",
    "allObjectIds", "all_object_ids", "objectsInvolved", "object_ids")
SCENE_OBJECT_ID_DICT_KEYS = ("speckle_material_assignments", "speckle_scattering_assignments", "object_ids")
# A DAW iteration link's object (iteration_links.<sound id>-<iteration>), and the link's fields that belong to it:
# without its object the link keeps only its variant (frontend store/geometryReconciliationUndo.ts).
SCENE_OBJECT_ID_LINK_KEY = "entityNodeId"
SCENE_OBJECT_ID_LINK_FIELDS = ("entityNodeId", "entityPosition", "entityIndex")

# ============================================================================
# SQLite metadata store (users, projects, share links, per-user libraries)
# ============================================================================
# Metadata only — audio/media stays on the filesystem. Note this amends the
# former "no database" rule.
APP_DB_PATH = str(BACKEND_DIR / "data" / "app.db")

# ============================================================================
# Bug reports (routers/bug_reports.py, services/bug_report_service.py)
# ============================================================================
# Durable: rows in app.db (`bug_reports`), screenshots under data/ — never temp/.
BUG_REPORTS_DIR = BACKEND_DIR / "data" / "bug_reports"
BUG_REPORT_MAX_DESCRIPTION_CHARS = 5000
# A JPEG of the window at pixel ratio 1, quality 0.8 (frontend BUG_REPORT): about 3 MB on a 5K screen at most.
BUG_REPORT_MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024
BUG_REPORT_MAX_CONTEXT_BYTES = 256 * 1024
BUG_REPORT_SCREENSHOT_BASENAME = "screenshot"
# Reports per sender (its account, or its address without one), counted in this process only: an anonymous report
# counts too, though nothing of its sender is stored. 429 "rate_limited" above. No limit over all senders (one sender
# could use it up for everybody). Anonymous reports: at most BUG_REPORTS_OPEN_PER_ADDRESS still open per address (an
# IPv6 one by its /64), known to this process only. Also refused (503) when the server's disk is down to its reserve
# (MODEL_DISK_MIN_FREE_GB), like every other upload.
BUG_REPORTS_PER_MINUTE = int(os.environ.get("BUG_REPORTS_PER_MINUTE", "3"))
BUG_REPORTS_PER_DAY = int(os.environ.get("BUG_REPORTS_PER_DAY", "10"))
BUG_REPORTS_OPEN_PER_ADDRESS = int(os.environ.get("BUG_REPORTS_OPEN_PER_ADDRESS", "5"))
BUG_REPORTS_DAY_S = 24 * 60 * 60.0

# ============================================================================
# Client diagnostics (routers/client_diagnostics.py, services/client_diagnostics_service.py)
# ============================================================================
# Browser-side crash / emergency events from the editor AND the public share view
# (POST /api/public/client-diagnostics, unauthenticated). One JSON object per line;
# read on the server with `python scripts/list_client_diagnostics.py`.
CLIENT_DIAGNOSTICS_LOG = BACKEND_DIR / "data" / "logs" / "client_diagnostics.jsonl"
CLIENT_DIAGNOSTICS_MAX_LOG_BYTES = 5 * 1024 * 1024  # rotated to .1 beyond this
CLIENT_DIAGNOSTICS_MAX_DETAILS_BYTES = 16 * 1024
CLIENT_DIAGNOSTICS_MAX_TEXT_CHARS = 512
# Rate limit (429 above it), so a flood cannot rotate real crash reports away. A client is the visitor's address
# (Cloudflare's CF-Connecting-IP, else the socket peer); the global cap holds when that header is forged.
CLIENT_DIAGNOSTICS_RATE_PER_CLIENT = 30
CLIENT_DIAGNOSTICS_RATE_GLOBAL = 300
CLIENT_DIAGNOSTICS_RATE_WINDOW_S = 60.0
CLIENT_DIAGNOSTICS_RATE_MAX_CLIENTS = 10_000  # clients remembered; the oldest are forgotten beyond this
CLIENT_IP_HEADER = "CF-Connecting-IP"  # set by Cloudflare at its edge, replacing what the visitor sent
CLIENT_IPV6_PREFIX = 64  # an IPv6 client is counted by its /64 network (utils/client_address.client_ip)
# AUTH_MODE unset without Cloudflare Access (an implicit dev mode) answers this computer only (utils/client_address.
# request_is_local): a loopback peer, one of these Host names (port aside), and none of the headers Cloudflare adds.
LOCAL_HOST_NAMES = frozenset({"localhost", "127.0.0.1", "[::1]"})
CLOUDFLARE_REQUEST_HEADERS = ("cf-ray", "cf-connecting-ip")
# Bigger details of a diagnostic event are replaced by a marker (nested deeper than this, or with more values).
CLIENT_DIAGNOSTICS_MAX_DETAILS_DEPTH = 8
CLIENT_DIAGNOSTICS_MAX_DETAILS_ITEMS = 2000
CLIENT_DIAGNOSTICS_MAX_BODY_BYTES = 64 * 1024  # the whole request: the fields above and their JSON

# ============================================================================
# Request bodies (config/body_limits.py, middleware/body_limit.py): 413 "too_large" above the limit of the route
# ============================================================================
# Every request: a declared Content-Length above the limit is refused before the app runs, a body without one is cut
# off while it streams in. Routes that need more are listed in config/body_limits.py with the reason. nginx's
# client_max_body_size must be at least the largest of them that the tunnel lets through (deploy/PRODUCTION.md).
BODY_LIMIT_PUBLIC_BYTES = int(os.environ.get("BODY_LIMIT_PUBLIC_BYTES", str(1024**2)))  # /api/public/*
# JSON routes. The largest list they take is 4 x MODEL_MAX_OBJECTS region ids (Rhino GUIDs: about 8 MB); text that
# needs 4 bytes a character in memory costs about 10 times the body to parse, so 12 MB stays under 150 MB.
BODY_LIMIT_DEFAULT_BYTES = int(os.environ.get("BODY_LIMIT_DEFAULT_BYTES", str(12 * 1024**2)))
BODY_LIMIT_MESH_HASH_BYTES = 64  # one hash of a mesh request in JSON (32 hex characters, quotes, comma), rounded up
# JSON bodies (middleware/body_limit.JsonBodyGuard, utils/json_shape.py): before anything parses one, its structure
# characters ('[', '{', ','; those in strings count too) and its nesting are counted in the raw bytes; 413 "too_large"
# above the route's cap. Parsing costs memory per value, not per byte: 23 MB of small nested lists took 1.2 GB. The
# largest real scene (dev PC, 2026-12-16): 4.2 MB, 106,480 structure characters, depth 11; the scene's cap is about 9
# times that. The default covers the largest lists other routes accept: 4 x MODEL_MAX_OBJECTS region ids plus
# MODEL_MAX_OBJECTS layers, mesh hashes and objects of an analysis.
JSON_STRUCTURE_MAX_SCENE = int(os.environ.get("JSON_STRUCTURE_MAX_SCENE", "1000000"))
JSON_STRUCTURE_MAX_DEFAULT = int(os.environ.get("JSON_STRUCTURE_MAX_DEFAULT", "400000"))
JSON_DEPTH_MAX = int(os.environ.get("JSON_DEPTH_MAX", "64"))
# Bytes of JSON bodies being read and handled at once in the API process (each costs a few times its size while it is
# parsed); beyond, requests wait their turn, one user after the other, instead of being refused.
JSON_PARSE_BUDGET_BYTES = int(os.environ.get("JSON_PARSE_BUDGET_BYTES", str(128 * 1024**2)))
# A body is received before it takes anything of that budget, so that a slow client holds up nobody else: each user (or
# address) may have this many bodies arriving at once, and each one this long to arrive (408 after it).
JSON_BODIES_ARRIVING_PER_USER = int(os.environ.get("JSON_BODIES_ARRIVING_PER_USER", "8"))
JSON_BODY_TIMEOUT_S = float(os.environ.get("JSON_BODY_TIMEOUT_S", "120"))
JSON_GUARD_INLINE_BYTES = 64 * 1024  # a larger body is measured in a thread, off the event loop
# One scene save per user at a time (tabs of one user); a second one waits this long for it, then 429 "rate_limited",
# and the frontend's saver tries again quietly (frontend SCENE_SAVE.BUSY_RETRY_*).
SCENE_SAVE_WAIT_S = float(os.environ.get("SCENE_SAVE_WAIT_S", "5"))
# A validation error (422) answers its first few problems, without the input they were found in.
VALIDATION_ERRORS_MAX = 20
VALIDATION_TEXT_MAX_CHARS = 200

# ============================================================================
# Model versions & update impact (services/model_version_impact_service.py, routers/projects.py)
# ============================================================================
# Per-version object statistics kept in memory (versions are immutable).
MODEL_VERSION_STATS_CACHE_SIZE = 8
# Tolerance bounds accepted from the client (defaults live in the frontend constants).
MODEL_VERSION_TOLERANCE_MAX_DISTANCE_M = 5.0
MODEL_VERSION_TOLERANCE_MAX_ANGLE_DEG = 45.0
MODEL_VERSION_TOLERANCE_MAX_AREA_RATIO = 1.0
# Planar objects only: dominant-normal rotation is reported when the largest
# eigenvalue of the area-weighted normal tensor holds this share of the total.
MODEL_VERSION_PLANAR_EIGEN_SHARE = 0.8
# Listener / free-sound placement checks against the new acoustic region.
MODEL_VERSION_PLACEMENT_RAYS = 64
MODEL_VERSION_PLACEMENT_SEED = 7
# Share of escaping rays above which a point is "outside the room".
MODEL_VERSION_PLACEMENT_OUTSIDE_FRACTION = 0.5
# A point enclosed by an object whose smallest extent is at most this is
# "inside a solid object" (wall, slab, column); larger enclosures are rooms.
MODEL_VERSION_SOLID_MAX_THICKNESS_M = 1.0
# Share of parity rays that must agree before a point counts as enclosed.
MODEL_VERSION_ENCLOSED_RAY_SHARE = 0.75

# ============================================================================
# Data backups (scripts/backup_data.py, scheduled by `soundisblue backup-setup`)
# ============================================================================
# Server of the models the archived scenes (data/soundscapes) were made on, for a snapshot's models.json.
SPECKLE_SERVER_URL = "app.speckle.systems"
# Everything a user's work needs: the projects (data/projects/<space>/<project>/: scene, media, results, mesh
# blobs, revision manifests, the kept source file), the archive of the old scenes on Speckle models
# (data/soundscapes/), the directivity library, bug report screenshots, app.db (users, projects and their
# revisions, the owners of the archived scenes) and the past study data (data/study/: its logging code is gone,
# the recorded data stays in every snapshot, so these three paths are literals, not the removed study constants).
# Not backed up: temp/ (rebuilt on load from these copies) and data/models,
# data/tfhub_modules (downloadable ML weights). Snapshots hardlink unchanged
# files to the previous snapshot, so each one only costs the changed bytes.
BACKUP_DIR = Path(os.environ.get("SOUNDISBLUE_BACKUP_DIR") or (BACKEND_DIR / "backups"))
# (name inside a snapshot, source). SQLite files are copied with the online
# backup API (consistent even while the API writes); the rest file by file.
BACKUP_SQLITE_SOURCES = (
    ("app.db", Path(APP_DB_PATH)),
    ("study/study_log.db", BACKEND_DIR / "data" / "study" / "study_log.db"),
)
# Left out of the DB change check (still copied): rewritten on every visit.
BACKUP_SQLITE_VOLATILE_TABLES = ("sessions", "auth_sessions")
BACKUP_TREE_SOURCES = (
    ("projects", Path(PROJECTS_DATA_DIR)),
    ("soundscapes", Path(SOUNDSCAPE_DATA_DIR)),
    ("directivities", Path(DIRECTIVITY_DATA_DIR)),
    ("bug_reports", BUG_REPORTS_DIR),
    ("study/audio", BACKEND_DIR / "data" / "study" / "audio"),
    ("study/moments", BACKEND_DIR / "data" / "study" / "moments"),
)
# Model folders the load tests create (scripts/loadtest): never worth keeping.
BACKUP_EXCLUDE_DIR_PREFIXES = ("loadtest-",)
BACKUP_EXCLUDE_SUFFIXES = (".tmp", ".partial", "-wal", "-shm", "-journal")
# Small files that ARE the soundscape state: any change to one triggers a backup,
# whatever the size threshold (an edited soundscape.json is a few KB).
BACKUP_CRITICAL_NAMES = ("soundscape.json", "app.db")
BACKUP_CRITICAL_SUFFIXES = ("_results.json", ".npz")
# A file in one of these folders is critical too: a new model revision (its blobs are bulk data).
BACKUP_CRITICAL_PARENTS = ("revisions",)
BACKUP_MIN_CHANGE_MB = 50      # bulk (audio, IRs) change that triggers a backup
BACKUP_MAX_AGE_DAYS = 7        # any change at all is backed up after this long
BACKUP_KEEP_DAILY = 14         # retention: newest snapshot of each of the last N days
BACKUP_KEEP_WEEKLY = 8         # ... of each of the last N ISO weeks
BACKUP_KEEP_MONTHLY = 12       # ... of each of the last N months
BACKUP_OFFSITE_HISTORY = 90    # metadata-only zips kept in the offsite history/
BACKUP_JSON_RETRIES = 5        # soundscape.json is rewritten in place on autosave
BACKUP_JSON_RETRY_DELAY_S = 1.0
