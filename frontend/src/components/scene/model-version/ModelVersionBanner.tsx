'use client';

/** Strip at the top of the viewer that announces a loaded or a newer model version and offers review or load. */

import { findRevision, revisionLabel, useModelStore } from '@/store';
import { useLiveVersionImpact } from '@/hooks/useVersionImpact';
import { formatRelativeTime } from '@/components/scene/modelBrowserShared';
import { CloseIcon } from '@/components/ui/Card';
import type { ProjectRevisionInfo } from '@/types';

function byline(version: ProjectRevisionInfo | null): string {
  const parts = version ? [version.file_name, formatRelativeTime(version.created_at)].filter(Boolean) : [];
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/**
 * ModelVersionBanner
 *
 * Non-blocking strip at the top of the viewer:
 *  - "vN was loaded … X acoustic surfaces changed since …" with Review changes and Go back to vM, after a switch, or
 *    on open when the model moved on since the scene was last saved;
 *  - "vN is available" with Load vN, while an older version is viewed.
 */
export function ModelVersionBanner() {
  const banner = useModelStore((s) => s.banner);
  const versions = useModelStore((s) => s.versions);
  const loaded = banner?.kind === 'loaded' ? banner : null;
  const impact = useLiveVersionImpact(loaded?.fromRevision ?? null, loaded?.toRevision ?? null);

  if (!banner) return null;
  const { viewRevision, openReview, dismissBanner } = useModelStore.getState();

  if (banner.kind === 'published') {
    const label = revisionLabel(versions, banner.revision);
    return (
      <div className="mv-banner mv-banner--info pointer-events-auto" role="status">
        <span className="flex-1">
          A newer version is available: {label}{byline(findRevision(versions, banner.revision))}.
        </span>
        <button type="button" className="mv-btn mv-btn--primary" onClick={() => viewRevision(banner.revision)}>
          Load {label}
        </button>
        <button type="button" className="mv-btn mv-btn--icon" aria-label="Dismiss" onClick={dismissBanner}>
          <CloseIcon />
        </button>
      </div>
    );
  }

  const { fromRevision, toRevision, reason } = banner;
  const from = findRevision(versions, fromRevision);
  const fromLabel = revisionLabel(versions, fromRevision);
  const since = reason === 'session' ? 'since your last session' : `since ${fromLabel}`;
  const report = impact?.report ?? null;
  const changed = report ? report.region_counts.changed + report.region_counts.added + report.region_counts.removed : 0;
  const issues = report?.placements?.length ?? 0;
  const quiet = report !== null && changed === 0 && issues === 0;

  let summary: string;
  if (impact?.status === 'error') summary = `Couldn't compare with ${fromLabel}.`;
  else if (!report) summary = `Comparing with ${fromLabel}…`;
  else if (quiet) summary = `No acoustic changes above tolerance ${since}.`;
  else {
    const parts: string[] = [];
    if (changed > 0) parts.push(`${changed} acoustic surface${changed === 1 ? '' : 's'} changed ${since}`);
    if (issues > 0) parts.push(`${issues} listener or sound placement issue${issues === 1 ? '' : 's'}`);
    summary = `${parts.join(', ')}.`;
  }
  const button = quiet ? 'mv-btn' : 'mv-btn mv-btn--on-warning';

  return (
    <div className={`mv-banner pointer-events-auto${quiet ? ' mv-banner--info' : ''}`} role="status">
      <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={{ flexShrink: 0 }}>
        <circle cx="12" cy="12" r="3" />
        <line x1="3" y1="12" x2="9" y2="12" />
        <line x1="15" y1="12" x2="21" y2="12" />
      </svg>
      <span className="flex-1">
        {revisionLabel(versions, toRevision)} was loaded{byline(findRevision(versions, toRevision))}. {summary}
      </span>
      <button type="button" className={button} onClick={() => openReview(fromRevision, toRevision)}>
        Review changes
      </button>
      {from && !from.geometry_deleted && (
        <button type="button" className={button} onClick={() => viewRevision(fromRevision)}>
          Go back to {fromLabel}
        </button>
      )}
      <button type="button" className="mv-btn mv-btn--icon" aria-label="Dismiss" onClick={dismissBanner}>
        <CloseIcon />
      </button>
    </div>
  );
}
