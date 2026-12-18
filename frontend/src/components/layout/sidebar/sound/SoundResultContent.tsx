'use client';

/** Post-generation sound card content with the waveform player, position, volume, mute and variation controls. */

import { useState } from 'react';
import type { SoundEvent } from '@/types';
import { useAudioControlsStore } from '@/store';
import { defaultLevelDbA, playbackGainDb } from '@/lib/audio/utils/calibrated-level';
import { normalizeSoundCategory } from '@/utils/constants';
import { useSoundscapeStore } from '@/store/soundscapeStore';
import { SoundCardWaveSurfer } from '@/components/audio/SoundCardWaveSurfer';
import { SoundCardBody } from './SoundCardBody';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { HelperHint } from '@/components/ui/HelperHint';
import { SoundVariationChips } from './SoundVariationChips';
import { RoomTargetLevel } from './RoomTargetLevel';

/**
 * SoundResultContent Component
 *
 * Renders the playback controls for a generated sound.
 * Shows waveform, position, volume slider, and mute controls.
 *
 * The letter-square variant selector is rendered by the Card component
 * (see Card `variants` / `showVariantsPostGen`), not here.
 *
 * This is the `afterContent` for the Sound Card component.
 */

export interface SoundResultContentProps {
  generatedSound: SoundEvent;
  index: number;
  variants: SoundEvent[];
  selectedVariantIdx: number;
  isPreviewPlaying: boolean;
  isMuted: boolean;
  /** Silent mode: waveform renders visually but produces no audio (prevents double playback) */
  silent?: boolean;
  /** The user's fader levels (dB(A) at 1 m) by sound id. */
  soundVolumes: { [soundId: string]: number };
  /** The card plays as a global room tone (no origin): its level is the level in the room. */
  isRoomTone?: boolean;
  onPreviewPlayPause?: (soundId: string) => void;
  onPreviewStop?: (soundId: string) => void;
  onVolumeChange?: (soundId: string, levelDbA: number) => void;
  onUpdatePosition?: (soundId: string, position: [number, number, number]) => void;
  onUnlinkEntity?: () => void;
  onMute?: (soundId: string) => void;
  /** Whether a new variant is being generated for this card. */
  isRegenerating?: boolean;
  /** The index of the variant that is currently being generated (variants.length). */
  pendingVariantIdx?: number;
}

/** Spinner icon reused across the pending-variant placeholder. */
function SpinnerIcon() {
  return (
    <svg className="animate-spin h-3 w-3" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
    </svg>
  );
}

