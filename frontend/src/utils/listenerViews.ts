/**
 * The first-person view saved at a listener: a single listener keeps it on its receiver
 * (receiversStore), a grid point on its grid (GridListenerData.pointOrientations, by point index).
 * One read / write for both, so the FPS autosave and the FPS entry treat them alike.
 */

import { useGridListenersStore } from '@/store/gridListenersStore';
import { useReceiversStore } from '@/store/receiversStore';
import { LISTENER_ORIENTATION } from '@/utils/constants';
import { gridPointOf } from '@/utils/gridListenerPoints';
import type { GridListenerData, ListenerViewOrientation, ReceiverData } from '@/types/receiver';
import type { SceneViewpointPayload } from '@/types/sceneGroup';

/**
 * Unit view direction (Z-up) of a first-person yaw / pitch, in the viewer camera's convention
 * (`speckle-camera-controller.ts` updateFirstPersonCamera): yaw 0 looks at -Y, +yaw turns toward -X, +pitch looks up.
 */
export function listenerForward(yaw: number, pitch: number): [number, number, number] {
  return [-Math.sin(yaw) * Math.cos(pitch), -Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
}

/** A listener as the point of view of a reference photo (sent to the scenarist). Unsaved yaw / pitch count as 0. */
export function sceneViewpoint(listener: ReceiverData): SceneViewpointPayload {
  return {
    listener_name: listener.name,
    position: [...listener.position],
    forward: listenerForward(listener.yaw ?? 0, listener.pitch ?? 0),
    focal_length_mm: listener.focalLength ?? null,
  };
}

/** The saved view at a listener or grid point id: null when none is saved, undefined when no such listener exists. */
export function savedListenerView(listenerId: string): ListenerViewOrientation | null | undefined {
  const receiver = useReceiversStore.getState().receivers.find((r) => r.id === listenerId);
  if (receiver) {
    const view = { yaw: receiver.yaw ?? 0, pitch: receiver.pitch ?? 0, roll: receiver.roll ?? 0, focalLength: receiver.focalLength };
    return view.yaw !== 0 || view.pitch !== 0 || view.roll !== 0 || view.focalLength !== undefined ? view : null;
  }
  const point = gridPointOf(listenerId);
  const grid = point ? useGridListenersStore.getState().gridListeners.find((g) => g.id === point.gridId) : undefined;
  if (!point || !grid || point.index >= grid.points.length) return undefined;
  return grid.pointOrientations?.[String(point.index)] ?? null;
}

/** Save the view at a listener or grid point id (null forgets a grid point's). */
export function saveListenerView(listenerId: string, view: ListenerViewOrientation | null): void {
  const receivers = useReceiversStore.getState();
  if (receivers.receivers.some((r) => r.id === listenerId)) {
    const v = view ?? { yaw: 0, pitch: 0, roll: 0 };
    receivers.updateReceiverOrientation(listenerId, v.yaw, v.pitch, v.roll, v.focalLength);
    return;
  }
  const point = gridPointOf(listenerId);
  if (!point) return;
  // a grid point looking straight ahead keeps no view (as a single listener's orientationSaved is false then)
  const eps = LISTENER_ORIENTATION.EPSILON_RAD;
  const ahead = !view || (Math.abs(view.yaw) <= eps && Math.abs(view.pitch) <= eps && Math.abs(view.roll) <= eps);
  useGridListenersStore.getState().setGridPointOrientation(point.gridId, point.index, ahead ? null : view);
}

/** How many points of a grid keep a saved view. */
export function savedViewCount(grid: GridListenerData): number {
  return Object.keys(grid.pointOrientations ?? {}).length;
}
