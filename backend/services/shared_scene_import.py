"""Old shared scenes become projects that their old link opens: a one-time move before the switch to the model store,
run by ``scripts/import_shared_scene.py``.

Per share (a live row of the old ``model_shares`` table, exported to ``<export dir>/<share_id>/``):

1. The project goes to the private space of the user who made the link (``created_by``), else of the owner of its old
   workspace; when neither is a user, the share stops and the caller names a space.
2. ``shared_scene_convert`` builds model revision 1 from the export and converts ``soundscape.json`` and the JSON
   files of ``analysis/``; the scene must load as ``SoundscapeData`` and pass the share filter before anything is
   written. Other JSON files (results) are copied with their addresses rewritten and their object ids as they are.
3. Everything is written to a folder beside ``data/projects`` (same disk), then, in one database transaction, the folder
   is renamed into place, the project row, the model commit and the link with the OLD share id are added. A failure
   rolls the rows back and removes the folder: no half project remains.

The old scene folder (``data/soundscapes/<workspace>/<model>/``) and the export are only read. A share id that is a
project link already is skipped, so running again changes nothing. The old tables are read here and nowhere else.

A model with block instances cannot be rebuilt from the export (it does not place their copies): such a share is
skipped, and ``relink_shared_scene`` moves it instead into a project whose model the user uploaded (the real .3dm).
There the scene's ids reach the manifest through the GUIDs, its block copies every copy of their member
(``shared_scene_convert``), and the scene, its files and the link go into the existing project in one transaction
that also counts a save, so a tab open on the project gets a conflict instead of overwriting it.
"""

import json
import os
import re
import shutil
import sqlite3
from collections import Counter
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from config.constants import (
    APP_DB_PATH,
    GUID_PATTERN,
    SHARE_IMPORT_STAGING_DIRNAME,
    SOUNDSCAPE_DATA_DIR,
    SOUNDSCAPE_JSON_FILENAME,
    SPACE_ID_PATTERN,
)
from models.schemas import SoundscapeData
from services import paths
from services.metadata_store import MetadataStore, new_project_id
from services.model_import.rhino3dm_reader import read_block_members
from services.model_store import ModelStore
from services.project_archive import dump_json, is_json, is_safe_path, is_scene_file
from services.project_scene_files import ANALYSIS_SUBDIR
from services.project_scene_service import ProjectSceneService, SceneConflictError
from services.share_filter import filter_soundscape
from services.shared_scene_convert import (
    BlockTargets,
    ConversionReport,
    ModelReport,
    ObjectIds,
    block_targets,
    build_model,
    convert_file,
    convert_scene,
    count_instances,
    dropped_fields,
    project_name,
    read_export,
    rewrite_addresses,
    unconverted_references,
    visibility_summary,
)

_SHARE_FILE = "share.json"
_PARTIAL_SUFFIX = ".partial"
_DRY_RUN_SPACE = "0" * 32  # stands for a space that does not exist yet
_ID_IN_FILE_NAME = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32}")
_BACKUP_SUFFIX = ".backup"
_RHINO_EXTENSION = ".3dm"


class ShareImportError(Exception):
    """This share cannot be moved; the text says why and what to do."""


@dataclass
class OldShare:
    share_id: str
    workspace_id: str
    model_id: str
    created_by: str
    created_at: str


@dataclass
class BlockReport:
    """Blocks of a relinked share: the export's definition objects and the uploaded file's members."""
    instances: int = 0  # InstanceProxy lines of the export
    definition_objects: int = 0  # exported objects without GUID that have a box ("def-geo-…")
    matched: int = 0  # ... that are one member of the uploaded file
    ambiguous: int = 0  # ... that are any of several equal members
    unmatched: int = 0  # ... that are no member
    members: int = 0  # definition members of the uploaded file with copies in the model
    copies: int = 0  # their copies in the model


