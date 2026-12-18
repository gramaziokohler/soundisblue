/**
 * A grid listener's speech transfer file (backend services/grid_heatmap_store.write_speech): each
 * point's noise-free MTF per source (IEC 60268-16:2020, 7 octave bands x 14 modulation frequencies),
 * from the heatmap's 4 ms energy bins.
 *
 * Layout: a little-endian uint32 with the header's length in bytes, the header (UTF-8 JSON: format,
 * sources, points, bands, modulation frequencies, shape, quantisation), then one byte per value in C
 * order (sources, points, bands, modulation frequencies): `round(m x scale)`, or `missing` outside
 * the room or for a band without energy.
 */

import type { GridSpeechTransfer } from '@/types/gridHeatmap';
import { GRID_HEATMAP } from '@/utils/constants';

/** The header the backend writes (snake_case keys as in the file). */
interface GridSpeechHeader {
  format: string;
  sources: string[];
  points: number;
  bands: number[];
  modulation_frequencies: number[];
  shape: number[];
  quantisation: { scale: number; missing: number };
}

const HEADER_LENGTH_BYTES = 4;

/** Decode a speech transfer file; throws on another format or a truncated file. */
export function parseGridSpeech(buffer: ArrayBuffer): GridSpeechTransfer {
  const headerLength = new DataView(buffer).getUint32(0, true);
  const start = HEADER_LENGTH_BYTES + headerLength;
  // The file comes from our own backend: its header is the JSON write_speech wrote
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, HEADER_LENGTH_BYTES, headerLength))) as GridSpeechHeader;
  if (header.format !== GRID_HEATMAP.SPEECH_FORMAT) {
    throw new Error(`Unknown grid speech transfer format: ${header.format}`);
  }
  const count = header.shape.reduce((product, n) => product * n, 1);
  if (buffer.byteLength - start !== count) {
    throw new Error(`Grid speech transfer holds ${buffer.byteLength - start} values, expected ${count}`);
  }
  const bytes = new Uint8Array(buffer, start, count);
  const { scale, missing } = header.quantisation;
  const mtf = new Float32Array(count);
  for (let i = 0; i < count; i++) mtf[i] = bytes[i] === missing ? Number.NaN : bytes[i] / scale;
  return {
    sourceIds: header.sources,
    points: header.points,
    bands: header.bands,
    modulationFrequencies: header.modulation_frequencies,
    mtf,
  };
}
