"""On-disk form of a grid listener's energy map: what renders each point's IRs later, and its heatmap.

``GRID_HEATMAP_DIR/<simulation id>/`` holds, per grid of a compas_acoustics ray-tracing run
(services/grid_heatmap_service.py):

* ``grid_<grid id>.npz`` — per point and source what ``compas_acoustics.hybrid.stored.render_stored``
  takes: the image sources (concatenated, ``img_offsets`` per point x source), the rays' omnidirectional
  bins, the decay target and the late field's boundary shape; plus the run's settings (``meta``, JSON).
  Room coordinates (model minus ``offset``), as the run's scene.
* ``grid_<grid id>_heatmap.json`` — the heatmap the card draws (``heatmap_document``).

Only the CPU worker writes them; the API process reads the heatmap through the results route and the
on-demand IR job (services/grid_point_ir_service.py) reads the store.

They are temp files: saving the soundscape copies each card's grid folder next to its results JSON
(``save_grids``, ``<model dir>/GRID_HEATMAP_SAVED_DIRNAME/<simulation id>/``) and loading it copies them back
(``restore_grids``, fresh file times so the temp janitor keeps them another day). The IRs are not saved here:
a point renders again in about a second, the same for the same seed, and the IRs the card imported are saved
with the soundscape as any IR.
"""

from __future__ import annotations

import json
import os
import re
import shutil
from pathlib import Path
from typing import Optional

import numpy as np

from config.constants import GRID_HEATMAP_DIR, GRID_HEATMAP_SAVED_DIRNAME, GRID_HEATMAP_STORE_DTYPE, TEMP_SIMULATIONS_DIR

_SAFE = re.compile(r"[^A-Za-z0-9_-]")


def grid_dir(simulation_id: str) -> Path:
    return Path(GRID_HEATMAP_DIR) / _SAFE.sub("_", str(simulation_id))


def store_path(simulation_id: str, grid_id: str) -> Path:
    return grid_dir(simulation_id) / f"grid_{_SAFE.sub('_', str(grid_id))}.npz"


def heatmap_path(simulation_id: str, grid_id: str) -> Path:
    return grid_dir(simulation_id) / f"grid_{_SAFE.sub('_', str(grid_id))}_heatmap.json"


def paths_path(simulation_id: str, grid_id: str) -> Path:
    """The grid points' own sound paths (services/acoustic_paths_service.py document), up to the run's paths order."""
    return grid_dir(simulation_id) / f"grid_{_SAFE.sub('_', str(grid_id))}_paths.json"


def saved_root(model_dir: Path) -> Path:
    """Where a soundscape keeps its cards' grid folders."""
    return Path(model_dir) / GRID_HEATMAP_SAVED_DIRNAME


def save_grids(model_dir: Path, simulation_ids) -> int:
    """Copy the grid folders of ``simulation_ids`` (those whose run mapped grid listeners and that are still in
    temp) into the soundscape; the folders copied."""
    root = saved_root(model_dir)
    copied = 0
    for sim in _folder_names(simulation_ids):
        source = Path(GRID_HEATMAP_DIR) / sim
        if source.is_dir():
            shutil.copytree(source, root / sim, dirs_exist_ok=True)
            copied += 1
    return copied


def drop_other_grids(model_dir: Path, simulation_ids) -> None:
    """Delete the saved grid folders of runs no card holds any more."""
    root = saved_root(model_dir)
    keep = _folder_names(simulation_ids)
    if root.is_dir():
        for folder in root.iterdir():
            if folder.is_dir() and folder.name not in keep:
                shutil.rmtree(folder, ignore_errors=True)


def _folder_names(simulation_ids) -> set[str]:
    return {_SAFE.sub("_", str(s)) for s in simulation_ids if s}


def restore_grids(model_dir: Path) -> int:
    """Copy a soundscape's saved grid folders back to temp where they are gone, with their run's results JSON
    (the on-demand IRs add their entries to it); the folders restored."""
    root = saved_root(model_dir)
    if not root.is_dir():
        return 0
    restored = 0
    for folder in root.iterdir():
        target = Path(GRID_HEATMAP_DIR) / folder.name
        if not folder.is_dir() or any(target.glob("*.npz")):
            continue
        # shutil.copy, not copy2: fresh times, or the janitor would prune the restored files at once
        shutil.copytree(folder, target, dirs_exist_ok=True, copy_function=shutil.copy)
        results = Path(model_dir) / f"simulation_{folder.name}_results.json"
        temp_results = Path(TEMP_SIMULATIONS_DIR) / results.name
        if results.exists() and not temp_results.exists():
            shutil.copy(results, temp_results)
        restored += 1
    return restored


def saved_bytes(model_dir: Path) -> int:
    root = saved_root(model_dir)
    return sum(f.stat().st_size for f in root.rglob("*") if f.is_file()) if root.is_dir() else 0


def _atomic_write(path: Path, write) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "wb") as f:
        write(f)
    os.replace(tmp, path)


def _cat(parts: list, tail: tuple, dtype) -> np.ndarray:
    """The parts joined along their first axis as ``dtype``; an empty (0, *tail) array without any."""
    return np.concatenate(parts).astype(dtype) if parts else np.zeros((0,) + tail, dtype=dtype)


