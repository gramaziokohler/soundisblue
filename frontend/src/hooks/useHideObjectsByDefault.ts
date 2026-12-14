'use client';

/** Hook that starts the hidden layers and objects of a local model as user-hidden. */

import { useEffect } from 'react';
import { useModelStore, useSpeckleStore } from '@/store';
import { getHiddenByDefaultIds } from '@/lib/model/layer-queries';

/**
 * Objects with `visible: false` (their own, or a layer's) go into the Object Explorer's user-hidden
 * set, so their eye button shows them again. Only ids not hidden this way before are added, so an
 * object the user un-hid stays shown across model updates.
 *
 * Ordering: mounted in SpeckleScene, so it runs before page.tsx restores a saved visibility view in
 * the same commit, and a restored view therefore wins.
 *
 * @param worldTree Changes when the viewer is rebuilt, which resets the visibility state.
 */
export function useHideObjectsByDefault(worldTree: unknown): void {
  const tree = useModelStore((s) => (s.manifest ? s.tree : null));
  const projectId = useModelStore((s) => s.manifest?.project_id ?? null);
  const worldTreeVersion = useSpeckleStore((s) => s.worldTreeVersion);

  useEffect(() => {
    if (!tree || !projectId) return;
    useSpeckleStore.getState().syncDefaultHiddenIds(projectId, getHiddenByDefaultIds(tree));
  }, [tree, projectId, worldTree, worldTreeVersion]);
}
