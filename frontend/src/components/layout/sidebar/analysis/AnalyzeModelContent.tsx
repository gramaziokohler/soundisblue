'use client';

/** Pre-analysis configuration UI of the model-analysis card with viewer screenshot capture and optional text context. */

import { useState, useRef, useEffect, useMemo, useCallback, type ChangeEvent } from 'react';
import { toPng } from 'html-to-image';
import type { AnalyzeModelConfig, AnalysisConfig } from '@/types/analysis';
import { useSpeckleStore, useUIStore, useModelStore, runWithoutUndo, rebaseUndoHistory } from '@/store';
import { getRootNodesForModel } from '@/hooks/useSpeckleTree';
import { getObjectLayers } from '@/lib/model/layer-queries';
import { DashedAddButton } from '@/components/ui/DashedAddButton';
import { ContextMenu } from '@/components/ui/ContextMenu';
import { HoverTip } from '@/components/ui/HoverTip';
import { Notice } from '@/components/ui/Notice';
import { MODEL_ANALYSIS_ENTITY_WARNING } from '@/utils/constants';
import { filterVisibleAnalysisEntities, isAnalysisGeometry } from '@/utils/analysisEntities';

/**
 * AnalyzeModelContent
 *
 * Configuration UI for the 'model-analysis' card type (before analysis runs).
 * Lets the user capture screenshots and provide optional text context.
 */

interface AnalyzeModelContentProps {
  config: AnalyzeModelConfig;
  index: number;
  isAnalyzing: boolean;
  onUpdateConfig: (index: number, updates: Partial<AnalyzeModelConfig>) => void;
}

