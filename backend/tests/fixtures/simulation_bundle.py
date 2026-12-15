"""A small simulation bundle of the compas_acoustics exchange format v1, written by hand
(docs/plans/2026-12-15-simulation-exchange.md, "The bundle format"): one source, a listener with a mono response and
one with a first-order ambisonic (ACN, SN3D) response, peak-normalized float32 WAVs (``gain_to_raw`` brings them back
to the simulated level, as CA's ``exchange.export_simulation`` writes them) and CA's IR sidecars.

``bundle_manifest()`` is ``simulation.json``; ``write_bundle`` writes it with its WAVs as a .zip, the way the upload
arrives, and takes changes to make broken bundles.
"""

import copy
import io
import json
import zipfile
from pathlib import Path
from typing import Optional

import numpy as np
import soundfile as sf

FS = 48_000
SECONDS = 0.6
SAMPLES = int(SECONDS * FS)
FACTOR = 0.25  # gain_to_raw (and the sidecar's normalization.factor): the raw response is the WAV times this


def bundle_manifest() -> dict:
    return copy.deepcopy({
        "format": "compas_acoustics.simulation", "version": 1,
        "generator": {"name": "compas_acoustics", "version": "2.1.0"}, "name": "Hall test", "created": "2026-12-15T10:00:00+00:00",
        "length_unit": "m", "up_axis": "z",
        "method": "ambisonics",
        "settings": {"method": "ambisonics", "scale": "package", "speed_of_sound": 343.0, "image_source_order": 2,
                     "n_rays": 5000, "sh_order": 1, "seed": 7},
        "sampling_rate": FS,
        "frequency_bands": [125, 250, 500, 1000, 2000, 4000, 8000],
        "materials": [
            {"name": "Concrete", "absorption": [0.01, 0.01, 0.02, 0.02, 0.02, 0.03, 0.04],
             "scattering": [0.1] * 7, "transmission": [], "category": "masonry", "description": "Smooth"},
            {"name": "Wood panel", "absorption": [0.28, 0.22, 0.17, 0.09, 0.1, 0.11, 0.11],
             "scattering": [], "transmission": [], "category": None, "description": ""},
        ],
        "objects": [
            {"id": "wall", "name": "Wall", "group": "Walls", "role": "boundary", "material": "Concrete",
             "external_id": "6f1c2a8e-0b1d-4c55-9f8e-1a2b3c4d5e6f"},
            {"id": "panel", "name": "Panel", "group": None, "role": "boundary", "material": "Wood panel",
             "external_id": None},
        ],
        "sources": [{"id": "S1", "name": "Speaker", "position": [1.0, 2.0, 1.5], "direction": [1.0, 0.0, 0.0]}],
        "receivers": [
            {"id": "R1", "name": "Seat 1", "position": [4.0, 2.0, 1.2], "direction": [-1.0, 0.0, 0.0],
             "up": [0.0, 0.0, 1.0]},
            {"id": "R2", "name": "Seat 2", "position": [6.0, 3.0, 1.2], "direction": [-1.0, 0.0, 0.0],
             "up": [0.0, 0.0, 1.0]},
        ],
        "responses": [
            {"name": "Speaker - Seat 1", "source_id": "S1", "receiver_id": "R1", "file": "irs/S1__R1.wav",
             "channels": 1, "sample_rate": FS, "samples": SAMPLES, "format": "mono", "ambisonic_order": None,
             "channel_order": None, "normalization": None, "gain_to_raw": FACTOR},
            {"name": "Speaker - Seat 2", "source_id": "S1", "receiver_id": "R2", "file": "irs/S1__R2.wav",
             "channels": 4, "sample_rate": FS, "samples": SAMPLES, "format": "ambisonic", "ambisonic_order": 1,
             "channel_order": "acn", "normalization": "sn3d", "gain_to_raw": FACTOR},
        ],
    })


def response(channels: int, seconds: float = SECONDS, seed: int = 0) -> np.ndarray:
    """A peak-normalized room response: a direct sound at 10 ms and an exponential decay (T60 about 0.5 s)."""
    rng = np.random.default_rng(seed)
    n = int(seconds * FS)
    t = np.arange(n) / FS
    tail = rng.standard_normal((n, channels)) * np.exp(-6.9 * t / 0.5)[:, None] * 0.3
    tail[: int(0.01 * FS)] = 0.0
    tail[int(0.01 * FS)] = 1.0
    return (tail / np.max(np.abs(tail))).astype(np.float32)


def sidecar(channels: int) -> dict:
    """CA's ``ImpulseResponse.metadata``, cut down to what the import reads."""
    return {
        "metadata_version": 1, "compas_acoustics_version": "2.1.0", "sampling_rate": FS, "channels": channels,
        "generation": {"scale": "package", "speed_of_sound": 343.0},
        "normalization": {"method": "peak", "wav_normalized": True, "factor": FACTOR, "level_db": -12.0},
        "ambisonics": None if channels == 1 else {"order": 1, "normalization": "sn3d", "channel_order": "acn"},
    }


def wav_bytes(data: np.ndarray, fs: int = FS, subtype: str = "FLOAT") -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, data, fs, format="WAV", subtype=subtype)
    return buffer.getvalue()


def bundle_entries(manifest: Optional[dict] = None, sidecars: bool = True) -> dict[str, bytes]:
    """Entry name -> content of a valid bundle (WAVs as the manifest announces them)."""
    manifest = bundle_manifest() if manifest is None else manifest
    entries = {"simulation.json": json.dumps(manifest, indent=1).encode()}
    for k, item in enumerate(manifest["responses"]):
        entries[item["file"]] = wav_bytes(response(item["channels"], seed=k), item["sample_rate"])
        if sidecars:
            entries[item["file"][: -len(".wav")] + ".json"] = json.dumps(sidecar(item["channels"])).encode()
    return entries


def write_bundle(path: Path, entries: Optional[dict[str, bytes]] = None, prefix: str = "") -> Path:
    """The bundle as a .zip; ``prefix`` puts every entry in a folder, as zipping the bundle's folder does."""
    entries = bundle_entries() if entries is None else entries
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in entries.items():
            archive.writestr(prefix + name, content)
    return path
