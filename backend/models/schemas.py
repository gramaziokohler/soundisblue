# backend/models/schemas.py
# Pydantic Models for Request Bodies

"""Pydantic request and response schemas shared by the backend routers and services."""

from enum import Enum
from typing import Annotated, Any, Literal
from typing import Optional

from config.constants import ACOUSTICS_ENGINE_DEFAULT
from config.constants import CA_AIR_HUMIDITY_DEFAULT
from config.constants import CA_DIFFRACTION_DEFAULT
from config.constants import CA_RAY_ENERGY_THRESHOLD_DB_DEFAULT
from config.constants import BUG_REPORT_MAX_DESCRIPTION_CHARS
from config.constants import CLIENT_DIAGNOSTICS_MAX_TEXT_CHARS
from config.constants import DELETE_SOUNDS_MAX
from config.constants import GENERATE_SOUNDS_MAX
from config.constants import LEVEL_PROFILES_MAX_FILES
from config.constants import SCENE_SAVE_REFERENCES_MAX
from config.constants import TTS_TEXTS_MAX
from config.constants import MESH_HASH_PATTERN
from config.constants import MODEL_FILE_NAME_MAX_CHARS
from config.constants import MODEL_MANIFEST_FORMAT
from config.constants import MODEL_MATERIAL_COLOR_PATTERN
from config.constants import MODEL_MAX_OBJECTS
from config.constants import MODEL_REQUEST_MAX_POINTS
from config.constants import MODEL_REQUEST_MAX_REGION_IDS
from config.constants import MODEL_REQUEST_MAX_REGION_LAYERS
from config.constants import STORAGE_REQUEST_MAX_ITEMS
from config.constants import MODEL_REVISION_MAX
from config.constants import MODEL_UNITS_TO_M
from config.constants import MODEL_UP_AXES
from config.constants import PROJECT_ARCHIVE_FORMAT
from config.constants import PROJECT_NAME_MAX_CHARS
from config.constants import PROJECT_ID_PATTERN
from config.constants import CUSTOM_MATERIAL_CATEGORY
from config.constants import CUSTOM_MATERIAL_CENTER_FREQS
from config.constants import CUSTOM_MATERIAL_COEFF_MAX
from config.constants import CUSTOM_MATERIAL_COEFF_MIN
from config.constants import CUSTOM_MATERIAL_DESCRIPTION_MAX_LEN
from config.constants import CUSTOM_MATERIAL_NAME_MAX_LEN
from config.constants import DIRECTIVITY_NAME_MAX_LEN
from config.constants import DIRECTIVITY_OMNI_ID
from config.constants import DEFAULT_AUDIO_MODEL
from config.constants import DEFAULT_DBFS
from config.constants import DEFAULT_FOLEY_SOUND_DETAIL
from config.constants import DEFAULT_SCENE_LIVELINESS
from config.constants import SCENE_LIVELINESS_LEVELS
from config.constants import SCENARIO_DEFAULT_DURATION_S
from config.constants import SCENE_SCOPE_FOCUS_MAX
from config.constants import SCENE_SCOPE_POLYGON_MAX_POINTS
from config.constants import DEFAULT_LLM_MODEL
from config.constants import DEFAULT_TTS_MODEL
from config.constants import ELEVENLABS_DEFAULT_PROMPT_INFLUENCE
from config.constants import ELEVENLABS_TEXT_MAX_CHARS
from config.constants import ACCESS_REQUEST_MESSAGE_MAX_CHARS
from config.constants import ADMIN_EXTRA_GENERATIONS_MAX
from config.constants import PLAN_FREE
from config.constants import PLAN_MEMBER
from config.constants import SHARE_REPORT_DETAILS_MAX_CHARS
from config.constants import SHARE_REPORT_REASONS
from config.constants import SHARE_REPORT_STATUS_CLOSED
from config.constants import SHARE_REPORT_STATUS_OPEN
from config.constants import USER_STATUS_ACTIVE
from config.constants import USER_STATUS_BLOCKED
from config.constants import FOLEY_SOUND_DETAIL_LEVELS
from config.constants import MODEL_VERSION_TOLERANCE_MAX_ANGLE_DEG
from config.constants import MODEL_VERSION_TOLERANCE_MAX_AREA_RATIO
from config.constants import MODEL_VERSION_TOLERANCE_MAX_DISTANCE_M
from config.constants import DEFAULT_SPEED_OF_SOUND
from config.constants import PYROOMACOUSTICS_DEFAULT_ABSORPTION
from config.constants import PYROOMACOUSTICS_DEFAULT_AIR_ABSORPTION
from config.constants import PYROOMACOUSTICS_DEFAULT_MAX_ORDER
from config.constants import PYROOMACOUSTICS_DEFAULT_RAY_TRACING
from config.constants import PYROOMACOUSTICS_DEFAULT_RIR_DURATION
from config.constants import PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE
from config.constants import PYROOMACOUSTICS_DEFAULT_PARALLEL
from config.constants import PYROOMACOUSTICS_RAY_TRACING_N_RAYS
from config.constants import SIM_MESH_COPLANAR_ANGLE_DEG_DEFAULT
from config.constants import SIM_MESH_COPLANAR_ANGLE_DEG_MAX
from config.constants import SIM_MESH_COPLANAR_DISTANCE_MM_DEFAULT
from config.constants import SIM_MESH_COPLANAR_DISTANCE_MM_MAX
from config.constants import SIM_MESH_DETECT_TWO_SIDED_DEFAULT
from config.constants import SIM_MESH_MERGE_COPLANAR_DEFAULT
from config.constants import SIM_MESH_VISIBILITY_QUALITY_DEFAULT
from config.constants import SIM_MESH_WELD_TOLERANCE_MM_DEFAULT
from config.constants import SIM_MESH_WELD_TOLERANCE_MM_MAX
from pydantic import AfterValidator
from pydantic import BaseModel
from pydantic import ConfigDict
from pydantic import Field
from pydantic import FiniteFloat
from pydantic import StringConstraints
from pydantic import field_validator
from pydantic import model_validator


class SoundGenerationRequest(BaseModel):
    sounds: list[dict] = Field(max_length=GENERATE_SOUNDS_MAX)
    bounding_box: dict | None = None
    apply_denoising: bool = False
    trim_silence: bool = False
    audio_model: str = DEFAULT_AUDIO_MODEL
    base_dbfs: float = DEFAULT_DBFS
    # The scene generation the sounds belong to (a scenario id it made): required of a free account, whose sounds
    # are counted per generation (services/generation_credits.py); ignored for members.
    scenario_id: str | None = None


class DeleteGeneratedSoundsRequest(BaseModel):
    """Static URLs of generated sound files to remove from the session dir.

    Used when a scenario's child sound scene is replaced: regenerating identical
    foley/speech prompts would otherwise dedup to the existing files on disk.
    """

    urls: list[str] = Field(default_factory=list, max_length=DELETE_SOUNDS_MAX)


class SoundLevelProfile(BaseModel):
    """Level profile of a sound file (utils/loudness.measure_level_profile).

    ``a_correction_db``: A-weighted level of the active part minus its gated loudness (playback removes
    it from the gain). ``octave_db``: octave band levels 125 Hz - 8 kHz minus the file's LAeq (null where
    not measured).
    """
    a_correction_db: float
    octave_db: list[Optional[float]] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)


class LevelProfilesRequest(BaseModel):
    """Sound files of the caller's space to measure, by the URL (or file name) the client plays them from."""
    files: list[str] = Field(default_factory=list, max_length=LEVEL_PROFILES_MAX_FILES)


class LevelProfilesResponse(BaseModel):
    """The profile of each requested file; null for a file that is not the caller's, is missing or is silent."""
    profiles: dict[str, Optional[SoundLevelProfile]]


# ─── Unified job store (Redis) ─────────────────────────────────────────────────

class JobEnqueueResponse(BaseModel):
    job_id: str
    position: int
    total: int


class JobStatusResponse(BaseModel):
    job_id: str
    type: str
    status: str              # "queued" | "running" | "completed" | "cancelled" | "error"
    progress: int             # 0-100
    status_text: str
    queue_position: Optional[int] = None
    queue_total: Optional[int] = None
    partial: Optional[object] = None
    result: Optional[object] = None
    error: Optional[str] = None
    # Card mapping published by the submitting client (see JobClientMetaRequest)
    client_meta: Optional[dict] = None
    created: Optional[float] = None


class FinishedSimulationRecord(BaseModel):
    """A finished acoustics simulation job kept past its Redis TTL
    (services/finished_simulations.py) so a client can still apply its result."""
    job_id: str
    job_type: str                 # "pyroomacoustics" | "pffdtd"
    completed: float              # epoch seconds
    project_id: Optional[str] = None
    simulated_revision: Optional[int] = None  # model revision the run read
    meta: Optional[dict] = None   # the submitting client's card mapping
    result: Optional[object] = None


class JobClientMetaRequest(BaseModel):
    """Client card mapping (project id, config ids, …) attached to a job so that
    any of the user's browsers can reattach it to the right cards."""
    meta: dict


class JobCancelResponse(BaseModel):
    cancelled: bool


class QueueStatusResponse(BaseModel):
    gpu: int
    sa3: int = 0
    cpu: int                 # jobs left in the old shared CPU queue
    cpu_light: int = 0       # short CPU jobs (preflight, path views, SED, loop, ...)
    sim: int = 0             # card simulations waiting in the simulation scheduler
    sim_running: int = 0     # card simulations running
    pffdtd: int = 0


# ─── Loop Analysis Schemas ────────────────────────────────────────────────────

class LoopAnalysisRequest(BaseModel):
    """Request to detect a seamless loop region for an existing sound."""
    sound_url: str


class UnifiedPromptGenerationRequest(BaseModel):
    context: str | None = None
    num_sounds: int = 5
    entities: list[dict] | None = None
    # When set, the backend reads the full 3D model analysis JSON for this id,
    # selects diverse architectural groups, and links prompts to whole groups.
    analysis_id: str | None = None
    llm_model: str = DEFAULT_LLM_MODEL


class IRFormat(str, Enum):
    """Impulse response format enumeration"""
    MONO = "mono"
    BINAURAL = "binaural"
    FOA = "foa"
    SOA = "soa"
    TOA = "toa"


class ImpulseResponseMetadata(BaseModel):
    """Metadata for an impulse response file"""
    id: str
    url: str
    name: str
    format: IRFormat
    channels: int  # 1, 2, 4, or 16
    original_channels: int  # Original file channel count (may be higher)
    sample_rate: int
    duration: float  # Duration in seconds
    file_size: int  # Size in bytes
    # Peak absolute amplitude (max across channels, float-normalised [-1, 1] domain).
    # Used by the import-irs gain slider to place clip/mute thresholds.
    peak_amplitude: Optional[float] = None
    # Upper band limit (Hz) of a band-limited IR (a wave-based run stops at its fmax), else None.
    # Its peak is lower than a broadband IR's by about band_limit_hz / Nyquist at the same band levels.
    band_limit_hz: Optional[float] = None
    # Acoustic metrics of this IR (utils.acoustic_measurement.measure_ir, the app's analyser
    # utils.room_acoustics): single numbers (T30/EDT/C50/STI) and per octave band.
    # Measured at upload, or carried over from the simulation results for an imported run IR.
    acoustic_parameters: Optional[dict] = None
    acoustic_parameters_bands: Optional[dict] = None
    # Noise-free MTF and band gains re 1 m of this IR (measure_ir's ``speech_transfer``); an uploaded file of
    # unknown scale has no gains
    speech_transfer: Optional[dict] = None