export function AnalyzeModelContent({
  config,
  index,
  isAnalyzing,
  onUpdateConfig,
}: AnalyzeModelContentProps) {
  const { getViewerRef } = useSpeckleStore.getState();
  // Re-run the tree load after each model load (this component no longer
  // re-renders on every speckleStore write, which used to retrigger it).
  const worldTreeVersion = useSpeckleStore((s) => s.worldTreeVersion);
  const viewerRef = useMemo<{ current: any }>(
    () => ({ get current() { return getViewerRef(); } }),
    [getViewerRef],
  );

  // World tree loading — populates modelEntities
  const hasLoadedTreeRef = useRef(false);
  const [entityCount, setEntityCount] = useState(config.modelEntities.length);
  const modelTree = useModelStore((s) => s.tree);

  useEffect(() => {
    if (!viewerRef?.current || !config.speckleData) return;

    const attemptLoad = () => {
      if (!viewerRef.current) return false;
      const tree = viewerRef.current.getWorldTree();
      if (!tree) return false;
      const rootNodes = getRootNodesForModel(tree);
      if (!rootNodes || rootNodes.length === 0) return false;

      hasLoadedTreeRef.current = true;

      const entities: any[] = [];
      let idx = 0;

      // Layer names whose entire subtree must be excluded from the entity list
      const _EXCLUDED_MODEL_LAYERS = new Set(['acoustics', 'soundscape']);

      // A local model's viewer tree has no layers: take them from the manifest tree.
      const manifestTree = useModelStore.getState().tree;
      const objectLayers = manifestTree ? getObjectLayers(manifestTree) : null;

      const processNode = (node: any, excludeSubtree = false, parentLayer = '') => {
        if (!node) return;
        const hasRV = node.model?.renderView || node.renderView;
        const raw = node.raw || node.model?.raw || {};
        const id = raw.id || node.model?.id || node.id || `node-${idx}`;
        const speckleType = raw.speckle_type || raw.speckle?.type || 'Object';
        const name = raw.name || node.model?.name || speckleType.split('.').pop() || 'Object';

        // Skip this node and its entire subtree if it belongs to an excluded layer
        const local = objectLayers?.get(id);
        const isExcluded = excludeSubtree || [name, ...(local?.lineage ?? [])]
          .some((n) => _EXCLUDED_MODEL_LAYERS.has(n.toLowerCase().trim()));

        // Collection/Layer nodes set the layer context for their children
        const isContainer = speckleType.includes('Collection') || speckleType.includes('Layer');
        const currentLayer = isContainer && name !== 'Object' ? name : parentLayer;

        if (!isExcluded && (hasRV || raw.speckle_type)) {
          // Extract bounding box from the viewer's render view (raw.bbox is an
          // unresolved Speckle reference and is always null at this stage)
          const aabb = (node.model?.renderView || node.renderView)?.aabb;
          const bbox = aabb
            ? { min: { x: aabb.min.x, y: aabb.min.y, z: aabb.min.z },
                max: { x: aabb.max.x, y: aabb.max.y, z: aabb.max.z } }
            : null;
          entities.push({
            id, index: idx++, type: speckleType, name, speckle_type: speckleType,
            layer: local?.name ?? (raw.layer || (isContainer ? '' : currentLayer)),
            raw, nodeId: id, bbox,
          });
        }
        const children = node.model?.children || node.children;
        if (children && Array.isArray(children)) {
          children.forEach((child: any) => processNode(child, isExcluded, currentLayer));
        }
      };

      rootNodes.forEach((node: any) => processNode(node));

      if (entities.length > 0 && entities.length !== config.modelEntities.length) {
        // Refreshing the extracted entities is a load, not an edit: no undo
        // step, and history snapshots of this card get the same entities.
        runWithoutUndo(() => onUpdateConfig(index, { modelEntities: entities }));
        rebaseUndoHistory<{ analysisConfigs: AnalysisConfig[] }>('analysis', (snap) => {
          const card = snap.analysisConfigs[index];
          if (card?.type !== 'model-analysis') return snap;
          const analysisConfigs = [...snap.analysisConfigs];
          analysisConfigs[index] = { ...card, modelEntities: entities };
          return { ...snap, analysisConfigs };
        });
        setEntityCount(entities.length);
      } else if (config.modelEntities.length > 0) {
        setEntityCount(config.modelEntities.length);
      }

      return true;
    };

    if (attemptLoad()) return;

    const timeouts: NodeJS.Timeout[] = [];
    [500, 1000, 1500, 2000, 2500, 3000].forEach((delay) => {
      timeouts.push(setTimeout(() => { if (!hasLoadedTreeRef.current) attemptLoad(); }, delay));
    });
    return () => timeouts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerRef?.current, config.speckleData, worldTreeVersion, modelTree]);

  // Keep entityCount in sync when config changes externally
  useEffect(() => {
    setEntityCount(config.modelEntities.length);
  }, [config.modelEntities.length]);

  const hasModel = config.speckleData !== undefined || config.modelEntities.length > 0;

  // Geometry entities the LLM will actually receive (hidden / non-isolated layers
  // excluded). The applied* arrays are reactive mirrors of the viewer filtering
  // state; the live getters are the same source analysisStore uses at run time.
  const appliedHiddenIds = useSpeckleStore((s) => s.appliedHiddenIds);
  const appliedIsolatedIds = useSpeckleStore((s) => s.appliedIsolatedIds);
  const visibleEntityCount = useMemo(() => {
    const { getExplorerHiddenIds, getExplorerIsolatedIds } = useSpeckleStore.getState();
    return filterVisibleAnalysisEntities(
      config.modelEntities.filter(isAnalysisGeometry),
      getExplorerHiddenIds(),
      getExplorerIsolatedIds(),
    ).length;
  }, [config.modelEntities, appliedHiddenIds, appliedIsolatedIds]);

  return (
    <div className="card-stack">
      {!hasModel && (
        <div
          className="rounded p-3 text-xs text-center"
          style={{
            backgroundColor: 'var(--color-secondary-lighter)',
            color: 'var(--color-secondary-hover)',
          }}
        >
          No model loaded. Import a 3D model from the right sidebar.
        </div>
      )}

      {hasModel && (

        <div className="card-stack">

          {/* Entity count */}
          <div className="text-xxs" style={{ color: 'var(--color-text-3)' }}>
            {entityCount > 0
              ? `${entityCount} object${entityCount !== 1 ? 's' : ''} detected`
              : 'Loading model objects…'}
          </div>

          {visibleEntityCount > MODEL_ANALYSIS_ENTITY_WARNING && (
            <Notice
              type="warning"
              message={`Your model has ${visibleEntityCount.toLocaleString()} visible entities — the LLM may take minutes to process them. Hide layers in the Object Explorer (e.g. ceiling tiles, structure, repeated details) to speed up the analysis.`}
            />
          )}


          {/* Optional user context */}
          <div className="card-field">
            <label className="text-xxs font-medium" style={{ color: 'var(--color-secondary-hover)' }}>
              Context (optional)
            </label>
            <textarea
              rows={2}
              placeholder="Describe the space, use case, or any context to guide analysis…"
              value={config.userContext}
              onChange={(e) => onUpdateConfig(index, { userContext: e.target.value })}
              disabled={isAnalyzing}
              className="w-full text-xs rounded px-2 py-1.5 resize-none"
              style={{
                backgroundColor: 'var(--color-secondary-lighter)',
                color: 'var(--color-foreground)',
                border: '1px solid var(--color-secondary-light)',
                outline: 'none',
              }}
            />
          </div>

          {/* Capture view section */}
          <CaptureViewSection
            index={index}
            screenshots={config.liveScreenshots}
            screenshotFilenames={config.liveScreenshotFilenames ?? []}
            onUpdateConfig={onUpdateConfig}
          />

        </div>
      )}
    </div>
  );
}

// ─── CaptureViewSection ───────────────────────────────────────────────────────

interface CaptureViewSectionProps {
  index: number;
  screenshots: string[];
  screenshotFilenames: string[];
  onUpdateConfig: (index: number, updates: Partial<AnalyzeModelConfig>) => void;
}

