"""Model file import (prototype of plan step S0.3; S1.3 productionises it)."""
from __future__ import annotations

import os

from services.model_import.normalize import ImportResult, ModelImportError


def read_model(path: str) -> ImportResult:
    """Read a .3dm, .obj, .stl, .glb or .ply file into per-object meshes (metres, Z-up)."""
    file_type = os.path.splitext(path)[1].lower().lstrip(".")
    # Readers are imported here so a job loads only the parser it needs.
    if file_type == "3dm":
        from services.model_import.rhino3dm_reader import read_3dm

        result = read_3dm(path)
    elif file_type in ("obj", "stl", "ply", "glb"):
        from services.model_import.trimesh_reader import read_mesh_file

        result = read_mesh_file(path, file_type)
    else:
        raise ModelImportError(f"Unsupported model format: .{file_type}")
    if not result.objects:
        raise ModelImportError(
            "No usable meshes. In Rhino, set a viewport to Shaded and save (not Save Small), then upload again."
            if file_type == "3dm"
            else "No usable meshes in the file."
        )
    return result
