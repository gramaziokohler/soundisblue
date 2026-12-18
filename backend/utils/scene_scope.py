"""Scene scope helpers for the scenario agents: the part of the model a scene is about.

Stateless. Coordinates are Speckle Z-up metres (see ``utils/spatial.py``). An area is
``{"polygon": [[x, y], ...], "z_min": float, "z_max": float}`` (world XY outline and the
height range of its storey); a furniture list is what ``routers.generation._load_furniture_list``
returns: ``{"architecturalObjects": [{"name", "object_ids": {id: {min_bounds, max_bounds}}}, ...],
"meta": {...}}``.

* Pre-check ``scope_furniture``: the objects the agents see for a drawn area.
* Post-check ``clamp_to_area``: a guessed position moved back inside the area.
* Viewpoint ``objects_in_view`` / ``viewpoint_sentence``: what a photo taken from a listener shows.
"""

from __future__ import annotations

import math
import re

from config.constants import (
    SCENE_SCOPE_OPENING_WORDS,
    SCENE_VIEW_ASPECT,
    SCENE_VIEW_DEFAULT_FOCAL_MM,
    SCENE_VIEW_FILM_GAUGE_MM,
    SCENE_VIEW_MAX_IDS,
)

_OBJECT_KEYS = ("architecturalObjects", "objects")
_HEADINGS = ("+x", "+x +y", "+y", "-x +y", "-x", "-x -y", "-y", "+x -y")  # counter-clockwise from +x
_NAME_TOKEN = re.compile(r"[^a-z]+")

Point = tuple[float, float]


def _floats(values: object, n: int) -> list[float] | None:
    """First ``n`` finite floats of a list, or None."""
    if not isinstance(values, (list, tuple)) or len(values) < n:
        return None
    try:
        out = [float(v) for v in values[:n]]
    except (TypeError, ValueError):
        return None
    return out if all(math.isfinite(v) for v in out) else None


def _polygon(area: dict | None) -> list[Point] | None:
    """The usable outline of an area (3+ finite XY points), or None."""
    points = [p for p in (_floats(v, 2) for v in (area or {}).get("polygon") or []) if p is not None]
    return [(p[0], p[1]) for p in points] if len(points) >= 3 else None


def _z_range(area: dict) -> tuple[float, float]:
    lo, hi = float(area.get("z_min", 0.0)), float(area.get("z_max", 0.0))
    return min(lo, hi), max(lo, hi)


# ── 2D geometry ──────────────────────────────────────────────────────────────

def point_in_polygon(xy: object, polygon: list) -> bool:
    """Ray-casting point-in-polygon test (same as ``isPointInPolygon2D`` in the browser)."""
    p = _floats(xy, 2)
    poly = [q for q in (_floats(v, 2) for v in polygon) if q is not None]
    if p is None or len(poly) < 3:
        return False
    px, py = p
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > py) != (yj > py) and px < (xj - xi) * (py - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def _closest_on_segment(p: Point, a: Point, b: Point) -> Point:
    dx, dy = b[0] - a[0], b[1] - a[1]
    length2 = dx * dx + dy * dy
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2))
    return a[0] + t * dx, a[1] + t * dy


def _edges(poly: list[Point]) -> list[tuple[Point, Point]]:
    return list(zip(poly, poly[1:] + poly[:1]))


def _closest_on_outline(p: Point, poly: list[Point]) -> Point:
    return min((_closest_on_segment(p, a, b) for a, b in _edges(poly)), key=lambda q: math.dist(p, q))


def _cross(o: Point, a: Point, b: Point) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _segments_cross(a: Point, b: Point, c: Point, d: Point) -> bool:
    return (_cross(a, b, c) > 0) != (_cross(a, b, d) > 0) and (_cross(c, d, a) > 0) != (_cross(c, d, b) > 0)


def _rect_polygon_distance(lo: list[float], hi: list[float], poly: list[Point]) -> float:
    """Distance between an axis-aligned XY rectangle and a polygon (0 when they overlap)."""
    rect = [(lo[0], lo[1]), (hi[0], lo[1]), (hi[0], hi[1]), (lo[0], hi[1])]
    if any(point_in_polygon(c, poly) for c in rect):
        return 0.0
    if any(lo[0] <= x <= hi[0] and lo[1] <= y <= hi[1] for x, y in poly):
        return 0.0
    if any(_segments_cross(a, b, c, d) for a, b in _edges(rect) for c, d in _edges(poly)):
        return 0.0
    to_rect = min(math.hypot(max(lo[0] - x, 0.0, x - hi[0]), max(lo[1] - y, 0.0, y - hi[1])) for x, y in poly)
    to_poly = min(math.dist(c, _closest_on_outline(c, poly)) for c in rect)
    return min(to_rect, to_poly)


