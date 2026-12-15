"""Export, for every live public share link, the Speckle data a later conversion to the
app's own model store needs (read-only; written only under the output folder).

Production still stores models on Speckle; ``feat/local-models`` replaces that with
Rhino GUIDs and metre / Z-up geometry. Shared scenes name model objects by Speckle ids,
so before the Speckle code and tokens go away this records, per share:

  <out>/<share_id>/share.json      share row (creator hashed), scene version ids, the
                                   version the share view loads, model name/source/units
  <out>/<share_id>/objects.jsonl   one line per object of that version (ids, GUID, layer,
                                   display meshes with counts, bbox, centroid in m, Z up)
  <out>/<share_id>/geometry/model.npz  the whole model as get_model_geometry sees it
  <out>/<share_id>/coverage.json   every object id the scene names, found / with GUID
  <out>/index.json                 one summary row per exported share

Run from the repo root with the backend interpreter:
    python scripts/export_shared_scenes.py [--share ID] [--out DIR] [--dry-run] [--force]
Outside the checkout (e.g. a copy fetched from a branch), pass ``--repo <checkout>``.
Speckle access needs SPECKLE_TOKEN, loaded from ``.env.local`` / ``.env`` as the backend does.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

COORDINATES = {"unit": "m", "up_axis": "Z", "note": "Speckle units scaled to metres like the viewer "
               "(getConversionFactor) and get_model_geometry; Speckle world is Z up"}
# Same table as SpeckleService._extract_geometry_from_display_values.
UNIT_TO_METRES = {
    "m": 1.0, "meters": 1.0, "metre": 1.0, "metres": 1.0,
    "mm": 0.001, "millimeters": 0.001, "millimetres": 0.001,
    "cm": 0.01, "centimeters": 0.01, "centimetres": 0.01,
    "ft": 0.3048, "feet": 0.3048, "in": 0.0254, "inches": 0.0254,
    "yd": 0.9144, "yards": 0.9144,
}
# Scene fields that name model objects: list fields (by key) and dicts keyed by object id.
OBJECT_ID_LIST_KEYS = {
    "geometry_ids", "node_ids", "selectedObjectIds", "speckle_geometry_object_ids",
    "hidden_ids", "isolated_ids", "excluded_ids", "allObjectIds", "all_object_ids",
}
OBJECT_ID_DICT_KEYS = {"speckle_material_assignments", "speckle_scattering_assignments"}
ID_SHAPE = re.compile(
    r"^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:#\d+)?$",
    re.IGNORECASE,
)
VERSIONS_LIMIT = 50
EXPORT_DIRNAME = "share_export"
PARTIAL_SUFFIX = ".partial"


# ── Pure helpers (tested without network) ────────────────────────────────

def canonical_id(value: str) -> str:
    """Strip the viewer's ``#<n>`` duplicate suffix (as utils.geometry.canonical_object_id)."""
    return value.split("#", 1)[0]


def is_id_shaped(value: Any) -> bool:
    return isinstance(value, str) and bool(ID_SHAPE.match(value))


def hash_value(value: Optional[str]) -> Optional[str]:
    return hashlib.sha256(value.encode("utf-8")).hexdigest() if value else None