@dataclass
class ShareImportReport:
    share_id: str
    status: str = "failed"  # imported | relinked | skipped | dry_run | failed
    message: str = ""
    project_id: Optional[str] = None
    model: Optional[ModelReport] = None
    conversion: Optional[ConversionReport] = None
    schema_dropped: list[str] = field(default_factory=list)  # scene fields the current schema does not keep
    files_copied: int = 0
    bytes_copied: int = 0
    files_skipped: list[str] = field(default_factory=list)  # files of the old folder that belong to no scene
    # Old model ids left in the other JSON files (results; fields of analyses this script does not know), by file
    # kind and field. Results keep them: nothing a user sees reads their object ids (scattering_per_object, etc.).
    ids_left_in_files: Counter = field(default_factory=Counter)
    files_unreadable: list[str] = field(default_factory=list)  # JSON files that do not parse: copied as they are
    media_missing: list[str] = field(default_factory=list)  # files the scene names that the old folder lacks
    blocks: Optional[BlockReport] = None  # relink only

    @property
    def n_objects(self) -> int:
        return self.model.n_objects if self.model else 0

    @property
    def n_without_guid(self) -> int:
        return self.model.n_without_guid if self.model else 0

    @property
    def urls(self) -> tuple[str, str]:
        return f"/share/{self.share_id}", f"/app?project={self.project_id}"


# ── the old tables ───────────────────────────────────────────────────────
def _read_only(db_path: Path) -> sqlite3.Connection:
    return sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)


def read_old_share(db_path: Path, share_id: str) -> Optional[OldShare]:
    """The live (not revoked) link of the old app."""
    with closing(_read_only(db_path)) as db:
        row = db.execute(
            "SELECT share_id, workspace_id, model_id, created_by, created_at FROM model_shares "
            "WHERE share_id = ? AND revoked_at IS NULL", (share_id,)).fetchone()
    return OldShare(*row) if row else None


def find_owner(db_path: Path, share: OldShare) -> Optional[str]:
    """User hash of the link's maker; the old app wrote the workspace id instead when it had no user."""
    with closing(_read_only(db_path)) as db:
        def is_user(user_hash: Optional[str]) -> bool:
            return bool(user_hash) and db.execute(
                "SELECT 1 FROM users WHERE user_hash = ?", (user_hash,)).fetchone() is not None

        if is_user(share.created_by):
            return share.created_by
        row = db.execute("SELECT owner_hash FROM workspaces WHERE id = ?", (share.workspace_id,)).fetchone()
        return row[0] if row and is_user(row[0]) else None


def _space_exists(db_path: Path, space_id: str) -> bool:
    with closing(_read_only(db_path)) as db:
        return db.execute("SELECT 1 FROM users WHERE space_id = ?", (space_id,)).fetchone() is not None


def exported_share_ids(export_dir: Path) -> list[str]:
    return sorted(
        p.parent.name for p in export_dir.glob(f"*/{_SHARE_FILE}") if not p.parent.name.endswith(_PARTIAL_SUFFIX))


# ── one share ────────────────────────────────────────────────────────────
def import_shared_scene(
    metadata: MetadataStore,
    store: ModelStore,
    *,
    share_id: str,
    export_dir: Path,
    data_dir: Path,
    space_id: Optional[str] = None,
    dry_run: bool = False,
    allow_blocks: bool = False,
) -> ShareImportReport:
    """Move one share; never raises, the report says what happened. ``space_id`` names the owner's space by hand.
    ``data_dir`` holds the old ``app.db`` and ``soundscapes/``; the project goes under ``paths.PROJECTS_DATA_DIR``.
    A model with block instances is skipped unless ``allow_blocks`` (its copies would be lost): relink it."""
    report = ShareImportReport(share_id)
    try:
        _import(metadata, store, report, export_dir, Path(data_dir), space_id, dry_run, allow_blocks)
    except Exception as exc:  # one share failing must not stop the others
        _failed(report, exc)
        report.project_id = None
    return report


def _failed(report: ShareImportReport, exc: Exception) -> None:
    report.status, report.message = "failed", str(exc) if isinstance(exc, ShareImportError) else (
        f"{type(exc).__name__}: {exc}")


