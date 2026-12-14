"""The stamp the app puts on its own legacy copies is bookkeeping: it is recognised, never shown."""
from types import SimpleNamespace

import pytest

from config.constants import SPECKLE_LEGACY_COPY_SOURCE_APP, SPECKLE_LEGACY_COPY_SOURCE_APPS
from services.speckle_service import SpeckleService


def _version(source_application):
    return SimpleNamespace(id="v1", source_application=source_application)


def test_current_stamp_is_first_and_old_stamp_is_kept():
    assert SPECKLE_LEGACY_COPY_SOURCE_APPS[0] == SPECKLE_LEGACY_COPY_SOURCE_APP
    assert len(SPECKLE_LEGACY_COPY_SOURCE_APPS) == 2


@pytest.mark.parametrize("stamp", SPECKLE_LEGACY_COPY_SOURCE_APPS)
def test_serializer_hides_the_app_stamp(stamp):
    assert SpeckleService._serialize_version(_version(stamp))["source_application"] is None


def test_serializer_keeps_a_real_source_application():
    assert SpeckleService._serialize_version(_version("rhino8"))["source_application"] == "rhino8"
