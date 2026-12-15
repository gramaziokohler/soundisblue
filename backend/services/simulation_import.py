"""Import of a simulation bundle exported by compas_acoustics into a project (job ``simulation_import``).

The bundle (docs/plans/2026-12-15-simulation-exchange.md, "The bundle format") arrives as the upload's
``simulation.zip``: ``simulation.json``, ``irs/<source>__<receiver>.wav`` (float) and CA's ``.json`` sidecar of each.
Only ``simulation.json`` and the files its responses name are read; every entry must be a plain, safe path, and the
sizes are capped before anything is unpacked. The entries may also sit in one folder (a zipped bundle folder).

Each response is checked against the manifest (channels, rate), brought to the level of the app's own runs, which a
run's WAV holds in its samples (no separate level field): the peak-normalized WAV times the response's ``gain_to_raw``
(else the sidecar's normalization factor, never both), then ``CA_TO_APP_LEVEL_SCALE`` for a response on
compas_acoustics' package scale (``scale`` of the sidecar's generation metadata, else of the manifest's ``settings``),
converted from N3D to SN3D, measured untrimmed (``pair_metrics``), trimmed like a run's IRs and written as a float WAV
into the project's IR folder under a generated name. Positions come out in metres, Z up: the frame of the model store
and of every position in the scene.

Nothing here touches ``soundscape.json``: the page makes the simulation card, listeners, sound cards and materials of
the job's result (``SimulationImportResult``). A failed import removes the IR files it wrote.
"""

import io
import json
import math
import os
import re
import shutil
import stat
import zipfile
import zlib
from pathlib import Path, PurePosixPath
from typing import Callable, Iterator, Optional

import numpy as np
import soundfile as sf
from pydantic import ValidationError

from config.constants import (
    CA_TO_APP_LEVEL_SCALE,
    IR_FORMAT_BINAURAL,
    IR_FORMAT_FOA,
    IR_FORMAT_MONO,
    IR_FORMAT_SOA,
    IR_FORMAT_TOA,
    MODEL_UNITS_TO_M,
    PROJECT_FILES_URL_PREFIX,
    PROJECT_IR_SUBDIR,
    SIMULATION_BUNDLE_ACN,
    SIMULATION_BUNDLE_CA_PACKAGE_SCALE,
    SIMULATION_BUNDLE_CHUNK_BYTES,
    SIMULATION_BUNDLE_FORMAT,
    SIMULATION_BUNDLE_IR_FOLDER,
    SIMULATION_BUNDLE_MANIFEST,
    SIMULATION_BUNDLE_MAX_DIRECTORY_BYTES,
    SIMULATION_BUNDLE_MAX_ENTRIES,
    SIMULATION_BUNDLE_MAX_JSON_BYTES,
    SIMULATION_BUNDLE_MAX_UNPACKED_BYTES,
    SIMULATION_BUNDLE_N3D,
    SIMULATION_BUNDLE_SN3D,
    SIMULATION_BUNDLE_VERSIONS,
    SIMULATION_IMPORT_FILE_PREFIX,
    SIMULATION_IMPORT_ID_CHARS,
    SIMULATION_IMPORT_NAME_MAX_CHARS,
    SIMULATION_IMPORT_WARNINGS_MAX,
)
from models.schemas import (
    SimulationBundle,
    SimulationBundlePoint,
    SimulationBundleResponse,
    SimulationImportPair,
    SimulationImportResult,
    SoundscapeIRMetadata,
)
from services.compas_acoustics_engine import pair_metrics
from services.metadata_store import MetadataStore
from services.model_versions import ProjectNotFoundError
from services.paths import project_dir, upload_dir, upload_simulation_path
from services.project_archive import is_safe_path, megabytes
from services.upload_sessions import check_disk
from utils.audio_processing import trim_ir

Progress = Callable[[int, str], None]

_NOT_A_BUNDLE = (
    "This is not a simulation exported by compas_acoustics: simulation.json is missing or names another format.")
_UNSAFE_NAME = re.compile(r"[^A-Za-z0-9_-]")
_ENCRYPTED = 0x1  # flag bit of a ZIP entry
_WAV = ".wav"
_SIDECAR = ".json"
# Channels -> the app's IR format, as ImpulseResponseService.detect_ir_format
_CHANNELS_TO_FORMAT = {
    1: IR_FORMAT_MONO, 2: IR_FORMAT_BINAURAL, 4: IR_FORMAT_FOA, 9: IR_FORMAT_SOA, 16: IR_FORMAT_TOA}
_AMBISONIC_MIN_CHANNELS = 4


