"""Play the Rhino plugin against a running backend, without Rhino (docs/reference/plugin-protocol.md).

A development check, not product code. Each step is one run; the token, project and session are kept in a state file
between runs, so the browser can be looked at in between.

  python scripts/plugin_push_check.py --api http://localhost:8100 pair --code K7MQ2XHD
  python scripts/plugin_push_check.py --api http://localhost:8100 full      # new project, two boxes, full push
  python scripts/plugin_push_check.py --api http://localhost:8100 move      # delta: the second box moves by 2 m
  python scripts/plugin_push_check.py --api http://localhost:8100 end       # end the live session

The pairing code comes from ``POST /api/plugin/pairing-codes`` called by the browser user who should own the project.
"""

import argparse
import json
import struct
import sys
import uuid
from pathlib import Path

import httpx
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
from utils.model_mesh import encode, mesh_hash  # after the path above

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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--api", default="http://localhost:8100")
    parser.add_argument("--state", default=str(Path.home() / ".soundisblue-plugin-check.json"))
    parser.add_argument("step", choices=("pair", "full", "move", "end"))
    parser.add_argument("--code")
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
        elif args.step == "end":
            call(client, "DELETE", f"/api/plugin/projects/{state['project_id']}/session/{state['session_id']}")
    state_file.write_text(json.dumps(state), encoding="utf-8")


if __name__ == "__main__":
    main()
