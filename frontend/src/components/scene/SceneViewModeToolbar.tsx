'use client';

/** Top-center pill that switches the viewer between Sounds, Default and Acoustics view modes. */

import { useSpeckleStore, useAcousticLayerStore, useUIStore } from '@/store';
import { useCanEdit } from '@/hooks/useCanEdit';
import { VIEW_MODE_TOOLBAR_ID } from '@/utils/constants';
import { AbsorptionLegend } from '@/components/scene/AbsorptionLegend';
import { HoverTip } from '@/components/ui/HoverTip';

type ViewMode = 'dark' | 'default' | 'acoustic';

const VIEW_MODES: { mode: ViewMode; label: string; description: string }[] = [
  { mode: 'dark', label: 'Sounds', description: 'Sounds are represented as blue light' },
  { mode: 'default', label: 'Default', description: 'Shaded — ambient light' },
  { mode: 'acoustic', label: 'Acoustics', description: 'Simplified acoustic model for simulation' },
];

/**
 * SceneViewModeToolbar Component
 *
 * Top-center `Sounds | Default | Acoustics` segmented pill. Hovering an item
 * opens a hover tip with its name and a one-line description.
 * In Acoustics mode the editor shows the acoustic-region status chip under it,
 * the share view the absorption colour key (AbsorptionLegend) instead.
 */
export function SceneViewModeToolbar() {
  const viewMode = useSpeckleStore((s) => s.viewMode);
  const setViewMode = useSpeckleStore((s) => s.setViewMode);
  const acousticGeometryIds = useAcousticLayerStore((s) => s.selectedAcousticGeometryIds);
  const acousticFaceCount = useAcousticLayerStore((s) => s.selectedAcousticFaceCount);
  const isWholeModel = useAcousticLayerStore((s) => s.isWholeModel);
  const hasAcousticRegion = useAcousticLayerStore((s) => s.selectedAcousticLayerIds.length > 0);
  const canEdit = useCanEdit();

  return (
    <div
      className="absolute top-4 z-20 pointer-events-auto flex flex-col items-center gap-1"
      style={{ left: '50%', transform: 'translateX(-50%)' }}
    >
      <div
        id={VIEW_MODE_TOOLBAR_ID}
        className="flex items-center rounded-md overflow-hidden frosted-surface backdrop-blur-lg backdrop-saturate-150"
        style={{
          border: '1px solid var(--color-secondary-light)',
        }}
        role="radiogroup"
        aria-label="View mode"
      >
        {VIEW_MODES.map(({ mode, label, description }) => {
          const isActive = viewMode === mode;
          return (
            <HoverTip key={mode} label={label} note={description}>
              <button
                role="radio"
                aria-checked={isActive}
                aria-description={description}
                onClick={() => setViewMode(mode)}
                className="px-2.5 py-1 text-[10px] font-medium transition-colors"
                style={{
                  backgroundColor: isActive
                    ? 'var(--color-primary)'
                    : 'transparent',
                  color: isActive ? 'var(--color-on-blue)' : 'var(--color-secondary-hover)',
                  borderRight: mode !== 'acoustic' ? '1px solid var(--color-border-strong)' : undefined,
                }}
              >
                {label}
              </button>
            </HoverTip>
          );
        })}
      </div>

      {/* Acoustic region status chip (editor) — tells the designer what Acoustics mode is showing. */}
      {viewMode === 'acoustic' && canEdit && (
        <HoverTip label="Open the Object Explorer to change the acoustic region">
          <button
            type="button"
            onClick={() => useUIStore.getState().setShowObjectExplorer(true)}
            className="rounded-full px-2.5 py-1 text-[10px] font-medium transition-colors frosted-surface backdrop-blur-lg backdrop-saturate-150"
            style={{
              border: '1px solid var(--color-overlay-border)',
              color: 'var(--color-secondary-hover)',
            }}
          >
            {hasAcousticRegion
              ? (isWholeModel
                ? `Acoustic region · whole model · ${acousticFaceCount.toLocaleString()} faces`
                : `Acoustic region · ${acousticGeometryIds.length} surface${acousticGeometryIds.length === 1 ? '' : 's'} · ${acousticFaceCount.toLocaleString()} faces`)
              : 'No acoustic region yet — pick surfaces'}
          </button>
        </HoverTip>
      )}

      {/* Share view: what the Acoustics colours mean. */}
      {viewMode === 'acoustic' && !canEdit && <AbsorptionLegend />}
    </div>
  );
}
