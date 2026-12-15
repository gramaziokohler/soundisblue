"""An old shared scene (Speckle model) as a project of the model store: the model and the scene, without any file
or database write. ``shared_scene_import.py`` places the result; ``scripts/import_shared_scene.py`` runs it.

The input is the export made while Speckle was still reachable (``scripts/export_shared_scenes.py`` on branch
``chore/share-export-speckle``), one folder per share:

- ``share.json``: the share row, the scene's version ids and ``loaded_version`` (the version the share view showed);
- ``objects.jsonl``: one line per Speckle node of that version (``id``, ``applicationId``, ``role`` = container /
  object / mesh / display_mesh / other, ``layer`` as ``"Root::Layer::Sub"``, ``owner_ids`` of a display mesh);
- ``geometry/model.npz``: the objects with geometry as the old simulations saw them, in metres, Z up.

**Object ids.** An object keeps its Rhino GUID (``applicationId``), so a later upload of the real .3dm updates it in
place; one without a GUID gets an id derived from its Speckle id. Old scenes name objects by Speckle id, by GUID, by
the id of one of their display meshes, and by ``<mesh id>#<n>``: the viewer (``@speckle/viewer`` WorldTree, version
2.26) names the second node of an id already in its tree ``<id>#<counter>``. A display mesh that two objects show is
therefore the first owner's node under its bare id and the second owner's as ``#<n>``; owners are listed in the order
the export walked them, which is the order the viewer added them. (Checked on the one real export: every object of
such a pair also has its own GUID key, and those agree with this rule in all six simulations where the two differ.)

**Relink to an uploaded model** (``ObjectIds.for_manifest``): the same ids reach the objects of a project whose .3dm
the user uploaded, through their GUIDs. Blocks: the export has each definition member once, as a "def-geo-…" object
without GUID, and the viewer named the node of each placed copy ``<id>~<n>``, ``n`` counting the nodes of all copies
(the copy's object, then its display mesh at ``n + 1``). The copy's placement cannot be told from ``n``, so a copy id
stands for every copy of its member in the new model (``block_targets`` finds the member by its box). An object
without faces (curve, point) has no object in the new model: its ids are counted apart, not as dropped.

**Kept as they are.** A tree node (layer) id that is not in the export, typically one of an older version, finds its
layer through the name stored beside it (``node_names``), so an acoustic region keeps its layer. A key of an analysis
group's ``object_ids`` that names nothing keeps its box under the old key, and an ``objectsInvolved`` entry that names
nothing stays: the readers use the box, and treat an id the model lacks like that of a deleted object.
"""

import json
import re
import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional, Sequence

import numpy as np

from config.constants import (
    GUID_PATTERN,
    MODEL_DEFAULT_LAYER,
    MODEL_ID_NAMESPACE,
    MODEL_LAYER_SEPARATOR,
    MODEL_REVISION_NOT_IN_PROJECT,
    MODEL_TREE_ROOT_ID_PREFIX,
    OLD_OBJECT_ID_PATTERN,
    OLD_SCENES_URL_PREFIX,
    PROJECT_FILES_URL_PREFIX,
    PROJECT_NAME_MAX_CHARS,
    SCENE_OBJECT_ID_DICT_KEYS,
    SCENE_OBJECT_ID_LINK_FIELDS,
    SCENE_OBJECT_ID_LINK_KEY,
    SCENE_OBJECT_ID_LIST_KEYS,
    SHARE_IMPORT_BLOCK_BOX_TOLERANCE_M,
    SHARE_IMPORT_SOURCE_FORMAT,
)
from models.schemas import ConvertedModel, ModelLayer, ModelSource
from services.model_import.converted import convert
from services.model_import.normalize import ImportOptions, ImportResult
from services.model_import.rhino3dm_reader import BlockMembers
from services.model_import.stable_ids import layer_id

_SPECKLE_LAYER_SEPARATOR = "::"
_DUPLICATE_MARK = "#"
_COPY_MARK = "~"
_ID_PARTS = re.compile(r"(?P<base>[^#~]+)(?:(?P<mark>[#~])(?P<n>\d+))?")
_BLOCK_KINDS = ("block", "block_ambiguous")
_INSTANCE_TYPE = "InstanceProxy"
# Lists of the scene whose items are cards: the report names a card by its list and position.
_CARD_LISTS = ("simulation_configs", "analysis_state.configs")
_VISIBILITY_FIELD = "saved_object_visibility"
_NODE_NAMES = "node_names"
_INVOLVED = "objectsInvolved"  # lists whose unknown entries stay (see the module docstring)
_COLLECTION_TYPE = "Collection"
_OLD_ID = re.compile(OLD_OBJECT_ID_PATTERN, re.IGNORECASE)
_GUID = re.compile(GUID_PATTERN)
_METRES = "m"
_Z_UP = "z"
# Scene fields of the old format that the conversion takes out on purpose (the schema drops other unknown ones).
_OLD_TOP_LEVEL_FIELDS = ("auth_token", "version_id", "model_id")
_OLD_SIMULATION_FIELD = "simulated_version_id"
# Kinds of a resolved id, strongest first: when two old keys of a dict land on one object, the stronger one wins.
_DIRECT_KINDS = ("guid", "object")
# Scene dicts keyed "<sound id>" or "<sound id>-<iteration>" (models/schemas.py SoundscapeData): their keys are
# written "*" in the reported paths, so a field is one line however many sounds have it.
_KEYED_BY_SOUND = ("iteration_links", "iteration_trims", "iteration_variations", "sound_variation_modes",
                   "excluded_iterations", "exclusion_reasons")