def collect_scene_references(scene: dict) -> tuple[dict[str, set[str]], dict[str, list[str]]]:
    """Object ids a scene names.

    Returns ``(refs, other)``: ``refs`` maps each id (as stored) to the field paths naming
    it, from the known object-id fields; ``other`` maps every other field path holding
    id-shaped strings or keys to those values, so a field this script does not know about
    still shows up (coverage reports how many of them match the model).
    Paths drop list indices: ``simulation_configs[].speckle_geometry_object_ids[]``.
    """
    refs: dict[str, set[str]] = {}
    other: dict[str, list[str]] = {}

    def add(target: dict, key: str, path: str) -> None:
        target.setdefault(key, set()).add(path)

    def walk(node: Any, path: str, known: bool) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                child = f"{path}.{key}" if path else key
                if key in OBJECT_ID_DICT_KEYS and isinstance(value, dict):
                    for obj_id in value:
                        add(refs, obj_id, f"{child}.<key>")
                    continue
                if is_id_shaped(key):
                    other.setdefault(f"{path}.<key>" if path else "<key>", []).append(key)
                    walk(value, f"{path}.<id>" if path else "<id>", False)
                    continue
                walk(value, child, key in OBJECT_ID_LIST_KEYS)
        elif isinstance(node, list):
            for item in node:
                walk(item, f"{path}[]", known)
        elif is_id_shaped(node):
            if known:
                add(refs, node, path)
            else:
                other.setdefault(path, []).append(node)

    walk(scene, "", False)
    return refs, other


def decode_face_count(faces: list) -> int:
    """Polygons in a Speckle face list ``[n, i0..in-1, ...]`` (n 0/1 = legacy tri/quad)."""
    count, i = 0, 0
    while i < len(faces):
        n = int(faces[i])
        if n < 3:
            n += 3
        count += 1
        i += n + 1
    return count


def mesh_stats(vertices: list, faces: list, scale: float) -> dict:
    """Vertex/face counts, AABB and vertex-mean centroid of a flat Speckle mesh, scaled."""
    import numpy as np

    points = np.asarray(vertices, dtype=float).reshape(-1, 3) * scale
    stats = {"vertex_count": int(len(points)), "face_count": decode_face_count(faces)}
    if len(points):
        stats["bbox_min"] = [round(float(v), 6) for v in points.min(axis=0)]
        stats["bbox_max"] = [round(float(v), 6) for v in points.max(axis=0)]
        stats["centroid"] = [round(float(v), 6) for v in points.mean(axis=0)]
    return stats


def merge_stats(parts: Iterable[dict]) -> dict:
    """Combine mesh stats: summed counts, union AABB, vertex-weighted centroid."""
    parts = [p for p in parts if p]
    total_v = sum(p["vertex_count"] for p in parts)
    merged = {"vertex_count": total_v, "face_count": sum(p["face_count"] for p in parts)}
    boxed = [p for p in parts if "bbox_min" in p]
    if boxed:
        merged["bbox_min"] = [min(p["bbox_min"][a] for p in boxed) for a in range(3)]
        merged["bbox_max"] = [max(p["bbox_max"][a] for p in boxed) for a in range(3)]
        merged["centroid"] = [
            round(sum(p["centroid"][a] * p["vertex_count"] for p in boxed) / max(total_v, 1), 6)
            for a in range(3)
        ]
    return merged


def build_coverage(refs: dict[str, set[str]], other: dict[str, list[str]], objects: list[dict]) -> dict:
    """Match scene references against exported object lines (by Speckle id, display
    mesh id or applicationId, ignoring ``#n`` suffixes)."""
    by_id = {o["id"]: o for o in objects if o.get("id")}
    by_app: dict[str, dict] = {}
    for o in objects:
        if o.get("applicationId") and o.get("role") != "display_mesh":
            by_app.setdefault(o["applicationId"].lower(), o)

    def resolve(raw: str) -> tuple[Optional[str], Optional[dict]]:
        key = canonical_id(raw)
        hit = by_id.get(key)
        if hit:
            if hit.get("role") == "display_mesh" and hit.get("owner_ids"):
                return "display_mesh_id", by_id.get(hit["owner_ids"][0]) or hit
            return "speckle_id", hit
        hit = by_app.get(key.lower())
        return ("application_id", hit) if hit else (None, None)

    ids: dict[str, dict] = {}
    fields: dict[str, dict] = {}
    for raw, paths in sorted(refs.items()):
        match, obj = resolve(raw)
        guid = (obj or {}).get("applicationId") or None
        ids[raw] = {
            "fields": sorted(paths), "found": obj is not None, "match": match,
            "object_id": (obj or {}).get("id"), "application_id": guid,
        }
        owners = (by_id.get(canonical_id(raw)) or {}).get("owner_ids") or []
        if match == "display_mesh_id" and len(owners) > 1:
            ids[raw]["all_owner_ids"] = owners  # one mesh shown by several objects
        for path in paths:
            f = fields.setdefault(path, {"referenced": 0, "found": 0, "with_guid": 0})
            f["referenced"] += 1
            f["found"] += obj is not None
            f["with_guid"] += bool(guid)
    unique = {canonical_id(k) for k in ids}
    found = {canonical_id(k) for k, v in ids.items() if v["found"]}
    guid = {canonical_id(k) for k, v in ids.items() if v["application_id"]}
    other_summary = {
        path: {"count": len(values), "match_model": sum(resolve(v)[1] is not None for v in values)}
        for path, values in sorted(other.items())
    }
    return {
        "totals": {"referenced": len(unique), "found": len(found), "with_guid": len(guid)},
        "fields": dict(sorted(fields.items())),
        "other_id_like_fields": other_summary,
        "ids": ids,
    }


