# Room acoustic parameters of an impulse response, with numpy and scipy only.
#
# Ported from compas_acoustics (src/compas_acoustics/analyser.py), including the speed-ups of
# gramaziokohler/compas_acoustics PR 67, and from the parts of pyfar and pyrato that analyser uses.
#
#   compas_acoustics: Copyright (c) 2025 Gramazio Kohler Research, ETH Zurich (MIT License)
#   pyfar:            Copyright (c) 2020 The pyfar developers (MIT License)
#   pyrato:           Copyright (c) 2021-2023 Marco Berzborn - Institute of Technical Acoustics;
#                     Copyright (c) 2023 The pyfar developers (MIT License)
#
# The MIT License of each of them:
#
#   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
#   associated documentation files (the "Software"), to deal in the Software without restriction, including
#   without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
#   copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
#   following conditions:
#
#   The above copyright notice and this permission notice shall be included in all copies or substantial
#   portions of the Software.
#
#   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
#   LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
#   EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
#   IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
#   USE OR OTHER DEALINGS IN THE SOFTWARE.
"""The app's room acoustics analyser: T30, T20, EDT, C50, the noise-free MTF and STI, and their reliability.

* ``filters``: the octave bank 125 Hz - 8 kHz (IEC 61260-1:2014) and filtering until a band has rung out;
* ``decay``: onset (ISO 3382-1:2009), zero-phase bands, Schroeder (1965) integration, decay times and their
  reliability (ISO 3382-2:2008 Annex B);
* ``energy``: C50 and the band gains;
* ``mtf``: the modulation transfer function of an IR (Schroeder 1981; IEC 60268-16:2020);
* ``sti``: the STI of an MTF (Houtgast & Steeneken 1985; IEC 60268-16:2020 Annex A);
* ``analyser``: :class:`RoomAnalyser`, the parameters of one IR with its bands computed once.

It gives the numbers of the compas_acoustics Analyser to their rounding (tests/test_room_acoustics.py).
"""

from utils.room_acoustics.analyser import RoomAnalyser

__all__ = ["RoomAnalyser"]