_ANY_KEY = "*"
_ITERATION_LINKS = "iteration_links"
_LINK_INDEX = "entityIndex"  # position in the card's linked entities (frontend refreshIterationEntityPositions)
_ITERATION_MARK = "-"  # "<sound id>-<iteration>"
# An analysis group's objects, {object id: {min_bounds, max_bounds}}: the app (sceneEdit/sceneCards.ts) and the
# generation (routers/generation.py) take the union box of a group's values. Old analyses gave an object's own key
# no bounds ({}) and its display mesh's key the mesh's box.
_GROUP_OBJECT_IDS = "object_ids"
_BOX_CORNERS = (("min_bounds", min), ("max_bounds", max))
# Fields whose ids this conversion rewrites; the scan for ids left skips them in a converted file.
_HANDLED_KEYS = (*SCENE_OBJECT_ID_DICT_KEYS, *SCENE_OBJECT_ID_LIST_KEYS, "node_ids", "entity_node_ids",
                 "entity_node_id", SCENE_OBJECT_ID_LINK_KEY)


# ── the export ───────────────────────────────────────────────────────────
@dataclass
class ShareExport:
    share: dict  # share.json
    lines: list[dict]  # objects.jsonl
    geometry: dict  # geometry/model.npz, by array name


def read_export(folder: Path, *, geometry: bool = True) -> ShareExport:
    """``geometry``: also read ``geometry/model.npz`` (a relink to an uploaded model does not need it)."""
    share = json.loads((folder / "share.json").read_text(encoding="utf-8"))
    with open(folder / "objects.jsonl", encoding="utf-8") as f:
        lines = [json.loads(line) for line in f if line.strip()]
    arrays_by_name: dict = {}
    if geometry:
        with np.load(folder / "geometry" / "model.npz") as arrays:
            arrays_by_name = {name: arrays[name] for name in arrays.files}
    return ShareExport(share, lines, arrays_by_name)


def count_instances(lines: Iterable[dict]) -> int:
    """Block instances of the exported model: the export does not place their copies (see the module docstring)."""
    return sum(_INSTANCE_TYPE in (line.get("speckle_type") or "") for line in lines)


def derived_object_id(speckle_id: str) -> str:
    """Id of an object that had no GUID: stable for the same Speckle object, never equal to a GUID of the model."""
    key = json.dumps(["speckle", speckle_id], separators=(",", ":"))
    return str(uuid.uuid5(uuid.UUID(MODEL_ID_NAMESPACE), key))


# ── ids ──────────────────────────────────────────────────────────────────
@dataclass
class Resolved:
    ids: list[str]
    kind: str  # guid | object | display_mesh | layer | root | block | block_ambiguous | no_geometry | unknown
    group: Optional[str] = None  # block kinds: Speckle id of the definition object the copy shows
    copy: Optional[int] = None  # block kinds: the viewer's number of the copy's object node


@dataclass(frozen=True)
class BlockTargets:
    """Where block copies of the old scene go in the uploaded model."""
    members: Mapping[str, list[str]]  # Speckle id of a definition object -> GUIDs of the members it may be
    copies: Mapping[str, list[str]]  # member GUID -> manifest ids of its copies


@dataclass(frozen=True)
class LayerMatch:
    """A layer of the new model found by the name of an old tree node."""
    id: str
    name: str
    path: str
    candidates: int  # layers with that name
    objects: int  # of the selection's objects, how many the layer holds


def _is_guid(value: str) -> bool:
    return bool(_GUID.fullmatch(value))


def block_targets(lines: Iterable[dict], members: BlockMembers, *, scale_to_m: float) -> BlockTargets:
    """Each exported definition object (no GUID, a box) → the members of the uploaded file with that box (in metres,
    each side within SHARE_IMPORT_BLOCK_BOX_TOLERANCE_M). Two equal members both match: the caller decides."""
    guids = list(members.boxes)
    boxes = np.array([members.boxes[g] for g in guids], dtype=np.float64).reshape(-1, 6) * scale_to_m
    found: dict[str, list[str]] = {}
    for line in lines:
        if (line.get("role") != "object" or _is_guid((line.get("applicationId") or "").lower())
                or not line.get("bbox_min") or not line.get("bbox_max") or not len(guids)):
            continue
        box = np.array([*line["bbox_min"], *line["bbox_max"]], dtype=np.float64)
        near = np.flatnonzero(np.abs(boxes - box).max(axis=1) <= SHARE_IMPORT_BLOCK_BOX_TOLERANCE_M)
        if len(near):
            found[line["id"]] = sorted(guids[i] for i in near)
    return BlockTargets(found, members.copies)


