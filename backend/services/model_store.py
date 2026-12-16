"""The app's own model geometry: revisions, versions and storage of every project (plan: §2.4, §2.12, §2.13 of
``docs/plans/2026-12-14-local-models.md``).

Mesh blobs and manifests are files (``model_files.py``), revisions are rows (``metadata_store.py``), and the
database write lock (``MetadataStore.transaction()``) decides every race between the API and the workers:

- a commit writes its files first, then checks under the lock that the head did not move and that every blob it
  needs is still there, and only then adds its row;
- files are deleted under the same lock, and only when no row needs them. A blob another commit is about to use is
  therefore either seen here as used, or seen there as missing and written again.

All methods block (files, SQLite): call them from a worker or a thread, not from the event loop.
"""

import shutil
import sqlite3
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterable, Iterator, Mapping, Optional, Sequence

from config.constants import (
    MODEL_COMMIT_ATTEMPTS,
    MODEL_STORAGE_LIMIT_BYTES,
)
from models.schemas import (
    ModelLayer,
    ModelManifest,
    ModelMaterial,
    ModelObject,
    ModelSource,
    ModelStats,
    ModelWarning,
    ProjectRevisionInfo,
)
from services.metadata_store import MetadataStore
from services.model_content import BlobSizes, check_blobs, check_content, sizes_of
from services.model_files import ModelFiles, publish, remove_files
from services.model_geometry import build_geometry, select_objects
from services.model_sweep import sweep
from services.model_versions import (
    GeometryDeletedError,
    LatestVersionError,
    MissingBlobsError,
    ModelDiff,
    ModelStoreBusyError,
    ProjectNotFoundError,
    ProjectUsage,
    RevisionNotFoundError,
    RevisionUse,
    StaleRevisionError,
    StorageLimitError,
    StorageUsage,
    VersionInUseError,
    VersionUsage,
    diff_manifests,
    live_rows,
    newest_per_version,
    retired_rows,
)

# (space_id, project_id) -> revision numbers; a lookup of simulated revisions may answer None: nobody can tell
RevisionLookup = Callable[[str, str], Iterable[int]]
SimulatedLookup = Callable[[str, str], Optional[Iterable[int]]]
# (space_id, project_id) -> revision -> number of saved simulations; None: nobody can tell
SimulationCounts = Callable[[str, str], Optional[Mapping[int, int]]]


class _Retry(Exception):
    """What the commit prepared before the lock no longer holds."""


