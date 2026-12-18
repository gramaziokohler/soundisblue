import { describe, expect, it } from 'vitest';
import {
  applyDraftOptions,
  clearGuestDraft,
  createGuestDraftTaker,
  draftOf,
  readGuestDraft,
  saveGuestDraft,
} from '@/lib/auth/guestDraft';
import type { SceneWorkflowOptions } from '@/types/sceneWorkflow';
import { AUTH, SCENARIO_TIMELINE, SIMPLE_MODE } from '@/utils/constants';

class MemoryStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

const DEFAULTS: SceneWorkflowOptions = {
  includeSpeech: true,
  durationMs: 30_000,
  audioModel: 'audio-default',
  llmModel: 'llm-default',
  likeliness: 5,
  soundDetail: 'balanced',
  liveliness: 'normal',
  speechLanguage: '',
  image: null,
  scope: { objectIds: [], area: null },
  reanalyze: false,
  spaceTypology: '',
};

describe('guest draft', () => {
  it('keeps the prompt and the composer options through a save and a read', () => {
    const storage = new MemoryStorage();
    const options: SceneWorkflowOptions = {
      ...DEFAULTS,
      includeSpeech: false,
      durationMs: 60_000,
      liveliness: 'lively',
      soundDetail: 'detailed',
      speechLanguage: 'Swiss German',
    };

    saveGuestDraft(storage, draftOf('A quiet library on a rainy afternoon', options));
    const draft = readGuestDraft(storage);

    expect(draft?.prompt).toBe('A quiet library on a rainy afternoon');
    expect(applyDraftOptions(DEFAULTS, draft)).toEqual({
      ...DEFAULTS,
      includeSpeech: false,
      durationMs: 60_000,
      liveliness: 'lively',
      soundDetail: 'detailed',
      speechLanguage: 'Swiss German',
    });
  });

  it('never keeps the picture, its point of view, the scope, the models or the re-analysis flag', () => {
    const storage = new MemoryStorage();
    const options: SceneWorkflowOptions = {
      ...DEFAULTS,
      audioModel: 'other-audio',
      llmModel: 'other-llm',
      reanalyze: true,
      image: { name: 'room.png', dataUrl: 'data:image/png;base64,AAAA', viewpointListenerId: 'listener-1' },
      scope: { objectIds: ['obj-1', 'obj-2'], area: null },
    };

    saveGuestDraft(storage, draftOf('x', options));

    expect(storage.getItem(AUTH.GUEST_DRAFT_STORAGE_KEY)).not.toContain('AAAA');
    expect(storage.getItem(AUTH.GUEST_DRAFT_STORAGE_KEY)).not.toContain('listener-1');
    expect(storage.getItem(AUTH.GUEST_DRAFT_STORAGE_KEY)).not.toContain('obj-1');
    expect(applyDraftOptions(DEFAULTS, readGuestDraft(storage))).toEqual(DEFAULTS);
  });

  it('clears once taken', () => {
    const storage = new MemoryStorage();
    saveGuestDraft(storage, draftOf('hello', DEFAULTS));
    clearGuestDraft(storage);
    expect(readGuestDraft(storage)).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('has nothing to restore when nothing was typed', () => {
    expect(readGuestDraft(new MemoryStorage())).toBeNull();
    expect(applyDraftOptions(DEFAULTS, null)).toEqual(DEFAULTS);
  });

  it('ignores stored text that is not a draft', () => {
    for (const bad of ['not json', '[]', '"x"', '{"prompt":3}', 'null']) {
      const storage = new MemoryStorage();
      storage.setItem(AUTH.GUEST_DRAFT_STORAGE_KEY, bad);
      expect(readGuestDraft(storage)).toBeNull();
    }
  });

  it('drops options of the wrong type or outside the allowed values', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      AUTH.GUEST_DRAFT_STORAGE_KEY,
      JSON.stringify({
        prompt: 'hi',
        options: {
          includeSpeech: 'yes',
          durationMs: 'long',
          likeliness: 'high',
          soundDetail: 'enormous',
          liveliness: 'wild',
          speechLanguage: 42,
          unknown: true,
        },
      }),
    );

    const draft = readGuestDraft(storage);

    expect(draft?.prompt).toBe('hi');
    expect(applyDraftOptions(DEFAULTS, draft)).toEqual(DEFAULTS);
  });

  it('clamps numbers to what the composer controls accept', () => {
    const read = (options: Record<string, unknown>) => {
      const storage = new MemoryStorage();
      storage.setItem(AUTH.GUEST_DRAFT_STORAGE_KEY, JSON.stringify({ prompt: '', options }));
      return applyDraftOptions(DEFAULTS, readGuestDraft(storage));
    };
    const minMs = SCENARIO_TIMELINE.MIN_SECONDS * 1000;
    const maxMs = SCENARIO_TIMELINE.MAX_SECONDS * 1000;

    expect(read({ durationMs: -5 }).durationMs).toBe(minMs);
    expect(read({ durationMs: 1 }).durationMs).toBe(minMs);
    expect(read({ durationMs: 10 ** 9 }).durationMs).toBe(maxMs);
    expect(read({ durationMs: 60_000 }).durationMs).toBe(60_000);
    expect(read({ likeliness: 0 }).likeliness).toBe(SIMPLE_MODE.SCENARIO_LIKELINESS_MIN);
    expect(read({ likeliness: 99 }).likeliness).toBe(SIMPLE_MODE.SCENARIO_LIKELINESS_MAX);
    expect(read({ likeliness: 4.6 }).likeliness).toBe(5);
    expect(read({ durationMs: Number.NaN }).durationMs).toBe(DEFAULTS.durationMs);
  });

  it('keeps the speech language as short text, and never the space typology', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      AUTH.GUEST_DRAFT_STORAGE_KEY,
      JSON.stringify({
        prompt: '',
        options: { speechLanguage: `  ${'x'.repeat(AUTH.GUEST_DRAFT_MAX_TEXT_CHARS + 40)}`, spaceTypology: 'Chapel' },
      }),
    );
    const restored = applyDraftOptions(DEFAULTS, readGuestDraft(storage));
    expect(restored.speechLanguage).toHaveLength(AUTH.GUEST_DRAFT_MAX_TEXT_CHARS);
    expect(restored.spaceTypology).toBe('');
  });

  it('cuts a stored prompt to what the composer accepts', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      AUTH.GUEST_DRAFT_STORAGE_KEY,
      JSON.stringify({ prompt: 'a'.repeat(SIMPLE_MODE.COMPOSER_MAX_PROMPT + 50), options: {} }),
    );
    expect(readGuestDraft(storage)?.prompt).toHaveLength(SIMPLE_MODE.COMPOSER_MAX_PROMPT);
  });

  it('survives a browser that refuses storage', () => {
    const refusing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(() => saveGuestDraft(refusing, draftOf('x', DEFAULTS))).not.toThrow();
    expect(readGuestDraft(refusing)).toBeNull();
    expect(() => clearGuestDraft(refusing)).not.toThrow();
  });
});

describe('taking the draft once per page load', () => {
  it('gives it to the first caller only, and removes it from the storage', () => {
    const storage = new MemoryStorage();
    saveGuestDraft(storage, draftOf('A quiet library', DEFAULTS));
    const take = createGuestDraftTaker(() => storage);

    expect(take()?.prompt).toBe('A quiet library');
    expect(storage.items.size).toBe(0);
    // A second composer of the same commit, or React strict mode's second pass:
    expect(take()).toBeNull();
    expect(take()).toBeNull();
  });

  it('is spent by the first call even when there was nothing to restore', () => {
    const storage = new MemoryStorage();
    const take = createGuestDraftTaker(() => storage);
    expect(take()).toBeNull();
    saveGuestDraft(storage, draftOf('typed after', DEFAULTS));
    expect(take()).toBeNull();
  });

  it('starts again on a new page load', () => {
    const storage = new MemoryStorage();
    saveGuestDraft(storage, draftOf('again', DEFAULTS));
    expect(createGuestDraftTaker(() => storage)()?.prompt).toBe('again');
    saveGuestDraft(storage, draftOf('again', DEFAULTS));
    expect(createGuestDraftTaker(() => storage)()?.prompt).toBe('again');
  });
});