def _old_share(export_dir: Path, data_dir: Path, share_id: str) -> tuple[OldShare, Path, Path, Path]:
    """The old link, its export folder, its old scene folder and the old database."""
    db_path = data_dir / Path(APP_DB_PATH).name
    old = read_old_share(db_path, share_id)
    if old is None:
        raise ShareImportError("no live link with this id in the old table model_shares")
    folder = export_dir / share_id
    if not (folder / _SHARE_FILE).is_file():
        raise ShareImportError(f"not exported: {folder} has no {_SHARE_FILE}")
    scene_dir = data_dir / Path(SOUNDSCAPE_DATA_DIR).name / old.workspace_id / old.model_id
    if not (scene_dir / SOUNDSCAPE_JSON_FILENAME).is_file():
        raise ShareImportError("the old scene folder of this link has no soundscape.json")
    return old, folder, scene_dir, db_path


def _import(
    metadata: MetadataStore, store: ModelStore, report: ShareImportReport, export_dir: Path, data_dir: Path,
    space_id: Optional[str], dry_run: bool, allow_blocks: bool,
) -> None:
    share_id = report.share_id
    if metadata.find_project_share(share_id):
        report.status, report.message = "skipped", "the link opens a project already"
        return
    old, folder, scene_dir, db_path = _old_share(export_dir, data_dir, share_id)
    export = read_export(folder)
    instances = count_instances(export.lines)
    if instances and not allow_blocks:
        report.status, report.message = "skipped", (
            f"the model has {instances} block instances, whose copies the export does not place: upload its .3dm "
            f"to a project of the owner and run --share {share_id} --project <project id> (or --allow-blocks to "
            "convert it without them)")
        return

    space_id = _owner_space(metadata, db_path, old, space_id, dry_run)
    name = project_name(export)
    built = build_model(export, name)
    report.model = built.report
    project_id = new_project_id()
    old_scene = json.loads((scene_dir / SOUNDSCAPE_JSON_FILENAME).read_text(encoding="utf-8"))
    scene, report.conversion = convert_scene(
        old_scene, built.ids, project_id=project_id, space_id=space_id, name=name, workspace_id=old.workspace_id,
        model_id=old.model_id, loaded_version_id=(export.share.get("loaded_version") or {}).get("id"))
    saved = _checked_scene(report, scene)
    files = _files(report, old, scene_dir, old_scene)
    rewrite = {"project_id": project_id, "space_id": space_id, "workspace_id": old.workspace_id,
               "model_id": old.model_id}
    converted = _scan_json(report, files, built.ids, rewrite)
    if dry_run:
        report.status = "dry_run"
        return

    staging = _staging(share_id)
    target = paths.project_dir(space_id, project_id)
    moved = False
    try:
        _stage(staging, files, converted, rewrite, saved)
        for mesh_hash, blob in built.blobs.items():
            path = staging / paths.model_mesh_path(space_id, project_id, mesh_hash).relative_to(target)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(blob)

        model = built.model
        with metadata.transaction():
            if metadata.find_project_share(share_id):  # moved by another run meanwhile
                report.status, report.message = "skipped", "the link opens a project already"
                return
            if target.exists():
                raise ShareImportError(f"{target} exists already")
            target.parent.mkdir(parents=True, exist_ok=True)
            staging.rename(target)
            moved = True
            metadata.create_project(space_id, name, project_id=project_id, save_revision=1)
            store.commit(
                space_id, project_id, source=model.source, layers=model.layers, objects=model.objects, blobs={},
                warnings=model.warnings, n_skipped=model.n_skipped, base_revision=0)
            metadata.add_project_share(share_id, project_id, old.created_at)
    except BaseException:
        if moved:
            shutil.rmtree(target, ignore_errors=True)
        raise
    finally:
        _clean(staging)
    report.status, report.project_id = "imported", project_id


# ── one share into a project with the uploaded model ─────────────────────
def relink_shared_scene(
    metadata: MetadataStore,
    store: ModelStore,
    *,
    share_id: str,
    export_dir: Path,
    data_dir: Path,
    project_id: str,
    space_id: Optional[str] = None,
    source: Optional[Path] = None,
    replace_scene: bool = False,
    dry_run: bool = False,
) -> ShareImportReport:
    """Put the share's scene into ``project_id``, a project of the link's owner (or of ``space_id``) whose model is
    the uploaded file of the old Speckle model, and make the old link open it. Never raises.

    ``source``: the uploaded .3dm, when the project keeps no source file (block copies are found by reading it).
    ``replace_scene``: the project's saved scene may hold sounds, listeners or simulations, which are replaced."""
    report = ShareImportReport(share_id)
    try:
        _relink(metadata, store, report, export_dir, Path(data_dir), project_id, space_id, source, replace_scene,
                dry_run)
    except Exception as exc:
        _failed(report, exc)
    return report


