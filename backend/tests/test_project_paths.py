# backend/tests/test_project_paths.py
"""Project folder layout under data/projects, ids that try to leave it, and the model schemas and constants."""

import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/

from config import constants  # noqa: E402
from models import schemas  # noqa: E402
from services import paths  # noqa: E402
from services.metadata_store import MetadataStore  # noqa: E402

SPACE = "0123456789abcdef" * 2
PROJECT = "0123456789abcdef"
HASH = "fedcba9876543210" * 2
BAD_IDS = [
    "", ".", "..", "../..", "..\\..", "/etc", "C:\\Windows", "a/b", "a\\b", "\x00", None, 7,
    PROJECT.upper(), PROJECT + "\n", PROJECT[:-1], PROJECT[:-2] + "..", PROJECT[:-1] + "/", SPACE + "a",
    "０123456789abcdef",  # full-width zero
]


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "PROJECTS_DATA_DIR", str(tmp_path / "projects"))
    return tmp_path / "projects"


def test_layout(root):
    project = root / SPACE / PROJECT
    assert paths.project_dir(SPACE, PROJECT) == project
    assert paths.model_dir(SPACE, PROJECT) == project / "model"
    assert paths.model_revision_path(SPACE, PROJECT, 7) == project / "model" / "revisions" / "7.json"
    assert paths.model_mesh_path(SPACE, PROJECT, HASH) == project / "model" / "meshes" / "fe" / f"{HASH}.bin"
    assert paths.model_source_path(SPACE, PROJECT, ".3dm") == project / "model" / "source" / "latest.3dm"
    assert not root.exists()  # path helpers never touch the disk


def test_default_root_is_not_the_old_soundscape_folder():
    data_dir = constants.BACKEND_DIR / "data"
    assert Path(constants.PROJECTS_DATA_DIR) == data_dir / "projects"
    assert paths.project_dir(SPACE, PROJECT).is_relative_to(data_dir / "projects")


@pytest.mark.parametrize("bad", BAD_IDS)
def test_crafted_ids_are_rejected(root, bad):
    for call in (
        lambda: paths.project_dir(bad, PROJECT),
        lambda: paths.project_dir(SPACE, bad),
        lambda: paths.model_dir(SPACE, bad),
        lambda: paths.model_mesh_path(SPACE, PROJECT, bad),
        lambda: paths.model_source_path(SPACE, PROJECT, bad),
    ):
        with pytest.raises(ValueError):
            call()


@pytest.mark.parametrize("bad", [0, -1, "1", "../1", 1.0, True, None])
def test_bad_revision_numbers_are_rejected(root, bad):
    with pytest.raises(ValueError):
        paths.model_revision_path(SPACE, PROJECT, bad)


@pytest.mark.parametrize("bad", [".exe", "3dm", ".3DM", ".3dm/../x", ".ifc"])
def test_unaccepted_source_extensions_are_rejected(root, bad):
    with pytest.raises(ValueError):
        paths.model_source_path(SPACE, PROJECT, bad)


# ── constants ────────────────────────────────────────────────────────────


def test_model_constants_match_the_plan():
    assert constants.MODEL_VERSIONS_KEEP == 10
    assert constants.MODEL_STORAGE_LIMIT_BYTES == 10 * 1024**3
    assert constants.MODEL_DISK_MIN_FREE_GB == 20
    assert constants.MODEL_MAX_FILE_BYTES == 500 * 1024**2
    assert constants.MODEL_UPLOAD_PART_BYTES == 16 * 1024**2
    assert constants.MODEL_MAX_TRIANGLES == 5_000_000
    assert constants.MODEL_MAX_OBJECTS == 50_000
    assert constants.MODEL_FILE_EXTENSIONS == (".3dm", ".obj", ".stl", ".glb", ".ply")
    assert constants.MODEL_MESH_MAGIC == b"SBM1"
    assert constants.JOB_TYPE_QUEUE[constants.JOB_TYPE_MODEL_IMPORT] == constants.QUEUE_CPU_LIGHT


# ── schemas ──────────────────────────────────────────────────────────────