class ImpulseResponseListResponse(BaseModel):
    """Response containing list of available IRs"""
    impulse_responses: list[ImpulseResponseMetadata]


# ============================================================================
# Model version impact
# ============================================================================

class ModelVersionTolerance(BaseModel):
    """Changes at or below these thresholds do not invalidate results."""
    distance_m: float = Field(..., ge=0, le=MODEL_VERSION_TOLERANCE_MAX_DISTANCE_M)
    angle_deg: float = Field(..., ge=0, le=MODEL_VERSION_TOLERANCE_MAX_ANGLE_DEG)
    area_ratio: float = Field(..., ge=0, le=MODEL_VERSION_TOLERANCE_MAX_AREA_RATIO)


class ModelVersionRegion(BaseModel):
    """Acoustic region: whole model, or object ids (any alias) plus layer names."""
    whole_model: bool = False
    ids: list[str] = Field(default_factory=list, max_length=MODEL_REQUEST_MAX_REGION_IDS)
    layers: list[str] = Field(default_factory=list, max_length=MODEL_REQUEST_MAX_REGION_LAYERS)


class ModelVersionPlacementPoint(BaseModel):
    """A listener or free sound position checked against the new geometry."""
    id: str
    position: list[float]


class ModelVersionObjectChange(BaseModel):
    over_tolerance: bool
    kind: str  # "moved" | "rotated" | "scaled" | "reshaped"
    moved_m: float
    extent_change_m: float
    area_change_ratio: float
    scale: Optional[float] = None
    rotation_deg: float


class ModelVersionPlacement(BaseModel):
    id: str
    status: str  # "outside" | "inside_object"
    object_name: Optional[str] = None
    object_key: Optional[str] = None


class ModelRevisionImpactRequest(BaseModel):
    """``POST /api/projects/{project_id}/model/impact``: what changed from one stored revision to another."""
    from_revision: int = Field(..., ge=1, le=MODEL_REVISION_MAX)
    to_revision: int = Field(..., ge=1, le=MODEL_REVISION_MAX)
    tolerance: ModelVersionTolerance
    region: Optional[ModelVersionRegion] = Field(None, description="Null: the whole model")
    points: list[ModelVersionPlacementPoint] = Field(default_factory=list, max_length=MODEL_REQUEST_MAX_POINTS)


class ModelRevisionObjectImpact(BaseModel):
    """``previous_*`` are null when the name or the layer stayed the same."""
    key: str
    name: str
    layer: Optional[str] = None
    status: str  # "changed" | "added" | "removed" | "below_tolerance"
    in_region: bool
    change: Optional[ModelVersionObjectChange] = None
    previous_name: Optional[str]
    previous_layer: Optional[str]


class ModelRevisionRegionTotals(BaseModel):
    object_count: int
    area_m2: Optional[float] = Field(..., description="Null for a revision whose geometry was deleted")
    bounding_volume_m3: float


class ModelRevisionRegionImpact(BaseModel):
    before: ModelRevisionRegionTotals
    after: ModelRevisionRegionTotals


class ModelRevisionImpactResponse(BaseModel):
    from_revision: int
    to_revision: int
    measured: bool = Field(..., description="False when a geometry was deleted: changes are listed, not measured")
    tolerance: ModelVersionTolerance
    counts: dict[str, int]
    region_counts: dict[str, int]
    objects: list[ModelRevisionObjectImpact]
    region: ModelRevisionRegionImpact
    placements: Optional[list[ModelVersionPlacement]] = Field(
        ..., description="Null: not checked, the newer revision's geometry was deleted")


# ============================================================================
# Soundscape Data Persistence Schemas
# ============================================================================

class SoundscapeGlobalSettings(BaseModel):
    """Global generation settings for a soundscape session"""
    duration: float = 5.0
    steps: int = 25
    negative_prompt: str = ""
    audio_model: str = "tangoflux"
    tts_model: str = DEFAULT_TTS_MODEL
    # "Orchestrate sounds following the scenario" toggle (parallel orchestrate at
    # generation time) — persisted so the preference survives refresh.
    orchestrate_sounds_enabled: bool = False
    # Scene listening gain on the master bus, dB (None = 0 dB: a scene saved before levels were dB(A)).
    listening_gain_db: Optional[float] = None


class SourceDirectivityRef(BaseModel):
    """Directivity + orientation of one sound source.

    ``id`` is an analytical preset ("omni", "cardioid", ...), a measured preset
    ("preset_<name>") or a library entry ("dir_<hex>"). Angles are radians in the
    listener convention: yaw=0 faces -Y, +yaw turns toward -X, +pitch tilts up (+Z),
    roll turns about the forward axis (utils/orientation.py).
    """
    id: str = DIRECTIVITY_OMNI_ID
    yaw: float = 0.0
    pitch: float = 0.0
    roll: float = 0.0

    @property
    def is_omni(self) -> bool:
        return not self.id or self.id == DIRECTIVITY_OMNI_ID


class SourceReceiverPair(BaseModel):
    """One source → receiver pair of a simulation request (``source_receiver_pairs``)."""
    source_id: str
    source_position: list[float] = Field(min_length=3, max_length=3)
    receiver_id: str
    receiver_position: list[float] = Field(min_length=3, max_length=3)
    source_directivity: Optional[SourceDirectivityRef] = None
    # A grid listener's point (GRID_HEATMAP_RECEIVER_KIND): a compas_acoustics ray-tracing run maps it
    # (services/grid_heatmap_service.py) and renders its IRs on demand instead of with the run.
    receiver_kind: Optional[Literal["grid"]] = None
    grid_id: Optional[str] = None
    point_index: Optional[int] = Field(default=None, ge=0)


class GridPointIRRequest(BaseModel):
    """POST /api/pyroomacoustics/grid-point-ir: render the IRs of one grid point of a finished run."""
    simulation_id: str
    grid_id: str
    point_index: int = Field(ge=0)


class GridPointIRResponse(BaseModel):
    """The point's IRs already rendered (``cached``), or the job rendering them."""
    cached: bool
    ir_files: list[str] = Field(default_factory=list)
    paths: Optional[dict] = None  # the point's own sound paths (when cached; the job's result has them otherwise)
    job_id: Optional[str] = None
    position: Optional[int] = None
    total: Optional[int] = None


class DirectivityRecord(BaseModel):
    """A directivity the client can assign: built-in preset or library / shared entry."""
    id: str
    name: str
    kind: Literal["analytical", "measured"]
    origin: Literal["builtin", "library", "shared"] = "library"
    p: Optional[float] = None               # analytical: CardioidFamily parameter
    format: Optional[str] = None            # measured: "sofa" | "bras_csv"
    source_label: Optional[str] = None      # measured: label inside the file (SOFA sources)
    fs: Optional[int] = None
    n_points: Optional[int] = None
    taps: Optional[int] = None
    fit_residual: Optional[list[float]] = None  # per band, relative RMS of the first-order fit
    available: bool = True                  # False while a measured preset is still being built
    created_at: str = ""
    updated_at: str = ""


class DirectivityInspectResult(BaseModel):
    """Quick look at an uploaded file before the import job runs."""
    format: str
    sofa_sources: list[str] = []
    fs: Optional[float] = None
    n_points: Optional[int] = None
    warning: Optional[str] = None


class DirectivityRenameInput(BaseModel):
    name: str = Field(..., min_length=1, max_length=DIRECTIVITY_NAME_MAX_LEN)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Name is required")
        return v


class SoundscapeSoundConfig(BaseModel):
    """Serializable sound configuration (one card)"""
    index: int
    # Stable card identity — generated-state is matched by this, never by index.
    config_id: Optional[str] = None
    prompt: str = ""
    type: Optional[str] = None  # CardType: "text-to-audio", "upload", "library"
    duration: float = 5.0
    display_name: Optional[str] = None
    # Level in dB(A) at 1 m (a global room tone: in the room); None in a scene saved before it.
    level_dba: Optional[float] = None
    dbfs: Optional[float] = None  # legacy level, dBFS = level_dba - SPL_AT_0_DBFS, still written for older builds
    interval_seconds: Optional[float] = None
    entity_index: Optional[int] = None
    entity_node_id: Optional[str] = None  # read from older saves only; an object id
    seed_copies: int = 1
    steps: int = 25
    parent_usage_original_index: Optional[int] = None
    # Orchestration metadata (parametric trigger links between sounds), persisted so the
    # parametric schedule can be reconstructed/re-baked/edited after load.
    orchestrate_meta: Optional[dict] = None
    # Multi-entity support (new format)
    entity_indices: Optional[list[int]] = None
    entity_node_ids: Optional[list[str]] = None
    # Linked objects by the model's object id, aligned with entity_indices; per-entity name and layer for display.
    entity_meta: Optional[list[dict]] = None
    # Sound category from foley/scenario analysis (e.g. "background", "sound_event", "speech")
    category: Optional[str] = None
    # Background card plays as a global (non-spatial) bed; None = default (on).
    global_playback: Optional[bool] = None
    # Short one-shot (LLM label): generated at auto length + trimmed; None = sustained.
    one_shot: Optional[bool] = None
    # Scenario pipeline reference (scenarioId + foley/speech ids + raw entry fields),
    # persisted so orchestration can be re-run from edited cards after refresh.
    scenario_source: Optional[dict] = None
    # TTS voice of a speech card (Gemini prebuilt voice); None = default voice.
    voice_name: Optional[str] = None
    # TTS delivery style of a speech card ("whispering"); None = neutral.
    voice_style: Optional[str] = None
    # Explicit-position sound that must stay where authored (the deterministic
    # Home Sample at SANDBOX_SAMPLE_SPHERE_POSITION). Persisted so the pin
    # survives a refresh/save-load without inferring it from the card type.
    pinned: bool = False
    # Manual [x, y, z] override for a pending (not-yet-generated) non-entity
    # sphere. Persisted so a pending sphere keeps its authored position after a
    # refresh/save-load instead of falling back to camera-front spiral placement.
    position: Optional[list[float]] = None
    # Source directivity + orientation (None = omnidirectional); copied onto the
    # generated events of this card.
    directivity: Optional[SourceDirectivityRef] = None
    # Sound group of the card inside its scene (an id of the scene card's `sceneGroups`); None = the Shared group.
    scene_group_id: Optional[str] = None


