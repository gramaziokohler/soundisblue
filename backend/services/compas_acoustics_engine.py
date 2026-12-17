"""compas_acoustics as the geometric-acoustics engine of /api/pyroomacoustics/*.

The app keeps its own front end of the pipeline (Speckle / JSON geometry, units, materials,
``SimulationMeshService.prepare`` + preflight, the job contract and the results file); this
module hands the prepared mesh to compas_acoustics and gives back one response per pair:

* geometry  — ``SimulationMesh`` -> ``compas_acoustics.geometry.PreparedMesh`` (same layout: the
  preparation was ported to compas_acoustics verbatim) -> ``RoomGeometry.from_prepared``:
  two-sided walls and objects standing in the air (furniture, columns) are obstacles, the
  other walls the boundary, orientation trusted, the
  mean-free-path air volume used when the model does not close. Recentred (float32 walls).
* materials — every face material (pyroomacoustics id, app custom id, inlined user material,
  bare absorption) becomes a compas_acoustics material on its 125 Hz–8 kHz bands; a per-object
  scattering overrides the material's in every band.
* methods   — mono: ``Mono`` (image sources + ray tracing, optional UDFA diffraction, emitter /
  ray processes, reciprocity); FOA/HOA: ``Ambisonics`` (hybrid: image sources + directional
  FDN tail, or for FOA the rays' SH-moment late field with tail "moments"). The mono reference and the directional histogram are one ray trace, with the
  request's ray count, seed and receiver radius. Optional UDFA/BTMS diffraction. AmbiX
  ACN/SN3D in the listener frame (forward -Y, left +X, up +Z), like the legacy FOA output.
* level     — responses are returned at the app's 1/r level (``CA_TO_APP_LEVEL_SCALE``).

compas_acoustics is imported lazily: the legacy engine and the rest of the backend never load it.
"""

from __future__ import annotations

import contextlib
import math
import os
import re
import tempfile
from contextlib import contextmanager
import dataclasses
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

import numpy as np

from config.constants import (
    ACOUSTIC_PATHS_MAX_ORDER,
    CA_AIR_HUMIDITY_DEFAULT,
    CA_AIR_TEMPERATURE_RANGE_C,
    CA_AMBISONIC_NORMALIZATION,
    CA_DIFFRACTION_OFF,
    CA_PER_PAIR_SEEDS,
    CA_PROGRESS_POLL_S,
    CA_RAY_ENERGY_THRESHOLD_DB_DEFAULT,
    CA_RENDER_MARGIN_DB,
    CA_RENDER_MIN_S,
    CA_RENDER_PAD_S,
    IR_TRIM_DECAY_DB,
    CA_HYBRID_SCATTERING_SPLIT,
    CA_TAIL_MOMENTS,
    CA_TAIL_MOMENTS_MAX_ORDER,
    CA_TAILS,
    CA_TO_APP_LEVEL_SCALE,
    PYROOMACOUSTICS_CUSTOM_MATERIALS,
    PYROOMACOUSTICS_DEFAULT_SCATTERING,
    PYROOMACOUSTICS_RAY_TRACING_RECEIVER_RADIUS,
    PYROOMACOUSTICS_SAMPLE_RATE,
    TEMP_SIMULATIONS_DIR,
)
from services.ca_progress import Lane, LaneWriter, lane_label, read_lane, stage_spans
from services.ca_progress import summary as lanes_summary
from services.pyroomacoustics_directivity import build_pra_directivity
from services.simulation_mesh_service import SimulationMesh, material_key

# Listener frame of the app's ambisonic IRs (see PyroomacousticsService.add_receiver_to_room).
LISTENER_FORWARD = (0.0, -1.0, 0.0)
LISTENER_UP = (0.0, 0.0, 1.0)


@dataclass
class EngineSettings:
    """What the app's simulation settings mean for compas_acoustics."""

    ambisonic_order: int = 0            # 0 = mono, 1 = FOA, 2-3 = HOA
    max_order: int = 3                  # image-source order
    ray_tracing: bool = True
    air_absorption: bool = True
    n_rays: int = 10000
    sound_speed: float = 343.0          # app setting; becomes the air temperature
    air_temperature: Optional[float] = None  # deg C, overrides the sound speed
    air_humidity: float = CA_AIR_HUMIDITY_DEFAULT
    diffraction: str = CA_DIFFRACTION_OFF
    n_jobs: int = 1
    reciprocity: bool = True
    seed: int = 42
    scattering_split: bool = CA_HYBRID_SCATTERING_SPLIT
    # Ambisonic late field: "auto" (ray-traced reference when ray tracing is on, else Eyring),
    # "reference" (the request's ray-traced mono run), "eyring" or "sabine" (statistical decay), all
    # three with the FDN late field, or "moments" (the reference's own rays set the late field's SH
    # energy moments; first order only).
    tail: str = "auto"
    n_slopes: int = 1                   # decay slopes of the late field (2 = coupled volumes)
    # A ray ends once its energy is this many dB below its start (config.constants: why 120, not 70)
    ray_energy_threshold_db: float = CA_RAY_ENERGY_THRESHOLD_DB_DEFAULT
    # Diffraction edges switched off by the user: [x1, y1, z1, x2, y2, z2] in model coordinates
    excluded_edges: list = field(default_factory=list)
    # Also store the first-order diffracted paths with the run's image-source paths (needs diffraction on)
    paths_diffraction: bool = False
    # Last reflection order of the stored paths (the card's); None = ACOUSTIC_PATHS_MAX_ORDER
    paths_max_order: Optional[int] = None
    # Length (s) of the rendered ambisonic responses; None = from the mono reference when there is
    # one (render_duration), else compas_acoustics' default.
    duration: Optional[float] = None