def _relink(
    metadata: MetadataStore, store: ModelStore, report: ShareImportReport, export_dir: Path, data_dir: Path,
    project_id: str, space_id: Optional[str], source: Optional[Path], replace_scene: bool, dry_run: bool,
) -> None:
    share_id = report.share_id
    if metadata.find_project_share(share_id):
        raise ShareImportError("the link opens a project already")
    old, folder, scene_dir, db_path = _old_share(export_dir, data_dir, share_id)
    space_id = _owner_space(metadata, db_path, old, space_id, dry_run=True)
    project = metadata.get_project(space_id, project_id)
    if project is None:
        raise ShareImportError(f"project {project_id} is not in the space of the link's owner ({space_id}); name "
                               "the space with --space <space id>")
    if not project["model_revision"]:
        raise ShareImportError(f"project {project_id} has no model yet: upload the .3dm into it first")
    if metadata.get_project_share(project_id):
        raise ShareImportError(f"project {project_id} has a link already: revoke it in the app first")
    scenes = ProjectSceneService(metadata)
    current = scenes.read(space_id, project_id)
    if current is not None and not replace_scene and (
            current.sound_configs or current.receivers or current.grid_listeners or current.simulation_configs):
        raise ShareImportError(f"project {project_id} has a saved scene with sounds, listeners or simulations: "
                               "run with --replace-scene to replace it")
    base_revision = project["save_revision"]
    manifest = store.read_manifest(space_id, project_id)
    object_ids = {o.id for o in manifest.objects}
    export = read_export(folder, geometry=False)
    report.blocks = BlockReport(instances=count_instances(export.lines))
    blocks = None
    if report.blocks.instances:
        blocks = _block_targets(store, report.blocks, export.lines, space_id, project_id, source, object_ids,
                                manifest.source.scale_to_m)
    ids = ObjectIds.for_manifest(export.lines, {o.id: o.layer for o in manifest.objects}, manifest.layers,
                                 blocks=blocks)

    old_scene = json.loads((scene_dir / SOUNDSCAPE_JSON_FILENAME).read_text(encoding="utf-8"))
    scene, report.conversion = convert_scene(
        old_scene, ids, project_id=project_id, space_id=space_id, name=project["name"],
        workspace_id=old.workspace_id, model_id=old.model_id,
        loaded_version_id=(export.share.get("loaded_version") or {}).get("id"), head_revision=manifest.revision)
    saved = _checked_scene(report, scene)
    files = _files(report, old, scene_dir, old_scene)
    rewrite = {"project_id": project_id, "space_id": space_id, "workspace_id": old.workspace_id,
               "model_id": old.model_id}
    converted = _scan_json(report, files, ids, rewrite)
    report.project_id = project_id
    if dry_run:
        report.status = "dry_run"
        return

    staging = _staging(share_id)
    backup = staging.with_name(staging.name + _BACKUP_SUFFIX)
    target = paths.project_dir(space_id, project_id)
    placed: list[str] = []
    replaced: list[str] = []
    try:
        _stage(staging, files, converted, rewrite, saved)
        staged = sorted((p.relative_to(staging).as_posix() for p in staging.rglob("*") if p.is_file()),
                        key=lambda name: (name == SOUNDSCAPE_JSON_FILENAME, name))
        with metadata.transaction():
            if metadata.find_project_share(share_id):
                raise ShareImportError("the link opens a project already")
            try:
                scenes.check_revision(space_id, project_id, base_revision)
            except SceneConflictError:
                raise ShareImportError("the project's scene was saved meanwhile: run again") from None
            for name in staged:  # soundscape.json last: the scene names only files in place
                _place(staging / name, target / name, backup / name, placed, replaced, name)
            metadata.advance_save_revision(space_id, project_id)
            metadata.add_project_share(share_id, project_id, old.created_at)
    except BaseException:
        for name in placed:
            (target / name).unlink(missing_ok=True)
        for name in replaced:
            os.replace(backup / name, target / name)
        raise
    finally:
        _clean(staging, backup)
    report.status = "relinked"


