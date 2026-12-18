import { describe, expect, it, vi } from 'vitest';

// opLabels reaches the stores through sceneCards; the viewer cannot load in Node.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import type { SceneEditOp } from '@/types/sceneEdit';
import { sceneEditOpLabel } from './opLabels';

const op = (partial: Partial<SceneEditOp> & Pick<SceneEditOp, 'op'>): SceneEditOp => ({
  targets: [], new_ref: '', db: null, delta_db: null, on: null, start: null, end: null, times_s: [],
  delta_s: null, count: null, interval_s: null, seconds: null, position: [],
  preset: '', yaw_deg: null, name: '', prompt: '', category: '', duration_s: null, character: '', lines: [], style: '',
  title: '', ...partial,
});

describe('sceneEditOpLabel', () => {
  const names = { S1: 'Hum' };

  it('labels an absolute level in dB(A)', () => {
    expect(sceneEditOpLabel(op({ op: 'set_level', targets: ['S1'], db: 62 }), names)).toBe('Hum at 62 dB(A)');
  });

  it('labels a relative level as a signed dB step', () => {
    expect(sceneEditOpLabel(op({ op: 'set_level', targets: ['S1'], delta_db: -6 }), names)).toBe('Hum −6 dB');
    expect(sceneEditOpLabel(op({ op: 'set_level', targets: ['S1'], delta_db: 3 }), names)).toBe('Hum +3 dB');
  });
});