class ObjectIds:
    """Old object ids → ids of the new manifest (objects, and layers or the root where a tree node is meant)."""

    def __init__(
        self, lines: list[dict], new_ids: dict[str, str], layer_ids: dict[str, str], root_id: Optional[str], *,
        guids: Iterable[str] = (), blocks: Optional[BlockTargets] = None, layers: Sequence[ModelLayer] = (),
        object_layers: Optional[Mapping[str, str]] = None,
    ):
        """``guids``: manifest ids that a GUID key names directly; ``blocks``: where block copies go (relink only);
        ``layers`` and ``object_layers`` (object id -> layer id): the new model's layers, found by name."""
        self._lines = {line["id"]: line for line in lines if line.get("id")}
        self._new = new_ids  # Speckle id of an object with geometry -> manifest id
        self._by_guid = {new.lower(): new for new in (*new_ids.values(), *guids)}
        self._line_by_guid = {}
        for line in lines:
            guid = (line.get("applicationId") or "").lower()
            if _is_guid(guid):
                self._line_by_guid.setdefault(guid, line)
        for speckle_id, new in new_ids.items():
            guid = (self._lines.get(speckle_id, {}).get("applicationId") or "").lower()
            if guid:
                self._by_guid.setdefault(guid, new)
        self._layers = layer_ids  # Speckle id of a layer collection -> layer id
        self._root = root_id
        self._root_name = (self._lines.get(root_id or "") or {}).get("name")
        self._blocks = blocks
        self._model_layers = list(layers)
        self._object_layers = dict(object_layers or {})

    @classmethod
    def for_manifest(
        cls, lines: list[dict], object_layers: Mapping[str, str], layers: Sequence[ModelLayer], *,
        blocks: Optional[BlockTargets] = None,
    ) -> "ObjectIds":
        """Ids of an uploaded model's manifest (``object_layers``: object id -> layer id): an exported object is the
        manifest object with its GUID, a layer collection the manifest layer with its path."""
        object_ids = set(object_layers)
        layer_ids_by_path = {layer.path: layer.id for layer in layers}
        roots = [line for line in lines if line.get("role") == "container" and not line.get("parent_id")]
        root = roots[0] if len(roots) == 1 else None
        root_name = root.get("name") if root else None
        new_ids = {line["id"]: (line.get("applicationId") or "").lower() for line in lines if line.get("id")
                   and (line.get("applicationId") or "").lower() in object_ids}
        found_layers = {}
        for line in lines:
            if line.get("role") == "container" and line is not root and _COLLECTION_TYPE in (
                    line.get("speckle_type") or ""):
                path = MODEL_LAYER_SEPARATOR.join(_layer_segments(line.get("layer"), root_name))
                if path in layer_ids_by_path:
                    found_layers[line["id"]] = layer_ids_by_path[path]
        return cls(lines, new_ids, found_layers, root["id"] if root else None, guids=object_ids, blocks=blocks,
                   layers=layers, object_layers=object_layers)

    def layer_by_name(self, name: Any, project_id: str, geometry_ids: Iterable[str]) -> Optional["LayerMatch"]:
        """The new model's layer that an old tree node's name (or full path, "A::B") names: exact first, then in any
        case; of several, the one holding most of ``geometry_ids`` (its sublayers included), else the first. The
        name of the old model's root stands for the root."""
        if not isinstance(name, str) or not name:
            return None
        if name == self._root_name:
            return LayerMatch(f"{MODEL_TREE_ROOT_ID_PREFIX}{project_id}", name, "", 1, 0)
        path = name.replace(_SPECKLE_LAYER_SEPARATOR, MODEL_LAYER_SEPARATOR)
        found: list[ModelLayer] = []
        for fold in (str, str.casefold):
            found = [layer for layer in self._model_layers if fold(name) == fold(layer.name)
                     or fold(path) == fold(layer.path)]
            if found:
                break
        if not found:
            return None
        parents = {layer.id: layer.parent for layer in self._model_layers}
        held: Counter = Counter()
        for object_id in set(geometry_ids):
            layer, seen = self._object_layers.get(object_id), set()
            while layer and layer not in seen:
                seen.add(layer)
                held[layer] += 1
                layer = parents.get(layer)
        best = max(found, key=lambda layer: held[layer.id])  # max keeps the first of equals
        return LayerMatch(best.id, best.name, best.path, len(found), held[best.id])

    def block_members(self, group: str) -> list[str]:
        return list((self._blocks.members if self._blocks else {}).get(group, []))

    def block_copies(self, member: str) -> list[str]:
        return list((self._blocks.copies if self._blocks else {}).get(member, []))

    def resolve(self, raw: Any, project_id: str, *, nodes: bool = False) -> Resolved:
        """``nodes``: the id names an explorer row, which may be a layer or the whole model."""
        if not isinstance(raw, str) or not _OLD_ID.fullmatch(raw):
            return Resolved([], "unknown")
        parts = _ID_PARTS.fullmatch(raw)
        base, mark = parts["base"], parts["mark"]
        if mark == _COPY_MARK:
            return self._copy(base, int(parts["n"]))
        if base in self._new:
            return Resolved([self._new[base]], "object")
        if base.lower() in self._by_guid:
            return Resolved([self._by_guid[base.lower()]], "guid")
        line = self._lines.get(base) or self._line_by_guid.get(base.lower()) or {}
        owners = [self._new[o] for o in line.get("owner_ids") or [] if o in self._new]
        if line.get("role") == "display_mesh" and owners:
            # Bare id: the first owner's node. "#<n>": a later owner's; with more than two the number cannot tell
            # which one, so it stands for all of them.
            return Resolved(owners[1:] if mark and len(owners) > 1 else owners[:1], "display_mesh")
        if line.get("role") == "object" and line.get("face_count") == 0:
            return Resolved([], "no_geometry")
        if nodes and base == self._root:
            return Resolved([f"{MODEL_TREE_ROOT_ID_PREFIX}{project_id}"], "root")
        if nodes and base in self._layers:
            return Resolved([self._layers[base]], "layer")
        return Resolved([], "unknown")

    def _copy(self, base: str, number: int) -> Resolved:
        """``<id>~<n>``: the node of one block copy, the definition object's or (at n + 1) its display mesh's."""
        line = self._lines.get(base) or {}
        group, copy = base, number
        if line.get("role") == "display_mesh":
            group, copy = (line.get("owner_ids") or [""])[0], number - 1
        members = self.block_members(group)
        ids = _unique(i for member in members for i in self.block_copies(member))
        if not ids:
            return Resolved([], "unknown")
        return Resolved(ids, "block" if len(members) == 1 else "block_ambiguous", group, copy)