def viewer_version(versions: list[dict], legacy_apps: Iterable[str], unitless_apps: Iterable[str],
                   projection_marker: str, units_marker: str) -> dict:
    """Which version the share view loads and what ``ensure_model_ready`` would do.

    The share view loads the model URL unpinned (it may not call ensure-ready), so the
    viewer gets the LATEST version. ``ensure_model_ready`` (run by the owner's app) would
    re-materialize it when it is a bundle or a pre-fix legacy copy; this never does.
    """
    latest = versions[0]
    ref = latest.get("referenced_object") or ""
    bundle = next((v for v in versions if (v.get("referenced_object") or "").startswith("bundle.")), None)
    heal = None
    if ref.startswith("bundle."):
        heal = "latest is a bundle-only version (viewer cannot load it until materialized)"
    elif latest.get("source_application") in legacy_apps and bundle is not None:
        message = latest.get("message") or ""
        if projection_marker not in message:
            heal = "legacy copy predates the displayValue applicationId fix"
        elif bundle.get("source_application") in unitless_apps and units_marker not in message:
            heal = "legacy copy of a unitless source predates the units fix"
    original = next(
        (v.get("source_application") for v in versions if v.get("source_application") not in legacy_apps),
        latest.get("source_application"),
    )
    return {"version": latest, "ensure_model_ready_would_heal": heal,
            "original_source_application": original, "bundle_version_id": (bundle or {}).get("id")}


# ── Environment, database, files ─────────────────────────────────────────

def load_env(repo: Path) -> None:
    """Load ``.env.local`` (override) then ``.env``, nearest to the checkout first, as main.py."""
    from dotenv import load_dotenv

    def nearest(name: str) -> Optional[Path]:
        for folder in (repo, *repo.parents):
            if (folder / name).is_file():
                return folder / name
        return None

    if (local := nearest(".env.local")):
        load_dotenv(local, override=True)
    if (env := nearest(".env")):
        load_dotenv(env)


def read_shares(db_path: Path, share_id: Optional[str]) -> list[dict]:
    con = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        sql = "SELECT * FROM model_shares WHERE revoked_at IS NULL"
        params: tuple = ()
        if share_id:
            sql += " AND share_id = ?"
            params = (share_id,)
        return [dict(r) for r in con.execute(sql + " ORDER BY created_at", params)]
    finally:
        con.close()


def git_commit(repo: Path) -> Optional[str]:
    try:
        return subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True,
                              text=True, check=True).stdout.strip()
    except Exception:
        return None


def write_json(path: Path, data: Any) -> None:
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")


def folder_size(path: Path) -> int:
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file())


# ── Speckle ──────────────────────────────────────────────────────────────

