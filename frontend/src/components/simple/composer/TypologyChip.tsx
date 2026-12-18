'use client';

/** Composer chip for the analyzed space typology: click to write another one, × to have it analyzed again. */

import { useState, type KeyboardEvent } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import { SIMPLE_MODE } from '@/utils/constants';
import { ContextChip } from './ContextChip';

export interface TypologyChipProps {
  /** Typology shown: the one the user wrote, else the analyzed space title. */
  value: string;
  /** Commit a typology the user wrote. */
  onRename: (typology: string) => void;
  /** × : drop the typology; the model is analyzed again on send and the LLM names the space. */
  onRemove: () => void;
}

/**
 * TypologyChip Component
 *
 * Shows the typology of the space the scene is built on. A click (or Enter on the focused chip) turns it into a
 * text box: writing another one re-runs the model analysis on send with it as the title. The × removes it (the
 * chip goes away; the "+" menu's Space typology row stays, to write one again).
 *
 * Usage:
 * ```tsx
 * <TypologyChip value="Open-plan office" onRename={set} onRemove={drop} />
 * ```
 */
export function TypologyChip({ value, onRename, onRemove }: TypologyChipProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    if (text && text !== value) onRename(text);
    setDraft(null);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Keep Enter / Escape from reaching the surrounding composer.
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setDraft(null);
    }
  };

  if (draft !== null) {
    return (
      <HoverTip label={SIMPLE_MODE.SPACE_TYPOLOGY_LABEL}>
        <span className="bubble-chip bubble-chip--on">
          <input
            type="text"
            className="bubble-chip__input bubble-chip__input--text"
            value={draft}
            placeholder={SIMPLE_MODE.SPACE_TYPOLOGY_PLACEHOLDER}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={handleKeyDown}
            aria-label={SIMPLE_MODE.SPACE_TYPOLOGY_LABEL}
          />
        </span>
      </HoverTip>
    );
  }

  return (
    <ContextChip
      title={`${SIMPLE_MODE.SPACE_TYPOLOGY_LABEL}: click to write another one (the model is analyzed again)`}
      onClick={() => setDraft(value)}
      trailingLabel="Remove the typology and analyze the model again on send"
      onTrailing={onRemove}
    >
      {value}
    </ContextChip>
  );
}
