'use client';

/** Simple-mode soundscapes column of scene bubbles with their detail panels, prompt composer, footnote and sound cards. */

import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { Bubble, BubbleAddButton, BubbleHeading } from '@/components/ui/Bubble';
import { WaveformRing } from '@/components/ui/BubbleIcons';
import { BubblePanel } from '@/components/ui/BubblePanel';
import { BubbleLink, bubbleAnchorId, bubblePanelId } from '@/components/ui/BubbleLink';
import { BubbleScrollColumn } from '@/components/ui/BubbleScrollColumn';
import { ContextMenu } from '@/components/ui/ContextMenu';
import { SoundGenerationSection } from '@/components/layout/sidebar/SoundGenerationSection';
import { buildSoundGenerationSectionProps } from '@/components/layout/sidebar/soundSectionProps';
import { SceneComposer } from './SceneComposer';
import { SceneFootnote } from './SceneFootnote';
import { SceneSettingsSummary } from './SceneSettingsSummary';
import { SceneWorkflowActions, SceneWorkflowDetail } from './SceneWorkflowDetail';
import { NEW_SCENE_ADD_BUTTON_ID } from './HomeSceneComposer';
import { useSoundScenes } from '@/hooks/useSoundScenes';
import { useSceneProgress } from '@/hooks/useSceneProgress';
import { useSceneWaveform } from '@/hooks/useSceneWaveform';
import { useDismissOnSceneClick } from '@/hooks/useDismissOnSceneClick';
import { useOnFloatingPanelsCollapse } from '@/hooks/useOnFloatingPanelsCollapse';
import { useBubbleColumnSpace } from '@/hooks/useBubbleColumnSpace';
import { useSimpleSceneHighlights } from '@/hooks/useSimpleSceneHighlights';
import { useBubbleFrontLayer } from '@/hooks/useBubbleFrontLayer';
import { useSoundFocusReveal } from '@/hooks/useSoundFocusReveal';
import { useSceneBubbleMenu, type SceneRenameProps } from '@/hooks/useSceneBubbleMenu';
import { useCanReorderScenes } from '@/hooks/useCanReorderScenes';
import { createMoveIndexMapper } from '@/utils/cardIndexRemap';
import { createSourceScene } from '@/utils/createSourceScene';
import { requireAccount } from '@/lib/auth/requireAccount';
import {
  useAnalysisStore,
  useCardFlowStore,
  useSceneHighlightStore,
  useSceneWorkflowStore,
  useUIStore,
} from '@/store';
import type { SidebarProps } from '@/types/components';
import type { SceneProgress, SoundScene, SourceSoundChoice } from '@/types/sceneWorkflow';
import { useHomeComposerStore } from '@/store/homeComposerStore';
import { SCENE_EDIT, SIMPLE_MODE } from '@/utils/constants';
import { SceneEditChat } from '@/components/sceneEdit/SceneEditChat';
import { selectSceneByIndex, deselectActiveScene } from '@/utils/sceneSelection';
import { useCanEdit } from '@/hooks/useCanEdit';
import { usePlan } from '@/hooks/usePlan';
import { PlanLockButton } from '@/components/ui/PlanLock';

type LeftPanel =
  | { kind: 'composer' }
  | { kind: 'scene'; usageIndex: number }
  | { kind: 'workflow'; usageIndex: number }
  | { kind: 'chat'; usageIndex: number }
  | null;

const COLUMN_TOP = SIMPLE_MODE.TOP_OFFSET + SIMPLE_MODE.HEADING_HEIGHT;
const PANEL_LEFT = SIMPLE_MODE.EDGE_MARGIN + SIMPLE_MODE.BUBBLE_SIZE + SIMPLE_MODE.PANEL_GAP;
/** BubbleLink ids: the open scene panel (workflow / sounds / chat) and the composer. */
const LINK_COLUMN = 'scene';
const SCENE_PANEL_ID = bubblePanelId(LINK_COLUMN);
const COMPOSER_PANEL_ID = bubblePanelId(`${LINK_COLUMN}-composer`);

const REMOVE_SCENE_MESSAGE = 'Remove this scene and its sounds?';
/** A click on a sound sphere keeps the open scene panel (it targets the scene's sounds). */
const KEEP_PANEL_ON = ['sound'] as const;

