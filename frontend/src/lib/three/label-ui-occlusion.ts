/**
 * Keeps 3D labels from showing through the interface.
 *
 * The labels are sprites inside the viewer's WebGL canvas, which lies below every interface layer, so they can
 * never be stacked above one: but the Simple-mode columns have no background, and a label under one shows through
 * (the column headings blend with it). This reads the boxes of those elements and tells whether a label chip would
 * land on one, so the label can be hidden for that frame.
 *
 * Usage:
 * ```ts
 * const occlusion = new LabelUiOcclusion();
 * occlusion.refresh(performance.now());
 * if (occlusion.isOccluded(chipRect)) sprite.visible = false;
 * ```
 */

import { SOUND_LABEL } from '@/utils/constants';
import { rectsOverlap, type ScreenRect } from '@/lib/three/sound-label-layout';

export class LabelUiOcclusion {
  private rects: ScreenRect[] = [];
  private viewport: ScreenRect | null = null;
  private lastRefreshMs = -Infinity;

  /** Read the boxes again when they are older than SOUND_LABEL.AVOID_REFRESH_MS. */
  refresh(nowMs: number): void {
    if (typeof document === 'undefined' || nowMs - this.lastRefreshMs < SOUND_LABEL.AVOID_REFRESH_MS) return;
    this.lastRefreshMs = nowMs;
    const container = document.getElementById(SOUND_LABEL.VIEWER_CONTAINER_ID);
    this.viewport = container ? toRect(container.getBoundingClientRect()) : null;
    this.rects = Array.from(document.querySelectorAll(SOUND_LABEL.AVOID_UI_SELECTOR))
      .map((el) => toRect(el.getBoundingClientRect()))
      .filter((r) => r.right > r.left && r.bottom > r.top);
  }

  /** The viewer container's box (CSS pixels), or null before it exists. */
  getViewport(): ScreenRect | null {
    return this.viewport;
  }

  /** Whether a chip's box overlaps an avoided interface element. */
  isOccluded(chip: ScreenRect): boolean {
    return this.rects.some((r) => rectsOverlap(chip, r));
  }
}

function toRect(r: DOMRect): ScreenRect {
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}
