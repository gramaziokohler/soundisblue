"""Request lists are bounded: an impact request's points and region, a storage request's versions and projects.

The bounds leave room for the largest real request (constants.py says how each was sized), and refuse anything past.
"""

import pytest
from pydantic import ValidationError

from config.constants import (
    MODEL_REQUEST_MAX_POINTS,
    MODEL_REQUEST_MAX_REGION_IDS,
    MODEL_REQUEST_MAX_REGION_LAYERS,
    STORAGE_REQUEST_MAX_ITEMS,
)
from models.schemas import ModelRevisionImpactRequest, StorageFreeRequest

TOLERANCE = {"distance_m": 0.01, "angle_deg": 1.0, "area_ratio": 0.01}
PROJECT = "0123456789abcdef"


def _impact(ids=0, layers=0, points=0) -> dict:
    return {
        "from_revision": 1, "to_revision": 2, "tolerance": TOLERANCE,
        "region": {"ids": ["o"] * ids, "layers": ["l"] * layers},
        "points": [{"id": "p", "position": [0.0, 0.0, 0.0]}] * points,
    }


def test_the_largest_real_impact_request_passes():
    ModelRevisionImpactRequest(**_impact(MODEL_REQUEST_MAX_REGION_IDS, MODEL_REQUEST_MAX_REGION_LAYERS,
                                         MODEL_REQUEST_MAX_POINTS))


@pytest.mark.parametrize("field", ["ids", "layers", "points"])
def test_an_impact_request_past_a_bound_is_refused(field):
    sizes = {"ids": MODEL_REQUEST_MAX_REGION_IDS, "layers": MODEL_REQUEST_MAX_REGION_LAYERS,
             "points": MODEL_REQUEST_MAX_POINTS}
    with pytest.raises(ValidationError):
        ModelRevisionImpactRequest(**_impact(**{field: sizes[field] + 1}))


def test_a_storage_request_is_bounded():
    version = {"project_id": PROJECT, "version": 1}
    StorageFreeRequest(versions=[version] * STORAGE_REQUEST_MAX_ITEMS, project_ids=[PROJECT] * STORAGE_REQUEST_MAX_ITEMS)
    with pytest.raises(ValidationError):
        StorageFreeRequest(versions=[version] * (STORAGE_REQUEST_MAX_ITEMS + 1))
    with pytest.raises(ValidationError):
        StorageFreeRequest(project_ids=[PROJECT] * (STORAGE_REQUEST_MAX_ITEMS + 1))
