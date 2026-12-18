"""Zones of a space split into several scenes: spatial areas cut in code, named by the model analysis.

Stateless. Coordinates are Speckle Z-up metres (see ``utils/spatial.py``).

The analysis groups ``G<n>`` gather objects by type, not by place (``utils/entity_grouping.py``):
one group of desks or chairs stands all over an open plan, so a zone described by its groups has no
place (an earlier version seeded zones from the small groups only: the "open office" of a real model
ended on a meeting corner and nobody sat at its 260 desks). So the place comes first:

* ``spatial_areas`` cuts the model into areas ``A<n>`` before the LLM call: structure (a member
  spanning more than SCENE_ZONE_STRUCTURE_FOOTPRINT_SHARE of the model's width or depth: floors,
  slabs, long walls) is left out, the other members are split by storey, and each storey by k-means
  on the members' XY centres. Areas of one storey never overlap (nearest-centre cells);
* ``areas_prompt_text`` lists them in the analysis prompt (storey, extent, what stands there);
* the LLM names zones in ``ZONE: <title> | <typology> | <A keys> | <people share 0-1>`` lines;
* ``build_zones`` makes a zone of the areas listed for it (one storey per zone, an area in one zone
  only), gives every unlisted area to the zone of the nearest listed area of its storey, drops a zone
  left with fewer than SCENE_ZONE_MIN_OBJECTS objects, and outlines each zone. Fewer than 2 zones is
  no split at all.

A zone is ``{id, title, typology, object_ids, people_share, outline: {polygon: [[x, y], ...],
z_min, z_max}}``. The outline is the convex hull of the members' footprints (grown by
SCENE_ZONE_OUTLINE_MARGIN_M), cut along the border with every other zone of its storey so two zones
never share floor, and it stops under the next storey.
"""

from __future__ import annotations

import math
import re

from config.constants import (
    SCENE_ZONE_AREA_TARGET_M2,
    SCENE_ZONE_AREAS_MAX,
    SCENE_ZONE_KMEANS_ITERATIONS,
    SCENE_ZONE_MIN_OBJECTS,
    SCENE_ZONE_OUTLINE_MARGIN_M,
    SCENE_ZONE_PROMPT_GROUPS_MAX,
    SCENE_ZONE_STOREY_BELOW_M,
    SCENE_ZONE_STOREY_BIN_M,
    SCENE_ZONE_STOREY_HEIGHT_M,
    SCENE_ZONE_STOREY_MIN_SHARE,
    SCENE_ZONE_STRUCTURE_FOOTPRINT_SHARE,
    SCENE_ZONES_MAX,
)

_ZONE_LINE = re.compile(r"^[\s>*_#-]*ZONE[\s*_]*:[\s*_]*(.*)$", re.IGNORECASE)
_ZONE_LINES = re.compile(r"^[ \t>*_#-]*ZONE[ \t*_]*:.*$\n?", re.IGNORECASE | re.MULTILINE)
_AREA_KEY = re.compile(r"\bA\d+\b", re.IGNORECASE)
_SHARE = re.compile(r"-?\d+(?:\.\d+)?")
_EDGE_CHARS = "`\"'*[] \t"

Box = tuple[list[float], list[float]]
Point = tuple[float, float]


# ── parsing ──────────────────────────────────────────────────────────────────

def _clean(text: str) -> str:
    return text.strip().strip(_EDGE_CHARS).strip()


def _share(text: str) -> float | None:
    """A people share 0-1 ("0.4" or "40%"), or None when missing or impossible."""
    match = _SHARE.search(text or "")
    if not match:
        return None
    value = float(match.group(0)) / (100 if "%" in text else 1)
    return value if 0 <= value <= 1 else None


