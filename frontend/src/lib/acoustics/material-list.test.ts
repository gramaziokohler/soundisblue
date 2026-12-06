import { describe, expect, it } from 'vitest';
import {
  bandShortLabel,
  categoryChipLabel,
  filterMaterials,
  listCategories,
  materialBands,
  sparklinePath,
  stepHighlight,
} from './material-list';

const MATERIALS = [
  { name: 'Brickwork', category: 'Massive constructions' },
  { name: 'Carpet cotton', category: 'Floor coverings' },
  { name: 'Carpet tufted', category: 'Floor coverings' },
  { name: 'Mine', category: 'Custom' },
  { name: 'No category' },
];

describe('listCategories', () => {
  it('lists each category once, in first-seen order, skipping materials without one', () => {
    expect(listCategories(MATERIALS)).toEqual(['Massive constructions', 'Floor coverings', 'Custom']);
  });
});

describe('filterMaterials', () => {
  it('returns everything for an empty query and no category', () => {
    expect(filterMaterials(MATERIALS, '  ', null)).toHaveLength(MATERIALS.length);
  });

  it('matches the name case-insensitively', () => {
    expect(filterMaterials(MATERIALS, 'CARPET', null).map((m) => m.name)).toEqual(['Carpet cotton', 'Carpet tufted']);
  });

  it('keeps only the chosen category', () => {
    expect(filterMaterials(MATERIALS, '', 'Floor coverings')).toHaveLength(2);
  });

  it('combines search and category', () => {
    expect(filterMaterials(MATERIALS, 'tufted', 'Floor coverings').map((m) => m.name)).toEqual(['Carpet tufted']);
    expect(filterMaterials(MATERIALS, 'tufted', 'Custom')).toEqual([]);
  });
});

describe('categoryChipLabel', () => {
  it('drops the bracketed qualifier', () => {
    expect(categoryChipLabel('Seating (2 seats per m2)')).toBe('Seating');
    expect(categoryChipLabel('Audience (unless not specified explicitly, 2 persons per m2)')).toBe('Audience');
  });

  it('keeps a plain name', () => {
    expect(categoryChipLabel('Floor coverings')).toBe('Floor coverings');
  });
});

describe('materialBands', () => {
  it('uses the centre frequencies when they match the coefficients', () => {
    expect(materialBands([0.1, 0.2], [250, 500])).toEqual([250, 500]);
  });

  it('reads six coefficients without frequencies as the first six octave bands', () => {
    expect(materialBands([0, 0, 0, 0, 0, 0], undefined)).toEqual([125, 250, 500, 1000, 2000, 4000]);
  });

  it('ignores frequencies of another length', () => {
    expect(materialBands([0.1, 0.2, 0.3], [125, 250])).toEqual([125, 250, 500]);
  });
});

describe('bandShortLabel', () => {
  it('writes thousands as k', () => {
    expect([125, 250, 500, 1000, 2000, 4000, 8000].map(bandShortLabel)).toEqual(['125', '250', '500', '1k', '2k', '4k', '8k']);
  });
});

describe('sparklinePath', () => {
  it('puts 0 at the bottom and 1 at the top, bands evenly across', () => {
    expect(sparklinePath([0, 1], 52, 22, 2)).toBe('M2.0 20.0L50.0 2.0');
  });

  it('draws a single value as a flat line across the box', () => {
    expect(sparklinePath([0.5], 52, 22, 2)).toBe('M2.0 11.0L50.0 11.0');
  });

  it('clamps values outside 0..1', () => {
    expect(sparklinePath([-1, 2], 52, 22, 2)).toBe('M2.0 20.0L50.0 2.0');
  });

  it('is empty without coefficients', () => {
    expect(sparklinePath([], 52, 22, 2)).toBe('');
  });
});

describe('stepHighlight', () => {
  const ids = ['a', 'b', 'c'];

  it('moves down and up', () => {
    expect(stepHighlight(ids, 'a', 1)).toBe('b');
    expect(stepHighlight(ids, 'c', -1)).toBe('b');
  });

  it('stops at both ends', () => {
    expect(stepHighlight(ids, 'c', 1)).toBe('c');
    expect(stepHighlight(ids, 'a', -1)).toBe('a');
  });

  it('starts at the first or last entry when nothing is highlighted', () => {
    expect(stepHighlight(ids, null, 1)).toBe('a');
    expect(stepHighlight(ids, 'gone', -1)).toBe('c');
  });

  it('has no highlight in an empty list', () => {
    expect(stepHighlight([], 'a', 1)).toBeNull();
  });
});
