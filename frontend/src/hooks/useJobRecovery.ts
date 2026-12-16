'use client';

/** Hook that resumes in-flight sound, LLM, scene-edit and simulation jobs after a page refresh. */

import { useEffect, useRef, useState } from 'react';
import { apiService } from '@/services/api';
import { getStoredJobs, isJobOfPage, removeInflightJob, claimSimulationResult, releaseSimulationResult } from '@/lib/job-tracker';
import {
  useSoundscapeStore,
  beginSoundGeneration,
  endSoundGeneration,
  markRecoveredGenerationCards,
  updateRecoveredGenerationCards,
  clearRecoveredGenerationCards,
  applyRecoveredOrchestrateResult,
  resumeOrchestrateJob,
} from '@/store/soundscapeStore';
import { useSEDStore } from '@/store/sedStore';
import { applyRecoveredLlmResult, resumeLlmJob } from '@/store/analysisStore';
import { recoverSceneEditJob, SCENE_EDIT_JOB_KIND } from '@/store/sceneEditStore';
import { useAcousticsSimulationStore } from '@/store/acousticsSimulationStore';
import { useReceiversStore } from '@/store/receiversStore';
import { useGridListenersStore } from '@/store/gridListenersStore';
import { useAudioControlsStore } from '@/store/audioControlsStore';
import { groupSimulationSources } from '@/utils/positionKey';
import type { SoundDirectivity } from '@/types/directivity';
import { isFreshHomeUrl } from '@/utils/homeStage';
import { progressLanesFromPartial } from '@/utils/progressLanes';
import { waveAdjustmentFrom } from '@/lib/acoustics/hybrid-wave-fit';
import { isShareViewActive } from '@/store/shareViewStore';
import {
  FINISHED_SIMULATION_RECONCILE_INTERVAL_MS,
  JOB_NOT_FOUND_ERROR,
  JOB_RECOVERY_MAX_AGE_MS,
  LOCAL_PROJECT,
} from '@/utils/constants';
import { cardEventId } from '@/utils/config-id';
import { latestAcousticsJobPerCard, shouldApplyFinished, type CardRunState } from '@/utils/acousticsJobRecovery';
import { generatedEventFieldsFromConfig } from '@/utils/event-factory';
import { parseSoundCopyIndex } from '@/lib/audio/utils/variant-sound-id';
import {
  importPyroomIRFiles,
  importPffdtdIRFiles,
  buildSimulationResultsText,
  buildPffdtdSimulationResultsText,
} from '@/utils/acousticMetrics';
import type { FinishedSimulation, JobType, JobRecord } from '@/types';
import type { ActiveJob } from '@/services/api';
import type { PffdtdSimulationConfig, PyroomAcousticsSimulationConfig } from '@/types/acoustics';
import type { PffdtdJobPartial } from '@/types/pffdtd';
import { EMPTY_IR_IMPORT, gridHeatmapsOf } from '@/lib/acoustics/grid-heatmap';
import { applySimulationImport } from '@/lib/acoustics/apply-simulation-import';
import { notifyError } from '@/store/errorsStore';
import type { SimulationImportResult } from '@/types/simulationBundle';

const POLL_INTERVAL_MS = 1500;

/** A job submitted longer ago is neither polled nor recoverable (see JOB_RECOVERY_MAX_AGE_MS). */
function isJobLikelyStillAlive(record: JobRecord): boolean {
  return Date.now() - record.timestamp < JOB_RECOVERY_MAX_AGE_MS;
}

const isAcousticsJob = (jobType: JobType): jobType is 'pyroom' | 'pffdtd' =>
  jobType === 'pyroom' || jobType === 'pffdtd';

/**
 * Find the acoustics simulation card a job belongs to. Prefers the stable
 * `configId` recorded at submission; falls back to the persisted run id
 * (`currentSimulationRunId`) and finally the completed simulation id — so both
 * local records and backend-discovered jobs reattach after a window close.
 */
