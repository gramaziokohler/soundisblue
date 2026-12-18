"""Service for handling impulse response files"""

import os
import uuid
import soundfile as sf
import numpy as np
from typing import Tuple, Optional
from pathlib import Path

from config.constants import (
    IMPULSE_RESPONSE_DIR,
    IMPULSE_RESPONSE_URL_PREFIX,
    SUPPORTED_IR_CHANNELS,
    IR_FORMAT_MONO,
    IR_FORMAT_BINAURAL,
    IR_FORMAT_FOA,
    IR_FORMAT_SOA,
    IR_FORMAT_TOA,
    AUDIO_SAMPLE_RATE
)
from models.schemas import ImpulseResponseMetadata, IRFormat
from utils.audio_guard import read_audio
from utils.ir_band_limit import detect_band_limit_hz
from utils.ir_filename import ir_file_stem
from utils.resampling import resample_to


class ImpulseResponseService:
    """Service for processing and managing impulse response files"""
    
    def __init__(self):
        """Initialize IR service and ensure directories exist"""
        os.makedirs(IMPULSE_RESPONSE_DIR, exist_ok=True)
        # path -> (mtime, peak, band limit) cache so list_impulse_responses does not re-read
        # every file's samples on each call.
        self._peak_cache: dict[str, tuple[float, float, Optional[float]]] = {}

    @staticmethod
    def _library_dir(space_id: Optional[str]) -> Path:
        """Space-scoped IR library directory.

        With a space id the IRs live under ``impulse_responses/<space_id>/``
        (served at ``/static/impulse_responses/<space_id>/<file>``); without
        one they fall back to the shared root (legacy / no-session calls).
        """
        root = Path(IMPULSE_RESPONSE_DIR)
        return root / space_id if space_id else root

    @staticmethod
    def _library_url(space_id: Optional[str], filename: str) -> str:
        if space_id:
            return f"{IMPULSE_RESPONSE_URL_PREFIX}/{space_id}/{filename}"
        return f"{IMPULSE_RESPONSE_URL_PREFIX}/{filename}"

    @staticmethod
    def _compute_peak(audio_data: np.ndarray) -> float:
        """Peak absolute sample (max across channels) in the float [-1, 1] domain."""
        if audio_data.size == 0:
            return 0.0
        return float(np.max(np.abs(audio_data)))
    
    def detect_ir_format(self, channels: int) -> str:
        """
        Detect IR format based on channel count
        
        Args:
            channels: Number of audio channels
            
        Returns:
            IR format string ("mono", "binaural", "foa", "soa" or "toa")
        """
        if channels == 1:
            return IR_FORMAT_MONO
        elif channels == 2:
            return IR_FORMAT_BINAURAL
        elif channels == 4:
            return IR_FORMAT_FOA
        elif channels == 9:
            return IR_FORMAT_SOA
        elif channels == 16:
            return IR_FORMAT_TOA
        else:
            raise ValueError(
                f"Unsupported channel count: {channels}. "
                f"Supported: {SUPPORTED_IR_CHANNELS}"
            )
    
    def extract_channels(
        self, 
        audio_data: np.ndarray, 
        target_channels: int
    ) -> np.ndarray:
        """
        Extract first N channels from audio data
        
        Handles files from simulation software (e.g., Odeon) that may have
        extra channels beyond what we need.
        
        Args:
            audio_data: Audio data array (channels, samples) or (samples,) for mono
            target_channels: Number of channels to extract (1, 2, 4, or 16)
            
        Returns:
            Audio data with extracted channels
        """
        # Handle mono input
        if audio_data.ndim == 1:
            if target_channels == 1:
                return audio_data
            else:
                raise ValueError(
                    f"Cannot extract {target_channels} channels from mono audio"
                )
        
        # Multi-channel input
        current_channels = audio_data.shape[0] if audio_data.ndim == 2 else 1
        
        if current_channels < target_channels:
            raise ValueError(
                f"Audio has {current_channels} channels, "
                f"cannot extract {target_channels}"
            )
        
        if current_channels == target_channels:
            return audio_data
        
        # Extract first N channels
        print(f"Extracting first {target_channels} channels from {current_channels}-channel audio")
        return audio_data[:target_channels, :]
    
    def process_ir_file(
        self, 
        file_path: str, 
        name: str,
        space_id: Optional[str] = None,
        known_metrics: Optional[dict] = None,
        measure: bool = True,
    ) -> Tuple[ImpulseResponseMetadata, str]:
        """
        Process uploaded IR file and save in appropriate format

        Args:
            file_path: Path to uploaded temporary file
            name: User-provided name for the IR
            space_id: Owning space — the IR is stored under
                ``impulse_responses/<space_id>/`` so one user never
                sees or shares another's uploaded IRs.
            known_metrics: ``acoustic_parameters`` / ``acoustic_parameters_bands`` / ``speech_transfer`` already measured
                for this IR (a simulation run's, on its untrimmed response); else the file is measured.

        Returns:
            Tuple of (metadata, output_file_path)
        """
        # Read audio file
        audio_data, sample_rate = read_audio(file_path, always_2d=True)
        original_channels = audio_data.shape[1]
        
        # Transpose to (channels, samples) format
        audio_data = audio_data.T
        
        print(f"Loaded IR: {original_channels} channels, {sample_rate} Hz, "
              f"{audio_data.shape[1]} samples")
        
        # Determine target channel count
        if original_channels <= 2:
            target_channels = original_channels
        elif original_channels >= 16:
            target_channels = 16  # Extract TOA (first 16 channels)
        elif original_channels >= 9:
            target_channels = 9   # Second-order ambisonics (9 channels, ACN) kept as SOA
        elif original_channels >= 4:
            target_channels = 4   # Extract FOA (first 4 channels)
        else:
            raise ValueError(
                f"Unexpected channel count: {original_channels}. "
                f"Expected 1, 2, 4-16, or 16+"
            )
        
        # Extract channels if needed
        if original_channels != target_channels:
            audio_data = self.extract_channels(audio_data, target_channels)
        
        # Detect format
        ir_format = self.detect_ir_format(target_channels)
        
        # Resample if needed
        if sample_rate != AUDIO_SAMPLE_RATE:
            print(f"Resampling IR from {sample_rate} Hz to {AUDIO_SAMPLE_RATE} Hz")
            audio_data = resample_to(audio_data, sample_rate, axis=1)
            sample_rate = AUDIO_SAMPLE_RATE
        
        # Generate unique filename using UUID so every upload has a unique ID
        # regardless of audio content (content hashes caused duplicate IDs when
        # two source-receiver pairs produced identical or near-identical IRs).
        unique_id = uuid.uuid4().hex[:16]
        filename = f"{ir_file_stem(name)}_{ir_format}_{unique_id}.wav"
        dest_dir = self._library_dir(space_id)
        dest_dir.mkdir(parents=True, exist_ok=True)
        output_path = os.path.join(str(dest_dir), filename)
        
        # Save processed IR
        # Transpose back to (samples, channels) for soundfile
        # Always 32-bit float. A simulated IR is at 1/r re 1 m: above 1.0 within a metre of the
        # source (PCM would clip it), and far below full scale when band-limited (a wave IR at
        # fmax 1 kHz peaks near -40 dBFS, where 16-bit PCM cut the decay at about -73 dB).
        sf.write(output_path, audio_data.T, sample_rate, subtype='FLOAT')
        
        # Get file size
        file_size = os.path.getsize(output_path)
        
        # Calculate duration
        duration = audio_data.shape[1] / sample_rate
        
        # Peak absolute amplitude (max across channels) in float domain
        peak_amplitude = self._compute_peak(audio_data)

        # Acoustic metrics: the run's own for an imported simulation IR, else measured here on the
        # first channel (W of an ambisonic IR), with the analysis every simulation uses. A failure
        # must not break the upload. Lazy import: compas_acoustics is only needed here.
        metrics = known_metrics or {}
        if not metrics and measure:  # measure=False: the caller has the metrics elsewhere (a grid heatmap)
            from utils.acoustic_measurement import try_measure_ir
            # a file's scale is unknown: its speech transfer keeps the MTF, not the band gains re 1 m
            metrics = try_measure_ir(audio_data[0], sample_rate, f"IR '{name}'", known_scale=False)

        # Create metadata
        metadata = ImpulseResponseMetadata(
            id=unique_id,
            url=self._library_url(space_id, filename),
            name=name,
            format=IRFormat(ir_format),
            channels=target_channels,
            original_channels=original_channels,
            sample_rate=sample_rate,
            duration=duration,
            file_size=file_size,
            peak_amplitude=peak_amplitude,
            band_limit_hz=detect_band_limit_hz(audio_data[0], sample_rate),
            acoustic_parameters=metrics.get("acoustic_parameters"),
            acoustic_parameters_bands=metrics.get("acoustic_parameters_bands"),
            speech_transfer=metrics.get("speech_transfer"),
        )

        return metadata, output_path
    
    def list_impulse_responses(self, space_id: Optional[str] = None) -> list[ImpulseResponseMetadata]:
        """
        List impulse responses of a space.

        Scoped to ``impulse_responses/<space_id>/`` so a user only ever sees
        the IRs they uploaded. Without a space id, falls back
        to the shared root (legacy / no-session calls).

        Returns:
            List of IR metadata objects
        """
        irs = []
        library_dir = self._library_dir(space_id)

        if not library_dir.exists():
            return irs

        for filename in os.listdir(str(library_dir)):
            if not filename.endswith('.wav'):
                continue

            filepath = os.path.join(str(library_dir), filename)
            
            try:
                # Read file metadata
                info = sf.info(filepath)
                channels = info.channels
                sample_rate = info.samplerate
                duration = info.duration
                file_size = os.path.getsize(filepath)
                
                # Extract info from filename
                # Format: {name}_{format}_{hash}.wav
                parts = filename[:-4].split('_')
                if len(parts) >= 3:
                    ir_format = parts[-2]
                    file_hash = parts[-1]
                    name = '_'.join(parts[:-2])
                else:
                    name = filename[:-4]
                    ir_format = self.detect_ir_format(channels)
                    file_hash = filename[:8]
                
                # Peak amplitude (cached by path+mtime so repeat listings stay cheap)
                mtime = os.path.getmtime(filepath)
                cached = self._peak_cache.get(filepath)
                if cached is not None and cached[0] == mtime:
                    _, peak_amplitude, band_limit_hz = cached
                else:
                    ir_samples, _ = read_audio(filepath, always_2d=True)
                    peak_amplitude = self._compute_peak(ir_samples)
                    band_limit_hz = detect_band_limit_hz(ir_samples[:, 0], sample_rate)
                    self._peak_cache[filepath] = (mtime, peak_amplitude, band_limit_hz)
                
                metadata = ImpulseResponseMetadata(
                    id=file_hash,
                    url=self._library_url(space_id, filename),
                    name=name,
                    format=IRFormat(ir_format),
                    channels=channels,
                    original_channels=channels,
                    sample_rate=sample_rate,
                    duration=duration,
                    file_size=file_size,
                    peak_amplitude=peak_amplitude,
                    band_limit_hz=band_limit_hz,
                )
                
                irs.append(metadata)
                
            except Exception as e:
                print(f"Error reading IR file {filename}: {e}")
                continue
        
        return irs
    
    def delete_impulse_response(self, ir_id: str, space_id: Optional[str] = None) -> bool:
        """
        Delete an impulse response by ID within a space.

        Args:
            ir_id: Hash ID of the IR to delete
            space_id: Owning space (scopes the search)

        Returns:
            True if deleted, False if not found

        Raises:
            ValueError: If deletion fails
        """
        library_dir = self._library_dir(space_id)
        if not library_dir.exists():
            return False

        # Find file with matching hash ID
        for filename in os.listdir(str(library_dir)):
            if not filename.endswith('.wav'):
                continue

            # Extract hash from filename: {name}_{format}_{hash}.wav
            parts = filename[:-4].split('_')
            if len(parts) >= 3:
                file_hash = parts[-1]
            else:
                file_hash = filename[:8]

            if file_hash == ir_id:
                filepath = os.path.join(str(library_dir), filename)
                try:
                    os.unlink(filepath)
                    print(f"Deleted IR: {filename}")
                    return True
                except Exception as e:
                    raise ValueError(f"Failed to delete IR file: {str(e)}")

        return False
