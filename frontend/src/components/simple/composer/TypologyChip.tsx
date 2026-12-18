'use client';

/** Composer chip for the analyzed space typology: double-click to write another one, × to have it analyzed again. */

import { useState, type KeyboardEvent } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import { SIMPLE_MODE } from '@/utils/constants';
import { ContextChip } from './ContextChip';

export interface TypologyChipProps {
  /** Typology shown: the one the user wrote, else the analyzed space title. */
  value: string;
  /** The typology was removed: the analysis is redone on send and the LLM names the space again. */
  reanalyzeOnSend: boolean;
  /** Commit a typology the user wrote. */
  onRename: (typology: string) => void;
  /** × : drop the typology and re-analyze on send. */
  onRemove: () => void;
  /** ↺ : keep the analysis after all. */
  onUndo: () => void;
}

/**
 * TypologyChip Component
 *
 * Shows the typology of the space the scene is built on. Writing another one (double-click, or Enter on the
 * focused chip) re-runs the model analysis on send with it as the title. The × turns the chip into a dashed
 * "Re-analyze on send" chip (no typology sent: the LLM infers it) with a ↺ button to undo.
 *
 * Usage:
 * ```tsx
 * <TypologyChip value="Open-plan office" reanalyzeOnSend={false} onRename={set} onRemove={drop} onUndo={keep} />
 * ```
 */
export function TypologyChip({ value, reanalyzeOnSend, onRename, onRemove, onUndo }: TypologyChipProps) {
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

  if (reanalyzeOnSend) {
    return (
      <ContextChip
        title="The model is analyzed again when the scene is sent, and the space typology inferred"
        onClick={() => undefined}
        dashed
        on={false}
        trailingLabel="Keep the analysis"
        trailingIcon="↺"
        onTrailing={onUndo}
      >
        {SIMPLE_MODE.REANALYZE_LABEL}
      </ContextChip>
    );
  }

  return (
    <ContextChip
      title={`${SIMPLE_MODE.SPACE_TYPOLOGY_LABEL}: double-click to write another one (the model is analyzed again)`}
      // A keyboard activation (detail 0) has no double click: it edits at once.
      onClick={(e) => { if (e.detail === 0) setDraft(value); }}
      onDoubleClick={() => setDraft(value)}
      trailingLabel="Remove the typology and analyze the model again on send"
      onTrailing={onRemove}
    >
      {value}
    </ContextChip>
  );
}