function CaptureViewSection({ index, screenshots, screenshotFilenames, onUpdateConfig }: CaptureViewSectionProps) {
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addButtonRef = useRef<HTMLSpanElement>(null);

  const handleCapture = useCallback(async () => {
    const container = document.getElementById('speckle-scene-container');
    if (!container) { setError('Viewer not found'); return; }
    setIsBusy(true);
    setError(null);
    const { showGroundGrid, setShowGroundGrid } = useUIStore.getState();
    const wasShowingGrid = showGroundGrid;
    try {
      if (!wasShowingGrid) {
        setShowGroundGrid(true);
        await new Promise<void>((resolve) => setTimeout(resolve, 300));
      }
      const dataUrl = await toPng(container, { cacheBust: true });
      const res = await fetch('/api/screenshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUrl }),
      });
      if (!res.ok) throw new Error(`Server error: ${res.status}`);
      const { image, filename } = (await res.json()) as { image: string; filename: string };
      onUpdateConfig(index, {
        liveScreenshots: [...screenshots, image],
        liveScreenshotFilenames: [...screenshotFilenames, filename],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Capture failed');
    } finally {
      if (!wasShowingGrid) {
        setShowGroundGrid(false);
      }
      setIsBusy(false);
    }
  }, [index, screenshots, screenshotFilenames, onUpdateConfig]);

  const handleUpload = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []).filter((f) => f.type.startsWith('image/'));
      e.target.value = '';
      if (files.length === 0) return;
      setIsBusy(true);
      setError(null);
      try {
        const addedImages: string[] = [];
        const addedFilenames: string[] = [];
        for (const file of files) {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
            reader.readAsDataURL(file);
          });
          const res = await fetch('/api/screenshot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: dataUrl }),
          });
          if (!res.ok) throw new Error(`Server error: ${res.status}`);
          const { image, filename } = (await res.json()) as { image: string; filename: string };
          addedImages.push(image);
          addedFilenames.push(filename);
        }
        onUpdateConfig(index, {
          liveScreenshots: [...screenshots, ...addedImages],
          liveScreenshotFilenames: [...screenshotFilenames, ...addedFilenames],
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Upload failed');
      } finally {
        setIsBusy(false);
      }
    },
    [index, screenshots, screenshotFilenames, onUpdateConfig],
  );

  const handleRemove = useCallback(
    (i: number) => {
      const filename = screenshotFilenames[i];
      if (filename) {
        fetch(`/api/screenshot?filename=${encodeURIComponent(filename)}`, { method: 'DELETE' }).catch(() => {});
      }
      onUpdateConfig(index, {
        liveScreenshots: screenshots.filter((_, idx) => idx !== i),
        liveScreenshotFilenames: screenshotFilenames.filter((_, idx) => idx !== i),
      });
    },
    [index, screenshots, screenshotFilenames, onUpdateConfig],
  );

  const handleOpenMenu = useCallback(() => {
    const rect = addButtonRef.current?.getBoundingClientRect();
    setMenuPos(rect ? { x: rect.left, y: rect.bottom + 4 } : { x: 0, y: 0 });
  }, []);

  return (
    <div className="card-field">
      <label className="text-xxs font-medium" style={{ color: 'var(--color-secondary-hover)' }}>
        Screenshots (optional)
      </label>
      <div className="flex flex-wrap gap-1.5">
        {screenshots.map((src, i) => (
          <Thumbnail key={i} src={src} onRemove={() => handleRemove(i)} />
        ))}
        <span ref={addButtonRef} className="flex-shrink-0 self-center">
          <DashedAddButton
            onClick={handleOpenMenu}
            disabled={isBusy}
            icon={isBusy ? '…' : '+'}
            style={{
              cursor: isBusy ? 'wait' : 'pointer',
              opacity: isBusy ? 0.6 : 1,
            }}
            title="Add screenshot"
          />
        </span>
      </div>
      {error && (
        <p className="text-xs" style={{ color: 'var(--color-error)' }}>{error}</p>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleUpload}
        className="hidden"
      />
      {menuPos && (
        <ContextMenu
          x={menuPos.x}
          y={menuPos.y}
          items={[
            { key: 'capture', label: 'Capture current view', onClick: handleCapture },
            { key: 'upload', label: 'Upload image…', onClick: () => fileInputRef.current?.click() },
          ]}
          onClose={() => setMenuPos(null)}
        />
      )}
    </div>
  );
}

// ─── Thumbnail ────────────────────────────────────────────────────────────────

function Thumbnail({ src, onRemove }: { src: string; onRemove: () => void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      className="relative rounded overflow-hidden flex-shrink-0"
      style={{ width: 52, height: 52 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <img src={src} alt="capture" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      {hovered && (
        <HoverTip label="Remove">
          <button
            onClick={onRemove}
            className="absolute top-0 right-0 flex items-center justify-center rounded-bl"
            style={{
              width: 16, height: 16, fontSize: 10, lineHeight: 1,
              backgroundColor: 'var(--color-overlay-bg)', color: 'var(--foreground)',
              cursor: 'pointer', border: 'none', padding: 0,
            }}
            aria-label="Remove"
          >×</button>
        </HoverTip>
      )}
    </div>
  );
}
