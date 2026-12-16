import { describe, expect, it } from 'vitest';
import { testManifest, testMaterial, testObject } from '@/lib/model/manifest-test-fixtures';
import {
  hexToColorNumber,
  materialsById,
  neutralSurfaceIds,
  resolveMaterial,
  toSpeckleRenderMaterial,
} from '@/lib/model/render-material';

describe('hexToColorNumber', () => {
  it('reads #rrggbb as 0xRRGGBB, in either case', () => {
    expect(hexToColorNumber('#aabbcc')).toBe(0xaabbcc);
    expect(hexToColorNumber('#FF0000')).toBe(0xff0000);
    expect(hexToColorNumber('#000000')).toBe(0);
  });

  it('refuses anything that is not #rrggbb', () => {
    for (const bad of ['aabbcc', '#abc', '#aabbccdd', '#gg0000', '']) {
      expect(() => hexToColorNumber(bad)).toThrow();
    }
  });
});

describe('toSpeckleRenderMaterial', () => {
  it('sets every field the viewer reads, colours as numbers', () => {
    const glass = testMaterial('glass', { color: '#336699', emissive: '#010203', opacity: 0.3, roughness: 0.1, metalness: 0.2 });
    expect(toSpeckleRenderMaterial(glass)).toEqual({
      id: 'glass', diffuse: 0x336699, emissive: 0x010203, opacity: 0.3, roughness: 0.1, metalness: 0.2,
    });
  });
});

describe('resolveMaterial', () => {
  const wood = testMaterial('wood');
  const table = materialsById(testManifest([], [], [wood]));

  it('finds the material an object references', () => {
    expect(resolveMaterial(testObject('a', { material: 'wood' }), table)).toBe(wood);
  });

  it('gives null without a reference, or for one missing from the table', () => {
    expect(resolveMaterial(testObject('a'), table)).toBeNull();
    expect(resolveMaterial(testObject('a', { material: 'gone' }), table)).toBeNull();
  });
});

describe('neutralSurfaceIds', () => {
  const shown = (id: string) => id !== 'hidden';

  it('keeps the shown objects with a render material that no colour group paints', () => {
    const groups = [{ objectIds: ['assigned'] }, { objectIds: ['hovered'] }];
    expect(neutralSurfaceIds(['assigned', 'glass', 'hidden', 'hovered', 'wood'], groups, shown))
      .toEqual(['glass', 'wood']);
  });

  it('gives nothing when no object has a render material', () => {
    expect(neutralSurfaceIds([], [{ objectIds: ['a'] }], shown)).toEqual([]);
  });
});