# ── the model ────────────────────────────────────────────────────────────
@dataclass
class ModelReport:
    n_objects: int = 0
    n_without_guid: int = 0  # kept an id derived from their Speckle id
    n_duplicate_guid: int = 0  # a second object with a GUID already taken: derived id too
    n_skipped: int = 0  # nothing left after removing degenerate triangles


@dataclass
class BuiltModel:
    model: ConvertedModel
    blobs: dict[str, bytes]
    ids: ObjectIds
    report: ModelReport


def _layer_segments(layer: Optional[str], root_name: Optional[str]) -> tuple[str, ...]:
    """A Speckle layer path without the connector's root collection, which is no Rhino layer."""
    segments = tuple(s for s in (layer or "").split(_SPECKLE_LAYER_SEPARATOR) if s)
    if root_name and segments[:1] == (root_name,):
        segments = segments[1:]
    return segments or (MODEL_DEFAULT_LAYER,)


def _short_type(speckle_type: Optional[str]) -> str:
    """``Objects.Other.Instance:Objects.Data.DataObject`` → ``DataObject`` (as the old explorer showed it)."""
    return (speckle_type or "").split(":")[-1].split(".")[-1] or "Object"


def build_model(export: ShareExport, name: str) -> BuiltModel:
    """The project's first revision: one object per exported object with geometry."""
    geometry = export.geometry
    if str(geometry["units"]) != _METRES:
        raise ValueError(f"the export's geometry is in {geometry['units']}, not metres")
    lines = {line["id"]: line for line in export.lines if line.get("id")}
    roots = [line for line in export.lines if line.get("role") == "container" and not line.get("parent_id")]
    root = roots[0] if len(roots) == 1 else None
    root_name = root.get("name") if root else None

    layers: dict[tuple[str, ...], ModelLayer] = {}

    def layer_for(segments: tuple[str, ...]) -> str:
        for depth in range(1, len(segments) + 1):
            path = segments[:depth]
            if path not in layers:
                text = MODEL_LAYER_SEPARATOR.join(path)
                parent = layers[path[:-1]].id if depth > 1 else None
                layers[path] = ModelLayer(id=layer_id(text), name=path[-1], path=text, parent=parent)
        return layers[segments].id

    container_layers = {
        line["id"]: layer_for(_layer_segments(line.get("layer"), root_name))
        for line in export.lines
        if line.get("role") == "container" and line is not root and _COLLECTION_TYPE in (line.get("speckle_type") or "")
    }

    result = ImportResult(units=_METRES, up_axis=_Z_UP)
    report = ModelReport()
    new_ids: dict[str, str] = {}
    vertices, faces = geometry["vertices"], geometry["faces"]
    for i, speckle_id in enumerate(str(s) for s in geometry["object_ids"]):
        guid = (str(geometry["object_application_ids"][i]) or lines.get(speckle_id, {}).get("applicationId")
                or "").strip().lower()
        if guid and _GUID.fullmatch(guid) and guid not in new_ids.values():
            new_ids[speckle_id] = guid
        else:
            report.n_duplicate_guid += bool(guid and _GUID.fullmatch(guid))
            report.n_without_guid += not (guid and _GUID.fullmatch(guid))
            new_ids[speckle_id] = derived_object_id(speckle_id)
        start, end = (int(v) for v in geometry["object_face_ranges"][i])
        used, triangles = np.unique(faces[start:end + 1].ravel(), return_inverse=True)
        before = len(result.objects)
        result.add(
            new_ids[speckle_id], str(geometry["object_names"][i]),
            layer_for(_layer_segments(str(geometry["object_layers"][i]), root_name)),
            vertices[used], triangles.reshape(-1, 3), _short_type(lines.get(speckle_id, {}).get("speckle_type")))
        if len(result.objects) == before:
            del new_ids[speckle_id]  # nothing left of it: references to it are dropped
    result.layers = list(layers.values())
    result.to_metres_z_up(ImportOptions(_METRES, _Z_UP))
    report.n_skipped = result.n_skipped
    model, blobs = convert(result, name, ImportOptions(_METRES, _Z_UP))
    model = model.model_copy(update={"source": ModelSource(
        kind="import", file_name=name, format=SHARE_IMPORT_SOURCE_FORMAT, units=_METRES, scale_to_m=1.0,
        up_axis=_Z_UP)})
    report.n_objects = len(model.objects)
    ids = ObjectIds(export.lines, new_ids, container_layers, root["id"] if root else None, layers=model.layers,
                    object_layers={o.id: o.layer for o in model.objects})
    return BuiltModel(model, blobs, ids, report)