@dataclass
class PairResponse:
    """One pair's response at the app's level, (samples,) or (samples, channels)."""

    pair_index: int
    rir: np.ndarray
    generation: dict
    # utils.acoustic_measurement.measure_ir of the untrimmed response:
    # {"acoustic_parameters": ..., "acoustic_parameters_bands": ...}; None when it failed
    metrics: Optional[dict] = None


@dataclass
class EngineRun:
    responses: list[PairResponse]
    notes: list[str] = field(default_factory=list)
    generation: dict = field(default_factory=dict)
    # The sound paths of the pairs (services/acoustic_paths_service.py), None when they failed
    paths: Optional[dict] = None


def _source_version() -> Optional[str]:
    """``__version__`` as written in the installed ``compas_acoustics/__init__.py`` (read, never imported).

    An editable install (the dev clone) freezes its dist-info version at install time, so after a
    version bump the metadata lags the code; the source is what actually runs.
    """
    import importlib.util
    import re

    spec = importlib.util.find_spec("compas_acoustics")
    if spec is None or not spec.origin:
        return None
    try:
        with open(spec.origin, encoding="utf-8") as f:
            match = re.search(r"""^__version__\s*=\s*["']([^"']+)["']""", f.read(), re.MULTILINE)
    except OSError:
        return None
    return match.group(1) if match else None


def get_service_version_info() -> dict:
    """Name and installed version for /api/versions (never imports the package)."""
    import importlib.metadata

    version = _source_version()
    if version is None:
        try:
            version = importlib.metadata.version("compas_acoustics")
        except importlib.metadata.PackageNotFoundError:
            version = "not installed"
    return {"name": "compas_acoustics", "version": version}


# ─── Air ──────────────────────────────────────────────────────────────────────

def temperature_for_sound_speed(c: float) -> float:
    """Air temperature (deg C) whose speed of sound is ``c`` (dry air, c = 331.3 sqrt(1 + T/273.15))."""
    return 273.15 * ((float(c) / 331.3) ** 2 - 1.0)


def air_conditions(settings: EngineSettings):
    """``(AirConditions, note or None)``; a temperature outside Cramer's range is clamped and reported."""
    from compas_acoustics.room.air import AirConditions

    explicit = settings.air_temperature is not None
    t = float(settings.air_temperature) if explicit else temperature_for_sound_speed(settings.sound_speed)
    lo, hi = CA_AIR_TEMPERATURE_RANGE_C
    note = None
    if not lo <= t <= hi:
        clamped = min(max(t, lo), hi)
        what = f"air temperature {t:.1f} deg C" if explicit else f"sound speed {settings.sound_speed:g} m/s ({t:.1f} deg C)"
        note = f"The {what} is outside compas_acoustics' {lo:g}-{hi:g} deg C; simulated at {clamped:g} deg C."
        t = clamped
    return AirConditions(temperature=t, humidity=float(settings.air_humidity)), note


# ─── Materials ────────────────────────────────────────────────────────────────

def _on_bands(coeffs, center_freqs, bands) -> list[float]:
    """Coefficients at ``center_freqs`` on octave ``bands``: the mean of the inputs centred in each
    octave, else log-frequency interpolation held constant beyond the given range."""
    f = np.asarray(center_freqs, np.float64)
    c = np.asarray(coeffs, np.float64)
    order = np.argsort(f)
    f, c = f[order], c[order]
    out = []
    for fc in bands:
        inside = (f >= fc / math.sqrt(2.0)) & (f < fc * math.sqrt(2.0))
        value = c[inside].mean() if inside.any() else np.interp(math.log2(fc), np.log2(f), c)
        out.append(float(np.clip(value, 0.0, 1.0)))
    return out


def to_ca_material(name: str, value: Any):
    """A compas_acoustics ``AcousticMaterial`` for one of the app's face materials."""
    from compas_acoustics import AcousticMaterial
    from compas_acoustics.defaults import Defaults

    bands = Defaults().DEFAULT_FREQUENCY_BANDS
    if isinstance(value, str) and value in PYROOMACOUSTICS_CUSTOM_MATERIALS:
        value = PYROOMACOUSTICS_CUSTOM_MATERIALS[value]
    if isinstance(value, str):
        material = AcousticMaterial.from_pyroomacoustics(value)
        material.name = name
        return material
    if isinstance(value, dict):
        coeffs = value["coeffs"]
        freqs = value.get("center_freqs") or [125, 250, 500, 1000, 2000, 4000, 8000][: len(coeffs)]
        absorption = _on_bands(coeffs, freqs, bands)
        scattering = None
        if isinstance(value.get("scattering"), dict) and value["scattering"].get("coeffs"):
            s = value["scattering"]
            scattering = _on_bands(s["coeffs"], s.get("center_freqs") or freqs, bands)
        return AcousticMaterial(name, absorption, scattering, description=value.get("description"), data_origin="soundisblue")
    alpha = float(np.clip(float(value), 0.0, 1.0))
    return AcousticMaterial(name, [alpha] * len(bands), None, data_origin="soundisblue")


def _material_names(mesh: SimulationMesh) -> tuple[list[str], dict]:
    """Per-face material names and ``name -> AcousticMaterial`` (every material with a scattering)."""
    from compas_acoustics.defaults import Defaults

    n_bands = len(Defaults().DEFAULT_FREQUENCY_BANDS)
    by_key: dict[str, str] = {}
    materials: dict = {}
    names: list[str] = []
    for value in mesh.face_material:
        key = material_key(value)
        if key not in by_key:
            name = f"m{len(by_key)}"
            material = to_ca_material(name, value)
            if material.scattering_coefficients is None:
                material.scattering_coefficients = [PYROOMACOUSTICS_DEFAULT_SCATTERING] * n_bands
            by_key[key] = name
            materials[name] = material
        names.append(by_key[key])
    return names, materials


# ─── Geometry ─────────────────────────────────────────────────────────────────

