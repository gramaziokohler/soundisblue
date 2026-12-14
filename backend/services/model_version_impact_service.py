# backend/services/model_version_impact_service.py
# What changed between two versions of a model, and what it impacts.
#
# Two sources until Speckle goes (plan 2026-12-14-local-models, S3.1): compute_impact reads Speckle versions,
# compute_revision_impact the app's own model store. Both build the per-object statistics of
# model_version_stats.py and share everything after that.
#
# Objects are matched across versions by their stable key. Identical content is
# unchanged; otherwise the object's centroid, axis-aligned extents, surface area
# and (for planar objects) dominant normal are compared against user tolerances,
# so re-exports and float noise never count as a change. The result is scoped to
# the acoustic region and also checks where listeners / free sounds now sit
# relative to the new geometry.

"""Service that compares two model versions object by object and reports what changed and what it impacts."""

from __future__ import annotations

import threading
from collections import OrderedDict
from dataclasses import dataclass
from typing import Dict, Hashable, List, Optional

import numpy as np

from config.constants import (
    MODEL_VERSION_ENCLOSED_RAY_SHARE,
    MODEL_VERSION_PLACEMENT_OUTSIDE_FRACTION,
    MODEL_VERSION_PLACEMENT_RAYS,
    MODEL_VERSION_PLACEMENT_SEED,
    MODEL_VERSION_SOLID_MAX_THICKNESS_M,
    MODEL_VERSION_STATS_CACHE_SIZE,
)
from compas_acoustics.geometry.raycast import TriangleSet, first_hits, ray_triangle_t, uniform_sphere_directions
from services.model_store import ModelStore
from services.model_version_stats import (
    ObjectStats,
    VersionStats,
    stats_from_manifest,
    stats_from_speckle_geometry,
)
from services.model_versions import GeometryDeletedError

STATUS_CHANGED = "changed"
STATUS_ADDED = "added"
STATUS_REMOVED = "removed"
STATUS_BELOW_TOLERANCE = "below_tolerance"

PLACEMENT_OUTSIDE = "outside"
PLACEMENT_INSIDE_OBJECT = "inside_object"


@dataclass
class Tolerance:
    distance_m: float
    angle_deg: float
    area_ratio: float


@dataclass
class Region:
    whole_model: bool
    ids: set
    layers: List[str]

    def contains(self, obj: ObjectStats) -> bool:
        if self.whole_model:
            return True
        if obj.aliases & self.ids:
            return True
        return not obj.layer_keys.isdisjoint(self.layers)


def _angle_deg(a: np.ndarray, b: np.ndarray) -> float:
    cos = abs(float(np.dot(a, b)) / (np.linalg.norm(a) * np.linalg.norm(b) or 1.0))
    return float(np.degrees(np.arccos(min(1.0, cos))))


