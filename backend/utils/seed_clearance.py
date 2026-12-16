# backend/utils/seed_clearance.py
# Stateless helper: move a source/receiver that is too close to a surface into the air.

"""Push a point away from the surfaces it is too close to, to the air side of the prepared simulation mesh."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from compas_acoustics.geometry.raycast import TriangleSet, segment_crossings

from config.constants import (
    PREFLIGHT_FIX_MAX_ITERATIONS,
    PREFLIGHT_FIX_ON_SURFACE_M as _EPS,
    PREFLIGHT_FIX_SAME_DIRECTION_COS as _SAME_DIRECTION,
    PREFLIGHT_FIX_SIDE_PROBE_TARGETS as _SIDE_PROBE_TARGETS,
)


@dataclass(frozen=True)
class PushResult:
    position: np.ndarray    # the pushed point
    moved_m: float          # distance from the original point
    clearance_m: float      # distance to the nearest surface at ``position`` (``target`` when none is within it)


def _closest_points(tri: np.ndarray, p: np.ndarray) -> np.ndarray:
    """Closest point of each triangle ``tri`` (F, 3, 3) to ``p`` (Ericson, Real-Time Collision Detection 5.1.5)."""
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    ab, ac = b - a, c - a
    ap = p - a
    d1 = np.einsum("ij,ij->i", ab, ap)
    d2 = np.einsum("ij,ij->i", ac, ap)
    bp = p - b
    d3 = np.einsum("ij,ij->i", ab, bp)
    d4 = np.einsum("ij,ij->i", ac, bp)
    cp = p - c
    d5 = np.einsum("ij,ij->i", ab, cp)
    d6 = np.einsum("ij,ij->i", ac, cp)
    va = d3 * d6 - d5 * d4
    vb = d5 * d2 - d1 * d6
    vc = d1 * d4 - d3 * d2

    def _ratio(num, den):
        return np.divide(num, den, out=np.zeros_like(num), where=den != 0)

    denom = va + vb + vc
    inside = a + ab * _ratio(vb, denom)[:, None] + ac * _ratio(vc, denom)[:, None]
    closest = inside.copy()
    # Regions in Ericson's priority order, applied last-to-first so the first listed one wins.
    on_bc = (va <= 0) & (d4 - d3 >= 0) & (d5 - d6 >= 0)
    t_bc = _ratio(d4 - d3, (d4 - d3) + (d5 - d6))[:, None]
    closest[on_bc] = (b + (c - b) * t_bc)[on_bc]
    on_ac = (vb <= 0) & (d2 >= 0) & (d6 <= 0)
    t_ac = _ratio(d2, d2 - d6)[:, None]
    closest[on_ac] = (a + ac * t_ac)[on_ac]
    on_ab = (vc <= 0) & (d1 >= 0) & (d3 <= 0)
    t_ab = _ratio(d1, d1 - d3)[:, None]
    closest[on_ab] = (a + ab * t_ab)[on_ab]
    at_c = (d6 >= 0) & (d5 <= d6)
    closest[at_c] = c[at_c]
    at_b = (d3 >= 0) & (d4 <= d3)
    closest[at_b] = b[at_b]
    at_a = (d1 <= 0) & (d2 <= 0)
    closest[at_a] = a[at_a]
    return closest


class _Mesh:
    """Triangles with their bounding boxes, to find the ones near a point without a full distance pass."""

    def __init__(self, vertices: np.ndarray, faces: np.ndarray):
        self.tri = vertices[faces]
        self.lo = self.tri.min(axis=1)
        self.hi = self.tri.max(axis=1)

    def near(self, p: np.ndarray, radius: float) -> np.ndarray:
        """Indices of the faces whose bounding box is within ``radius`` of ``p``."""
        hit = np.all((self.lo - radius <= p) & (p <= self.hi + radius), axis=1)
        return np.flatnonzero(hit)

    def closest(self, p: np.ndarray, idx: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """``(p - closest point, distance)`` for each face of ``idx``."""
        diff = p - _closest_points(self.tri[idx], p)
        return diff, np.linalg.norm(diff, axis=1)

    def min_distance(self, p: np.ndarray, radius: float) -> float:
        """Distance to the nearest surface when it is within ``radius``, else ``radius``."""
        idx = self.near(p, radius)
        if idx.size == 0:
            return radius
        return min(radius, float(self.closest(p, idx)[1].min()))


def _push_vector(mesh: _Mesh, normals: np.ndarray, two_sided: np.ndarray, p: np.ndarray,
                 target: float) -> tuple[np.ndarray, set[int]] | None:
    """One round of pushes: the move that takes ``p`` ``target`` away from every face nearer than that, and the
    faces ``p`` is behind. None when no face is nearer than ``target``."""
    idx = mesh.near(p, target)
    if idx.size == 0:
        return None
    diff, dist = mesh.closest(p, idx)
    near = dist < target
    if not near.any():
        return None
    pushes: list[tuple[float, np.ndarray]] = []
    behind: set[int] = set()
    for k in np.flatnonzero(near):
        f, d = int(idx[k]), float(dist[k])
        if two_sided[f]:
            if d > _EPS:
                direction = diff[k] / d
            else:   # on the panel: the side with more free space (probed past the panel's own clearance)
                n = normals[f]
                reach = n * target * _SIDE_PROBE_TARGETS
                direction = n if mesh.min_distance(p + reach, np.inf) >= mesh.min_distance(p - reach, np.inf) else -n
            amount = target - d
        else:
            direction = -normals[f]   # prepared normals point away from the air
            if float(diff[k] @ direction) >= 0.0:
                amount = target - d
            else:                     # behind the face: through it, then ``target`` beyond
                amount = target + d
                behind.add(f)
        pushes.append((amount, direction))
    kept: list[tuple[float, np.ndarray]] = []
    for amount, direction in sorted(pushes, key=lambda x: -x[0]):
        if not any(float(direction @ other) > _SAME_DIRECTION for _, other in kept):   # coplanar triangles: one push
            kept.append((amount, direction))
    return sum((amount * direction for amount, direction in kept), np.zeros(3)), behind


def push_to_air(vertices: np.ndarray, faces: np.ndarray, normals: np.ndarray, two_sided: np.ndarray,
                point, clearance: float, target: float) -> PushResult | None:
    """Move ``point`` to at least ``target`` from every surface, on the air side; None when there is no room.

    ``normals`` are the prepared mesh's (pointing away from the air); a one-sided face pushes along ``-normal``
    (through the face first when the point is behind it), a two-sided face along the line from its closest point.
    The pushes of all faces nearer than ``target`` are added (a corner), repeated up to
    ``PREFLIGHT_FIX_MAX_ITERATIONS`` times. The result is accepted when it ends at least ``clearance`` from every
    surface and the move crosses no face except those the point started behind.
    """
    vertices = np.asarray(vertices, dtype=np.float64)
    faces = np.asarray(faces, dtype=np.int64)
    normals = np.asarray(normals, dtype=np.float64)
    two_sided = np.asarray(two_sided, dtype=bool)
    start = np.asarray(point, dtype=np.float64).reshape(3)
    if len(faces) == 0:
        return PushResult(start, 0.0, target)
    mesh = _Mesh(vertices, faces)

    p = start.copy()
    started_behind: set[int] | None = None
    for _ in range(PREFLIGHT_FIX_MAX_ITERATIONS):
        step = _push_vector(mesh, normals, two_sided, p, target)
        if step is None:
            break
        move, behind = step
        if started_behind is None:   # only the faces the seed STARTED behind may be crossed, never one passed later
            started_behind = behind
        p = p + move
    started_behind = started_behind or set()

    final = mesh.min_distance(p, max(target, clearance))
    if final < clearance:
        return None
    if started_behind or not np.allclose(p, start):
        crossed = set(segment_crossings(TriangleSet(vertices, faces), start, p, 0.0).tolist())
        if crossed - started_behind:
            return None
    return PushResult(p, float(np.linalg.norm(p - start)), final)