def to_prepared(mesh: SimulationMesh, offset: np.ndarray, face_material_names: list[str]):
    """The prepared mesh shifted by ``-offset`` (pyroomacoustics stores corners as float32), its materials as names."""
    from compas_acoustics.geometry.coplanar import MergedWall

    offset = np.asarray(offset, dtype=np.float64)
    return dataclasses.replace(
        mesh,
        vertices=np.asarray(mesh.vertices, np.float64) - offset,
        seeds=np.asarray(mesh.seeds, np.float64).reshape(-1, 3) - offset,
        walls=[MergedWall(corners=np.asarray(w.corners, np.float64) - offset, faces=np.asarray(w.faces)) for w in mesh.walls],
        face_material=list(face_material_names),
    )


def room_geometry(mesh: SimulationMesh, offset: np.ndarray):
    """``RoomGeometry.from_prepared`` of the app's prepared mesh (points are never rejected as outside)."""
    from compas_acoustics import RoomGeometry

    names, materials = _material_names(mesh)
    prepared = to_prepared(mesh, offset, names)
    return RoomGeometry.from_prepared(prepared, materials, check_inside=False)


# ─── Methods ──────────────────────────────────────────────────────────────────

def _mono(settings: EngineSettings, air, diffraction: bool):
    from compas_acoustics import Mono

    kwargs: dict = dict(
        image_source_order=settings.max_order,
        ray_tracing=settings.ray_tracing,
        air_absorption=settings.air_absorption,
        normalize=False,
        air=air,
        n_jobs=settings.n_jobs,
        reciprocity=settings.reciprocity,
        diffraction=diffraction,
    )
    if settings.ray_tracing:
        kwargs.update(
            n_rays=int(settings.n_rays),
            seed=int(settings.seed),
            energy_thres=10.0 ** (-float(settings.ray_energy_threshold_db) / 10.0),
            receiver_radius=PYROOMACOUSTICS_RAY_TRACING_RECEIVER_RADIUS,
            per_pair_seeds=CA_PER_PAIR_SEEDS,
        )
    return Mono(**kwargs)


def replace_settings(settings: EngineSettings, **changes) -> EngineSettings:
    return EngineSettings(**{**settings.__dict__, **changes})


def reference_settings(settings: EngineSettings) -> EngineSettings:
    """Settings of the ray-traced mono run an ambisonic tail follows.

    The card's rays, no diffraction, and no reciprocity swap: the directional histogram is
    listener-sided, so it shares this trace and cannot exchange sources and listeners.
    """
    return EngineSettings(**{
        **settings.__dict__,
        "ambisonic_order": 0,
        "ray_tracing": True,
        "diffraction": CA_DIFFRACTION_OFF,
        "reciprocity": False,
    })


def build_method(settings: EngineSettings, reference=None):
    """``(method, notes)`` for the settings.

    ``reference``: the mono responses of the pairs, already computed (``{key: ImpulseResponse}``), for an
    ambisonic run whose tail follows a reference; without it the method computes them itself.
    """
    notes: list[str] = []
    air, note = air_conditions(settings)
    if note:
        notes.append(note)
    model = settings.diffraction or CA_DIFFRACTION_OFF
    if settings.ambisonic_order == 0:
        if model == "btms":
            raise ValueError("BTMS diffraction needs an ambisonic output (FOA/HOA); use UDFA for mono.")
        return _mono(settings, air, model != CA_DIFFRACTION_OFF), notes

    from compas_acoustics import Ambisonics

    kwargs: dict = dict(
        sh_order=int(settings.ambisonic_order),
        normalization=CA_AMBISONIC_NORMALIZATION,
        image_source_order=settings.max_order,
        diffraction=False if model == CA_DIFFRACTION_OFF else model,
        seed=int(settings.seed),
        normalize=False,
        air=air,
        scattering=bool(settings.scattering_split),
        n_jobs=settings.n_jobs,
        per_pair_seeds=CA_PER_PAIR_SEEDS,
    )
    if settings.duration:
        kwargs["duration"] = float(settings.duration)
    tail = settings.tail or "auto"
    if tail == "auto":
        tail = "reference" if settings.ray_tracing else "eyring"
        if not settings.ray_tracing:
            notes.append("Ray tracing is off: the ambisonic late field follows Eyring's decay of the room.")
    follows_rays = tail in ("reference", CA_TAIL_MOMENTS)
    if tail == CA_TAIL_MOMENTS and settings.ambisonic_order > CA_TAIL_MOMENTS_MAX_ORDER:
        raise ValueError("The SH-moments reverb tail is first order only (FOA); use an FDN tail for SOA / TOA.")
    if follows_rays:
        # The late field follows a ray-traced mono run with the app's ray settings (also its W level reference).
        # The moments always get a Mono at the method's image source order, so their late energy is its own
        # rays' (a precomputed dict would leave them only the network's energy).
        given = reference if tail == "reference" else None
        kwargs["reference"] = given if given is not None else _mono(reference_settings(settings), air, False)
        kwargs["n_slopes"] = int(settings.n_slopes)
    elif tail in ("eyring", "sabine"):
        kwargs["tail"] = tail
        kwargs["air_absorption"] = settings.air_absorption
        if settings.n_slopes != 1:
            notes.append(f"A {tail} tail has one decay slope; the {settings.n_slopes}-slope setting is ignored.")
    else:
        raise ValueError(f"Unknown tail '{tail}'; one of {', '.join(CA_TAILS)}")
    kwargs["late_field"] = "moments" if tail == CA_TAIL_MOMENTS else "fdn"
    method = Ambisonics(**kwargs)
    if settings.duration is None and follows_rays:
        # The reference now exists inside the run (one ray trace). Shorten the network to what the
        # export keeps, which used to require tracing the reference first.
        method.limit_output = _limit_output
    return method, notes


