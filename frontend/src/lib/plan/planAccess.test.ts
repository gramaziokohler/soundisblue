import { describe, expect, it } from 'vitest';
import { generationsLeft, modelForPlan, planAccess, sceneStartBlock, sceneStartBlockText } from '@/lib/plan/planAccess';
import type { Me } from '@/types';
import { AUDIO_MODEL_ELEVENLABS, PLAN, generationsLeftLabel } from '@/utils/constants';

const me = (over: Partial<Me> = {}): Me => ({
  email: 'a@example.com',
  user_id: 'u1',
  display_name: null,
  plan: 'free',
  status: 'active',
  is_admin: false,
  auth_mode: 'clerk',
  terms_accepted: true,
  generations: { used: 1, limit: 3, running: false },
  ...over,
});

describe('planAccess', () => {
  it('gives everything outside Clerk mode, whatever the plan says', () => {
    for (const mode of ['cloudflare', 'dev'] as const) {
      const access = planAccess(mode, me());
      expect(access).toMatchObject({ isFree: false, canImport: true, canSimulate: true, canUseMemberTools: true });
      expect(access.generations).toBeNull();
    }
  });

  it('gives everything to a member', () => {
    const access = planAccess('clerk', me({ plan: 'member', generations: null }));
    expect(access.isFree).toBe(false);
    expect(access.canImport && access.canSimulate && access.canUseMemberTools).toBe(true);
  });

  it('gives everything without an account (share view, before the gate opens)', () => {
    expect(planAccess('clerk', null).isFree).toBe(false);
    expect(planAccess(null, null).canImport).toBe(true);
  });

  it('locks the members features of a free account and keeps its count', () => {
    const access = planAccess('clerk', me());
    expect(access).toMatchObject({ isFree: true, canImport: false, canSimulate: false, canUseMemberTools: false });
    expect(access.generations).toEqual({ used: 1, limit: 3, running: false });
  });

  it('reads a missing count as unknown, not as zero left', () => {
    const access = planAccess('clerk', me({ generations: undefined }));
    expect(access.generations).toBeNull();
    expect(sceneStartBlock(access)).toBeNull();
  });
});

describe('generations left and the scene start', () => {
  it('labels what is left', () => {
    const g = { used: 1, limit: 3, running: false };
    expect(generationsLeftLabel(generationsLeft(g), g.limit)).toBe('2 of 3 generations left');
    expect(generationsLeftLabel(1, 1)).toBe('1 of 1 generation left');
  });

  it('never counts below zero (granted generations taken back)', () => {
    expect(generationsLeft({ used: 5, limit: 3, running: false })).toBe(0);
  });

  it('allows a start while generations are left and none runs', () => {
    expect(sceneStartBlock(planAccess('clerk', me()))).toBeNull();
  });

  it('blocks a start at zero, before checking a running one', () => {
    const access = planAccess('clerk', me({ generations: { used: 3, limit: 3, running: true } }));
    expect(sceneStartBlock(access)).toBe('no_generations');
  });

  it('blocks a second start while one runs', () => {
    const access = planAccess('clerk', me({ generations: { used: 1, limit: 3, running: true } }));
    expect(sceneStartBlock(access)).toBe('running');
  });

  it('says why the start is disabled', () => {
    expect(sceneStartBlockText('no_generations')).toBe(PLAN.NO_GENERATIONS_LEFT);
    expect(sceneStartBlockText('running')).toBe(PLAN.RUNNING);
    expect(sceneStartBlockText(null)).toBeNull();
  });

  it('never blocks a member', () => {
    const access = planAccess('clerk', me({ plan: 'member', generations: { used: 9, limit: 3, running: true } }));
    expect(sceneStartBlock(access)).toBeNull();
  });
});

describe('modelForPlan', () => {
  it('keeps the chosen model of a member', () => {
    expect(modelForPlan(planAccess('dev', null), 'audioModel', AUDIO_MODEL_ELEVENLABS)).toBe(AUDIO_MODEL_ELEVENLABS);
  });

  it('fixes a free account to the default, also when a saved scene names another', () => {
    const access = planAccess('clerk', me());
    expect(modelForPlan(access, 'audioModel', AUDIO_MODEL_ELEVENLABS)).toBe(PLAN.FREE_MODELS.audioModel);
    expect(modelForPlan(access, 'llmModel', 'gemini-3.1-pro-preview')).toBe(PLAN.FREE_MODELS.llmModel);
    expect(modelForPlan(access, 'ttsModel', 'other-tts')).toBe(PLAN.FREE_MODELS.ttsModel);
  });
});
