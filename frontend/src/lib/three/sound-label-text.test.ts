import { describe, expect, it } from 'vitest';
import { formatSoundLabelText, shortSoundName } from '@/lib/three/sound-label-text';

describe('shortSoundName', () => {
  it('keeps a short name as is', () => {
    expect(shortSoundName('crowd murmur')).toBe('crowd murmur');
  });

  it('cuts after three words with a single ellipsis character', () => {
    expect(shortSoundName('sitting in fabric rustle loudly')).toBe('sitting in fabric\u2026');
    expect(shortSoundName('footsteps descending spiral staircase')).not.toContain('...');
  });

  it('collapses extra white space', () => {
    expect(shortSoundName('  door   slam ')).toBe('door slam');
  });
});

describe('formatSoundLabelText', () => {
  it('shows nothing extra for the first or only sphere', () => {
    expect(formatSoundLabelText('crowd murmur')).toBe('crowd murmur');
    expect(formatSoundLabelText('crowd murmur', 1)).toBe('crowd murmur');
  });

  it('numbers the later spheres plainly, never with the internal position id', () => {
    expect(formatSoundLabelText('crowd murmur', 2)).toBe('crowd murmur 2');
    expect(formatSoundLabelText('crowd murmur', 3)).toBe('crowd murmur 3');
    expect(formatSoundLabelText('sitting in fabric rustle loudly', 2)).toBe('sitting in fabric\u2026 2');
    expect(formatSoundLabelText('a b c d', 2)).not.toMatch(/pos\d/);
  });
});