def _limit_output(references, fs: int):
    """Render length (s) from the mono references, or None when they are silent."""
    return render_duration([np.asarray(r.denormalized()) for r in references.values()], fs)


@contextmanager
def edge_warnings(notes: list):
    """Collect compas_acoustics' warnings about the edges it skips into ``notes`` (plain sentences).

    The app's rooms come from a prepared mesh, whose edges compas_acoustics finds from the air
    around each edge (open models included); it warns when the faces at an edge disagree on which
    side is air, and leaves those pieces out. Other warnings are passed on.
    """
    import warnings

    from compas_acoustics.hybrid.diffraction import AmbiguousEdgeWarning, ObstacleEdgeWarning, ShellEdgeWarning

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        yield
    for w in caught:
        if issubclass(w.category, (AmbiguousEdgeWarning, ShellEdgeWarning, ObstacleEdgeWarning)):
            note = f"Diffraction: {w.message}."
        else:
            warnings.warn_explicit(w.message, w.category, w.filename, w.lineno)
            continue
        if note not in notes:
            notes.append(note)


# ─── Diffraction edge selection ───────────────────────────────────────────────

EDGE_MATCH_TOLERANCE_M = 0.02


def edge_excluded(start, end, excluded: np.ndarray, tolerance: float = EDGE_MATCH_TOLERANCE_M) -> bool:
    """Whether the edge ``start``-``end`` lies on one of the ``excluded`` segments ((K, 6) rows): its
    midpoint within ``tolerance`` of the segment and parallel to it. Matching by position survives a
    re-indexing of the edges (a changed weld or merge) and an edge split in two."""
    if len(excluded) == 0:
        return False
    a, b = np.asarray(start, float), np.asarray(end, float)
    mid, axis = (a + b) / 2.0, (b - a) / max(float(np.linalg.norm(b - a)), 1e-12)
    for row in excluded:
        p, q = row[:3], row[3:]
        d = q - p
        length = float(np.linalg.norm(d))
        if length < 1e-9:
            continue
        d = d / length
        if abs(float(axis @ d)) < 0.999:
            continue
        t = float((mid - p) @ d)
        if -tolerance <= t <= length + tolerance and float(np.linalg.norm(mid - (p + t * d))) <= tolerance:
            return True
    return False


@contextmanager
def diffraction_edge_filter(excluded_edges, offset, geometry):
    """While in the block, compas_acoustics diffracts at every edge of ``geometry`` but the excluded ones.

    Uses compas_acoustics' edge selection (``hybrid.diffraction.set_diffraction_edges``), which
    belongs to one geometry instance: pass the one that is simulated or traced. The selection is
    cleared on exit. Enter it inside ``edge_warnings``: it runs the edge search, whose warnings
    are then kept as notes.
    """
    rows = np.asarray(excluded_edges or [], dtype=np.float64).reshape(-1, 6)
    if len(rows) == 0:
        yield
        return
    from compas_acoustics.hybrid.diffraction import clear_diffraction_edges, diffraction_edges, set_diffraction_edges

    local = rows - np.concatenate([offset, offset])
    set_diffraction_edges(geometry, [e for e in diffraction_edges(geometry) if not edge_excluded(e.start, e.end, local)])
    try:
        yield
    finally:
        clear_diffraction_edges(geometry)


# ─── Run ──────────────────────────────────────────────────────────────────────

_NAME_SAFE = re.compile(r"[^a-z0-9_\-.]")


def _ca_name(prefix: str, index: int, app_id: str) -> str:
    """compas_acoustics names are lowercase without spaces; keep the app id readable in logs."""
    return f"{prefix}{index}_{_NAME_SAFE.sub('_', str(app_id).lower())[:40]}"


def _json_safe(value):
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    if isinstance(value, np.ndarray):
        return _json_safe(value.tolist())
    if isinstance(value, (np.floating, float)):
        v = float(value)
        return v if math.isfinite(v) else None
    if isinstance(value, (np.integer, int, bool, str)) or value is None:
        return value.item() if isinstance(value, np.generic) else value
    return str(value)


def pair_metrics(rir: np.ndarray, generation: dict, label: str = "") -> Optional[dict]:
    """Metrics of one response at the app level, untrimmed (``utils.acoustic_measurement.measure_ir``,
    anchored at its geometric direct sound), JSON-ready; None when it cannot be analysed."""
    from utils.acoustic_measurement import try_measure_ir

    found = try_measure_ir(rir, PYROOMACOUSTICS_SAMPLE_RATE, label, generation=generation)
    return _json_safe(found) if found else None


def _groups(pairs: list[dict]) -> list[list[int]]:
    """Pair indices simulated together: all of them when they form every source x receiver
    combination, else one group per source."""
    sources = {str(p["source_id"]) for p in pairs}
    receivers = {str(p["receiver_id"]) for p in pairs}
    combos = {(str(p["source_id"]), str(p["receiver_id"])) for p in pairs}
    if len(combos) == len(sources) * len(receivers):
        return [list(range(len(pairs)))]
    by_source: dict[str, list[int]] = {}
    for i, p in enumerate(pairs):
        by_source.setdefault(str(p["source_id"]), []).append(i)
    return list(by_source.values())


