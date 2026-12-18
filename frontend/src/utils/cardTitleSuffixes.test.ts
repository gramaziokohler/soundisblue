import { describe, expect, it } from 'vitest';
import { repeatedTitleSuffixes } from './cardTitleSuffixes';

describe('repeatedTitleSuffixes', () => {
  it('leaves titles used once alone', () => {
    expect(repeatedTitleSuffixes([{ name: 'rain' }, { name: 'crowd murmur', hint: 'Bar' }])).toEqual(['', '']);
  });

  it('adds the linked object or zone name to a repeated title', () => {
    const suffixes = repeatedTitleSuffixes([
      { name: 'crowd murmur', hint: 'Table 3' },
      { name: 'crowd murmur', hint: 'Bar' },
      { name: 'rain' },
    ]);
    expect(suffixes).toEqual([' · Table 3', ' · Bar', '']);
  });

  it('numbers repeated titles that have no hint', () => {
    expect(repeatedTitleSuffixes([{ name: 'crowd murmur' }, { name: 'crowd murmur' }, { name: 'crowd murmur' }]))
      .toEqual(['', ' 2', ' 3']);
  });

  it('numbers the cards whose hints collide, and keeps a unique hint', () => {
    const suffixes = repeatedTitleSuffixes([
      { name: 'crowd murmur', hint: 'Bar' },
      { name: 'crowd murmur', hint: 'Bar' },
      { name: 'crowd murmur', hint: 'Lounge' },
    ]);
    expect(suffixes).toEqual(['', ' 2', ' · Lounge']);
  });

  it('matches titles ignoring case and surrounding spaces, and never suffixes an empty name', () => {
    expect(repeatedTitleSuffixes([{ name: 'Rain ', hint: 'A' }, { name: 'rain', hint: 'B' }, { name: '' }, { name: '' }]))
      .toEqual([' · A', ' · B', '', '']);
  });
});