function findAcousticsConfigIndex(jobId: string, simulationId: string, record: JobRecord): number {
  const { simulationConfigs } = useAcousticsSimulationStore.getState();
  if (simulationConfigs.length === 0) return -1;

  const configId = record.meta?.configId;
  if (configId) {
    const byId = simulationConfigs.findIndex((c) => c.id === configId);
    if (byId >= 0) return byId;
  }

  const byRunId = simulationConfigs.findIndex(
    (c) => (c as { currentSimulationRunId?: string | null }).currentSimulationRunId === jobId,
  );
  if (byRunId >= 0) return byRunId;

  return simulationConfigs.findIndex((c) => {
    const sid = (c as { currentSimulationId?: string | null }).currentSimulationId;
    return sid != null && (sid === simulationId || sid === jobId);
  });
}

/**
 * Wait (briefly) for the matching simulation card to exist. On a cold reload
 * the soundscape restore and this recovery run concurrently, so the card may
 * not be in the store yet even though its persisted `currentSimulationRunId`
 * will bring it back a moment later.
 */
async function waitForAcousticsConfigIndex(
  jobId: string,
  simulationId: string,
  record: JobRecord,
  timeoutMs = 8000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let index = findAcousticsConfigIndex(jobId, simulationId, record);
  while (index < 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    index = findAcousticsConfigIndex(jobId, simulationId, record);
  }
  return index;
}

/**
 * Rebuild the simulation-time source/receiver position snapshot from the live
 * stores (used by recovery, mirroring what the run path captures on completion).
 * Returns undefined when no placed sounds/receivers are available yet.
 */
function buildRecoveredSimulationPositions(): PyroomAcousticsSimulationConfig['simulationPositions'] | undefined {
  const soundscapeData = useSoundscapeStore.getState().soundscapeData;
  if (!soundscapeData || soundscapeData.length === 0) return undefined;

  const { uniquePositions, soundToPosKey, sourceDirectivities } = groupSimulationSources(
    soundscapeData as Array<{
      id: string;
      position: [number, number, number];
      prompt_index?: number;
      copy_index?: number;
      directivity?: SoundDirectivity;
    }>,
    useAudioControlsStore.getState().selectedVariants,
  );
  if (uniquePositions.size === 0) return undefined;

  const receivers = useReceiversStore.getState().receivers;
  const gridListeners = useGridListenersStore.getState().gridListeners;
  const directional = Object.fromEntries(
    [...sourceDirectivities.entries()].filter((entry): entry is [string, SoundDirectivity] => entry[1] !== undefined),
  );

  return {
    sources: Object.fromEntries(uniquePositions.entries()),
    receivers: Object.fromEntries(receivers.map((r) => [r.id, r.position])),
    soundToPosKey: Object.fromEntries(soundToPosKey.entries()),
    ...(Object.keys(directional).length > 0 ? { sourceDirectivities: directional } : {}),
    gridListeners: gridListeners
      .filter((g) => !g.hiddenForSimulation)
      .map((g) => ({
        id: g.id,
        name: g.name,
        xSpacing: g.xSpacing,
        ySpacing: g.ySpacing,
        zOffset: g.zOffset,
        selectedObjectIds: g.selectedObjectIds,
        boundingBox: g.boundingBox,
        points: g.points,
      })),
  };
}

/** Project the page shows (`?project=`). */
function pageProjectId(): string | null {
  return new URLSearchParams(window.location.search).get(LOCAL_PROJECT.QUERY_PARAM);
}

/** A backend-listed job as a recovery record (meta = what the submitting browser published). */
function toJobRecord(job: ActiveJob): JobRecord {
  return {
    jobId: job.jobId,
    jobType: job.jobType,
    timestamp: job.createdMs ?? Date.now(),
    ...(job.meta ? { meta: job.meta } : {}),
  };
}

/** Jobs this page already reattached (or is polling) — never recovered twice. */
const _handledJobIds = new Set<string>();

const RUNNING_JOB_STATUSES = new Set(['queued', 'running']);

/**
 * Reattach the running jobs of this project that another tab or an earlier
 * visit started (e.g. a generation launched in a second tab or on another device).
 * Only still-running jobs: finished ones arrive with the saved soundscape.
 */
export async function discoverRunningJobs(): Promise<void> {
  const projectId = pageProjectId();
  // This tab's own submissions are polled by the stores that started them.
  const ownJobIds = new Set(getStoredJobs().map((j) => j.jobId));
  const remote = await apiService.getActiveJobs();
  const records = remote
    .filter((j) => RUNNING_JOB_STATUSES.has(j.status) && !_handledJobIds.has(j.jobId) && !ownJobIds.has(j.jobId))
    .map(toJobRecord)
    .filter((r) => isJobOfPage(r.meta, projectId));
  for (const record of records) {
    await recoverJob(record);
  }
}