export function SoundResultContent({
  generatedSound,
  variants,
  selectedVariantIdx,
  isPreviewPlaying,
  isMuted,
  silent = false,
  soundVolumes,
  isRoomTone = false,
  onPreviewPlayPause,
  onPreviewStop,
  onVolumeChange,
  onUpdatePosition,
  onUnlinkEntity,
  onMute,
  isRegenerating = false,
  pendingVariantIdx: _pendingVariantIdx,
}: SoundResultContentProps) {
  const isShowingPending = isRegenerating && selectedVariantIdx === _pendingVariantIdx;

  // Unlink confirmation — clicking the link/unlink button asks first.
  const [showUnlinkConfirm, setShowUnlinkConfirm] = useState(false);

  const unlinkConfirm = showUnlinkConfirm && onUnlinkEntity ? (
    <ConfirmDialog
      message="Unlink sound from this entity? Its position will become manually editable."
      confirmLabel="Unlink"
      onConfirm={() => { setShowUnlinkConfirm(false); onUnlinkEntity(); }}
      onCancel={() => setShowUnlinkConfirm(false)}
      onBlueBackground
    />
  ) : null;

  // Vanishing viewer message that fades away automatically (HelperHint).
  const unlinkHint = (
    <HelperHint
      text={showUnlinkConfirm ? 'Separating the sound from the 3D entity…' : null}
    />
  );

  // The level is keyed by the PRIMARY (lowest copy_index) variant so the sound card
  // and the DAW track fader read/write the SAME entry and stay in sync. The
  // orchestrator's per-sound level lives on the event's level_dba (dB(A) at 1 m).
  const primaryVariant = [...variants].sort(
    (a, b) => ((a as any).copy_index ?? 0) - ((b as any).copy_index ?? 0),
  )[0];
  const volumeKey = primaryVariant?.id ?? generatedSound.id;
  const categoryDefaultDbA = defaultLevelDbA((primaryVariant ?? generatedSound).category);
  // A positioned background source (grille, machine) can be set for a mean level at the active run's listeners.
  const positionedBackground = !isRoomTone && normalizeSoundCategory((primaryVariant ?? generatedSound).category) === 'background';
  const currentLevelDbA = soundVolumes[volumeKey] ?? generatedSound.level_dba ?? categoryDefaultDbA;
  // The WAV is calibrated to the GLOBAL base anchor — the preview gain (with the scene
  // listening gain) is applied relative to it so the card preview matches playback / export.
  const globalBaseDbfs = useAudioControlsStore((s) => s.globalBaseDbfs);
  const listeningGainDb = useAudioControlsStore((s) => s.listeningGainDb);
  const previewGainDb = playbackGainDb(currentLevelDbA, globalBaseDbfs, generatedSound.level_profile?.a_correction_db ?? 0)
    + listeningGainDb;
  // Directivity is card-level state (shared by the variants), written straight to the store.
  const updateSoundDirectivity = useSoundscapeStore((s) => s.updateSoundDirectivity);

  // When showing the pending variant (regenerating), render a progress placeholder
  if (isShowingPending) {
    return (
      <>
        {unlinkConfirm}
        {unlinkHint}
        <SoundCardBody
        mainContent={
          <div className="flex items-center gap-2 py-1 px-2">
            <SpinnerIcon />
            <span className="text-xs text-on-blue">
              Generating new variant...
            </span>
          </div>
        }
        levelDbA={currentLevelDbA}
        defaultLevelDbA={categoryDefaultDbA}
        isRoomTone={isRoomTone}
        position={generatedSound.position}
        entityIndex={generatedSound.entity_index}
        onVolumeChange={onVolumeChange ? (level) => onVolumeChange(volumeKey, level) : undefined}
        onUpdatePosition={onUpdatePosition ? (pos) => onUpdatePosition(generatedSound.id, pos) : undefined}
        onUnlinkEntity={onUnlinkEntity ? () => setShowUnlinkConfirm(true) : undefined}
        isMuted={isMuted}
        onMuteChange={onMute ? (muted: boolean) => {
          if (muted !== isMuted) onMute(generatedSound.id);
        } : undefined}
        storeContext="audioControls"
        onBlueBackground
      />
      </>
    );
  }

  return (
    <>
      {unlinkConfirm}
      {unlinkHint}
      <SoundCardBody
      mainContent={
        <SoundCardWaveSurfer
          audioUrl={generatedSound.url}
          gainDb={previewGainDb}
          isPlaying={isPreviewPlaying}
          isMuted={isMuted}
          silent={silent}
          soundId={generatedSound.id}
          onPlayPause={() => onPreviewPlayPause?.(generatedSound.id)}
          onStop={() => onPreviewStop?.(generatedSound.id)}
        />
      }
      levelDbA={currentLevelDbA}
      defaultLevelDbA={categoryDefaultDbA}
      isRoomTone={isRoomTone}
      position={generatedSound.position}
      entityIndex={generatedSound.entity_index}
      directivity={generatedSound.directivity}
      onUpdateDirectivity={onUpdatePosition ? (d) => updateSoundDirectivity(generatedSound.id, d) : undefined}
      onVolumeChange={onVolumeChange ? (level) => onVolumeChange(volumeKey, level) : undefined}
      onUpdatePosition={onUpdatePosition ? (pos) => onUpdatePosition(generatedSound.id, pos) : undefined}
      onUnlinkEntity={onUnlinkEntity ? () => setShowUnlinkConfirm(true) : undefined}
      isMuted={isMuted}
      onMuteChange={onMute ? (muted: boolean) => {
        if (muted !== isMuted) onMute(generatedSound.id);
      } : undefined}
      storeContext="audioControls"
      onBlueBackground
      extraContent={
        <>
          <SoundVariationChips
            trackId={volumeKey}
            category={(primaryVariant ?? generatedSound).category}
            onBlueBackground
          />
          {positionedBackground && onVolumeChange && (
            <RoomTargetLevel
              soundId={generatedSound.id}
              position={generatedSound.position}
              levelProfile={generatedSound.level_profile}
              onApply={(level) => onVolumeChange(volumeKey, level)}
            />
          )}
        </>
      }
    />
    </>
  );
}