def _manifest() -> dict:
    """The example of the plan, §2.4."""
    return {
        "format": constants.MODEL_MANIFEST_FORMAT, "project_id": PROJECT, "revision": 7, "parent_revision": 6,
        "created_at": "2026-12-14T10:00:00+00:00",
        "source": {"kind": "upload", "file_name": "hall.3dm", "format": "3dm", "units": "mm",
                   "scale_to_m": 0.001, "up_axis": "z"},
        "layers": [{"id": "l1", "name": "Walls", "path": "Acoustics/Walls", "parent": "l0", "visible": False}],
        "objects": [{"id": "o1", "name": "", "layer": "l1", "mesh": HASH, "n_vertices": 8, "n_triangles": 12,
                     "bbox": [0, 0, 0, 1, 1, 1], "source_type": "Brep", "visible": True, "material": "m1"}],
        "materials": [{"id": "m1", "name": "Glass", "color": "#aaccdd", "opacity": 0.35, "roughness": 0.1,
                       "metalness": 0.0, "emissive": "#000000"}],
        "warnings": [{"code": "no_render_mesh", "object_id": "o2", "name": "Seat", "layer": "l1",
                      "source_type": "Brep"}],
        "stats": {"n_objects": 600, "n_triangles": 307200, "n_skipped": 3},
    }


def test_manifest_round_trip():
    manifest = schemas.ModelManifest.model_validate(_manifest())
    assert manifest.model_dump(mode="json") == _manifest()
    assert schemas.ModelManifest.model_validate_json(manifest.model_dump_json()) == manifest


def test_layers_and_objects_are_visible_unless_they_say_otherwise():
    data = _manifest()
    del data["layers"][0]["visible"], data["objects"][0]["visible"]
    manifest = schemas.ModelManifest.model_validate(data)
    assert manifest.layers[0].visible and manifest.objects[0].visible


@pytest.mark.parametrize("path, value", [
    (("format",), 2),
    (("project_id",), "../x"),
    (("revision",), 0),
    (("source", "kind"), "email"),
    (("source", "up_axis"), "x"),
    (("source", "scale_to_m"), 0),
    (("objects", 0, "mesh"), "../../x"),
    (("source", "scale_to_m"), float("inf")),
    (("objects", 0, "bbox"), [0, 0, 0]),
    (("objects", 0, "bbox"), [0, 0, float("nan"), 1, 1, 1]),  # JSON would store null and never load again
])
def test_manifest_rejects(path, value):
    data = _manifest()
    target = data
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    with pytest.raises(ValidationError):
        schemas.ModelManifest.model_validate(data)


def test_rows_fit_their_schemas_and_hide_the_space(tmp_path):
    store = MetadataStore(db_path=str(tmp_path / "app.db"))
    store.init_db()
    pid = store.create_project(SPACE, "Hall")["project_id"]
    with store.transaction():
        store.insert_project_revision(
            pid, 1, parent_revision=None, version=1, source_kind="plugin", file_name=None,
            n_objects=1, n_triangles=12, session_id="rhino-1",
        )
        store.set_project_model(SPACE, pid, 1, 42)
    project = schemas.ProjectInfo.model_validate(store.get_project(SPACE, pid))
    assert (project.project_id, project.model_revision, project.model_bytes) == (pid, 1, 42)
    assert "space_id" not in project.model_dump()
    revision = schemas.ProjectRevisionInfo.model_validate(store.get_project_revision(pid, 1))
    assert (revision.version, revision.geometry_deleted, revision.session_id) == (1, False, "rhino-1")
    store.close()


def test_upload_payloads():
    start = schemas.UploadStartRequest(kind="model", file_name="hall.3dm", size=10)
    assert start.project_id is None
    assert schemas.UploadStartRequest(kind="project", file_name="a.sibproj", size=1).project_id is None
    with pytest.raises(ValidationError):  # an import always makes a new project
        schemas.UploadStartRequest(kind="project", file_name="a.sibproj", size=1, project_id=PROJECT)
    for bad in ({"kind": "audio"}, {"size": 0}, {"project_id": "../x"}, {"file_name": ""}):
        with pytest.raises(ValidationError):
            schemas.UploadStartRequest(**{"kind": "model", "file_name": "a.obj", "size": 1, **bad})
    started = schemas.UploadStartResponse(upload_id="u", chunk_bytes=constants.MODEL_UPLOAD_PART_BYTES, n_parts=1)
    assert started.chunk_bytes == 16 * 1024**2
    done = schemas.UploadCompleteResponse(job_id="j", position=1, total=1, project_id=PROJECT)
    assert done.model_dump() == {"job_id": "j", "position": 1, "total": 1, "project_id": PROJECT}
