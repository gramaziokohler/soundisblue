"""Numbers a request sent: finite, and within a range. A JSON body may carry ``NaN`` and ``Infinity`` (Python's json
reads them), and a form field "nan"; none of them is a valid amount anywhere in the app.

Every helper raises BadNumber (a ValueError) with a readable text; the routers answer 400 with it.
"""

from __future__ import annotations

import math
from typing import Any


class BadNumber(ValueError):
    """A request number that is not a finite number, or is outside its hard range."""


def finite(value: Any, name: str) -> float:
    """``value`` as a float; BadNumber for anything that is not a finite number (booleans included)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise BadNumber(f"{name} must be a finite number")
    return float(value)


def within(value: Any, low: float, high: float, name: str) -> float:
    """A finite number in [low, high]; BadNumber outside it."""
    number = finite(value, name)
    if not low <= number <= high:
        raise BadNumber(f"{name} must be between {low:g} and {high:g}")
    return number


def clamped(value: Any, low: float, high: float, name: str) -> float:
    """A finite number cut into [low, high]."""
    return min(max(finite(value, name), low), high)
