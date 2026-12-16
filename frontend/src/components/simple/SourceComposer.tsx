'use client';

/** Composer's single source mode: toggle chips for anechoic recordings and the user's own files, hold a chip to listen. */

import { useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import { useSourcePreview } from '@/hooks/useSourcePreview';
import type { SourceSelection } from '@/hooks/useSourceSelection';
import type { SourceSoundChoice } from '@/types/sceneWorkflow';
import { SIMPLE_MODE } from '@/utils/constants';
import { sourceChoiceLabel } from '@/utils/createSourceScene';

export interface SourceComposerProps {
  sources: SourceSelection;
  /** Place the selected sounds; the selection is cleared once it resolves. */
  onSubmit: (choices: SourceSoundChoice[]) => Promise<void>;
  onClose: () => void;
}

const SpeakerIcon = () => (
  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 6h2.5L9 3v10L5.5 10H3z" fill="currentColor" />
    <path d="M11.5 5.5a3.5 3.5 0 0 1 0 5" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" />
  </svg>
);

function choiceTip(choice: SourceSoundChoice): string {
  const what = choice.kind === 'sample'
    ? `${choice.sample.label} · ${choice.sample.duration_s} s · ${choice.sample.licence}, ${choice.sample.credit}`
    : choice.file.name;
  return `${what}. Click to select, hold to listen.`;
}

/**
 * SourceComposer Component
 *
 * One chip per anechoic recording and per imported file: a click toggles it
 * (several can be selected), pressing it for `SOURCE_HOLD_TO_LISTEN_MS` plays a
 * dry preview until release. "+ Yours" imports audio files (selected at once,
 * removable with ×); files can also be dropped on the composer. Send places one
 * source per selected sound in a new scene.
 *
 * Usage:
 * ```tsx
 * <SourceComposer sources={useSourceSelection(true)} onSubmit={placeSources} onClose={close} />
 * ```
 */
export function SourceComposer({ sources, onSubmit, onClose }: SourceComposerProps) {
  const preview = useSourcePreview();
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const holdTimer = useRef<number | null>(null);
  // Set when a press became a preview: the click that follows must not toggle.
  const held = useRef(false);

  const startHold = (e: PointerEvent, choice: SourceSoundChoice) => {
    if (e.button !== 0) return;
    held.current = false;
    holdTimer.current = window.setTimeout(() => {
      held.current = true;
      preview.play(choice);
    }, SIMPLE_MODE.SOURCE_HOLD_TO_LISTEN_MS);
  };

  const endHold = (e: PointerEvent) => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
    if (!held.current) return;
    preview.stop();
    // Only a release on the chip is followed by a click (which then skips the toggle).
    if (e.type !== 'pointerup') held.current = false;
  };

  const handleClick = (id: string) => {
    if (held.current) {
      held.current = false;
      return;
    }
    sources.toggle(id);
  };

  const handleFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length > 0) sources.addFiles(files);
  };

  const count = sources.selected.length;
  const submit = async () => {
    if (count === 0 || busy) return;
    preview.stop();
    setBusy(true);
    try {
      await onSubmit(sources.selected);
      sources.clearSelection();
    } finally {
      setBusy(false);
    }
  };

  const chipHandlers = (choice: SourceSoundChoice) => ({
    onPointerDown: (e: PointerEvent) => startHold(e, choice),
    onPointerUp: endHold,
    onPointerLeave: endHold,
    onPointerCancel: endHold,
    // A long press on touch would open the context menu instead of listening.
    onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
    onClick: () => handleClick(choice.id),
    'aria-pressed': sources.isSelected(choice.id),
  });

  return (
    <div
      className="flex flex-col gap-2"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="flex items-center gap-1.5 flex-wrap">
        {sources.choices.map((choice) => {
          const on = sources.isSelected(choice.id);
          const playing = preview.playingId === choice.id;
          const label = sourceChoiceLabel(choice);
          if (choice.kind === 'sample') {
            return (
              <HoverTip key={choice.id} label={choiceTip(choice)}>
                <button type="button" className={`bubble-chip ${on ? 'bubble-chip--on' : ''}`} {...chipHandlers(choice)}>
                  {playing && <SpeakerIcon />}
                  {label}
                </button>
              </HoverTip>
            );
          }
          return (
            <span key={choice.id} className={`bubble-chip bubble-chip--split ${on ? 'bubble-chip--on' : ''}`}>
              <HoverTip label={choiceTip(choice)}>
                <button type="button" className="bubble-chip__main cursor-pointer" {...chipHandlers(choice)}>
                  {playing && <SpeakerIcon />}
                  <span className="max-w-[96px] truncate">{label}</span>
                </button>
              </HoverTip>
              <HoverTip label={`Remove ${label}`}>
                <button
                  type="button"
                  className="bubble-chip__remove"
                  onClick={() => sources.remove(choice.id)}
                  aria-label={`Remove ${label}`}
                >
                  ×
                </button>
              </HoverTip>
            </span>
          );
        })}
        <HoverTip label="Import your own sounds (or drop files here)">
          <button type="button" className="bubble-chip" onClick={() => fileRef.current?.click()}>
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
            </svg>
            {SIMPLE_MODE.SOURCE_IMPORT_LABEL}
          </button>
        </HoverTip>
        <input
          ref={fileRef}
          type="file"
          accept={SIMPLE_MODE.SOURCE_AUDIO_ACCEPT}
          multiple
          className="hidden"
          onChange={handleFiles}
        />
      </div>
      <div className="flex items-center gap-1.5">
        <span className="bubble-composer__hint">
          {count === 0 ? 'Select one or more sounds' : `${count} ${count === 1 ? 'source' : 'sources'}`}
        </span>
        <HoverTip label={count > 1 ? `Place ${count} sources around the model centre` : 'Place the source at the model centre'}>
          <button
            type="button"
            className="bubble-send ml-auto"
            onClick={() => void submit()}
            disabled={count === 0 || busy}
            aria-label="Place sources"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </HoverTip>
      </div>
    </div>
  );
}
