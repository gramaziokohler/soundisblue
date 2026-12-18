'use client';

/** Pre-generation sound card content wrapping the mode configuration UI with the shared body, volume and position controls. */

import { defaultLevelDbA } from '@/lib/audio/utils/calibrated-level';
import { SoundConfigContent, type SoundConfigContentProps } from './SoundConfigContent';
import { SoundCardBody } from './SoundCardBody';
import { SearchBar } from '@/components/ui/SearchBar';
import { useCatalogBrowse, type CatalogBrowseState, type CatalogBrowseActions } from '@/hooks/useCatalogBrowse';
import type { SoundDirectivity } from '@/types/directivity';
import { useCanEdit } from '@/hooks/useCanEdit';

interface SoundPreContentProps extends SoundConfigContentProps {
  /**
   * Render only the generation settings (no position widget). Used inside a
   * generated card's settings section, where SoundResultContent already owns
   * the generated sound's position.
   */
  settingsOnly?: boolean;
}

/**
 * SoundPreContent
 *
 * Pre-generation sound card content. Wraps the mode-specific configuration UI
 * (TextToAudioMode, UploadMode, CatalogMode, etc.) with the shared controls
 * layout: volume slider, interval slider/timestamps, and position x/y/z widget.
 *
 * Layout (left column):
 *   1. x/y/z position widget (always visible)
 *   2. The type-specific UI (textarea, upload area, etc.) — text-to-audio
 *      sliders are collapsed under an "Additional settings" toggle inside
 *      TextToAudioMode.
 *
 * This is the `beforeContent` for the Sound Card component, and (with
 * `settingsOnly`) the editable settings of a generated card.
 * SoundResultContent is the `afterContent`.
 */
export function SoundPreContent(props: SoundPreContentProps) {
  const { config, index, onUpdateConfig, settingsOnly = false, ...configProps } = props;

  // ── Derive shared-control values from config ──────────────────────────────
  const categoryDefaultDbA = defaultLevelDbA(config.category);
  const levelDbA = config.level_dba ?? categoryDefaultDbA;

  // Entity is linked when config.entity exists
  const entityIndex: number | undefined = config.entity
    ? (typeof config.entity.index === 'number' ? config.entity.index : -1)
    : undefined;

  // Position to display: entity bbox center when linked, explicit override otherwise.
  const displayedPosition: [number, number, number] | undefined = config.entity
    ? (() => {
        const ec = config.entity!;
        if (ec.bounds?.center) return ec.bounds.center as [number, number, number];
        if (Array.isArray(ec.position) && ec.position.length >= 3)
          return [ec.position[0], ec.position[1], ec.position[2]] as [number, number, number];
        return undefined;
      })()
    : config.position;

  // ── Callbacks ─────────────────────────────────────────────────────────────
  // NOTE: no volume slider on pending cards — the level is only meaningful once
  // the sound exists (and, for scenario sounds, is set by the orchestrator). The
  // slider is rendered by SoundResultContent on generated cards only.

  const handleUpdatePosition = (pos: [number, number, number]) =>
    onUpdateConfig(index, 'position', pos);

  // Pattern + orientation set before generation; copied onto the generated events.
  const handleUpdateDirectivity = (next: SoundDirectivity | undefined) =>
    onUpdateConfig(index, 'directivity', next);

  const handleUnlinkEntity = () =>
    onUpdateConfig(index, 'entity' as any, undefined as any);

  const currentType = config.type || 'text-to-audio';

  // ── Catalog search state (lifted so SearchBar can render full-width) ───────
  const catalogBrowse = useCatalogBrowse();
  const canEdit = useCanEdit();
  const isCatalog = currentType === 'catalog';
  const catalogSearchState: (CatalogBrowseState & CatalogBrowseActions) | undefined = isCatalog ? catalogBrowse : undefined;

  const fullWidthHeader = isCatalog ? (
    <SearchBar
      value={catalogBrowse.searchQuery}
      onChange={(v) => catalogBrowse.setSearchQuery(v)}
      placeholder="Search sounds..."
      isLoading={catalogBrowse.isSearchingAll}
    />
  ) : undefined;

  // For text-to-audio: render just the textarea; sliders go in an "Additional
  // settings" collapse inside TextToAudioMode.
  const isTextToAudio = currentType === 'text-to-audio';

  // Share view: a not-yet-generated card only shows its prompt, never the editors.
  if (!canEdit) {
    return config.prompt ? <p className="text-xs text-secondary-hover whitespace-pre-wrap">{config.prompt}</p> : null;
  }

  return (
    <SoundCardBody
      fullWidthHeader={fullWidthHeader}
      mainContent={
        <SoundConfigContent
          config={config}
          index={index}
          onUpdateConfig={onUpdateConfig}
          hideTextToAudioSliders={isTextToAudio}
          catalogState={catalogSearchState}
          {...configProps}
        />
      }
      levelDbA={levelDbA}
      defaultLevelDbA={categoryDefaultDbA}
      position={displayedPosition}
      entityIndex={entityIndex}
      directivity={config.directivity}
      onUpdateDirectivity={settingsOnly ? undefined : handleUpdateDirectivity}
      onUpdatePosition={settingsOnly ? undefined : handleUpdatePosition}
      onUnlinkEntity={settingsOnly ? undefined : handleUnlinkEntity}
      storeContext="soundscape"
    />
  );
}

