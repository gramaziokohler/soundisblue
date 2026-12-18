'use client';

/** Clickable image thumbnail that opens the full image in a modal window. */

import { useState, type ReactNode } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import { ModalShell } from '@/components/ui/ModalShell';
import { IMAGE_PREVIEW, UI_BORDER_RADIUS } from '@/utils/constants';

export interface ImagePreviewModalProps {
  /** Image source (data URI or URL). */
  src: string;
  /** Window title and alt text. */
  name: string;
  onClose: () => void;
}

/**
 * ImagePreviewModal Component
 *
 * The full image in a window (`ModalShell`: Escape or a backdrop click closes it), for callers that open it from
 * their own control (a menu item) instead of a thumbnail button.
 *
 * Usage:
 * ```tsx
 * {open && <ImagePreviewModal src={image.dataUrl} name={image.name} onClose={() => setOpen(false)} />}
 * ```
 */
export function ImagePreviewModal({ src, name, onClose }: ImagePreviewModalProps) {
  return (
    <ModalShell title={name} onClose={onClose} width={IMAGE_PREVIEW.MODAL_WIDTH}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={name}
        className="block mx-auto"
        style={{
          maxWidth: '100%',
          maxHeight: IMAGE_PREVIEW.IMAGE_MAX_HEIGHT,
          objectFit: 'contain',
          borderRadius: UI_BORDER_RADIUS.SM,
        }}
      />
    </ModalShell>
  );
}

export interface ImagePreviewButtonProps {
  /** Image source (data URI or URL). */
  src: string;
  /** Shown as the window title and tooltip. */
  name?: string;
  /** Thumbnail height in px (width follows the aspect ratio unless `square`). */
  size: number;
  /** Crop the thumbnail to a square (compact chips). */
  square?: boolean;
  /** Content after the thumbnail inside the clickable area (e.g. a chip's file name). */
  children?: ReactNode;
  /** Classes of the clickable area (defaults to a bare thumbnail button). */
  className?: string;
}

/**
 * ImagePreviewButton Component
 *
 * A clickable image thumbnail that opens the full image in a window
 * (`ModalShell`: Escape or a backdrop click closes it). Renders nothing when
 * the image cannot be loaded (e.g. a saved file missing on the server).
 *
 * Usage:
 * ```tsx
 * <ImagePreviewButton src={image.dataUrl} name={image.name} size={48} />
 * ```
 */
export function ImagePreviewButton({ src, name, size, square, children, className }: ImagePreviewButtonProps) {
  const [open, setOpen] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const label = name || 'Reference image';
  if (failedSrc === src) return null;

  return (
    <>
      <HoverTip label={`${label} — click to enlarge`}>
        <button
          type="button"
          className={className ?? 'inline-flex shrink-0 cursor-zoom-in'}
          onClick={(e) => {
            // Keep the click from reaching chips / rows that react to it.
            e.stopPropagation();
            setOpen(true);
          }}
          aria-label={`Enlarge ${label}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt=""
            onError={() => setFailedSrc(src)}
            height={size}
            width={square ? size : undefined}
            style={{
              height: size,
              width: square ? size : 'auto',
              maxWidth: square ? size : size * 2,
              objectFit: 'cover',
              borderRadius: UI_BORDER_RADIUS.SM,
            }}
          />
          {children}
        </button>
      </HoverTip>
      {open && <ImagePreviewModal src={src} name={label} onClose={() => setOpen(false)} />}
    </>
  );
}