class SoundscapeSoundEvent(BaseModel):
    """Serializable sound event (generated/uploaded sound placed in 3D)"""
    id: str
    audio_filename: str  # filename only, not full URL
    position: list[float]  # [x, y, z]
    display_name: Optional[str] = None
    prompt: Optional[str] = None
    prompt_index: Optional[int] = None
    # Stable identity of the owning config — must survive save/load.
    config_id: Optional[str] = None
    # Level and the user's fader level, dB(A) at 1 m; None in a scene saved before them.
    level_dba: Optional[float] = None
    current_level_dba: Optional[float] = None
    # Legacy levels, dBFS = dB(A) - SPL_AT_0_DBFS, still written so an older build plays the scene.
    volume_dbfs: Optional[float] = None
    current_volume_dbfs: Optional[float] = None
    # Measured level profile of the audio file (POST /api/sounds/level-profiles).
    level_profile: Optional[SoundLevelProfile] = None
    interval_seconds: Optional[float] = None
    current_interval_seconds: Optional[float] = None
    is_uploaded: bool = False
    entity_index: Optional[int] = None
    entity_node_id: Optional[str] = None  # read from older saves only; an object id
    # Per-track timeline scheduling, persisted so the timeline restores the same
    # mode/positions instead of falling back to interval mode.
    scheduling_mode: Optional[str] = None  # "interval" | "timestamps"
    timestamps: Optional[list[float]] = None  # explicit start times (seconds) for timestamps mode
    # Multi-entity support
    entity_indices: Optional[list[int]] = None
    # Sound category from foley/scenario analysis (e.g. "background", "sound_event", "speech")
    category: Optional[str] = None
    # 0-based copy index for multi-variant sounds (distinguishes variants of the same prompt)
    copy_index: Optional[int] = None
    # Explicit-position sound that must stay where authored (Home sandbox Sample
    # pinned at the origin — the sphere manager otherwise relocates [0,0,0]).
    pinned: bool = False
    # Foley FX chain authored in the sound editor (opaque JSON).
    fx: Optional[dict] = None
    fx_audio_filename: Optional[str] = None
    fx_enabled: bool = False
    # Generation inputs of this variant (opaque JSON signature string), loaded
    # into the card's settings editor when the variant is selected.
    generated_signature: Optional[str] = None
    # Source directivity + orientation (None = omnidirectional), shared by the
    # variants of one prompt like `position`.
    directivity: Optional[SourceDirectivityRef] = None
    # [dx, dy, dz] added to `position` for the simulation only: a sound linked to an object stays on its surface
    # while the geometry check moved the simulated source off it. None = simulated where it sits.
    simulation_offset: Optional[list[float]] = None

    @field_validator("timestamps", mode="before")
    @classmethod
    def _coerce_timestamps(cls, v):
        """Tolerate legacy/`MM:SS` timestamp strings so an old payload cannot 422.

        The client normalizes to numbers, but an older browser's persisted state
        or a legacy saved file may still carry `"00:05"`-style values.
        """
        if v is None or not isinstance(v, list):
            return v
        out: list[float] = []
        for item in v:
            if isinstance(item, bool):
                continue
            if isinstance(item, (int, float)):
                out.append(float(item))
                continue
            s = str(item).strip()
            if not s:
                continue
            if ":" in s:
                mm, _, ss = s.partition(":")
                try:
                    out.append(float(mm) * 60 + float(ss or 0))
                except ValueError:
                    continue
            else:
                try:
                    out.append(float(s))
                except ValueError:
                    continue
        return out


class SoundscapeReceiver(BaseModel):
    """Serializable receiver position"""
    id: str
    name: str
    position: list[float]  # [x, y, z]
    type: Optional[str] = None
    yaw: Optional[float] = None
    pitch: Optional[float] = None
    roll: Optional[float] = None
    orientation_saved: Optional[bool] = None
    focal_length: Optional[float] = None  # saved first-person zoom (camera focal length, mm)
    hidden_for_simulation: bool = False


class SoundscapeGridListener(BaseModel):
    """Serializable grid listener configuration"""
    id: str
    name: str
    xSpacing: float
    ySpacing: float
    zOffset: float
    showListeners: bool = True
    hiddenForSimulation: bool = False
    selectedObjectIds: list[str] = []
    boundingBox: Optional[dict[str, list[float]]] = None  # {min: [x,y,z], max: [x,y,z]}
    points: list[list[float]] = []
    placementMode: Optional[str] = None  # "objects" | "area"
    drawnArea: Optional[dict[str, Any]] = None  # frontend DrawnArea polygon (placementMode "area")
    # saved first-person view per point index: {yaw, pitch, roll (rad), focalLength?}
    pointOrientations: Optional[dict[str, dict[str, float]]] = None


class SoundscapeIRMetadata(BaseModel):
    """Serializable impulse response metadata for persistence"""
    id: str
    url: str = ""  # Original URL (rewritten on restore)
    filename: str  # Filename only, used for persistent copy
    name: str
    format: str  # "mono", "binaural", "foa", "soa", "toa"
    channels: int
    original_channels: int
    sample_rate: int
    duration: float
    file_size: int
    normalization_convention: Optional[str] = None
    channel_ordering: Optional[str] = None
    peak_amplitude: Optional[float] = None
    acoustic_parameters: Optional[dict] = None
    acoustic_parameters_bands: Optional[dict] = None
    speech_transfer: Optional[dict] = None


class SoundscapeSimulationSettings(BaseModel):
    """Serializable simulation settings (pyroomacoustics; the optional fields are PFFDTD's)"""
    max_order: int = 3
    ray_tracing: bool = False
    air_absorption: bool = True
    n_rays: int = 10000
    parallel: bool = PYROOMACOUSTICS_DEFAULT_PARALLEL
    simulation_mode: str = "foa"
    enable_grid: bool = False
    # compas_acoustics engine only (None = the engine's default)
    engine: Optional[str] = None
    diffraction: Optional[str] = None
    ambisonic_order: Optional[int] = None
    tail: Optional[str] = None
    n_slopes: Optional[int] = None
    ray_energy_threshold_db: Optional[float] = None
    seed: Optional[int] = None
    scattering_split: Optional[bool] = None
    air_temperature: Optional[float] = None
    air_humidity: Optional[float] = None
    excluded_edges: Optional[list[list[float]]] = None
    paths_diffraction: Optional[bool] = None
    paths_max_order: Optional[int] = Field(default=None, ge=0)
    # hybrid (wave + geometric) only; ppw / duration below are shared with PFFDTD
    crossover_mode: Optional[str] = None
    crossover_hz: Optional[float] = None
    crossover_factor: Optional[float] = None
    wave_fmax_cap: Optional[float] = None
    level_match: Optional[bool] = None
    parts: Optional[str] = None               # hybrid: "both" | "wave" | "rays" (the hybrid card)
    fmax: Optional[float] = None
    ppw: Optional[float] = None
    duration: Optional[float] = None
    record_animation: Optional[bool] = None
    animation_ms: Optional[float] = None
    field_plane_z: Optional[float] = None
    free_mode: Optional[str] = None            # "off" | "listener" | "source"
    free_grid_spacing: Optional[float] = None  # m
    precision: Optional[str] = None            # PFFDTD / hybrid wave part: "single" | "double"


class PffdtdFreeIRRequest(BaseModel):
    """A moved free listener / source of a free-positioning PFFDTD run (routers/pffdtd_free.py)."""
    simulation_id: str
    object_id: str                       # the moved receiver id / source position key (latest request wins)
    position: list[float] = Field(..., min_length=3, max_length=3)


class PffdtdFreeIRFile(BaseModel):
    fixed_id: str                        # the fixed source (free listener) or listener (free source)
    ir_file: str                         # GET /api/pffdtd/get-result-file/{simulation_id}/wav?ir_filename=
    acoustic_parameters: Optional[dict] = None        # single numbers of this IR (same analysis as the run's)
    acoustic_parameters_bands: Optional[dict] = None  # per octave band, nothing above the run's fmax
    speech_transfer: Optional[dict] = None            # noise-free MTF and band gains re 1 m, nothing above fmax


class PffdtdFreeIRResponse(BaseModel):
    point_index: int
    snapped_position: list[float]
    distance_m: float
    num_channels: int
    sample_rate: int
    duration_s: float
    irs: list[PffdtdFreeIRFile]
    render_ms: float = 0.0               # 0 when every WAV was cached


class SoundscapeAcousticSelection(BaseModel):
    """Acoustic region (Object Explorer selection): tree-node ids + resolved geometry."""
    node_ids: list[str] = []
    node_names: list[str] = []
    geometry_ids: list[str] = []
    is_whole_model: bool = False
    auto_detected: bool = False


class SoundscapeObjectVisibility(BaseModel):
    """Object Explorer hide / isolate / exclude view saved on a scene or simulation card."""
    hidden_ids: list[str] = []
    isolated_ids: list[str] = []
    excluded_ids: list[str] = []


class SoundscapeResonanceRoomBounds(BaseModel):
    min: list[float]
    max: list[float]


class SoundscapeResonanceRoom(BaseModel):
    """Per-card ShoeBox (Resonance) room: AABB + six face materials."""
    bounds: Optional[SoundscapeResonanceRoomBounds] = None
    materials: dict[str, str]


class SoundscapeSimulationConfig(BaseModel):
    """Serializable simulation configuration"""
    id: str
    display_name: str
    type: str  # "pyroomacoustics", "pffdtd", "hybrid", "resonance", "import-irs"
    state: str = "completed"
    simulation_instance_id: Optional[str] = None
    resonance_room: Optional[SoundscapeResonanceRoom] = None
    settings: Optional[SoundscapeSimulationSettings] = None
    speckle_material_assignments: Optional[dict[str, str]] = None
    speckle_layer_name: Optional[str] = None
    speckle_geometry_object_ids: Optional[list[str]] = None
    speckle_scattering_assignments: Optional[dict[str, float]] = None
    # Acoustic region this card was simulated with (detects later re-assignment)
    speckle_acoustic_selection: Optional[SoundscapeAcousticSelection] = None
    # Saved Object Explorer view, restored when the card is powered on
    saved_object_visibility: Optional[SoundscapeObjectVisibility] = None
    # Model revision the completed result was simulated on (outdated detection)
    simulated_revision: Optional[int] = None
    simulation_results: Optional[str] = None
    current_simulation_id: Optional[str] = None
    current_simulation_run_id: Optional[str] = None
    # PFFDTD: grid problems the run reported after voxelising (e.g. the model leaks)
    run_problems: Optional[list[dict]] = None
    # Hybrid: crossover of the finished run (results JSON `hybrid` block)
    hybrid_info: Optional[dict] = None
    imported_ir_ids: Optional[list[str]] = None
    source_receiver_ir_mapping: Optional[dict[str, dict[str, SoundscapeIRMetadata]]] = None
    receiver_positions: Optional[dict[str, list[float]]] = None  # receiverId -> [x, y, z]
    simulation_positions: Optional[dict] = None  # {sources, receivers, sound_to_pos_key}
    ir_gain_db: Optional[float] = None
    ir_gain: Optional[float] = None  # Linear peak-offset (-1..1) for import-irs gain
    ir_normalize_enabled: Optional[bool] = None
    material_assignments_enabled: Optional[bool] = None
    ir_import_mode: Optional[str] = None  # "single" | "per-pair"


def _check_absorption_coeffs(coeffs: list[float]) -> list[float]:
    for c in coeffs:
        if not CUSTOM_MATERIAL_COEFF_MIN <= c <= CUSTOM_MATERIAL_COEFF_MAX:
            raise ValueError(
                f"Absorption coefficients must be between {CUSTOM_MATERIAL_COEFF_MIN} "
                f"and {CUSTOM_MATERIAL_COEFF_MAX}"
            )
    return coeffs


class CustomMaterialInput(BaseModel):
    """Create / update payload of a user-defined acoustic material (one coeff per octave band)."""
    name: str = Field(..., min_length=1, max_length=CUSTOM_MATERIAL_NAME_MAX_LEN)
    description: str = Field("", max_length=CUSTOM_MATERIAL_DESCRIPTION_MAX_LEN)
    coeffs: list[float]

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Material name is required")
        return v

    @field_validator("coeffs")
    @classmethod
    def _check_coeffs(cls, v: list[float]) -> list[float]:
        if len(v) != len(CUSTOM_MATERIAL_CENTER_FREQS):
            raise ValueError(f"Expected {len(CUSTOM_MATERIAL_CENTER_FREQS)} band coefficients")
        return _check_absorption_coeffs(v)