def area_extents_text(area: dict | None) -> str | None:
    """Readable extents and outline of an area for an LLM prompt, or None without a usable area."""
    poly = _polygon(area)
    if poly is None or area is None:
        return None
    xs, ys = [p[0] for p in poly], [p[1] for p in poly]
    z_lo, z_hi = _z_range(area)
    outline = ", ".join(f"({x:.2f}, {y:.2f})" for x, y in poly)
    return (
        f"x from {min(xs):.2f} to {max(xs):.2f} m, y from {min(ys):.2f} to {max(ys):.2f} m, "
        f"z from {z_lo:.2f} to {z_hi:.2f} m; outline (x, y): {outline}"
    )


def clamp_to_area(position: object, area: dict | None) -> list[float]:
    """Move an [x, y, z] position inside an area: an XY outside the outline goes to the nearest
    point on its edges, z is clamped to [z_min, z_max]. Inside, XY is unchanged. Returns [] for a
    malformed position and the position as is without a usable area."""
    pos = _floats(position, 3)
    if pos is None:
        return []
    poly = _polygon(area)
    if poly is None or area is None:
        return pos
    x, y, z = pos
    if not point_in_polygon((x, y), poly):
        cx, cy = _closest_on_outline((x, y), poly)
        x, y = round(cx, 3), round(cy, 3)
    z_lo, z_hi = _z_range(area)
    return [x, y, min(z_hi, max(z_lo, z))]


# ── Furniture list ───────────────────────────────────────────────────────────

def _bounds(member: object) -> tuple[list[float], list[float]] | None:
    if not isinstance(member, dict):
        return None
    mn, mx = _floats(member.get("min_bounds"), 3), _floats(member.get("max_bounds"), 3)
    if mn is None or mx is None:
        return None
    return [min(a, b) for a, b in zip(mn, mx)], [max(a, b) for a, b in zip(mn, mx)]


def _is_opening(name: object) -> bool:
    """A door, window, opening or gate by its name ("Doors", "WindowFrame"; not "Outdoor bench")."""
    tokens = _NAME_TOKEN.split(str(name or "").lower())
    return any(t.startswith(SCENE_SCOPE_OPENING_WORDS) for t in tokens if t)


def member_names(furniture_list: dict | None) -> dict[str, str]:
    """Object name of every member id of a furniture list."""
    names: dict[str, str] = {}
    for key in _OBJECT_KEYS:
        for obj in (furniture_list or {}).get(key) or []:
            if not isinstance(obj, dict):
                continue
            raw = obj.get("object_ids")
            for member_id in (raw if isinstance(raw, (dict, list)) else []):
                names.setdefault(str(member_id), str(obj.get("name") or ""))
    return names


def scope_furniture(
    furniture_list: dict | None, area: dict | None, focus_ids: list[str] | None, ring_m: float,
) -> dict | None:
    """Cut a furniture list to a drawn area (pre-check), as a new dict.

    Per member id: kept when its footprint overlaps the area or lies within ``ring_m`` of it (and its
    height range meets the area's storey, ``ring_m`` included), when it is a focus id, or when its
    object is an opening (door, window…: sounds come through them from anywhere). Members without
    bounds are kept. Objects left empty are dropped and named in ``meta.scope.also``;
    ``meta.scope.area_extents`` describes the area. Without a usable area the list is returned as is:
    focus ids never filter.
    """
    poly = _polygon(area)
    if poly is None or area is None:
        return furniture_list
    z_lo, z_hi = _z_range(area)
    focus = set(focus_ids or [])

    def in_scope(member_id: str, member: object) -> bool:
        if member_id in focus:
            return True
        box = _bounds(member)
        if box is None:
            return True
        lo, hi = box
        if hi[2] < z_lo - ring_m or lo[2] > z_hi + ring_m:
            return False
        return _rect_polygon_distance(lo, hi, poly) <= ring_m

    out = dict(furniture_list or {})
    dropped: list[str] = []
    for key in _OBJECT_KEYS:
        objs = out.get(key)
        if not isinstance(objs, list):
            continue
        kept_objs: list = []
        for obj in objs:
            raw = obj.get("object_ids") if isinstance(obj, dict) else None
            if not isinstance(raw, dict) or _is_opening(obj.get("name")):
                kept_objs.append(obj)  # no per-member bounds to test, or an opening
                continue
            kept = {k: v for k, v in raw.items() if in_scope(str(k), v)}
            if kept:
                kept_objs.append(obj if len(kept) == len(raw) else {**obj, "object_ids": kept})
            else:
                dropped.append(str(obj.get("name") or "").strip())
        out[key] = kept_objs
    meta = dict(out.get("meta") or {})
    meta["scope"] = {
        "area_extents": area_extents_text(area),
        "also": ", ".join(dict.fromkeys(n for n in dropped if n)),
    }
    out["meta"] = meta
    return out