def build_scene(pairs: list[dict], indices: list[int], offset: np.ndarray, name: str = "scene"):
    """``(scene, source_of, receiver_of)``: the compas_acoustics scene of some pairs, ids -> objects."""
    import compas_acoustics as ca
    from compas.geometry import Vector

    scene = ca.Scene(name=name, sampling_rate=PYROOMACOUSTICS_SAMPLE_RATE)
    source_of: dict[str, Any] = {}
    receiver_of: dict[str, Any] = {}
    for i in indices:
        p = pairs[i]
        s_id, r_id = str(p["source_id"]), str(p["receiver_id"])
        if s_id not in source_of:
            x, y, z = (np.asarray(p["source_position"], float) - offset).tolist()
            directivity = build_pra_directivity(p.get("source_directivity_spec")) or "omnidirectional"
            source = ca.Source(_ca_name("s", len(source_of), s_id), x, y, z, directivity=directivity)
            scene.add_source(source)
            source_of[s_id] = source
        if r_id not in receiver_of:
            x, y, z = (np.asarray(p["receiver_position"], float) - offset).tolist()
            receiver = ca.Receiver(_ca_name("r", len(receiver_of), r_id), x, y, z,
                                   direction=Vector(*LISTENER_FORWARD), up=Vector(*LISTENER_UP))
            scene.add_receiver(receiver)
            receiver_of[r_id] = receiver
    return scene, source_of, receiver_of


def render_duration(references: list, fs: int = PYROOMACOUSTICS_SAMPLE_RATE) -> Optional[float]:
    """How long (s) to render pairs whose mono references are ``references``: until the slowest
    one's energy decay (Schroeder curve of its W channel) has fallen CA_RENDER_MARGIN_DB further
    than the export trims at (IR_TRIM_DECAY_DB), plus a pad. None without a usable reference."""
    from compas_acoustics.analyser import decay_end

    longest = 0
    for rir in references:
        x = np.asarray(rir, dtype=np.float64).reshape(len(rir), -1)[:, 0]
        if not np.any(x):
            continue
        longest = max(longest, decay_end(x[None, :], IR_TRIM_DECAY_DB + CA_RENDER_MARGIN_DB, margin=0.0))
    if longest == 0:
        return None
    return max(longest / float(fs) + CA_RENDER_PAD_S, CA_RENDER_MIN_S)


def _split(items: list, n: int) -> list[list]:
    """``items`` in at most ``n`` contiguous parts of near-equal size."""
    n = max(1, min(n, len(items)))
    size, extra = divmod(len(items), n)
    out, start = [], 0
    for k in range(n):
        end = start + size + (1 if k < extra else 0)
        out.append(items[start:end])
        start = end
    return out


def render_chunks(pairs: list[dict], indices: list[int], n_workers: int) -> list[list[int]]:
    """A group of pairs (every source x listener of it) cut for ``n_workers`` processes.

    Cut along the side with more members, so each part is still every source x listener of its own
    members: by source when there are at least as many sources as workers or more sources than
    listeners, else by listener.
    """
    sources = list(dict.fromkeys(str(pairs[i]["source_id"]) for i in indices))
    receivers = list(dict.fromkeys(str(pairs[i]["receiver_id"]) for i in indices))
    by_source = len(sources) >= n_workers or len(sources) >= len(receivers)
    key, members = ("source_id", sources) if by_source else ("receiver_id", receivers)
    return [
        [i for i in indices if str(pairs[i][key]) in set(part)]
        for part in _split(members, n_workers)
    ]


def _simulate_group(
    mesh: SimulationMesh,
    offset: np.ndarray,
    pairs: list[dict],
    indices: list[int],
    settings: EngineSettings,
    references: Optional[dict] = None,
    report: Optional[Callable] = None,
    metrics: bool = True,
    geometry=None,
    paths_order: Optional[int] = None,
    skip_silent: bool = True,
) -> tuple[list[PairResponse], list[str], Optional[dict]]:
    """The responses of one group of pairs, in this process: ``(responses, notes, paths)``.

    ``references``: ``{pair index: (mono response on the package scale, its generation)}`` computed
    beforehand, which the ambisonic tail then follows instead of tracing its own.
    ``skip_silent``: a pair whose ray-traced reference is silent (no sound path) makes compas_acoustics
    refuse the ambisonic run; the group is then simulated without it (``_without_silent_pairs``).
    ``paths_order``: keep the specular paths the run's own search finds up to this order (and its
    diffracted paths when ``paths_diffracted(settings)``) as the group's paths document
    (services/acoustic_paths_service.py); None, or a compas_acoustics without ``record_paths``: no paths.
    """
    import compas_acoustics as ca
    from compas_acoustics.progress import reporting
    from compas_acoustics.simulation_methods.base import SimulationContext

    geometry = room_geometry(mesh, offset) if geometry is None else geometry
    scene, source_of, receiver_of = build_scene(pairs, indices, offset)

    def key_of(i: int) -> str:
        return SimulationContext.key(source_of[str(pairs[i]["source_id"])], receiver_of[str(pairs[i]["receiver_id"])])

    reference = None
    if references is not None:
        if settings.duration is None and settings.ambisonic_order > 0:
            # render only what the export keeps (this part's slowest pair decides)
            length = render_duration([references[i][0] for i in indices])
            if length is not None:
                settings = replace_settings(settings, duration=length)
        reference = {
            key_of(i): ca.ImpulseResponse(
                f"reference{i}", source_of[str(pairs[i]["source_id"])], receiver_of[str(pairs[i]["receiver_id"])],
                np.asarray(references[i][0], dtype=np.float64), PYROOMACOUSTICS_SAMPLE_RATE,
                normalized=False, generation=references[i][1],
            )
            for i in indices
        }
    method, notes = build_method(settings, reference=reference)
    from services.acoustic_paths_service import paths_from_recorder, recording_available

    recording = paths_order is not None and recording_available()
    if recording:
        from compas_acoustics.path_recorder import record_paths
    try:
        with reporting(report or (lambda stage, done, of: None)), edge_warnings(notes), \
                diffraction_edge_filter(settings.excluded_edges, offset, geometry), \
                (record_paths(int(paths_order)) if recording else contextlib.nullcontext()) as recorded:
            results = scene.simulate(method, geometry=geometry)
    except ValueError as exc:
        if not skip_silent or SILENT_REFERENCE_ERROR not in str(exc):
            raise
        return _without_silent_pairs(exc, mesh, offset, pairs, indices, settings, references, report, metrics,
                                     geometry, paths_order)
    paths = None
    if recording:
        try:
            air = air_conditions(settings)[0]
            paths = paths_from_recorder(
                recorded, scene, source_of, receiver_of, pairs, indices, offset, geometry, air, int(paths_order),
                diffraction=paths_diffracted(settings), speed_of_sound=float(air.speed_of_sound),
            )
        except Exception as exc:  # display only: the responses are computed
            notes.append(f"The sound paths could not be stored: {exc}")

    responses = []
    for i in indices:
        p = pairs[i]
        if key_of(i) not in results:
            raise RuntimeError(f"compas_acoustics returned no response for '{p['source_id']}' -> '{p['receiver_id']}'")
        ir = results[key_of(i)]
        rir = np.asarray(ir.denormalized(), dtype=np.float64) * CA_TO_APP_LEVEL_SCALE
        generation = _json_safe(dict(ir.generation or {}))
        found = pair_metrics(rir, generation, f"{p['source_id']}->{p['receiver_id']}") if metrics else None
        responses.append(PairResponse(pair_index=i, rir=rir, generation=generation, metrics=found))
    return responses, notes, paths


