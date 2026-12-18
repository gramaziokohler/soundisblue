# backend/utils/acoustic_measurement.py
"""Acoustic metrics of an impulse response: the app's room acoustics analyser (utils.room_acoustics).

Every IR the app produces or receives (compas_acoustics and legacy pyroomacoustics runs, PFFDTD,
hybrid, free positioning, uploads) is measured here, on the response before it is trimmed, so the
card's single numbers and the per-band table always come from one analysis:

* ``acoustic_parameters``: the ISO 3382-1 single numbers (T30, EDT, C50 = mean of the 500 Hz and
  1 kHz bands; STI over all bands) and their reliability. T30 falls back to T20 when T30 is not
  reliable and T20 is (``t30_from_t20``);
* ``acoustic_parameters_bands``: the same metrics per octave band 125 Hz - 8 kHz plus the
  analyser's reliability report;
* ``speech_transfer``: what the live STI and level at a listener need, per octave band: the
  noise-free MTF (7 x 14, IEC 60268-16:2020) and the band gains re the free field at 1 m (dB).

The metrics are level ratios: the IR's scale does not matter, except for the band gains, which need
the app's 1/r scale (left out for an IR of unknown scale).
"""

from __future__ import annotations

import math
from typing import Optional

import numpy as np

from config.constants import (
    ACOUSTIC_METRIC_HEADLINE_BANDS,
    ACOUSTIC_METRIC_PARAMETERS,
    SPEECH_TRANSFER_GAIN_DECIMALS,
    SPEECH_TRANSFER_MTF_DECIMALS,
)
from utils.room_acoustics import RoomAnalyser

# T20 is analysed too: the headline T30 falls back to it
_ANALYSED = (*ACOUSTIC_METRIC_PARAMETERS, "T20")
_FLAGS = ("EDT_reliable", "T20_reliable", "T30_reliable")


def _number(value) -> Optional[float]:
    """A finite float, else None (the analyser reports NaN where a band cannot be measured)."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _speech_transfer(analyser: RoomAnalyser, freqs: list[int], known_scale: bool) -> dict:
    """``{"bands", "mtf", "gain_db"}``: a band outside the response's band limit, or without energy, is None."""
    mtf = analyser.mtf()
    rows = [[round(float(v), SPEECH_TRANSFER_MTF_DECIMALS) for v in row] if keep and np.all(np.isfinite(row)) else None
            for row, keep in zip(mtf, analyser.kept)]
    out: dict = {"bands": freqs, "mtf": rows}
    if known_scale:   # + 0.0 turns a rounded -0.0 into 0.0
        out["gain_db"] = [round(g, SPEECH_TRANSFER_GAIN_DECIMALS) + 0.0 if keep and g is not None else None
                          for g, keep in zip(analyser.band_gains(), analyser.kept)]
    return out


def measure_ir(rir: np.ndarray, fs: int, *, band_limit_hz: Optional[float] = None, known_scale: bool = True) -> dict:
    """``{"acoustic_parameters", "acoustic_parameters_bands", "speech_transfer"}`` of one impulse response.

    Args:
        rir: (samples,) or (samples, channels); channel 0 (the W channel of an ambisonic IR) is
            analysed. Pass the response BEFORE it is trimmed for export.
        fs: Sample rate in Hz.
        band_limit_hz: A band-limited IR (PFFDTD) carries nothing above this frequency: the bands
            reaching above it are left out (None), and the single numbers that need them too.
        known_scale: The IR is on the app's 1/r scale (every simulated IR). False for an uploaded
            file: ``speech_transfer`` then has no ``gain_db``.

    Raises:
        ValueError: for an empty or silent response.
    """
    analyser = RoomAnalyser(rir, fs, band_limit_hz=band_limit_hz)
    result = analyser.analyse(parameters=_ANALYSED)
    reliability = analyser.reliability()

    freqs = [int(f) for f in result["freqs"]]
    bands: dict = {"frequency_bands": freqs}
    for key in ACOUSTIC_METRIC_PARAMETERS:
        bands[key] = [_number(v) for v in result[key]]
        bands[f"{key}_overall"] = _number(result[f"{key}_overall"])
    bands["reliability"] = {
        "freqs": freqs,
        "range_db": [_number(v) for v in reliability["range_db"]],
        **{flag: [bool(v) for v in reliability[flag]] for flag in _FLAGS},
    }

    def reliable(flag: str) -> bool:
        return all(bool(reliability[flag][freqs.index(f)]) for f in ACOUSTIC_METRIC_HEADLINE_BANDS)

    t30, t30_reliable = bands["T30_overall"], reliable("T30_reliable")
    t20 = _number(result["T20_overall"])
    t30_from_t20 = not t30_reliable and reliable("T20_reliable") and t20 is not None
    headline = {
        "t30": t20 if t30_from_t20 else t30,
        "edt": bands["EDT_overall"],
        "c50": bands["C50_overall"],
        "sti": bands["STI_overall"],
        "t30_reliable": t30_reliable or t30_from_t20,
        "edt_reliable": reliable("EDT_reliable"),
        "t30_from_t20": t30_from_t20,
    }
    return {
        "acoustic_parameters": headline,
        "acoustic_parameters_bands": bands,
        "speech_transfer": _speech_transfer(analyser, freqs, known_scale),
    }


def try_measure_ir(rir: np.ndarray, fs: int, label: str = "", **kwargs) -> dict:
    """``measure_ir``, or ``{}`` (with a printed warning) when the IR cannot be analysed."""
    try:
        return measure_ir(rir, fs, **kwargs)
    except Exception as exc:  # noqa: BLE001 - a metric failure never fails the IR itself
        print(f"  Warning: acoustic metrics failed{f' for {label}' if label else ''}: {exc}")
        return {}
