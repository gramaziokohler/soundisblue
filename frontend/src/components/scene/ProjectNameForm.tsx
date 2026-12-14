'use client';

/** One-line form for a project's name: a text field with a confirm and, if wanted, a cancel button. */

import { useState } from 'react';
import { UI_BORDER_RADIUS } from '@/utils/constants';

interface ProjectNameFormProps {
  initialName?: string;
  confirmLabel: string;
  busy?: boolean;
  onSubmit: (name: string) => void;
  onCancel?: () => void;
}

/** Longest name the server accepts (backend PROJECT_NAME_MAX_CHARS). */
const MAX_NAME_CHARS = 200;
const BUTTON = 'px-3 py-1.5 text-xs font-medium rounded transition-colors disabled:opacity-40';
const RADIUS = `${UI_BORDER_RADIUS.SM}px`;

/**
 * Usage:
 * ```tsx
 * <ProjectNameForm initialName={project.name} confirmLabel="Rename" onSubmit={rename} onCancel={close} />
 * ```
 */
export function ProjectNameForm({ initialName = '', confirmLabel, busy = false, onSubmit, onCancel }: ProjectNameFormProps) {
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (trimmed && !busy) onSubmit(trimmed);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !onCancel) return;
        e.stopPropagation(); // only the form closes, not the dialog around it
        e.nativeEvent.stopImmediatePropagation();
        onCancel();
      }}
    >
      <input
        autoFocus
        type="text"
        value={name}
        maxLength={MAX_NAME_CHARS}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.target.select()}
        placeholder="Project name"
        aria-label="Project name"
        className="flex-1 min-w-0 px-2 py-1 text-xs bg-transparent text-foreground outline-none"
        style={{ border: '1px solid var(--color-border-strong)', borderRadius: RADIUS }}
      />
      <button
        type="submit"
        disabled={busy || !trimmed}
        className={BUTTON}
        style={{ background: 'var(--color-primary)', color: 'var(--color-on-blue)', borderRadius: RADIUS }}
      >
        {confirmLabel}
      </button>
      {onCancel && (
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className={BUTTON}
          style={{ background: 'var(--color-secondary-lighter)', color: 'var(--foreground)', borderRadius: RADIUS }}
        >
          Cancel
        </button>
      )}
    </form>
  );
}
