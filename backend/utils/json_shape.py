"""How much a JSON body would cost to parse, read from its raw bytes before anything parses it.

``structure_count``: the ``[``, ``{`` and ``,`` of the body. Every value after the first of a container follows a
comma and every container starts with a bracket, so this bounds the objects a parse makes; those inside strings are
counted too, which only overestimates. ``nesting_depth``: how deep containers nest, strings left out (a bracket in a
string never counts). Both run at C speed (``bytes.count``, one regular expression, numpy on the brackets only); a
large body is still best measured in a thread.
"""

import re

import numpy as np

_STRING = re.compile(rb'"[^"\\]*(?:\\.[^"\\]*)*"')
_NOT_BRACKETS = bytes(range(256)).translate(None, b"[]{}")
_OPEN = (ord("["), ord("{"))


def structure_count(body: bytes) -> int:
    return body.count(b"[") + body.count(b"{") + body.count(b",")


def nesting_depth(body: bytes) -> int:
    """The deepest nesting of containers outside strings. For a body that is not JSON it may be too high, never too
    low for the part a parser reads before it fails."""
    brackets = _STRING.sub(b"", body).translate(None, _NOT_BRACKETS)
    if not brackets:
        return 0
    codes = np.frombuffer(brackets, dtype=np.uint8)
    steps = np.where((codes == _OPEN[0]) | (codes == _OPEN[1]), 1, -1).astype(np.int32)
    return max(0, int(np.cumsum(steps).max()))
