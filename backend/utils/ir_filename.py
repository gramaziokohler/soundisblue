"""File-name stem of a library IR, built from its display name with the source position kept readable."""
import re

# "(x, y, z)" as the frontend writes a simulated source (`sourcePositionLabel`): "Source (11.00, 7.00, 1.50) – Listener".
_POSITION_RE = re.compile(r"\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)")
_AXES = ("x", "y", "z")
_KEPT_PUNCTUATION = "-_."


def _position_words(match: re.Match) -> str:
    return " " + " ".join(f"{axis}{value}" for axis, value in zip(_AXES, match.groups())) + " "


def ir_file_stem(name: str) -> str:
    """Safe file-name stem for an IR named `name`.

    A source position becomes axis-tagged words with their decimals ("x11.00_y7.00_z1.50"):
    stripping the punctuation alone gave "Source_1100_700_150_", wrong (11.00 read as 1100) and
    matched by browser ad blockers, which then refused to download the IR. Other characters keep
    letters, digits, "-", "_" and "."; runs of spaces become one "_".
    """
    text = _POSITION_RE.sub(_position_words, name)
    safe = "".join(c for c in text if c.isalnum() or c in _KEPT_PUNCTUATION or c.isspace())
    return "_".join(safe.split())
