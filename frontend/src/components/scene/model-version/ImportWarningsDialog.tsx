'use client';

/** Dialog that lists what the import of the version on screen skipped or changed: the problems, then the objects by layer. */

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { ModalShell } from '@/components/ui/ModalShell';
import { groupWarningObjects, summarizeWarnings, type WarningObjects } from '@/lib/model/import-warnings';
import { revisionLabel, useModelStore } from '@/store';
import { MODEL_WARNINGS_VISIBLE_OBJECTS } from '@/utils/constants';

/** Objects of one type on one layer. Only an open group is in the page, and only its first rows until asked for all. */
function ObjectGroup({ group }: { group: WarningObjects }) {
  const [isOpen, setIsOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  const rows = showAll ? group.objects : group.objects.slice(0, MODEL_WARNINGS_VISIBLE_OBJECTS);
  return (
    <div>
      <button type="button" className="mv-row" aria-expanded={isOpen} onClick={() => setIsOpen((open) => !open)}>
        <Chevron size={12} className="flex-shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{group.layer}</span>
        {group.sourceType && <span className="mv-muted">{group.sourceType}</span>}
        <span className="mv-tag mv-tag--neutral tabular-nums">{group.objects.length.toLocaleString('en')}</span>
      </button>
      {isOpen && (
        <ul className="mv-warning-objects">
          {rows.map((object, index) => (
            <li key={index} className="flex gap-2">
              <span className="min-w-0 flex-1 truncate">{object.name}</span>
              <span className="mv-hint">{object.problem}</span>
            </li>
          ))}
          {rows.length < group.objects.length && (
            <li>
              <button type="button" className="mv-btn" onClick={() => setShowAll(true)}>
                Show all {group.objects.length.toLocaleString('en')}
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * Usage:
 * ```tsx
 * {dialog === 'warnings' && <ImportWarningsDialog onClose={close} />}
 * ```
 */
export function ImportWarningsDialog({ onClose }: { onClose: () => void }) {
  const manifest = useModelStore((s) => s.manifest);
  const label = useModelStore((s) => revisionLabel(s.versions, s.loadedRevision));
  const result = useModelStore((s) => s.upload?.result ?? null);
  const isOwnResult = result?.project_id === manifest?.project_id && result?.revision === manifest?.revision;
  const problems = useMemo(
    () => summarizeWarnings(
      manifest?.warnings ?? [],
      // A project file import sends no warnings of its own.
      isOwnResult && result && 'warnings' in result ? result.warnings : undefined,
    ),
    [manifest, result, isOwnResult],
  );
  const groups = useMemo(() => groupWarningObjects(manifest?.warnings ?? [], manifest?.layers ?? []), [manifest]);

  return (
    <ModalShell title={`Import warnings of ${label}`} onClose={onClose}>
      <div className="card-stack--md text-xs">
        {problems.length === 0 && <p className="mv-muted">Everything in the file was imported.</p>}
        {problems.map((problem) => (
          <div key={`${problem.code}:${problem.sourceType}`} className="mv-warning-box">
            <p className="font-semibold">
              {problem.title}: {problem.count.toLocaleString('en')} object{problem.count === 1 ? '' : 's'}
              {problem.sourceType && ` (${problem.sourceType})`}
            </p>
            {problem.remedy}
          </div>
        ))}
        {groups.length > 0 && (
          <div>
            <p className="mv-hint">Objects by layer and type</p>
            {groups.map((group) => <ObjectGroup key={group.key} group={group} />)}
          </div>
        )}
      </div>
    </ModalShell>
  );
}
