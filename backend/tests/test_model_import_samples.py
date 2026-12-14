"""Readers against real Rhino files (plan step S0.3).

The files are not in the repository: set MODEL_SAMPLES_DIRS to the folders that hold them
(separated by the OS path separator). A test whose file is absent is skipped, so CI skips all of them.
"""

import os
from pathlib import Path

import pytest

from services.model_import import ModelImportError, read_model

_ROOM = "20250519_3D_RaumHILD24-1"


def _sample(name: str) -> str:
    for folder in os.environ.get("MODEL_SAMPLES_DIRS", "").split(os.pathsep):
        if folder and (path := Path(folder) / name).is_file():
            return str(path)
    pytest.skip(f"{name} is not in MODEL_SAMPLES_DIRS")


def test_file_without_render_meshes_is_refused():
    with pytest.raises(ModelImportError, match="Save Small"):
        read_model(_sample("shoebox.3dm"))


def test_object_ids_survive_a_second_rhino_save():
    first = read_model(_sample(f"{_ROOM}_updated.3dm"))
    second = read_model(_sample(f"{_ROOM}_benchmark.3dm"))
    assert {o.id for o in first.objects} <= {o.id for o in second.objects}


def test_large_file_with_blocks_imports():
    result = read_model(_sample("HIL.3dm"))
    assert len({o.id for o in result.objects}) == len(result.objects) > 10_000
    assert [w.code for w in result.warnings] == ["partial_render_mesh"]