class CustomMaterial(BaseModel):
    """A user-defined acoustic material — same shape as GET /api/pyroomacoustics/materials items."""
    id: str
    name: str
    description: str = ""
    coeffs: list[float]
    center_freqs: list[float] = list(CUSTOM_MATERIAL_CENTER_FREQS)
    absorption: float
    category: str = CUSTOM_MATERIAL_CATEGORY
    created_at: str = ""
    updated_at: str = ""


class CustomMaterialCoefficients(BaseModel):
    """Per-band absorption of one custom material, inlined into a simulation request."""
    coeffs: list[float]
    center_freqs: list[float] = list(CUSTOM_MATERIAL_CENTER_FREQS)

    @model_validator(mode="after")
    def _check_bands(self) -> "CustomMaterialCoefficients":
        if not self.coeffs or len(self.coeffs) != len(self.center_freqs):
            raise ValueError("coeffs and center_freqs must be non-empty and the same length")
        _check_absorption_coeffs(self.coeffs)
        return self


class SoundscapeData(BaseModel):
    """Full soundscape data package"""
    version: str = "1.0"
    # Project id and name; the server sets both when a project's scene is saved
    project_id: str
    model_name: str = ""
    # Model revision that was open at the save; None for a project without a model
    model_revision: Optional[int] = None
    created_at: str = ""  # ISO datetime
    global_settings: SoundscapeGlobalSettings = SoundscapeGlobalSettings()
    # Each list of items holds at most SCENE_SAVE_REFERENCES_MAX of them (checked before its items are built: one item
    # with defaults costs about a kilobyte, so a body of empty items must not make millions).
    sound_configs: list[SoundscapeSoundConfig] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)
    sound_events: list[SoundscapeSoundEvent] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)
    # Simulation persistence (all optional, backward-compatible)
    receivers: list[SoundscapeReceiver] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)
    grid_listeners: list[SoundscapeGridListener] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)
    selected_receiver_id: Optional[str] = None
    simulation_configs: list[SoundscapeSimulationConfig] = Field(default_factory=list,
                                                                 max_length=SCENE_SAVE_REFERENCES_MAX)
    active_simulation_index: Optional[int] = None
    # Live acoustic region of the model (survives refresh / re-open)
    acoustic_region: Optional[SoundscapeAcousticSelection] = None
    # Read-only snapshot of the owner's custom materials assigned in this soundscape,
    # so collaborators resolve names/colours and can re-run simulations.
    custom_materials: list[CustomMaterial] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)
    # Read-only snapshot of the library directivities assigned to sounds of this
    # soundscape (their balloons are copied into <model>/directivities/ on save).
    directivities: list[DirectivityRecord] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)
    # Analysis state persistence
    analysis_state: Optional[dict] = None
    # Resonance audio persistence
    resonance_audio_config: Optional[dict] = None
    # Per-iteration variant/entity links (keyed by f"{sound_id}-{iteration_index}")
    iteration_links: Optional[dict] = None
    # Per-clip DAW trim overrides {start, end} (0-1 of the source), keyed `${soundId}-${iterationIndex}`
    iteration_trims: Optional[dict] = None
    # Hand-set per-occurrence pitch / level {detuneCents, gainDb, seed}, keyed `${soundId}-${iterationIndex}`
    iteration_variations: Optional[dict] = None
    # Per-sound variation range ("off" | "subtle" | "strong"), keyed by sound id
    sound_variation_modes: Optional[dict] = None
    # Sound IDs currently muted in the DAW timeline
    muted_sounds: Optional[list[str]] = None
    # Legacy single soloed sound ID (read-only fallback; superseded by soloed_sounds)
    soloed_sound: Optional[str] = None
    # Variant sound IDs of every soloed DAW track (multi-solo)
    soloed_sounds: Optional[list[str]] = None
    # Sound groups muted / soloed in the DAW timeline and their level offset in dB, keyed "<scene_id>::<group_id>"
    muted_scene_groups: Optional[list[str]] = None
    soloed_scene_groups: Optional[list[str]] = None
    scene_group_volumes_db: Optional[dict[str, float]] = None
    # Solver-excluded iteration indices per sound ID (timing link unsatisfiable)
    excluded_iterations: Optional[dict] = None
    # Reason per excluded iteration, keyed f"{sound_id}-{iteration_index}"
    exclusion_reasons: Optional[dict] = None
    # Public share selection {sceneIds, simulationIds, listenerIds, links[]}
    # (frontend types/share.ts ShareConfig). Read by services/share_filter.py.
    share_config: Optional[dict] = None

    @model_validator(mode="before")
    @classmethod
    def _project_id_from_model_id(cls, data: Any) -> Any:
        """Read compat, the only one for this format: scenes and .sibproj files written before the rename name
        the project ``model_id``. A Speckle-era file also holds the Speckle project as ``project_id``, so
        ``model_id`` wins. Files on disk are not migrated; the next save writes ``project_id``."""
        if isinstance(data, dict) and "model_id" in data:
            data = {**{k: v for k, v in data.items() if k != "model_id"}, "project_id": data["model_id"]}
        return data


class SceneSaveRequest(BaseModel):
    """Body of PUT /api/projects/{project_id}/scene"""
    soundscape_data: SoundscapeData
    audio_urls: list[str] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)  # Audio files to copy
    ir_urls: list[str] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)  # IR files to copy
    analysis_ids: list[str] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)  # Analyses to keep
    scenario_ids: list[str] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)  # Scenarios to keep
    # Library directivities whose balloon files to copy
    directivity_ids: list[str] = Field(default_factory=list, max_length=SCENE_SAVE_REFERENCES_MAX)
    # The project's save_revision this scene is based on; 409 when another tab has saved since
    base_revision: int = Field(ge=0)


class SceneSaveResponse(BaseModel):
    save_revision: int
    audio_files_copied: int
    ir_files_copied: int
    # The space is full (services/media_quota.py): the scene JSON is saved, its new media are not copied into the
    # project, so they vanish with temp/ after 24 h unless room is made. The interface says so once.
    media_skipped: bool = False


class SceneLoadResponse(BaseModel):
    """The project's saved scene; ``soundscape_data`` is None when nothing has been saved yet."""
    soundscape_data: Optional[SoundscapeData]
    save_revision: int
    # The only place where a response holds the private space id: it is part of the media paths
    audio_base_url: str
    ir_base_url: str
    # Sounds whose file is gone; their names are emptied in soundscape_data
    missing_audio_filenames: list[str]


class ProjectStats(BaseModel):
    """What the saved scene of a project holds and the size of its files (the model not included)"""
    found: bool
    sound_configs: int
    sound_events: int
    receivers: int
    simulation_configs: int
    analysis_cards: int
    audio_files: int
    audio_size_bytes: int
    ir_files: int
    ir_size_bytes: int
    analysis_files: int
    simulation_result_files: int
    total_size_bytes: int
    created_at: Optional[str]
    last_modified: Optional[str]


class SendScenesRequest(BaseModel):
    """Copy sound scenes of the URL's project into another project of the same user"""
    target_project_id: str
    # analysis_state.configs indices of the usage cards to copy (frontend useSoundScenes usageIndex)
    usage_indices: list[int]
    # False: sounds are re-placed in front of the camera (positions belong to the source geometry)
    keep_positions: bool = False
    # save_revision of the source project that usage_indices refer to; 409 when another tab has saved since
    base_revision: int = Field(ge=0)


class SendScenesResponse(BaseModel):
    """Result of a scene send"""
    scenes_sent: int
    sounds_sent: int
    events_sent: int
    audio_files_copied: int
    missing_audio_filenames: list[str]


class PyroomacousticsGeometryMaterial(BaseModel):
    """Material assignment for a face group.

    Faces whose group has no material entry are skipped (not built as walls),
    per the Grasshopper direct-geometry contract.
    """
    absorption: float = Field(default=PYROOMACOUSTICS_DEFAULT_ABSORPTION, ge=0.0, le=1.0)
    scattering: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    name: Optional[str] = Field(
        default=None,
        description=(
            "Material id from GET /api/pyroomacoustics/materials (e.g. 'rough_concrete'). "
            "When present, per-band absorption coefficients from the material database "
            "are used instead of the scalar `absorption`."
        ),
    )


class PyroomacousticsGeometrySettings(BaseModel):
    """Simulation settings for the direct-geometry (Grasshopper) endpoint."""
    max_order: int = PYROOMACOUSTICS_DEFAULT_MAX_ORDER
    ray_tracing: bool = PYROOMACOUSTICS_DEFAULT_RAY_TRACING
    air_absorption: bool = PYROOMACOUSTICS_DEFAULT_AIR_ABSORPTION
    n_rays: int = PYROOMACOUSTICS_RAY_TRACING_N_RAYS
    # Emitter rooms in parallel processes (PYROOMACOUSTICS_MAX_PROCESSES); False = one process
    parallel: bool = PYROOMACOUSTICS_DEFAULT_PARALLEL
    simulation_mode: Literal["mono", "foa", "hoa"] = PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE
    sound_speed: float = DEFAULT_SPEED_OF_SOUND
    rir_duration: float = PYROOMACOUSTICS_DEFAULT_RIR_DURATION
    # Engine (config.constants.ACOUSTICS_ENGINES) and its compas_acoustics-only settings
    engine: str = ACOUSTICS_ENGINE_DEFAULT
    diffraction: Literal["off", "udfa", "btms"] = CA_DIFFRACTION_DEFAULT
    ambisonic_order: Optional[int] = None   # "hoa": 2 or 3
    air_temperature: Optional[float] = None  # deg C; default: from sound_speed
    air_humidity: float = CA_AIR_HUMIDITY_DEFAULT
    tail: str = "auto"                       # ambisonic late field (config.constants.CA_TAILS)
    n_slopes: int = 1
    ray_energy_threshold_db: float = CA_RAY_ENERGY_THRESHOLD_DB_DEFAULT  # ray ends this many dB below its start
    seed: int = 42
    scattering_split: bool = False
    excluded_edges: list[list[float]] = Field(default_factory=list)  # [[x1,y1,z1,x2,y2,z2], ...]
    paths_diffraction: bool = False  # also store the diffracted paths with the run's image-source paths
    paths_max_order: Optional[int] = Field(default=None, ge=0)  # stored paths' last order; None = ACOUSTIC_PATHS_MAX_ORDER


class PyroomacousticsGeometrySource(BaseModel):
    """A sound source position in the direct-geometry payload."""
    id: str
    position: list[float] = Field(min_length=3, max_length=3)


class PyroomacousticsGeometryReceiver(BaseModel):
    """A receiver position in the direct-geometry payload."""
    id: str
    position: list[float] = Field(min_length=3, max_length=3)


