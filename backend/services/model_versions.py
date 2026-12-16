"""Rules and result types of the local model store that need no file or database: retention, diff, errors.

A *version* is what the user sees, a *revision* is one push (docs/plans/2026-12-14-local-models.md §2.12).
Revision rows are the plain dicts of ``metadata_store.list_project_revisions``, newest first.
"""

from dataclasses import dataclass
from typing import Optional

from config.constants import MODEL_VERSIONS_KEEP
from models.schemas import ModelManifest


class ModelStoreError(Exception):
    """Base of every refusal of the model store. A refused call changed nothing."""


class ProjectNotFoundError(ModelStoreError):
    """The project does not exist in this space."""


class RevisionNotFoundError(ModelStoreError):
    """No such revision or version, or the project has no model yet."""


class GeometryDeletedError(ModelStoreError):
    """Only the manifest of this revision is left."""


class LatestVersionError(ModelStoreError):
    """The latest version cannot be deleted on its own, nor restored onto itself."""


class VersionInUseError(ModelStoreError):
    """A queued or running job reads this geometry."""


class ModelStoreBusyError(ModelStoreError):
    """Other writers kept getting in the way; trying again later is safe."""


class StaleRevisionError(ModelStoreError):
    """The head is not the ``base_revision`` the caller built on; ``head`` is None when there is no model."""

    def __init__(self, head: Optional[int]):
        super().__init__(f"the model is at revision {head}")
        self.head = head


class MissingBlobsError(ModelStoreError):
    """Mesh blobs that are neither stored nor provided."""

    def __init__(self, hashes: list[str]):
        super().__init__(f"{len(hashes)} mesh blob(s) missing, first: {hashes[0]}")
        self.hashes = hashes


class StorageLimitError(ModelStoreError):
    """The space would exceed its limit. ``needed_bytes``: what the commit adds to ``used_bytes``, after the
    versions it retires are discounted, so ``used + needed - limit`` bytes have to be freed."""

    def __init__(self, needed_bytes: int, used_bytes: int, limit_bytes: int):
        super().__init__(f"{needed_bytes} more bytes needed, {used_bytes} of {limit_bytes} used")
        self.needed_bytes = needed_bytes
        self.used_bytes = used_bytes
        self.limit_bytes = limit_bytes


@dataclass(frozen=True)
class ModelDiff:
    """Object ids that differ between two revisions. An object can be changed, renamed and relayered at once."""
    added: list[str]
    removed: list[str]
    changed: list[str]
    renamed: list[str]
    relayered: list[str]
    restyled: list[str]  # the render material's values changed (or it was set or unset); not a geometry change


@dataclass(frozen=True)
class VersionUsage:
    """``bytes``: every blob of the version. ``freeable_bytes``: those no other version of the project uses.
    ``n_simulations``: saved simulation cards that ran on it; None when nobody can tell."""
    version: int
    revision: int
    created_at: str
    file_name: Optional[str]
    bytes: int
    freeable_bytes: int
    in_use: bool
    n_simulations: Optional[int]


@dataclass(frozen=True)
class ProjectUsage:
    project_id: str
    name: str
    model_bytes: int
    source_bytes: int
    versions: list[VersionUsage]


@dataclass(frozen=True)
class StorageUsage:
    used_bytes: int
    limit_bytes: int
    projects: list[ProjectUsage]


@dataclass(frozen=True)
class RevisionUse:
    """Revisions something outside the store refers to. ``simulated`` is None when nobody can tell: each one may be."""
    in_use: set[int]
    simulated: Optional[set[int]]

    def needs_manifest(self, revision: int) -> bool:
        return self.simulated is None or revision in self.simulated


def live_rows(rows: list[dict]) -> list[dict]:
    """The revisions that still have their geometry."""
    return [r for r in rows if not r["geometry_deleted"]]


def newest_per_version(rows: list[dict]) -> list[dict]:
    """One row per version, newest version first: its newest revision with geometry, else its newest one."""
    best: dict[int, dict] = {}
    for row in sorted(rows, key=lambda r: (not r["geometry_deleted"], r["revision"]), reverse=True):
        best.setdefault(row["version"], row)
    return sorted(best.values(), key=lambda r: r["version"], reverse=True)


def retired_rows(rows: list[dict], use: RevisionUse) -> list[dict]:
    """Revisions whose geometry goes: all but the newest revision of the newest MODEL_VERSIONS_KEEP versions,
    except those a job still reads (a later commit finds the job finished and retires them)."""
    live = live_rows(rows)
    kept = {r["revision"] for r in newest_per_version(live)[:MODEL_VERSIONS_KEEP]}
    return [r for r in live if r["revision"] not in kept and r["revision"] not in use.in_use]


def diff_manifests(a: ModelManifest, b: ModelManifest) -> ModelDiff:
    """What changed from ``a`` to ``b``; needs no geometry, so it also works on a revision that lost it."""
    old, new = ({o.id: o for o in m.objects} for m in (a, b))
    common = [(old[i], o) for i, o in new.items() if i in old]
    look_a, look_b = _looks(a), _looks(b)
    return ModelDiff(
        added=[i for i in new if i not in old],
        removed=[i for i in old if i not in new],
        changed=[o.id for before, o in common if before.mesh != o.mesh],
        renamed=[o.id for before, o in common if before.name != o.name],
        relayered=[o.id for before, o in common if before.layer != o.layer],
        restyled=[o.id for before, o in common if look_a.get(before.material) != look_b.get(o.material)],
    )


def _looks(manifest: ModelManifest) -> dict[Optional[str], tuple]:
    """What a material looks like, by id: its values without id and name, so a renamed or re-identified material
    with equal values is no change. An object without a material, or with an unknown one, looks like None."""
    return {m.id: (m.color, m.opacity, m.roughness, m.metalness, m.emissive) for m in manifest.materials}
