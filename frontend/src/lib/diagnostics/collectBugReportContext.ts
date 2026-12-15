/** Builds the diagnostics snapshot (URL, UI state, jobs, logs, failed requests) attached to a bug report. */

import packageJson from '../../../package.json';
import { useErrorsStore, useUIStore } from '@/store';
import { getStoredJobs } from '@/lib/job-tracker';
import { getDiagnosticsSnapshot } from '@/lib/diagnostics/diagnosticsBuffer';
import { BUG_REPORT, LOCAL_PROJECT } from '@/utils/constants';
import type { BugReportContext } from '@/types';

/**
 * Build the diagnostics snapshot attached to a bug report.
 *
 * Base fields (URL, model, UI mode, browser, viewport) locate the report;
 * recent notifications, in-flight jobs, console errors, and failed API
 * requests help reproduce it.
 */
export function collectBugReportContext(): BugReportContext {
  const url = new URL(window.location.href);
  const context: BugReportContext = {
    page_url: url.toString(),
    project_id: url.searchParams.get(LOCAL_PROJECT.QUERY_PARAM),
    user_agent: navigator.userAgent,
    app_version: packageJson.version,
    ui_mode: useUIStore.getState().uiMode,
    viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
    language: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    client_time: new Date().toISOString(),
  };

  const { logs, failedRequests } = getDiagnosticsSnapshot();
  context.notifications = useErrorsStore
    .getState()
    .notifications.slice(-BUG_REPORT.NOTIFICATIONS_MAX)
    .map(({ type, message, timestamp }) => ({ type, message, timestamp }));
  context.inflight_jobs = getStoredJobs().map(({ jobId, jobType, timestamp }) => ({ jobId, jobType, timestamp }));
  context.logs = logs;
  context.failed_requests = failedRequests;
  return context;
}

/** Counts shown in the panel's "what's included" note. */
export function summarizeDiagnostics(): { logs: number; failedRequests: number; notifications: number } {
  const { logs, failedRequests } = getDiagnosticsSnapshot();
  return {
    logs: logs.length,
    failedRequests: failedRequests.length,
    notifications: Math.min(useErrorsStore.getState().notifications.length, BUG_REPORT.NOTIFICATIONS_MAX),
  };
}
