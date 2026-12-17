import { describe, expect, it } from 'vitest';
import {
  applyDraftOptions,
  clearGuestDraft,
  draftOf,
  readGuestDraft,
  saveGuestDraft,
} from '@/lib/auth/guestDraft';
import type { SceneWorkflowOptions } from '@/types/sceneWorkflow';
import { AUTH, SIMPLE_MODE } from '@/utils/constants';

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

  it('never keeps the picture, the models or the re-analysis flag', () => {
    const storage = new MemoryStorage();
    const options: SceneWorkflowOptions = {
      ...DEFAULTS,
      audioModel: 'other-audio',
      llmModel: 'other-llm',
      reanalyze: true,
      image: { name: 'room.png', dataUrl: 'data:image/png;base64,AAAA' },
    };

    saveGuestDraft(storage, draftOf('x', options));

    expect(storage.getItem(AUTH.GUEST_DRAFT_STORAGE_KEY)).not.toContain('AAAA');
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
          durationMs: -5,
          likeliness: 'high',
          soundDetail: 'enormous',
          liveliness: 'wild',
          speechLanguage: 42,
          spaceTypology: 'Chapel',
          unknown: true,
        },
      }),
    );

    const draft = readGuestDraft(storage);

    expect(draft?.prompt).toBe('hi');
    expect(applyDraftOptions(DEFAULTS, draft)).toEqual({ ...DEFAULTS, spaceTypology: 'Chapel' });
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
