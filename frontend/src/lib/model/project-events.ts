/**
 * Connection to a project's event stream (plan §2.7), without React: reconnects with backoff and
 * hands on only the newest head of a burst. The server sends the current head first on every
 * connection, so nothing is lost while disconnected.
 */

import type { LiveSessionInfo } from '@/types';
import { backoffDelay } from '@/utils/backoff';
import { PROJECT_EVENTS } from '@/utils/constants';

export type ProjectEventsStatus = 'idle' | 'connecting' | 'open' | 'reconnecting';

/** The part of `EventSource` used here. */
export interface ProjectEventSource {
  addEventListener: (type: string, listener: (event: MessageEvent<string>) => void) => void;
  close: () => void;
}

export interface ProjectEventsOptions {
  open: () => ProjectEventSource;
  /**
   * Newest head revision since the last call. Not called while the project has no model. `inPlace`: every revision
   * since the last call replaced its parent within the same version (a live Rhino session), see `readRevision`.
   */
  onHead: (revision: number, inPlace: boolean) => void;
  onStatus: (status: ProjectEventsStatus) => void;
  /** A connection opened (its first event arrived). Events missed while disconnected are not replayed. */
  onConnected?: () => void;
  /** A live Rhino session started, renamed its document, ended or expired. */
  onPluginSession?: (session: LiveSessionInfo) => void;
}

export interface ProjectEventsConnection {
  /** Connect now instead of waiting for the next attempt. */
  reconnect: () => void;
  close: () => void;
}

function parse(data: string): object | null {
  try {
    const event: unknown = JSON.parse(data);
    return typeof event === 'object' && event !== null ? event : null;
  } catch {
    console.warn('[projectEvents] unreadable event:', data);
    return null;
  }
}

/**
 * `revision` of a `model.head` or `model.revision` event (null without a model or when unreadable), and whether it
 * replaced its parent in place: only a `model.revision` says so, a head never does.
 */
function readRevision(data: string): { revision: number; inPlace: boolean } | null {
  const event = parse(data);
  if (!event || !('revision' in event) || typeof event.revision !== 'number') return null;
  return { revision: event.revision, inPlace: 'in_place' in event && event.in_place === true };
}

function readPluginSession(data: string): LiveSessionInfo | null {
  const event = parse(data);
  if (!event || !('active' in event) || typeof event.active !== 'boolean') return null;
  return {
    active: event.active,
    device_name: 'device_name' in event && typeof event.device_name === 'string' ? event.device_name : null,
    doc_name: 'doc_name' in event && typeof event.doc_name === 'string' ? event.doc_name : null,
  };
}

export function connectProjectEvents({
  open, onHead, onStatus, onConnected, onPluginSession,
}: ProjectEventsOptions): ProjectEventsConnection {
  let source: ProjectEventSource | null = null;
  let failures = 0;
  let closed = false;
  let newest: number | null = null;
  /** Every revision noted since the last flush was in place. */
  let allInPlace = true;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let burstTimer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    clearTimeout(burstTimer);
    burstTimer = undefined;
    const revision = newest;
    const inPlace = allInPlace;
    newest = null;
    allInPlace = true;
    if (revision !== null) onHead(revision, inPlace);
  };

  const note = (data: string) => {
    const read = readRevision(data);
    if (read === null) return;
    newest = Math.max(newest ?? 0, read.revision);
    allInPlace &&= read.inPlace;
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
      onConnected?.();
    });
    listen(PROJECT_EVENTS.PLUGIN_SESSION, (data) => {
      const session = readPluginSession(data);
      if (session) onPluginSession?.(session);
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
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, backoffDelay(failures, PROJECT_EVENTS));
      failures += 1;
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
