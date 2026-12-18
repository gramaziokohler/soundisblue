'use client';

/** Composer chip for the attached picture: its menu enlarges it, links it to a listener as point of view, replaces or removes it. */

import { useState } from 'react';
import { ImagePreviewModal } from '@/components/ui/ImagePreviewButton';
import { NestedMenu, type NestedMenuItem } from '@/components/ui/NestedMenu';
import { useReceiversStore } from '@/store';
import type { SceneWorkflowOptions } from '@/types/sceneWorkflow';
import { IMAGE_PREVIEW, SIMPLE_MODE, UI_BORDER_RADIUS } from '@/utils/constants';
import { ContextChip } from './ContextChip';

const MENU_GAP_PX = 4;
const NAME_SEPARATOR = ' · ';

export interface ImageContextChipProps {
  image: NonNullable<SceneWorkflowOptions['image']>;
  /** The picture with another point of view (listener id, or null for none). */
  onViewpointChange: (listenerId: string | null) => void;
  /** Open the file picker to swap the picture. */
  onReplace: () => void;
  onRemove: () => void;
}

/**
 * ImageContextChip Component
 *
 * Thumbnail and name of the picture attached to the scene. A click opens its menu: Enlarge, "Point of view" (link
 * the picture to a listener: the scenario then knows where in the model it was taken from), Replace image…,
 * Remove image. With a listener linked the chip reads `<image> · <listener>`. A listener that was deleted counts
 * as none.
 *
 * Usage:
 * ```tsx
 * <ImageContextChip image={options.image} onViewpointChange={link} onReplace={pickFile} onRemove={drop} />
 * ```
 */
export function ImageContextChip({ image, onViewpointChange, onReplace, onRemove }: ImageContextChipProps) {
  const receivers = useReceiversStore((s) => s.receivers);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [enlarged, setEnlarged] = useState(false);

  const linked = receivers.find((r) => r.id === image.viewpointListenerId) ?? null;
  const text = linked ? `${image.name}${NAME_SEPARATOR}${linked.name}` : image.name;

  const listenerItems: NestedMenuItem[] =
    receivers.length === 0
      ? [{ kind: 'label', key: 'no-listener', label: 'No listener yet: add one in Listeners' }]
      : receivers.map((r): NestedMenuItem => ({
          kind: 'radio',
          key: r.id,
          label: r.name,
          hint: r.orientationSaved ? 'view saved' : 'default view',
          checked: linked?.id === r.id,
          onSelect: () => onViewpointChange(r.id),
        }));

  const items: NestedMenuItem[] = [
    { kind: 'action', key: 'enlarge', label: 'Enlarge', onSelect: () => setEnlarged(true) },
    {
      kind: 'submenu',
      key: 'viewpoint',
      label: 'Point of view',
      hint: linked?.name ?? 'None',
      title: 'Link the picture to the listener it was taken from, so the scenario knows where it looks',
      items: [
        { kind: 'radio', key: 'none', label: 'None', checked: linked === null, onSelect: () => onViewpointChange(null) },
        ...listenerItems,
      ],
    },
    { kind: 'action', key: 'replace', label: 'Replace image…', onSelect: onReplace },
    { kind: 'action', key: 'remove', label: 'Remove image', danger: true, onSelect: onRemove },
  ];

  return (
    <>
      <ContextChip
        title={`${text}: click for the picture's options`}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setMenu((m) => (m ? null : { x: rect.left, y: rect.bottom + MENU_GAP_PX }));
        }}
        hasMenu
        menuOpen={menu !== null}
        trailingLabel="Remove image"
        onTrailing={onRemove}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={image.dataUrl}
          alt=""
          width={IMAGE_PREVIEW.CHIP_THUMB_PX}
          height={IMAGE_PREVIEW.CHIP_THUMB_PX}
          style={{
            width: IMAGE_PREVIEW.CHIP_THUMB_PX,
            height: IMAGE_PREVIEW.CHIP_THUMB_PX,
            objectFit: 'cover',
            borderRadius: UI_BORDER_RADIUS.SM,
          }}
        />
        <span className="truncate" style={{ maxWidth: SIMPLE_MODE.IMAGE_CHIP_NAME_MAX_PX }}>{text}</span>
        {/* The chip opens a menu (point of view, replace…): the chevron says so. */}
        <svg width="8" height="8" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0">
          <path d="M3.5 6l4.5 4.5L12.5 6" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </ContextChip>
      {menu && <NestedMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {enlarged && <ImagePreviewModal src={image.dataUrl} name={image.name} onClose={() => setEnlarged(false)} />}
    </>
  );
}
