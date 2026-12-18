import { describe, expect, it } from 'vitest';
import { captureGenerationSignature, isGenerationDirty } from './generationSignature';

const scenario = (over: Record<string, unknown> = {}) => ({
  type: 'scenario',
  userContext: 'coffee break',
  peopleCount: null,
  likeliness: 5,
  timelineDurationMs: 60000,
  useAnalysisResult: true,
  ...over,
});

describe('scenario generation signature', () => {
  it('is clean right after the capture', () => {
    const card = scenario({ sceneScope: { objectIds: ['a'], area: null } });
    expect(isGenerationDirty({ ...card, ...captureGenerationSignature(card) })).toBe(false);
  });

  it('marks the scene dirty when its scope changes', () => {
    const card = scenario({ sceneScope: { objectIds: ['a'], area: null } });
    const generated = { ...card, ...captureGenerationSignature(card) };
    expect(isGenerationDirty({ ...generated, sceneScope: { objectIds: ['a', 'b'], area: null } })).toBe(true);
    expect(isGenerationDirty({ ...generated, sceneScope: undefined })).toBe(true);
  });

  it('marks the scene dirty when the photo viewpoint changes', () => {
    const card = scenario({ viewpointListenerId: 'r1' });
    const generated = { ...card, ...captureGenerationSignature(card) };
    expect(isGenerationDirty({ ...generated, viewpointListenerId: 'r2' })).toBe(true);
  });

  it('keeps a scene saved before scopes existed clean', () => {
    const card = scenario();
    const oldSignature = JSON.stringify({
      likeliness: 5, peopleCount: null, timelineDurationMs: 60000, useAnalysisResult: true, userContext: 'coffee break',
    });
    expect(isGenerationDirty({ ...card, generatedSignature: oldSignature })).toBe(false);
  });
});
