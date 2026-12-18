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
import { useAudioControlsStore, useSoundscapeStore } from '@/store';
import { applyLombardRaise, applyRecoveredOrchestrateResult } from './soundscapeStore';
import { apiService } from '@/services/api';
import type { SoundGenerationConfig } from '@/types';
import { LEVEL_DBA } from '@/utils/constants';

const card = (id: string, category: string, levelDbA?: number, isSpeech = false): SoundGenerationConfig =>
  ({
    config_id: id,
    prompt: id,
    display_name: id,
    category,
    ...(levelDbA !== undefined ? { level_dba: levelDbA } : {}),
    parentUsageOriginalIndex: 0,
    scenarioSource: {
      scenarioId: 'scn', foleyId: null, speechId: null, entryId: id, isSpeech, copyCount: 1, soundName: id,
      description: id, category, duration: '00:02', timestamps: ['00:01'], objectsInvolved: [], position: [],
      character: '', script: isSpeech ? 'Hi' : '', speechLines: isSpeech ? ['Hi'] : [],
    },
  }) as unknown as SoundGenerationConfig;

const entry = (id: string, spl: string) => ({
  id, spl, trigger: { type: 'absolute', expression: ['00:01'], delay: [0] }, variants: [1],
});

afterEach(() => {
  vi.restoreAllMocks();
  useAudioControlsStore.setState({ soundVolumes: {}, mutedSounds: new Set() });
  useSoundscapeStore.setState({ soundConfigs: [], generatedSounds: [], isReorchestrating: false, isOrchestrating: false });
});

describe('orchestrated levels', () => {
  it('reads "62 dB(A)" as dB(A) at 1 m and a legacy "-18 dBFS" as +98, each in its category band', () => {
    useSoundscapeStore.setState({
      soundConfigs: [card('talk', 'speech'), card('cup', 'sound_event'), card('loud', 'speech')],
      generatedSounds: [],
    });
    applyRecoveredOrchestrateResult(
      { playlist: [entry('talk', '62 dB(A)'), entry('cup', '-18 dBFS'), entry('loud', '120 dB(A)')] }, 'scn',
    );
    const levels = useSoundscapeStore.getState().soundConfigs.map((c) => c.level_dba);
    expect(levels).toEqual([62, 80, LEVEL_DBA.CLAMP.speech[1]]);
  });

  it('sends each foley card its current level when re-orchestrating, so a re-run keeps it', async () => {
    useSoundscapeStore.setState({
      soundConfigs: [card('cup', 'sound_event', 71), card('hum', 'background sound', 38), card('talk', 'speech', 66, true)],
      generatedSounds: [],
    });
    const enqueue = vi.spyOn(apiService, 'enqueueLlmJob').mockReturnValue(new Promise(() => {}));
    void useSoundscapeStore.getState().reorchestrateTimeline('scn');
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    const body = enqueue.mock.calls[0][1] as {
      foley_data: { sounds: { id: string; levelDbA?: number }[] };
      speech_data: { speeches: { id: string; levelDbA?: number }[] };
    };
    expect(body.foley_data.sounds.map((s) => [s.id, s.levelDbA])).toEqual([['cup', 71], ['hum', 38]]);
    // Speech takes its level from its delivery style (backend), not from the card.
    expect(body.speech_data.speeches[0].levelDbA).toBeUndefined();
  });
});

describe('Lombard raise after orchestration', () => {
  // A talker at the origin, a positioned bed 1 m away at 65 dB(A): L_bg = 65 → raise 0.5 × (65 − 45) = 10 dB.
  const setup = () => {
    const bed = { ...card('hum', 'background sound', 65), global_playback: false } as SoundGenerationConfig;
    const other = { ...card('far', 'background sound', 80), parentUsageOriginalIndex: 1 } as SoundGenerationConfig;
    useSoundscapeStore.setState({
      soundConfigs: [card('talk', 'speech', 60, true), card('hush', 'speech', 45, true), bed, other],
      generatedSounds: [
        { id: 'talk_0', prompt_index: 0, copy_index: 0, level_dba: 60, position: [0, 0, 1.5] },
        { id: 'hush_0', prompt_index: 1, copy_index: 0, level_dba: 45, position: [0, 0, 1.5] },
        { id: 'hum_0', prompt_index: 2, copy_index: 0, level_dba: 65, position: [1, 0, 1.5] },
        { id: 'far_0', prompt_index: 3, copy_index: 0, level_dba: 80, position: [0, 0, 1.5] },
      ],
    } as never);
  };
  const levels = () => useSoundscapeStore.getState().soundConfigs.map((c) => c.level_dba);
  const efforts = new Map([['scn::talk', 'normal'], ['scn::hush', 'whisper']]);

  it('raises normal talk over the background of its scene, not a whisper', () => {
    setup();
    applyLombardRaise(efforts);
    expect(levels()).toEqual([70, 45, 65, 80]);
    const events = useSoundscapeStore.getState().generatedSounds as { id: string; level_dba: number }[];
    expect(events.find((e) => e.id === 'talk_0')?.level_dba).toBe(70);
  });

  it('leaves a talker whose fader the user moved, and ignores a muted bed', () => {
    setup();
    useAudioControlsStore.setState({ soundVolumes: { talk_0: 58 } });
    applyLombardRaise(efforts);
    expect(levels()[0]).toBe(60);
    setup();
    useAudioControlsStore.setState({ soundVolumes: {}, mutedSounds: new Set(['hum_0']) });
    applyLombardRaise(efforts);
    expect(levels()[0]).toBe(60);
  });

  it('raises only the speech the orchestrator just levelled (never twice)', () => {
    setup();
    applyLombardRaise(new Map());
    expect(levels()[0]).toBe(60);
  });
});