def _version_dict(v: Any) -> dict:
    created = getattr(v, "created_at", None)
    return {
        "id": v.id,
        "referenced_object": getattr(v, "referenced_object", None),
        "source_application": getattr(v, "source_application", None),
        "message": getattr(v, "message", None),
        "created_at": created.isoformat() if created else None,
    }


def walk_objects(root: Any, root_units: str) -> list[dict]:
    """One line per Speckle node with an id, mirroring get_model_geometry's layer rule."""
    from specklepy.objects import Base

    lines: dict[str, dict] = {}
    visited: set[int] = set()

    def is_mesh(obj: Any) -> bool:
        return isinstance(getattr(obj, "vertices", None), list) and "faces" in obj.get_member_names()

    def units_of(obj: Any) -> str:
        units = getattr(obj, "units", None)
        return str(getattr(units, "value", units) or root_units).lower()

    def walk(obj: Any, parent: Optional[str], layer: Optional[str], owner: Optional[str]) -> Optional[dict]:
        if not isinstance(obj, Base) or id(obj) in visited:
            return lines.get(getattr(obj, "id", None) or "")
        visited.add(id(obj))
        display = getattr(obj, "displayValue", None)
        mesh = is_mesh(obj)
        if getattr(obj, "name", None) and not mesh and display is None:
            layer = f"{layer}::{obj.name}" if layer else obj.name
            role = "container"
        else:
            role = "display_mesh" if (mesh and owner) else "mesh" if mesh else "object" if display is not None else "other"
        obj_id = getattr(obj, "id", None)
        line = {
            "id": obj_id, "applicationId": getattr(obj, "applicationId", None),
            "name": getattr(obj, "name", None), "layer": layer,
            "speckle_type": getattr(obj, "speckle_type", None), "parent_id": parent,
            "units": units_of(obj) if (mesh or "units" in obj.get_member_names()) else None, "role": role,
        }
        if mesh:
            line.update(mesh_stats(obj.vertices, obj.faces, UNIT_TO_METRES.get(units_of(obj), 1.0)))
        if owner:
            line["owner_ids"] = [owner]
        if obj_id:
            lines[obj_id] = line
        mesh_lines = []
        for name in obj.get_member_names():
            value = getattr(obj, name, None)
            items = value if isinstance(value, list) else [value]
            for item in items:
                if not isinstance(item, Base):
                    continue
                if name == "displayValue":
                    # A mesh shared by several objects (same Speckle id, maybe a
                    # separate Python object per owner) keeps one line with every owner.
                    existing = lines.get(getattr(item, "id", None) or "")
                    if existing is not None:
                        if obj_id not in existing.setdefault("owner_ids", []):
                            existing["owner_ids"].append(obj_id)
                        mesh_lines.append(existing)
                        continue
                    child = walk(item, obj_id or parent, layer, obj_id)
                    if child is not None:
                        mesh_lines.append(child)
                else:
                    walk(item, obj_id or parent, layer, None)
        if display is not None and not mesh:
            line["display_mesh_ids"] = [m["id"] for m in mesh_lines if m.get("id")]
            line.update(merge_stats(m for m in mesh_lines if "vertex_count" in m))
        return line

    walk(root, None, None, None)
    return list(lines.values())


