"""IR library file names: the source position stays readable and never forms a bare `_N_N_N_` run."""
import re

import numpy as np
import soundfile as sf

from services import impulse_response_service
from services.impulse_response_service import ImpulseResponseService
from utils.ir_filename import ir_file_stem

# Ad and tracker blockers match runs of underscore-separated numbers (banner sizes such as `_300_250_`);
# one blocked every IR of `Source (11.00, 7.00, 1.50)` when its file name was `Source_1100_700_150__…`.
BARE_NUMBER_RUN = re.compile(r"(?:^|_)\d+_\d+(?:_|$)")


def test_position_is_kept_with_axis_letters_and_decimals():
    assert ir_file_stem("Source (11.00, 7.00, 1.50) – receiver-1790775237226-99zwu9kyb") == (
        "Source_x11.00_y7.00_z1.50_receiver-1790775237226-99zwu9kyb"
    )


def test_directional_and_negative_positions():
    assert ir_file_stem("Source (-2.50, 0.00, 1.20) directional – Listener 1") == (
        "Source_x-2.50_y0.00_z1.20_directional_Listener_1"
    )


def test_plain_names_only_lose_unsafe_characters():
    assert ir_file_stem("My hall IR (front row)") == "My_hall_IR_front_row"
    assert ir_file_stem("../../etc/passwd") == "....etcpasswd"


def test_simulation_names_have_no_bare_number_runs():
    for name in ("Source (11.00, 7.00, 1.50) – Listener 1", "Source (4.00, 6.50, 1.00) – grid-listener-17959-n4inx-12"):
        assert not BARE_NUMBER_RUN.search(ir_file_stem(name)), ir_file_stem(name)


def test_imported_ir_file_uses_the_stem(tmp_path, monkeypatch):
    monkeypatch.setattr(impulse_response_service, "IMPULSE_RESPONSE_DIR", str(tmp_path / "library"))
    source = tmp_path / "in.wav"
    sf.write(str(source), np.zeros(480, dtype=np.float32), 48000, subtype="FLOAT")

    meta, saved = ImpulseResponseService().process_ir_file(
        str(source), "Source (11.00, 7.00, 1.50) – Listener 1", workspace_id="ws", measure=False,
    )

    assert meta.name == "Source (11.00, 7.00, 1.50) – Listener 1"
    filename = saved.replace("\\", "/").rsplit("/", 1)[-1]
    assert filename.startswith("Source_x11.00_y7.00_z1.50_Listener_1_mono_")
    assert meta.url.endswith(filename)
