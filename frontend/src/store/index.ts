/**
 * Store barrel — re-exports all Zustand stores.
 * Import from '@/store' throughout the app.
 *
 * To add a new temporal store to global undo/redo:
 *   1. Create the store with the `temporal` middleware, passing
 *      `{ partialize: myStoreUndo.partialize, equality: myStoreUndo.equality, limit: UNDO_HISTORY_LIMIT }`.
 *   2. Export the undo spec (partialize + optional equality / apply) from the store file.
 *   3. Add one line here: registerTemporalStore('myStore', useMyStore, myStoreUndo)
 *
 * See undoRedoRegistry.ts for the undo model and .cursor/rules/zustand-stores.mdc
 * for what is (and is not) undoable.
 */

import { useAcousticMaterialStore, acousticMaterialUndo } from './acousticMaterialStore';
import { useGridListenersStore, gridListenersUndo } from './gridListenersStore';
import { useAudioControlsStore, audioControlsUndo } from './audioControlsStore';
import { useReceiversStore, receiversUndo } from './receiversStore';
import {
  useAcousticsSimulationStore,
  acousticsSimulationUndo,
} from './acousticsSimulationStore';
import { usePyroomAcousticsStore } from './pyroomAcousticsStore';
import { useSoundscapeStore, soundscapeUndo, configValidationError, orchestrateInputsSignature } from './soundscapeStore';
import { useTextGenerationStore } from './textGenerationStore';
import { useAnalysisStore, analysisUndo } from './analysisStore';
import { useSEDStore, sedUndo } from './sedStore';
import { useAreaDrawingStore, areaDrawingUndo } from './areaDrawingStore';
import { useSoundFxStore, soundFxUndo } from './soundFxStore';
import { useUIStore, uiUndo } from './uiStore';
import { useAcousticLayerStore, acousticLayerUndo } from './acousticLayerStore';
import { useCardFlowStore, cardFlowUndo } from './cardFlowStore';
import { useSpeckleStore, speckleUndo } from './speckleStore';
import { registerTemporalStore } from './undoRedoRegistry';

// ── Register all temporal stores ─────────────────────────────────────────────
registerTemporalStore('acousticMaterial', useAcousticMaterialStore, acousticMaterialUndo);
registerTemporalStore('audioControls', useAudioControlsStore, audioControlsUndo);
registerTemporalStore('receivers', useReceiversStore, receiversUndo);
registerTemporalStore('acousticsSimulation', useAcousticsSimulationStore, acousticsSimulationUndo);
registerTemporalStore('soundscape', useSoundscapeStore, soundscapeUndo);
registerTemporalStore('analysis', useAnalysisStore, analysisUndo);
registerTemporalStore('sed', useSEDStore, sedUndo);
registerTemporalStore('areaDrawing', useAreaDrawingStore, areaDrawingUndo);
registerTemporalStore('gridListeners', useGridListenersStore, gridListenersUndo);
registerTemporalStore('soundFx', useSoundFxStore, soundFxUndo);
registerTemporalStore('ui', useUIStore, uiUndo);
registerTemporalStore('acousticLayer', useAcousticLayerStore, acousticLayerUndo);
registerTemporalStore('cardFlow', useCardFlowStore, cardFlowUndo);
registerTemporalStore('speckle', useSpeckleStore, speckleUndo);

// ── Re-exports ────────────────────────────────────────────────────────────────
export { useAcousticMaterialStore };

export { useAudioControlsStore };

// Non-temporal stores
export { useShareConfigStore, selectShareConfig, pruneShareConfig, linkKey, linkedListenerIds, linkMemberCount } from './shareConfigStore';
export type { ShareLinkEnd } from './shareConfigStore';
export { useShareViewStore, selectIsShareView } from './shareViewStore';

export { useTransportTimeStore, selectTransportWholeSeconds } from './transportTimeStore';

export { usePositionClipboardStore } from './positionClipboardStore';

export { useErrorsStore, notifyError } from './errorsStore';
export type { ErrorNotification } from './errorsStore';

export { useRightSidebarStore } from './rightSidebarStore';

export { useAcousticLayerStore };
export {
  captureAcousticSelectionSnapshot,
  restoreAcousticSelectionSnapshot,
  discardAcousticSelectionSnapshot,
  getAcousticSelectionForSave,
  restoreAcousticSelection,
} from './acousticLayerStore';

export { useUIStore };
export { hasOpenModel, selectHasProject, useHasOpenModel } from './openModel';

export {
  useSceneWorkflowStore,
  defaultSceneOptions,
  selectFocusRun,
} from './sceneWorkflowStore';

export {
  useSceneEditStore,
} from './sceneEditStore';

export { useFileUploadStore } from './fileUploadStore';

export { useSpeckleStore };
export { setAllModelGeometryIds } from './speckleStore';

export { useCardFlowStore };

export { useAreaDrawingStore };

export { useModelVersionStore, impactKey, findModelVersion, versionLabel } from './modelVersionStore';
export type {
  ImpactEntry,
  LinkReconciliationItem,
} from './modelVersionStore';

export {
  useModelStore,
  selectTargetRevision,
  selectPendingRevision,
  findRevision,
  revisionLabel,
} from './modelStore';
export { revisionImpactKey } from './modelReviewSlice';
export { selectIsUploading } from './modelUploadSlice';

export { useGridListenersStore };


// Temporal stores
export { useReceiversStore };

export { useAcousticsSimulationStore };

export { usePyroomAcousticsStore };

export {
  useSoundscapeStore,
  configValidationError,
  orchestrateInputsSignature,
};
export { promptMatchesCard } from './soundscapeStore';

export { useTextGenerationStore };

export { useAnalysisStore };

export { useSEDStore };

export { useScenarioPreviewStore } from './scenarioPreviewStore';
export type { ScenarioPreviewParcours, ScenarioPreviewStop } from './scenarioPreviewStore';

export { useAnalysisPreviewStore } from './analysisPreviewStore';

export { useSceneHighlightStore } from './sceneHighlightStore';

export { useSimulationPreflightStore } from './simulationPreflightStore';
export { useAcousticPathsStore, shownPathsFocus } from './acousticPathsStore';
export type { RunPreflightArgs } from './simulationPreflightStore';

export { usePffdtdVisualsStore } from './pffdtdVisualsStore';

export { usePffdtdAnimationStore } from './pffdtdAnimationStore';

export { usePffdtdFreeStore } from './pffdtdFreeStore';
export type { PffdtdFreeObjectStatus } from './pffdtdFreeStore';

export { useSoundFxStore };

export { useWorkspaceStore, selectIsReadOnlyWorkspace, selectHasNewerSave } from './workspaceStore';

export {
  clearUndoHistory,
  runWithoutUndo,
  rebaseUndoHistory,
  runAsLoad,
  beginUndoInteraction,
  endUndoInteraction,
  installUndoInteractionTracking,
  globalUndo,
  globalRedo,
  canUndo,
  pauseStore,
  commitStore,
  subscribeUndoRedo,
  getUndoRedoSnapshot,
  setUndoRedoOverride,
  notifyUndoRedoChanged,
  addUndoStepListener,
  peekUndoableSnapshots,
} from './undoRedoRegistry';
export type { UndoStepNotice } from './undoRedoRegistry';

export {
  useCustomMaterialStore,
  customRecordToMaterial,
  findCustomMaterial,
} from './customMaterialStore';

export {
  useDirectivityStore,
} from './directivityStore';

export { useStudyStore } from './studyStore';