def export_share(share: dict, scene: dict, client: Any, out_dir: Path, commit: Optional[str]) -> dict:
    """Write one share's export into ``out_dir`` (a fresh folder); returns the index row."""
    import numpy as np
    from specklepy.api import operations
    from specklepy.transports.memory import MemoryTransport
    from specklepy.transports.server import ServerTransport

    from config.constants import SPECKLE_LEGACY_COPY_SOURCE_APPS, SPECKLE_UNITLESS_SOURCE_APPS
    from services import speckle_service as ss

    started = time.time()
    project_id, model_id = scene.get("project_id"), share["model_id"]
    if not project_id:
        raise ValueError("scene has no project_id")
    mwv = client.model.get_with_versions(model_id=model_id, project_id=project_id, versions_limit=VERSIONS_LIMIT)
    versions = [_version_dict(v) for v in (mwv.versions.items if mwv and mwv.versions else [])]
    if not versions:
        raise ValueError("model has no versions")
    decision = viewer_version(versions, SPECKLE_LEGACY_COPY_SOURCE_APPS, SPECKLE_UNITLESS_SOURCE_APPS,
                              ss._PROJECTION_FIX_MARKER, ss._UNITS_FIX_MARKER)
    loaded = decision["version"]

    transport = ServerTransport(stream_id=project_id, client=client)
    root = operations.receive(loaded["referenced_object"], remote_transport=transport,
                              local_transport=MemoryTransport())
    units_fix = None
    if decision["original_source_application"] in SPECKLE_UNITLESS_SOURCE_APPS:
        units_fix = ss._fix_unitless_source_units(root)  # in memory; no-op on a fixed copy
    root_units = str(getattr(getattr(root, "units", None), "value", getattr(root, "units", None)) or "m").lower()

    objects = walk_objects(root, root_units)
    with open(out_dir / "objects.jsonl", "w", encoding="utf-8") as f:
        for line in objects:
            f.write(json.dumps(line, ensure_ascii=False) + "\n")

    service = ss.SpeckleService.__new__(ss.SpeckleService)
    geometry = service._extract_geometry_from_display_values(root)
    (out_dir / "geometry").mkdir()
    ranges = [geometry["object_face_ranges"][oid] for oid in geometry["object_ids"]]
    np.savez_compressed(
        out_dir / "geometry" / "model.npz",
        vertices=np.asarray(geometry["vertices"], dtype=np.float64).reshape(-1, 3),
        faces=np.asarray(geometry["faces"], dtype=np.int64).reshape(-1, 3),
        object_ids=np.asarray(geometry["object_ids"], dtype=str),
        object_names=np.asarray([str(n) for n in geometry["object_names"]], dtype=str),
        object_application_ids=np.asarray([a or "" for a in geometry["object_application_ids"]], dtype=str),
        object_layers=np.asarray([geometry["object_layers"].get(o) or "" for o in geometry["object_ids"]], dtype=str),
        object_face_ranges=np.asarray(ranges, dtype=np.int64).reshape(-1, 2),
        units=np.asarray("m"),
    )

    refs, other = collect_scene_references(scene)
    coverage = build_coverage(refs, other, objects)
    write_json(out_dir / "coverage.json", coverage)

    scene_ids = {v["id"] for v in versions}
    row = {
        "share_id": share["share_id"],
        "model_name": mwv.name,
        "object_count": len(objects),
        "geometry_object_count": len(geometry["object_ids"]),
        "coverage": coverage["totals"],
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "script_commit": commit,
        "elapsed_s": round(time.time() - started, 1),
    }
    write_json(out_dir / "share.json", {
        "share": {k: share.get(k) for k in ("share_id", "workspace_id", "model_id", "created_at", "revoked_at")}
        | {"created_by_sha256": hash_value(share.get("created_by"))},
        "scene": {
            "project_id": project_id, "model_name": scene.get("model_name"),
            "version_id": scene.get("version_id"), "simulated_version_id": scene.get("simulated_version_id"),
            "version_id_in_history": scene.get("version_id") in scene_ids if scene.get("version_id") else None,
            "simulated_version_id_in_history": (
                scene.get("simulated_version_id") in scene_ids if scene.get("simulated_version_id") else None),
        },
        "model": {
            "name": mwv.name, "declared_units": root_units,
            "original_source_application": decision["original_source_application"],
            "versions": versions,
        },
        "loaded_version": loaded | {
            "why": "the share view loads the model URL unpinned: the latest version",
            "ensure_model_ready_would_heal": decision["ensure_model_ready_would_heal"],
            "bundle_version_id": decision["bundle_version_id"],
            "units_fix_applied_in_export": units_fix,
        },
        "coordinates": COORDINATES,
        "export": row,
    })
    return row


