/** Content rules of the doc entries (one per simulation type) and of the help cards built from them. */

import { describe, expect, it } from 'vitest';
import type { AcousticSimulationMode } from '@/types/acoustics';
import { DOC_ENTRIES, docHelp, docParamId, findDocBySlug } from './index';
import { docParamDefaults } from './defaults';

const MODES: AcousticSimulationMode[] = ['resonance', 'pyroomacoustics', 'pffdtd', 'hybrid', 'import-irs'];
const SUMMARY_MAX_CHARS = 90;
const EM_DASH = String.fromCharCode(0x2014);

const allIds = DOC_ENTRIES.flatMap((e) => [e.id, ...e.params.map((p) => docParamId(e, p.key))]);

describe('doc entries', () => {
  it('have unique ids and slugs', () => {
    expect(new Set(allIds).size).toBe(allIds.length);
    const slugs = DOC_ENTRIES.map((e) => e.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('cover every simulation mode exactly once', () => {
    expect(DOC_ENTRIES.map((e) => e.mode).sort()).toEqual([...MODES].sort());
  });

  it('keep every summary within the card limit', () => {
    for (const entry of DOC_ENTRIES) {
      expect(entry.summary.length, entry.id).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
      for (const param of entry.params) {
        expect(param.summary.length, docParamId(entry, param.key)).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
      }
    }
  });

  it('have unique parameter keys within an entry', () => {
    for (const entry of DOC_ENTRIES) {
      const keys = entry.params.map((p) => p.key);
      expect(new Set(keys).size, entry.id).toBe(keys.length);
    }
  });

  it('write no em dashes', () => {
    const texts = DOC_ENTRIES.flatMap((e) => [
      e.title, e.summary, e.lead, e.useFor, e.notFor, ...(e.body ?? []),
      ...e.params.flatMap((p) => [p.label, p.summary, p.body ?? '']),
    ]);
    for (const text of texts) expect(text).not.toContain(EM_DASH);
  });

  it('keep each body to three paragraphs at most', () => {
    for (const entry of DOC_ENTRIES) expect((entry.body ?? []).length, entry.id).toBeLessThanOrEqual(3);
  });
});

describe('help ids used in the app', () => {
  it('resolve to an entry', () => {
    // AVAILABLE_TYPES in AcousticsSection.tsx
    for (const id of ['simulation.shoebox', 'simulation.ray-tracing', 'simulation.wave', 'simulation.hybrid', 'simulation.import-irs']) {
      expect(docHelp(id), id).toBeDefined();
    }
  });
});

describe('findDocBySlug', () => {
  it('finds an entry by its slug and nothing for an unknown one', () => {
    expect(findDocBySlug('ray-tracing')?.mode).toBe('pyroomacoustics');
    expect(findDocBySlug('nope')).toBeUndefined();
  });
});

describe('docHelp', () => {
  it('maps an entry to a help card linking to its page', () => {
    const entry = DOC_ENTRIES.find((e) => e.id === 'simulation.ray-tracing');
    expect(docHelp('simulation.ray-tracing')).toEqual({
      title: entry?.title,
      summary: entry?.summary,
      loopSrc: entry?.loop,
      posterSrc: entry?.poster,
      href: '/docs/ray-tracing',
    });
  });

  it('maps a parameter to a help card linking to its anchor', () => {
    const help = docHelp('simulation.ray-tracing.n_rays');
    expect(help?.title).toBe('Rays');
    expect(help?.href).toBe('/docs/ray-tracing#n_rays');
  });

  it('omits the link when asked (the share view has no docs)', () => {
    expect(docHelp('simulation.wave.fmax', { link: false })?.href).toBeUndefined();
    expect(docHelp('simulation.wave', { link: false })?.href).toBeUndefined();
  });

  it('returns nothing for an unknown id', () => {
    expect(docHelp('simulation.nope')).toBeUndefined();
    expect(docHelp('simulation.wave.nope')).toBeUndefined();
  });
});

describe('docParamDefaults', () => {
  it('only holds ids of parameters that exist', () => {
    const ids = new Set(allIds);
    for (const id of Object.keys(docParamDefaults)) expect(ids.has(id), id).toBe(true);
  });

  it('reads the defaults of the app', () => {
    expect(docParamDefaults['simulation.ray-tracing.max_order']).toBe('2');
    expect(docParamDefaults['simulation.wave.fmax']).toBe('500');
    expect(docParamDefaults['simulation.wave.precision']).toBe('Double');
  });
});
