import { describe, expect, it } from 'vitest';
import { REPROCESS_BATCH_SIZE } from '@/utils/constants';
import { reprocessBatches } from './reprocessBatches';

describe('reprocessBatches', () => {
  it('sends every sound once, in parts the server accepts (backend REPROCESS_SOUNDS_MAX)', () => {
    expect(REPROCESS_BATCH_SIZE).toBe(50);
    const urls = Array.from({ length: 120 }, (_, i) => `/s/${i % 110}.wav`);
    const batches = reprocessBatches(urls);
    expect(batches.map((b) => b.length)).toEqual([50, 50, 10]);
    expect(new Set(batches.flat()).size).toBe(110);
    expect(batches.flat()[0]).toBe('/s/0.wav');
  });

  it('drops empty urls and sends nothing for none', () => {
    expect(reprocessBatches(['', '/a.wav', '/a.wav'])).toEqual([['/a.wav']]);
    expect(reprocessBatches([])).toEqual([]);
  });
});
