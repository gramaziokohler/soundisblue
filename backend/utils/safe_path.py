"""File names that come from a request: one plain name, inside one folder."""

import re
from pathlib import Path
from typing import Optional

_PLAIN_NAME = re.compile(r'(?!\.{1,2}$)[^\x00-\x1f<>:"/\\|?*]{1,255}')


def is_plain_name(name: str) -> bool:
    """True for a bare file name: no folder, drive or stream part, nothing Windows reads as another name."""
    return bool(_PLAIN_NAME.fullmatch(name)) and not name.endswith((".", " "))


def file_in(folder: Path, name: str) -> Optional[Path]:
    """The path of ``name`` directly inside ``folder``, or None when the name would lead anywhere else.

    Every route that builds a path from request input goes through this before it reads or writes. The file need not
    exist. A prefix check on the name is not enough: ``sim_x_/../../app.db`` starts as it should.
    """
    if not is_plain_name(name):
        return None
    root = Path(folder).resolve()
    path = (root / name).resolve()
    return path if path.parent == root else None