# compas_acoustics' ValueError for a pair whose reference is all zeros (simulation_methods/hybrid.py)
SILENT_REFERENCE_ERROR = "is silent, so it has no decay to fit"


def _silent_reference_pairs(pairs, indices, settings, references, offset, geometry) -> list[int]:
    """The pairs of ``indices`` whose mono reference is all zeros: the given ``references``, else the
    ray-traced reference the ambisonic run traces itself (same settings and seeds)."""
    if references is not None:
        return [i for i in indices if not np.any(references[i][0])]
    from compas_acoustics.simulation_methods.base import SimulationContext

    scene, source_of, receiver_of = build_scene(pairs, indices, offset, name="silent_check")
    results = scene.simulate(_mono(reference_settings(settings), air_conditions(settings)[0], False), geometry=geometry)
    silent = []
    for i in indices:
        key = SimulationContext.key(source_of[str(pairs[i]["source_id"])], receiver_of[str(pairs[i]["receiver_id"])])
        if key not in results or not np.any(results[key].denormalized()):
            silent.append(i)
    return silent


def _without_silent_pairs(error, mesh, offset, pairs, indices, settings, references, report, metrics, geometry,
                          paths_order) -> tuple[list[PairResponse], list[str], Optional[dict]]:
    """``_simulate_group`` of a group with pairs that have no sound path (a silent reference): the other
    pairs are simulated without them, and each silent pair gets a silent response, which the export flags
    ``no_sound_path`` (pyroomacoustics_worker._export_pair), as a mono run does."""
    silent = set(_silent_reference_pairs(pairs, indices, settings, references, offset, geometry))
    if not silent:
        raise error
    rest = [i for i in indices if i not in silent]
    responses: list[PairResponse] = []
    notes: list[str] = []
    docs: list[Optional[dict]] = []
    # Regroup what is left so no silent pair is part of a scene again (a scene is every source x listener)
    for sub in _groups([pairs[i] for i in rest]) if rest else []:
        found, new, doc = _simulate_group(mesh, offset, pairs, [rest[k] for k in sub], settings, references,
                                          report=report, metrics=metrics, geometry=geometry,
                                          paths_order=paths_order, skip_silent=False)
        responses.extend(found)
        notes.extend(n for n in new if n not in notes)
        docs.append(doc)
    generation = dict(responses[0].generation) if responses else {}
    channels = (int(settings.ambisonic_order) + 1) ** 2
    for i in sorted(silent):
        responses.append(PairResponse(pair_index=i, rir=np.zeros((1, channels)), generation=generation))
    names = ", ".join(f"{pairs[i]['source_id']} -> {pairs[i]['receiver_id']}" for i in sorted(silent))
    notes.append(f"No sound path (silent response, even with ray tracing): {names}. "
                 "Is the source or the listener inside a closed object, or outside the model?")
    paths = None
    if docs and all(doc is not None for doc in docs):
        from utils.acoustic_paths import merge_paths_docs

        paths = merge_paths_docs(docs)
    return responses, notes, paths


def paths_diffracted(settings: EngineSettings) -> bool:
    """Whether a run stores its diffracted paths: the card asks for them and the run diffracts."""
    return bool(settings.paths_diffraction) and settings.diffraction != CA_DIFFRACTION_OFF


def paths_order_of(settings: EngineSettings) -> int:
    """The last reflection order of the stored paths: the card's ``paths_max_order``, else
    ``ACOUSTIC_PATHS_MAX_ORDER``, never above the run's own."""
    wanted = ACOUSTIC_PATHS_MAX_ORDER if settings.paths_max_order is None else int(settings.paths_max_order)
    return min(wanted, int(settings.max_order))


def _one_thread_per_process() -> None:
    """Keep a pool worker on one thread.

    numpy/scipy (BLAS, FFT) and PyTorch (pyFDN's filters) each start a thread per core. With one
    worker per core that is cores x cores threads fighting for the same cores: measured, a pair
    then renders 3 times slower than alone. The pool already uses every core.
    """
    try:
        import torch

        torch.set_num_threads(1)
    except Exception:  # noqa: BLE001 - torch is only there with the hybrid extra
        pass
    try:
        from threadpoolctl import threadpool_limits

        threadpool_limits(limits=1)
    except Exception:  # noqa: BLE001
        pass


