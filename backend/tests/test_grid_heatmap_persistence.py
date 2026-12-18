# backend/tests/test_grid_heatmap_persistence.py
"""A soundscape keeps its cards' grid heatmaps and stores (services/grid_heatmap_store.py): saving copies a
card's grid folder next to its results JSON and drops those of runs no card holds; loading copies them back to
temp with fresh file times (the janitor prunes by age) and the run's results JSON with them."""

import os
import time

from services import grid_heatmap_store as store


def _run(root, sim, payload=b"npz"):
    folder = root / sim
    folder.mkdir(parents=True)
    (folder / "grid_g.npz").write_bytes(payload)
    (folder / "grid_g_heatmap.json").write_text("{}")
    (folder / "grid_g_speech.bin").write_bytes(b"speech")
    return folder


def test_save_copies_the_cards_grids_and_drops_the_others(tmp_path, monkeypatch):
    temp = tmp_path / "temp"
    monkeypatch.setattr(store, "GRID_HEATMAP_DIR", str(temp))
    model = tmp_path / "model"
    _run(temp, "sim-a")
    _run(store.saved_root(model), "sim-old")
    assert store.save_grids(model, ["sim-a", None, "sim-gone"]) == 1
    assert sorted(p.name for p in store.saved_root(model).iterdir()) == ["sim-a", "sim-old"]
    store.drop_other_grids(model, ["sim-a", None, "sim-gone"])
    assert sorted(p.name for p in store.saved_root(model).iterdir()) == ["sim-a"]
    assert (store.saved_root(model) / "sim-a" / "grid_g.npz").read_bytes() == b"npz"
    assert (store.saved_root(model) / "sim-a" / "grid_g_speech.bin").read_bytes() == b"speech"
    assert store.saved_bytes(model) > 0


def test_load_restores_missing_grids_with_fresh_times_and_their_results(tmp_path, monkeypatch):
    temp = tmp_path / "temp"
    monkeypatch.setattr(store, "GRID_HEATMAP_DIR", str(temp / "grids"))
    monkeypatch.setattr(store, "TEMP_SIMULATIONS_DIR", str(temp))
    model = tmp_path / "model"
    saved = _run(store.saved_root(model), "sim-a")
    old = time.time() - 3 * 86400
    os.utime(saved / "grid_g.npz", (old, old))
    (model / "simulation_sim-a_results.json").write_text('{"results": []}')
    assert store.restore_grids(model) == 1
    restored = temp / "grids" / "sim-a" / "grid_g.npz"
    assert restored.read_bytes() == b"npz" and restored.stat().st_mtime > old + 86400
    assert (temp / "simulation_sim-a_results.json").exists()
    assert (temp / "grids" / "sim-a" / "grid_g_speech.bin").read_bytes() == b"speech"
    # a grid still in temp is left as it is
    assert store.restore_grids(model) == 0