/** Scenes that still need the pipeline open the workflow view instead of the sound cards. */
function panelKind(scene: SoundScene, progress: SceneProgress): 'scene' | 'workflow' {
  return scene.isScenario && progress.status !== 'done' ? 'workflow' : 'scene';
}

/** A scene can be powered (shown in 3D + DAW) once it has at least one generated sound. */
function isPlayable(scene: SoundScene): boolean {
  return scene.generatedCount > 0;
}

function powerTitle(on: boolean): string {
  return on ? 'Hide this scene' : 'Show and play this scene';
}

// ─── One scene bubble (owns its progress + waveform subscriptions) ───────────

interface SceneBubbleProps {
  scene: SoundScene;
  /** Powered: the scene shown in 3D + DAW. */
  selected: boolean;
  /** Its panel is open. */
  open: boolean;
  onClick: (scene: SoundScene, progress: SceneProgress) => void;
  /** Hover-label click: open the panel. */
  onOpen: (scene: SoundScene, progress: SceneProgress) => void;
  onTogglePower: (scene: SoundScene) => void;
  /** Right-click → Rename / Duplicate menu (absent in the share view). */
  onContextMenu?: (scene: SoundScene, progress: SceneProgress, e: MouseEvent<HTMLElement>) => void;
}

function SceneBubble({ scene, selected, open, onClick, onOpen, onTogglePower, onContextMenu }: SceneBubbleProps) {
  const progress = useSceneProgress(scene);
  const envelope = useSceneWaveform(scene);
  const canEdit = useCanEdit();
  // Awaiting = paused on the zones step until the user answers in the workflow view ("needs you" dot).
  const status =
    progress.status === 'running' ? 'running'
      : progress.status === 'awaiting' ? 'awaiting'
        : progress.status === 'error' ? 'error'
          : 'idle';
  const ready = progress.status === 'done';
  const action = !canEdit && !selected && isPlayable(scene) ? 'turn on' : open ? 'reduce' : 'open';
  const detail = `${progress.statusText} · click to ${action}`;
  return (
    <Bubble
      id={bubbleAnchorId(LINK_COLUMN, scene.usageIndex)}
      label={scene.fullTitle}
      detail={detail}
      icon={<WaveformRing values={envelope} size={SIMPLE_MODE.BUBBLE_SIZE} />}
      ready={ready}
      selected={selected}
      status={status}
      progress={progress.fraction}
      onClick={() => onClick(scene, progress)}
      onTogglePower={isPlayable(scene) ? () => onTogglePower(scene) : undefined}
      powerTitle={powerTitle(selected)}
      onLabelClick={() => onOpen(scene, progress)}
      onContextMenu={onContextMenu ? (e) => onContextMenu(scene, progress, e) : undefined}
    />
  );
}

// ─── Panels ──────────────────────────────────────────────────────────────────

function WorkflowPanel({ scene, powered, onTogglePower, onReduce, onShowSounds, onRemove, renameProps }: {
  scene: SoundScene;
  powered: boolean;
  onTogglePower: () => void;
  onReduce: () => void;
  onShowSounds: () => void;
  onRemove: () => void;
  renameProps: SceneRenameProps;
}) {
  const progress = useSceneProgress(scene);
  const switchUIMode = useSceneWorkflowStore((s) => s.switchUIMode);
  return (
    <BubblePanel
      ariaLabel={`${scene.title} progress`}
      title={scene.title}
      titleTooltip={scene.fullTitle}
      {...renameProps}
      subtitle={progress.statusText}
      onReduce={onReduce}
      onRemove={onRemove}
      removeTitle="Remove scene"
      removeConfirmMessage={REMOVE_SCENE_MESSAGE}
      onTogglePower={isPlayable(scene) ? onTogglePower : undefined}
      powered={powered}
      powerTitle={powerTitle(powered)}
      footerActions={
        <SceneWorkflowActions
          scene={scene}
          progress={progress}
          onOpenExpert={() => switchUIMode('expert', scene.usageIndex)}
        />
      }
      id={SCENE_PANEL_ID}
      style={{ position: 'fixed', left: PANEL_LEFT, top: COLUMN_TOP }}
    >
      <SceneWorkflowDetail scene={scene} progress={progress} onShowSounds={onShowSounds} />
    </BubblePanel>
  );
}

// ─── Column ──────────────────────────────────────────────────────────────────

export interface SimpleSoundscapesProps {
  /** The same props the expert Sidebar receives — used to render the scene's sound cards. */
  sidebarProps: SidebarProps;
}