class MeshPrepSettings(BaseModel):
    """User-tunable simulation mesh preparation (Advanced settings > Acoustics).

    Unknown keys are ignored (pydantic default ``extra="ignore"``), so payloads
    and saved settings carrying the removed ``drop_unreached_faces`` still load.
    """
    weld_tolerance_mm: float = Field(
        default=SIM_MESH_WELD_TOLERANCE_MM_DEFAULT, ge=0.0, le=SIM_MESH_WELD_TOLERANCE_MM_MAX
    )
    merge_coplanar: bool = SIM_MESH_MERGE_COPLANAR_DEFAULT
    coplanar_angle_deg: float = Field(
        default=SIM_MESH_COPLANAR_ANGLE_DEG_DEFAULT, gt=0.0, le=SIM_MESH_COPLANAR_ANGLE_DEG_MAX
    )
    coplanar_distance_mm: float = Field(
        default=SIM_MESH_COPLANAR_DISTANCE_MM_DEFAULT, gt=0.0, le=SIM_MESH_COPLANAR_DISTANCE_MM_MAX
    )
    detect_two_sided: bool = SIM_MESH_DETECT_TWO_SIDED_DEFAULT
    visibility_quality: Literal["fast", "standard", "thorough"] = SIM_MESH_VISIBILITY_QUALITY_DEFAULT

    @classmethod
    def from_form(cls, raw: Optional[str]) -> "MeshPrepSettings":
        """Parse the ``mesh_settings`` JSON form field (missing/empty -> defaults)."""
        import json
        if not raw:
            return cls()
        return cls.model_validate(json.loads(raw))


class PyroomacousticsGeometryRequest(BaseModel):
    """Direct-geometry simulation payload (no Speckle involved).

    - vertices: [[x, y, z], ...] in the declared `units`.
    - faces: triangulated [[i, j, k], ...] referencing `vertices`.
    - face_groups: face-group id → list of face indices into `faces`.
      Faces not referenced by any group are skipped (no material).
    - materials: face-group id → absorption/scattering. Groups present in
      `face_groups` but missing from `materials` are skipped.
    """
    vertices: list[list[float]] = Field(min_length=3)
    faces: list[list[int]] = Field(min_length=1)
    face_groups: dict[str, list[int]] = Field(default_factory=dict)
    materials: dict[str, PyroomacousticsGeometryMaterial] = Field(default_factory=dict)
    units: Literal["m", "mm", "cm", "ft"] = "m"
    mesh_settings: Optional[MeshPrepSettings] = None
    sources: list[PyroomacousticsGeometrySource] = Field(min_length=1)
    receivers: list[PyroomacousticsGeometryReceiver] = Field(min_length=1)
    settings: PyroomacousticsGeometrySettings = Field(default_factory=PyroomacousticsGeometrySettings)
    simulation_name: str = "grasshopper_simulation"


class ShareLinkResponse(BaseModel):
    """Owner view of a project's public share link (None = not shared)."""
    share_id: Optional[str] = None
    created_at: Optional[str] = None


class SharedProject(BaseModel):
    """What a visitor learns about the project behind a link. ``model_revision`` is the head; None: no model."""
    project_id: str
    name: str
    model_revision: Optional[int]


class PublicShareResponse(BaseModel):
    """Filtered soundscape served to anonymous `/share/<share_id>` viewers.

    `soundscape_data` keeps only the shared scenes / simulations / listeners.
    Media base URLs point at the share-scoped public routes, never at
    `/project-files/<space>/...`.
    """
    project: SharedProject
    soundscape_data: SoundscapeData
    audio_base_url: str
    ir_base_url: str
    share_config: dict


# ── LLM Analysis Output Schemas ───────────────────────────────────────────────

class ScenarioEvent(BaseModel):
    timestamp: str
    description: str


class Scenario(BaseModel):
    title: str
    duration: str
    # Total number of people — given by the request or inferred by the scenarist
    # from the prompt / image ("2 people and 3 children" -> 5).
    peopleCount: int
    # Who they are, e.g. "2 adults, 3 children" ("" when nobody is present).
    peopleDescription: str = ""
    # False when the prompt asks for no voices or nobody would talk: the
    # speech agent is then skipped.
    hasSpeech: bool = True
    # [width, depth, height] in metres when the prompt / image states or implies
    # the room size; [] otherwise. Only used when no 3D model gives the extents.
    roomDimensions: list[float] = []
    likeliness: int
    events: list[ScenarioEvent]

class ScenarioResponse(BaseModel):
    scenarios: list[Scenario]
    found: bool = False


class FoleyRecurrence(BaseModel):
    """An ongoing activity's rhythm (expanded into occurrences by utils/recurrence.py)."""
    perMinute: float                 # typical occurrences per minute
    regularity: str = "irregular"    # "steady" (walking) | "irregular" (page turns, sips)
    # "MM:SS", or the sound that starts it: "after(<id>#<k>)" / "overlap(<id>#<k>)".
    start: str = "00:00"
    end: str = ""                    # "MM:SS"; "" = until the scene ends
    # Filled by code: end-to-start gap (s) before occurrences 2..n.
    gaps: list[float] = []
    # Filled by code: an irregular activity's first occurrence lags its start / cause by this (s).
    firstDelay: float = 0.0


class FoleySoundEvent(BaseModel):
    """A single deduplicated foley sound type extracted from a scenario."""
    id: str                      # snake_case identifier, e.g. sound_01
    soundName: str
    description: str
    category: str = "sound event"  # "background sound" | "sound event"
    # Background beds only: True when the bed comes from a place / direction
    # (window, wall, vent…) — the frontend then plays it as a positioned source
    # (Global toggle off) instead of a non-spatial global bed.
    spatial: bool = False
    # Short discrete one-shot (impact, knock, door slam, page turn): its length is
    # left to the generator (ElevenLabs auto duration; SA3/TangoFlux trim silence)
    # instead of forcing `duration`, which only pads the clip with silence.
    oneShot: bool = False
    duration: str = ""           # MM:SS duration of a single sound occurrence
    timestamps: list[str]        # starting positions in MM:SS format
    objectsInvolved: list[str]   # hex IDs chronologically ordered
    position: list[float] = []   # [x,y,z]; empty when objectsInvolved is populated
    # Background bed along an opening wider than FOLEY_WIDE_OPENING_M: 2-4 [x,y,z] points along it.
    # Code splits the entry into one positioned entry per point (utils/foley_points.py).
    points: list[list[float]] = []
    # Number of distinct audio variants worth generating for this sound type,
    # estimated from how often it recurs (1-5). 1 = a single occurrence or an
    # always-identical sound; higher for frequently repeated actions so the
    # timeline can rotate between copies instead of retriggering one clip.
    # Clamped to 1..MAX_SEED_COPIES by code (utils/recurrence.clamp_copy_count).
    copyCount: int = 1
    # Set for an ongoing activity (reading, typing, sipping…): its occurrences are
    # spread by code and chained in the orchestrate trigger. None = one-off sound.
    recurrence: FoleyRecurrence | None = None
    # Level in dB(A) at 1 m from the source, from the prompt's reference ladder. Required (no
    # default) so the structured output forces the agent to answer, like FoleyCrowdChoice.prompt.
    # Foley results are read back as dicts: one saved before levels has none and gets its category
    # default (llm_service._entry_level_dba), which also clamps it to the category band.
    levelDbA: float


class FoleyCrowdChoice(BaseModel):
    """Crowd voices for people present but not talking (foley rule 15).

    The field is required (no default) so the structured-output schema forces the
    LLM to answer: with an optional field Gemini often returned an empty choice.
    """
    prompt: str        # Text-to-Audio prompt of the indistinct voices (generated, never a catalogue sound)


class FoleyOutput(BaseModel):
    """Flat list of deduplicated sound types from the foley agent."""
    sounds: list[FoleySoundEvent]
    # The frontend adds it as a background card only when more people are present than speak.
    # Required, not Optional: an optional field lets the LLM answer "crowd": null, which
    # silently dropped the agent's prompt (the bed then fell back to a generic one).
    crowd: FoleyCrowdChoice


# ── Shared beds (the Shared group of a scene split into zones) ─────────────────

class SharedBedProposal(BaseModel):
    """One global background bed as the shared-beds agent proposes it (structured LLM output)."""
    id: str
    soundName: str
    description: str             # Text-to-Audio prompt of a seamless looping texture
    duration: str = ""           # MM:SS of one loop
    levelDbA: float              # dB(A) at 1 m (in the room for a diffuse bed); clamped to the background band by code


class SharedBedsOutput(BaseModel):
    beds: list[SharedBedProposal]


class SharedBed(FoleySoundEvent):
    """A shared bed shaped like a foley background entry with its level (no orchestration runs on it)."""


class SharedBedsResult(BaseModel):
    """Job result of POST /api/shared-beds (``kind`` = "shared_beds")."""
    kind: Literal["shared_beds"] = "shared_beds"
    beds: list[SharedBed] = []


# ── Speech Agent Schemas ───────────────────────────────────────────────────────

class SpeechEntry(BaseModel):
    """A single character's spoken lines extracted from a scenario."""
    id: str                  # snake_case identifier, e.g. speech_01
    timestamps: list[str]    # starting positions in MM:SS format
    character: str
    # "female" | "male": the person's gender. Required so the agent states it; code
    # then swaps a name whose voice has the other gender (utils/speech_characters.py).
    gender: str
    script: str              # "CharacterName: line1; line2"
    position: list[float] = []  # [x,y,z] mouth-height position within the room
    # Sustained delivery of the whole block ("whispering", "shouting across the room");
    # empty = neutral. Sent to TTS as speech_metadata.style; its vocal effort sets the level.
    style: str = ""


class SpeechOutput(BaseModel):
    """Output of the speech scripting agent."""
    speeches: list[SpeechEntry]


# ── Orchestrate Agent Schemas ──────────────────────────────────────────────────

class OrchestrateTrigger(BaseModel):
    type: str        # "absolute" | "param" | "mixed"
    expression: list[str]
    delay: list[float] = [0.0]


class OrchestrateEntry(BaseModel):
    """A single entry in the final parametric audio playlist."""
    id: str
    soundName: str
    description: str
    category: str    # "background sound" | "sound event" | "speech"
    spatial: bool = False  # passed through from the foley entry (see FoleySoundEvent.spatial)
    oneShot: bool = False  # passed through from the foley entry (see FoleySoundEvent.oneShot)
    duration: str    # MM:SS; empty string for speech
    trigger: OrchestrateTrigger
    timestamps: list[str] = []   # starting positions in MM:SS (passed through from foley/speech)
    character: str = ""          # TTS voice label for speech entries; empty for foley
    style: str = ""              # speech delivery style (SpeechEntry.style); empty for foley
    objectsInvolved: list[str]
    position: list[float]   # [x, y, z]; empty when objectsInvolved is populated
    variants: list[int]
    # Level filled by code, never by the orchestrate LLM: "62 dB(A)", dB(A) at 1 m from the
    # source (llm_service._entry_level_dba). An older result holds "-18 dBFS" (frontend parseLevelDbA).
    spl: str
    # Speech only: vocal effort of its style (a SPEECH_EFFORT_LEVELS_DBA key or "normal"); the
    # frontend raises "normal" / "raised" talk over background noise (Lombard). Empty for foley.
    effort: str = ""
    # Ongoing activity: its trigger is a code-built chain (see utils/recurrence.py);
    # carried so a re-orchestration keeps the rhythm.
    recurrence: FoleyRecurrence | None = None


class OrchestrateOutput(BaseModel):
    """Final parametric playlist compiled by the orchestrate agent."""
    playlist: list[OrchestrateEntry]


class OrchestrateLLMEntry(BaseModel):
    """Fields the orchestrate LLM is responsible for: timeline dynamics.

    All descriptive fields (soundName, description, category, duration,
    objectsInvolved, position) and the level (spl) are merged in afterwards from
    the foley/speech inputs by code — the LLM only reasons about triggers and variants.
    """
    id: str                      # base id from foley/speech input (e.g. sound_01)
    trigger: OrchestrateTrigger
    variants: list[int]