def _block_targets(
    store: ModelStore, blocks: BlockReport, lines: list[dict], space_id: str, project_id: str,
    source: Optional[Path], object_ids: set[str], scale_to_m: float,
) -> BlockTargets:
    """Where the export's definition objects go: the members of the project's uploaded file, which must be the
    file of its head (every copy id it gives is in the manifest)."""
    path = source or store.source_file(space_id, project_id)
    if path is None or not Path(path).is_file():
        raise ShareImportError(f"project {project_id} keeps no uploaded file: name the uploaded .3dm with "
                               "--source <path>")
    if Path(path).suffix.lower() != _RHINO_EXTENSION:
        raise ShareImportError(f"{Path(path).name} is no .3dm file: block copies are found in the Rhino file")
    members = read_block_members(str(path))
    copies = {i for ids in members.copies.values() for i in ids}
    if not copies <= object_ids:
        raise ShareImportError(f"{len(copies - object_ids)} of the {len(copies)} block copies of {Path(path).name} are "
                               "not in the project's head manifest: it is not the file of the project's model")
    targets = block_targets(lines, members, scale_to_m=scale_to_m)
    blocks.definition_objects = sum(
        1 for line in lines if line.get("role") == "object" and line.get("bbox_min")
        and not re.fullmatch(GUID_PATTERN, (line.get("applicationId") or "").lower()))
    blocks.matched = sum(len(m) == 1 for m in targets.members.values())
    blocks.ambiguous = len(targets.members) - blocks.matched
    blocks.unmatched = blocks.definition_objects - len(targets.members)
    blocks.members, blocks.copies = len(members.copies), len(copies)
    return targets


def _place(source: Path, dest: Path, backup: Path, placed: list, replaced: list, name: str) -> None:
    if dest.exists():
        backup.parent.mkdir(parents=True, exist_ok=True)
        os.replace(dest, backup)
        replaced.append(name)
    dest.parent.mkdir(parents=True, exist_ok=True)
    os.replace(source, dest)
    placed.append(name)


# ── shared steps ─────────────────────────────────────────────────────────
def _checked_scene(report: ShareImportReport, scene: dict) -> dict:
    """The scene as it is saved; it must load and pass the share filter."""
    saved = SoundscapeData.model_validate(scene).model_dump()
    report.schema_dropped = dropped_fields(scene, saved)
    filter_soundscape(saved)
    return saved


def _files(report: ShareImportReport, old: OldShare, scene_dir: Path, old_scene: dict) -> list[tuple[str, Path]]:
    files, report.files_skipped = _scene_files(scene_dir)
    report.files_copied, report.bytes_copied = len(files), sum(path.stat().st_size for _, path in files)
    report.media_missing = _missing_media(old_scene, scene_dir, f"/{old.workspace_id}/{old.model_id}/")
    return files


def _missing_media(scene: object, scene_dir: Path, marker: str) -> list[str]:
    """Files of the old scene folder that the scene names by address but that are not there."""
    names: set[str] = set()

    def walk(node: object) -> None:
        if isinstance(node, dict):
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)
        elif isinstance(node, str) and marker in node:
            names.add(node.split(marker, 1)[1].split("?", 1)[0])

    walk(scene)
    return sorted(n for n in names if n and is_safe_path(n) and not (scene_dir / n).is_file())


def _staging(share_id: str) -> Path:
    staging = Path(paths.PROJECTS_DATA_DIR).parent / SHARE_IMPORT_STAGING_DIRNAME / share_id
    shutil.rmtree(staging, ignore_errors=True)  # left by a run that was killed
    return staging


def _stage(staging: Path, files: list[tuple[str, Path]], converted: dict, rewrite: dict, saved: dict) -> None:
    staging.mkdir(parents=True)
    for name_in_folder, source in files:
        if name_in_folder in converted:
            (staging / name_in_folder).parent.mkdir(parents=True, exist_ok=True)
            (staging / name_in_folder).write_bytes(dump_json(converted[name_in_folder]))
        else:
            _copy(source, staging / name_in_folder, rewrite)
    (staging / SOUNDSCAPE_JSON_FILENAME).write_bytes(dump_json(saved))


