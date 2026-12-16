/** Sound label chip sprite: a leader line from the sound up to a pill with a speaker disc and the sound's name. */

import * as THREE from 'three';
import { OBJECT_LABEL, SOUND_LABEL } from '@/utils/constants';
import { labelRenderScale, replaceLabelTexture, spriteFromLabelCanvas } from '@/lib/three/label-sprite-factory';

/** Options of a sound label chip. */
export interface SoundLabelOptions {
  /** 0-based slot among labels sharing one anchor: each slot lifts the chip by one chip height. */
  stackSlot?: number;
  /** Selection / focus look: warning fill, like a highlighted sphere. */
  highlighted?: boolean;
}

/** The chip's rectangle in a sound label's texture coordinates (u right, v up, 0..1). */
interface ChipUv {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

interface ChipLayout {
  width: number;
  height: number;
  chipHeight: number;
  chipUv: ChipUv;
}

function cssColor(token: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(token).trim();
}

/**
 * Draw a sound label: a leader line from the canvas's bottom-left corner (the
 * anchor on the sound) up to a pill holding a speaker disc and the name.
 * @returns Logical canvas size, the chip's height (the label's unit height) and the
 *   chip's rectangle in texture coordinates (u right, v up, 0..1).
 */
function renderSoundChipCanvas(
  canvas: HTMLCanvasElement,
  renderScale: number,
  text: string,
  options: Required<SoundLabelOptions>,
): ChipLayout {
  const ctx = canvas.getContext('2d')!;
  const font = `${SOUND_LABEL.FONT_WEIGHT} ${OBJECT_LABEL.FONT_SIZE}px sans-serif`;
  ctx.font = font;
  const textWidth = ctx.measureText(text).width;

  const m = SOUND_LABEL.MARGIN;
  const chipH = OBJECT_LABEL.FONT_SIZE + OBJECT_LABEL.PADDING_V * 2;
  const iconD = chipH - SOUND_LABEL.ICON_INSET * 2;
  const chipW = Math.ceil(
    SOUND_LABEL.ICON_INSET + iconD + SOUND_LABEL.ICON_TEXT_GAP + textWidth + OBJECT_LABEL.PADDING_H,
  );
  const rise = SOUND_LABEL.LEADER_RISE + options.stackSlot * (chipH + SOUND_LABEL.STACK_GAP);
  const chipX = SOUND_LABEL.LEADER_DIAGONAL_RUN + SOUND_LABEL.LEADER_FLAT_RUN;
  const logicalW = Math.ceil(chipX + chipW + m);
  const logicalH = Math.ceil(rise + chipH / 2 + m);
  const midY = logicalH - rise;

  // Resizing resets the context state: scale and font are applied after it.
  canvas.width = Math.ceil(logicalW * renderScale);
  canvas.height = Math.ceil(logicalH * renderScale);
  ctx.scale(renderScale, renderScale);
  ctx.font = font;

  const primary = cssColor('--color-primary');
  const warning = cssColor('--color-warning');
  const accent = options.highlighted ? warning : primary;

  // Leader: anchor (bottom-left) → diagonal → flat run into the chip.
  const lw = SOUND_LABEL.LEADER_WIDTH;
  ctx.strokeStyle = accent;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(lw / 2, logicalH - lw / 2);
  ctx.lineTo(SOUND_LABEL.LEADER_DIAGONAL_RUN, midY);
  ctx.lineTo(chipX, midY);
  ctx.stroke();

  // Chip.
  const bw = SOUND_LABEL.CHIP_BORDER_WIDTH;
  ctx.beginPath();
  ctx.roundRect(chipX + bw / 2, midY - chipH / 2 + bw / 2, chipW - bw, chipH - bw, chipH / 2);
  ctx.fillStyle = options.highlighted ? warning : cssColor('--color-surface-2');
  ctx.fill();
  ctx.lineWidth = bw;
  ctx.strokeStyle = accent;
  ctx.stroke();

  // Speaker disc.
  const cx = chipX + SOUND_LABEL.ICON_INSET + iconD / 2;
  ctx.beginPath();
  ctx.arc(cx, midY, iconD / 2, 0, Math.PI * 2);
  ctx.fillStyle = primary;
  ctx.fill();
  const s = iconD * 0.5;
  ctx.fillStyle = cssColor('--color-on-blue');
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.55, midY - s * 0.22);
  ctx.lineTo(cx - s * 0.2, midY - s * 0.22);
  ctx.lineTo(cx + s * 0.3, midY - s * 0.6);
  ctx.lineTo(cx + s * 0.3, midY + s * 0.6);
  ctx.lineTo(cx - s * 0.2, midY + s * 0.22);
  ctx.lineTo(cx - s * 0.55, midY + s * 0.22);
  ctx.closePath();
  ctx.fill();

