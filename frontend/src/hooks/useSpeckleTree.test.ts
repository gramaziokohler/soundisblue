import { describe, expect, it } from 'vitest';
import { getGeometryLeafIdsFromNode, getGeometryUnitIdsFromNode } from '@/hooks/useSpeckleTree';

const mesh = (id: string) => ({ id, raw: { id, speckle_type: 'Objects.Geometry.Mesh' } });

/** A Brep whose display mesh is also a child node of the viewer tree. */
const brep = (id: string, meshId: string) => ({
  id,
  raw: { id, speckle_type: 'Objects.Geometry.Brep', displayValue: [{ id: meshId }] },
  children: [mesh(meshId)],
});

const layer = (id: string, children: unknown[]) => ({
  id,
  raw: { id, speckle_type: 'Speckle.Core.Models.Collection' },
  children,
});

describe('getGeometryUnitIdsFromNode', () => {
  it('counts a Brep and its display mesh as one object, though both are geometry ids', () => {
    const node = brep('brep1', 'mesh1');
    expect(getGeometryLeafIdsFromNode(node).sort()).toEqual(['brep1', 'mesh1']);
    expect(getGeometryUnitIdsFromNode(node)).toEqual(['brep1']);
  });

  it('counts every object under a layer once', () => {
    const node = layer('walls', [brep('b1', 'm1'), brep('b2', 'm2'), mesh('m3')]);
    expect(getGeometryUnitIdsFromNode(node).sort()).toEqual(['b1', 'b2', 'm3']);
  });

  it('keeps a hosted object (a child that is not in displayValue) as its own object', () => {
    const wall = {
      id: 'wall',
      raw: { id: 'wall', speckle_type: 'Objects.BuiltElements.Wall', displayValue: [{ id: 'wallMesh' }] },
      children: [mesh('wallMesh'), brep('window', 'windowMesh')],
    };
    expect(getGeometryUnitIdsFromNode(wall).sort()).toEqual(['wall', 'window']);
  });
});
