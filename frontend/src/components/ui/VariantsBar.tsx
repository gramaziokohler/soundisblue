'use client';

/**
 * VariantsBar Component
 *
 * Reusable letter-square selector bar (A/B/C …) for sound card variants.
 * Used in two states:
 *   - Pre-generation (TTS): each square is a speech line — click to set the
 *     active prompt, delete to remove a line, "+" to add a line.
 *   - Post-generation (TTS + text-to-audio): each square is a generated audio
 *     variant — click to switch the active variant, delete to remove it,
 *     "+" to trigger regeneration (text-to-audio only).
 *
 * Canonical styling is the TTS speech-line squares (TextToSpeechMode).
 *
 * **Usage:**
 * ```tsx
 * <VariantsBar
 *   items={[{ key: 'line-0', title: 'Hello' }, { key: 'line-1', title: 'World' }]}
 *   selectedIndex={0}
 *   onSelect={(i) => ...}
 *   onDelete={(i) => ...}
 *   onAdd={() => ...}
 *   isRegenerating={false}
 *   pendingIndex={2}
 * />
 * ```
 */

import { RefreshCw } from 'lucide-react';
import { DashedAddButton } from '@/components/ui/DashedAddButton';
import { HoverTip } from '@/components/ui/HoverTip';

interface VariantsBarItem {
  /** Stable React key for the square. */
  key: string;
  /** Tooltip text (speech-line text for TTS, letter for generated variants). */
  title?: string;
}

export interface VariantsBarProps {
  items: VariantsBarItem[];
  /** Index of the currently selected square (undefined = none). */
  selectedIndex?: number;
  /** Called when a square is clicked. */
  onSelect?: (index: number) => void;
  /** Called when the delete badge is clicked (only shown when items.length > 1). */
  onDelete?: (index: number) => void;
  /** Called when the "+" button is clicked (rendered even when items is empty). */
  onAdd?: () => void;
  /**
   * When provided, renders a refresh icon pinned to the far right of the bar.
   * Clicking it regenerates the CURRENTLY SELECTED variant in place (TTA/TTS),
   * keeping its id / DAW / entity / sphere links intact.
   */
  onRegenerateVariant?: () => void;
  /** When true, the refresh button spins and is disabled while regeneration runs. */
  isRegeneratingVariant?: boolean;
  /** When true, renders a pending spinner square at pendingIndex. */
  isRegenerating?: boolean;
  /** Index of the variant currently being generated. */
  pendingIndex?: number;
  /** When true, recesses the selected/add squares so they read on a solid-blue generated card. */
  onBlueBackground?: boolean;
}

/** Spinner icon shown on the pending square while regenerating. */
function SpinnerIcon() {
  return (
    <svg className="animate-spin h-3 w-3" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
    </svg>
  );
}

export function VariantsBar({
  items,
  selectedIndex,
  onSelect,
  onDelete,
  onAdd,
  onRegenerateVariant,
  isRegeneratingVariant = false,
  isRegenerating = false,
  pendingIndex,
  onBlueBackground = false,
}: VariantsBarProps) {
  const letterFor = (idx: number) => String.fromCharCode(65 + idx);

  return (
    <div
      className={`tag-row flex overflow-x-auto flex-shrink-0 items-center ${onBlueBackground ? 'on-blue' : ''}`}
      style={{ scrollbarWidth: 'thin', scrollbarColor: onBlueBackground ? 'var(--color-on-blue) transparent' : 'var(--card-color, var(--color-primary)) transparent' }}
    >
      <span
        className={`text-xxs whitespace-nowrap flex-shrink-0 ${onBlueBackground ? 'text-on-blue-muted' : 'text-secondary-hover'}`}
      >
        Variants
      </span>
      {items.map((item, idx) => {
        const isSelected = idx === selectedIndex;
        return (
          <HoverTip key={item.key} label={item.title ?? letterFor(idx)}>
            <button
              onClick={() => onSelect?.(idx)}
              className={`tag relative group flex-shrink-0 ${isSelected ? 'on' : ''}`}
            >
              {letterFor(idx)}
              {items.length > 1 && onDelete && (
                <HoverTip label="Delete variant">
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete(idx);
                    }}
                    className="absolute -top-1 -right-1 w-3 h-3 text-[8px] rounded-full bg-error text-white hidden group-hover:flex items-center justify-center leading-none"
                  >
                    ×
                  </span>
                </HoverTip>
              )}
            </button>
          </HoverTip>
        );
      })}

      {isRegenerating && pendingIndex !== undefined && (
        <HoverTip key="pending" label={letterFor(pendingIndex)}>
          <button
            onClick={() => onSelect?.(pendingIndex)}
            className={`tag relative flex-shrink-0 flex items-center justify-center ${pendingIndex === selectedIndex ? 'on' : ''}`}
          >
            {pendingIndex === selectedIndex ? (
              <SpinnerIcon />
            ) : (
              <span className="text-[8px]">{letterFor(pendingIndex)}</span>
            )}
          </button>
        </HoverTip>
      )}

      {onAdd && (
        <DashedAddButton
          onClick={onAdd}
          title="Add variant"
          onBlueBackground={onBlueBackground}
          className="relative flex-shrink-0"
        />
      )}

      {/* Regenerate the active variant in place — same prompt, new render. */}
      {onRegenerateVariant && (
        <HoverTip label="Regenerate this variant">
          <button
            type="button"
            onClick={onRegenerateVariant}
            disabled={isRegeneratingVariant}
            aria-label="Regenerate this variant"
            className={`tag add relative flex-shrink-0 ml-auto flex items-center justify-center ${
              isRegeneratingVariant ? 'opacity-60 cursor-wait' : ''
            }`}
          >
            <RefreshCw size={12} className={isRegeneratingVariant ? 'animate-spin' : ''} />
          </button>
        </HoverTip>
      )}
    </div>
  );
}