# ── CLI ──────────────────────────────────────────────────────────────────

def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--share", help="export only this share id")
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[1],
                        help="checkout holding backend/ (default: this script's repo)")
    parser.add_argument("--data-dir", type=Path, help="backend data folder (default: <repo>/backend/data)")
    parser.add_argument("--out", type=Path, help=f"output folder (default: <data-dir>/{EXPORT_DIRNAME})")
    parser.add_argument("--dry-run", action="store_true", help="list what would be exported; no Speckle calls")
    parser.add_argument("--force", action="store_true", help="re-export shares already exported")
    args = parser.parse_args(argv)

    repo = args.repo.resolve()
    backend = repo / "backend"
    if not (backend / "services" / "speckle_service.py").is_file():
        print(f"error: {backend} is not a backend folder with speckle_service.py (use --repo)")
        return 2
    data_dir = (args.data_dir or backend / "data").resolve()
    out = (args.out or data_dir / EXPORT_DIRNAME).resolve()
    shares = read_shares(data_dir / "app.db", args.share)

    plan = []
    for share in shares:
        scene = data_dir / "soundscapes" / share["workspace_id"] / share["model_id"] / "soundscape.json"
        done = (out / share["share_id"] / "share.json").is_file()
        status = "no scene" if not scene.is_file() else "exported" if done and not args.force else "to export"
        plan.append((share, scene, status))
        print(f"{share['share_id']}  model {share['model_id']}  {status}")
    print(f"{len(shares)} live share(s); {sum(s == 'to export' for *_, s in plan)} to export -> {out}")
    if args.dry_run or not any(s == "to export" for *_, s in plan):
        return 0

    load_env(repo)
    sys.path.insert(0, str(backend))
    import logging
    logging.basicConfig(level=logging.WARNING)
    logging.getLogger("services.speckle_service").setLevel(logging.WARNING)
    from specklepy.api.client import SpeckleClient

    from config.constants import SPECKLE_SERVER_URL
    from services.runtime_config import resolve_speckle_token

    token = resolve_speckle_token()
    if not token:
        print("error: SPECKLE_TOKEN is not configured")
        return 2
    client = SpeckleClient(host=SPECKLE_SERVER_URL)
    client.authenticate_with_token(token)
    commit = git_commit(repo)

    out.mkdir(parents=True, exist_ok=True)
    failures = 0
    for share, scene_path, status in plan:
        if status != "to export":
            continue
        sid = share["share_id"]
        final, partial = out / sid, out / f"{sid}{PARTIAL_SUFFIX}"
        shutil.rmtree(partial, ignore_errors=True)
        partial.mkdir()
        try:
            with open(scene_path, encoding="utf-8") as f:
                scene = json.load(f)
            row = export_share(share, scene, client, partial, commit)
            shutil.rmtree(final, ignore_errors=True)
            partial.rename(final)
            c = row["coverage"]
            print(f"{sid}: '{row['model_name']}' {row['object_count']} objects, referenced {c['referenced']}, "
                  f"found {c['found']}, with GUID {c['with_guid']}, {row['elapsed_s']} s, "
                  f"{folder_size(final) / 1e6:.1f} MB")
        except Exception as exc:  # one share failing must not stop the others
            failures += 1
            shutil.rmtree(partial, ignore_errors=True)
            message = str(exc).replace(share["workspace_id"], "<workspace>")
            print(f"{sid}: FAILED {type(exc).__name__}: {message}")

    index = []
    for share_json in sorted(out.glob("*/share.json")):
        if share_json.parent.name.endswith(PARTIAL_SUFFIX):
            continue
        index.append(json.loads(share_json.read_text(encoding="utf-8"))["export"])
    write_json(out / "index.json", {"generated_at": datetime.now(timezone.utc).isoformat(), "shares": index})
    print(f"index: {len(index)} export(s); {failures} failure(s)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