class SimulationImportError(Exception):
    """The bundle cannot be imported; the text is for the user."""


# ── the ZIP ──────────────────────────────────────────────────────────────
class _Bundle:
    """The checked entries of the open ZIP, by their path below the bundle's root."""

    def __init__(self, archive: zipfile.ZipFile, entries: dict[str, zipfile.ZipInfo]):
        self._archive = archive
        self._entries = entries

    def has(self, name: str) -> bool:
        return name in self._entries

    def read(self, name: str, max_bytes: Optional[int] = None) -> bytes:
        info = self._entries[name]
        if max_bytes is not None and info.file_size > max_bytes:
            raise _over(name, megabytes(info.file_size), megabytes(max_bytes))
        return b"".join(self._chunks(name, info))

    def _chunks(self, name: str, info: zipfile.ZipInfo) -> Iterator[bytes]:
        """Checked against the size the entry announces: never more is unpacked."""
        damaged = SimulationImportError(f"The simulation is damaged: {name[:100]!r} cannot be read.")
        size = 0
        try:
            with self._archive.open(info) as entry:
                while chunk := entry.read(SIMULATION_BUNDLE_CHUNK_BYTES):
                    size += len(chunk)
                    if size > info.file_size:
                        raise damaged
                    yield chunk
        except (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, RuntimeError):
            raise damaged from None
        if size != info.file_size:
            raise damaged


def _over(what: str, actual: str, limit: str) -> SimulationImportError:
    return SimulationImportError(f"{what} has {actual}; the limit is {limit}.")


def _open_zip(raw) -> zipfile.ZipFile:
    try:
        # ZipFile reads the whole list of entries into memory, so its size is checked first, as ZipFile finds it.
        end = zipfile._EndRecData(raw)
        if not end:
            raise SimulationImportError(_NOT_A_BUNDLE)
        if end[zipfile._ECD_SIZE] > SIMULATION_BUNDLE_MAX_DIRECTORY_BYTES:
            raise _over("The file list", megabytes(end[zipfile._ECD_SIZE]),
                        megabytes(SIMULATION_BUNDLE_MAX_DIRECTORY_BYTES))
        return zipfile.ZipFile(raw)
    except (zipfile.BadZipFile, NotImplementedError, OSError, ValueError):
        raise SimulationImportError(_NOT_A_BUNDLE) from None


def _is_plain(info: zipfile.ZipInfo, is_folder: bool) -> bool:
    """Not a link, a device or anything else that Unix zip programs can store. Others leave the type at 0."""
    kind = stat.S_IFMT(info.external_attr >> 16)
    return kind in (0, stat.S_IFDIR if is_folder else stat.S_IFREG)


def _checked_entries(archive: zipfile.ZipFile) -> dict[str, zipfile.ZipInfo]:
    """The files of the ZIP by path. Nothing has been unpacked when one of them is refused."""
    infos = archive.infolist()
    if len(infos) > SIMULATION_BUNDLE_MAX_ENTRIES:
        raise _over("The simulation", f"{len(infos):,} entries", f"{SIMULATION_BUNDLE_MAX_ENTRIES:,}")
    size = sum(info.file_size for info in infos)
    if size > SIMULATION_BUNDLE_MAX_UNPACKED_BYTES:
        raise _over("The simulation", megabytes(size), megabytes(SIMULATION_BUNDLE_MAX_UNPACKED_BYTES))
    entries: dict[str, zipfile.ZipInfo] = {}
    seen: set[str] = set()
    for info in infos:
        name = info.orig_filename  # ``filename`` is already cleaned: \ became / on Windows, a NUL cut it off
        is_folder = name.endswith("/")
        if not is_safe_path(name[:-1] if is_folder else name) or not _is_plain(info, is_folder):
            raise SimulationImportError(f"The simulation holds an unsafe entry: {name[:100]!r}.")
        if is_folder:
            continue
        if info.flag_bits & _ENCRYPTED or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise SimulationImportError("The simulation uses a compression or encryption that is not supported.")
        if name.lower() in seen:  # one file on Windows
            raise SimulationImportError(f"The simulation holds one file twice: {name[:100]!r}.")
        seen.add(name.lower())
        entries[name] = info
    return entries


