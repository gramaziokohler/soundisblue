'use client';

/**
 * Import of a compas_acoustics simulation bundle (.zip) into the open project: the chunked upload (kind
 * `simulation`, the client model files use), the `simulation_import` job, then `applySimulationImport`. The job is
 * recorded for in-flight recovery: after a refresh `useJobRecovery` applies its result.
 *
 * Owned by `SimulationImportHost`, which stays mounted, so closing the dialog does not stop an import.
 */

import { useCallback, useRef, useState } from 'react';
import { applySimulationImport } from '@/lib/acoustics/apply-simulation-import';
import { recordInflightJob, removeInflightJob } from '@/lib/job-tracker';
import { uploadModelFile, waitForJob } from '@/lib/model/model-upload';
import { apiService } from '@/services/api';
import { SIMULATION_IMPORT } from '@/utils/constants';

type SimulationImportPhase = 'idle' | 'uploading' | 'importing' | 'done' | 'error';

export interface SimulationImportState {
  phase: SimulationImportPhase;
  fileName: string | null;
  sentBytes: number;
  totalBytes: number;
  /** 0 to 100, of the job. */
  progress: number;
  statusText: string;
  /** False when the result was not applied: another project was opened meanwhile. */
  applied: boolean;
  warnings: string[];
  error: string | null;
}

const IDLE: SimulationImportState = {
  phase: 'idle', fileName: null, sentBytes: 0, totalBytes: 0, progress: 0, statusText: '', applied: false,
  warnings: [], error: null,
};

const JOB_MESSAGES = {
  failed: 'The simulation could not be imported.',
  cancelled: 'The import was cancelled.',
  noResult: 'The import ended without a result.',
};

interface Run {
  controller: AbortController;
  uploadId: string | null;
  jobId: string | null;
}

export function useSimulationImport(projectId: string | null): {
  state: SimulationImportState;
  isBusy: boolean;
  importFile: (file: File) => Promise<void>;
  cancel: () => void;
  reset: () => void;
} {
  const [state, setState] = useState<SimulationImportState>(IDLE);
  const runRef = useRef<Run | null>(null);
  const isBusy = state.phase === 'uploading' || state.phase === 'importing';

  const importFile = useCallback(async (file: File) => {
    if (runRef.current) return;
    if (!projectId) {
      setState({ ...IDLE, phase: 'error', fileName: file.name, error: 'Open a project to import a simulation into.' });
      return;
    }
    if (!file.name.toLowerCase().endsWith(SIMULATION_IMPORT.EXTENSION)) {
      setState({ ...IDLE, phase: 'error', fileName: file.name, error: 'Choose the .zip file that compas_acoustics exported.' });
      return;
    }
    const run: Run = { controller: new AbortController(), uploadId: null, jobId: null };
    runRef.current = run;
    const { signal } = run.controller;
    const patch = (change: Partial<SimulationImportState>) => {
      if (runRef.current === run) setState((s) => ({ ...s, ...change }));
    };
    setState({ ...IDLE, phase: 'uploading', fileName: file.name, totalBytes: file.size });
    try {
      const queued = await uploadModelFile(apiService, file, {
        kind: 'simulation',
        projectId,
        signal,
        onStarted: (uploadId) => { run.uploadId = uploadId; },
        onProgress: (sentBytes) => patch({ sentBytes }),
      });
      run.jobId = queued.jobId;
      recordInflightJob(queued.jobId, 'simulation_import');
      patch({ phase: 'importing', statusText: 'Queued…' });
      const result = await waitForJob(apiService.getSimulationImportJob, queued.jobId, {
        signal,
        messages: JOB_MESSAGES,
        onStatus: (job) => patch({ progress: job.progress, statusText: job.status_text }),
      });
      removeInflightJob(queued.jobId);
      const outcome = await applySimulationImport(result);
      patch({ phase: 'done', progress: 100, applied: outcome.applied, warnings: outcome.warnings });
    } catch (error) {
      if (run.jobId && !signal.aborted) removeInflightJob(run.jobId);
      if (!signal.aborted) {
        patch({ phase: 'error', error: error instanceof Error ? error.message : JOB_MESSAGES.failed });
      }
    } finally {
      if (runRef.current === run) runRef.current = null;
    }
  }, [projectId]);

  const cancel = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    runRef.current = null;
    run.controller.abort();
    if (run.jobId) {
      removeInflightJob(run.jobId);
      void apiService.cancelModelImport(run.jobId).catch(() => undefined);
    }
    if (run.uploadId) void apiService.discardUpload(run.uploadId).catch(() => undefined);
    setState(IDLE);
  }, []);

  const reset = useCallback(() => {
    if (!runRef.current) setState(IDLE);
  }, []);

  return { state, isBusy, importFile, cancel, reset };
}
