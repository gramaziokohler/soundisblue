# Ported from compas_acoustics (analyser.py: Analyser, analyse(parameters=...), the cached zero-phase bands;
# gramaziokohler/compas_acoustics PR 67), Copyright (c) 2025 Gramazio Kohler Research, ETH Zurich, MIT License.
# Permission notice: utils/room_acoustics/__init__.py.
""":class:`RoomAnalyser`: the room acoustic parameters of one impulse response."""

from __future__ import annotations

import math
from typing import Optional, Sequence

import numpy as np

from utils.room_acoustics import decay
from utils.room_acoustics.energy import clarity_c50, gains_db
from utils.room_acoustics.filters import OCTAVE_BANDS_HZ, octave_bank_sos
from utils.room_acoustics.mtf import mtf_from_ir
from utils.room_acoustics.sti import modulation_transfer_indices, sti_from_mtf

PARAMETERS = ("EDT", "T20", "T30", "C50", "STI")
# ISO 3382-1:2009 Table A.1: the single numbers of the decay times and C50 average the 500 Hz and 1 kHz bands
SINGLE_NUMBER_BANDS = (500, 1000)
_OCTAVE_UPPER_EDGE = math.sqrt(2.0)   # an octave band reaches f * sqrt(2)


class RoomAnalyser:
    """EDT, T20, T30, C50 and the noise-free STI of an impulse response, per octave band 125 Hz - 8 kHz and as
    single numbers, and the reliability of the decay times.

    Every window starts at :attr:`onset`, the direct sound by the 20 dB criterion of ISO 3382-1:2009. The octave
    bands of the response are filtered once per instance: the zero-phase bands serve the decay times, their
    curves and the reliability, and their forward pass is the causal band the MTF needs.

    Args:
        ir: (samples,) or (samples, channels); channel 0 (the W channel of an ambisonic response, the left ear
            of a binaural one) is analysed. On any scale: the parameters are level ratios.
        fs: Sample rate in Hz.
        band_limit_hz: A band-limited response (a wave-based run below its fmax) carries nothing above this
            frequency: the bands reaching above it are NaN, and so are the single numbers that need them (the
            STI needs every band).

    Raises:
        ValueError: for an empty or silent response.
    """

    def __init__(self, ir, fs: int, band_limit_hz: Optional[float] = None):
        data = np.asarray(ir, dtype=float)
        if data.ndim > 2:
            raise ValueError(f"an impulse response is 1D or 2D, got {data.ndim}D")
        self.ir = data if data.ndim == 1 else data[:, 0]
        if self.ir.size == 0 or not np.any(self.ir):
            raise ValueError("silent impulse response")
        self.fs = int(fs)
        self.onset = decay.impulse_response_start(self.ir)
        self.kept = [band_limit_hz is None or f * _OCTAVE_UPPER_EDGE <= band_limit_hz for f in OCTAVE_BANDS_HZ]
        # samples from the onset to the last non-zero sample: trailing zeros are cut, as the filters' ringing
        # into them would steepen the end of the decay curve
        self._length = int(np.flatnonzero(self.ir)[-1]) + 1 - self.onset
        self._bands: Optional[list] = None
        self._forward: Optional[np.ndarray] = None
        self._mtf: Optional[np.ndarray] = None

    def _zero_phase_bands(self) -> list:
        """Per band ``(zero-phase band from the onset, index of the direct sound in it)``, filtered once."""
        if self._bands is None:
            bands, forward = [], []
            for sos, ring in octave_bank_sos(self.fs).values():
                causal, zero_phase, lead = decay.zero_phase_band(self.ir, sos, ring, self.fs)
                bands.append((zero_phase[self.onset:], lead))
                forward.append(causal[lead:])
            self._bands, self._forward = bands, np.stack(forward)
        return self._bands

    def mtf(self) -> np.ndarray:
        """The noise-free (7, 14) MTF of the response (:func:`utils.room_acoustics.mtf.mtf_from_ir`)."""
        if self._mtf is None:
            self._zero_phase_bands()
            self._mtf = mtf_from_ir(self.ir, self.fs, bands=self._forward)
        return self._mtf

    def band_gains(self) -> list[Optional[float]]:
        """The gain of each octave band re the free field at 1 m, dB (:func:`utils.room_acoustics.energy.gains_db`),
        from the causal bands the MTF uses; None for a band without energy. Meaningful on the app's 1/r scale
        only."""
        self._zero_phase_bands()
        return gains_db(np.sum(self._forward**2, axis=1), self.fs)

    def _blank(self, values: Sequence[float]) -> list:
        return [float(v) if keep else np.nan for v, keep in zip(values, self.kept)]

    def decay_curves(self) -> list:
        """The decay curve per band, in dB re the direct sound (:func:`utils.room_acoustics.decay.decay_curves`)."""
        return decay.decay_curves(self._zero_phase_bands(), self.fs, self._length)

    def reliability(self) -> dict:
        """:func:`utils.room_acoustics.decay.reliability` of the decay curves, ``freqs`` added; a band above the
        band limit is unreliable, its range and non-linearity NaN."""
        out = decay.reliability(self.decay_curves(), self.fs)
        for key in ("range_db", "T20_xi", "T30_xi"):
            out[key] = self._blank(out[key])
        for key in ("EDT_reliable", "T20_reliable", "T30_reliable"):
            out[key] = [bool(v) and keep for v, keep in zip(out[key], self.kept)]
        return {"freqs": list(OCTAVE_BANDS_HZ), **out}

    def analyse(self, parameters: Sequence[str] = PARAMETERS) -> dict:
        """The ``parameters`` (from :data:`PARAMETERS`) per band and as ``'<name>_overall'``.

        The single numbers of EDT, T20, T30 and C50 average 500 Hz and 1 kHz (ISO 3382-1:2009 Table A.1), to 2
        decimals, NaN when either band is missing. The per-band ``'STI'`` values are the modulation transfer
        indices (2 decimals), ``'STI_overall'`` the STI (4 decimals). Only the parts the parameters need run.
        """
        unknown = sorted(set(parameters) - set(PARAMETERS))
        if unknown:
            raise ValueError(f"Unknown parameter(s) {unknown}; choose from {list(PARAMETERS)}.")
        wanted = [p for p in PARAMETERS if p in set(parameters)]
        vectors, own_overall = {}, {}
        if any(p in wanted for p in ("EDT", "T20", "T30")):
            vectors.update(decay.reverberation_times(self._zero_phase_bands(), self.fs, self._length))
        if "C50" in wanted:
            vectors["C50"] = clarity_c50(self.ir, self.onset, self.fs)
        if "STI" in wanted:
            mtf = self.mtf()
            vectors["STI"] = [float(round(v, 2)) for v in modulation_transfer_indices(mtf)]   # numpy rounding, as CA
            own_overall["STI"] = round(sti_from_mtf(mtf), 4) if all(self.kept) else np.nan

        freqs = list(OCTAVE_BANDS_HZ)
        single = [freqs.index(f) for f in SINGLE_NUMBER_BANDS]
        result: dict = {"freqs": freqs}
        for name in wanted:
            values = self._blank(vectors[name])
            result[name] = values
            if name in own_overall:
                result[f"{name}_overall"] = own_overall[name]
            elif all(self.kept[i] for i in single):
                with np.errstate(invalid="ignore"):
                    mean = np.nanmean(np.asarray(values)[single]) if np.any(np.isfinite(np.asarray(values)[single])) else np.nan
                result[f"{name}_overall"] = round(float(mean), 2)
            else:
                result[f"{name}_overall"] = np.nan
        return result