/**
 * SimpleSoundscapes Component
 *
 * Simple-mode replacement for the left sidebar: a floating column of scene
 * bubbles (waveform-ring icons), a "+" that opens the prompt composer, and one
 * floating panel at a time (composer, live workflow detail, or the scene's
 * sound cards).
 *
 * A click on a bubble only opens / reduces its panel (sound cards, or the
 * workflow view while the scene's pipeline runs). The power button — in the
 * bubble's hover flyout and the panel header — shows the scene (DAW + 3D); at
 * most one scene is powered, and none is a valid state (nothing shown). A
 * plain click on the 3D scene reduces the panel; a click on a sound sphere
 * keeps it and expands that sound's card. A right-click on a bubble opens a
 * Rename / Duplicate menu (rename edits the panel title inline). Bubbles can be
 * dragged to reorder scenes (not while a scene runs or a card is analyzing).
 *
 * Usage:
 * ```tsx
 * {uiMode === 'simple' && <SimpleSoundscapes sidebarProps={sidebarProps} />}
 * ```
 */
export function SimpleSoundscapes({ sidebarProps }: SimpleSoundscapesProps) {
  const scenes = useSoundScenes();
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  const isInSoundsStep = useUIStore((s) => s.isInSoundsStep);
  const startScene = useSceneWorkflowStore((s) => s.startScene);
  const canEdit = useCanEdit();
  const { canUseMemberTools } = usePlan();

  const columnSpace = useBubbleColumnSpace();
  useSimpleSceneHighlights();

  const [panel, setPanel] = useState<LeftPanel>(null);
  // The composer stays mounted once opened so a stray click doesn't lose a draft.
  const [composerMounted, setComposerMounted] = useState(false);
  // A scene sent from the centred Home panel (HomeSceneComposer) opens its workflow view.
  const submittedUsageIndex = useHomeComposerStore((s) => s.submittedUsageIndex);
  useEffect(() => {
    if (submittedUsageIndex === null) return;
    setPanel({ kind: 'workflow', usageIndex: submittedUsageIndex });
    useHomeComposerStore.getState().setSubmitted(null);
  }, [submittedUsageIndex]);

  // Mirror the open scene panel so a switch to Detailed mode opens the same scene.
  useEffect(() => {
    useSceneWorkflowStore.getState().setOpenSimplePanel(
      panel && panel.kind !== 'composer'
        // The chat panel edits a finished scene: Detailed mode opens its sounds.
        ? { kind: panel.kind === 'chat' ? 'scene' : panel.kind, usageIndex: panel.usageIndex }
        : null,
    );
  }, [panel]);

  // The panel and the docked DAW overlap: whichever was clicked last is on top.
  const frontLayer = useBubbleFrontLayer(
    panel ? (panel.kind === 'composer' ? 'composer' : `${panel.kind}:${panel.usageIndex}`) : null,
  );

  const closePanel = useCallback(() => setPanel(null), []);
  const openSceneCards = useCallback((usageIndex: number) => setPanel({ kind: 'scene', usageIndex }), []);
  // Opening a model / reloading the page starts with every scene pop-up reduced.
  useOnFloatingPanelsCollapse(closePanel);

  useDismissOnSceneClick(closePanel, panel !== null, () => !!sidebarProps.isLinkingEntity, KEEP_PANEL_ON);

  const selectScene = useCallback((scene: SoundScene) => {
    selectSceneByIndex(scene.usageIndex, scene.contextIndex);
  }, []);

  const toggleScenePower = useCallback((scene: SoundScene) => {
    const ui = useUIStore.getState();
    if (ui.isInSoundsStep && ui.activeSoundParentIndex === scene.usageIndex) deselectActiveScene();
    else selectScene(scene);
  }, [selectScene]);

  // The expert Sidebar is unmounted here, so Simple mode owns the "which scene
  // is shown" state: repair a stale selection (after a mode switch, a restore,
  // or a removal). "No scene powered" (null parent, out of the Sounds step) is
  // a deliberate user choice and is kept. Never overrides a valid user choice.
  useEffect(() => {
    if (activeSoundParentIndex === null && !isInSoundsStep) return;
    const valid = scenes.some((s) => s.usageIndex === activeSoundParentIndex);
    if (valid) {
      if (!isInSoundsStep) useUIStore.getState().setIsInSoundsStep(true);
      return;
    }
    const playable = scenes.filter((s) => s.generatedCount > 0);
    if (playable.length === 0) return;
    const preferred = useCardFlowStore.getState().activeUsageOriginalIndex;
    selectScene(playable.find((s) => s.usageIndex === preferred) ?? playable[playable.length - 1]);
  }, [scenes, activeSoundParentIndex, isInSoundsStep, selectScene]);

  // Coming back from Expert mode: open the scene the expert sidebar was showing.
  const focusConsumedRef = useRef(false);
  useEffect(() => {
    if (focusConsumedRef.current || scenes.length === 0) return;
    focusConsumedRef.current = true;
    const focus = useSceneWorkflowStore.getState().consumeSimpleFocus();
    const scene = focus !== null ? scenes.find((s) => s.usageIndex === focus) : undefined;
    if (!scene) return;
    if (scene.generatedCount > 0) selectScene(scene);
    const done = scene.soundCount > 0 && scene.generatedCount === scene.soundCount;
    setPanel(scene.isScenario && !done ? { kind: 'workflow', usageIndex: scene.usageIndex } : { kind: 'scene', usageIndex: scene.usageIndex });
  }, [scenes, selectScene]);

  // A focused sound (sphere / linked object / DAW track) moves an open scene
  // panel to its scene; an explicit reveal opens it (see useSoundFocusReveal).
  useSoundFocusReveal(panel, scenes, openSceneCards, selectScene);

  // Drop a panel whose scene disappeared (removed / undone).
  useEffect(() => {
    if (panel && panel.kind !== 'composer' && !scenes.some((s) => s.usageIndex === panel.usageIndex)) {
      setPanel(null);
    }
  }, [scenes, panel]);

  // Expand / reduce only — powering a scene is the flyout / header button's job.
  // Share view: the first click turns the scene on (and reduces any open panel);
  // a click on the scene already on expands / reduces it. Its panel only ever
  // lists its (read-only) sounds.
  const handleSceneClick = useCallback((scene: SoundScene, progress: SceneProgress) => {
    const ui = useUIStore.getState();
    const powered = ui.isInSoundsStep && ui.activeSoundParentIndex === scene.usageIndex;
    if (!canEdit && isPlayable(scene) && !powered) {
      selectScene(scene);
      setPanel(null);
      return;
    }
    const kind = canEdit ? panelKind(scene, progress) : 'scene';
    setPanel((p) =>
      p && p.kind !== 'composer' && p.usageIndex === scene.usageIndex ? null : { kind, usageIndex: scene.usageIndex },
    );
  }, [canEdit, selectScene]);

  // Hover-label click: open the scene's panel (never reduces).
  const handleSceneOpen = useCallback((scene: SoundScene, progress: SceneProgress) => {
    setPanel({ kind: canEdit ? panelKind(scene, progress) : 'scene', usageIndex: scene.usageIndex });
  }, [canEdit]);

  const handleSubmit = useCallback((prompt: string, options: Parameters<typeof startScene>[1]) => {
    // Before `startScene` makes its local cards: a signed-out visitor's send creates nothing.
    if (!requireAccount()) return;
    const usageIndex = startScene(prompt, options);
    setComposerMounted(false);
    setPanel({ kind: 'workflow', usageIndex });
  }, [startScene]);

  // Single source mode: the recordings become sources of a new scene, shown in its scene panel.
  const handleSubmitSources = useCallback(async (choices: SourceSoundChoice[]) => {
    if (!requireAccount()) return;
    const usageIndex = await createSourceScene(choices);
    if (usageIndex === null) return;
    setComposerMounted(false);
    setPanel({ kind: 'scene', usageIndex });
  }, []);

  const removeScene = useCallback((usageIndex: number) => {
    // Scenes are independent: removing one (even while it or others run) stops
    // only its own jobs. Removal re-keys every usage-index link (scene runs,
    // in-flight jobs, active sound parent) — later scenes shift, keep running.
    // The highlight toggles hold raw card indices: drop them rather than remap.
    useSceneHighlightStore.getState().reset();
    useAnalysisStore.getState().handleRemoveConfig(usageIndex);
    closePanel();
  }, [closePanel]);

  // Right-click menu (Rename / Duplicate).
  const openPanel = useCallback((kind: 'scene' | 'workflow', usageIndex: number) => setPanel({ kind, usageIndex }), []);
  const sceneMenu = useSceneBubbleMenu({ openPanel, panelKindFor: panelKind });

  // Drag a bubble to reorder scenes: moves the usage card (the store re-keys every
  // index link — sounds, runs, powered scene); local panel state follows here.
  const canReorderScenes = useCanReorderScenes();
  const { clearRenameRequest } = sceneMenu;
  const handleSceneReorder = useCallback((from: number, to: number) => {
    const fromUsage = scenes[from]?.usageIndex;
    const toUsage = scenes[to]?.usageIndex;
    if (fromUsage === undefined || toUsage === undefined || fromUsage === toUsage) return;
    useAnalysisStore.getState().handleReorderConfigs(fromUsage, toUsage);
    const mapIndex = createMoveIndexMapper(fromUsage, toUsage);
    setPanel((p) => (p && p.kind !== 'composer' ? { ...p, usageIndex: mapIndex(p.usageIndex) ?? p.usageIndex } : p));
    clearRenameRequest();
  }, [scenes, clearRenameRequest]);

  const panelScene =
    panel && panel.kind !== 'composer' ? scenes.find((s) => s.usageIndex === panel.usageIndex) : undefined;
  const panelFootnote = useAnalysisStore((s) =>
    panelScene ? s.analysisConfigs[panelScene.usageIndex]?.footnote : undefined,
  );

  // Scroll the open panel's scene into view, else the selected (playing) one.
  const focusUsageIndex =
    panel && panel.kind !== 'composer' ? panel.usageIndex : isInSoundsStep ? activeSoundParentIndex : null;
  const focusIndex = scenes.findIndex((s) => s.usageIndex === focusUsageIndex);

  const isPowered = (usageIndex: number) => isInSoundsStep && activeSoundParentIndex === usageIndex;

  return (
    <>
      <BubbleHeading style={{ left: SIMPLE_MODE.EDGE_MARGIN, top: SIMPLE_MODE.TOP_OFFSET }}>Soundscapes</BubbleHeading>
      <BubbleScrollColumn
        id={SIMPLE_MODE.SOUNDSCAPES_COLUMN_ID}
        availablePx={columnSpace.soundscapes}
        focusIndex={focusIndex}
        style={{ left: SIMPLE_MODE.EDGE_MARGIN, top: COLUMN_TOP, zIndex: SIMPLE_MODE.Z_INDEX }}
        onReorder={canEdit && canReorderScenes ? handleSceneReorder : undefined}
        items={scenes.map((scene) => (
          <SceneBubble
            // scene_id follows the scene when its index changes (reorder / removal).
            key={scene.sceneId || scene.usageIndex}
            scene={scene}
            selected={isPowered(scene.usageIndex)}
            open={panel !== null && panel.kind !== 'composer' && panel.usageIndex === scene.usageIndex}
            onClick={handleSceneClick}
            onOpen={handleSceneOpen}
            onTogglePower={toggleScenePower}
            onContextMenu={canEdit ? sceneMenu.openMenu : undefined}
          />
        ))}
        addButton={
          <BubbleAddButton
            label={scenes.length === 0 ? 'Describe a scene to begin' : 'New sound scene'}
            id={NEW_SCENE_ADD_BUTTON_ID}
            active={panel?.kind === 'composer'}
            onClick={() => {
              // "+" starts a new scene card: it replaces the centred Home panel.
              useHomeComposerStore.getState().dismiss();
              setComposerMounted(true);
              setPanel((p) => (p?.kind === 'composer' ? null : { kind: 'composer' }));
            }}
          />
        }
      />

      {sceneMenu.menu && (
        <ContextMenu
          x={sceneMenu.menu.x}
          y={sceneMenu.menu.y}
          title={SIMPLE_MODE.SCENE_MENU_TITLE}
          items={sceneMenu.items}
          onClose={sceneMenu.closeMenu}
        />
      )}

      {/* Zero-size stacking context for the panels (fixed children keep their
          viewport coordinates). The capture handler also sees clicks from the
          panels' portaled popups, which bubble through the React tree. */}
      <div
        onPointerDownCapture={frontLayer.onPointerDownCapture}
        style={{ position: 'relative', zIndex: frontLayer.zIndex }}
      >
      {panel?.kind === 'composer' && (
        <BubbleLink anchorId={NEW_SCENE_ADD_BUTTON_ID} panelId={COMPOSER_PANEL_ID} />
      )}
      {panel && panel.kind !== 'composer' && panelScene && (
        <BubbleLink anchorId={bubbleAnchorId(LINK_COLUMN, panelScene.usageIndex)} panelId={SCENE_PANEL_ID} />
      )}
      {composerMounted && (
        <div style={{ display: panel?.kind === 'composer' ? undefined : 'none' }}>
          <BubblePanel
            ariaLabel="New sound scene"
            title="New sound scene"
            onReduce={closePanel}
            width={SIMPLE_MODE.COMPOSER_WIDTH}
            id={COMPOSER_PANEL_ID}
          style={{ position: 'fixed', left: PANEL_LEFT, top: COLUMN_TOP }}
          >
            <SceneComposer onSubmit={handleSubmit} onSubmitSources={handleSubmitSources} onClose={closePanel} />
          </BubblePanel>
        </div>
      )}

      {panel?.kind === 'workflow' && panelScene && (
        <WorkflowPanel
          scene={panelScene}
          powered={isPowered(panelScene.usageIndex)}
          onTogglePower={() => toggleScenePower(panelScene)}
          onReduce={closePanel}
          onShowSounds={() => setPanel({ kind: 'scene', usageIndex: panelScene.usageIndex })}
          onRemove={() => removeScene(panelScene.usageIndex)}
          renameProps={sceneMenu.renamePropsFor(panelScene.usageIndex)}
        />
      )}

      {panel?.kind === 'scene' && panelScene && (
        <BubblePanel
          ariaLabel={`${panelScene.title} sounds`}
          title={panelScene.title}
          titleTooltip={panelScene.fullTitle}
          {...sceneMenu.renamePropsFor(panelScene.usageIndex)}
          onReduce={closePanel}
          onRemove={() => removeScene(panelScene.usageIndex)}
          removeTitle="Remove scene"
          removeConfirmMessage={REMOVE_SCENE_MESSAGE}
          onTogglePower={isPlayable(panelScene) ? () => toggleScenePower(panelScene) : undefined}
          powered={isPowered(panelScene.usageIndex)}
          powerTitle={powerTitle(isPowered(panelScene.usageIndex))}
          footerNote={canEdit || panelFootnote
            ? <SceneFootnote usageIndex={panelScene.usageIndex} footnote={panelFootnote} />
            : undefined}
          footerActions={canEdit && isPlayable(panelScene) ? (
            canUseMemberTools ? (
              <button
                type="button"
                className="bubble-chip"
                onClick={() => setPanel({ kind: 'chat', usageIndex: panelScene.usageIndex })}
              >
                {SCENE_EDIT.TITLE}
              </button>
            ) : (
              <PlanLockButton label={SCENE_EDIT.TITLE} feature="sceneEdit" />
            )
          ) : undefined}
          id={SCENE_PANEL_ID}
          style={{ position: 'fixed', left: PANEL_LEFT, top: COLUMN_TOP }}
        >
          <div className="mb-2">
            <SceneSettingsSummary usageIndex={panelScene.usageIndex} />
          </div>
          <SoundGenerationSection
            {...buildSoundGenerationSectionProps(sidebarProps, panelScene.usageIndex)}
          />
        </BubblePanel>
      )}

      {panel?.kind === 'chat' && panelScene && canUseMemberTools && (
        <BubblePanel
          ariaLabel={`${panelScene.title} edit chat`}
          title={panelScene.title}
          titleTooltip={panelScene.fullTitle}
          {...sceneMenu.renamePropsFor(panelScene.usageIndex)}
          subtitle={SCENE_EDIT.TITLE}
          onReduce={closePanel}
          onTogglePower={isPlayable(panelScene) ? () => toggleScenePower(panelScene) : undefined}
          powered={isPowered(panelScene.usageIndex)}
          powerTitle={powerTitle(isPowered(panelScene.usageIndex))}
          footerActions={
            <button
              type="button"
              className="bubble-chip"
              onClick={() => setPanel({ kind: 'scene', usageIndex: panelScene.usageIndex })}
            >
              Show sounds
            </button>
          }
          id={SCENE_PANEL_ID}
          style={{ position: 'fixed', left: PANEL_LEFT, top: COLUMN_TOP }}
        >
          <SceneEditChat usageIndex={panelScene.usageIndex} autoFocus />
        </BubblePanel>
      )}
      </div>
    </>
  );
}
