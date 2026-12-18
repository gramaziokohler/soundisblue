"""IR library import keeps the precision of the response it is given."""
import numpy as np
import soundfile as sf

from services import impulse_response_service
from services.impulse_response_service import ImpulseResponseService


def test_quiet_ir_keeps_its_decay(tmp_path, monkeypatch):
    """A band-limited wave IR peaks far below full scale: 16-bit PCM cut its tail at about -73 dB."""
    monkeypatch.setattr(impulse_response_service, "IMPULSE_RESPONSE_DIR", str(tmp_path / "library"))
    fs = 48000
    t = np.arange(fs) / fs
    ir = (0.01 * np.exp(-t / 0.05) * np.sin(2 * np.pi * 300 * t)).astype(np.float32)  # -40 dBFS, 140 dB/s
    source = tmp_path / "wave_ir.wav"
    sf.write(str(source), ir, fs, subtype="FLOAT")

    _, saved = ImpulseResponseService().process_ir_file(str(source), "wave ir", space_id="ws", measure=False)

    out, out_fs = sf.read(saved, dtype="float32")
    assert out_fs == fs and sf.info(saved).subtype == "FLOAT"
    np.testing.assert_array_equal(out, ir)


def test_an_uploaded_ir_keeps_its_mtf_but_no_band_gains(tmp_path, monkeypatch):
    """A file's scale is unknown: its speech transfer has the MTF, not the band gains re 1 m."""
    monkeypatch.setattr(impulse_response_service, "IMPULSE_RESPONSE_DIR", str(tmp_path / "library"))
    fs = 48000
    rng = np.random.default_rng(2)
    ir = rng.standard_normal(fs) * np.exp(-np.arange(fs) / (0.1 * fs))
    source = tmp_path / "upload.wav"
    sf.write(str(source), (0.5 * ir / np.abs(ir).max()).astype(np.float32), fs, subtype="FLOAT")
    meta, _ = ImpulseResponseService().process_ir_file(str(source), "upload", space_id="ws")
    assert len(meta.speech_transfer["mtf"]) == 7 and "gain_db" not in meta.speech_transfer


def _band_limited_noise(fs, fmax, seed=0):
    from scipy.signal import butter, sosfiltfilt
    rng = np.random.default_rng(seed)
    x = rng.standard_normal(fs) * np.exp(-np.arange(fs) / (0.1 * fs))
    return sosfiltfilt(butter(4, fmax, btype="low", fs=fs, output="sos"), x)


def test_band_limit_is_detected_and_listed(tmp_path, monkeypatch):
    """A wave IR is tagged with its band limit (upload and library listing); a broadband IR is not."""
    monkeypatch.setattr(impulse_response_service, "IMPULSE_RESPONSE_DIR", str(tmp_path / "library"))
    fs = 48000
    rng = np.random.default_rng(1)
    broadband = rng.standard_normal(fs) * np.exp(-np.arange(fs) / (0.1 * fs))
    service = ImpulseResponseService()
    metas = {}
    for name, ir in (("wave", _band_limited_noise(fs, 1000.0)), ("broadband", broadband)):
        source = tmp_path / f"{name}.wav"
        sf.write(str(source), (0.01 * ir / np.abs(ir).max()).astype(np.float32), fs, subtype="FLOAT")
        metas[name], _ = service.process_ir_file(str(source), name, space_id="ws", measure=False)
    assert 900.0 < metas["wave"].band_limit_hz < 1300.0
    assert metas["broadband"].band_limit_hz is None
    listed = {m.name: m for m in service.list_impulse_responses("ws")}
    assert listed["wave"].band_limit_hz == metas["wave"].band_limit_hz
    assert listed["broadband"].band_limit_hz is None
