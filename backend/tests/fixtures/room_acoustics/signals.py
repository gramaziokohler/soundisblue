"""The reference impulse responses of the room acoustics analyser tests (tests/test_room_acoustics.py).

Three synthetic decays regenerated from a fixed seed (``ca_reference.json`` keeps the SHA-256 of their samples,
so a change of numpy's generator shows up as a fixture error, not as a metric drift) and one simulated shoebox,
stored as ``shoebox_5x4x3.npy``.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import numpy as np

FS = 48000
HERE = Path(__file__).resolve().parent
REFERENCE_JSON = HERE / "ca_reference.json"
SHOEBOX_NPY = HERE / "shoebox_5x4x3.npy"

# (name, reverberation time in s, length in s, seed)
DECAYS = (
    ("decay_rt0.3", 0.3, 2.0, 3),
    ("decay_rt1.2", 1.2, 2.5, 12),
    ("decay_rt2.5", 2.5, 4.0, 25),
)
_DELAY_S = 0.02     # propagation delay before the direct sound
_NOISE_RMS = 0.3    # the reverberant noise re a direct sound of 1


def decaying_noise(rt: float, length_s: float, seed: int, fs: int = FS) -> np.ndarray:
    """A delay, a direct spike of 1, then Gaussian noise decaying 60 dB in ``rt`` seconds."""
    rng = np.random.default_rng(seed)
    n = int(round(length_s * fs))
    t = np.arange(n) / fs
    ir = np.exp(-3.0 * np.log(10.0) / rt * t) * rng.standard_normal(n) * _NOISE_RMS
    delay = int(round(_DELAY_S * fs))
    ir[:delay] = 0.0
    ir[delay] += 1.0
    return ir


def sha256(ir: np.ndarray) -> str:
    """SHA-256 of the float64 samples."""
    return hashlib.sha256(np.ascontiguousarray(ir, dtype="<f8").tobytes()).hexdigest()


def reference_irs() -> dict:
    """``{name: (samples,) float64}``: the three decays and, when its file exists, the shoebox."""
    irs = {name: decaying_noise(rt, length, seed) for name, rt, length, seed in DECAYS}
    if SHOEBOX_NPY.exists():
        irs["shoebox_5x4x3"] = np.load(SHOEBOX_NPY).astype(np.float64)
    return irs