class OrchestrateLLMOutput(BaseModel):
    """Reduced orchestrate-agent LLM response (dynamics only)."""
    playlist: list[OrchestrateLLMEntry]


# ── Scene edit chat (routers/scene_edit.py) ───────────────────────────────────
# Mirrored in frontend/src/types/sceneEdit.ts.

SceneEditOpName = Literal[
    # mix
    "set_level", "mute", "unmute", "solo", "unsolo", "set_loopable", "trim",
    # timing
    "set_times", "shift", "set_density", "remove_occurrences", "set_scene_duration",
    # space
    "move", "set_directivity",
    # content
    "add_sound", "remove", "change_sound", "regenerate", "set_variants",
    # speech
    "add_speaker", "edit_lines", "change_voice", "set_style",
    # scene
    "rename_scene",
]


class SceneEditOp(BaseModel):
    """One edit operation of a scene-edit plan.

    Flat on purpose (one object, ``op`` + the fields that op uses) — the LLM
    structured-output path does not handle discriminated unions. Fields an op
    does not use keep their defaults. Sound cards are addressed by snapshot
    refs ("S1"), sounds added earlier in the same plan by their ``new_ref``
    ("N1"), analysis objects by "O1" refs.

    ``position`` is required in the JSON schema (the key, not a value): left optional,
    Gemini skipped it on add_sound / add_speaker and every new sound was dropped.
    """
    model_config = ConfigDict(json_schema_extra=lambda schema: schema["required"].append("position"))

    op: SceneEditOpName
    targets: list[str] = []          # sound refs the op applies to
    new_ref: str = ""                # add_sound / add_speaker: ref later ops may use
    db: float | None = None          # set_level / set_style / add_speaker: absolute level, dB(A) at 1 m
    delta_db: float | None = None    # set_level: relative change (dB)
    on: bool | None = None           # set_loopable
    start: float | None = None       # trim: kept start, fraction 0-1
    end: float | None = None         # trim: kept end, fraction 0-1
    times_s: list[float] = []        # set_times / remove_occurrences / add_*: seconds from scene start
    delta_s: float | None = None     # shift
    count: int | None = None         # set_density (occurrences) / set_variants (copies)
    interval_s: float | None = None  # set_density
    seconds: float | None = None     # set_scene_duration
    position: list[float] = Field(   # move / add_*: [x, y, z] (m) chosen by the agent
        default=[],
        description="[x, y, z] in metres; required for add_sound, add_speaker and move, [] otherwise",
    )
    preset: str = ""                 # set_directivity: preset id from the snapshot
    yaw_deg: float | None = None     # set_directivity
    name: str = ""                   # add_sound: short sound name
    prompt: str = ""                 # add_sound / change_sound: text-to-audio prompt
    category: str = ""               # add_sound: "sound event" | "background sound"
    duration_s: float | None = None  # add_sound / change_sound: clip length
    character: str = ""              # add_speaker / change_voice: TTS character name
    lines: list[str] = []            # add_speaker / edit_lines: one entry per spoken line
    style: str = ""                  # add_speaker / set_style: TTS delivery style ("" = neutral)
    title: str = ""                  # rename_scene


class SceneEditPlan(BaseModel):
    """Edit-agent output: the ops to apply plus a reply for the chat.

    ``ops`` comes first so the model writes the changes before describing them:
    with the reply first it announced edits (a second speaker) it then never emitted.
    """
    ops: list[SceneEditOp] = []
    reply: str


class SceneEditSnapshotCard(BaseModel):
    """A sound card of the scene as the edit agent sees it."""
    ref: str
    kind: Literal["foley", "speech"]
    name: str
    category: str = ""
    prompt: str = ""
    lines: list[str] = []
    character: str = ""
    style: str = ""                  # speech delivery style
    times_s: list[float] = []
    level_db: float | None = None    # dB(A) at 1 m (a room tone without origin: in the room)
    muted: bool = False
    soloed: bool = False
    loopable: bool = False
    variants: int = 1
    duration_s: float | None = None
    position: list[float] = []
    anchors: list[str] = []          # object refs
    directivity: str = ""
    generated: bool = True


class SceneEditSnapshotObject(BaseModel):
    """A model-analysis object group the agent may anchor sounds to."""
    ref: str
    name: str
    description: str = ""
    center: list[float] = []
    extent: list[float] = []


class SceneEditSnapshot(BaseModel):
    """Compact scene state built by the frontend (utils/sceneEditSnapshot.ts)."""
    title: str = ""
    prompt: str = ""
    scenario: str = ""               # scenario narrative (events with timestamps)
    duration_s: float
    people: str = ""
    language: str = ""
    room: dict | None = None         # {"min": [x,y,z], "max": [x,y,z]}
    space_title: str = ""
    cards: list[SceneEditSnapshotCard] = []
    objects: list[SceneEditSnapshotObject] = []
    directivity_presets: list[str] = []


class SceneEditHistoryMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str


class SceneEditRequest(BaseModel):
    instruction: str
    snapshot: SceneEditSnapshot
    history: list[SceneEditHistoryMessage] = []
    llm_model: str = DEFAULT_LLM_MODEL


class SceneEditResult(BaseModel):
    """Job result of POST /api/scene-edit (``kind`` = "scene_edit")."""
    kind: Literal["scene_edit"] = "scene_edit"
    reply: str
    ops: list[SceneEditOp] = []
    warnings: list[str] = []


# ── Scenarist / Foley request schemas ─────────────────────────────────────────

class SceneScopeArea(BaseModel):
    """A drawn area: world XY outline (Speckle Z-up metres) and the height range of its storey."""
    polygon: list[list[float]] = Field(min_length=3, max_length=SCENE_SCOPE_POLYGON_MAX_POINTS)  # world XY
    z_min: float
    z_max: float


class SceneViewpoint(BaseModel):
    """Where the reference image was taken from: a listener's camera pose."""
    listener_name: str = ""
    position: list[float]          # [x, y, z]
    forward: list[float]           # unit vector, Z-up (computed in the browser)
    focal_length_mm: float | None = None


class SceneZoneContext(BaseModel):
    """One zone of a space split into several scenes (people_share: 0-1 of the whole space's people)."""
    title: str
    index: int
    count: int
    people_share: float | None = None
    other_titles: list[str] = []


class SceneScopeRequest(BaseModel):
    """The part of the model a scene is about (utils/scene_scope.py). Focus objects guide the
    scenarist, a drawn area bounds every agent, the viewpoint locates the reference image."""
    focus_ids: list[str] = Field(default_factory=list, max_length=SCENE_SCOPE_FOCUS_MAX)
    area: SceneScopeArea | None = None
    viewpoint: SceneViewpoint | None = None
    zone: SceneZoneContext | None = None


class ScenaristStreamRequest(BaseModel):
    user_context: str | None = None
    llm_model: str = DEFAULT_LLM_MODEL
    analysis_id: str | None = None
    # None = the scenarist infers the number of people from the prompt / image.
    people_count: int | None = None
    likeliness: int = 9
    duration: int = SCENARIO_DEFAULT_DURATION_S
    # Optional {min:[x,y,z], max:[x,y,z]} spatial reference (model bounds) used
    # when no analysis result supplies extents. Falls back to VIRTUAL_ROOM_BOUNDS.
    bounding_box: dict | None = None
    # Optional reference images of the space (base64 data URIs, max 3) — lets a
    # scene be grounded in a picture when no 3D model / analysis is available.
    screenshots: list[str] | None = None
    # Scene atmosphere (a SCENE_LIVELINESS_LEVELS key).
    liveliness: str = DEFAULT_SCENE_LIVELINESS
    # Focus objects / drawn area / photo viewpoint / zone; None = the whole model.
    scope: SceneScopeRequest | None = None

    @field_validator("liveliness")
    @classmethod
    def _check_liveliness(cls, v: str) -> str:
        return validate_liveliness(v)


def validate_liveliness(value: str) -> str:
    """Shared validator for the scene `liveliness` request field."""
    if value not in SCENE_LIVELINESS_LEVELS:
        raise ValueError(f"liveliness must be one of {list(SCENE_LIVELINESS_LEVELS)}")
    return value


class FoleyArtistRequest(BaseModel):
    scenario_id: str
    analysis_id: str | None = None
    llm_model: str = DEFAULT_LLM_MODEL
    # How finely scenario actions are split into sound-event cards
    # (a FOLEY_SOUND_DETAIL_LEVELS key; background and speech are not counted).
    sound_detail: str = DEFAULT_FOLEY_SOUND_DETAIL
    bounding_box: dict | None = None
    # Scene atmosphere: off-screen venue sources and recurrence rates.
    liveliness: str = DEFAULT_SCENE_LIVELINESS
    # Text-to-audio model the scene will be generated with. "elevenlabs" makes the
    # agent write layered ElevenLabs-style prompts; anything else, short captions.
    audio_model: str | None = None

    @field_validator("sound_detail")
    @classmethod
    def _check_sound_detail(cls, v: str) -> str:
        if v not in FOLEY_SOUND_DETAIL_LEVELS:
            raise ValueError(f"sound_detail must be one of {list(FOLEY_SOUND_DETAIL_LEVELS)}")
        return v

    @field_validator("liveliness")
    @classmethod
    def _check_liveliness(cls, v: str) -> str:
        return validate_liveliness(v)


class SharedBedsRequest(BaseModel):
    """POST /api/shared-beds: the global beds of a space split into zones (its Shared group)."""
    user_context: str = ""
    space_typology: str = ""
    liveliness: str = DEFAULT_SCENE_LIVELINESS
    # None = the agent infers the people from the prompt.
    people_count: int | None = Field(default=None, ge=0)
    llm_model: str = DEFAULT_LLM_MODEL
    # The model analysis: its extents place the beds at the centre of the space.
    analysis_id: str | None = None

    @field_validator("liveliness")
    @classmethod
    def _check_liveliness(cls, v: str) -> str:
        return validate_liveliness(v)


class SpeechAgentRequest(BaseModel):
    scenario_id: str
    analysis_id: str | None = None
    llm_model: str = DEFAULT_LLM_MODEL
    language: str | None = None
    bounding_box: dict | None = None
    # Scene atmosphere: dialogue density (lines per speaker, longest group silence).
    liveliness: str = DEFAULT_SCENE_LIVELINESS

    @field_validator("liveliness")
    @classmethod
    def _check_liveliness(cls, v: str) -> str:
        return validate_liveliness(v)


class ScenarioDuplicateResponse(BaseModel):
    """Id of the scenario file cloned for a duplicated sound scene."""
    scenario_id: str


# ============================================================================
# Text-to-Speech (TTS) Schemas
# ============================================================================

class TTSGenerationRequest(BaseModel):
    texts: list[dict] = Field(max_length=TTS_TEXTS_MAX)
    output_dir: str = "./temp/static/sounds/generated/tts"
    url_prefix: str = "/static/sounds/generated/tts"
    language: Optional[str] = None
    tts_model: Optional[str] = None
    # As SoundGenerationRequest.scenario_id: required of a free account, whose speech lines are counted.
    scenario_id: Optional[str] = None


class TTSDialect(BaseModel):
    """One accent of the Gemini voice library (e.g. "Egyptian Arabic", ar-EG)."""
    accent: str
    language_code: str
    region_code: Optional[str] = None
    voice_count: int


