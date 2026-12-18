"""Zones of a space split into several scenes: parsed from the model analysis, outlined in code.

Stateless. Coordinates are Speckle Z-up metres (see ``utils/spatial.py``). The analysis LLM names
each zone in one ``ZONE: <title> | <typology> | <G keys> | <people share 0-1>`` line; the outline
is never the LLM's, it is built here from the bounds of the objects.

The analysis groups ``G<n>`` gather objects by type, not by place (``utils/entity_grouping.py``):
one group of chairs can stand in two rooms, so a hull of a zone's groups would span rooms. Rule:

* structure (a member spanning more than SCENE_ZONE_STRUCTURE_FOOTPRINT_SHARE of the model's width
  or depth: floors, ceilings, slabs, long walls) is in no zone;
* a zone is seeded by the members of the groups listed for that zone only, and only when the
  group's XY extent covers at most SCENE_ZONE_SEED_MAX_FOOTPRINT_SHARE of the model footprint;
* every other member goes to the nearest seed among the zones of its storey;
* a zone without seed, or left with fewer than SCENE_ZONE_MIN_OBJECTS objects, is dropped (its
  objects go to the others); fewer than 2 zones is no split at all.

A zone is ``{id, title, typology, object_ids, people_share, outline: {polygon: [[x, y], ...],
z_min, z_max}}``: the outline is the 2D convex hull of its members' footprints and their z range.
"""

from __future__ import annotations

import math
import re

from config.constants import (
    SCENE_ZONE_MIN_OBJECTS,
    SCENE_ZONE_OUTLINE_MARGIN_M,
    SCENE_ZONE_SEED_MAX_FOOTPRINT_SHARE,
    SCENE_ZONE_STOREY_BELOW_M,
    SCENE_ZONE_STOREY_HEIGHT_M,
    SCENE_ZONE_STRUCTURE_FOOTPRINT_SHARE,
    SCENE_ZONES_MAX,
)

_ZONE_LINE = re.compile(r"^[\s>*_#-]*ZONE[\s*_]*:[\s*_]*(.*)$", re.IGNORECASE)
_ZONE_LINES = re.compile(r"^[ \t>*_#-]*ZONE[ \t*_]*:.*$\n?", re.IGNORECASE | re.MULTILINE)
_GROUP_KEY = re.compile(r"\bG\d+\b", re.IGNORECASE)
_SHARE = re.compile(r"-?\d+(?:\.\d+)?")
_EDGE_CHARS = "`\"'*[] \t"

Box = tuple[list[float], list[float]]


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
    """The ``ZONE:`` lines of an analysis answer, in order: ``{title, typology, groups, people_share}``.
    A line without a title or without group keys, or echoing the format placeholder, is ignored."""
    zones: list[dict] = []
    for line in (text or "").splitlines():
        match = _ZONE_LINE.match(line)
        if not match:
            continue
        parts = match.group(1).split("|")
        if len(parts) < 3:
            continue
        title = _clean(parts[0])
        groups = list(dict.fromkeys(k.upper() for k in _GROUP_KEY.findall(parts[2])))
        if not title or not groups or parts[0].strip().startswith("["):
            continue
        zones.append({
            "title": title,
            "typology": _clean(parts[1]),
            "groups": groups,
            "people_share": _share(parts[3]) if len(parts) > 3 else None,
        })
    return zones


def strip_zone_lines(text: str) -> str:
    """The text without its ``ZONE:`` lines (so their group keys never reach an object's GROUPS)."""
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


def _rect_distance(x: float, y: float, box: Box) -> float:
    lo, hi = box
    return math.hypot(max(lo[0] - x, 0.0, x - hi[0]), max(lo[1] - y, 0.0, y - hi[1]))