def _rooted(entries: dict[str, zipfile.ZipInfo]) -> dict[str, zipfile.ZipInfo]:
    """The entries below the bundle's root: the ZIP's own, or its only folder when the bundle folder was zipped."""
    if SIMULATION_BUNDLE_MANIFEST in entries:
        return entries
    roots = {name[: -len(SIMULATION_BUNDLE_MANIFEST)] for name in entries
             if name.endswith(f"/{SIMULATION_BUNDLE_MANIFEST}") and name.count("/") == 1}
    if len(roots) != 1:
        raise SimulationImportError(_NOT_A_BUNDLE)
    root = roots.pop()
    return {name[len(root):]: info for name, info in entries.items() if name.startswith(root)}


# ── simulation.json ──────────────────────────────────────────────────────
def _read_manifest(content: bytes) -> SimulationBundle:
    try:
        data = json.loads(content)
    except (ValueError, RecursionError):
        raise SimulationImportError(f"{SIMULATION_BUNDLE_MANIFEST} cannot be read: it is not JSON.") from None
    if not isinstance(data, dict):
        raise SimulationImportError(f"{SIMULATION_BUNDLE_MANIFEST} must hold a JSON object.")
    if data.get("format") != SIMULATION_BUNDLE_FORMAT:
        raise SimulationImportError(_NOT_A_BUNDLE)
    version = data.get("version")
    if version not in SIMULATION_BUNDLE_VERSIONS:
        readable = ", ".join(str(v) for v in SIMULATION_BUNDLE_VERSIONS)
        raise SimulationImportError(
            f"This simulation has the format version {version}; Sound is blue reads version {readable}. "
            "Export it with the compas_acoustics version that matches the app, or wait for an app update.")
    try:
        return SimulationBundle.model_validate(data)
    except ValidationError as exc:
        error = exc.errors()[0]
        where = ".".join(str(part) for part in error["loc"]) or "the top level"
        raise SimulationImportError(
            f"{SIMULATION_BUNDLE_MANIFEST} does not follow the format at {where}: {error['msg']}.") from None


def _in_metres(bundle: SimulationBundle) -> SimulationBundle:
    """The bundle with every position in metres, Z up (Y up: ``(x, y, z) -> (x, -z, y)``, as the model import)."""
    scale = MODEL_UNITS_TO_M[bundle.length_unit]
    y_up = bundle.up_axis == "y"

    def moved(point: SimulationBundlePoint) -> SimulationBundlePoint:
        x, y, z = point.position
        if y_up:
            y, z = -z, y
        return point.model_copy(update={"position": [round(c * scale, 9) + 0.0 for c in (x, y, z)]})

    return bundle.model_copy(update={
        "length_unit": "m", "up_axis": "z",
        "sources": [moved(s) for s in bundle.sources], "receivers": [moved(r) for r in bundle.receivers]})


# ── one response ─────────────────────────────────────────────────────────
def _entry_of(response: SimulationBundleResponse) -> str:
    """The response's WAV: a plain ``.wav`` file of the ``irs`` folder."""
    path = PurePosixPath(response.file)
    if (not is_safe_path(response.file) or len(path.parts) != 2 or path.parts[0] != SIMULATION_BUNDLE_IR_FOLDER
            or path.suffix.lower() != _WAV):
        raise SimulationImportError(
            f"The response {response.file[:100]!r} must be a {_WAV} file of the {SIMULATION_BUNDLE_IR_FOLDER} folder.")
    return response.file


def _check_layout(response: SimulationBundleResponse) -> None:
    """Channel count and ambisonic conventions this app plays."""
    name = response.file[:100]
    if response.channels not in _CHANNELS_TO_FORMAT:
        raise SimulationImportError(
            f"{name}: {response.channels} channels are not supported "
            f"(only {', '.join(str(n) for n in _CHANNELS_TO_FORMAT)}).")
    if response.channels < _AMBISONIC_MIN_CHANNELS:
        return
    if (response.channel_order or SIMULATION_BUNDLE_ACN).lower() != SIMULATION_BUNDLE_ACN:
        raise SimulationImportError(
            f"{name}: the channel order {response.channel_order!r} is not supported; export it in ACN order.")
    if (response.normalization or SIMULATION_BUNDLE_SN3D).lower() not in (SIMULATION_BUNDLE_SN3D, SIMULATION_BUNDLE_N3D):
        raise SimulationImportError(
            f"{name}: the normalization {response.normalization!r} is not supported; export SN3D or N3D.")


