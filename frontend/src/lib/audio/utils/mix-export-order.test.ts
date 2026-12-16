import { describe, expect, it } from 'vitest';
import { AudioMode } from '@/types/audio';
import { mixExportOrder } from './mix-export-order';

describe('mixExportOrder', () => {
  it('follows the active IR order in IR mode', () => {
    expect(mixExportOrder(AudioMode.AMBISONIC_IR, 4)).toBe(1);
    expect(mixExportOrder(AudioMode.AMBISONIC_IR, 9)).toBe(2);
    expect(mixExportOrder(AudioMode.AMBISONIC_IR, 16)).toBe(3);
  });

  it('has no ambisonic order for a mono or stereo IR', () => {
    expect(mixExportOrder(AudioMode.AMBISONIC_IR, 1)).toBe(0);
    expect(mixExportOrder(AudioMode.AMBISONIC_IR, 2)).toBe(0);
  });

  it('caps at 3rd order and defaults to it when the IR is unknown', () => {
    expect(mixExportOrder(AudioMode.AMBISONIC_IR, 25)).toBe(3);
    expect(mixExportOrder(AudioMode.AMBISONIC_IR, 0)).toBe(3);
  });

  it('exports 3rd order in Anechoic and Resonance, whatever IR was imported', () => {
    expect(mixExportOrder(AudioMode.ANECHOIC, 4)).toBe(3);
    expect(mixExportOrder(AudioMode.NO_IR_RESONANCE, 0)).toBe(3);
  });
});