def parse_zone_lines(text: str) -> list[dict]:
    """The ``ZONE:`` lines of an analysis answer, in order: ``{title, typology, areas, people_share}``.
    A line without a title or without area keys, or echoing the format placeholder, is ignored."""
    zones: list[dict] = []
    for line in (text or "").splitlines():
        match = _ZONE_LINE.match(line)
        if not match:
            continue
        parts = match.group(1).split("|")
        if len(parts) < 3:
            continue
        title = _clean(parts[0])
        areas = list(dict.fromkeys(k.upper() for k in _AREA_KEY.findall(parts[2])))
        if not title or not areas or parts[0].strip().startswith("["):
            continue
        zones.append({
            "title": title,
            "typology": _clean(parts[1]),
            "areas": areas,
            "people_share": _share(parts[3]) if len(parts) > 3 else None,
        })
    return zones


def strip_zone_lines(text: str) -> str:
    """The text without its ``ZONE:`` lines (so their keys never reach an object's GROUPS)."""
    return _ZONE_LINES.sub("", text or "")


# ── geometry ─────────────────────────────────────────────────────────────────

def _box(member: object) -> Box | None:
    if not isinstance(member, dict):
        return None
    try:
        lo = [float(v) for v in member.get("min_bounds") or member.get("min") or []][:3]
        hi = [float(v) for v in member.get("max_bounds") or member.get("max") or []][:3]
    except (TypeError, ValueError):
        return None
    if len(lo) < 3 or len(hi) < 3 or not all(math.isfinite(v) for v in lo + hi):
        return None
    return [min(a, b) for a, b in zip(lo, hi)], [max(a, b) for a, b in zip(lo, hi)]


def _union(boxes: list[Box]) -> Box | None:
    if not boxes:
        return None
    return (
        [min(b[0][i] for b in boxes) for i in range(3)],
        [max(b[1][i] for b in boxes) for i in range(3)],
    )


