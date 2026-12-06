"""GET /api/pyroomacoustics/materials: every material carries the category it is filed under."""
import asyncio

from config.constants import CUSTOM_MATERIAL_CATEGORY, PYROOMACOUSTICS_MATERIAL_CATEGORY_LABELS
from routers.pyroomacoustics import get_materials
from services.pyroomacoustics_service import PyroomacousticsService


def _materials():
    return asyncio.run(get_materials())


def test_every_material_has_a_category():
    materials = _materials()
    assert materials
    assert all(isinstance(m["category"], str) and m["category"] for m in materials)


def test_category_is_the_database_category_name():
    by_id = {m["id"]: m["category"] for m in _materials()}
    for name, entries in PyroomacousticsService.get_material_database().items():
        expected = PYROOMACOUSTICS_MATERIAL_CATEGORY_LABELS.get(name, name)
        for material_id in entries:
            assert by_id[material_id] == expected


def test_app_entries_do_not_collide_with_the_users_custom_category():
    categories = {m["category"] for m in _materials()}
    assert CUSTOM_MATERIAL_CATEGORY not in categories
    assert "Reference" in categories