def _simulate_group_task(mesh, offset, pairs, indices, settings, references, lane_path=None, paths_order=None):
    """Pool entry of ``_simulate_group`` (one process per chunk; float32 responses to keep the hand-back small).

    ``lane_path``: the file this process writes its progress to (``ca_progress.LaneWriter``).
    """
    import time

    _one_thread_per_process()
    started = time.perf_counter()
    stages: dict = {}
    last = [started, "setup"]
    lane = LaneWriter(lane_path) if lane_path else None

    def report(stage, done, of):
        now = time.perf_counter()
        stages[last[1]] = stages.get(last[1], 0.0) + now - last[0]
        last[0], last[1] = now, stage
        if lane is not None and stage != "end":
            lane(stage, done, of)

    responses, notes, paths = _simulate_group(mesh, offset, pairs, indices, settings, references, report=report,
                                              paths_order=paths_order)
    report("end", None, None)
    print(f"  compas_acoustics part of {len(indices)} pair(s): {time.perf_counter() - started:.0f} s "
          f"{ {k: round(v, 1) for k, v in stages.items()} }", flush=True)
    for response in responses:
        response.rir = response.rir.astype(np.float32)
    return responses, notes, paths


def _metrics_task(items: list) -> list:
    """Pool entry: metrics of mono responses ``[(pair index, response at the app level, generation)]``."""
    _one_thread_per_process()
    return [(index, pair_metrics(np.asarray(rir, dtype=np.float64), generation, f"pair {index}"))
            for index, rir, generation in items]


def _gather(pool, tasks: list, on_done: Callable[[int, int], None],
            on_tick: Optional[Callable[[], None]] = None) -> list:
    """Results of pool ``tasks`` (``(fn, args, weight)``) in task order; ``on_done(k, weight)`` as task
    ``k`` finishes, ``on_tick()`` every ``CA_PROGRESS_POLL_S`` while they run."""
    from concurrent.futures import FIRST_COMPLETED, wait

    futures = {pool.submit(fn, *args): (k, weight) for k, (fn, args, weight) in enumerate(tasks)}
    results: list = [None] * len(tasks)
    pending = set(futures)
    while pending:
        done, pending = wait(pending, timeout=CA_PROGRESS_POLL_S if on_tick else None, return_when=FIRST_COMPLETED)
        for future in done:
            k, weight = futures[future]
            results[k] = future.result()   # the first failure aborts the rest (child_pool kills them)
            on_done(k, weight)
        if on_tick is not None and pending:
            on_tick()
    return results


