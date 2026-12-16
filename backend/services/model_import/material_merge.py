"""Fewer render materials for the viewer, which draws one batch per material: materials that look the same always
become one, and only past the limit do similar ones merge, in steps that get coarser until the count fits.

A group keeps the material its objects use most (the first one on a tie), with its own id, name and values, in the
place of the group's first material.
"""

import math
from collections import Counter
from typing import Callable, Hashable

from config.constants import MODEL_MATERIAL_MERGE_STEPS
from models.schemas import ModelMaterial


def merge_materials(
    materials: list[ModelMaterial], uses: Counter, limit: int
) -> tuple[list[ModelMaterial], dict[str, str]]:
    """(the materials left, ``{material id: id of the one that stands for it}``). ``uses``: objects per material id.
    The result can still exceed ``limit`` when no step fits; the caller then applies the limit."""
    kept, remap = _merge(materials, uses, _look)
    for colour_step, scalar_step in MODEL_MATERIAL_MERGE_STEPS:
        if len(kept) <= limit:
            break
        group_uses = Counter()
        for material_id, standing in remap.items():
            group_uses[standing] += uses[material_id]
        kept, step = _merge(kept, group_uses, lambda m: _similar(m, colour_step, scalar_step))
        remap = {material_id: step[standing] for material_id, standing in remap.items()}
    return kept, remap


def _merge(
    materials: list[ModelMaterial], uses: Counter, key: Callable[[ModelMaterial], Hashable]
) -> tuple[list[ModelMaterial], dict[str, str]]:
    groups: dict[Hashable, list[ModelMaterial]] = {}
    for material in materials:
        groups.setdefault(key(material), []).append(material)
    kept, remap = [], {}
    for group in groups.values():
        standing = max(group, key=lambda m: uses[m.id])  # max keeps the first of equals
        kept.append(standing)
        remap.update({m.id: standing.id for m in group})
    return kept, remap


def _look(m: ModelMaterial) -> tuple:
    """What the viewer draws; the id and the name do not count."""
    return m.color, m.opacity, m.roughness, m.metalness, m.emissive


def _similar(m: ModelMaterial, colour_step: int, scalar_step: float) -> tuple:
    channels = (int(hex_colour[i:i + 2], 16) for hex_colour in (m.color, m.emissive) for i in (1, 3, 5))
    scalars = (m.opacity, m.roughness, m.metalness)
    return (*(c // colour_step for c in channels), *(math.floor(v / scalar_step) for v in scalars))