def _read_wav(bundle: _Bundle, name: str, response: SimulationBundleResponse) -> np.ndarray:
    """(samples, channels) float64, as announced by the manifest."""
    try:
        data, fs = sf.read(io.BytesIO(bundle.read(name)), dtype="float64", always_2d=True)
    except (RuntimeError, ValueError, TypeError, sf.LibsndfileError):
        raise SimulationImportError(f"{name[:100]} cannot be read as a WAV file.") from None
    if data.shape[1] != response.channels:
        raise SimulationImportError(
            f"{name[:100]} has {data.shape[1]} channel(s), but {SIMULATION_BUNDLE_MANIFEST} announces "
            f"{response.channels} channels.")
    if fs != response.sample_rate:
        raise SimulationImportError(
            f"{name[:100]} has {fs} Hz, but {SIMULATION_BUNDLE_MANIFEST} announces {response.sample_rate} Hz.")
    if not np.all(np.isfinite(data)):
        raise SimulationImportError(f"{name[:100]} holds values that are not numbers.")
    return data


def _read_sidecar(bundle: _Bundle, wav_name: str) -> Optional[dict]:
    """CA's metadata of the response, or None when it is missing or unreadable."""
    name = wav_name[: -len(_WAV)] + _SIDECAR
    if not bundle.has(name):
        return None
    try:
        data = json.loads(bundle.read(name, SIMULATION_BUNDLE_MAX_JSON_BYTES))
    except (ValueError, RecursionError):
        return None
    return data if isinstance(data, dict) else None


def _gain_to_raw(response: SimulationBundleResponse, sidecar: Optional[dict]) -> Optional[float]:
    """Factor from the WAV to the simulated level: the manifest's, else the sidecar's; None when neither says."""
    if response.gain_to_raw is not None:
        return float(response.gain_to_raw)
    normalization = sidecar.get("normalization") if sidecar else None
    if isinstance(normalization, dict) and normalization.get("wav_normalized"):
        factor = normalization.get("factor")
        if isinstance(factor, (int, float)) and math.isfinite(factor) and factor > 0:
            return float(factor)
    return None


def _at_app_level(
    data: np.ndarray, gain: Optional[float], sidecar: Optional[dict], settings: dict,
) -> tuple[np.ndarray, Optional[dict]]:
    """The response at the level of the app's runs, and the generation metadata ``pair_metrics`` may use (only for
    a response on compas_acoustics' package scale, the scale that metadata describes)."""
    if gain is not None:
        data = data * gain
    generation = sidecar.get("generation") if sidecar else None
    if not isinstance(generation, dict):
        generation = settings  # the manifest's settings are the responses' generation metadata
    if gain is not None and generation.get("scale") == SIMULATION_BUNDLE_CA_PACKAGE_SCALE:
        return data * CA_TO_APP_LEVEL_SCALE, generation
    return data, None


def _as_sn3d(data: np.ndarray, response: SimulationBundleResponse) -> np.ndarray:
    """N3D -> SN3D: ACN channel k of degree l = floor(sqrt(k)) divided by sqrt(2 l + 1)."""
    if response.channels < _AMBISONIC_MIN_CHANNELS or (response.normalization or "").lower() != SIMULATION_BUNDLE_N3D:
        return data
    degrees = np.floor(np.sqrt(np.arange(data.shape[1])))
    return data / np.sqrt(2.0 * degrees + 1.0)


def _safe(value: str) -> str:
    """A file name part: letters, digits, ``_`` and ``-`` only."""
    return _UNSAFE_NAME.sub("_", value)[:SIMULATION_IMPORT_NAME_MAX_CHARS] or "x"


def _file_names(import_id: str, responses: list[SimulationBundleResponse]) -> list[str]:
    """``simimport_<import id start>_<receiver>_<source>.wav`` per response, the same on every run of the job; ids
    that become the same name get a number."""
    prefix = f"{SIMULATION_IMPORT_FILE_PREFIX}{import_id[:SIMULATION_IMPORT_ID_CHARS]}"
    names, taken = [], set()
    for response in responses:
        stem = f"{prefix}_{_safe(response.receiver_id)}_{_safe(response.source_id)}"
        name, n = f"{stem}{_WAV}", 1
        while name.lower() in taken:
            n += 1
            name = f"{stem}_{n}{_WAV}"
        taken.add(name.lower())
        names.append(name)
    return names


def _write_wav(path: Path, data: np.ndarray, fs: int) -> None:
    staged = path.with_name(f"{path.name}.tmp")
    sf.write(str(staged), data.astype(np.float32), fs, format="WAV", subtype="FLOAT")
    os.replace(staged, path)


