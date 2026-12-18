# backend/utils/foley_points.py
"""Positioned background sources along a wide opening.

The foley agent places every background sound that has an origin at that origin. A bed heard
along an opening wider than FOLEY_WIDE_OPENING_M (a long window, a glass front) comes with 2 to
FOLEY_POINTS_MAX ``points`` along it. ``split_foley_points`` turns such an entry into one
positioned entry per point:

* ids ``<id>_p1`` .. ``<id>_pN`` (never ``_<n>``, which trigger references read as an iteration);
* the same Text-to-Audio prompt plus, after the first part, FOLEY_POINT_PROMPT_DETAIL: generated files
  are named by a hash of the prompt, so identical prompts would give one identical clip per part (a
  correlated, comb-filtered phantom); "(part k)" is added to the display name;
* level ``levelDbA - 10·log10(N)``: N uncorrelated sources at that level sum to the agent's level;
* placed by its point, not by a linked object (``objectsInvolved`` emptied).

Stateless and pure: no service or FastAPI imports.
"""

from __future__ import annotations

import math

from config.constants import FOLEY_POINT_LEVEL_DECIMALS, FOLEY_POINT_PROMPT_DETAIL, FOLEY_POINTS_MAX

_POINT_DIMENSIONS = 3


def _valid_points(raw) -> list[list[float]]:
    """The usable [x, y, z] points of an entry (finite numbers), at most FOLEY_POINTS_MAX."""
    points: list[list[float]] = []
    for point in raw if isinstance(raw, list) else []:
        if not isinstance(point, (list, tuple)) or len(point) != _POINT_DIMENSIONS:
            continue
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in point):
            continue
        points.append([float(v) for v in point])
    return points[:FOLEY_POINTS_MAX]


def _part_level(level, count: int):
    """The level of one of ``count`` parts, or the value unchanged when it is not a number."""
    if isinstance(level, bool) or not isinstance(level, (int, float)) or not math.isfinite(level):
        return level
    return round(level - 10 * math.log10(count), FOLEY_POINT_LEVEL_DECIMALS)


def split_foley_points(sounds: list) -> list[dict]:
    """Foley entries with one entry per point of every entry that has ``points``.

    Entries without usable points are kept as they are (non-dict items dropped). One point only
    moves the entry there. The ``points`` key is removed from every entry it was read from.
    """
    out: list[dict] = []
    for sound in sounds:
        if not isinstance(sound, dict):
            continue
        points = _valid_points(sound.get("points"))
        base = {k: v for k, v in sound.items() if k != "points"}
        if not points:
            out.append(base)
            continue
        if len(points) == 1:
            out.append({**base, "position": points[0], "objectsInvolved": []})
            continue
        for k, point in enumerate(points, start=1):
            part = {
                **base,
                "id": f"{base.get('id', '')}_p{k}",
                "soundName": f"{base.get('soundName', '')} (part {k})",
                "description": (
                    base.get("description", "") if k == 1
                    else f"{base.get('description', '')}, {FOLEY_POINT_PROMPT_DETAIL.format(k=k, n=len(points))}"
                ),
                "position": point,
                "objectsInvolved": [],
            }
            if "levelDbA" in base:
                part["levelDbA"] = _part_level(base["levelDbA"], len(points))
            out.append(part)
    return out