def project_name(export: ShareExport) -> str:
    """The model's name on Speckle; the old scene only knew the model id."""
    model = export.share.get("model") or {}
    return (model.get("name") or export.share["share"]["model_id"])[:PROJECT_NAME_MAX_CHARS]


# ── the scene ────────────────────────────────────────────────────────────
@dataclass
class PartialHide:
    """A card that hid some copies of block members only: now all of their copies are hidden."""
    where: str  # "simulation_configs[2]"
    path: str  # the field
    members: int
    copies_hidden: int  # copies the old scene hid
    copies: int  # copies of these members in the new model, all hidden now


@dataclass
class LayerChoice:
    """An old tree node whose name several layers of the new model carry: the one chosen."""
    where: str  # the card, or the field
    name: str
    path: str  # the chosen layer's
    candidates: int
    objects: int  # of the selection's objects, how many it holds


@dataclass
class ConversionReport:
    rewritten: Counter = field(default_factory=Counter)  # old references turned into new ids, by field
    dropped: Counter = field(default_factory=Counter)  # references to nothing in the new model, by field
    no_geometry: Counter = field(default_factory=Counter)  # references to objects without faces (none in the model)
    blocks_exact: Counter = field(default_factory=Counter)  # block copies whose member is hidden in every copy
    blocks_partial: Counter = field(default_factory=Counter)  # block copies of members hidden in some copies only
    blocks_unmatched: Counter = field(default_factory=Counter)  # block copies of an unknown member (also dropped)
    kept_old_ids: Counter = field(default_factory=Counter)  # unresolved entries kept as they are (boxes, involved)
    nodes_by_id: Counter = field(default_factory=Counter)  # tree node ids found by their id (also rewritten)
    nodes_by_name: Counter = field(default_factory=Counter)  # ... by the name beside them (also rewritten)
    partial_hides: list[PartialHide] = field(default_factory=list)
    layer_choices: list[LayerChoice] = field(default_factory=list)  # a name held by several layers
    conflicts: Counter = field(default_factory=Counter)  # two keys of one dict on one object with other values
    ambiguous: int = 0  # "<mesh>#<n>" of a mesh shown by more than two objects: given to all but the first
    not_converted: Counter = field(default_factory=Counter)  # model ids left in fields this conversion does not know
    urls_rewritten: int = 0
    texts_emptied: int = 0  # texts naming the old workspace
    simulations_on_loaded: int = 0  # ran on the version the share showed: simulated on revision 1
    simulations_outdated: int = 0  # ran on an older version: outdated
    simulations_unknown: int = 0  # no version recorded: stays unknown
    removed_fields: list[str] = field(default_factory=list)


