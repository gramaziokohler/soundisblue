"""Object, block member and layer ids (the rules are part of the format: ``docs/reference/model-format.md``).

Sounds, materials and receivers are attached to object ids, so an object has to keep its id when the file is
exported again. Rhino files bring their own ids; the other formats only have names, and ``assign_ids`` compares the
new objects with the revision they replace.
"""

import json
import uuid
from collections import defaultdict
from dataclasses import dataclass
from typing import Callable, Hashable, Iterable, Mapping, Sequence

import numpy as np
from scipy.spatial import cKDTree

from config.constants import MODEL_ID_MATCH_MIN_SHARE, MODEL_ID_NAMESPACE

_NAMESPACE = uuid.UUID(MODEL_ID_NAMESPACE)


def _derived(key: str) -> str:
    return str(uuid.uuid5(_NAMESPACE, key))


def _key(*parts) -> str:
    """Compact JSON, so that no separator inside a name can make two keys equal."""
    return json.dumps(parts, ensure_ascii=False, separators=(",", ":"))


def block_member_id(guids: Iterable[str]) -> str:
    """Id of an expanded block member: the instance's id, the nested instances' ids, then the member's id."""
    return _derived("/".join(guids).lower())


def format_id(file_type: str) -> str:
    """Id of the only object of a .stl or .ply file."""
    return _derived(file_type)


def layer_id(path: str) -> str:
    return _derived(_key("layer", path))


def object_id(layer_path: str, name: str, ordinal: int = 1) -> str:
    return _derived(_key("object", layer_path, name, *([ordinal] if ordinal > 1 else [])))


@dataclass(frozen=True)
class Identity:
    """What an object without its own id is recognised by."""
    key: tuple[str, str]  # layer path, name
    mesh: str
    center: tuple[float, float, float]


def assign_ids(objects: Sequence[Identity], previous: Mapping[str, Identity]) -> list[str]:
    """One id per object: that of the previous object it continues, else a new one derived from its key.

    An object continues one with the same key (same mesh first, then the nearest bounding box centre), else one
    with the same mesh, which was renamed or moved to another layer.
    """
    ids: dict[int, str] = {}
    old_by_key: dict[Hashable, list[str]] = defaultdict(list)
    new_by_key: dict[Hashable, list[int]] = defaultdict(list)
    for old_id, old in previous.items():
        old_by_key[old.key].append(old_id)
    for i, obj in enumerate(objects):
        new_by_key[obj.key].append(i)

    for key, new in new_by_key.items():
        old = old_by_key.get(key, [])
        new, old = _pair_equal(new, old, objects, previous, ids, lambda obj: obj.mesh)
        new, old = _pair_equal(new, old, objects, previous, ids, lambda obj: obj.center)
        _pair_nearest(new, old, objects, previous, ids)

    taken = set(ids.values())
    _pair_equal([i for i in range(len(objects)) if i not in ids], [o for o in previous if o not in taken],
                objects, previous, ids, lambda obj: obj.mesh)

    # A previous id is never given to an object that does not continue it, even when the object there is gone.
    taken = set(previous)
    next_ordinal: dict[Hashable, int] = defaultdict(lambda: 1)
    for i, obj in enumerate(objects):
        while i not in ids:
            candidate = object_id(*obj.key, next_ordinal[obj.key])
            next_ordinal[obj.key] += 1
            if candidate not in taken:
                ids[i] = candidate
    return [ids[i] for i in range(len(objects))]


def _pair_equal(
    new: list[int], old: list[str], objects: Sequence[Identity], previous: Mapping[str, Identity], ids: dict[int, str],
    value: Callable[[Identity], Hashable],
) -> tuple[list[int], list[str]]:
    """Pair objects for which ``value`` is the same, in order; returns the unpaired ones."""
    by_value: dict[Hashable, list[str]] = defaultdict(list)
    for old_id in reversed(old):
        by_value[value(previous[old_id])].append(old_id)
    left = []
    for i in new:
        same = by_value.get(value(objects[i]))
        if same:
            ids[i] = same.pop()
        else:
            left.append(i)
    remaining = {o for group in by_value.values() for o in group}
    return left, [o for o in old if o in remaining]


def _pair_nearest(
    new: list[int], old: list[str], objects: Sequence[Identity], previous: Mapping[str, Identity], ids: dict[int, str]
) -> None:
    """Pair by bounding box centre until one side is used up. In each round every old object takes the closest of
    the new ones that are nearest to it. Rounds that pair almost nothing, because many objects share a centre, would
    take forever: the rest is then paired in order."""
    def centers(items: list, of: Callable) -> np.ndarray:
        return np.array([of(item).center for item in items])

    while new and old:
        possible = min(len(new), len(old))
        distance, nearest = cKDTree(centers(old, previous.__getitem__)).query(centers(new, objects.__getitem__))
        order = np.argsort(distance, kind="stable")
        targets, first = np.unique(nearest[order], return_index=True)
        winners = order[first]
        ids.update((new[w], old[t]) for w, t in zip(winners.tolist(), targets.tolist()))
        new = np.delete(np.array(new), winners).tolist()
        old = np.delete(np.array(old), targets).tolist()
        if len(winners) < possible * MODEL_ID_MATCH_MIN_SHARE:
            break
    ids.update(zip(new, old))
