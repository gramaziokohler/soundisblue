import { describe, expect, it } from 'vitest';
import type { ModelWarning } from '@/types';
import { groupWarningObjects, summarizeWarnings } from './import-warnings';
import { testLayer } from './manifest-test-fixtures';

const warning = (code: string, sourceType: string | null, layer: string | null, name: string | null = 'Wall'): ModelWarning => ({
  code, object_id: null, name, layer, source_type: sourceType,
});
const warnings = [
  warning('empty_mesh', 'Mesh', 'l2'),
  warning('no_render_mesh', 'Brep', 'l1', 'A'),
  warning('no_render_mesh', 'Brep', 'l2', 'B'),
  warning('no_render_mesh', 'Extrusion', 'l1', ''),
  warning('not_meshable', 'Brep', 'l1', 'C'),
];

describe('import warnings', () => {
  it('are one line per problem and type, the most frequent first', () => {
    const summary = summarizeWarnings(warnings);
    expect(summary.map((s) => [s.code, s.sourceType, s.count])).toEqual([
      ['no_render_mesh', 'Brep', 2], ['empty_mesh', 'Mesh', 1], ['no_render_mesh', 'Extrusion', 1], ['not_meshable', 'Brep', 1],
    ]);
    expect(summary[0].title).toBe('No render mesh');
    expect(summary[0].remedy).toContain('Shaded');
  });

  it('take the remedies of the import, and survive a code this app does not know', () => {
    const sent = [{ code: 'new_code', source_type: null, count: 1, remedy: 'Do this.' }];
    expect(summarizeWarnings([warning('new_code', null, null)], sent)).toMatchObject([{ title: 'new code', remedy: 'Do this.' }]);
    expect(summarizeWarnings([warning('new_code', null, null)])).toMatchObject([{ remedy: null }]);
  });

  it('list the objects by layer path, then type', () => {
    const layers = [testLayer('l1', { path: 'Hall/Walls' }), testLayer('l2', { path: 'Hall/Ceiling' })];
    const groups = groupWarningObjects([...warnings, warning('empty_mesh', null, null, null)], layers);
    expect(groups.map((g) => [g.layer, g.sourceType, g.objects.length])).toEqual([
      ['Hall/Ceiling', 'Brep', 1], ['Hall/Ceiling', 'Mesh', 1],
      ['Hall/Walls', 'Brep', 2], ['Hall/Walls', 'Extrusion', 1], ['No layer', null, 1],
    ]);
    expect(groups[2].objects).toEqual([
      { name: 'A', problem: 'No render mesh' }, { name: 'C', problem: 'Not readable from the file' },
    ]);
    expect(groups[3].objects[0].name).toBe('Unnamed object');
  });
});