def _clean(*folders: Path) -> None:
    for folder in folders:
        shutil.rmtree(folder, ignore_errors=True)
    try:
        folders[0].parent.rmdir()  # only when no other share is being moved
    except OSError:
        pass


def _owner_space(
    metadata: MetadataStore, db_path: Path, old: OldShare, space_id: Optional[str], dry_run: bool
) -> str:
    if space_id:
        if not re.fullmatch(SPACE_ID_PATTERN, space_id) or not _space_exists(db_path, space_id):
            raise ShareImportError(f"--space {space_id!r} is not the space of any user")
        return space_id
    owner = find_owner(db_path, old)
    if owner is None:
        raise ShareImportError(
            "neither the maker of this link nor the owner of its workspace is a user of this app: "
            "name the space of the user who should get it with --space <space id> (scripts/list_users.py)")
    found = (metadata.get_user(owner) or {}).get("space_id")
    if found:
        return found
    # A user who has not opened the new app yet: their space is made as at their first request.
    return _DRY_RUN_SPACE if dry_run else metadata.ensure_space_id(owner)


def _scene_files(folder: Path) -> tuple[list[tuple[str, Path]], list[str]]:
    """The old folder's files that a project's scene holds (the project file's rule), except soundscape.json, and the
    paths of the others."""
    files, skipped = [], []
    for path in sorted(p for p in folder.rglob("*") if p.is_file()):
        name = path.relative_to(folder).as_posix()
        if name == SOUNDSCAPE_JSON_FILENAME:
            continue
        if is_safe_path(name) and is_scene_file(name):
            files.append((name, path))
        else:
            skipped.append(name)
    return files, skipped


def _scan_json(
    report: ShareImportReport, files: list[tuple[str, Path]], ids: ObjectIds, rewrite: dict
) -> dict[str, object]:
    """The scene's other JSON files: those of ``analysis/`` converted like the scene (returned by name, counted into
    ``report.conversion`` by file kind), and the old model ids that stay in any of them (by file kind and field)."""
    converted: dict[str, object] = {}
    for name, path in files:
        if not is_json(name):
            continue
        try:
            value = json.loads(path.read_bytes())
        except ValueError:
            report.files_unreadable.append(name)
            continue
        kind = _ID_IN_FILE_NAME.sub("*", name)
        if name.startswith(f"{ANALYSIS_SUBDIR}/"):
            converted[name], conversion = convert_file(value, ids, **rewrite)
            _add_conversion(report.conversion, conversion, kind)
            left = conversion.not_converted
        else:
            left = unconverted_references(value, ids, rewrite["project_id"], converted=False)
        for field_path, n in left.items():
            report.ids_left_in_files[f"{kind}: {field_path}"] += n
    return converted


def _add_conversion(total: Optional[ConversionReport], part: ConversionReport, kind: str) -> None:
    if total is None:
        return
    for name, value in vars(part).items():
        if isinstance(value, Counter) and name != "not_converted":  # not_converted: counted by the caller
            for field_path, n in value.items():
                getattr(total, name)[f"{kind}: {field_path}"] += n
    total.ambiguous += part.ambiguous
    total.partial_hides += part.partial_hides
    total.layer_choices += part.layer_choices


def _copy(source: Path, dest: Path, rewrite: dict) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if is_json(source.name):
        content = source.read_bytes()
        if rewrite["workspace_id"].encode() in content:
            try:
                value, _ = rewrite_addresses(json.loads(content), **rewrite)
            except ValueError:  # does not parse (counted in files_unreadable): as it is
                pass
            else:
                dest.write_bytes(dump_json(value))
                return
    shutil.copy2(source, dest)


