/**
 * Connection to a project's event stream (plan §2.7), without React: reconnects with backoff and
 * hands on only the newest head of a burst. The server sends the current head first on every
 * connection, so nothing is lost while disconnected.
 */

import { backoffDelay } from '@/utils/backoff';
import type { ProjectBusyReason } from '@/types';
import { PROJECT_EVENTS } from '@/utils/constants';

/** `busy`: the server refused the stream (no room, or too many tabs); the reason goes with it. */
export type ProjectEventsStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'busy';

/** The part of `EventSource` used here. */
export interface ProjectEventSource {
  addEventListener: (type: string, listener: (event: MessageEvent<string>) => void) => void;
  close: () => void;
}

export interface ProjectEventsOptions {
  open: () => ProjectEventSource;
  /** Newest head revision since the last call. Not called while the project has no model. */
  onHead: (revision: number) => void;
  onStatus: (status: ProjectEventsStatus, busyReason?: ProjectBusyReason) => void;
  /** Runs before each automatic reconnect, e.g. to renew an expired login: an error event does not say why. */
  beforeReconnect?: () => Promise<void>;
}

export interface ProjectEventsConnection {
  /** Connect now instead of waiting for the next attempt. */
  reconnect: () => void;
  close: () => void;
}

/** `revision` of a `model.head` or `model.revision` event; null without a model or when unreadable. */
function readRevision(data: string): number | null {
  try {
    const event: unknown = JSON.parse(data);
    if (typeof event !== 'object' || event === null || !('revision' in event)) return null;
    return typeof event.revision === 'number' ? event.revision : null;
  } catch {
    console.warn('[projectEvents] unreadable event:', data);
    return null;
  }
}

/**
 * A refusal (`busy` event, `ProjectBusyEvent`): why, and how long to wait. An unreadable one counts as a full
 * server and waits the fallback, so a refused tab never asks faster than the server wants.
 */
function readBusy(data: string): { reason: ProjectBusyReason; retryMs: number } {
  let reason: ProjectBusyReason = 'server_busy';
  let retryMs: number = PROJECT_EVENTS.BUSY_RETRY_FALLBACK_MS;
  try {
    const event: unknown = JSON.parse(data);
    if (typeof event === 'object' && event !== null) {
      if ('reason' in event && event.reason === 'too_many_tabs') reason = 'too_many_tabs';
      if ('retry_ms' in event && typeof event.retry_ms === 'number' && event.retry_ms > 0) retryMs = event.retry_ms;
    }
  } catch {
    console.warn('[projectEvents] unreadable busy event:', data);
  }
  return { reason, retryMs };
}

export function connectProjectEvents({
  open,
  onHead,
  onStatus,
  beforeReconnect,
}: ProjectEventsOptions): ProjectEventsConnection {
  let source: ProjectEventSource | null = null;
  let failures = 0;
  let closed = false;
  let newest: number | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let burstTimer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    clearTimeout(burstTimer);
    burstTimer = undefined;
    const revision = newest;
    newest = null;
    if (revision !== null) onHead(revision);
  };

  const note = (data: string) => {
    const revision = readRevision(data);
    if (revision !== null) newest = Math.max(newest ?? 0, revision);
  };

  const scheduleReconnect = (delayMs: number) => {
    clearTimeout(retryTimer);
    const retry = beforeReconnect
      ? () => void beforeReconnect().finally(() => {
          if (!closed) connect();
        })
      : connect;
    retryTimer = setTimeout(retry, delayMs);
  };

  const connect = () => {
    clearTimeout(retryTimer);
    source?.close();
    const current = open();
    source = current;
    const listen = (type: string, handle: (data: string) => void) =>
      current.addEventListener(type, (event) => {
        if (!closed && source === current) handle(event.data);
      });

    listen(PROJECT_EVENTS.HEAD, (data) => {
      failures = 0;
      onStatus('open');
      note(data);
      flush();
    });
    // A fixed window from the first event of a burst: a live session that never pauses still gets through.
    listen(PROJECT_EVENTS.REVISION, (data) => {
      note(data);
      burstTimer ??= setTimeout(flush, PROJECT_EVENTS.BURST_WINDOW_MS);
    });
    // The browser retries a dropped stream by itself, but gives up after an HTTP error (a restarting
    // server behind the proxy), so every reconnect is done here.
    listen('error', () => {
      current.close();
      onStatus('reconnecting');
      scheduleReconnect(backoffDelay(failures, PROJECT_EVENTS));
      failures += 1;
    });
    // The server has no room (or the user too many tabs) and answers with one event, then ends the response.
    // That end reaches `error` too: forgetting the source here makes the retry below the only one. The refusal
    // is not a failure, so it leaves the error delay alone: the head of a later connection starts it over.
    listen(PROJECT_EVENTS.BUSY, (data) => {
      const { reason, retryMs } = readBusy(data);
      current.close();
      source = null;
      onStatus('busy', reason);
      scheduleReconnect(Math.round(retryMs * (1 + Math.random() * PROJECT_EVENTS.BUSY_JITTER)));
    });
  };

  onStatus('connecting');
  connect();

  return {
    reconnect: () => {
      if (closed) return;
      failures = 0;
      onStatus('connecting');
      connect();
    },
    close: () => {
      closed = true;
      clearTimeout(retryTimer);
      clearTimeout(burstTimer);
      source?.close();
    },
  };
}
