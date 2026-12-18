/**
 * SED Store (Sound Event Detection)
 *
 * Replaces useSED. Manages SED analysis state: audio info, detected sounds,
 * analysis options, and progress. Participates in undo/redo so the detected
 * sounds list (which may drive sound generation) can be undone.
 */

import { create } from 'zustand';
import { temporal } from 'zundo';
import { devtools } from 'zustand/middleware';
import type { SEDAudioInfo, DetectedSound, SEDAnalysisOptions } from '@/types';
import { loadAudioFileWithBuffer } from '@/lib/audio/utils/audio-info';
import { requireAccount } from '@/lib/auth/requireAccount';
import { LLM_SUGGESTED_INTERVAL_SECONDS, DEFAULT_DURATION_SECONDS } from '@/utils/constants';
import { defaultLevelDbA } from '@/lib/audio/utils/calibrated-level';
import { apiService } from '@/services/api';
import { startPolling, createPollRegistry } from '@/lib/poll-until-done';
import { recordInflightJob, removeInflightJob } from '@/lib/job-tracker';
import { UNDO_HISTORY_LIMIT, undoEquality, type RegisterTemporalStoreOptions } from './undoRedoRegistry';

// ─── Module-level polling registry ────────────────────────────────────────────
// The poll handle is scoped per invocation so a second analysis can never
// clear the first's poll loop.

const sedPollRegistry = createPollRegistry();
const _activeSedTaskIds = new Set<string>();

// ─── Partialize ───────────────────────────────────────────────────────────────

// The loaded file info travels with the detection results so undoing a
// "clear" / new file restores a coherent pair. Progress / error are runtime.
export const sedPartialize = (state: SEDStoreState) => ({
  sedDetectedSounds: state.sedDetectedSounds,
  sedAnalysisOptions: state.sedAnalysisOptions,
  sedAudioInfo: state.sedAudioInfo,
  sedAudioBuffer: state.sedAudioBuffer,
});

export const sedUndo: RegisterTemporalStoreOptions<SEDStoreState, ReturnType<typeof sedPartialize>> = {
  partialize: sedPartialize,
};

// ─── State ────────────────────────────────────────────────────────────────────

export interface SEDStoreState {
  isSEDAnalyzing: boolean;
  sedAudioInfo: SEDAudioInfo | null;
  sedAudioBuffer: AudioBuffer | null;
  sedDetectedSounds: DetectedSound[];
  sedError: string | null;
  sedProgress: string;
  sedAnalysisOptions: SEDAnalysisOptions;

  loadAudioInfo: (file: File) => Promise<void>;
  analyzeSoundEvents: (file: File, numSounds: number) => Promise<void>;
  cancelSEDAnalysis: () => void;
  toggleSEDOption: (option: keyof SEDAnalysisOptions, value: boolean) => void;
  clearSEDResults: () => void;
  formatForSoundGeneration: (steps: number) => any[];
}

// ─── Store ────────────────────────────────────────────────────────────────────

export const useSEDStore = create<SEDStoreState>()(
  temporal(
    devtools(
      (set, get) => ({
        isSEDAnalyzing: false,
        sedAudioInfo: null,
        sedAudioBuffer: null,
        sedDetectedSounds: [],
        sedError: null,
        sedProgress: '',
        sedAnalysisOptions: {
          analyze_amplitudes: true,
          analyze_durations: true,
          analyze_frequencies: false,
        },

        loadAudioInfo: async (file) => {
          set({ sedError: null }, false, 'sed/loadAudioInfoStart');
          try {
            const result = await loadAudioFileWithBuffer(file);
            if (result) {
              set(
                { sedAudioInfo: result.audioInfo, sedAudioBuffer: result.audioBuffer },
                false,
                'sed/loadAudioInfoDone',
              );
            } else {
              set({ sedError: 'Failed to load audio file info' }, false, 'sed/loadAudioInfoFail');
            }
          } catch {
            set({ sedError: 'Failed to read audio file' }, false, 'sed/loadAudioInfoError');
          }
        },

        analyzeSoundEvents: async (file, numSounds) => {
          // Sound event detection runs on the server: a signed-out visitor gets the sign-up prompt and no "Uploading…".
          if (!requireAccount()) return;
          set(
            { isSEDAnalyzing: true, sedError: null, sedProgress: 'Uploading audio file...' },
            false,
            'sed/analyzeStart',
          );
          try {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('num_sounds', String(numSounds));
            formData.append('analyze_amplitudes', String(get().sedAnalysisOptions.analyze_amplitudes));
            formData.append('analyze_durations', String(get().sedAnalysisOptions.analyze_durations));
            formData.append('top_n_classes', '100');

            const { task_id } = await apiService.startSEDAnalysis(formData);
            _activeSedTaskIds.add(task_id);
            recordInflightJob(task_id, 'sed');
            set({ sedProgress: 'Queued...' }, false, 'sed/queued');

            const sedPoll = sedPollRegistry.track(
              startPolling({
                fetchStatus: () => apiService.getSEDAnalysisStatus(task_id),
                onStatus: (s) => {
                  if (s.status) set({ sedProgress: s.status }, false, 'sed/poll');
                },
                resolveValue: (s) => s.result ?? {},
              }),
            );
            let result: any;
            try {
              result = await sedPoll.done;
            } finally {
              sedPollRegistry.release(sedPoll);
              _activeSedTaskIds.delete(task_id);
              removeInflightJob(task_id);
            }

            set(
              {
                sedDetectedSounds: result.detected_sounds || [],
                isSEDAnalyzing: false,
                sedProgress: 'Analysis complete!',
              },
              false,
              'sed/analyzeDone',
            );

            setTimeout(() => {
              set({ sedProgress: '' }, false, 'sed/clearProgress');
            }, 2000);
          } catch (err: any) {
            set(
              {
                isSEDAnalyzing: false,
                sedError: err.message || 'SED analysis failed',
                sedProgress: '',
              },
              false,
              'sed/analyzeError',
            );
          }
        },

        formatForSoundGeneration: (steps) => {
          const { sedDetectedSounds } = get();
          return sedDetectedSounds.map((sound) => ({
            prompt: sound.name,
            duration: DEFAULT_DURATION_SECONDS,
            guidance_scale: 3.5,
            negative_prompt: '',
            seed_copies: 1,
            steps,
            type: 'text-to-audio',
            level_dba: defaultLevelDbA(),
            interval_seconds: LLM_SUGGESTED_INTERVAL_SECONDS,
          }));
        },

        cancelSEDAnalysis: () => {
          sedPollRegistry.stopAll(new Error('AbortError'));
          for (const id of _activeSedTaskIds) {
            apiService.cancelSEDAnalysis(id).catch(() => {});
          }
          _activeSedTaskIds.clear();
          set({ isSEDAnalyzing: false, sedProgress: '' }, false, 'sed/cancel');
        },

        clearSEDResults: () =>
          set(
            { sedAudioInfo: null, sedAudioBuffer: null, sedDetectedSounds: [], sedError: null, sedProgress: '' },
            false,
            'sed/clearResults',
          ),

        toggleSEDOption: (option, value) =>
          set(
            (s) => ({ sedAnalysisOptions: { ...s.sedAnalysisOptions, [option]: value } }),
            false,
            'sed/toggleOption',
          ),
      }),
      { name: 'sedStore' },
    ),
    { partialize: sedPartialize, equality: undoEquality, limit: UNDO_HISTORY_LIMIT },
  ),
);
