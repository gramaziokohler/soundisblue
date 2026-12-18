"""Record the compas_acoustics (CA) Analyser's results on the reference IRs, once.

NEEDS compas_acoustics installed (the clone on ``engine-integration``, with gramaziokohler/compas_acoustics PR 67),
with pyfar and pyrato. Run from ``backend/``:

    "$PY" tests/fixtures/room_acoustics/record_ca_reference.py [--simulate]

``--simulate`` also simulates the 5 x 4 x 3 m shoebox with CA's Mono method (10 000 rays, fixed seed) and writes
``shoebox_5x4x3.npy``; without it the stored file is reused. Writes ``ca_reference.json``: per IR the onset, EDT /
T20 / T30 / C50 per band and overall, the modulation transfer indices and the STI, the noise-free MTF (7 x 14), the
reliability report and CA's wall time of ``analyse()``; plus the octave bank's SOS at 48 kHz. The app's own
analyser (utils/room_acoustics) must reproduce them without CA (tests/test_room_acoustics.py).
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import warnings
from pathlib import Path

import numpy as np

BACKEND = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(BACKEND))

from tests.fixtures.room_acoustics.signals import (  # noqa: E402
    DECAYS,
    FS,
    REFERENCE_JSON,
    SHOEBOX_NPY,
    reference_irs,
    sha256,
)

PARAMETERS = ("EDT", "T20", "T30", "C50", "STI")
TIMED_PARAMETERS = ("T30", "EDT", "C50", "STI")   # what utils/acoustic_measurement.measure_ir asks for
TIMING_RUNS = 3
SHOEBOX = dict(size=(5.0, 4.0, 3.0), absorption=0.2, scattering=0.1, source=(1.2, 1.5, 1.5), receiver=(3.8, 2.6, 1.2),
               n_rays=10000, duration=1.0, seed=7)


def _clean(value):
    """JSON-ready: NaN and infinities as None, numpy types as Python ones."""
    if isinstance(value, dict):
        return {k: _clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [_clean(v) for v in value]
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        v = float(value)
        return v if np.isfinite(v) else None
    return value


def simulate_shoebox() -> np.ndarray:
    import compas_acoustics as ca

    s = SHOEBOX
    scene = ca.Scene("reference shoebox")
    room = ca.AcousticObjectsLibrary.shoebox_room(*s["size"], materials=ca.AcousticMaterial("wall", s["absorption"], s["scattering"]))
    scene.add_acoustic_objects(room)
    scene.add_source(ca.Source("talker", *s["source"]))
    scene.add_receiver(ca.Receiver("listener", *s["receiver"]))
    responses = scene.simulate(ca.Mono(ray_tracing=True, n_rays=s["n_rays"], duration=s["duration"], seed=s["seed"]))
    ir = next(iter(responses.values()))
    data = np.asarray(ir.denormalized(), dtype=np.float64).reshape(-1)
    return (data / np.max(np.abs(data))).astype(np.float32)


def _analyser(ca, ir):
    analyser = ca.Analyser(ir, channel=0)
    analyser.sampling_rate = FS
    return analyser


def record(ir: np.ndarray) -> dict:
    import compas_acoustics as ca

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        analyser = _analyser(ca, ir)
        result = analyser.analyse(parameters=PARAMETERS)
        reliability = analyser.reliability()
        padded = ir if ir.size >= int(np.ceil(1.6 * FS)) else np.pad(ir, (0, int(np.ceil(1.6 * FS)) - ir.size))
        mtf = analyser._modulation_transfer_function(padded, np.inf)
        timings = []
        for _ in range(TIMING_RUNS):
            start = time.perf_counter()
            timed = _analyser(ca, ir)
            timed.analyse(parameters=TIMED_PARAMETERS)
            timed.reliability()
            timings.append(time.perf_counter() - start)
    return {
        "sha256": sha256(ir),
        "n_samples": int(ir.size),
        "onset": int(analyser.onset),
        "analyse": result,
        "reliability": {k: v for k, v in reliability.items() if k != "freqs"},
        "mtf": np.asarray(mtf).tolist(),
        "ca_wall_time_s": min(timings),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--simulate", action="store_true", help="simulate and store the shoebox IR first")
    args = parser.parse_args()

    from compas_acoustics.analyser import _octave_bank_sos

    if args.simulate or not SHOEBOX_NPY.exists():
        np.save(SHOEBOX_NPY, simulate_shoebox())
    irs = reference_irs()
    bank = _octave_bank_sos(FS)
    document = {
        "fs": FS,
        "decays": [{"name": n, "rt": rt, "length_s": length, "seed": seed} for n, rt, length, seed in DECAYS],
        "shoebox": SHOEBOX,
        "octave_sos": {str(f): sos.tolist() for f, (sos, _ring) in bank.items()},
        "ring_length": {str(f): int(ring) for f, (_sos, ring) in bank.items()},
        "irs": {name: record(ir) for name, ir in irs.items()},
    }
    REFERENCE_JSON.write_text(json.dumps(_clean(document), indent=1) + "\n", encoding="utf-8")
    for name, entry in document["irs"].items():
        print(f"{name}: onset {entry['onset']}, T30 {entry['analyse']['T30_overall']}, STI {entry['analyse']['STI_overall']}, "
              f"CA {entry['ca_wall_time_s'] * 1000:.0f} ms")


if __name__ == "__main__":
    main()