/** Card `config_id`s a sound/tts job generates (from its published meta). */
function jobConfigIds(record: JobRecord): string[] {
  return [...new Set(Object.values(record.meta?.configIdByPromptIndex ?? {}))];
}

/**
 * Reads in-flight job records — from `localStorage` (survives a window close)
 * unioned with the backend's job listing (survives cleared local storage and
 * lists jobs started on another device or tab, with the card mapping the
 * submitting browser published) — checks their
 * current status, and either processes the result (if completed) or resumes
 * polling (if still running).
 *
 * Discovery starts once `domainReady` is true (the saved soundscape has been
 * restored), so results land on the restored cards instead of being overwritten
 * by the restore.
 *
 * Returns `{ hasInflightJobs, recoveryResolved }`. `recoveryResolved` flips true
 * once the (async) backend listing has been consulted, so callers can defer
 * destructive cleanup until discovery completes.
 */
export function useJobRecovery({ domainReady }: { domainReady: boolean }): {
  hasInflightJobs: boolean;
  recoveryResolved: boolean;
  recoveredSomething: boolean;
} {
  const recoveredRef = useRef(false);
  const [recoveryResolved, setRecoveryResolved] = useState(false);
  const [remoteJobCount, setRemoteJobCount] = useState(0);
  const [recoveredSomething, setRecoveredSomething] = useState(false);

  useEffect(() => {
    if (!domainReady || recoveredRef.current) return;
    recoveredRef.current = true;

    // The fresh Home stage starts empty by design and has no save target, so a
    // recovered result (the backend lists finished jobs too, for an hour) would
    // land there as unsaved work. Leave the local records untouched — the jobs
    // reattach when their model/project is reopened.
    // The read-only share view never runs jobs and has no identity to list them.
    if (isFreshHomeUrl() || isShareViewActive()) {
      setRecoveryResolved(true);
      return;
    }

    void (async () => {
      try {
        const local = getStoredJobs();

        // Backend listing: catches jobs whose local record was cleared or
        // that were started on another device or in another tab. Their meta is
        // the one the submitting browser published.
        const remote = await apiService.getActiveJobs();
        const known = new Set(local.map((j) => j.jobId));
        const remoteRecords = remote.filter((j) => !known.has(j.jobId)).map(toJobRecord);
        setRemoteJobCount(remoteRecords.length);

        const projectId = pageProjectId();
        const { keep: records, superseded } = latestAcousticsJobPerCard(
          [...local, ...remoteRecords]
            .filter(isJobLikelyStillAlive)
            .filter((r) => isJobOfPage(r.meta, projectId)),
        );
        // An older run of a re-run card must not overwrite the newer result.
        for (const r of superseded) {
          console.log(`[useJobRecovery] ${r.jobType} job ${r.jobId} superseded by a newer run of card ${r.meta?.configId} — skipped`);
          _handledJobIds.add(r.jobId);
          removeInflightJob(r.jobId);
        }
        if (records.length === 0) return;
        setRecoveredSomething(true);

        console.log('[useJobRecovery] Recovering', records.length, 'job(s)...');
        for (const record of records) {
          await recoverJob(record);
        }
      } catch (err) {
        console.log('[useJobRecovery] Discovery failed', err);
      } finally {
        // Results no tab applied (and whose job hash may have expired): the
        // backend's finished-simulation records of this model.
        await reconcileFinishedSimulations();
        setRecoveryResolved(true);
      }
    })();
  }, [domainReady]);

  // While a card runs or waits on a run id, keep checking the finished records:
  // the poll that submitted the job may be gone (crashed tab, remount).
  useEffect(() => {
    if (!domainReady || isShareViewActive()) return;
    const interval = setInterval(() => {
      const configs = useAcousticsSimulationStore.getState().simulationConfigs as CardRunState[];
      if (configs.some((c) => c.isRunning || c.currentSimulationRunId)) {
        void reconcileFinishedSimulations();
      }
    }, FINISHED_SIMULATION_RECONCILE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [domainReady]);

  return {
    hasInflightJobs: getStoredJobs().length > 0 || remoteJobCount > 0,
    recoveryResolved,
    recoveredSomething,
  };
}

function recoverLlmJob(record: JobRecord, status: Awaited<ReturnType<typeof apiService.getJobStatus>>): void {
  const { jobId } = record;
  const kind = record.meta?.kind;
  const configIndex = record.meta?.configIndex;
  const scenarioId = record.meta?.scenarioId;

  // Nothing was marked as analyzing for this job yet (resumeLlmJob does that),
  // and other recovered jobs may already run — no store state to reset.
  if (status.cancelled || status.error) {
    removeInflightJob(jobId);
    return;
  }

  // Scene edit chat: the turn (apply + generate + re-orchestrate) finishes here.
  if (kind === SCENE_EDIT_JOB_KIND) {
    recoverSceneEditJob(jobId, record.meta?.configId, status.completed ? status.result : undefined);
    return;
  }

  if (status.completed) {
    if (kind === 'orchestrate') {
      applyRecoveredOrchestrateResult(status.result, scenarioId);
    } else if (configIndex != null && kind) {
      applyRecoveredLlmResult(kind, configIndex, status.result);
    }
    removeInflightJob(jobId);
    return;
  }

  if (kind === 'orchestrate') {
    resumeOrchestrateJob(jobId, scenarioId);
  } else if (kind) {
    resumeLlmJob(jobId, configIndex, kind);
  } else {
    // Backend-discovered llm job without local metadata — cannot map it to a
    // config. Drop the record rather than resurrect unknown state.
    removeInflightJob(jobId);
  }
}

async function recoverJob(record: JobRecord): Promise<void> {
  const { jobId, jobType } = record;
  if (_handledJobIds.has(jobId)) return;
  _handledJobIds.add(jobId);

  try {
    const status = await apiService.getJobStatus(jobType, jobId);

    if (jobType === 'llm') {
      recoverLlmJob(record, status);
      return;
    }

    if (status.error === JOB_NOT_FOUND_ERROR && isAcousticsJob(jobType)) {
      // The job hash expired (1 h after it finished): its result may still be
      // in the backend's finished-simulation records.
      console.log(`[useJobRecovery] ${jobType} job ${jobId} expired — looking for its finished record`);
      removeInflightJob(jobId);
      await recoverExpiredAcousticsJob(record);
      return;
    }

    if (status.cancelled || status.error) {
      console.log(`[useJobRecovery] Job ${jobId} (${jobType}) is cancelled/error — cleaning up`);
      removeInflightJob(jobId);
      resetJobState(jobType, record, status.cancelled ? null : status.error);
      return;
    }

    if (status.completed) {
      console.log(`[useJobRecovery] Job ${jobId} (${jobType}) completed while away — processing result`);
      await processCompletedJob(jobType, jobId, status.result, record);
      removeInflightJob(jobId);
      return;
    }

    // Still in progress — resume polling
    console.log(`[useJobRecovery] Job ${jobId} (${jobType}) still running — resuming polling`);
    startPolling(jobType, jobId, record);
  } catch {
    // Job not found or expired on the backend
    console.log(`[useJobRecovery] Job ${jobId} (${jobType}) not found on backend — cleaning up`);
    removeInflightJob(jobId);
    resetJobState(jobType, record);
  }
}

function startPolling(jobType: JobType, jobId: string, record: JobRecord): void {
  const isSoundJob = jobType === 'sound' || jobType === 'tts';
  // Route isSoundGenerating through the shared counter so a recovered job can
  // never clobber a live concurrent generation's flag.
  if (isSoundJob) {
    beginSoundGeneration();
    markRecoveredGenerationCards(jobConfigIds(record));
  }
  const endSoundJob = () => {
    if (!isSoundJob) return;
    endSoundGeneration();
    clearRecoveredGenerationCards(jobConfigIds(record));
  };
  // Sounds already streamed in from `partial`, so each poll merges only new ones.
  let mergedPartials = 0;
  const interval = setInterval(async () => {
    try {
      const status = await apiService.getJobStatus(jobType, jobId);

      if (status.error === JOB_NOT_FOUND_ERROR && isAcousticsJob(jobType)) {
        clearInterval(interval);
        removeInflightJob(jobId);
        await recoverExpiredAcousticsJob(record);
        return;
      }

      if (status.cancelled || status.error) {
        clearInterval(interval);
        removeInflightJob(jobId);
        endSoundJob();
        resetJobState(jobType, record, status.cancelled ? null : status.error);
        return;
      }

      if (status.completed) {
        clearInterval(interval);
        endSoundJob();
        await processCompletedJob(jobType, jobId, status.result, record);
        removeInflightJob(jobId);
        return;
      }

      // Stream finished clips in as they land, like the submitting tab does.
      const partials = status.partial_sounds;
      if (jobType === 'sound' && Array.isArray(partials) && partials.length > mergedPartials) {
        mergeRecoveredSounds(partials.slice(mergedPartials), 'generated', record);
        mergedPartials = partials.length;
      }

      // Update progress indicators in relevant stores
      updateProgress(jobType, status.progress, status.status, record, status.partial);
    } catch {
      clearInterval(interval);
      removeInflightJob(jobId);
      endSoundJob();
      resetJobState(jobType, record);
    }
  }, POLL_INTERVAL_MS);
}

/** Card fields carried by a running PFFDTD job's milestones. */
function pffdtdPartialPatch(partial: PffdtdJobPartial | null): Partial<PffdtdSimulationConfig> {
  return {
    runVoxelised: partial?.voxelised === true,
    ...(partial?.problems ? { runProblems: partial.problems } : {}),
  };
}

function updateProgress(jobType: JobType, progress: number, statusText: string, record: JobRecord, partial?: unknown): void {
  switch (jobType) {
    case 'sound':
      useSoundscapeStore.setState({
        soundGenProgress: statusText,
        soundGenProgressValue: progress,
        soundGenStatusText: statusText,
      });
      updateRecoveredGenerationCards(jobConfigIds(record), progress, statusText || 'Generating…');
      break;
    case 'tts':
      useSoundscapeStore.setState({
        soundGenProgress: `TTS: ${statusText}`,
        soundGenProgressValue: progress,
        soundGenStatusText: statusText,
      });
      updateRecoveredGenerationCards(jobConfigIds(record), progress, statusText || 'Generating…');
      break;
    case 'sed':
      useSEDStore.setState({
        sedProgress: statusText,
        isSEDAnalyzing: true,
      });
      break;
    case 'pyroom':
    case 'pffdtd': {
      const index = findAcousticsConfigIndex(record.jobId, record.jobId, record);
      if (index >= 0) {
        const waveAdjustment = waveAdjustmentFrom(partial); // hybrid jobs run on the pffdtd queue
        useAcousticsSimulationStore.getState().handleUpdateConfig(index, {
          isRunning: true,
          progress,
          status: statusText,
          progressLanes: progressLanesFromPartial(partial),
          ...(waveAdjustment ? { waveAdjustment } : {}),
          ...(jobType === 'pffdtd' ? pffdtdPartialPatch(partial as PffdtdJobPartial | null) : {}),
        } as any);
      }
      break;
    }
    case 'loop':
      break;
    case 'llm':
      break;
  }
}

function resetJobState(jobType: JobType, record: JobRecord, error?: string | null): void {
  switch (jobType) {
    case 'sound':
    case 'tts':
      useSoundscapeStore.setState({
        soundGenProgress: '',
        soundGenProgressValue: 0,
        soundGenStatusText: '',
      });
      break;
    case 'sed':
      useSEDStore.setState({
        isSEDAnalyzing: false,
        sedProgress: '',
      });
      break;
    case 'pyroom':
    case 'pffdtd': {
      const index = findAcousticsConfigIndex(record.jobId, record.jobId, record);
      if (index >= 0) {
        useAcousticsSimulationStore.getState().handleUpdateConfig(index, {
          isRunning: false,
          progress: 0,
          currentSimulationRunId: null,
          ...(error ? { status: 'Error', error } : {}),
        } as any);
      }
      break;
    }
    case 'loop': {
      const soundId = record.meta?.soundId;
      if (soundId) {
        useAudioControlsStore.setState((state) => {
          const next = { ...state.loopAnalysisInProgress };
          delete next[soundId];
          return { loopAnalysisInProgress: next };
        }, false, 'audio/loopRecoveryEnd');
      }
      break;
    }
    case 'llm':
      break;
    case 'simulation_import':
      if (error) notifyError(`The simulation could not be imported: ${error}`);
      break;
  }
}

/**
 * Re-key a recovered backend sound onto its card's `config_id` — the same id the
 * live generation path assigns — so the existing-id dedupe below matches events
 * that were merged (and autosaved) before the refresh. Backend ids and
 * `prompt_index` are batch/index-relative; the job record's
 * `configIdByPromptIndex` maps them to the owning card. Records without it
 * (legacy, or discovered only via the backend listing) keep the raw sound.
 */
function rekeyRecoveredSound(s: any, prefix: 'generated' | 'tts', record: JobRecord): any {
  const configId = s.prompt_index !== undefined
    ? record.meta?.configIdByPromptIndex?.[s.prompt_index]
    : undefined;
  const copyIdx = parseSoundCopyIndex(String(s.id ?? ''), s.copy_index);
  const suffix = prefix === 'tts' ? s.voice_name || 'TTS' : undefined;
  // No mapping: keep the backend id (fresh unique key only if it sent none).
  if (!configId) return s.id ? s : { ...s, id: cardEventId(prefix, undefined, copyIdx, suffix) };
  const soundConfigs = useSoundscapeStore.getState().soundConfigs;
  const cardIdx = soundConfigs.findIndex((c) => c.config_id === configId);
  return {
    ...s,
    id: cardEventId(prefix, configId, copyIdx, suffix),
    config_id: configId,
    ...(cardIdx >= 0 ? { prompt_index: cardIdx } : {}),
    // Same entity link / position / timestamps the live generation path derives.
    ...(prefix === 'generated' && cardIdx >= 0
      ? generatedEventFieldsFromConfig(s, soundConfigs[cardIdx], cardIdx)
      : {}),
  };
}

/**
 * Merge recovered backend sounds (a finished job's result, or its streamed
 * partials) into the store, re-keyed onto their cards and deduped by id.
 */
function mergeRecoveredSounds(sounds: any[], prefix: 'generated' | 'tts', record: JobRecord): void {
  const store = useSoundscapeStore.getState();
  const events = sounds.map((s: any) => ({
    ...rekeyRecoveredSound(s, prefix, record),
    geometry: s.geometry || { vertices: [], faces: [] },
    isUploaded: true,
    ...(prefix === 'tts' ? { category: 'speech' } : {}),
  }));
  const existingIds = new Set(store.generatedSounds.map((e: any) => e.id));
  const newEvents = events.filter((e: any) => !existingIds.has(e.id));
  if (newEvents.length === 0) return;
  const merged = [...store.generatedSounds, ...newEvents];
  useSoundscapeStore.setState({
    generatedSounds: merged,
    // Keep the save/3D source of truth in sync (the live generation path
    // writes both; recovery must too, or the result never persists).
    soundscapeData: merged,
  });
}

async function processCompletedJob(
  jobType: JobType,
  jobId: string,
  result: any,
  record: JobRecord,
): Promise<void> {
  switch (jobType) {
    case 'sound':
    case 'tts': {
      if (result && Array.isArray(result)) {
        mergeRecoveredSounds(result, jobType === 'tts' ? 'tts' : 'generated', record);
      }
      useSoundscapeStore.setState({
        soundGenProgress: '',
        soundGenProgressValue: 0,
        soundGenStatusText: '',
      });
      break;
    }
    case 'sed': {
      if (result) {
        useSEDStore.setState({
          isSEDAnalyzing: false,
          sedProgress: '',
          sedDetectedSounds: result.detected_sounds || [],
          sedAudioInfo: result.audio_info || null,
        });
      } else {
        useSEDStore.setState({
          isSEDAnalyzing: false,
          sedProgress: '',
        });
      }
      break;
    }
    case 'pyroom':
      await recoverAcousticsJob('pyroom', jobId, result, record);
      break;
    case 'pffdtd':
      await recoverAcousticsJob('pffdtd', jobId, result, record);
      break;
    case 'loop':
      recoverLoopJob(result, record);
      break;
    case 'llm':
      break;
    case 'simulation_import':
      await recoverSimulationImport(result as SimulationImportResult | null);
      break;
  }
}

/** A simulation import that ended while the page was away: its card, listeners and sound cards, and its warnings. */
async function recoverSimulationImport(result: SimulationImportResult | null): Promise<void> {
  if (!result) return;
  const outcome = await applySimulationImport(result);
  if (!outcome.applied) return;
  notifyError(`The simulation ${result.bundle.name || result.file_name} is imported.`, 'info');
  for (const warning of outcome.warnings) notifyError(warning, 'warning');
}

/**
 * Restore a completed (or still-running, then completed) acoustics simulation
 * job into the matching `acousticsSimulationStore` card — the UI source of
 * truth for pyroom/pffdtd. Re-imports the IRs, rebuilds the metrics text and
 * the simulation-time position snapshot, and marks the card complete.
 *
 * Idempotent: if the card already holds this simulation's results, it only
 * clears the in-flight run id (no duplicate IR upload).
 */
async function recoverAcousticsJob(
  jobType: 'pyroom' | 'pffdtd',
  jobId: string,
  result: any,
  record: JobRecord,
): Promise<void> {
  const simulationId: string = result?.simulation_id || jobId;
  // The submitting poll or another recovery path may be importing this result.
  if (!claimSimulationResult(simulationId)) return;
  let applied = false;
  try {
    applied = await applyAcousticsResult(jobType, jobId, simulationId, result, record);
  } finally {
    if (!applied) releaseSimulationResult(simulationId);
  }
}

/** recoverAcousticsJob's import; true once the card holds this result (or already did). */
async function applyAcousticsResult(
  jobType: 'pyroom' | 'pffdtd',
  jobId: string,
  simulationId: string,
  result: any,
  record: JobRecord,
): Promise<boolean> {
  // Local records carry a configId, so we know the card should come back with
  // the bootstrap restore — wait briefly for it. Backend-discovered records are
  // resolved immediately by the persisted run id (or dropped if the card is gone).
  const index = record.meta?.configId
    ? await waitForAcousticsConfigIndex(jobId, simulationId, record)
    : findAcousticsConfigIndex(jobId, simulationId, record);
  if (index < 0) {
    console.log(`[useJobRecovery] ${jobType} job ${jobId} completed but no matching simulation card — result dropped`);
    return false;
  }

  const store = useAcousticsSimulationStore.getState();
  const config = store.simulationConfigs[index] as { currentSimulationId?: string | null; importedIRIds?: string[]; simulationPositions?: unknown } | undefined;

  // Already applied on an earlier recovery — avoid re-uploading the IR files.
  if (config?.currentSimulationId === simulationId && (config?.importedIRIds?.length ?? 0) > 0) {
    store.handleUpdateConfig(index, {
      isRunning: false,
      progress: 100,
      status: 'Complete!',
      currentSimulationRunId: null,
    } as any);
    return true;
  }

  const irFiles: string[] = Array.isArray(result?.ir_files) ? result.ir_files : [];
  // grid listeners only: no IRs with the run, a heatmap per grid (IRs on demand)
  const gridOnly = jobType === 'pyroom' && gridHeatmapsOf(result).length > 0;
  if (irFiles.length === 0 && !gridOnly) {
    store.handleUpdateConfig(index, {
      isRunning: false,
      status: 'Error',
      error: 'Simulation completed but generated no impulse responses.',
      currentSimulationRunId: null,
    } as any);
    return true;
  }

  const irImportResult = irFiles.length === 0
    ? EMPTY_IR_IMPORT
    : jobType === 'pyroom'
      ? await importPyroomIRFiles(simulationId, irFiles)
      : await importPffdtdIRFiles(simulationId, irFiles);

  if (irImportResult.importedCount === 0 && !gridOnly) {
    store.handleUpdateConfig(index, {
      isRunning: false,
      status: 'Error',
      error: 'Simulation completed but failed to import impulse responses.',
      currentSimulationRunId: null,
    } as any);
    return false;
  }

  const resultsText = jobType === 'pyroom'
    ? await buildSimulationResultsText(simulationId, irImportResult.sourceReceiverMapping)
    : await buildPffdtdSimulationResultsText(simulationId, irImportResult.sourceReceiverMapping);

  const simulationPositions = buildRecoveredSimulationPositions();
  // the result names it since S2.6; the submitting tab's record is the fallback
  const simulatedRevision: number | undefined = result?.simulated_revision ?? record.meta?.modelRevision;

  store.handleUpdateConfig(index, {
    state: 'completed',
    isRunning: false,
    progress: 100,
    status: 'Complete!',
    error: null,
    completedAt: Date.now(),
    ...(simulatedRevision !== undefined ? { simulatedRevision } : {}),
    simulationResults: resultsText,
    importedIRIds: irImportResult.importedIRIds,
    sourceReceiverIRMapping: irImportResult.sourceReceiverMapping,
    currentSimulationId: simulationId,
    currentSimulationRunId: null,
    ...(simulationPositions ? { simulationPositions } : {}),
    // hybrid runs (tracked as 'pffdtd' jobs) report their crossover with the result
    ...(result?.hybrid ? { hybridInfo: result.hybrid } : {}),
  } as any);
  return true;
}

function finishedToJobRecord(rec: FinishedSimulation): JobRecord {
  return { jobId: rec.jobId, jobType: rec.jobType, timestamp: rec.completedMs, ...(rec.meta ? { meta: rec.meta } : {}) };
}

let _reconciling = false;

/**
 * Apply finished simulations no tab applied: the backend keeps a record of every
 * finished simulation job (GET /api/finished-simulations, ~24 h, past the job
 * hash's 1 h TTL). Each card gets at most its newest record, and only when
 * `shouldApplyFinished` allows it, so a newer run or result is never replaced.
 * Safe to call repeatedly: an applied result is skipped by its simulation id.
 */
export async function reconcileFinishedSimulations(): Promise<void> {
  if (_reconciling || isShareViewActive() || isFreshHomeUrl()) return;
  const projectId = pageProjectId();
  if (!projectId) return;
  _reconciling = true;
  try {
    const records = await apiService.getFinishedSimulations(projectId);
    const seenCards = new Set<number>();
    for (const rec of records) {
      const record = finishedToJobRecord(rec);
      const simulationId: string = rec.result?.simulation_id || rec.jobId;
      const index = findAcousticsConfigIndex(rec.jobId, simulationId, record);
      if (index < 0 || seenCards.has(index)) continue;
      seenCards.add(index); // newest record first: older ones never reach this card
      const card = useAcousticsSimulationStore.getState().simulationConfigs[index] as CardRunState | undefined;
      if (!card || !shouldApplyFinished(card, rec, simulationId)) continue;
      console.log(`[useJobRecovery] applying finished ${rec.jobType} job ${rec.jobId} to card ${card.id}`);
      _handledJobIds.add(rec.jobId);
      removeInflightJob(rec.jobId);
      await recoverAcousticsJob(rec.jobType, rec.jobId, rec.result, record);
    }
  } catch (err) {
    console.log('[useJobRecovery] Finished-simulation reconcile failed', err);
  } finally {
    _reconciling = false;
  }
}

/** A tracked acoustics job whose hash expired: apply its finished record, or fail the card. */
async function recoverExpiredAcousticsJob(record: JobRecord): Promise<void> {
  const projectId = pageProjectId();
  const finished = projectId
    ? (await apiService.getFinishedSimulations(projectId)).find((r) => r.jobId === record.jobId)
    : undefined;
  if (finished) {
    await recoverAcousticsJob(finished.jobType, finished.jobId, finished.result, {
      ...finishedToJobRecord(finished),
      meta: finished.meta ?? record.meta,
    });
    return;
  }
  resetJobState(record.jobType, record, 'The simulation result is no longer available. Run it again.');
}

function recoverLoopJob(result: any, record: JobRecord): void {
  const soundId = record.meta?.soundId;
  if (!soundId || !result) return;

  const startFrac = Math.max(0, Math.min(1, result.start));
  const endFrac = Math.max(0, Math.min(1, result.end));

  useAudioControlsStore.setState((state) => {
    const next = { ...state.loopAnalysisInProgress };
    delete next[soundId];
    return {
      loopAnalysisInProgress: next,
      soundLoopable: { ...state.soundLoopable, [soundId]: true },
    };
  }, false, 'audio/loopRecovered');

  useAudioControlsStore.getState().setSoundTrim(soundId, {
    start: startFrac,
    end: Math.max(startFrac + 0.02, endFrac),
  });
}
