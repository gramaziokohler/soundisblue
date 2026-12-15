"""Play the Rhino plugin against a running backend, without Rhino (docs/reference/plugin-protocol.md).

A development check, not product code. Each step is one run; the token, project and session are kept in a state file
between runs, so the browser can be looked at in between.

  python scripts/plugin_push_check.py --api http://localhost:8100 pair --code K7MQ2XHD
  python scripts/plugin_push_check.py --api http://localhost:8100 full      # new project, two boxes, full push
  python scripts/plugin_push_check.py --api http://localhost:8100 move      # delta: the second box moves by 2 m
  python scripts/plugin_push_check.py --api http://localhost:8100 end       # end the live session

With a project made by uploading a model file in the app, the same file plays the Rhino document:

  python scripts/plugin_push_check.py link --project <id> --file hall.3dm   # session + full reconcile, nothing new
  python scripts/plugin_push_check.py moves --object <id> --count 50       # timed in-place moves of one object

The pairing code comes from ``POST /api/plugin/pairing-codes`` called by the browser user who should own the project.
"""

import argparse
import json
import statistics
import struct
import sys
import time
import uuid
from pathlib import Path

import httpx
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
from utils.model_mesh import decode, encode, mesh_hash  # after the path above

LAYER = "00000000-0000-4000-8000-000000000001"
BOXES = ("00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2")


def box(x: float, y: float, size: float) -> bytes:
    """An axis-aligned box in metres, 12 triangles wound counter-clockwise seen from outside."""
    corners = np.array([[x + dx * size, y + dy * size, dz * size] for dz in (0, 1) for dy in (0, 1) for dx in (0, 1)])
    faces = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    triangles = [t for a, b, c, d in faces for t in ((a, b, c), (c, d, a))]
    return encode(corners.astype(float), np.array(triangles))


def frames(blobs: list[bytes]) -> bytes:
    return b"".join(bytes.fromhex(mesh_hash(b)) + struct.pack("<I", len(b)) + b for b in blobs)


def entry(object_id: str, blob: bytes, name: str) -> dict:
    return {"id": object_id, "name": name, "layer": LAYER, "mesh": mesh_hash(blob), "source_type": "Brep"}


def call(client: httpx.Client, method: str, path: str, **kwargs) -> dict:
    response = client.request(method, path, **kwargs)
    print(f"{method} {path} -> {response.status_code}")
    if response.status_code >= 400:
        sys.exit(f"refused: {response.text}")
    return response.json() if response.content else {}


def push(client: httpx.Client, state: dict, blobs: list[bytes], **body) -> dict:
    pid = state["project_id"]
    missing = call(client, "POST", f"/api/plugin/projects/{pid}/model/blobs/missing",
                   json={"hashes": [mesh_hash(b) for b in blobs]})["missing"]
    print(f"  missing: {len(missing)} of {len(blobs)}")
    if missing:
        call(client, "PUT", f"/api/plugin/projects/{pid}/model/blobs",
             content=frames([b for b in blobs if mesh_hash(b) in missing]),
             headers={"Content-Type": "application/octet-stream"})
    result = call(client, "POST", f"/api/plugin/projects/{pid}/model/revisions",
                  json={"session_id": state["session_id"], **body})
    print(f"  revision {result['revision']}, version {result['version']}")
    return result


def read_file(path: str) -> tuple[dict, list[dict], dict[str, bytes]]:
    """The model file as the app's import reads it: source, objects (with the file's ids) and their blobs."""
    from services.model_import import ImportOptions, read_model
    from services.model_import.converted import convert, objects_with_ids

    started = time.perf_counter()
    model, blobs = convert(read_model(path), Path(path).name, ImportOptions())
    # As the import job: a .3dm names its objects; only files without ids get derived ones.
    objects = [o.model_dump() for o in (objects_with_ids(model, None) if model.derived_ids else model.objects)]
    print(f"  read {Path(path).name}: {len(objects)} objects in {time.perf_counter() - started:.1f} s")
    layers = [{"id": layer.id, "name": layer.name, "path": layer.path, "parent": layer.parent,
               "visible": layer.visible} for layer in model.layers]
    return {"units": model.source.units, "layers": layers}, objects, blobs


def upsert(obj: dict, mesh: str) -> dict:
    return {"id": obj["id"], "name": obj["name"], "layer": obj["layer"], "mesh": mesh,
            "source_type": obj["source_type"] or "Mesh", "visible": obj["visible"]}


def renew(client: httpx.Client, state: dict) -> None:
    call(client, "POST", f"/api/plugin/projects/{state['project_id']}/session",
         json={"session_id": state["session_id"], "doc_name": state["doc_name"]})


