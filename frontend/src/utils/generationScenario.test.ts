import { describe, expect, it } from 'vitest';
import { groupByScenario, scenarioIdOfBatch, scenarioIdOfSound, type UsageCardLike } from '@/utils/generationScenario';
import type { SoundGenerationConfig } from '@/types';
import type { ScenarioSource } from '@/types/analysis';

type Card = Pick<SoundGenerationConfig, 'parentUsageOriginalIndex' | 'scenarioSource'>;

const source = (scenarioId: string, extra: Partial<ScenarioSource> = {}): ScenarioSource => ({
  scenarioId,
  foleyId: 'f1',
  speechId: null,
  entryId: 'e1',
  isSpeech: false,
  copyCount: 1,
  soundName: 'door',
  description: '',
  category: '',
  duration: '',
  timestamps: [],
  objectsInvolved: [],
  position: [],
  character: '',
  script: '',
  speechLines: [],
  ...extra,
});

const scenario = (scenarioId: string | null): UsageCardLike => ({ type: 'scenario', scenarioId });

describe('scenarioIdOfSound', () => {
  it('first generation: a foley card written by the scenario', () => {
    const usage = [scenario('sc-1')];
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: 0, scenarioSource: source('sc-1') }, usage)).toBe('sc-1');
  });

  it('speech lines of the scenario', () => {
    const card: Card = { parentUsageOriginalIndex: 0, scenarioSource: source('sc-1', { isSpeech: true, speechId: 's1' }) };
    expect(scenarioIdOfSound(card, [scenario('sc-1')])).toBe('sc-1');
  });

  it('re-generation of a single card or a variant: the same card, the same scenario', () => {
    const card: Card = { parentUsageOriginalIndex: 1, scenarioSource: source('sc-2') };
    const usage = [{ type: 'freeform' }, scenario('sc-2')];
    expect(scenarioIdOfSound(card, usage)).toBe('sc-2');
    expect(scenarioIdOfSound(card, usage)).toBe(scenarioIdOfSound(card, usage));
  });

  it('crowd bed: a foley entry added to the scenario, linked like any other', () => {
    const bed: Card = { parentUsageOriginalIndex: 0, scenarioSource: source('sc-1', { entryId: 'crowd-bed' }) };
    expect(scenarioIdOfSound(bed, [scenario('sc-1')])).toBe('sc-1');
  });

  it('duplicated scene: the copy names the duplicate scenario', () => {
    const usage = [scenario('sc-1'), undefined, scenario('sc-1-copy')];
    const copy: Card = { parentUsageOriginalIndex: 2, scenarioSource: source('sc-1-copy') };
    expect(scenarioIdOfSound(copy, usage)).toBe('sc-1-copy');
  });

  it('a card moved to another scene belongs to that scene', () => {
    const usage = [scenario('sc-1'), scenario('sc-2')];
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: 1, scenarioSource: source('sc-1') }, usage)).toBe('sc-2');
  });

  it('a card added by hand inside a scene (scene edit, "+"): the scene scenario', () => {
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: 0 }, [scenario('sc-1')])).toBe('sc-1');
  });

  it('after a refresh or a reopened project: the restored ids, even before the scenario card is back', () => {
    // Restored cards keep scenarioSource; the restored scenario card keeps scenarioId.
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: 0, scenarioSource: source('sc-1') }, [])).toBe('sc-1');
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: 0 }, [scenario('sc-1')])).toBe('sc-1');
  });

  it('a scenario not saved yet falls back to the card, then to none', () => {
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: 0, scenarioSource: source('sc-1') }, [scenario(null)])).toBe('sc-1');
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: 0, scenarioSource: source('') }, [scenario('')])).toBeNull();
  });

  it('no scenario: a standalone card, a text prompt card, an audio context card', () => {
    expect(scenarioIdOfSound({}, [scenario('sc-1')])).toBeNull();
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: 0 }, [{ type: 'text', scenarioId: null }])).toBeNull();
    expect(scenarioIdOfSound({ parentUsageOriginalIndex: -1 }, [scenario('sc-1')])).toBeNull();
  });
});

describe('scenarioIdOfBatch and groupByScenario', () => {
  const usage = [scenario('sc-1'), scenario('sc-2')];
  const cards: Card[] = [
    { parentUsageOriginalIndex: 0, scenarioSource: source('sc-1') },
    { parentUsageOriginalIndex: 1, scenarioSource: source('sc-2') },
    { parentUsageOriginalIndex: 0, scenarioSource: source('sc-1') },
    {},
  ];

  it('a re-run of one scene names it', () => {
    expect(scenarioIdOfBatch([cards[0], cards[2]], usage)).toBe('sc-1');
  });

  it('a batch across scenes, or with a standalone card, names none', () => {
    expect(scenarioIdOfBatch(cards.slice(0, 2), usage)).toBeNull();
    expect(scenarioIdOfBatch([cards[0], cards[3]], usage)).toBeNull();
    expect(scenarioIdOfBatch([], usage)).toBeNull();
  });

  it('splits a batch into one request per scenario, in order', () => {
    expect(groupByScenario([0, 1, 2, 3], cards, usage)).toEqual([[0, 2], [1], [3]]);
    expect(groupByScenario([2, 9], cards, usage)).toEqual([[2]]);
  });
});