class ModelStore:
    """One per process, next to its ``MetadataStore``.

    ``revisions_in_use`` names the revisions queued or running jobs read, ``simulated_revisions`` those a saved
    simulation ran on. A process that commits or deletes gets both from ``model_use.open_model_store``. Without them
    no revision counts as in use, and each one counts as possibly simulated: a retired revision then keeps its
    manifest, which is small and cannot be recreated. ``simulation_counts`` only informs: ``usage`` shows it.
    """

    def __init__(
        self,
        metadata: MetadataStore,
        *,
        revisions_in_use: Optional[RevisionLookup] = None,
        simulated_revisions: Optional[SimulatedLookup] = None,
        simulation_counts: Optional[SimulationCounts] = None,
        limit_bytes: int = MODEL_STORAGE_LIMIT_BYTES,
    ):
        self._metadata = metadata
        self._revisions_in_use = revisions_in_use
        self._simulated_revisions = simulated_revisions
        self._simulation_counts = simulation_counts
        self._limit_bytes = limit_bytes

    @contextmanager
    def _write_lock(self) -> Iterator[None]:
        """One database transaction that no other thread or process can interleave with."""
        try:
            with self._metadata.transaction():
                yield
        except sqlite3.OperationalError as e:
            if "locked" not in str(e):
                raise
            raise ModelStoreBusyError("another process kept the database locked") from e

    # ── lookups ──────────────────────────────────────────────────────────
    def _project(self, space_id: str, project_id: str) -> dict:
        project = self._metadata.get_project(space_id, project_id)
        if project is None:
            raise ProjectNotFoundError(project_id)
        return project

    def _in_use(self, space_id: str, project_id: str) -> set[int]:
        return set(self._revisions_in_use(space_id, project_id)) if self._revisions_in_use else set()

    def _use(self, space_id: str, project_id: str) -> RevisionUse:
        # Jobs first: one that finishes between the two lookups is then still protected by the first.
        in_use = self._in_use(space_id, project_id)
        simulated = self._simulated_revisions(space_id, project_id) if self._simulated_revisions else None
        return RevisionUse(in_use, None if simulated is None else set(simulated))

    def _revision_row(self, project: dict, revision: Optional[int]) -> dict:
        """Row of a revision (default: the head)."""
        number = project["model_revision"] if revision is None else revision
        row = self._metadata.get_project_revision(project["project_id"], number) if number else None
        if row is None:
            raise RevisionNotFoundError(f"project {project['project_id']} has no revision {number}")
        return row

    def _version_row(self, rows: list[dict], version: int) -> dict:
        """The version's newest revision; refuses a version that has no geometry left."""
        row = next((r for r in newest_per_version(rows) if r["version"] == version), None)
        if row is None:
            raise RevisionNotFoundError(f"there is no version {version}")
        if row["geometry_deleted"]:
            raise GeometryDeletedError(f"the geometry of version {version} was deleted")
        return row

    # ── blobs and manifests ──────────────────────────────────────────────
    def blob_exists(self, space_id: str, project_id: str, mesh_hash: str) -> bool:
        return ModelFiles(space_id, project_id).blob_path(mesh_hash).is_file()

    def write_blobs(self, space_id: str, project_id: str, blobs: dict[str, bytes]) -> set[str]:
        """Store blobs ahead of a commit that names them; returns the hashes that were new. Blobs no commit
        names are removed after MODEL_ORPHAN_MIN_AGE_S (constants)."""
        self._project(space_id, project_id)
        check_blobs(blobs)
        return ModelFiles(space_id, project_id).write_blobs(blobs)

    def read_blobs(self, space_id: str, project_id: str, hashes: Iterable[str]) -> dict[str, bytes]:
        """``{hash: blob}``, read in parallel; MissingBlobsError names the absent ones."""
        return ModelFiles(space_id, project_id).read_blobs(hashes)

    def read_manifest(self, space_id: str, project_id: str, revision: Optional[int] = None) -> ModelManifest:
        """Manifest of a revision (default: the head), also when its geometry was deleted."""
        row = self._revision_row(self._project(space_id, project_id), revision)
        try:
            return ModelFiles(space_id, project_id).read_manifest(row["revision"])
        except FileNotFoundError:  # retired by another process since its row was read
            raise RevisionNotFoundError(f"revision {row['revision']} was just removed") from None

    def source_file(self, space_id: str, project_id: str) -> Optional[Path]:
        """The last uploaded file, for a re-import with other units."""
        return ModelFiles(space_id, project_id).source()

    def diff(self, space_id: str, project_id: str, revision_a: int, revision_b: int) -> ModelDiff:
        a, b = (self.read_manifest(space_id, project_id, r) for r in (revision_a, revision_b))
        return diff_manifests(a, b)

    # ── commit ───────────────────────────────────────────────────────────
    def commit(
        self,
        space_id: str,
        project_id: str,
        *,
        source: ModelSource,
        layers: Sequence[ModelLayer],
        objects: Sequence[ModelObject],
        blobs: Mapping[str, bytes],
        warnings: Sequence[ModelWarning] = (),
        n_skipped: int = 0,
        base_revision: Optional[int] = None,
        session_id: Optional[str] = None,
        source_file: Optional[Path] = None,
        materials: Sequence[ModelMaterial] = (),
    ) -> ProjectRevisionInfo:
        """Make this content the project's new head, or raise and change nothing.

        ``blobs`` holds the meshes that may not be stored yet; objects can also name stored ones. With
        ``base_revision`` the commit is refused (StaleRevisionError) unless that is still the head, 0 meaning "no
        model yet"; without it the commit replaces whatever the head is. ``source_file`` is copied to become the
        project's kept source file. Consecutive commits with one ``session_id`` form one version.
        """
        self._check_base(self._project(space_id, project_id), base_revision)
        check_content(layers, objects, check_blobs(blobs), materials)
        files = ModelFiles(space_id, project_id)
        required = sizes_of(objects)
        blobs = {h: blob for h, blob in blobs.items() if h in required}
        stats = ModelStats(n_objects=len(objects), n_triangles=sum(o.n_triangles for o in objects), n_skipped=n_skipped)

        def manifest(head: Optional[int]) -> ModelManifest:
            return ModelManifest(
                project_id=project_id, revision=(head or 0) + 1, parent_revision=head,
                created_at=datetime.now(timezone.utc).isoformat(), source=source, layers=list(layers),
                objects=list(objects), materials=list(materials), warnings=list(warnings), stats=stats)

        obstacle: Optional[Exception] = None
        try:
            for _ in range(MODEL_COMMIT_ATTEMPTS):
                files.write_blobs(blobs)
                try:
                    info, retired = self._commit_once(
                        space_id, project_id, files, manifest, required, set(blobs), base_revision, session_id,
                        source_file)
                    break
                except (_Retry, ModelStoreBusyError, PermissionError) as e:  # PermissionError: file open elsewhere
                    obstacle = e
            else:
                raise ModelStoreBusyError(f"project {project_id} is being changed by other writers") from obstacle
        except BaseException as e:
            # All of ours, also after a disk error halfway: the sweep spares what a revision needs.
            sweep(self._metadata, space_id, project_id, set(blobs))
            if isinstance(e, FileNotFoundError):
                self._project(space_id, project_id)  # the folder went with its project: say that instead
            raise
        sweep(self._metadata, space_id, project_id, retired)
        return info

    @staticmethod
    def _check_base(project: dict, base_revision: Optional[int]) -> None:
        head = project["model_revision"]
        if base_revision is not None and base_revision != (head or 0):
            raise StaleRevisionError(head)

    def _commit_once(
        self,
        space_id: str,
        project_id: str,
        files: ModelFiles,
        make_manifest: Callable[[Optional[int]], ModelManifest],
        required: dict[str, int],
        provided: set[str],
        base_revision: Optional[int],
        session_id: Optional[str],
        source_file: Optional[Path],
    ) -> tuple[ProjectRevisionInfo, set[str]]:
        """One attempt; returns the new revision and the hashes of the versions it retired."""
        head = self._project(space_id, project_id)["model_revision"]
        use = self._use(space_id, project_id)
        sizes = BlobSizes(files)
        sizes.load(self._metadata.list_project_revisions(project_id))
        manifest = make_manifest(head)
        sizes.add(manifest.revision, required)
        staged = [files.stage_manifest(manifest)]
        try:
            if source_file:
                staged.append(files.stage_source(source_file))
            with self._write_lock():
                project = self._project(space_id, project_id)
                self._check_base(project, base_revision)
                if project["model_revision"] != head:
                    raise _Retry
                stored = files.blobs()
                missing = [h for h, size in required.items() if h not in stored or stored[h].size != size]
                if missing:
                    raise _Retry if provided.issuperset(missing) else MissingBlobsError(
                        [h for h in missing if h not in provided])

                rows = self._metadata.list_project_revisions(project_id)
                self._metadata.insert_project_revision(
                    project_id, manifest.revision, parent_revision=head, version=_next_version(rows, session_id),
                    session_id=session_id, source_kind=manifest.source.kind, file_name=manifest.source.file_name,
                    n_objects=manifest.stats.n_objects, n_triangles=manifest.stats.n_triangles,
                    created_at=manifest.created_at)
                rows = self._metadata.list_project_revisions(project_id)
                info = ProjectRevisionInfo(**rows[0])
                before = sizes.union(rows)
                rows = self._retire(project_id, rows, retired_rows(rows, use), use)
                after = sizes.union(rows)
                current_source = files.source()
                source_bytes = (staged[1] if source_file else current_source).stat().st_size if (
                    source_file or current_source) else 0
                self._check_limit(space_id, project, sum(after.values()) + source_bytes)
                self._metadata.set_project_model(
                    space_id, project_id, manifest.revision, sum(after.values()) + source_bytes)
                # Last, so that nothing but the database commit can still fail. The source file has no row of its
                # own and is therefore the very last.
                publish(staged[0], files.manifest_path(manifest.revision))
                if source_file:
                    publish(staged[1], files.source_path(source_file))
        finally:
            remove_files(staged)
        return info, before.keys() - after.keys()

    def _check_limit(self, space_id: str, project: dict, new_bytes: int) -> None:
        """Refuse to grow past the limit. A commit that adds nothing passes even in a full space."""
        used = self._metadata.space_model_bytes(space_id)
        needed = new_bytes - project["model_bytes"]
        if needed > 0 and used + needed > self._limit_bytes:
            raise StorageLimitError(needed, used, self._limit_bytes)

    def _retire(self, project_id: str, rows: list[dict], retired: list[dict], use: RevisionUse) -> list[dict]:
        """Take the geometry of ``retired`` away, keeping the manifests simulations need; returns the rows left.
        Also drops the manifests that only a simulation kept and no simulation needs any more."""
        gone = {r["revision"] for r in retired}
        for row in rows:
            revision = row["revision"]
            if revision not in gone and not row["geometry_deleted"]:
                continue
            if use.needs_manifest(revision) or revision in use.in_use:
                if revision in gone:
                    self._metadata.mark_revision_geometry_deleted(project_id, revision)
            else:
                self._metadata.delete_project_revision(project_id, revision)
        return self._metadata.list_project_revisions(project_id)

    # ── versions ─────────────────────────────────────────────────────────
    def list_versions(self, space_id: str, project_id: str) -> list[ProjectRevisionInfo]:
        """One entry per version, newest first; those with ``geometry_deleted`` only have their manifest left."""
        self._project(space_id, project_id)
        rows = self._metadata.list_project_revisions(project_id)
        return [ProjectRevisionInfo(**r) for r in newest_per_version(rows)]

    def restore(self, space_id: str, project_id: str, version: int) -> ProjectRevisionInfo:
        """Make an older version the latest: a new version with the same blobs."""
        project = self._project(space_id, project_id)
        row = self._version_row(self._metadata.list_project_revisions(project_id), version)
        if row["revision"] == project["model_revision"]:
            raise LatestVersionError(f"version {version} is already the latest")
        manifest = self.read_manifest(space_id, project_id, row["revision"])
        return self.commit(
            space_id, project_id, source=manifest.source.model_copy(update={"kind": "restore"}),
            layers=manifest.layers, objects=manifest.objects, blobs={}, warnings=manifest.warnings,
            n_skipped=manifest.stats.n_skipped, materials=manifest.materials)

    def delete_version(self, space_id: str, project_id: str, version: int) -> int:
        """Delete one older version; returns the bytes freed."""
        return self.free(space_id, versions=[(project_id, version)])

    # ── storage ──────────────────────────────────────────────────────────
    def check_not_full(self, space_id: str, needed_bytes: int = 1) -> None:
        """StorageLimitError when ``needed_bytes`` more do not fit, before anybody spends time on them. Only the
        commit decides: others can commit in between."""
        used = self._metadata.space_model_bytes(space_id)
        if needed_bytes > 0 and used + needed_bytes > self._limit_bytes:
            raise StorageLimitError(needed_bytes, used, self._limit_bytes)

    def usage(self, space_id: str) -> StorageUsage:
        """Model storage of the space, per project (largest first) and per version."""
        projects = [self._project_usage(space_id, p) for p in self._metadata.list_projects(space_id)]
        projects.sort(key=lambda p: p.model_bytes, reverse=True)
        return StorageUsage(sum(p.model_bytes for p in projects), self._limit_bytes, projects)

    def _project_usage(self, space_id: str, project: dict) -> ProjectUsage:
        project_id = project["project_id"]
        files, in_use = ModelFiles(space_id, project_id), self._in_use(space_id, project_id)
        simulations = self._simulation_counts(space_id, project_id) if self._simulation_counts else None
        sizes = BlobSizes(files)
        sizes.load(self._metadata.list_project_revisions(project_id))
        with self._write_lock():  # no manifest can be retired between the rows and the sizes
            all_rows = self._metadata.list_project_revisions(project_id)
            rows = live_rows(all_rows)
            blobs = {v: sizes.union([r for r in rows if r["version"] == v]) for v in {r["version"] for r in rows}}
            source = files.source()
            source_bytes = source.stat().st_size if source else 0
        users = Counter(h for version_blobs in blobs.values() for h in version_blobs)
        versions = [
            VersionUsage(
                version=row["version"], revision=row["revision"], created_at=row["created_at"],
                file_name=row["file_name"], bytes=sum(blobs[row["version"]].values()),
                freeable_bytes=sum(size for h, size in blobs[row["version"]].items() if users[h] == 1),
                in_use=any(r["revision"] in in_use for r in rows if r["version"] == row["version"]),
                # Also runs on a revision of the version that a later push replaced.
                n_simulations=None if simulations is None else sum(
                    simulations.get(r["revision"], 0) for r in all_rows if r["version"] == row["version"]))
            for row in newest_per_version(rows)
        ]
        return ProjectUsage(project_id, project["name"], project["model_bytes"], source_bytes, versions)

    def free(
        self,
        space_id: str,
        *,
        versions: Iterable[tuple[str, int]] = (),
        project_ids: Iterable[str] = (),
        dry_run: bool = False,
    ) -> int:
        """Delete older versions (``(project_id, version)``) and whole projects; returns the model bytes freed.

        All or nothing: one refused entry (latest version, geometry a job reads, not in this space) refuses the
        selection. ``dry_run`` does the same checks and arithmetic and deletes nothing. Deleting a project removes
        its whole folder, sounds and results included; only its model bytes are counted.
        """
        doomed_projects = set(project_ids)
        selected: dict[str, set[int]] = {}
        for project_id, version in versions:
            if project_id not in doomed_projects:
                selected.setdefault(project_id, set()).add(version)
        use, sizes = {}, {}
        for project_id in doomed_projects | selected.keys():
            self._project(space_id, project_id)
            use[project_id] = self._use(space_id, project_id)
            sizes[project_id] = BlobSizes(ModelFiles(space_id, project_id))
            sizes[project_id].load(self._metadata.list_project_revisions(project_id))

        freed = 0
        retired: dict[str, set[str]] = {}
        with self._write_lock():
            for project_id in doomed_projects:
                freed += self._free_project(space_id, project_id, use[project_id], sizes[project_id], dry_run)
            for project_id, numbers in selected.items():
                blobs = self._free_versions(space_id, project_id, numbers, use[project_id], sizes[project_id], dry_run)
                retired[project_id] = set(blobs)
                freed += sum(blobs.values())
        if not dry_run:
            for project_id in doomed_projects:
                shutil.rmtree(ModelFiles(space_id, project_id).dir.parent, ignore_errors=True)
            for project_id, hashes in retired.items():
                sweep(self._metadata, space_id, project_id, hashes)
        return freed

    def _free_project(self, space_id: str, project_id: str, use: RevisionUse, sizes: BlobSizes, dry_run: bool) -> int:
        self._project(space_id, project_id)
        rows = self._metadata.list_project_revisions(project_id)
        self._refuse_in_use(rows, use)
        source = ModelFiles(space_id, project_id).source()
        if not dry_run:
            self._metadata.delete_project(space_id, project_id)
        return sum(sizes.union(rows).values()) + (source.stat().st_size if source else 0)

    def _free_versions(
        self, space_id: str, project_id: str, versions: set[int], use: RevisionUse, sizes: BlobSizes, dry_run: bool
    ) -> dict[str, int]:
        """``{hash: bytes}`` of the blobs only these versions use."""
        project = self._project(space_id, project_id)
        rows = self._metadata.list_project_revisions(project_id)
        for version in versions:
            if self._version_row(rows, version)["revision"] == project["model_revision"]:
                raise LatestVersionError(f"version {version} is the latest: delete the project instead")
        chosen = [r for r in live_rows(rows) if r["version"] in versions]
        self._refuse_in_use(chosen, use)
        kept = sizes.union([r for r in rows if r["version"] not in versions])
        freed = {h: size for h, size in sizes.union(chosen).items() if h not in kept}
        if not dry_run:
            self._retire(project_id, rows, chosen, use)
            self._metadata.set_project_model(
                space_id, project_id, project["model_revision"], project["model_bytes"] - sum(freed.values()))
        return freed

    @staticmethod
    def _refuse_in_use(rows: list[dict], use: RevisionUse) -> None:
        for row in live_rows(rows):
            if row["revision"] in use.in_use:
                raise VersionInUseError(f"version {row['version']} is used by a simulation that is not finished")

    # ── geometry for the simulations ─────────────────────────────────────
    def require_geometry(self, space_id: str, project_id: str, revision: int) -> None:
        """Raise unless the revision exists in this space and still has its geometry."""
        if self._revision_row(self._project(space_id, project_id), revision)["geometry_deleted"]:
            raise GeometryDeletedError(f"the geometry of revision {revision} was deleted")

    def read_geometry(
        self,
        space_id: str,
        project_id: str,
        revision: int,
        layer_name: Optional[str] = None,
        object_ids_filter: Optional[list] = None,
        *,
        as_arrays: bool = False,
    ) -> dict:
        """One mesh of the revision's objects, in metres: the shape the simulations expect. ``as_arrays``: vertices and
        faces as numpy arrays, not lists."""
        self.require_geometry(space_id, project_id, revision)
        manifest = self.read_manifest(space_id, project_id, revision)
        objects = select_objects(manifest, layer_name, object_ids_filter)
        try:
            blobs = self.read_blobs(space_id, project_id, (o.mesh for o in objects))
        except MissingBlobsError:
            if self._revision_row(self._project(space_id, project_id), revision)["geometry_deleted"]:
                raise GeometryDeletedError(f"the geometry of revision {revision} was just deleted") from None
            raise
        return build_geometry(manifest, objects, blobs, as_arrays=as_arrays)


def _next_version(rows: list[dict], session_id: Optional[str]) -> int:
    """The head's version while the same live session keeps pushing, else a new one."""
    if not rows:
        return 1
    newest = rows[0]
    return newest["version"] if session_id and newest["session_id"] == session_id else newest["version"] + 1
