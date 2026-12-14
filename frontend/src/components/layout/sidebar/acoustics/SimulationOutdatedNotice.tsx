'use client';

/** Notice on a completed simulation card whose acoustic objects changed since the model version it ran on. */

import { useAcousticMaterialStore, useModelStore, findRevision, revisionLabel } from '@/store';
import { useCanEdit } from '@/hooks/useCanEdit';
import { useSimulationModelState } from '@/hooks/useVersionImpact';
import { assignedMaterialId, formatRelativeChange, regionChanges } from '@/utils/modelVersionImpact';
import type { SimulationConfig } from '@/types/acoustics';
import { geometryIdsFor } from '@/components/scene/model-version/reviewActions';

interface SimulationOutdatedNoticeProps {
  config: SimulationConfig;
  /** Re-run this card on the loaded version. */
  onRerun: () => void;
}

/**
 * SimulationOutdatedNotice
 *
 * Shown on a completed simulation card that ran on another version of the model. When its acoustic objects changed
 * above tolerance the results stay playable, with a warning and actions: re-run on the loaded version, review the
 * changes, or load the version it ran on to compare. Without such a change it only notes the version it ran on.
 *
 * Usage:
 * ```tsx
 * <SimulationOutdatedNotice config={config} onRerun={() => run(index)} />
 * ```
 */
export function SimulationOutdatedNotice({ config, onRerun }: SimulationOutdatedNoticeProps) {
  const { state, impact, checkAgain } = useSimulationModelState(config);
  const versions = useModelStore((s) => s.versions);
  const loadedRevision = useModelStore((s) => s.loadedRevision);
  const materialAssignments = useAcousticMaterialStore((s) => s.materialAssignments);
  const canEdit = useCanEdit();

  const ranOnRevision = config.simulatedRevision;
  if (state === 'current' || state === 'checking' || ranOnRevision === undefined || loadedRevision === null) return null;
  const ranOnVersion = findRevision(versions, ranOnRevision);
  const ranOn = revisionLabel(versions, ranOnRevision);
  const loadedLabel = revisionLabel(versions, loadedRevision);
  const rerun = canEdit && (
    <button type="button" className="mv-btn mv-btn--primary" onClick={onRerun}>Re-run on {loadedLabel}</button>
  );

  if (state === 'unchanged') {
    return <p className="mv-hint">Simulated on {ranOn} · no acoustic change above tolerance since.</p>;
  }
  const report = impact?.report;
  if (state === 'unknown' || !report) {
    return (
      <div className="card-stack">
        <div className="mv-warning-box">
          Simulated on {ranOn}. The model may have changed since this run: the two versions could not be compared.
        </div>
        <div className="flex flex-wrap gap-1.5">
          {rerun}
          {impact && <button type="button" className="mv-btn" onClick={checkAgain}>Compare again</button>}
        </div>
      </div>
    );
  }

  const changes = regionChanges(report);
  const unassigned = changes
    .filter((o) => o.status === 'added' && !assignedMaterialId(o, materialAssignments, geometryIdsFor(o.raw_ids)))
    .length;
  const { before, after } = report.region;
  const details = [
    `${changes.length} surface${changes.length === 1 ? '' : 's'}`,
    unassigned > 0 ? `${unassigned} new without material` : null,
    before.bounding_volume_m3 !== after.bounding_volume_m3
      ? `volume ${formatRelativeChange(before.bounding_volume_m3, after.bounding_volume_m3)}`
      : null,
  ].filter(Boolean).join(', ');
  const { openReview, viewRevision } = useModelStore.getState();

  return (
    <div className="card-stack">
      <div className="mv-warning-box">
        <p className="font-semibold">Model changed since this run</p>
        Simulated on {ranOn}. Geometry changed above tolerance: {details}. You&apos;re hearing the {ranOn} acoustics.
      </div>
      <div className="flex flex-wrap gap-1.5">
        {rerun}
        {canEdit && (
          <button type="button" className="mv-btn" onClick={() => openReview(ranOnRevision, loadedRevision)}>
            Show changes
          </button>
        )}
        {ranOnVersion && !ranOnVersion.geometry_deleted && (
          <button type="button" className="mv-btn" onClick={() => viewRevision(ranOnRevision)}>
            Load {ranOn} to compare
          </button>
        )}
      </div>
    </div>
  );
}