# ── the job ──────────────────────────────────────────────────────────────
def import_simulation(
    metadata: MetadataStore, space_id: str, project_id: str, upload_id: str, file_name: str, progress: Progress,
) -> dict:
    """Check the uploaded bundle and put its responses into the project's IR folder. Returns the job's result
    (``SimulationImportResult``); a run again after a kill writes the same files."""
    if metadata.get_project(space_id, project_id) is None:
        raise ProjectNotFoundError(project_id)
    file = upload_simulation_path(space_id, upload_id)
    if not file.is_file():
        raise SimulationImportError("The uploaded file is no longer on the server. Upload it again.")
    progress(5, "Checking the simulation...")
    with open(file, "rb") as raw, _open_zip(raw) as archive:
        entries = _rooted(_checked_entries(archive))
        bundle = _Bundle(archive, entries)
        manifest = _read_manifest(bundle.read(SIMULATION_BUNDLE_MANIFEST, SIMULATION_BUNDLE_MAX_JSON_BYTES))
        names = [_entry_of(response) for response in manifest.responses]
        for response, name in zip(manifest.responses, names):
            _check_layout(response)
            if not bundle.has(name):
                raise SimulationImportError(f"The response file {name[:100]!r} is missing from the simulation.")
        check_disk(sum(entries[name].file_size for name in names))
        pairs, warnings = _import_responses(bundle, manifest, names, space_id, project_id, upload_id, progress)
    result = SimulationImportResult(
        project_id=project_id, import_id=upload_id, file_name=file_name, bundle=_in_metres(manifest), irs=pairs,
        warnings=warnings[:SIMULATION_IMPORT_WARNINGS_MAX])
    shutil.rmtree(upload_dir(space_id, upload_id), ignore_errors=True)
    progress(100, "Imported")
    return result.model_dump()


def _import_responses(
    bundle: _Bundle, manifest: SimulationBundle, names: list[str], space_id: str, project_id: str, import_id: str,
    progress: Progress,
) -> tuple[list[SimulationImportPair], list[str]]:
    """Write every response; a failure removes the files written."""
    ir_dir = project_dir(space_id, project_id) / PROJECT_IR_SUBDIR
    media = f"{PROJECT_FILES_URL_PREFIX}/{space_id}/{project_id}/{PROJECT_IR_SUBDIR}"
    source_names = {s.id: s.name or s.id for s in manifest.sources}
    receiver_names = {r.id: r.name or r.id for r in manifest.receivers}
    targets = _file_names(import_id, manifest.responses)
    pairs, written, without_level = [], [], 0
    try:
        for k, (response, name, target) in enumerate(zip(manifest.responses, names, targets)):
            progress(10 + 85 * k // max(1, len(names)), f"Importing response {k + 1} of {len(names)}...")
            sidecar = _read_sidecar(bundle, name)
            gain = _gain_to_raw(response, sidecar)
            without_level += gain is None
            data, generation = _at_app_level(_read_wav(bundle, name, response), gain, sidecar, manifest.settings)
            data = _as_sn3d(data, response)
            label = f"{response.source_id}->{response.receiver_id}"
            metrics = pair_metrics(data, generation, label, fs=response.sample_rate) or {}
            trimmed = trim_ir(data, response.sample_rate)
            ir_dir.mkdir(parents=True, exist_ok=True)
            path = ir_dir / target
            written.append(path)
            _write_wav(path, trimmed, response.sample_rate)
            ambisonic = response.channels >= _AMBISONIC_MIN_CHANNELS
            ir = SoundscapeIRMetadata(
                id=target[: -len(_WAV)], url=f"{media}/{target}", filename=target,
                name=f"{source_names[response.source_id]} - {receiver_names[response.receiver_id]}",
                format=_CHANNELS_TO_FORMAT[response.channels], channels=response.channels,
                original_channels=response.channels, sample_rate=response.sample_rate,
                duration=len(trimmed) / response.sample_rate, file_size=path.stat().st_size,
                normalization_convention="SN3D" if ambisonic else None, channel_ordering="ACN" if ambisonic else None,
                peak_amplitude=float(np.max(np.abs(trimmed))) if trimmed.size else 0.0,
                acoustic_parameters=metrics.get("acoustic_parameters"),
                acoustic_parameters_bands=metrics.get("acoustic_parameters_bands"))
            pairs.append(SimulationImportPair(source_id=response.source_id, receiver_id=response.receiver_id, ir=ir))
    except BaseException:
        for path in written:
            path.unlink(missing_ok=True)
            path.with_name(f"{path.name}.tmp").unlink(missing_ok=True)
        raise
    warnings = []
    if without_level:
        warnings.append(
            f"{without_level} of {len(names)} responses came without their level (no gain_to_raw, no {_SIDECAR} file "
            "beside the WAV): they are used as they are, so their levels may not match each other.")
    return pairs, warnings
