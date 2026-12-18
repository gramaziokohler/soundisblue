import { afterEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
// Minimal in-memory localStorage, installed before the stores are created (vitest runs in Node).
vi.hoisted(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
  });
});
import { useSoundscapeStore } from '@/store';
import { apiService } from '@/services/api';
import type { SoundGenerationConfig } from '@/types';

const card = (id: string, scenarioId: string): SoundGenerationConfig =>
  ({
    config_id: id,
    prompt: id,
    display_name: id,
    parentUsageOriginalIndex: 0,
    scenarioSource: {
      scenarioId, foleyId: null, speechId: null, entryId: id, isSpeech: false, copyCount: 1, soundName: id, description: id,
      category: 'sound_event', duration: '00:02', timestamps: [], objectsInvolved: [], position: [], character: '', script: '',
      speechLines: [],
    },
  }) as unknown as SoundGenerationConfig;

afterEach(() => {
  vi.restoreAllMocks();
  useSoundscapeStore.setState({ soundConfigs: [], isReorchestrating: false, isOrchestrating: false });
});

describe('reorchestrateTimeline', () => {
  it('re-orchestrates every scenario it is given (one per zone of a split scene), in parallel', async () => {
    useSoundscapeStore.setState({
      soundConfigs: [card('a', 'scn-a'), card('b', 'scn-b'), card('c', 'scn-other')],
      generatedSounds: [],
    });
    // The orchestrate jobs never answer: the test looks at what was sent.
    const enqueue = vi.spyOn(apiService, 'enqueueLlmJob').mockReturnValue(new Promise(() => {}));
    void useSoundscapeStore.getState().reorchestrateTimeline(['scn-a', 'scn-b']);
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledTimes(2));
    const sent = enqueue.mock.calls.map(([, body]) => (body as { scenario_id: string }).scenario_id).sort();
    expect(sent).toEqual(['scn-a', 'scn-b']);
  });

  it('a single id still re-orchestrates that scenario only', async () => {
    useSoundscapeStore.setState({ soundConfigs: [card('a', 'scn-a'), card('b', 'scn-b')], generatedSounds: [] });
    const enqueue = vi.spyOn(apiService, 'enqueueLlmJob').mockReturnValue(new Promise(() => {}));
    void useSoundscapeStore.getState().reorchestrateTimeline('scn-b');
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect((enqueue.mock.calls[0][1] as { scenario_id: string }).scenario_id).toBe('scn-b');
  });
});
