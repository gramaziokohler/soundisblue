# backend/utils/geometry.py
# Stateless geometry helpers for the acoustic simulation pipeline.

"""Helpers that map per-object values to mesh faces and collect the air seeds of a simulation."""

from typing import Any, Callable, Optional


def map_object_values_to_faces(
    values_by_object: dict,
    object_face_ranges: dict,
    cast: Optional[Callable[[Any], Any]] = None,
) -> tuple[dict[int, Any], int, int]:
    """
    Expand per-object values (material id, scattering...) to per-face values
    using the geometry's ``{object_id: [start_face, end_face]}`` ranges.

    Keys are the model's object ids, matched exactly: an id that is not among the ranges is counted as
    skipped. Returns ``(face_values, n_matched, n_skipped)``.
    """
    face_values: dict[int, Any] = {}
    matched = skipped = 0
    for obj_id, value in values_by_object.items():
        if obj_id not in object_face_ranges:
            skipped += 1
            continue
        matched += 1
        start, end = object_face_ranges[obj_id]
        v = cast(value) if cast else value
        for face_idx in range(int(start), int(end) + 1):
            face_values[face_idx] = v
    return face_values, matched, skipped


def seeds_from_pairs(pairs: list[dict]) -> list[dict]:
    """
    Unique sources then receivers of source/receiver pairs, in first-seen
    order: ``[{"id", "kind", "position"}]``. Used as the air seeds of the
    simulation mesh preparation.
    """
    seen: dict[tuple[str, str], dict] = {}
    for pair in pairs:
        for kind in ("source", "receiver"):
            key = (kind, str(pair[f"{kind}_id"]))
            if key not in seen:
                seen[key] = {"id": key[1], "kind": kind, "position": [float(x) for x in pair[f"{kind}_position"]]}
    sources = [v for (k, _), v in seen.items() if k == "source"]
    receivers = [v for (k, _), v in seen.items() if k == "receiver"]
    return sources + receivers

