'use client';

/** Modal that copies chosen sound scenes of the open project into another project. */

import React, { useEffect, useMemo, useState } from 'react';
import { apiService } from '@/services/api';
import { useModelStore, useSceneWorkflowStore, useUIStore, notifyError } from '@/store';
import { useSoundScenes } from '@/hooks/useSoundScenes';
import { useSendScenes } from '@/hooks/useSendScenes';
import { formatRelativeTime } from '@/components/scene/modelBrowserShared';
import { Checkbox } from '@/components/ui/Checkbox';
import { HoverTip } from '@/components/ui/HoverTip';
import { Spinner } from '@/components/ui/Spinner';
import { Notice } from '@/components/ui/Notice';
import { SCENE_TRANSFER, UI_BORDER_RADIUS } from '@/utils/constants';
import { isSceneRunActive } from '@/utils/sceneWorkflow';
import type { ProjectInfo } from '@/types';
import type { SendScenesResponse } from '@/types/sceneTransfer';

interface SendScenesModalProps {
  open: boolean;
  /** Save the open project; resolves with its last save, or null when that failed. */
  flushSave: () => Promise<number | null>;
  onClose: () => void;
  /** "Open project" action of the success message. */
  onOpenProject: (project: ProjectInfo) => void;
}

const BUTTON_BASE = 'py-1.5 text-xs font-medium rounded transition-colors disabled:opacity-40';
const PRIMARY_BUTTON_STYLE: React.CSSProperties = {
  background: 'var(--color-primary)',
  color: 'var(--color-on-blue)',
  borderRadius: `${UI_BORDER_RADIUS.SM}px`,
};
const SECONDARY_BUTTON_STYLE: React.CSSProperties = {
  background: 'var(--color-secondary-lighter)',
  color: 'var(--foreground)',
  borderRadius: `${UI_BORDER_RADIUS.SM}px`,
};
const LIST_STYLE: React.CSSProperties = {
  maxHeight: SCENE_TRANSFER.LIST_MAX_HEIGHT_PX,
  overflowY: 'auto',
  border: '1px solid var(--color-overlay-border)',
  borderRadius: `${UI_BORDER_RADIUS.SM}px`,
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** One selectable row (checkbox for scenes, radio dot for the target). */
function SelectRow({
  selected,
  disabled = false,
  control,
  title,
  hint,
  onToggle,
}: {
  selected: boolean;
  disabled?: boolean;
  control: 'checkbox' | 'radio';
  title: string;
  hint?: string;
  onToggle: () => void;
}) {
  return (
    <div
      role={control === 'radio' ? 'radio' : undefined}
      aria-checked={control === 'radio' ? selected : undefined}
      aria-disabled={disabled}
      tabIndex={control === 'radio' && !disabled ? 0 : undefined}
      onClick={() => { if (!disabled) onToggle(); }}
      onKeyDown={(e) => {
        if (!disabled && control === 'radio' && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onToggle();
        }
      }}
      className="flex items-center gap-2 px-2 py-1.5 transition-colors hover:bg-secondary-lighter"
      style={{
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        background: selected && control === 'radio' ? 'var(--color-primary-lighter)' : undefined,
      }}
    >
      {control === 'checkbox' ? (
        <Checkbox checked={selected} disabled={disabled} onChange={onToggle} label={title} size={14} />
      ) : (
        <span
          aria-hidden="true"
          className="shrink-0 rounded-full"
          style={{
            width: 12,
            height: 12,
            border: `1px solid ${selected ? 'var(--color-primary)' : 'var(--color-border-strong)'}`,
            boxShadow: selected ? 'inset 0 0 0 3px var(--color-primary)' : undefined,
          }}
        />
      )}
      <span className="min-w-0 flex-1">
        <HoverTip label={title} onlyWhenTruncated>
          <span className="block text-xs text-foreground truncate">{title}</span>
        </HoverTip>
        {hint && <span className="block text-[11px] text-secondary-hover truncate">{hint}</span>}
      </span>
    </div>
  );
}

function SendScenesDialog({ flushSave, onClose, onOpenProject }: Omit<SendScenesModalProps, 'open'>) {
  const scenes = useSoundScenes();
  const runs = useSceneWorkflowStore((s) => s.runs);
  const source = useModelStore((s) => s.project);
  const sourceId = source?.project_id ?? null;
  const { send, isSending, error: sendError } = useSendScenes({ projectId: sourceId, flushSave });

  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  useEffect(() => {
    apiService.listProjects().then(setProjects, (err: unknown) => {
      setListError(err instanceof Error ? err.message : String(err));
    });
  }, []);

  const isRunning = (usageIndex: number) => isSceneRunActive(runs[usageIndex]);

  // Preselect the scene that is shown (powered) right now, if it can be sent.
  const [selectedScenes, setSelectedScenes] = useState<Set<number>>(() => {
    const active = useUIStore.getState().activeSoundParentIndex;
    const initial = new Set<number>();
    if (active !== null && scenes.some((s) => s.usageIndex === active) && !isRunning(active)) initial.add(active);
    return initial;
  });
  const [targetId, setTargetId] = useState<string | null>(null);
  const [keepPositions, setKeepPositions] = useState(false);

  const targets = useMemo(() => (projects ?? []).filter((p) => p.project_id !== sourceId), [projects, sourceId]);
  const target = targets.find((t) => t.project_id === targetId) ?? null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSending) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, isSending]);

  const toggleScene = (usageIndex: number) =>
    setSelectedScenes((prev) => {
      const next = new Set(prev);
      if (next.has(usageIndex)) next.delete(usageIndex);
      else next.add(usageIndex);
      return next;
    });

  const selectTarget = (t: ProjectInfo) => {
    setTargetId(t.project_id);
    // Two projects without a model share the same sandbox room, so positions still fit.
    setKeepPositions(source?.model_revision == null && t.model_revision === null);
  };

  const notifySent = (t: ProjectInfo, result: SendScenesResponse) => {
    const missing = result.missing_audio_filenames.length;
    const message =
      `Sent ${plural(result.scenes_sent, 'scene')} (${plural(result.sounds_sent, 'sound')}) to “${t.name}”.` +
      (missing > 0 ? ` ${plural(missing, 'audio file')} could not be found and were skipped.` : '');
    notifyError(message, missing > 0 ? 'warning' : 'info', { label: SCENE_TRANSFER.OPEN_PROJECT, onClick: () => onOpenProject(t) });
  };

  const handleSend = async () => {
    if (!target) return;
    const usageIndices = scenes.map((s) => s.usageIndex).filter((u) => selectedScenes.has(u) && !isRunning(u));
    const result = await send(target.project_id, usageIndices, keepPositions);
    if (!result) return;
    notifySent(target, result);
    onClose();
  };

  const sendable = scenes.some((s) => selectedScenes.has(s.usageIndex) && !isRunning(s.usageIndex));
  const canSend = sendable && !!target && !isSending;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={SCENE_TRANSFER.TITLE}
      className="absolute inset-0 z-50 flex items-center justify-center pointer-events-auto"
      style={{ backgroundColor: 'color-mix(in srgb, var(--background) 62%, transparent)' }}
      onClick={() => { if (!isSending) onClose(); }}
    >
      <div
        className="frosted-surface backdrop-blur-lg backdrop-saturate-150 shadow-lg flex flex-col gap-3"
        style={{
          width: 'min(92vw, 26rem)',
          border: '1px solid var(--color-overlay-border)',
          borderRadius: `${UI_BORDER_RADIUS.MD}px`,
          background: 'var(--color-overlay-bg)',
          padding: 14,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-sm font-semibold text-foreground">{SCENE_TRANSFER.TITLE}</p>

        <div>
          <p className="text-[11px] font-medium text-secondary-hover mb-1">{SCENE_TRANSFER.SCENES_LABEL}</p>
          <div style={LIST_STYLE}>
            {scenes.map((scene) => {
              const running = isRunning(scene.usageIndex);
              return (
                <SelectRow
                  key={scene.usageIndex}
                  control="checkbox"
                  selected={selectedScenes.has(scene.usageIndex) && !running}
                  disabled={running || isSending}
                  title={scene.title}
                  hint={running ? SCENE_TRANSFER.STILL_GENERATING : plural(scene.soundCount, 'sound')}
                  onToggle={() => toggleScene(scene.usageIndex)}
                />
              );
            })}
          </div>
        </div>

        <div>
          <p className="text-[11px] font-medium text-secondary-hover mb-1">{SCENE_TRANSFER.TARGET_LABEL}</p>
          <div role="radiogroup" aria-label={SCENE_TRANSFER.TARGET_LABEL} style={LIST_STYLE}>
            {!projects && !listError ? (
              <div className="flex items-center gap-2 px-2 py-2 text-xs text-secondary-hover">
                <Spinner size={12} /> Loading projects…
              </div>
            ) : targets.length === 0 ? (
              <p className="px-2 py-2 text-xs text-secondary-hover">{SCENE_TRANSFER.NO_TARGETS}</p>
            ) : (
              targets.map((t) => (
                <SelectRow
                  key={t.project_id}
                  control="radio"
                  selected={t.project_id === targetId}
                  disabled={isSending}
                  title={t.name}
                  hint={`${t.model_revision === null ? 'no model · ' : ''}changed ${formatRelativeTime(t.updated_at)}`}
                  onToggle={() => selectTarget(t)}
                />
              ))
            )}
          </div>
          {listError && <div className="mt-1"><Notice type="error" message={listError} /></div>}
        </div>

        <div className="flex items-start gap-2">
          <Checkbox
            checked={keepPositions}
            disabled={isSending}
            onChange={setKeepPositions}
            label={SCENE_TRANSFER.KEEP_POSITIONS_LABEL}
            size={14}
            className="mt-0.5"
          />
          <div className="min-w-0">
            <p className="text-xs text-foreground">{SCENE_TRANSFER.KEEP_POSITIONS_LABEL}</p>
            <p className="text-[11px] text-secondary-hover">{SCENE_TRANSFER.KEEP_POSITIONS_HINT}</p>
          </div>
        </div>

        <p className="text-[11px] text-secondary-hover opacity-80">{SCENE_TRANSFER.FOOTNOTE}</p>
        {sendError && <Notice type="error" message={sendError} />}

        <div className="flex gap-2">
          <button
            type="button"
            disabled={!canSend}
            onClick={() => void handleSend()}
            className={`flex-1 ${BUTTON_BASE} inline-flex items-center justify-center gap-1.5`}
            style={PRIMARY_BUTTON_STYLE}
          >
            {isSending && <Spinner size={12} />}
            {isSending ? SCENE_TRANSFER.SENDING : SCENE_TRANSFER.SEND}
          </button>
          <button
            type="button"
            disabled={isSending}
            onClick={onClose}
            className={`flex-1 ${BUTTON_BASE}`}
            style={SECONDARY_BUTTON_STYLE}
          >
            {SCENE_TRANSFER.CANCEL}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * SendScenesModal
 *
 * Copies sound scenes of the open project into another one of the user's projects. Opened from the model
 * pill menu. The open project is saved first; the copies lose their object links and are re-placed in front
 * of the camera unless "Keep sound positions" is on.
 *
 * Usage:
 * ```tsx
 * <SendScenesModal open={show} flushSave={flush} onClose={close} onOpenProject={openProject} />
 * ```
 */
export function SendScenesModal({ open, ...props }: SendScenesModalProps) {
  // Mount the dialog only while open, so the project list loads on open.
  if (!open) return null;
  return <SendScenesDialog {...props} />;
}