def simulate_pairs(
    mesh: SimulationMesh,
    offset: np.ndarray,
    pairs: list[dict],
    settings: EngineSettings,
    progress: Callable[[float, str, Optional[dict]], None],
) -> EngineRun:
    """One response per pair (in ``pairs`` order) with compas_acoustics.

    ``pairs`` are the app's pair dicts (``source_id``, ``source_position``, ``receiver_id``,
    ``receiver_position``, optional ``source_directivity_spec``); ``progress(fraction, text, partial)``,
    ``partial`` the job's ``{"ca_progress": ...}`` rows while the pairs render in several processes, else None.

    compas_acoustics spreads its ray tracing over ``settings.n_jobs`` processes, but renders an
    ambisonic response (image sources + the 96-line feedback delay network + its shaping) and the
    acoustic metrics one pair after another in one process — several seconds per pair, which outweighs
    the ray tracing as soon as there are a few pairs. With ``n_jobs > 1`` this function therefore:

    * ambisonic output: renders (and measures) the pairs in ``n_jobs`` processes, each on a part of
      the sources (or listeners). Each part traces its reference and its directional histogram once;
    * mono output: computes the acoustic metrics of the responses in ``n_jobs`` processes.

    Each source and each listener restarts from the run seed, so cutting the pairs across
    processes does not change a response.
    """
    import dataclasses

    import compas_acoustics as ca

    from utils.child_pool import child_pool

    # compas_acoustics reports stages, some with counts and some without: the bar never steps back
    report_progress, furthest = progress, [0.0]

    def progress(fraction: float, text: str, detail: Optional[dict] = None) -> None:
        furthest[0] = max(furthest[0], float(fraction))
        report_progress(furthest[0], text, detail)

    progress(0.0, "Building the room…")
    geometry = room_geometry(mesh, offset)
    _, notes = build_method(settings)
    ambisonic = settings.ambisonic_order > 0
    # Match CA: topology-open with open_area = 0 is not an acoustic leak (no note).
    if ambisonic and not geometry.is_closed and geometry.open_area > 0.0:
        notes.append(
            f"The model does not close: the ambisonic late field uses the estimated air volume "
            f"({geometry.volume:.0f} m^3) and treats the openings ({geometry.open_area:.1f} m^2) as fully absorbing."
        )

    def add_notes(new: list[str]) -> None:
        for note in new:
            if note not in notes:
                notes.append(note)

    groups = _groups(pairs)
    n_workers = max(1, int(settings.n_jobs))
    paths_order = paths_order_of(settings)
    path_docs: list[Optional[dict]] = []
    spread = n_workers > 1 and len(pairs) > 1
    shared_mesh = dataclasses.replace(mesh, visibility=None)  # the pool only needs walls and materials
    responses: list[PairResponse] = []

    spans = stage_spans(ambisonic)

    def staged(lo: float, hi: float, prefix: str = ""):
        """compas_acoustics' reports of one process, as the bar from ``lo`` to ``hi`` and its step's line."""
        lane = Lane("", 0, spans, settings.n_rays)

        def report(stage, done, of):
            lane.update(stage, done, of)
            progress(min(lo + (hi - lo) * lane.fraction, 0.999), f"{prefix}{lane.text}")
        return report

    import time

    started = time.perf_counter()
    if ambisonic and spread:
        # Each part traces its own rays once (reference + directional histogram) and renders them.
        worker_settings = dataclasses.replace(settings, n_jobs=1)
        chunks = [chunk for indices in groups for chunk in render_chunks(pairs, indices, n_workers)]
        if len(chunks) == 1:
            found, new, doc = _simulate_group(mesh, offset, pairs, chunks[0], settings, geometry=geometry,
                                              report=staged(0.0, 1.0), paths_order=paths_order)
            add_notes(new)
            path_docs.append(doc)
            responses.extend(found)
        else:
            # every part writes its last report to a file of its own; the job reads them as one row per part
            os.makedirs(TEMP_SIMULATIONS_DIR, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix="ca_lanes_", dir=TEMP_SIMULATIONS_DIR) as lane_dir:
                paths = [os.path.join(lane_dir, f"lane{k}.json") for k in range(len(chunks))]
                lanes = [Lane(lane_label(pairs, chunk), len(chunk), spans, settings.n_rays) for chunk in chunks]
                tasks = [(_simulate_group_task, (shared_mesh, offset, pairs, chunk, worker_settings, None, path, paths_order),
                          len(chunk))
                         for chunk, path in zip(chunks, paths)]

                def report_lanes() -> None:
                    for lane, path in zip(lanes, paths):
                        last = read_lane(path) if lane.state != "done" else None
                        if last is not None:
                            lane.update(*last)
                    fraction, text, detail = lanes_summary(lanes, len(pairs))
                    progress(min(fraction, 0.999), text, detail)

                def rendered(k: int, weight: int) -> None:
                    lanes[k].finish()
                    report_lanes()

                report_lanes()
                with child_pool(min(n_workers, len(tasks))) as pool:
                    for found, new, doc in _gather(pool, tasks, rendered, on_tick=report_lanes):
                        add_notes(new)
                        path_docs.append(doc)
                        for r in found:
                            r.rir = np.asarray(r.rir, dtype=np.float64)
                            responses.append(r)
        print(f"  compas_acoustics: {len(pairs)} pairs rendered in {time.perf_counter() - started:.0f} s "
              f"({len(chunks)} part(s), {min(n_workers, len(chunks))} process(es))")
    else:
        # one process renders everything; the metrics of many mono responses go to the pool
        pooled_metrics = spread and not ambisonic and len(pairs) >= 4
        top = 0.7 if pooled_metrics else 1.0
        for g, indices in enumerate(groups):
            lo, hi = top * g / len(groups), top * (g + 1) / len(groups)
            prefix = f"Group {g + 1}/{len(groups)}: " if len(groups) > 1 else ""
            progress(lo, f"{prefix}Simulating {len(indices)} pair(s)…")
            found, new, doc = _simulate_group(mesh, offset, pairs, indices, settings, report=staged(lo, lo + 0.95 * (hi - lo), prefix),
                                              metrics=not pooled_metrics, geometry=geometry, paths_order=paths_order)
            add_notes(new)
            path_docs.append(doc)
            responses.extend(found)
        if pooled_metrics:
            by_index = {r.pair_index: r for r in responses}
            parts = _split([(r.pair_index, r.rir.astype(np.float32), r.generation) for r in responses], n_workers)
            done_pairs = [0]

            def measured(k: int, weight: int) -> None:
                done_pairs[0] += weight
                progress(min(top + (1.0 - top) * done_pairs[0] / len(pairs), 0.999),
                         f"Acoustic metrics · {done_pairs[0]}/{len(pairs)} responses")

            progress(top, f"Acoustic metrics · 0/{len(pairs)} responses")
            with child_pool(len(parts)) as pool:
                for part in _gather(pool, [(_metrics_task, (items,), len(items)) for items in parts], measured):
                    for index, found in part:
                        by_index[index].metrics = found

    run_generation = responses[-1].generation if responses else {}
    responses.sort(key=lambda r: r.pair_index)
    summary = {k: run_generation.get(k) for k in (
        "method", "tail", "image_source_order", "n_rays", "seed", "diffraction", "air", "speed_of_sound",
        "air_absorption", "reciprocal", "n_jobs", "scattering", "num_delays", "late_field", "late_energy",
    ) if k in run_generation}
    summary["version"] = getattr(ca, "__version__", None)
    summary["n_jobs"] = n_workers
    summary["level_scale"] = "1/r (compas_acoustics 1/(4 pi r) x 4 pi)"
    summary["closed"] = bool(geometry.is_closed)
    summary["volume_m3"] = float(geometry.volume)
    summary["sampling_rate"] = PYROOMACOUSTICS_SAMPLE_RATE
    summary["excluded_edges"] = len(settings.excluded_edges or [])
    if path_docs and all(doc is not None for doc in path_docs):
        from utils.acoustic_paths import merge_paths_docs

        paths = merge_paths_docs(path_docs)  # the run's own searches: no second pass
    else:
        paths = run_paths(pairs, offset, geometry, settings, summary.get("speed_of_sound"),
                          lambda text: progress(0.999, text), add_notes)
    return EngineRun(responses=responses, notes=notes, generation=summary, paths=paths)


def run_paths(pairs: list[dict], offset: np.ndarray, geometry, settings: EngineSettings,
              speed_of_sound, progress: Callable[[str], None], add_notes: Callable[[list[str]], None]) -> Optional[dict]:
    """The sound paths of a run searched again: the fallback when the installed compas_acoustics does not
    keep the run's own (``record_paths``). Image sources up to ``paths_order_of(settings)``, plus the
    diffracted paths when asked and the run diffracts. A failure is a note, never a failed run."""
    from services.acoustic_paths_service import compute_paths

    speed = float(speed_of_sound) if isinstance(speed_of_sound, (int, float)) else float(settings.sound_speed)
    try:
        doc = compute_paths(
            pairs, offset, geometry, paths_order_of(settings),
            diffraction=paths_diffracted(settings), excluded_edges=settings.excluded_edges, speed_of_sound=speed,
            progress=progress,
        )
    except Exception as exc:  # display only: the responses are already computed
        add_notes([f"The sound paths could not be stored: {exc}"])
        return None
    add_notes(doc["notes"])
    return doc