def describe(report: ShareImportReport) -> str:
    """What the script prints for one share."""
    lines = [f"{report.share_id}: {report.status}" + (f" ({report.message})" if report.message else "")]
    if report.blocks:
        b = report.blocks
        lines.append(f"  blocks: {b.instances} instances; definition objects {b.definition_objects}: one member "
                     f"{b.matched}, one of equal members {b.ambiguous}, no member {b.unmatched}; members of the "
                     f"uploaded file {b.members} with {b.copies} copies")
    if report.model:
        m = report.model
        lines.append(f"  objects {m.n_objects} (without GUID {m.n_without_guid}, GUID taken twice "
                     f"{m.n_duplicate_guid}, nothing left {m.n_skipped})")
    if report.conversion:
        c = report.conversion
        lines.append(f"  ids rewritten {sum(c.rewritten.values())}, dropped {sum(c.dropped.values())}, "
                     f"conflicting keys {sum(c.conflicts.values())}, '#n' of a mesh with more than two owners "
                     f"{c.ambiguous}")
        lines += [f"    dropped {n:4d}  {path}" for path, n in sorted(c.dropped.items())]
        lines += [f"    conflict {n:3d}  {path}" for path, n in sorted(c.conflicts.items())]
        lines += [f"    left as is {n:2d}  {path} (model ids in a field this script does not know)"
                  for path, n in sorted(c.not_converted.items())]
        lines.append(f"  simulations: on the shared version {c.simulations_on_loaded}, outdated "
                     f"{c.simulations_outdated}, unknown {c.simulations_unknown}; addresses rewritten "
                     f"{c.urls_rewritten}, texts with the workspace id emptied {c.texts_emptied}")
        lines.append(f"  removed: {', '.join(c.removed_fields) or '-'}; not in the schema: "
                     f"{', '.join(report.schema_dropped) or '-'}")
        lines += _field_table(c)
        lines += [f"    {p.where}: hides all {p.copies} copies of {p.members} member(s), of which the old scene hid "
                  f"{p.copies_hidden} ({p.path})" for p in c.partial_hides]
        kept, total, approximated, lost, no_geometry = visibility_summary(c)
        lines.append(f"  visibility saves: {kept} of {total} references kept exactly, {approximated} approximated, "
                     f"{lost} lost; {no_geometry} name objects without geometry in the new model")
        node_paths = set(c.nodes_by_id) | set(c.nodes_by_name)
        unresolved = sum(n for path, n in c.dropped.items() if path in node_paths or path.endswith("node_ids[]"))
        lines.append(f"  region layers: node ids resolved by id {sum(c.nodes_by_id.values())}, by name "
                     f"{sum(c.nodes_by_name.values())}, unresolved {unresolved}")
        lines += [f"    {choice.where}: {choice.name!r} is {choice.candidates} layers; chose {choice.path} "
                  f"({choice.objects} of the selection's objects)" for choice in c.layer_choices]
        if c.kept_old_ids:
            lines.append(f"  kept under their old id (analysis boxes, objects involved; not in the model): "
                         f"{sum(c.kept_old_ids.values())}")
    lines += [f"    old ids left {n:5d}  {where}" for where, n in sorted(report.ids_left_in_files.items())]
    if report.files_unreadable:
        lines.append(f"  JSON files that do not parse, copied as they are: {', '.join(report.files_unreadable[:5])}")
    if report.status in ("imported", "dry_run"):
        lines.append(f"  files {report.files_copied} ({report.bytes_copied / 1e6:.1f} MB), not part of a scene "
                     f"{len(report.files_skipped)}" + (f": {', '.join(report.files_skipped[:5])}"
                                                       if report.files_skipped else ""))
    if report.media_missing:
        lines.append(f"  files the scene names that the old folder lacks: {len(report.media_missing)} ("
                     f"{', '.join(report.media_missing[:5])}{', ...' if len(report.media_missing) > 5 else ''})")
    if report.status in ("imported", "relinked"):
        lines.append(f"  {report.urls[0]}  {report.urls[1]}")
    return "\n".join(lines)


def _field_table(c: ConversionReport) -> list[str]:
    """Per field: references, resolved, without geometry, block copies (exact, partial), kept under the old id,
    unresolved (the "dropped" lines above)."""
    counters = (c.rewritten, c.no_geometry, c.blocks_exact, c.blocks_partial, c.kept_old_ids, c.dropped)
    fields = sorted({path for counter in counters for path, n in counter.items() if n})
    lines = ["  references by field: all / resolved / no geometry / block copies exact / partial / kept old id / "
             "unresolved"]
    for path in fields:
        values = [counter[path] for counter in counters]
        lines.append(f"    {sum(values):6d} {values[0]:6d} {values[1]:5d} {values[2]:6d} {values[3]:6d} {values[4]:5d} "
                     f"{values[5]:6d}  {path}")
    return lines
