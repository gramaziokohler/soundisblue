import { beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { useAudioControlsStore, useSoundscapeStore } from '@/store';
import { readClipVariantIndex } from '@/store/audioControlsStore';
import type { SoundGenerationConfig } from '@/types';

// One orchestrated speech card ("Clara") with three lines placed at 0 / 5 / 10 s.
const configs = [
  {
    prompt: 'Clara',
    orchestrateMeta: {
      orchestrateId: 'o1',
      entryId: 'clara',
      trigger: { type: 'param', expression: ['0', 'after(clara#1)', 'after(clara#2)'], delay: [0, 1, 1] },
      variants: [1, 2, 3],
      allObjectIds: [],
    },
  },
] as unknown as SoundGenerationConfig[];

const plan = () => useSoundscapeStore.getState().soundConfigs[0].orchestrateMeta!;

describe('DAW clip edits on an orchestrated track', () => {
  beforeEach(() => {
    useSoundscapeStore.setState({ soundConfigs: configs });
    useAudioControlsStore.setState({
      _soundConfigs: configs,
      _generatedSounds: [{ id: 's1', prompt_index: 0 }],
      soundTimestamps: { s1: [0, 5, 10] },
      iterationLinks: {},
      iterationTrims: {},
    });
  });

  it('deleting a clip removes its slot from the orchestration plan', () => {
    useAudioControlsStore.getState().handleRemoveTimestamp('s1', 2);
    expect(useAudioControlsStore.getState().soundTimestamps.s1).toEqual([0, 5]);
    expect(plan().trigger.expression).toEqual(['0', 'after(clara#1)']);
    expect(plan().variants).toEqual([1, 2]);
  });

  it('inserting a clip adds a hand-placed slot to the plan', () => {
    useAudioControlsStore.getState().remapIterationLinksForInsert('s1', 1, { trim: { start: 0, end: 1 }, variantIndex: 2 });
    expect(plan().trigger.expression).toEqual(['0', '', 'after(clara#1)', 'after(clara#3)']);
    expect(plan().variants).toEqual([1, 3, 2, 3]);
  });

  it('a duplicate without a trim takes the source variant read before the insert', () => {
    const variant = readClipVariantIndex('s1', 2); // plan variant 3 → index 2
    useAudioControlsStore.getState().remapIterationLinksForInsert('s1', 0, undefined, variant);
    expect(plan().variants).toEqual([3, 1, 2, 3]);
  });

  it('a background card plan is never edited (the bake pins backgrounds)', () => {
    const bg = [{ ...configs[0], category: 'background sound' }] as SoundGenerationConfig[];
    useSoundscapeStore.setState({ soundConfigs: bg });
    useAudioControlsStore.setState({ _soundConfigs: bg });
    useAudioControlsStore.getState().handleRemoveTimestamp('s1', 0);
    expect(plan().trigger.expression).toHaveLength(3);
  });
});