class _Converter:
    def __init__(self, ids: ObjectIds, project_id: str, old_prefix: str, new_prefix: str, workspace_id: str):
        self.ids, self.project_id = ids, project_id
        self.old_prefix, self.new_prefix, self.workspace_id = old_prefix, new_prefix, workspace_id
        self.report = ConversionReport()
        self.card = ""  # the card being converted, for the report

    def resolve(self, raw: Any, path: str, *, nodes: bool = False) -> Resolved:
        found = self.ids.resolve(raw, self.project_id, nodes=nodes)
        self.count(found.kind, path)
        self.report.ambiguous += found.kind == "display_mesh" and _DUPLICATE_MARK in raw and len(found.ids) > 1
        return found

    def count(self, kind: str, path: str) -> None:
        if kind == "block_unmatched":
            self.report.blocks_unmatched[path] += 1
            kind = "unknown"
        counter = {"unknown": self.report.dropped, "no_geometry": self.report.no_geometry,
                   "block": self.report.blocks_exact, "block_ambiguous": self.report.blocks_exact,
                   "block_exact": self.report.blocks_exact, "block_partial": self.report.blocks_partial,
                   }.get(kind, self.report.rewritten)
        counter[path] += 1

    def id_list(self, raw_ids: list, path: str, *, keep_unknown: bool = False) -> list[str]:
        """A list of ids, such as the hidden objects of a card. A block copy hides every copy of its member; the
        card's copies of one member decide whether that is what it showed (exact) or more (partial).
        ``keep_unknown``: an entry that names nothing of the model stays as it is."""
        found = [self.ids.resolve(raw, self.project_id) for raw in raw_ids]
        by_copy = {f.copy: f for f in found if f.kind in _BLOCK_KINDS}
        for i, raw in enumerate(raw_ids):
            parts = _ID_PARTS.fullmatch(raw) if isinstance(raw, str) else None
            if found[i].kind == "unknown" and parts and parts["mark"] == _COPY_MARK and int(parts["n"]) in by_copy:
                # The object node of a copy whose display mesh (n + 1) is known: an older version's id.
                found[i] = by_copy[int(parts["n"])]
        copies: dict[str, set[int]] = defaultdict(set)
        for f in found:
            if f.kind in _BLOCK_KINDS:
                copies[f.group].add(f.copy)
        groups_by_members = Counter(tuple(self.ids.block_members(group)) for group in copies)
        verdict, partial = {}, []
        for group, numbers in copies.items():
            members = self.ids.block_members(group)
            if len(members) > 1 and groups_by_members[tuple(members)] < len(members):
                verdict[group] = "block_unmatched"  # equal members, not all hidden: which one is unknown
                continue
            total = max(len(self.ids.block_copies(m)) for m in members)
            verdict[group] = "block_exact" if len(numbers) >= total else "block_partial"
            if verdict[group] == "block_partial":
                partial.append((len(numbers), total))
        if partial:
            self.report.partial_hides.append(PartialHide(
                self.card, path, len(partial), sum(n for n, _ in partial), sum(t for _, t in partial)))
        out = []
        for raw, f in zip(raw_ids, found):
            kind = verdict[f.group] if f.kind in _BLOCK_KINDS else f.kind
            if keep_unknown and (kind in ("unknown", "no_geometry", "block_unmatched")):
                self.report.kept_old_ids[path] += 1
                out.append(raw)
                continue
            self.count(kind, path)
            self.report.ambiguous += kind == "display_mesh" and _DUPLICATE_MARK in raw and len(f.ids) > 1
            if kind != "block_unmatched":
                out.extend(f.ids)
        return _unique(out)

    def value(self, node: Any, path: str) -> Any:
        if isinstance(node, dict):
            return self.mapping(node, path)
        if isinstance(node, list):
            if path in _CARD_LISTS:
                out = []
                for i, item in enumerate(node):
                    self.card = f"{path}[{i}]"
                    out.append(self.value(item, f"{path}[]"))
                self.card = ""
                return out
            return [self.value(item, f"{path}[]") for item in node]
        if isinstance(node, str):
            return self.text(node)
        return node

    def texts(self, node: Any) -> Any:
        """Only the addresses and workspace ids in ``node``, for the other JSON files of the scene."""
        if isinstance(node, dict):
            return {key: self.texts(item) for key, item in node.items()}
        if isinstance(node, list):
            return [self.texts(item) for item in node]
        return self.text(node) if isinstance(node, str) else node

    def text(self, value: str) -> str:
        if self.old_prefix in value:
            self.report.urls_rewritten += 1
            return value.replace(self.old_prefix, self.new_prefix)
        if self.workspace_id and self.workspace_id in value:
            self.report.texts_emptied += 1
            return ""
        return value

    def mapping(self, node: dict, path: str) -> dict:
        out = {}
        for key, item in node.items():
            child = _child(path, key)
            if key in SCENE_OBJECT_ID_DICT_KEYS and isinstance(item, dict):
                out[key] = self.id_dict(item, f"{child}.<key>", boxes=key == _GROUP_OBJECT_IDS)
            elif key in SCENE_OBJECT_ID_LIST_KEYS and isinstance(item, list):
                out[key] = self.id_list(item, f"{child}[]", keep_unknown=key == _INVOLVED)
            elif key in _KEYED_BY_SOUND and isinstance(item, dict):
                out[key] = {name: self.value(value, _child(child, _ANY_KEY)) for name, value in item.items()}
            elif key in ("node_ids", "entity_node_ids", "entity_node_id", SCENE_OBJECT_ID_LINK_KEY):
                out[key] = item  # below, with the fields aligned with them
            else:
                out[key] = self.value(item, child)
        if isinstance(out.get("node_ids"), list):
            self.aligned(out, "node_ids", ("node_names",), f"{path}.node_ids[]" if path else "node_ids[]", nodes=True)
        if isinstance(out.get("entity_node_ids"), list):
            self.aligned(out, "entity_node_ids", ("entity_indices", "entity_meta"),
                         f"{path}.entity_node_ids[]" if path else "entity_node_ids[]")
        if out.get("entity_node_id") is not None:
            ids = self.resolve(out["entity_node_id"], f"{path}.entity_node_id" if path else "entity_node_id").ids
            out["entity_node_id"] = ids[0] if ids else None
        if out.get(SCENE_OBJECT_ID_LINK_KEY):
            # An object, as for entity_node_id: the app links a sound to objects only (reconcile-entity-links.ts).
            ids = self.resolve(out[SCENE_OBJECT_ID_LINK_KEY], _child(path, SCENE_OBJECT_ID_LINK_KEY)).ids
            if ids:
                out[SCENE_OBJECT_ID_LINK_KEY] = ids[0]
            else:
                _unlink(out)
        return out

    def links(self, before: dict, after: dict) -> None:
        """Iteration links of the converted scene ``after``: ``entityIndex`` is a position in its card's linked
        entities, which lost those that name nothing of the model. A link left with nothing goes."""
        links, old_links = after.get(_ITERATION_LINKS), before.get(_ITERATION_LINKS)
        if not isinstance(links, dict) or not isinstance(old_links, dict):
            return
        cards = after.get("sound_configs") or []
        old_cards = before.get("sound_configs") or []
        card_of = {}
        for event in after.get("sound_events") or []:
            if isinstance(event, dict):
                card_of.setdefault(event.get("id"), _card_of(event, cards))
        for key in list(links):
            link = links[key]
            card = card_of.get(key.rpartition(_ITERATION_MARK)[0] or key)
            if isinstance(link, dict) and isinstance(link.get(_LINK_INDEX), int) and card is not None:
                self.link_index(link, _entity_ids(old_cards, card), _entity_ids(cards, card))
            if link == {} and old_links.get(key):
                del links[key]

    def link_index(self, link: dict, old_ids: Any, new_ids: Any) -> None:
        if not isinstance(old_ids, list) or not isinstance(new_ids, list):
            return  # an older card without entity_node_ids: as it was
        target = link.get(SCENE_OBJECT_ID_LINK_KEY)
        if not target and 0 <= link[_LINK_INDEX] < len(old_ids):
            found = self.ids.resolve(old_ids[link[_LINK_INDEX]], self.project_id).ids
            target = found[0] if found else None
        if target in new_ids:
            link[_LINK_INDEX] = new_ids.index(target)
        elif not link.get(SCENE_OBJECT_ID_LINK_KEY):  # linked by position to an entity that went
            self.report.dropped[f"{_ITERATION_LINKS}.{_ANY_KEY}.{_LINK_INDEX}"] += 1
            _unlink(link)

    def id_dict(self, values: dict, path: str, *, boxes: bool = False) -> dict:
        """Keys to new ids. Several old keys can land on one object: its own id or GUID beats a display mesh's.
        ``boxes``: the values are bounds of an analysis group's objects, merged into the box of both instead."""
        chosen: dict[str, tuple[int, Any]] = {}
        for raw, value in values.items():
            if boxes and not self.ids.resolve(raw, self.project_id).ids:
                found = Resolved([raw], "kept")  # names nothing of the model: its box stays, under the old key
                self.report.kept_old_ids[path] += 1
            else:
                found = self.resolve(raw, path)
            rank = _DIRECT_KINDS.index(found.kind) if found.kind in _DIRECT_KINDS else len(_DIRECT_KINDS)
            for new_id in found.ids:
                if new_id in chosen and boxes:
                    chosen[new_id] = (min(rank, chosen[new_id][0]), _union_box(chosen[new_id][1], value))
                    continue
                if new_id in chosen:
                    if chosen[new_id][1] != value:
                        self.report.conflicts[path] += 1
                    if rank >= chosen[new_id][0]:
                        continue
                chosen[new_id] = (rank, value)
        return {new_id: value for new_id, (_, value) in chosen.items()}

    def aligned(self, node: dict, key: str, others: tuple[str, ...], path: str, *, nodes: bool = False) -> None:
        """One new id per entry; an entry that resolves to nothing goes, with the entries aligned with it. ``nodes``:
        a tree node not found by its id is found by its name (``node_names``), which then becomes the layer's."""
        raw_ids = node[key]
        names = node.get(_NODE_NAMES) if nodes else None
        names = list(names) if isinstance(names, list) and len(names) == len(raw_ids) else None
        keep, new_ids = [], []
        for i, raw in enumerate(raw_ids):
            if not nodes:
                ids = self.resolve(raw, path).ids
            else:
                ids = self.ids.resolve(raw, self.project_id, nodes=True).ids
                match = None if ids or names is None else self.ids.layer_by_name(
                    names[i], self.project_id, node.get("geometry_ids") or [])
                if ids:
                    self.report.nodes_by_id[path] += 1
                elif match:
                    ids = [match.id]
                    names[i] = match.name
                    self.report.nodes_by_name[path] += 1
                    if match.candidates > 1:
                        self.report.layer_choices.append(
                            LayerChoice(self.card or path, match.name, match.path, match.candidates, match.objects))
                self.count("layer" if ids else "unknown", path)
            if ids and ids[0] not in new_ids:
                keep.append(i)
                new_ids.append(ids[0])
        node[key] = new_ids
        if names is not None:
            node[_NODE_NAMES] = names
        for other in others:
            values = node.get(other)
            if isinstance(values, list) and len(values) == len(raw_ids):
                node[other] = [values[i] for i in keep]