class TTSCustomVoice(BaseModel):
    """A user's prompted Gemini voice for a dialect with no native library voices."""
    id: str
    dialect_name: str
    language_code: str
    gender: str
    gemini_voice_id: str
    description: str
    expire_time: Optional[str] = None
    created_at: str


class TTSDialectsResponse(BaseModel):
    dialects: list[TTSDialect]
    custom_voices: list[TTSCustomVoice]


class TTSLanguageResolveRequest(BaseModel):
    text: str


class TTSLanguageMatch(BaseModel):
    """Result of resolving free-text TTS language (utils/language_resolver.py).

    kind: 'custom' | 'library' | 'tag' | 'unknown'.
    """
    kind: str
    query: str
    label: str
    language_code: Optional[str] = None
    accent: Optional[str] = None
    voice_count: int = 0
    custom_voices: list[TTSCustomVoice] = []
    # False when characters are re-voiced with regional/custom voices.
    uses_classic_voices: bool = True
    # Base language a custom voice would be created with ('tag'/'unknown' only).
    suggested_language_code: Optional[str] = None
    default_description: Optional[str] = None


class TTSCustomVoiceCreateRequest(BaseModel):
    dialect_name: str
    description: Optional[str] = None
    # Overrides the inferred base language (BCP-47) when given.
    language_code: Optional[str] = None


# ============================================================================
# Per-user Preferences (Advanced Settings)
# ============================================================================

class ListenerOrientation(BaseModel):
    """FPS listener look-at offset direction from the receiver position."""
    x: float = 0.0
    y: float = 0.0
    z: float = -1.0


class UserPreferences(BaseModel):
    """Durable per-user settings for the Advanced Settings panel.

    Every field is optional so a PUT payload may be partial; the router
    shallow-merges the provided fields into the stored blob. API tokens are
    intentionally excluded (they remain deployment-global).
    """
    # Display
    color_theme: Optional[str] = None
    show_axes_helper: Optional[bool] = None
    show_label_sprites: Optional[bool] = None
    show_hovering_highlight: Optional[bool] = None
    show_sound_spheres: Optional[bool] = None
    show_playing_highlight: Optional[bool] = None
    show_scene_listeners: Optional[bool] = None
    show_ground_grid: Optional[bool] = None
    show_ground_grid_labels: Optional[bool] = None
    ground_grid_spacing: Optional[float] = None
    ground_grid_color: Optional[str] = None
    # Acoustic
    global_sound_speed: Optional[float] = None
    # Models
    llm_model: Optional[str] = None
    tts_model: Optional[str] = None
    tts_language: Optional[str] = None
    audio_model: Optional[str] = None
    # Model keys the user picked by hand ("audioModel", "llmModel", "ttsModel");
    # the others follow the frontend constants.ts defaults.
    custom_models: Optional[list[str]] = None
    diffusion_steps: Optional[int] = None
    negative_prompt: Optional[str] = None
    apply_denoising: Optional[bool] = None
    trim_silence: Optional[bool] = None
    apply_noise_reduction: Optional[bool] = None
    # Audio rendering
    normalize_impulse_responses: Optional[bool] = None
    listener_orientation: Optional[ListenerOrientation] = None
    output_device_id: Optional[str] = None
    global_base_dbfs: Optional[float] = None
    show_spectrograms: Optional[bool] = None
    # History
    enable_auto_save: Optional[bool] = None
    # One-time UI hints the user has already seen (e.g. "fps"), shown once per identity
    seen_hints: Optional[list[str]] = None


# ─── Bug reports ─────────────────────────────────────────────────────────────

class BugReportCreate(BaseModel):
    """In-app bug report (components/scene/BugReportButton.tsx).

    ``context`` is the client diagnostics snapshot (URL, UI mode, recent console
    errors, failed requests…); ``screenshot`` is an optional PNG/JPEG data URL.
    ``anonymous`` stores the report without the sender's identity.
    """
    description: str = Field(..., min_length=1, max_length=BUG_REPORT_MAX_DESCRIPTION_CHARS)
    category: Literal["bug", "visual", "performance", "idea"] = "bug"
    context: dict[str, Any] = Field(default_factory=dict)
    screenshot: Optional[str] = None
    anonymous: bool = False


class BugReportCreated(BaseModel):
    id: str
    created_at: str


# ─── Simulation mesh preparation + preflight ─────────────────────────────────

class PreflightSeedFix(BaseModel):
    """A computed move of a too-close source/receiver to the air side (geometry-check job only)."""
    seed_id: str  # the request pair's source / receiver id (a position key for a source)
    seed_kind: str  # "source" | "receiver"
    from_position: list[float]
    to_position: list[float]
    moved_m: float
    clearance_m: float  # distance to the nearest surface at to_position


class PreflightIssue(BaseModel):
    id: str
    severity: Literal["error", "warning", "info"]
    code: str
    title: str
    detail: str
    position: Optional[list[float]] = None
    segment: Optional[list[list[float]]] = None
    face_ids: list[int] = Field(default_factory=list)
    object_ids: list[str] = Field(default_factory=list)
    loop_ids: list[int] = Field(default_factory=list)
    fix: Optional[PreflightSeedFix] = None
    # Grid problems of the wave check (voxel preview): every marked point, and the clearance sphere's radius.
    positions: list[list[float]] = Field(default_factory=list)
    radius_m: Optional[float] = None


class ClientDiagnosticEvent(BaseModel):
    """A browser-side crash / emergency event (frontend lib/diagnostics/crash-reporter.ts).

    ``kind``: ``crash`` (the previous tab session died without a clean exit — an
    "Aw, Snap" or a killed frozen tab — reported on the next load), ``emergency``
    (the emergency guard released memory / paused playback) or ``webgl-context-lost``.
    ``details`` holds the last performance sample (memory, stalls, IR cache…).
    """
    kind: Literal["crash", "emergency", "webgl-context-lost", "render-error"]
    page: str = Field(..., max_length=CLIENT_DIAGNOSTICS_MAX_TEXT_CHARS)
    share_id: Optional[str] = Field(default=None, max_length=CLIENT_DIAGNOSTICS_MAX_TEXT_CHARS)
    client_session_id: str = Field(..., max_length=CLIENT_DIAGNOSTICS_MAX_TEXT_CHARS)
    occurred_at: str = Field(..., max_length=CLIENT_DIAGNOSTICS_MAX_TEXT_CHARS)
    details: dict[str, Any] = Field(default_factory=dict)


# ─── Local models: manifest, projects, uploads (docs/plans/2026-12-14-local-models.md) ───

# What created a revision (column project_revisions.source_kind).
ModelSourceKind = Literal["upload", "plugin", "import", "restore"]


class ModelSource(BaseModel):
    """Where a revision's geometry came from; file fields are empty for a live plugin push."""
    kind: ModelSourceKind
    file_name: Optional[str] = None
    format: Optional[str] = None
    units: str
    scale_to_m: FiniteFloat = Field(..., gt=0)
    up_axis: Literal["y", "z"]


class ModelLayer(BaseModel):
    id: str
    name: str
    path: str
    parent: Optional[str] = None
    visible: bool = Field(True, description="False when the layer or one above it is off: it starts hidden")


class ModelMaterial(BaseModel):
    """A render material of the source file, named by objects through ``id``. Colours ``#rrggbb``, the rest 0..1."""
    id: str = Field(..., min_length=1)
    name: str
    color: str = Field(..., pattern=MODEL_MATERIAL_COLOR_PATTERN)
    opacity: FiniteFloat = Field(..., ge=0, le=1)
    roughness: FiniteFloat = Field(..., ge=0, le=1)
    metalness: FiniteFloat = Field(..., ge=0, le=1)
    emissive: str = Field(..., pattern=MODEL_MATERIAL_COLOR_PATTERN)


class ModelObject(BaseModel):
    """One mesh of the model; ``id`` is stable across revisions, ``mesh`` is the blob hash."""
    id: str
    name: str
    layer: str
    mesh: str = Field(..., pattern=MESH_HASH_PATTERN)
    n_vertices: int = Field(..., ge=0)
    n_triangles: int = Field(..., ge=0)
    bbox: list[FiniteFloat] = Field(..., min_length=6, max_length=6, description="min x, y, z, max x, y, z in metres")
    source_type: str
    visible: bool = Field(True, description="False when a block instance that holds it sits on a hidden layer")
    material: Optional[str] = Field(None, description="Id in the manifest's ``materials``; None: no render material")


class ModelWarning(BaseModel):
    """Something the import skipped or changed, e.g. ``no_render_mesh``."""
    code: str
    object_id: Optional[str] = None
    name: Optional[str] = None
    layer: Optional[str] = None
    source_type: Optional[str] = None


class ModelStats(BaseModel):
    n_objects: int = Field(..., ge=0)
    n_triangles: int = Field(..., ge=0)
    n_skipped: int = Field(0, ge=0)


class ModelManifest(BaseModel):
    """``model/revisions/<n>.json``: the full content of one model revision."""
    format: int = Field(MODEL_MANIFEST_FORMAT, ge=MODEL_MANIFEST_FORMAT, le=MODEL_MANIFEST_FORMAT)
    project_id: str = Field(..., pattern=PROJECT_ID_PATTERN)
    revision: int = Field(..., ge=1)
    parent_revision: Optional[int] = Field(None, ge=1)
    created_at: str
    source: ModelSource
    layers: list[ModelLayer]
    objects: list[ModelObject]
    materials: list[ModelMaterial] = Field(default_factory=list)  # optional, so format 1 stays readable both ways
    warnings: list[ModelWarning] = Field(default_factory=list)
    stats: ModelStats


class ConvertedModel(BaseModel):
    """A converted upload that waits for storage space (services/model_import/converted.py); the meshes are beside it."""
    source: ModelSource
    import_units: Optional[str]
    import_up_axis: Optional[str]
    layers: list[ModelLayer]
    objects: list[ModelObject]
    materials: list[ModelMaterial] = Field(default_factory=list)  # absent in a file converted before materials
    derived_ids: bool = Field(..., description="The object ids follow from the revision being replaced")
    warnings: list[ModelWarning]
    n_skipped: int
    meshes: list[tuple[str, int]] = Field(default_factory=list, description="Hash and byte length, in file order")


class ProjectInfo(BaseModel):
    """A ``projects`` row as clients see it. ``space_id`` is left out on purpose: it must stay unguessable."""
    project_id: str
    name: str
    save_revision: int
    model_revision: Optional[int]
    import_units: Optional[str]
    import_up_axis: Optional[str]
    model_bytes: int
    created_at: str
    updated_at: str


class ProjectRevisionInfo(BaseModel):
    """A ``project_revisions`` row; ``version`` is the number shown to the user."""
    project_id: str
    revision: int
    parent_revision: Optional[int]
    version: int
    session_id: Optional[str]
    geometry_deleted: bool
    source_kind: ModelSourceKind
    file_name: Optional[str]
    n_objects: int
    n_triangles: int
    created_at: str


class UploadStartRequest(BaseModel):
    """``POST /api/uploads``: a model file for a project (new when ``project_id`` is empty), or a project file."""
    kind: Literal["model", "project"]
    file_name: str = Field(..., min_length=1, max_length=MODEL_FILE_NAME_MAX_CHARS)
    size: int = Field(..., gt=0, description="Bytes of the whole file")
    project_id: Optional[str] = Field(None, pattern=PROJECT_ID_PATTERN)

    @model_validator(mode="after")
    def _project_file_makes_a_new_project(self) -> "UploadStartRequest":
        if self.kind == "project" and self.project_id is not None:
            raise ValueError("a project file is always imported as a new project")
        return self