def _centre(box: Box) -> Point:
    lo, hi = box
    return (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2


def _dist2(a: Point, b: Point) -> float:
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2


def _cross(o: Point, a: Point, b: Point) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _convex_hull(points: list[Point]) -> list[Point]:
    """Counter-clockwise convex hull (monotone chain)."""
    pts = sorted(set(points))
    if len(pts) <= 2:
        return pts
    lower: list[Point] = []
    for p in pts:
        while len(lower) >= 2 and _cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list[Point] = []
    for p in reversed(pts):
        while len(upper) >= 2 and _cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def _clip_nearer(polygon: list[Point], own: Point, other: Point) -> list[Point]:
    """The part of a convex polygon nearer to ``own`` than to ``other`` (Sutherland-Hodgman cut along
    their perpendicular bisector). Unchanged when the two points coincide."""
    nx, ny = other[0] - own[0], other[1] - own[1]
    if nx == 0 and ny == 0:
        return polygon
    mx, my = (own[0] + other[0]) / 2, (own[1] + other[1]) / 2

    def side(p: Point) -> float:  # <= 0 on own's side
        return (p[0] - mx) * nx + (p[1] - my) * ny

    out: list[Point] = []
    for a, b in zip(polygon, polygon[1:] + polygon[:1]):
        sa, sb = side(a), side(b)
        if sa <= 0:
            out.append(a)
        if (sa < 0 < sb) or (sb < 0 < sa):
            t = sa / (sa - sb)
            out.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
    return out


# ── spatial areas ────────────────────────────────────────────────────────────

def _storey_floors(bottoms: list[float]) -> list[float]:
    """Floor heights of the storeys the members stand on, lowest first. A storey starts at the lowest
    height bin (SCENE_ZONE_STOREY_BIN_M) holding at least SCENE_ZONE_STOREY_MIN_SHARE of the members,
    at least SCENE_ZONE_STOREY_HEIGHT_M above the storey below (shelves, raised desks and lamps are
    not a storey)."""
    if not bottoms:
        return []
    base = min(bottoms)
    counts: dict[int, int] = {}
    lowest: dict[int, float] = {}
    for z in bottoms:
        b = int((z - base) // SCENE_ZONE_STOREY_BIN_M)
        counts[b] = counts.get(b, 0) + 1
        lowest[b] = min(lowest.get(b, z), z)
    need = max(1.0, SCENE_ZONE_STOREY_MIN_SHARE * len(bottoms))
    floors = [base]
    for b in sorted(counts):
        if counts[b] >= need and lowest[b] >= floors[-1] + SCENE_ZONE_STOREY_HEIGHT_M:
            floors.append(lowest[b])
    return floors


def _kmeans(points: list[Point], k: int) -> list[int]:
    """Cell index of each point for ``k`` cells (deterministic: farthest-point start, Lloyd steps)."""
    if k <= 1:
        return [0] * len(points)
    if len(points) <= k:
        return list(range(len(points)))
    mean = (sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points))
    centres = [max(points, key=lambda p: _dist2(p, mean))]
    while len(centres) < k:
        centres.append(max(points, key=lambda p: min(_dist2(p, c) for c in centres)))
    labels = [-1] * len(points)
    for _ in range(SCENE_ZONE_KMEANS_ITERATIONS):
        new = [min(range(k), key=lambda i: _dist2(p, centres[i])) for p in points]
        if new == labels:
            break
        labels = new
        sums = [[0.0, 0.0, 0] for _ in range(k)]
        for p, label in zip(points, labels):
            sums[label][0] += p[0]
            sums[label][1] += p[1]
            sums[label][2] += 1
        centres = [(s[0] / s[2], s[1] / s[2]) if s[2] else c for s, c in zip(sums, centres)]
    return labels


def spatial_areas(
    group_map: dict[str, list[str]], bbox_map: dict[str, dict], total_bounds: dict | None = None,
) -> list[dict]:
    """The model cut into areas (see the module doc), keyed ``A1``… by storey then position:
    ``{key, storey, floor, members, centre: (x, y), extent: ((x0, y0), (x1, y1))}`` (the extent is
    the one of the members' centres). ``bbox_map`` is
    ``{member id: {min_bounds, max_bounds}}``; ``total_bounds`` ``{min, max}`` is the model (the
    union of ``bbox_map`` when None). [] without usable bounds."""
    boxes = {str(k): b for k, b in ((k, _box(v)) for k, v in (bbox_map or {}).items()) if b is not None}
    model = _box(total_bounds) or _union(list(boxes.values()))
    if model is None:
        return []
    width, depth = model[1][0] - model[0][0], model[1][1] - model[0][1]
    if width <= 0 or depth <= 0:
        return []

    def structure(member: str) -> bool:
        lo, hi = boxes[member]
        return max((hi[0] - lo[0]) / width, (hi[1] - lo[1]) / depth) > SCENE_ZONE_STRUCTURE_FOOTPRINT_SHARE

    # Every placeable member once, in model order; structure and members without bounds are left out.
    placed: dict[str, None] = {}
    for ids in (group_map or {}).values():
        placed.update(dict.fromkeys(str(m) for m in ids if str(m) in boxes and not structure(str(m))))
    if not placed:
        return []

    floors = _storey_floors([boxes[m][0][2] for m in placed])
    storeys: list[list[str]] = [[] for _ in floors]
    for m in placed:
        z = boxes[m][0][2]
        storeys[max((i for i, f in enumerate(floors) if z >= f - SCENE_ZONE_STOREY_BELOW_M), default=0)].append(m)

    footprints = []
    for members in storeys:
        extent = _union([boxes[m] for m in members])
        footprints.append((extent[1][0] - extent[0][0]) * (extent[1][1] - extent[0][1]) if extent else 0.0)
    total_footprint = sum(footprints) or 1.0

    areas = []
    for storey, members in enumerate(storeys):
        if not members:
            continue
        k = min(
            math.ceil(footprints[storey] / SCENE_ZONE_AREA_TARGET_M2),
            max(1, round(SCENE_ZONE_AREAS_MAX * footprints[storey] / total_footprint)),
            len(members) // SCENE_ZONE_MIN_OBJECTS,
        )
        by_label: dict[int, list[str]] = {}
        for m, label in zip(members, _kmeans([_centre(boxes[m]) for m in members], max(1, k))):
            by_label.setdefault(label, []).append(m)
        for ids in by_label.values():
            centres = [_centre(boxes[m]) for m in ids]
            areas.append({
                "storey": storey,
                "floor": floors[storey],
                "members": ids,
                "centre": (sum(c[0] for c in centres) / len(ids), sum(c[1] for c in centres) / len(ids)),
                "extent": (
                    (min(c[0] for c in centres), min(c[1] for c in centres)),
                    (max(c[0] for c in centres), max(c[1] for c in centres)),
                ),
            })
    areas.sort(key=lambda a: (a["storey"], round(a["centre"][0], 3), round(a["centre"][1], 3)))
    return [{"key": f"A{i + 1}", **a} for i, a in enumerate(areas)]


def areas_prompt_text(areas: list[dict], group_map: dict[str, list[str]]) -> str:
    """One line per area for the analysis prompt: storey, extent and the groups standing there
    (the SCENE_ZONE_PROMPT_GROUPS_MAX largest, as ``<count> x <G key>``). "" for fewer than 2 areas
    (no split to propose)."""
    if len(areas) < 2:
        return ""
    group_of = {str(m): key for key, ids in (group_map or {}).items() for m in ids}
    lines = []
    for area in areas:
        counts: dict[str, int] = {}
        for m in area["members"]:
            key = group_of.get(m)
            if key:
                counts[key] = counts.get(key, 0) + 1
        top = sorted(counts.items(), key=lambda kv: -kv[1])[:SCENE_ZONE_PROMPT_GROUPS_MAX]
        lo, hi = area["extent"]
        lines.append(
            f"[{area['key']}] storey {area['storey'] + 1} (floor z {area['floor']:.1f} m), "
            f"x {lo[0]:.1f} to {hi[0]:.1f}, y {lo[1]:.1f} to {hi[1]:.1f}: "
            + ", ".join(f"{n} x {key}" for key, n in top)
        )
    return "\n".join(lines)


# ── zones ────────────────────────────────────────────────────────────────────

def _shares(given: list[float | None]) -> list[float]:
    """People shares adding up to 1: a missing one gets an equal part of what the others leave."""
    known = sum(s for s in given if s is not None)
    missing = [s for s in given if s is None]
    rest = max(0.0, 1.0 - known) / len(missing) if missing else 0.0
    filled = [rest if s is None else s for s in given]
    total = sum(filled)
    if total <= 0:
        return [round(1 / len(given), 3)] * len(given)
    return [round(s / total, 3) for s in filled]


def _with_unlisted(listed: list[list[dict]], areas: list[dict]) -> list[list[dict]]:
    """Each zone's areas plus the unlisted ones nearest to them (centre to centre) on their storey.
    An area of a storey without any zone stays out."""
    taken = {a["key"] for own in listed for a in own}
    out = [list(own) for own in listed]
    for area in areas:
        if area["key"] in taken:
            continue
        best: tuple[float, int] | None = None
        for i, own in enumerate(listed):
            for other in own:
                if other["storey"] != area["storey"]:
                    continue
                d = _dist2(area["centre"], other["centre"])
                if best is None or d < best[0]:
                    best = (d, i)
        if best is not None:
            out[best[1]].append(area)
    return out


def _outline(
    own: list[dict], others: list[list[dict]], boxes: dict[str, Box], model: Box, ceiling: float | None,
) -> dict:
    """Outline of a zone made of the areas ``own``: the hull of its members' footprints grown by
    SCENE_ZONE_OUTLINE_MARGIN_M and clipped to the model (it bounds where people stand and talk, not
    only where the furniture is), cut along the border with each other zone of its storey (the
    bisector of their two nearest area centres), a full storey high but never into the next storey
    (``ceiling``)."""
    m = SCENE_ZONE_OUTLINE_MARGIN_M
    (mx0, my0, _), (mx1, my1, _) = model
    members = [boxes[i] for a in own for i in a["members"]]

    def clip(v: float, lo: float, hi: float) -> float:
        return min(max(v, lo), hi)

    polygon = _convex_hull([
        (clip(x, mx0, mx1), clip(y, my0, my1))
        for lo, hi in members
        for x in (lo[0] - m, hi[0] + m)
        for y in (lo[1] - m, hi[1] + m)
    ])
    for other in others:
        pairs = [(a["centre"], b["centre"]) for a in own for b in other if a["storey"] == b["storey"]]
        if not pairs:
            continue
        mine, theirs = min(pairs, key=lambda pair: _dist2(*pair))
        cut = _clip_nearer(polygon, mine, theirs)
        if len(cut) >= 3:
            polygon = cut
    z_min = min(lo[2] for lo, _ in members)
    z_max = max(max(hi[2] for _, hi in members), z_min + SCENE_ZONE_STOREY_HEIGHT_M)
    if ceiling is not None:
        z_max = max(min(z_max, ceiling), z_min)
    return {
        "polygon": [[round(x, 3), round(y, 3)] for x, y in polygon],
        "z_min": round(z_min, 3),
        "z_max": round(z_max, 3),
    }


def build_zones(
    parsed: list[dict],
    group_map: dict[str, list[str]],
    bbox_map: dict[str, dict],
    total_bounds: dict | None,
) -> list[dict]:
    """Zones with outlines from parsed ``ZONE:`` lines (see the module doc), at most SCENE_ZONES_MAX,
    or [] when fewer than 2 hold. The areas are the ones ``spatial_areas`` gives for the same
    ``group_map``, ``bbox_map`` and ``total_bounds`` (the keys the prompt showed)."""
    if len(parsed) < 2:
        return []
    areas = spatial_areas(group_map, bbox_map, total_bounds)
    by_key = {a["key"]: a for a in areas}
    boxes = {str(k): b for k, b in ((k, _box(v)) for k, v in (bbox_map or {}).items()) if b is not None}
    model = _box(total_bounds) or _union(list(boxes.values()))
    if not areas or model is None:
        return []

    # A zone holds the areas listed for it that no earlier zone took, on the storey of its first one.
    taken: set[str] = set()
    zones: list[tuple[dict, list[dict]]] = []
    for zone in parsed:
        free = [by_key[k] for k in zone["areas"] if k in by_key and k not in taken]
        own = [a for a in free if a["storey"] == free[0]["storey"]]
        if not own or len(zones) >= SCENE_ZONES_MAX:
            continue
        taken.update(a["key"] for a in own)
        zones.append((zone, own))

    grown: list[list[dict]] = []
    while len(zones) >= 2:
        grown = _with_unlisted([own for _, own in zones], areas)
        sizes = [sum(len(a["members"]) for a in own) for own in grown]
        small = [i for i, n in enumerate(sizes) if n < SCENE_ZONE_MIN_OBJECTS]
        if not small:
            break
        smallest = min(small, key=sizes.__getitem__)
        zones = zones[:smallest] + zones[smallest + 1:]
    if len(zones) < 2:
        return []

    floors = sorted({a["floor"] for a in areas})
    position = {m: i for i, m in enumerate(m for ids in (group_map or {}).values() for m in map(str, ids))}
    shares = _shares([z["people_share"] for z, _ in zones])
    out = []
    for n, ((zone, _), own) in enumerate(zip(zones, grown)):
        above = [f for f in floors if f > own[0]["floor"]]
        ids = [m for a in own for m in a["members"]]
        out.append({
            "id": f"zone_{n + 1}",
            "title": zone["title"],
            "typology": zone["typology"],
            "object_ids": sorted(ids, key=position.__getitem__),
            "people_share": shares[n],
            "outline": _outline(
                own, [o for i, o in enumerate(grown) if i != n], boxes, model,
                # A member of the next storey may start this far under its floor.
                above[0] - SCENE_ZONE_STOREY_BELOW_M if above else None,
            ),
        })
    return out