# ── Viewpoint ────────────────────────────────────────────────────────────────

def _sub(a: list[float], b: list[float]) -> list[float]:
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]


def _dot(a: list[float], b: list[float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross3(a: list[float], b: list[float]) -> list[float]:
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def _unit(v: list[float]) -> list[float] | None:
    n = math.sqrt(_dot(v, v))
    return [c / n for c in v] if n > 0 else None


def objects_in_view(
    furniture_list: dict | None, position: object, forward: object, focal_length_mm: float | None,
) -> list[str]:
    """Member ids whose bounding box meets the view frustum of a camera at ``position`` looking along
    ``forward`` (Z up), nearest first, at most SCENE_VIEW_MAX_IDS. The horizontal field of view comes
    from the focal length on a 35 mm film gauge (THREE), the vertical one from SCENE_VIEW_ASPECT.
    Conservative box test: a box is out only when all its corners are behind one frustum plane."""
    eye = _floats(position, 3)
    fwd = _unit(_floats(forward, 3) or [0.0, 0.0, 0.0])
    if eye is None or fwd is None:
        return []
    focal = focal_length_mm if focal_length_mm and focal_length_mm > 0 else SCENE_VIEW_DEFAULT_FOCAL_MM
    tan_h = SCENE_VIEW_FILM_GAUGE_MM / 2 / focal
    tan_v = tan_h / SCENE_VIEW_ASPECT
    right = _unit(_cross3(fwd, [0.0, 0.0, 1.0])) or [1.0, 0.0, 0.0]  # straight up / down: any right
    up = _cross3(right, fwd)

    hits: dict[str, float] = {}
    for key in _OBJECT_KEYS:
        for obj in (furniture_list or {}).get(key) or []:
            raw = obj.get("object_ids") if isinstance(obj, dict) else None
            for member_id, member in (raw.items() if isinstance(raw, dict) else []):
                box = _bounds(member)
                if box is None:
                    continue
                lo, hi = box
                corners = [_sub([x, y, z], eye) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
                cam = [(_dot(c, right), _dot(c, up), _dot(c, fwd)) for c in corners]
                if (
                    all(d <= 0 for _, _, d in cam)
                    or all(x > d * tan_h for x, _, d in cam)
                    or all(x < -d * tan_h for x, _, d in cam)
                    or all(y > d * tan_v for _, y, d in cam)
                    or all(y < -d * tan_v for _, y, d in cam)
                ):
                    continue
                nearest = [min(max(e, a), b) for e, a, b in zip(eye, lo, hi)]
                hits.setdefault(str(member_id), math.dist(eye, nearest))
    return sorted(hits, key=hits.__getitem__)[:SCENE_VIEW_MAX_IDS]


def _direction_text(forward: list[float]) -> str:
    """"toward +x +y (heading 45° from +x toward +y, pitch -10°)" for a Z-up direction."""
    heading = math.degrees(math.atan2(forward[1], forward[0])) % 360
    pitch = math.degrees(math.asin(max(-1.0, min(1.0, forward[2]))))
    label = _HEADINGS[round(heading / (360 / len(_HEADINGS))) % len(_HEADINGS)]
    return f"toward {label} (heading {heading:.0f}° from +x toward +y, pitch {pitch:+.0f}°)"


def viewpoint_sentence(viewpoint: dict | None, furniture_list: dict | None) -> str | None:
    """Where the reference image was taken from, for the scenarist prompt: the listener, its
    position and direction, and the objects its view frustum holds (a hint, never a filter).
    None without a usable position and direction."""
    vp = viewpoint or {}
    eye = _floats(vp.get("position"), 3)
    fwd = _unit(_floats(vp.get("forward"), 3) or [0.0, 0.0, 0.0])
    if eye is None or fwd is None:
        return None
    name = str(vp.get("listener_name") or "").strip()
    who = f"listener {name}" if name else "a listener"
    text = (
        f"The reference image was taken from {who} at [{eye[0]:.2f}, {eye[1]:.2f}, {eye[2]:.2f}] (m), "
        f"looking {_direction_text(fwd)}."
    )
    names = member_names(furniture_list)
    groups: dict[str, list[str]] = {}
    for member_id in objects_in_view(furniture_list, eye, fwd, vp.get("focal_length_mm")):
        groups.setdefault(names.get(member_id, ""), []).append(member_id)
    if groups:
        seen = ", ".join(f"{n or 'object'} (ids: {', '.join(ids)})" for n, ids in groups.items())
        text += f" Objects visible from there: {seen}."
    return text