def _cross(o: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _convex_hull(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Counter-clockwise convex hull (monotone chain)."""
    pts = sorted(set(points))
    if len(pts) <= 2:
        return pts
    lower: list[tuple[float, float]] = []
    for p in pts:
        while len(lower) >= 2 and _cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list[tuple[float, float]] = []
    for p in reversed(pts):
        while len(upper) >= 2 and _cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def _outline(boxes: list[Box], model: Box) -> dict:
    """Hull of the members' footprints grown by SCENE_ZONE_OUTLINE_MARGIN_M and clipped to the model, a
    full storey high: it bounds where people stand and talk, not only where the furniture is."""
    m = SCENE_ZONE_OUTLINE_MARGIN_M
    (mx0, my0, _), (mx1, my1, _) = model

    def clip(v: float, lo: float, hi: float) -> float:
        return min(max(v, lo), hi)

    corners = [
        (clip(x, mx0, mx1), clip(y, my0, my1))
        for lo, hi in boxes
        for x in (lo[0] - m, hi[0] + m)
        for y in (lo[1] - m, hi[1] + m)
    ]
    z_min = min(lo[2] for lo, _ in boxes)
    z_max = max(max(hi[2] for _, hi in boxes), z_min + SCENE_ZONE_STOREY_HEIGHT_M)
    return {
        "polygon": [[round(x, 3), round(y, 3)] for x, y in _convex_hull(corners)],
        "z_min": round(z_min, 3),
        "z_max": round(z_max, 3),
    }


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


def _assign(
    seeds: list[list[str]], members: list[str], boxes: dict[str, Box],
) -> list[list[str]]:
    """Each zone's seeds plus the members nearest to them (XY) among the zones of their storey."""
    floors = [min(boxes[m][0][2] for m in seed) for seed in seeds]
    out = [list(seed) for seed in seeds]
    for member in members:
        lo, hi = boxes[member]
        cx, cy = (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2
        best: tuple[float, int] | None = None
        for i, seed in enumerate(seeds):
            if not floors[i] - SCENE_ZONE_STOREY_BELOW_M <= lo[2] < floors[i] + SCENE_ZONE_STOREY_HEIGHT_M:
                continue
            distance = min(_rect_distance(cx, cy, boxes[m]) for m in seed)
            if best is None or distance < best[0]:
                best = (distance, i)
        if best is not None:
            out[best[1]].append(member)
    return out


def build_zones(
    parsed: list[dict],
    group_map: dict[str, list[str]],
    bbox_map: dict[str, dict],
    total_bounds: dict | None,
) -> list[dict]:
    """Zones with outlines from parsed ``ZONE:`` lines (see the module doc), at most SCENE_ZONES_MAX,
    or [] when fewer than 2 hold. ``bbox_map`` is ``{member id: {min_bounds, max_bounds}}``;
    ``total_bounds`` ``{min, max}`` is the model (the union of ``bbox_map`` when None)."""
    if len(parsed) < 2:
        return []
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
    group_members: dict[str, list[str]] = {}
    for key, ids in (group_map or {}).items():
        kept = [str(m) for m in ids if str(m) in boxes and not structure(str(m))]
        group_members[key.upper()] = kept
        placed.update(dict.fromkeys(kept))

    listed: dict[str, int] = {}
    for zone in parsed:
        for key in zone["groups"]:
            listed[key] = listed.get(key, 0) + 1

    def seeds_of(zone: dict) -> list[str]:
        seed: list[str] = []
        for key in zone["groups"]:
            members = group_members.get(key) or []
            extent = _union([boxes[m] for m in members])
            if listed[key] != 1 or extent is None:
                continue
            area = (extent[1][0] - extent[0][0]) * (extent[1][1] - extent[0][1])
            if area <= SCENE_ZONE_SEED_MAX_FOOTPRINT_SHARE * width * depth:
                seed.extend(m for m in members if m not in seed)
        return seed

    zones = [(z, s) for z, s in ((z, seeds_of(z)) for z in parsed) if s][:SCENE_ZONES_MAX]
    while len(zones) >= 2:
        seeded = {m for _, s in zones for m in s}
        rest = [m for m in placed if m not in seeded]
        members = _assign([s for _, s in zones], rest, boxes)
        small = [i for i, ids in enumerate(members) if len(ids) < SCENE_ZONE_MIN_OBJECTS]
        if not small:
            break
        smallest = min(small, key=lambda i: len(members[i]))
        zones = zones[:smallest] + zones[smallest + 1:]
    if len(zones) < 2:
        return []

    order = {m: i for i, m in enumerate(placed)}
    shares = _shares([z["people_share"] for z, _ in zones])
    return [
        {
            "id": f"zone_{n + 1}",
            "title": zone["title"],
            "typology": zone["typology"],
            "object_ids": sorted(ids, key=order.__getitem__),
            "people_share": shares[n],
            "outline": _outline([boxes[m] for m in ids], model),
        }
        for n, ((zone, _), ids) in enumerate(zip(zones, members))
    ]
