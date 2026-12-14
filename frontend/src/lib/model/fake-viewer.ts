/**
 * Test helper: a viewer that records what is loaded, unloaded and re-applied, in order. The viewer
 * package cannot load in Node, so tests mock it with `speckleViewerStub`.
 */

import type { Viewer } from '@speckle/viewer';
import type { ModelObject } from '@/lib/model/model-types';

class ExtensionStub {
  constructor(readonly viewer: unknown) {}
}
class SelectionExtension extends ExtensionStub {}
class FilteringExtension extends ExtensionStub {}
class CameraController extends ExtensionStub {}
class Loader {
  constructor(readonly _resource: string) {}
}

/** Replacement for the module: `vi.mock('@speckle/viewer', async () => (await import('./fake-viewer')).speckleViewerStub)`. */
export const speckleViewerStub = {
  Extension: ExtensionStub,
  Loader,
  LoaderEvent: {},
  SpeckleGeometryConverter: class {},
  Viewer: class {},
  SelectionExtension,
  FilteringExtension,
  CameraController,
};

interface LoaderInternals {
  resource: string;
  objects: readonly ModelObject[];
}

export function createFakeViewer() {
  /** Every call that changes the picture, e.g. `load c0:r1`, `unload c0:r1`, `hide a,b`. */
  const calls: string[] = [];
  /** Resource id → ids of its objects. */
  const loaded = new Map<string, string[]>();
  const groups = new Map<string, { visible: boolean }>();
  const failing = new Set<string>();
  let selected: string[] = [];
  let beforeLoad: (resource: string) => void | Promise<void> = () => {};

  const short = (resource: string) => resource.replace(/^sib:[^:]*:/, '');
  const filtering = {
    filteringState: {} as { hiddenObjects?: string[]; isolatedObjects?: string[] },
    resetFilters() { this.filteringState = {}; },
    hideObjects(ids: string[]) { calls.push(`hide ${[...ids].sort()}`); this.filteringState = { hiddenObjects: ids }; },
    isolateObjects(ids: string[]) { calls.push(`isolate ${[...ids].sort()}`); this.filteringState = { isolatedObjects: ids }; },
    removeUserObjectColors() { calls.push('colours'); },
    setUserObjectColors() { calls.push('colours'); },
  };
  const selection = {
    applyHover: () => { calls.push('hover'); },
    getSelectedNodes: () => selected.map((id) => ({ model: { id } })),
    getSelectedObjects: () => selected.map((id) => ({ id })),
    clearSelection: () => { selected = []; },
    selectObjects: (ids: string[]) => { calls.push(`select ${ids}`); selected = [...ids]; },
  };

  const fake = {
    World: { resetWorld: () => { calls.push('bounds'); }, expandWorld: () => {} },
    createExtension: <T>(Extension: new (viewer: unknown) => T) => new Extension(fake),
    getExtension: (type: unknown) => {
      if (type === SelectionExtension) return selection;
      if (type === FilteringExtension) return filtering;
      throw new Error('The camera must not be touched');
    },
    getRenderer: () => ({
      scene: { getObjectByName: (name: string) => groups.get(name) },
      batcher: { getBatches: () => [] },
      removeRenderTree: (resource: string) => { groups.delete(resource); },
    }),
    getWorldTree: () => ({}),
    requestRender: () => {},
    loadObject: async (loader: unknown, zoomToObject: boolean) => {
      // The fake reads what the real viewer gets by calling `loader.load()`.
      const { resource, objects } = loader as LoaderInternals;
      if (zoomToObject) throw new Error('The camera must not be touched');
      await beforeLoad(short(resource));
      calls.push(`load ${short(resource)}`);
      loaded.set(resource, objects.map((object) => object.id));
      groups.set(resource, { visible: true });
      if (failing.has(short(resource))) throw new Error('out of memory');
    },
    unloadObject: async (resource: string) => {
      calls.push(`unload ${short(resource)}`);
      loaded.delete(resource);
      groups.delete(resource);
    },
  };

  return {
    // The fake implements only what the code under test calls.
    viewer: fake as unknown as Viewer,
    calls,
    /** Bucket resources in the viewer, e.g. `c0:r1`. */
    resources: () => [...loaded.keys()].map(short).sort(),
    objectIds: () => [...loaded.values()].flat().sort(),
    isVisible: (resource: string) => [...groups].find(([id]) => short(id) === resource)?.[1].visible,
    failOn: (resource: string) => { failing.add(resource); },
    recover: () => { failing.clear(); },
    onLoad: (callback: typeof beforeLoad) => { beforeLoad = callback; },
    select: (ids: string[]) => { selected = [...ids]; },
    selected: () => selected,
    hidden: () => filtering.filteringState.hiddenObjects ?? [],
  };
}