def _unique(values: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(values))


def _union_box(a: Any, b: Any) -> Any:
    """Two values of an analysis group's object: the box of both, so that the group's union box stays the same."""
    if not isinstance(a, dict) or not isinstance(b, dict):
        return a or b
    out = {**b, **a}
    for corner, pick in _BOX_CORNERS:
        points = [p for p in (a.get(corner), b.get(corner)) if isinstance(p, list) and p]
        if points:
            out[corner] = [pick(p[axis] for p in points) for axis in range(min(len(p) for p in points))]
    return out


def _child(path: str, key: str) -> str:
    return f"{path}.{key}" if path else key


def _unlink(link: dict) -> None:
    """A link without its object: what the app keeps of one whose object was deleted (its variant)."""
    for key in SCENE_OBJECT_ID_LINK_FIELDS:
        link.pop(key, None)


def _card_of(event: dict, cards: list) -> Optional[int]:
    """The card of a sound event as the app finds it (``prompt_index``); a speech line's index is no card
    position (card * factor + line), so its ``config_id`` names the card."""
    index = event.get("prompt_index")
    if isinstance(index, int) and 0 <= index < len(cards):
        return index
    config_id = event.get("config_id")
    found = [i for i, card in enumerate(cards) if config_id and isinstance(card, dict)
             and card.get("config_id") == config_id]
    return found[0] if found else None


def _entity_ids(cards: list, card: int) -> Any:
    found = cards[card] if card < len(cards) else None
    return found.get("entity_node_ids") if isinstance(found, dict) else None


def _converter(ids: ObjectIds, *, project_id: str, space_id: str, workspace_id: str, model_id: str) -> _Converter:
    return _Converter(
        ids, project_id, f"{OLD_SCENES_URL_PREFIX}/{workspace_id}/{model_id}/",
        f"{PROJECT_FILES_URL_PREFIX}/{space_id}/{project_id}/", workspace_id)