def link(client: httpx.Client, state: dict, project_id: str, path: str) -> None:
    """Start a session on an uploaded project and reconcile the whole file, as `SoundIsBlueSync` does."""
    source, objects, blobs = read_file(path)
    state.update(project_id=project_id, session_id=uuid.uuid4().hex, doc_name=Path(path).name, file=path)
    renew(client, state)
    head = call(client, "GET", f"/api/plugin/projects/{project_id}/model/head")
    unchanged = sum(1 for o in objects if head["objects"].get(o["id"]) == o["mesh"])
    print(f"  {len(objects)} objects, {unchanged} unchanged in the app, {len(head['objects'])} in the head")
    started = time.perf_counter()
    push(client, state, [blobs[o["mesh"]] for o in objects], base_revision=head["revision"] or 0, full=True,
         units=source["units"] if source["units"] in ("mm", "cm", "m", "in", "ft") else None,
         layers=source["layers"], upserts=[upsert(o, o["mesh"]) for o in objects])
    print(f"  full reconcile took {time.perf_counter() - started:.2f} s")


def moves(client: httpx.Client, state: dict, object_id: str, count: int, step_m: float, pause_s: float) -> None:
    """Move one object by `step_m` along x, `count` times, one push each, and time every push."""
    _, objects, blobs = read_file(state["file"])
    obj = next(o for o in objects if o["id"] == object_id)
    positions, triangles = decode(blobs[obj["mesh"]])
    pid = state["project_id"]
    renew(client, state)
    revision = call(client, "GET", f"/api/plugin/projects/{pid}/model/head")["revision"]
    times = []
    for i in range(1, count + 1):
        blob = encode(positions + [i * step_m, 0.0, 0.0], triangles)
        started = time.perf_counter()
        revision = push(client, state, [blob], base_revision=revision,
                        upserts=[upsert(obj, mesh_hash(blob))])["revision"]
        times.append(time.perf_counter() - started)
        print(f"  move {i}: revision {revision} at {time.time():.3f} (epoch s), push {times[-1] * 1000:.0f} ms")
        time.sleep(pause_s)
    print(f"  {count} pushes: median {statistics.median(times) * 1000:.0f} ms, max {max(times) * 1000:.0f} ms")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--api", default="http://localhost:8100")
    parser.add_argument("--state", default=str(Path.home() / ".soundisblue-plugin-check.json"))
    parser.add_argument("step", choices=("pair", "full", "move", "end", "link", "moves"))
    parser.add_argument("--code")
    parser.add_argument("--project", help="link: id of a project made by uploading --file in the app")
    parser.add_argument("--file", help="link: the model file the project was made from")
    parser.add_argument("--object", help="moves: id of the object to move")
    parser.add_argument("--count", type=int, default=5)
    parser.add_argument("--step-m", type=float, default=0.05)
    parser.add_argument("--pause-s", type=float, default=1.0)
    args = parser.parse_args()
    state_file = Path(args.state)
    state = json.loads(state_file.read_text(encoding="utf-8")) if state_file.is_file() else {}

    with httpx.Client(base_url=args.api, timeout=30) as client:
        if args.step == "pair":
            paired = call(client, "POST", "/api/plugin/pair", json={"code": args.code, "device_name": "plugin check"})
            state = {"token": paired["token"]}
        else:
            client.headers["Authorization"] = f"Bearer {state['token']}"
        if args.step == "full":
            state["project_id"] = call(client, "POST", "/api/plugin/projects", json={"name": "Plugin check"})["project_id"]
            state["session_id"] = uuid.uuid4().hex
            call(client, "POST", f"/api/plugin/projects/{state['project_id']}/session",
                 json={"session_id": state["session_id"], "doc_name": "check.3dm"})
            blobs = [box(0, 0, 4), box(6, 0, 2)]
            push(client, state, blobs, base_revision=0, full=True, units="m",
                 layers=[{"id": LAYER, "name": "Boxes", "path": "Boxes"}],
                 upserts=[entry(BOXES[0], blobs[0], "big"), entry(BOXES[1], blobs[1], "small")])
            print(f"open: http://localhost:3100/?project={state['project_id']}")
        elif args.step == "move":
            pid = state["project_id"]
            head = call(client, "GET", f"/api/plugin/projects/{pid}/model/head")
            call(client, "POST", f"/api/plugin/projects/{pid}/session",
                 json={"session_id": state["session_id"], "doc_name": "check.3dm"})
            moved = box(6, 2, 2)
            push(client, state, [moved], base_revision=head["revision"], upserts=[entry(BOXES[1], moved, "small")])
        elif args.step == "link":
            link(client, state, args.project, args.file)
        elif args.step == "moves":
            moves(client, state, args.object, args.count, args.step_m, args.pause_s)
        elif args.step == "end":
            call(client, "DELETE", f"/api/plugin/projects/{state['project_id']}/session/{state['session_id']}")
    state_file.write_text(json.dumps(state), encoding="utf-8")


if __name__ == "__main__":
    main()
