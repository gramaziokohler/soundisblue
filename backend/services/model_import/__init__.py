"""Model files (.3dm, .obj, .stl, .glb, .ply) to per-object triangle meshes in metres, Z up.

The rules are in ``docs/reference/model-format.md``. ``read_model`` reads a file, ``converted.py`` turns the result
into mesh blobs and manifest entries, ``stable_ids.py`` holds the object id rules.
"""

import os
from typing import Optional

from config.constants import MODEL_IMPORT_REMEDIES
from services.model_import.normalize import ImportOptions, ImportResult, ModelImportError

__all__ = ["ImportOptions", "ImportResult", "ModelImportError", "read_model"]


def read_model(path: str, options: Optional[ImportOptions] = None) -> ImportResult:
    """Read a model file; ModelImportError carries a message for the user."""
    file_type = os.path.splitext(path)[1].lower().lstrip(".")
    if file_type == "3dm":
        from services.model_import.rhino3dm_reader import read_3dm  # a job loads only the parser it needs

        result = read_3dm(path)
    else:
        result = _read_mesh_file(path, file_type)
    if not result.objects:
        raise ModelImportError(_nothing_usable(result))
    result.finish_materials()
    result.to_metres_z_up(options or ImportOptions())
    return result


def _read_mesh_file(path: str, file_type: str) -> ImportResult:
    if file_type in ("obj", "stl"):
        from services.model_import import obj_stl_reader as readers
    elif file_type in ("ply", "glb"):
        from services.model_import import trimesh_reader as readers
    else:
        raise ModelImportError(f"Unsupported model format: .{file_type}")
    with open(path, "rb") as handle:
        data = handle.read()
    try:
        return getattr(readers, f"read_{file_type}")(data)
    except (ModelImportError, MemoryError):
        raise
    except Exception as exc:  # whatever a damaged file makes a parser raise
        hint = " Triangulating the mesh before the export may help." if file_type == "ply" else ""
        raise ModelImportError(f"The file is not a readable .{file_type} file.{hint}") from exc


def _nothing_usable(result: ImportResult) -> str:
    codes = dict.fromkeys(w.code for w in result.warnings)
    remedies = [MODEL_IMPORT_REMEDIES[c] for c in codes] or ["The file holds no visible surface, solid or mesh."]
    return " ".join(["No usable meshes.", *remedies])
