import { describe, expect, it, vi } from 'vitest';
import { buildTrackMenuBody, type TrackMenuActions, type TrackMenuModel } from './daw-menus';
import type { NestedMenuItem } from '@/components/ui/NestedMenu';

const model: TrackMenuModel = {
  title: 'Steps', isRecurring: false, clipCount: 2, variants: [], uniformVariantIndex: 0,
  linkedEntities: [], uniformEntityId: undefined, hasEntityLinks: false,
};
const actions = (): TrackMenuActions => ({
  onDistribute: vi.fn(), onSelectAllClips: vi.fn(), onPickVariantForAll: vi.fn(), onPickEntityForAll: vi.fn(),
  onClearEntityLinks: vi.fn(), onClearClips: vi.fn(), onResetTrack: vi.fn(),
  onMoveToGroup: vi.fn(), onNewGroupFromSelection: vi.fn(),
});
const keys = (items: NestedMenuItem[]) => items.map((i) => i.key);

describe('buildTrackMenuBody — sound groups', () => {
  it('has no group rows for a track outside a scene', () => {
    expect(keys(buildTrackMenuBody(model, actions()))).not.toContain('new-group');
  });

  it('offers "New group from selection" but no move list for a Shared-only scene', () => {
    const items = buildTrackMenuBody({ ...model, sceneGroups: [{ id: 'shared', name: 'Shared' }], currentSceneGroupId: 'shared' }, actions());
    expect(keys(items)).toContain('new-group');
    expect(keys(items)).not.toContain('move-to-group');
  });

  it('lists the scene groups as radios with the current one checked, and moves on pick', () => {
    const a = actions();
    const items = buildTrackMenuBody({
      ...model,
      sceneGroups: [{ id: 'shared', name: 'Shared' }, { id: 'z1', name: 'Kitchen' }],
      currentSceneGroupId: 'z1',
      groupTargetCount: 3,
    }, a);
    const move = items.find((i) => i.key === 'move-to-group');
    expect(move?.kind).toBe('submenu');
    if (move?.kind !== 'submenu') return;
    expect(move.label).toBe('Move to group (3 tracks)');
    expect(move.hint).toBe('Kitchen');
    const radios = move.items.filter((i) => i.kind === 'radio');
    expect(radios.map((r) => r.kind === 'radio' && r.checked)).toEqual([false, true]);
    const shared = radios[0];
    if (shared.kind === 'radio') shared.onSelect();
    expect(a.onMoveToGroup).toHaveBeenCalledWith('shared');
  });
});