def rewrite_addresses(
    value: Any, *, project_id: str, space_id: str, workspace_id: str, model_id: str
) -> tuple[Any, ConversionReport]:
    """A JSON file of the scene other than ``soundscape.json``: addresses of the old scene folder lead to the
    project's, other texts that name the old workspace are emptied. Object ids are left as they are."""
    converter = _converter(ObjectIds([], {}, {}, None), project_id=project_id, space_id=space_id,
                           workspace_id=workspace_id, model_id=model_id)
    return converter.texts(value), converter.report


def convert_file(
    value: Any, ids: ObjectIds, *, project_id: str, space_id: str, workspace_id: str, model_id: str
) -> tuple[Any, ConversionReport]:
    """A JSON file of the scene's ``analysis/`` folder (model analyses, scenarios, foley): object ids as in
    ``soundscape.json``, and the addresses as in the other files. The generation reads its groups' object ids."""
    converter = _converter(ids, project_id=project_id, space_id=space_id, workspace_id=workspace_id,
                           model_id=model_id)
    out = converter.value(value, "")
    converter.report.not_converted = unconverted_references(out, ids, project_id)
    return out, converter.report


def convert_scene(
    scene: dict, ids: ObjectIds, *, project_id: str, space_id: str, name: str, workspace_id: str, model_id: str,
    loaded_version_id: Optional[str], head_revision: int = 1,
) -> tuple[dict, ConversionReport]:
    """``soundscape.json`` of the new project, as a dict: validate it with ``SoundscapeData`` before saving.
    ``head_revision``: the model revision the scene is of; a simulation of the version the share showed ran on it."""
    converter = _converter(ids, project_id=project_id, space_id=space_id, workspace_id=workspace_id,
                           model_id=model_id)
    report = converter.report
    out = {}
    for key, value in scene.items():
        if key in _OLD_TOP_LEVEL_FIELDS:
            report.removed_fields.append(key)
        elif key not in ("project_id", "model_name"):
            out[key] = converter.value({key: value}, "")[key]
    out.update(project_id=project_id, model_name=name, model_revision=head_revision)
    converter.links(scene, out)
    for simulation in out.get("simulation_configs") or []:
        if not isinstance(simulation, dict):
            continue
        ran_on = simulation.pop(_OLD_SIMULATION_FIELD, None)
        if f"simulation_configs[].{_OLD_SIMULATION_FIELD}" not in report.removed_fields and ran_on is not None:
            report.removed_fields.append(f"simulation_configs[].{_OLD_SIMULATION_FIELD}")
        if ran_on is None:
            report.simulations_unknown += 1
        elif ran_on == loaded_version_id:
            simulation["simulated_revision"] = head_revision
            report.simulations_on_loaded += 1
        else:
            simulation["simulated_revision"] = MODEL_REVISION_NOT_IN_PROJECT
            report.simulations_outdated += 1
    report.not_converted = unconverted_references(out, ids, project_id)
    return out, report


def visibility_summary(report: ConversionReport) -> tuple[int, int, int, int, int]:
    """References of the cards' saved visibility (hidden, isolated, excluded objects): (kept exactly, all,
    approximated, lost, naming an object without geometry)."""
    def total(counter: Counter) -> int:
        return sum(n for path, n in counter.items() if _VISIBILITY_FIELD in path)

    kept = total(report.rewritten) + total(report.blocks_exact)
    approximated, lost, no_geometry = total(report.blocks_partial), total(report.dropped), total(report.no_geometry)
    return kept, kept + approximated + lost + no_geometry, approximated, lost, no_geometry


def unconverted_references(
    scene: Any, ids: ObjectIds, project_id: str, path: str = "", *, converted: bool = True
) -> Counter:
    """Old model ids left in ``scene``, by field. ``converted``: it went through this conversion, so the fields it
    rewrites hold new ids and are skipped; a file copied as it is has all of its ids counted."""
    found: Counter = Counter()
    handled = _HANDLED_KEYS if converted else ()
    if isinstance(scene, dict):
        keyed = path.rpartition(".")[2] in _KEYED_BY_SOUND
        for key, value in scene.items():
            if key in handled:
                continue
            if ids.resolve(key, project_id, nodes=True).kind != "unknown":
                found[_child(path, "<key>")] += 1
            found.update(unconverted_references(value, ids, project_id, _child(path, _ANY_KEY if keyed else key),
                                                converted=converted))
    elif isinstance(scene, list):
        for item in scene:
            found.update(unconverted_references(item, ids, project_id, f"{path}[]", converted=converted))
    elif isinstance(scene, str) and ids.resolve(scene, project_id, nodes=True).kind != "unknown":
        found[path] += 1
    return found


def dropped_fields(before: Any, after: Any, path: str = "") -> list[str]:
    """Fields of ``before`` that ``after`` (its form after the schema) does not have, as sorted paths."""
    paths: set[str] = set()
    if isinstance(before, dict) and isinstance(after, dict):
        for key, value in before.items():
            child = f"{path}.{key}" if path else key
            if key not in after:
                paths.add(child)
            else:
                paths.update(dropped_fields(value, after[key], child))
    elif isinstance(before, list) and isinstance(after, list):
        for old, new in zip(before, after):
            paths.update(dropped_fields(old, new, f"{path}[]"))
    return sorted(paths)