def save_store(path: Path, responses, rows: list[int], point_index: list[int], source_ids: list[str],
               offset: np.ndarray, meta: dict) -> None:
    """Write the ``MapResponses`` of the map's points ``rows`` (the grid's, in ``point_index`` order)."""
    dtype = np.dtype(GRID_HEATMAP_STORE_DTYPE)
    n_sources = len(source_ids)
    delay, gain, doa, order, wall, offsets = [], [], [], [], [], [0]
    rays = None
    for k in rows:
        for s in range(n_sources):
            iss, histogram = responses.images[k][s], responses.rays[k][s]
            if iss is not None:
                delay.append(iss.delay)
                gain.append(iss.gain)
                doa.append(np.asarray(iss.doa.cartesian, dtype=float).reshape(-1, 3))
                order.append(iss.order)
                wall.append(iss.wall if iss.wall is not None else np.full(iss.order.shape, -1))
                offsets.append(offsets[-1] + int(iss.delay.size))
            else:
                offsets.append(offsets[-1])
            if histogram is not None and rays is None:
                rays = np.zeros((len(rows), n_sources) + histogram.energy.shape[1:], dtype=dtype)
                meta = {**meta, "ray_bands": [float(b) for b in histogram.bands], "bin_size": float(histogram.bin_size)}
    for m, k in enumerate(rows):
        for s in range(n_sources):
            histogram = responses.rays[k][s]
            if histogram is not None:
                rays[m, s] = histogram.energy[0]

    arrays = dict(
        points=responses.points[rows].astype(np.float64),
        point_index=np.asarray(point_index, dtype=np.int32),
        inside=np.array([responses.images[k][0] is not None for k in rows], dtype=bool),
        sources=responses.sources.astype(np.float64),
        rotation=responses.rotation.astype(np.float64),
        target_rt=responses.target_rt[rows].astype(np.float64),
        shape=responses.shape[rows].astype(np.float64),
        rays=rays if rays is not None else np.zeros((len(rows), n_sources, 0, 0), dtype=dtype),
        img_delay=_cat(delay, (), np.float64),
        img_gain=_cat(gain, (8,), dtype),
        img_doa=_cat(doa, (3,), dtype),
        img_order=_cat(order, (), np.int32),
        img_wall=_cat(wall, (), np.int32),
        img_offsets=np.asarray(offsets, dtype=np.int64),
        offset=np.asarray(offset, dtype=np.float64),
        meta=np.array(json.dumps({**meta, "source_ids": list(source_ids)})),
    )
    _atomic_write(path, lambda f: np.savez_compressed(f, **arrays))


class StoredGrid:
    """A grid's store, read back (``save_store``); ``point(i)`` gives a point's render inputs per source."""

    def __init__(self, path: Path):
        with np.load(path, allow_pickle=False) as z:
            self._z = {k: z[k] for k in z.files}
        self.meta: dict = json.loads(str(self._z["meta"]))
        self.source_ids: list[str] = list(self.meta["source_ids"])
        self.offset = self._z["offset"]
        self._rows = {int(i): m for m, i in enumerate(self._z["point_index"])}

    def has_point(self, point_index: int) -> bool:
        return int(point_index) in self._rows

    def row(self, point_index: int) -> int:
        return self._rows[int(point_index)]

    def inside(self, point_index: int) -> bool:
        return bool(self._z["inside"][self.row(point_index)])

    def receiver(self, point_index: int) -> np.ndarray:
        return self._z["points"][self.row(point_index)]

    def source(self, s: int) -> np.ndarray:
        return self._z["sources"][s]

    @property
    def rotation(self) -> np.ndarray:
        return self._z["rotation"]

    def inputs(self, point_index: int, s: int) -> Optional[dict]:
        """What ``render_stored`` takes for source ``s`` at the point (None outside the room)."""
        import pyfar as pf
        from compas_acoustics.hybrid.bands import BANDS
        from compas_acoustics.hybrid.early import ImageSourceSet
        from compas_acoustics.room.raytracing import DirectionalHistogram

        m = self.row(point_index)
        if not self._z["inside"][m]:
            return None
        k = m * len(self.source_ids) + s
        lo, hi = int(self._z["img_offsets"][k]), int(self._z["img_offsets"][k + 1])
        doa = self._z["img_doa"][lo:hi].astype(np.float64)
        images = ImageSourceSet(
            delay=self._z["img_delay"][lo:hi].astype(np.float64),
            gain=self._z["img_gain"][lo:hi].astype(np.float64),
            doa=pf.Coordinates(doa[:, 0], doa[:, 1], doa[:, 2]),
            order=self._z["img_order"][lo:hi].astype(int),
            bands=BANDS.copy(),
            fs=float(self.meta["fs"]),
            wall=self._z["img_wall"][lo:hi].astype(int),
        )
        rays = DirectionalHistogram(
            energy=self._z["rays"][m, s][np.newaxis].astype(np.float64),
            bin_size=float(self.meta["bin_size"]),
            directions=np.array([[1.0, 0.0, 0.0]]),
            bands=np.asarray(self.meta["ray_bands"], dtype=float),
        )
        return dict(images=images, rays=rays, target_rt=self._z["target_rt"][m, s], shape=self._z["shape"][m])


def read_json(path: Path) -> Optional[dict]:
    if not path.exists():
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_heatmap(path: Path, document: dict) -> None:
    payload = json.dumps(document, separators=(",", ":"), allow_nan=False).encode("utf-8")
    _atomic_write(path, lambda f: f.write(payload))