class ModelVersionImpactService:
    """Compares two model versions; caches per-version object statistics (versions are immutable)."""

    def __init__(self, speckle_service=None, *, model_store: Optional[ModelStore] = None):
        self._speckle = speckle_service
        self._store = model_store
        self._cache: "OrderedDict[Hashable, VersionStats]" = OrderedDict()
        self._lock = threading.Lock()
        # One revision is measured at a time: the cards of a scene ask for the same ones at once.
        self._measuring = threading.Lock()

    # ── Per-version statistics ────────────────────────────────────────────────

    def _cached(self, key: Hashable) -> Optional[VersionStats]:
        with self._lock:
            if key in self._cache:
                self._cache.move_to_end(key)
            return self._cache.get(key)

    def _remember(self, key: Hashable, stats: VersionStats) -> VersionStats:
        with self._lock:
            self._cache[key] = stats
            while len(self._cache) > MODEL_VERSION_STATS_CACHE_SIZE:
                self._cache.popitem(last=False)
        return stats

    def _version_stats(self, project_id: str, version_id: str) -> Optional[VersionStats]:
        key = (project_id, version_id)
        stats = self._cached(key)
        if stats is None:
            geometry = self._speckle.get_model_geometry(project_id, version_id)
            stats = self._remember(key, stats_from_speckle_geometry(geometry)) if geometry else None
        return stats

    def _revision_stats(self, space_id: str, project_id: str, revision: int) -> VersionStats:
        """Statistics of a stored revision; unmeasured when only its manifest is left."""
        # Read first, also on a cache hit: it refuses a project of another space.
        manifest = self._store.read_manifest(space_id, project_id, revision)
        key = (project_id, revision)
        stats = self._cached(key)
        if stats is not None:
            return stats
        with self._measuring:
            stats = self._cached(key)
            if stats is None:
                try:
                    geometry = self._store.read_geometry(space_id, project_id, revision, as_arrays=True)
                except GeometryDeletedError:
                    return stats_from_manifest(manifest)
                stats = self._remember(key, stats_from_manifest(manifest, geometry, self._measured(project_id)))
        return stats

    def _measured(self, project_id: str) -> Dict[Hashable, ObjectStats]:
        """Objects measured for other revisions of the project, by mesh hash."""
        with self._lock:
            revisions = [stats for key, stats in self._cache.items() if key[0] == project_id]
        return {obj.content: obj for stats in revisions for obj in stats.objects.values()}

    # ── Diff ──────────────────────────────────────────────────────────────────

    @staticmethod
    def _compare(old: ObjectStats, new: ObjectStats, tol: Tolerance) -> Dict:
        moved = float(np.linalg.norm(new.centroid - old.centroid))
        extent_change = float(np.abs(new.extents - old.extents).max())
        area_change = abs(new.area / old.area - 1.0) if old.area > 0 else (1.0 if new.area > 0 else 0.0)
        rotation = (
            _angle_deg(old.principal_normal, new.principal_normal)
            if old.principal_normal is not None and new.principal_normal is not None
            else 0.0
        )
        over = (
            moved > tol.distance_m
            or extent_change > tol.distance_m
            or area_change > tol.area_ratio
            or rotation > tol.angle_deg
        )
        if area_change > tol.area_ratio:
            ratios = new.extents / np.where(old.extents > 0, old.extents, np.nan)
            ratios = ratios[np.isfinite(ratios)]
            uniform = len(ratios) > 0 and float(ratios.max() - ratios.min()) <= tol.area_ratio
            kind = "scaled" if uniform else "reshaped"
        elif rotation > tol.angle_deg or extent_change > tol.distance_m:
            kind = "rotated"
        else:
            kind = "moved"
        return {
            "over_tolerance": over,
            "kind": kind,
            "moved_m": moved,
            "extent_change_m": extent_change,
            "area_change_ratio": area_change,
            "scale": float(np.sqrt(new.area / old.area)) if old.area > 0 else None,
            "rotation_deg": rotation,
        }

    @staticmethod
    def _object_entry(obj: ObjectStats, status: str, in_region: bool, change: Optional[Dict]) -> Dict:
        return {
            "key": obj.key,
            "name": obj.name,
            "layer": obj.layer,
            "application_id": obj.app_id,
            "raw_ids": sorted(obj.raw_ids),
            "status": status,
            "in_region": in_region,
            "change": change,
        }

    @staticmethod
    def _region_totals(objects: List[ObjectStats]) -> Dict:
        if not objects:
            return {"object_count": 0, "area_m2": 0.0, "bounding_volume_m3": 0.0}
        lo = np.min([o.bbox_min for o in objects], axis=0)
        hi = np.max([o.bbox_max for o in objects], axis=0)
        return {
            "object_count": len(objects),
            "area_m2": None if any(o.area is None for o in objects) else float(sum(o.area for o in objects)),
            "bounding_volume_m3": float(np.prod(np.maximum(hi - lo, 0.0))),
        }

    # ── Placement checks ──────────────────────────────────────────────────────

    @staticmethod
    def _placements(stats: VersionStats, region_objects: List[ObjectStats], points: List[Dict]) -> List[Dict]:
        if not points or not region_objects:
            return []
        face_idx = np.unique(np.concatenate([np.asarray(o.face_indices, dtype=np.int64) for o in region_objects]))
        if len(face_idx) == 0:
            return []
        tris = TriangleSet(stats.vertices, stats.faces[face_idx])
        rng = np.random.default_rng(MODEL_VERSION_PLACEMENT_SEED)
        dirs = uniform_sphere_directions(MODEL_VERSION_PLACEMENT_RAYS, rng)
        solids = [o for o in region_objects if float(o.extents.min()) <= MODEL_VERSION_SOLID_MAX_THICKNESS_M]

        results: List[Dict] = []
        for point in points:
            p = np.asarray(point.get("position") or [], dtype=np.float64)
            if p.shape != (3,):
                continue
            # Inside a thin solid (wall / slab / column): ray-parity against that object only.
            enclosing = None
            for obj in solids:
                if np.any(p < obj.bbox_min) or np.any(p > obj.bbox_max):
                    continue
                obj_tris = TriangleSet(stats.vertices, stats.faces[obj.face_indices])
                t = ray_triangle_t(obj_tris, np.repeat(p[None, :], len(dirs), axis=0), dirs)
                crossings = (np.isfinite(t) & (t > 0)).sum(axis=1)
                if float((crossings % 2 == 1).mean()) >= MODEL_VERSION_ENCLOSED_RAY_SHARE:
                    enclosing = obj
                    break
            if enclosing is not None:
                results.append({
                    "id": point.get("id"),
                    "status": PLACEMENT_INSIDE_OBJECT,
                    "object_name": enclosing.name,
                    "object_key": enclosing.key,
                })
                continue
            # Outside the room: most rays escape the acoustic region.
            _, hit_face = first_hits(tris, np.repeat(p[None, :], len(dirs), axis=0), dirs, tmin=0.0)
            if float((hit_face < 0).mean()) >= MODEL_VERSION_PLACEMENT_OUTSIDE_FRACTION:
                results.append({"id": point.get("id"), "status": PLACEMENT_OUTSIDE})
        return results

    # ── Public API ────────────────────────────────────────────────────────────

    def compute_impact(
        self,
        project_id: str,
        from_version_id: str,
        to_version_id: str,
        tolerance: Tolerance,
        region: Region,
        points: List[Dict],
    ) -> Optional[Dict]:
        """
        Changes ``from → to`` between two Speckle versions, with their impact. Returns ``None`` when either
        version's geometry cannot be read.
        """
        old = self._version_stats(project_id, from_version_id)
        new = self._version_stats(project_id, to_version_id)
        if old is None or new is None:
            return None
        return {
            "from_version_id": from_version_id,
            "to_version_id": to_version_id,
            **self._report(old, new, tolerance, region, points),
        }

    def compute_revision_impact(
        self,
        space_id: str,
        project_id: str,
        from_revision: int,
        to_revision: int,
        tolerance: Tolerance,
        region: Region,
        points: List[Dict],
    ) -> Dict:
        """
        Changes ``from → to`` between two revisions of the model store, with their impact.

        Beyond the Speckle report, an entry names the ``previous_name`` / ``previous_layer`` of a renamed or
        relayered object (None: the same). With the same mesh its ``change`` is None, and it only counts as
        changed when the layer move takes it into or out of the region.

        ``measured`` is False when the geometry of a revision was deleted: changed objects are then listed by
        mesh hash without a ``change``, the region totals of that revision have no area, and ``placements`` is
        None (not checked) if it is the ``to`` revision.

        Raises:
            ModelStoreError: unknown project (or one of another space) or revision.
        """
        old = self._revision_stats(space_id, project_id, from_revision)
        new = self._revision_stats(space_id, project_id, to_revision)
        return {
            "from_revision": from_revision,
            "to_revision": to_revision,
            "measured": old.measured and new.measured,
            **self._report(old, new, tolerance, region, points, report_labels=True),
        }

    def _report(
        self,
        old: VersionStats,
        new: VersionStats,
        tolerance: Tolerance,
        region: Region,
        points: List[Dict],
        report_labels: bool = False,
    ) -> Dict:
        """Everything both sources share. ``report_labels`` adds renames and layer moves."""
        entries: List[Dict] = []
        counts = {s: 0 for s in (STATUS_CHANGED, STATUS_ADDED, STATUS_REMOVED, STATUS_BELOW_TOLERANCE)}
        region_counts = dict(counts)

        def record(obj: ObjectStats, status: str, in_region: bool, change: Optional[Dict],
                   before: Optional[ObjectStats] = None) -> None:
            counts[status] += 1
            if in_region:
                region_counts[status] += 1
            entry = self._object_entry(obj, status, in_region, change)
            if report_labels:
                entry["previous_name"] = before.name if before and before.name != obj.name else None
                entry["previous_layer"] = before.layer if before and before.layer != obj.layer else None
            entries.append(entry)

        for key, new_obj in new.objects.items():
            old_obj = old.objects.get(key)
            in_region = region.contains(new_obj)
            if old_obj is None:
                record(new_obj, STATUS_ADDED, in_region, None)
                continue
            same_content = old_obj.content == new_obj.content
            relabelled = report_labels and (old_obj.name, old_obj.layer) != (new_obj.name, new_obj.layer)
            if same_content and not relabelled:
                continue
            was_in_region = region.contains(old_obj)
            change = None
            if not same_content and old.measured and new.measured:
                change = self._compare(old_obj, new_obj, tolerance)
            geometry_changed = change["over_tolerance"] if change else not same_content
            crossed = report_labels and was_in_region != in_region
            status = STATUS_CHANGED if geometry_changed or crossed else STATUS_BELOW_TOLERANCE
            record(new_obj, status, in_region or was_in_region, change, old_obj)
        for key, old_obj in old.objects.items():
            if key not in new.objects:
                record(old_obj, STATUS_REMOVED, region.contains(old_obj), None)

        old_region = [o for o in old.objects.values() if region.contains(o)]
        new_region = [o for o in new.objects.values() if region.contains(o)]

        return {
            "tolerance": {
                "distance_m": tolerance.distance_m,
                "angle_deg": tolerance.angle_deg,
                "area_ratio": tolerance.area_ratio,
            },
            "counts": counts,
            "region_counts": region_counts,
            "objects": entries,
            "region": {
                "before": self._region_totals(old_region),
                "after": self._region_totals(new_region),
            },
            "placements": self._placements(new, new_region, points) if new.measured else None,
        }
