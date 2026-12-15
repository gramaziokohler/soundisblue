/**
 * Keeps subtrees invisible while they load, so a swap never draws the old and the new copy of a
 * bucket together. `viewer.loadObject` adds batches over several frames when a bucket needs more
 * than one (one per render material, 500k vertices or the GPU's object limit), and those batches
 * start without hide / isolate / colour state.
 */

import { Extension } from '@speckle/viewer';

export class PendingSubtrees extends Extension {
  private readonly pending = new Set<string>();

  get enabled(): boolean {
    return true;
  }

  set enabled(_value: boolean) {
    // Always on: it does nothing while no subtree is pending.
  }

  /** Call before `viewer.loadObject`: hides the subtree from its first frame on. */
  hold(resourceId: string): void {
    this.pending.add(resourceId);
  }

  /** Show a loaded subtree again. Call it in the same task as the unload of the old copy. */
  release(resourceId: string): void {
    this.pending.delete(resourceId);
    this.setVisible(resourceId, true);
  }

  /** Runs before every render; the viewer creates the subtree's group between two frames. */
  onEarlyUpdate(): void {
    for (const resourceId of this.pending) this.setVisible(resourceId, false);
  }

  private setVisible(resourceId: string, visible: boolean): void {
    const group = this.viewer.getRenderer().scene.getObjectByName(resourceId);
    if (group) group.visible = visible;
  }
}
