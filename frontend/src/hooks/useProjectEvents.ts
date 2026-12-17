'use client';

/** Hook that feeds the open project's model events into `modelStore`, so every new head reaches the viewer. */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  connectProjectEvents,
  type ProjectEventsConnection,
  type ProjectEventsOptions,
  type ProjectEventsStatus,
} from '@/lib/model/project-events';
import { apiService } from '@/services/api';
import { checkSession } from '@/services/backendFetch';
import { useModelStore } from '@/store';
import { isShareViewActive } from '@/store/shareViewStore';

interface ProjectEvents {
  /** `idle`: no project is open, or this is the share view, which has no live updates. */
  state: { status: ProjectEventsStatus };
  methods: {
    /** Connect now instead of waiting for the next automatic attempt. */
    reconnect: () => void;
  };
}

/** Keep a stream open for whichever project `modelStore` has open, until `close`. Exported for its test. */
export function followOpenProject(onStatus: ProjectEventsOptions['onStatus']): ProjectEventsConnection {
  /** Also tells the store, which the notice about a refused stream reads. */
  const report: ProjectEventsOptions['onStatus'] = (...args) => {
    const [status, busyReason] = args;
    useModelStore.getState().setEventsBusy(status === 'busy' ? (busyReason ?? 'server_busy') : null);
    onStatus(...args);
  };
  let connection: ProjectEventsConnection | null = null;
  let projectId: string | null = null;

  const follow = (nextId: string | null) => {
    if (nextId === projectId) return;
    projectId = nextId;
    connection?.close();
    connection = nextId
      ? connectProjectEvents({
          open: () => apiService.openProjectEvents(nextId),
          onHead: (revision) => useModelStore.getState().receiveHead(nextId, revision),
          onStatus: report,
          beforeReconnect: checkSession,
        })
      : null;
    if (!nextId) report('idle');
  };

  // The share view is set before the app mounts and never changes afterwards.
  if (isShareViewActive()) return { reconnect: () => {}, close: () => {} };
  follow(useModelStore.getState().project?.project_id ?? null);
  const unsubscribe = useModelStore.subscribe((s) => follow(s.project?.project_id ?? null));
  return {
    reconnect: () => connection?.reconnect(),
    close: () => {
      unsubscribe();
      connection?.close();
      useModelStore.getState().setEventsBusy(null);
    },
  };
}

/** Mount once. Opening another project or unmounting closes the stream. */
export function useProjectEvents(): ProjectEvents {
  const [status, setStatus] = useState<ProjectEventsStatus>('idle');
  const connectionRef = useRef<ProjectEventsConnection | null>(null);

  useEffect(() => {
    const connection = followOpenProject(setStatus);
    connectionRef.current = connection;
    return () => connection.close();
  }, []);

  const reconnect = useCallback(() => connectionRef.current?.reconnect(), []);

  return { state: { status }, methods: { reconnect } };
}