  // Name.
  ctx.fillStyle = options.highlighted ? cssColor('--color-on-warning') : cssColor('--foreground');
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, cx + iconD / 2 + SOUND_LABEL.ICON_TEXT_GAP, midY);

  return {
    width: logicalW,
    height: logicalH,
    chipHeight: chipH,
    chipUv: {
      uMin: chipX / logicalW,
      uMax: (chipX + chipW) / logicalW,
      vMin: (logicalH - midY - chipH / 2) / logicalH,
      vMax: (logicalH - midY + chipH / 2) / logicalH,
    },
  };
}

function applySoundChipLayout(
  sprite: THREE.Sprite,
  size: ChipLayout,
  text: string,
  options: Required<SoundLabelOptions>,
): void {
  // Sizes are in chip heights: callers size the sprite with setSoundLabelScale.
  sprite.userData.aspectRatio = size.width / size.chipHeight;
  sprite.userData.heightRatio = size.height / size.chipHeight;
  sprite.userData.labelText = text;
  sprite.userData.soundLabel = options;
  sprite.userData.chipUv = size.chipUv;
}

/**
 * Whether a raycast hit on a label sprite landed on something clickable: for a
 * sound label, its chip (not the leader or the empty corners of the sprite);
 * any other label counts as a hit everywhere.
 * @param uv - The hit's texture coordinates (`Intersection.uv` of a sprite).
 */
export function isOnLabelChip(sprite: THREE.Object3D, uv: THREE.Vector2 | undefined): boolean {
  const chip = sprite.userData.chipUv as ChipUv | undefined;
  if (!chip || !uv) return true;
  return uv.x >= chip.uMin && uv.x <= chip.uMax && uv.y >= chip.vMin && uv.y <= chip.vMax;
}

function resolveSoundLabelOptions(
  options: SoundLabelOptions | undefined,
  previous?: Required<SoundLabelOptions>,
): Required<SoundLabelOptions> {
  return {
    stackSlot: options?.stackSlot ?? previous?.stackSlot ?? 0,
    highlighted: options?.highlighted ?? previous?.highlighted ?? false,
  };
}

/**
 * Create a sound label chip sprite. Its anchor (sprite.center) is the bottom-left
 * end of the leader: place the sprite at the point on the sound the leader starts
 * from, and size it every frame with `setSoundLabelScale`.
 */
export function createSoundLabelSprite(text: string, options?: SoundLabelOptions): THREE.Sprite {
  const resolved = resolveSoundLabelOptions(options);
  const canvas = document.createElement('canvas');
  const renderScale = labelRenderScale();
  const size = renderSoundChipCanvas(canvas, renderScale, text, resolved);
  const sprite = spriteFromLabelCanvas(canvas, renderScale);
  // The anchor is the leader's start, at the canvas's bottom-left corner.
  sprite.center.set(0, 0);
  applySoundChipLayout(sprite, size, text, resolved);
  return sprite;
}

/**
 * Redraw a sound label chip in place (same sprite, no scale flash). Options left
 * out keep their current value; nothing is redrawn when text and options are unchanged.
 */
export function updateSoundLabelSprite(sprite: THREE.Sprite, text: string, options?: SoundLabelOptions): void {
  const material = sprite.material as THREE.SpriteMaterial;
  const canvas = (material.map as THREE.CanvasTexture | null)?.image as HTMLCanvasElement | undefined;
  if (!canvas) return;
  const previous = sprite.userData.soundLabel as Required<SoundLabelOptions> | undefined;
  const resolved = resolveSoundLabelOptions(options, previous);
  if (
    sprite.userData.labelText === text &&
    previous?.stackSlot === resolved.stackSlot &&
    previous?.highlighted === resolved.highlighted
  ) {
    return;
  }
  const size = renderSoundChipCanvas(canvas, sprite.userData.renderScale as number, text, resolved);
  replaceLabelTexture(material, canvas);
  applySoundChipLayout(sprite, size, text, resolved);
}

/** Size a sound label chip so its chip is `chipWorldHeight` tall (leader included around it). */
export function setSoundLabelScale(sprite: THREE.Sprite, chipWorldHeight: number): void {
  sprite.scale.set(
    chipWorldHeight * ((sprite.userData.aspectRatio as number) || 3),
    chipWorldHeight * ((sprite.userData.heightRatio as number) || 1),
    1,
  );
}