class UploadStartResponse(BaseModel):
    """Parts 0 to ``n_parts`` - 1 have exactly ``chunk_bytes`` bytes each, the last one the rest of the file."""
    upload_id: str
    chunk_bytes: int
    n_parts: int


class UploadStatusResponse(UploadStartResponse):
    """Where an upload stands. ``job_id`` and ``project_id`` are set by ``complete``."""
    file_name: str
    size: int
    received: list[int] = Field(..., description="Parts that are stored, ascending")
    project_id: Optional[str]
    job_id: Optional[str] = Field(..., description="The latest import job, which may be over")


class UploadCompleteResponse(JobEnqueueResponse):
    """``project_id`` of a project file is that of the project the job is going to create: 404 until it is done."""
    project_id: str


ProjectName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=PROJECT_NAME_MAX_CHARS)]


class ProjectCreateRequest(BaseModel):
    name: ProjectName


def _known_units(value: str) -> str:
    if value not in MODEL_UNITS_TO_M:
        raise ValueError(f"must be one of {', '.join(MODEL_UNITS_TO_M)}")
    return value


def _known_up_axis(value: str) -> str:
    if value not in MODEL_UP_AXES:
        raise ValueError(f"must be one of {', '.join(MODEL_UP_AXES)}")
    return value


ImportUnits = Annotated[str, AfterValidator(_known_units)]
ImportUpAxis = Annotated[str, AfterValidator(_known_up_axis)]


class ProjectArchiveHeader(BaseModel):
    """``project.json`` of a project file (docs/reference/project-file.md)."""
    format: Literal[PROJECT_ARCHIVE_FORMAT] = PROJECT_ARCHIVE_FORMAT
    app_version: str = Field(..., max_length=100)
    exported_at: str = Field(..., max_length=100)
    name: ProjectName
    model_revision: Optional[int] = Field(..., ge=1, le=MODEL_REVISION_MAX, description="Null: no model")
    import_units: Optional[ImportUnits] = None
    import_up_axis: Optional[ImportUpAxis] = None


class ModelReimportRequest(BaseModel):
    """``POST /api/projects/{project_id}/model/reimport``: only the fields that are sent change; null means "as the
    file says"."""
    model_config = ConfigDict(extra="forbid")

    import_units: Optional[ImportUnits] = None
    import_up_axis: Optional[ImportUpAxis] = None


class ModelReimportResponse(UploadCompleteResponse):
    """The job is that of an upload: after ``needs_space``, ``complete`` it again."""
    upload_id: str


class ProjectUpdateRequest(ModelReimportRequest):
    """``PATCH /api/projects/{project_id}``: only the fields that are sent change. The import options count from the
    next upload on."""
    name: ProjectName = ""  # never applied: an update without a name leaves it alone, and null is refused


class ModelMeshesRequest(BaseModel):
    hashes: list[Annotated[str, Field(pattern=MESH_HASH_PATTERN)]] = Field(
        ..., min_length=1, max_length=MODEL_MAX_OBJECTS)


class ModelHeadEvent(BaseModel):
    """First event of ``GET /api/projects/{project_id}/events``; both null: the project has no model yet."""
    revision: Optional[int]
    source_kind: Optional[ModelSourceKind]


class ProjectBusyEvent(BaseModel):
    """Only event of a refused ``GET /api/projects/{project_id}/events``: the server has no room for one more stream
    (``server_busy``) or the user has too many open (``too_many_tabs``). The browser asks again after ``retry_ms``."""
    reason: Literal["server_busy", "too_many_tabs"]
    retry_ms: int


class ModelRevisionEvent(BaseModel):
    """The head moved. The counts compare it with the revision it replaced, ``n_changed`` by mesh only; they are null
    when that revision's manifest is gone."""
    revision: int
    source_kind: ModelSourceKind
    n_added: Optional[int]
    n_changed: Optional[int]
    n_removed: Optional[int]


class StorageVersionUsage(BaseModel):
    """``bytes``: all meshes of the version. ``freeable_bytes``: those no other version of the project uses.
    ``n_simulations``: cards of the saved scene that ran on it; null when the scene cannot be read."""
    version: int
    revision: int
    created_at: str
    file_name: Optional[str]
    bytes: int
    freeable_bytes: int
    in_use: bool
    n_simulations: Optional[int]


class StorageProjectUsage(BaseModel):
    """``model_bytes`` is everything that counts for the project, its kept source file (``source_bytes``) included."""
    project_id: str
    name: str
    model_bytes: int
    source_bytes: int
    versions: list[StorageVersionUsage]


class StorageUsageResponse(BaseModel):
    used_bytes: int
    limit_bytes: int
    projects: list[StorageProjectUsage]


class StorageVersionRef(BaseModel):
    project_id: str = Field(..., pattern=PROJECT_ID_PATTERN)
    version: int = Field(..., ge=1, le=MODEL_REVISION_MAX)


class StorageFreeRequest(BaseModel):
    """What to delete, all or nothing. ``dry_run`` only returns the bytes this would free: versions share meshes, so
    the figures of single versions do not add up."""
    versions: list[StorageVersionRef] = Field(default_factory=list, max_length=STORAGE_REQUEST_MAX_ITEMS)
    project_ids: list[Annotated[str, Field(pattern=PROJECT_ID_PATTERN)]] = Field(
        default_factory=list, max_length=STORAGE_REQUEST_MAX_ITEMS)
    dry_run: bool = False

    @model_validator(mode="after")
    def _not_empty(self) -> "StorageFreeRequest":
        if not self.versions and not self.project_ids:
            raise ValueError("name at least one version or project")
        return self


class StorageFreeResponse(BaseModel):
    freed_bytes: int


class AnechoicSound(BaseModel):
    """One anechoic sample recording a user can pick as a single sound source."""
    id: str
    label: str
    duration_s: float
    licence: str
    credit: str


class AnechoicSoundList(BaseModel):
    sounds: list[AnechoicSound]


class TokenUpdateRequest(BaseModel):
    """``POST /api/tokens``: a key to set; an empty string removes it, null leaves it as it is."""
    google_api_key: Optional[str] = None
    openai_api_key: Optional[str] = None
    anthropic_api_key: Optional[str] = None
    elevenlabs_api_key: Optional[str] = None


class TokenStatusResponse(BaseModel):
    """Which server keys are set (never their values), and whether the caller may change them."""
    google_api_key_set: bool
    openai_api_key_set: bool
    anthropic_api_key_set: bool
    elevenlabs_api_key_set: bool = False
    can_edit: bool


class AuthConfigResponse(BaseModel):
    """GET /api/public/auth-config: how the browser signs in. Public: the publishable key is public by design."""
    auth_mode: str  # "cloudflare" | "clerk" | "dev"
    clerk_publishable_key: Optional[str] = None  # set in clerk mode only


class GenerationAllowance(BaseModel):
    """A free account's scene generations (services/generation_credits.py)."""
    used: int  # reserved + spent
    limit: int  # FREE_GENERATIONS + granted ones
    running: bool  # one is being generated now


class CurrentUser(BaseModel):
    """GET /api/me (and the answer of POST /api/auth/session): who the caller is. Never the space id."""
    email: Optional[str] = None
    user_id: Optional[str] = None
    display_name: Optional[str] = None
    plan: Optional[str] = None  # "free" | "member"
    status: Optional[str] = None  # "active" | "blocked" | "deleting"
    is_admin: bool = False
    auth_mode: str = ""  # "cloudflare" | "clerk" | "dev"
    terms_accepted: bool = False
    generations: Optional[GenerationAllowance] = None  # free accounts only; null for members
    access_requested: bool = False  # a free account in clerk mode with an open request for a full account


class ElevenLabsSoundEffectRequest(BaseModel):
    """POST /api/elevenlabs/sound-effects (services/elevenlabs_service.py): the browser's former SDK request."""
    text: str = Field(..., min_length=1, max_length=ELEVENLABS_TEXT_MAX_CHARS)
    # Seconds; sent to ElevenLabs only within ELEVENLABS_DURATION_MIN_S..MAX_S, else the model picks the length.
    duration_seconds: Optional[float] = None
    loop: bool = False
    prompt_influence: float = Field(ELEVENLABS_DEFAULT_PROMPT_INFLUENCE, ge=0.0, le=1.0)


# ── Reports of shared projects, access requests, administration (routers/admin.py) ──────────────────────────────
class ShareReportCreate(BaseModel):
    """POST /api/public/share/{share_id}/report: why a visitor reports a shared project. No identity is stored."""
    model_config = ConfigDict(extra="forbid")
    reason: Literal[SHARE_REPORT_REASONS]
    details: str = Field("", max_length=SHARE_REPORT_DETAILS_MAX_CHARS)


class AccessRequestCreate(BaseModel):
    """POST /api/access-request: a free account asks the administrator for a full one."""
    model_config = ConfigDict(extra="forbid")
    message: str = Field("", max_length=ACCESS_REQUEST_MESSAGE_MAX_CHARS)


class AdminUserCounts(BaseModel):
    total: int
    free: int
    member: int
    blocked: int


class AdminToday(BaseModel):
    """What accounts did today (UTC day)."""
    generations: int
    sound_clips: int
    speech_lines: int
    signups: int


class AdminOverview(BaseModel):
    """GET /api/admin/overview. Anonymous browsers and load-test users are not counted."""
    users: AdminUserCounts
    today: AdminToday
    free_generations_per_day: int  # FREE_GENERATIONS_PER_DAY_ALL: all free users together


class AdminUser(BaseModel):
    """One account in GET /api/admin/users, and the answer of PATCH /api/admin/users/{user_id}. Never the space id."""
    user_id: str  # the user_hash
    email: str
    display_name: Optional[str] = None
    plan: str
    status: str
    extra_generations: int
    generations_used: int  # reserved + spent scene generations
    projects: int
    created_at: str
    access_request: Optional[str] = None  # the text of an open access request


class AdminUsersPage(BaseModel):
    users: list[AdminUser]
    next_cursor: Optional[str] = None


class AdminUserChange(BaseModel):
    """PATCH /api/admin/users/{user_id}: only the given fields change."""
    model_config = ConfigDict(extra="forbid")
    plan: Optional[Literal[(PLAN_FREE, PLAN_MEMBER)]] = None
    status: Optional[Literal[(USER_STATUS_ACTIVE, USER_STATUS_BLOCKED)]] = None
    extra_generations: Optional[int] = Field(None, ge=0, le=ADMIN_EXTRA_GENERATIONS_MAX)


class AdminReport(BaseModel):
    id: str
    share_id: str
    project_name: str  # "" once the project or its owner's account was deleted
    reason: str
    details: str
    created_at: str
    status: Literal[(SHARE_REPORT_STATUS_OPEN, SHARE_REPORT_STATUS_CLOSED)]
    share_active: bool


class AdminReports(BaseModel):
    """GET /api/admin/reports: open ones first, then newest."""
    reports: list[AdminReport]


class AdminReportClose(BaseModel):
    """POST /api/admin/reports/{report_id}/close. ``revoke_share``: also revoke the link and keep the project from
    being shared again."""
    model_config = ConfigDict(extra="forbid")
    revoke_share: bool = False
