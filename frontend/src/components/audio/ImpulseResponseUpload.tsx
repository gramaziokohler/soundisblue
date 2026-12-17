"use client";

/** Sidebar list of impulse responses grouped by receiver, with upload, per-pair assignment, hover and pinned preview. */

import { backendFetch } from '@/services/backendFetch';
import { useState, useEffect, useRef, useMemo, useCallback, useId } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Trash2 } from "lucide-react";
import { IRPreviewContent, IRPreviewPanel } from "@/components/audio/IRPreviewPanel";
import { bandMetricsOfIR, withBandHeadline } from "@/lib/acoustics/band-metrics";
import { MiniIRWaveform } from "@/components/audio/MiniIRWaveform";
import { useUIStore } from "@/store";
import { isGuestActive } from "@/store/guestStore";
import { isShareViewActive } from "@/store/shareViewStore";
import { requireAccount } from "@/lib/auth/requireAccount";
import { FileDropRow } from "@/components/ui/FileDropRow";
import { apiService } from "@/services/api";
import { useApiErrorHandler } from "@/hooks/useApiErrorHandler";
import { decodeAudioAllChannels } from "@/lib/audio/utils/wav-multichannel";
import { irChannelLabel, previewIRBuffer } from "@/lib/audio/utils/ir-utils";
import { Notice } from '@/components/ui/Notice';
import { Badge } from '@/components/ui/Badge';
import { HoverTip, OptionalHoverTip } from '@/components/ui/HoverTip';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/ui/EmptyState';
import type { ImpulseResponseMetadata, IRMetricBlocks, SourceReceiverIRMapping } from "@/types/audio";
import { acousticParametersOfIR, pairMetricsKey } from "@/utils/acousticMetrics";
import { API_BASE_URL, AUDIO_SAMPLE_RATE, IR_HOVER_LINE, IR_PREVIEW_PANEL, AUDIO_VISUALIZATION, IMPULSE_RESPONSE, IR_LOAD_ERROR, SIMULATION_POSITION_MATCH_THRESHOLD } from "@/utils/constants";
import { fetchRetryingNetworkErrors, irLoadErrorMessage } from "@/utils/fetchRetry";
import { bandLimitPeakDropDb, isLowEnergyPeak } from "@/utils/irEnergy";
import { formatHz } from "@/lib/acoustics/crossover-band";
import { clampToViewport } from "@/utils/scale";
import { trimDisplayName } from "@/utils/utils";
import { parsePositionKey } from "@/utils/positionKey";
import { IR_GROUP_ATTR, IR_SOURCE_ROW_ATTR, useIRSoundFocus, type RevealIRGroup } from "@/components/audio/useIRSoundFocus";

type SourceReceiverPair = {
  sourceId: string;
  receiverId: string;
};

interface ImpulseResponseUploadProps {
  onClearIR: () => void;
  refreshTrigger?: number;
  simulationIRIds?: string[];
  sourceReceiverIRMapping?: SourceReceiverIRMapping;
  /** The run's metrics per pair (`pairMetricsKey`): the preview panel's fallback for an IR whose
   *  metadata carries none (imported before IRs kept their own). */
  runPairMetrics?: Record<string, IRMetricBlocks>;
  onIRHover?: (sourceId: string | null, receiverId: string | null) => void;
  /** The pair of the IR whose preview panel is open in this list (null ids when none). */
  onIRSelect?: (sourceId: string | null, receiverId: string | null) => void;
  onLowEnergyIdsChange?: (ids: Set<string>) => void;
  sourceDisplayNames?: Record<string, string>;
  receiverDisplayNames?: Record<string, string>;
  /** Simulated source positions keyed by source posKey (for IR row labels) */
  simulationSourcePositions?: Record<string, [number, number, number]>;
  /** Current per-sound positions keyed by sound ID (for sounds-in-position count) */
  currentSoundPositions?: Record<string, [number, number, number]>;
  /** Maps each receiver ID → { groupId, groupName } for grouping grid listener points by parent */
  receiverGroups?: Record<string, { groupId: string; groupName: string }>;
  /** Called when user clicks the Go-To Listener button next to a receiver group */
  onGoToReceiver?: (receiverId: string) => void;
  /** Increments when FPS mode exits — clears the active listener border */
  fpsExitTrigger?: number;
  /** When set, scrolls to and highlights the corresponding IR group (e.g. after scene double-click) */
  forcedActiveGroupId?: string | null;
  pairDefinitions?: SourceReceiverPair[];
  availableSourceCount?: number;
  availableReceiverCount?: number;
  allowPairUploads?: boolean;
  onPairIRUploaded?: (sourceId: string, receiverId: string, ir: ImpulseResponseMetadata) => void;
  onPairAssignmentCleared?: (sourceId: string, receiverId: string) => void;
  /** When true, render a single IR upload slot per listener (applied to all its source pairs) */
  singleIRPerListener?: boolean;
  /** Called when a single IR is uploaded for a listener — applies to every pair under it */
  onListenerIRUploaded?: (pairs: SourceReceiverPair[], ir: ImpulseResponseMetadata) => void;
  /** Called when the single IR for a listener is cleared — clears every pair under it */
  onListenerAssignmentCleared?: (pairs: SourceReceiverPair[]) => void;
  /** True when the IR list renders on a solid generated (blue) card. Drives on-blue tokens. */
  onBlueBackground?: boolean;
  /** Linear peak-offset (-1..1) applied to every IR preview (import-irs gain). */
  irGain?: number;
  /** When true, IRs are previewed peak-normalized to 1.0 (matches the audio normalize toggle). */
  irNormalizeEnabled?: boolean;
  /** Reports each IR's peak amplitude (metadata, falling back to the decoded buffer). */
  onIRPeaksChange?: (peaks: Record<string, number>) => void;
  /** Sim-time sound ID → source position key; lets a sound focus (DAW track click) find its IRs. */
  soundToPosKey?: Record<string, string>;
  /** When true (card expanded), a sound focus scrolls to and highlights that sound's IRs. */
  followSoundFocus?: boolean;
}

type ReceiverGroup = {
  groupId: string;
  groupName: string;
  sources: Array<{ sourceId: string; receiverId: string; ir: ImpulseResponseMetadata | null }>;
};


/** The `[sourceId, receiverId]` key (JSON) of the pair whose IR is `irId` in the mapping, '' when none. */
function pairKeyOf(mapping: SourceReceiverIRMapping | null | undefined, irId: string | null): string {
  if (!irId) return '';
  for (const [sourceId, receivers] of Object.entries(mapping ?? {})) {
    for (const [receiverId, meta] of Object.entries(receivers)) {
      if (meta.id === irId) return JSON.stringify([sourceId, receiverId]);
    }
  }
  return '';
}

export function ImpulseResponseUpload({
  refreshTrigger = 0,
  simulationIRIds = undefined,
  sourceReceiverIRMapping,
  runPairMetrics,
  onIRHover,
  onIRSelect,
  onLowEnergyIdsChange,
  sourceDisplayNames,
  receiverDisplayNames,
  simulationSourcePositions,
  currentSoundPositions,
  receiverGroups,
  onGoToReceiver,
  fpsExitTrigger,
  forcedActiveGroupId,
  pairDefinitions,
  availableSourceCount = 0,
  availableReceiverCount = 0,
  allowPairUploads = false,
  onPairIRUploaded,
  onPairAssignmentCleared,
  singleIRPerListener = false,
  onListenerIRUploaded,
  onListenerAssignmentCleared,
  onBlueBackground = false,
  irGain = 0,
  irNormalizeEnabled = false,
  onIRPeaksChange,
  soundToPosKey,
  followSoundFocus = false,
}: ImpulseResponseUploadProps) {
  const handleError = useApiErrorHandler();
  const [impulseResponses, setImpulseResponses] = useState<ImpulseResponseMetadata[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<string>('');

  const [bufferCache, setBufferCache] = useState<Map<string, AudioBuffer>>(new Map());
  const [bufferLoadingIds, setBufferLoadingIds] = useState<Set<string>>(new Set());
  // True (max across channels) peak amplitude per IR, from the decoded buffer.
  const [bufferPeaks, setBufferPeaks] = useState<Map<string, number>>(new Map());
  // Last reported peak map — prevents a callback-identity change from looping.
  const lastReportedPeaksRef = useRef<string>('');
  // Dedupes concurrent buffer loads of the same IR (effects + hover can race).
  const bufferLoadPromisesRef = useRef<Map<string, Promise<AudioBuffer | null>>>(new Map());
  // IRs whose load failed → why (thumbnail tooltip). Remembered so hovering does not refetch them;
  // clicking the thumbnail retries. The ref gates loads synchronously, the state renders.
  const [failedIRs, setFailedIRs] = useState<Map<string, string>>(new Map());
  const failedIRIdsRef = useRef<Set<string>>(new Set());
  const [lowEnergyIRIds, setLowEnergyIRIds] = useState<Set<string>>(new Set());
  const [draggingPairKey, setDraggingPairKey] = useState<string | null>(null);
  const simulationIRIdsKey = useMemo(() => (simulationIRIds ?? []).join('|'), [simulationIRIds]);

  // Collapsed receiver groups (empty = all expanded)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  const toggleGroup = useCallback((groupId: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      next.has(groupId) ? next.delete(groupId) : next.add(groupId);
      return next;
    });
  }, []);

  // Active listener group (highlighted with primary border after Go-to-Listener click)
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);

  // Clear active group when FPS mode exits
  useEffect(() => {
    if (fpsExitTrigger !== undefined) setActiveGroupId(null);
  }, [fpsExitTrigger]);

  // Scroll container and per-group element refs
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const groupEls = useRef<Map<string, HTMLDivElement>>(new Map());
  const setGroupRef = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) groupEls.current.set(id, el);
    else groupEls.current.delete(id);
  }, []);

  // When forcedActiveGroupId changes, highlight and scroll to that group
  useEffect(() => {
    setActiveGroupId(forcedActiveGroupId ?? null);
    if (!forcedActiveGroupId) return;
    setCollapsedGroups(prev => { const n = new Set(prev); n.delete(forcedActiveGroupId); return n; });
    setTimeout(() => {
      const groupEl = groupEls.current.get(forcedActiveGroupId);
      const container = scrollContainerRef.current;
      if (groupEl && container) {
        const cRect = container.getBoundingClientRect();
        const gRect = groupEl.getBoundingClientRect();
        if (gRect.top < cRect.top || gRect.bottom > cRect.bottom) {
          container.scrollTop += gRect.top - cRect.top - cRect.height / 3;
        }
      }
    }, 50);
  }, [forcedActiveGroupId]);

  // Hover state for waveform overlay
  const [hoveredIRId, setHoveredIRId] = useState<string | null>(null);
  const [hoveredIRBuffer, setHoveredIRBuffer] = useState<AudioBuffer | null>(null);
  const [overlayPosition, setOverlayPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const [isOverlayHovered, setIsOverlayHovered] = useState(false);
  const hideTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => { loadImpulseResponses(); }, [refreshTrigger, simulationIRIdsKey]);

  // Fast metadata-based energy check (no audio download needed).
  // Uses peak_amplitude from the server response when available, so very short
  // IRs (where int16 quantisation collapses all samples to 0) are still detected
  // regardless of any browser AudioContext limitations.
  useEffect(() => {
    for (const ir of impulseResponses) {
      const peak = (ir as any).peak_amplitude ?? ir.peakAmplitude;
      if (isLowEnergyPeak(peak, ir.band_limit_hz, ir.sampleRate)) {
        setLowEnergyIRIds(prev => prev.has(ir.id) ? prev : new Set(prev).add(ir.id));
      }
    }
  }, [impulseResponses]);

  // Buffer load for waveform hover preview; also catches energy for legacy IRs
  // that pre-date the peak_amplitude metadata field.
  useEffect(() => {
    for (const ir of impulseResponses) {
      if (!bufferCache.has(ir.id)) loadIRBuffer(ir);
    }
  }, [impulseResponses]);

  useEffect(() => { onLowEnergyIdsChange?.(lowEnergyIRIds); }, [lowEnergyIRIds, onLowEnergyIdsChange]);

  const loadImpulseResponses = async () => {
    // Share view: no IR library (it is per user); the card's mapping carries the
    // IRs, already pointing at the share's public IR route.
    // A signed-out visitor has no IR library either.
    if (isShareViewActive() || isGuestActive()) return;
    setIsLoading(true);
    setError(null);
    try {
      const irs = await apiService.listImpulseResponses();
      const filteredIRs = simulationIRIds
        ? irs.filter(ir => simulationIRIds.includes(ir.id))
        : irs;
      setImpulseResponses(filteredIRs);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load impulse responses';
      setError(errorMessage);
      handleError(err, errorMessage);
    } finally {
      setIsLoading(false);
    }
  };

  const loadIRBuffer = (ir: ImpulseResponseMetadata): Promise<AudioBuffer | null> => {
    const cached = bufferCache.get(ir.id);
    if (cached) return Promise.resolve(cached);
    const inflight = bufferLoadPromisesRef.current.get(ir.id);
    if (inflight) return inflight;
    if (failedIRIdsRef.current.has(ir.id)) return Promise.resolve(null);

    setBufferLoadingIds(prev => prev.has(ir.id) ? prev : new Set(prev).add(ir.id));
    const p = (async () => {
      let failure: string = IR_LOAD_ERROR.FAILED;
      try {
        const fullUrl = `${API_BASE_URL}${ir.url}`;
        const response = await fetchRetryingNetworkErrors(fullUrl).catch((fetchError: unknown) => {
          failure = irLoadErrorMessage(fetchError);
          throw fetchError;
        });
        if (!response.ok) throw new Error(`Failed to download IR: ${response.statusText}`);
        const audioBlob = await response.blob();
        const arrayBuffer = await audioBlob.arrayBuffer();
        // Decode at the engine's rate (not the device default, e.g. 96 kHz, which would
        // resample the IR and misreport its sample rate). Peaks then match the audio engine.
        const audioContext = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
        let audioBuffer: AudioBuffer;
        try {
          audioBuffer = await decodeAudioAllChannels(audioContext, arrayBuffer);
        } finally {
          void audioContext.close();
        }

        let peakSum = 0;
        let maxPeak = 0;
        for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
          const data = audioBuffer.getChannelData(ch);
          let chPeak = 0;
          for (let i = 0; i < data.length; i++) { const abs = Math.abs(data[i]); if (abs > chPeak) chPeak = abs; }
          peakSum += chPeak;
          if (chPeak > maxPeak) maxPeak = chPeak;
        }
        setBufferPeaks(prev => { const m = new Map(prev); m.set(ir.id, maxPeak); return m; });
        if (isLowEnergyPeak(peakSum / audioBuffer.numberOfChannels, ir.band_limit_hz, audioBuffer.sampleRate)) {
          setLowEnergyIRIds(prev => new Set(prev).add(ir.id));
        }
        // Previews show the channels the IR carries (an SOA IR padded to 16 shows 9 rows)
        const previewBuffer = previewIRBuffer(audioBuffer);
        setBufferCache(prev => { const m = new Map(prev); m.set(ir.id, previewBuffer); return m; });
        return previewBuffer;
      } catch (err) {
        console.error(`Failed to load IR buffer for ${ir.name}:`, err);
        failedIRIdsRef.current.add(ir.id);
        setFailedIRs(prev => new Map(prev).set(ir.id, failure));
        return null;
      } finally {
        bufferLoadPromisesRef.current.delete(ir.id);
        setBufferLoadingIds(prev => {
          const n = new Set(prev);
          n.delete(ir.id);
          return n;
        });
      }
    })();
    bufferLoadPromisesRef.current.set(ir.id, p);
    return p;
  };

  /** Forget an IR's failed load and try it again (click on its failed thumbnail). */
  const retryIRBuffer = (e: React.MouseEvent<HTMLElement>, ir: ImpulseResponseMetadata) => {
    e.stopPropagation();
    failedIRIdsRef.current.delete(ir.id);
    setFailedIRs(prev => { const m = new Map(prev); m.delete(ir.id); return m; });
    void loadIRBuffer(ir);
  };

  /** Thumbnail click: retry a failed IR, otherwise pin its preview. */
  const onThumbnailClick = (e: React.MouseEvent<HTMLElement>, ir: ImpulseResponseMetadata) => {
    if (failedIRIdsRef.current.has(ir.id)) retryIRBuffer(e, ir);
    else pinIR(e, ir);
  };

  // Peak amplitude for an IR, using the SAME reference as the audio engine.
  // The engine computes the peak from the DECODED buffer (max across channels),
  // so prefer that decoded value here: the gain slider's mute/clip thresholds
  // and the preview scale then match the gain the engine actually applies.
  // (Backend `peak_amplitude` metadata is the raw file peak and can differ, e.g.
  // 0.91 vs 1.0 after the browser's decode/resample.) Fall back to metadata while
  // the buffer is still loading.
  const getIRPeak = useCallback((ir: ImpulseResponseMetadata): number | null => {
    const decoded = bufferPeaks.get(ir.id);
    if (typeof decoded === 'number' && Number.isFinite(decoded) && decoded > 0) return decoded;
    const meta = (ir as any).peak_amplitude ?? ir.peakAmplitude;
    return typeof meta === 'number' && Number.isFinite(meta) && meta > 0 ? meta : null;
  }, [bufferPeaks]);

  // Combined preview scale = (effectivePeak + offset) / rawPeak.
  // effectivePeak is 1.0 when the audio normalize toggle is on (normGain does the rest),
  // otherwise the IR's own raw peak. Returns 0 when the offset reaches the mute point.
  const computePreviewScale = useCallback((peak: number | null): number => {
    if (peak === null || !Number.isFinite(peak) || peak <= 0) return 1;
    const effectivePeak = (irNormalizeEnabled && peak > IMPULSE_RESPONSE.MIN_AMPLITUDE_THRESHOLD)
      ? IMPULSE_RESPONSE.NORMALIZATION_SCALE
      : peak;
    if (effectivePeak <= 0) return 1;
    return Math.max(0, (effectivePeak + irGain) / peak);
  }, [irNormalizeEnabled, irGain]);

  // Only the import-irs card drives a gain-aware (full-scale) preview. The read-only
  // simulation lists keep their self-normalised thumbnails.
  const gainPreview = onIRPeaksChange !== undefined;

  /** Downloads the exact IR WAV file (original bytes, not the decoded/re-encoded buffer). */
  const handleDownloadIR = useCallback(async (ir: ImpulseResponseMetadata) => {
    try {
      const fullUrl = `${API_BASE_URL}${ir.url}`;
      const response = await backendFetch(fullUrl);
      if (!response.ok) throw new Error(`Failed to download IR: ${response.statusText}`);
      const blob = await response.blob();
      const extMatch = ir.url.match(/\.[^./]+$/);
      const filename = `${ir.name || 'impulse-response'}${extMatch ? extMatch[0] : '.wav'}`;

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to download IR';
      setError(errorMessage);
      handleError(err, errorMessage);
    }
  }, [handleError]);

  const uploadPairIR = async (files: FileList | File[], sourceId: string, receiverId: string) => {
    const file = Array.from(files)[0];
    if (!file || !requireAccount()) return;

    setIsUploading(true);
    setError(null);

    try {
      setUploadProgress(`Uploading IR for ${trimDisplayName(sourceDisplayNames?.[sourceId] ?? sourceId)}...`);
      const uploaded = await apiService.uploadImpulseResponse(file, file.name.replace(/\.[^/.]+$/, ''));
      onPairIRUploaded?.(sourceId, receiverId, uploaded);
      setUploadProgress('IR imported');
      await loadImpulseResponses();
      setTimeout(() => setUploadProgress(''), 2000);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Pair IR upload failed';
      setError(errorMessage);
      handleError(err, errorMessage);
      setUploadProgress('');
    } finally {
      setIsUploading(false);
    }
  };

  const buildPairKey = (sourceId: string, receiverId: string) => `${sourceId}::${receiverId}`;

  const handlePairFileChange = (sourceId: string, receiverId: string) => async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) {
      await uploadPairIR(e.target.files, sourceId, receiverId);
      e.target.value = '';
    }
  };

  const handlePairDragOver = (pairKey: string) => (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingPairKey(pairKey);
  };

  const handlePairDragLeave = (pairKey: string) => (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (draggingPairKey === pairKey) setDraggingPairKey(null);
  };

  const handlePairDrop = (sourceId: string, receiverId: string, pairKey: string) => async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (draggingPairKey === pairKey) setDraggingPairKey(null);
    if (e.dataTransfer.files.length > 0) {
      await uploadPairIR(e.dataTransfer.files, sourceId, receiverId);
    }
  };

  // ── Single-IR-per-listener upload (applies one IR to all of a listener's pairs) ──
  const uploadListenerIR = async (files: FileList | File[], pairs: SourceReceiverPair[]) => {
    const file = Array.from(files)[0];
    if (!file || pairs.length === 0 || !requireAccount()) return;

    setIsUploading(true);
    setError(null);

    try {
      setUploadProgress('Uploading IR for listener...');
      const uploaded = await apiService.uploadImpulseResponse(file, file.name.replace(/\.[^/.]+$/, ''));
      onListenerIRUploaded?.(pairs, uploaded);
      setUploadProgress('IR imported');
      await loadImpulseResponses();
      setTimeout(() => setUploadProgress(''), 2000);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Listener IR upload failed';
      setError(errorMessage);
      handleError(err, errorMessage);
      setUploadProgress('');
    } finally {
      setIsUploading(false);
    }
  };

  const handleListenerFileChange = (pairs: SourceReceiverPair[]) => async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) {
      await uploadListenerIR(e.target.files, pairs);
      e.target.value = '';
    }
  };

  const handleListenerDrop = (pairs: SourceReceiverPair[], pairKey: string) => async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (draggingPairKey === pairKey) setDraggingPairKey(null);
    if (e.dataTransfer.files.length > 0) {
      await uploadListenerIR(e.dataTransfer.files, pairs);
    }
  };

  const formatChannelLabel = irChannelLabel;

  // ── Grouped-by-receiver structure ──────────────────────────────────────────
  const groupedByReceiver = useMemo((): {
    groups: ReceiverGroup[];
    unmapped: ImpulseResponseMetadata[];
  } | null => {
    const hasPairDefinitions = (pairDefinitions?.length ?? 0) > 0;
    if (!sourceReceiverIRMapping && !hasPairDefinitions) return null;

    const irById = new Map(impulseResponses.map(ir => [ir.id, ir]));
    const groups = new Map<string, ReceiverGroup>();
    const pairs: SourceReceiverPair[] = hasPairDefinitions
      ? pairDefinitions!
      : Object.entries(sourceReceiverIRMapping || {}).flatMap(([sourceId, receivers]) =>
          Object.keys(receivers).map((receiverId) => ({ sourceId, receiverId }))
        );

    for (const { sourceId, receiverId } of pairs) {
      const irMeta = sourceReceiverIRMapping?.[sourceId]?.[receiverId];
      const rg = receiverGroups?.[receiverId];
      const groupId = rg?.groupId ?? receiverId;
      const groupName = rg?.groupName ?? receiverDisplayNames?.[receiverId] ?? receiverId;

      if (!groups.has(groupId)) {
        groups.set(groupId, { groupId, groupName, sources: [] });
      }

      groups.get(groupId)!.sources.push({
        sourceId,
        receiverId,
        ir: irMeta ? irById.get(irMeta.id) ?? irMeta : null,
      });
    }

    const mappedIds = new Set(
      Object.values(sourceReceiverIRMapping || {}).flatMap(r => Object.values(r).map(ir => ir.id))
    );
    const unmapped = hasPairDefinitions ? [] : impulseResponses.filter(ir => !mappedIds.has(ir.id));

    return { groups: Array.from(groups.values()), unmapped };
  }, [sourceReceiverIRMapping, pairDefinitions, impulseResponses, receiverGroups, receiverDisplayNames]);

  // Shared focus (DAW track / sphere / card click, receiver click): expand + scroll to its IRs.
  const revealGroup = useCallback<RevealIRGroup>((groupId, sourceIds, listenerFirst) => {
    const groups = groupedByReceiver?.groups ?? [];
    const holdsSource = (g: ReceiverGroup) => g.sources.some((src) => sourceIds.has(src.sourceId));
    const clicked = groupId ? groups.find((g) => g.groupId === groupId) : undefined;
    const target = clicked && (listenerFirst || holdsSource(clicked)) ? clicked : groups.find(holdsSource);
    if (!target) return null;
    // An expanded group stays expanded; only a collapsed target opens.
    setCollapsedGroups((prev) => {
      if (!prev.has(target.groupId)) return prev;
      const next = new Set(prev);
      next.delete(target.groupId);
      return next;
    });
    return target.groupId;
  }, [groupedByReceiver]);
  const { focusedSourceIds, focusedGroupId } = useIRSoundFocus({
    enabled: followSoundFocus,
    soundToPosKey,
    containerRef: scrollContainerRef,
    revealGroup,
    pinnedGroupId: activeGroupId,
  });

  // Report peaks upward (used by the gain slider trim range / markers) whenever they change.
  useEffect(() => {
    if (!onIRPeaksChange) return;
    const peaks: Record<string, number> = {};
    const collect = (ir: ImpulseResponseMetadata | null) => {
      if (!ir) return;
      const p = getIRPeak(ir);
      if (p !== null) peaks[ir.id] = p;
    };
    for (const ir of impulseResponses) collect(ir);
    if (groupedByReceiver) {
      for (const g of groupedByReceiver.groups) for (const s of g.sources) collect(s.ir);
    }
    const serialized = JSON.stringify(peaks);
    if (serialized === lastReportedPeaksRef.current) return;
    lastReportedPeaksRef.current = serialized;
    onIRPeaksChange(peaks);
  }, [impulseResponses, groupedByReceiver, bufferPeaks, getIRPeak, onIRPeaksChange]);

  // ── Import progress (import-irs card only) ─────────────────────────────────
  const slotStats = useMemo(() => {
    if (!allowPairUploads || !groupedByReceiver) return null;
    if (singleIRPerListener) {
      const total = groupedByReceiver.groups.length;
      const assigned = groupedByReceiver.groups.filter((g) => g.sources.some((s) => s.ir)).length;
      return { total, assigned };
    }
    let total = 0;
    let assigned = 0;
    for (const g of groupedByReceiver.groups) {
      for (const s of g.sources) {
        total++;
        if (s.ir) assigned++;
      }
    }
    return { total, assigned };
  }, [allowPairUploads, groupedByReceiver, singleIRPerListener]);

  // Safety net: also run the energy check and load buffers for IRs that appear in
  // the grouped view via the sourceReceiverIRMapping / irMeta fallback path — these
  // may not be present in `impulseResponses` when simulationIRIds filtering is active.
  useEffect(() => {
    if (!groupedByReceiver) return;
    for (const { sources } of groupedByReceiver.groups) {
      for (const { ir } of sources) {
        if (!ir) continue;
        // Metadata-based check first (instant, no download)
        const peak = (ir as any).peak_amplitude ?? ir.peakAmplitude;
        if (isLowEnergyPeak(peak, ir.band_limit_hz, ir.sampleRate)) {
          setLowEnergyIRIds(prev => prev.has(ir.id) ? prev : new Set(prev).add(ir.id));
        }
        // Buffer load for hover preview / legacy fallback
        if (!bufferCache.has(ir.id)) loadIRBuffer(ir);
      }
    }
  }, [groupedByReceiver]);

  // ── Hover handlers shared between flat and grouped renders ─────────────────
  const handleRowMouseEnter = useCallback(async (
    e: React.MouseEvent<HTMLDivElement>,
    ir: ImpulseResponseMetadata,
    sourceId: string,
    receiverId: string,
  ) => {
    if (hideTimeoutRef.current) { clearTimeout(hideTimeoutRef.current); hideTimeoutRef.current = null; }
    setHoveredIRId(ir.id);
    if (IR_HOVER_LINE.ENABLED && onIRHover) onIRHover(sourceId, receiverId);
    const rect = e.currentTarget.getBoundingClientRect();
    const sidebar = document.querySelector('aside.fixed.right-0');
    const sidebarLeft = sidebar ? sidebar.getBoundingClientRect().left : rect.left;
    setOverlayPosition({ top: rect.top + rect.height / 2, left: sidebarLeft - 16, width: 0 });
    const buffer = await loadIRBuffer(ir);
    setHoveredIRBuffer(buffer);
  }, [onIRHover]);

  const handleRowMouseLeave = useCallback(() => {
    hideTimeoutRef.current = setTimeout(() => {
      if (!isOverlayHovered) {
        setHoveredIRId(null); setHoveredIRBuffer(null); setOverlayPosition(null);
        if (IR_HOVER_LINE.ENABLED && onIRHover) onIRHover(null, null);
      }
      hideTimeoutRef.current = null;
    }, 100);
  }, [isOverlayHovered, onIRHover]);

  // ── Pinned (click-to-open) preview panel ───────────────────────────────────
  // The panel is owned by one IR list at a time (store owner id), so clicking a
  // thumbnail in another card moves the panel there instead of opening a second one.
  const panelOwnerId = useId();
  const irPreviewOwnerId = useUIStore((s) => s.irPreviewOwnerId);
  const irPreviewMode = useUIStore((s) => s.irPreviewMode);
  const [pinnedIRId, setPinnedIRId] = useState<string | null>(null);
  const [pinnedDefaultPos, setPinnedDefaultPos] = useState<{ x: number; y: number } | null>(null);
  const isPanelOwner = irPreviewOwnerId === panelOwnerId;

  const findIR = useCallback((id: string | null): ImpulseResponseMetadata | undefined => {
    if (!id) return undefined;
    // The card's own mapping entry first: it keeps the name as imported ("Source (x, y, z) – Listener"), the
    // library listing rebuilds it from the sanitized file name. Free-positioning IRs live only in the mapping.
    const mapped = Object.values(sourceReceiverIRMapping ?? {})
      .flatMap((receivers) => Object.values(receivers))
      .find((ir) => ir.id === id);
    return mapped
      ?? impulseResponses.find(ir => ir.id === id)
      ?? groupedByReceiver?.groups.flatMap(g => g.sources).find(s => s.ir?.id === id)?.ir
      ?? undefined;
  }, [impulseResponses, groupedByReceiver, sourceReceiverIRMapping]);

  /**
   * Metrics of an IR (single numbers read off its bands, and the bands). Read from the card's own
   * mapping entry, never from the library listing (which `groupedByReceiver` prefers, and which
   * carries no metrics); an IR imported before the metadata kept its metrics falls back to the
   * run's result for its pair.
   */
  const findIRMetrics = useCallback((id: string | null) => {
    if (!id) return null;
    let blocks: IRMetricBlocks | undefined;
    for (const [sourceId, receivers] of Object.entries(sourceReceiverIRMapping ?? {})) {
      for (const [receiverId, meta] of Object.entries(receivers)) {
        if (blocks || meta.id !== id) continue;
        const run = runPairMetrics?.[pairMetricsKey(sourceId, receiverId)];
        blocks = {
          acoustic_parameters: meta.acoustic_parameters ?? meta.acousticParameters ?? run?.acoustic_parameters,
          acoustic_parameters_bands: meta.acoustic_parameters_bands ?? run?.acoustic_parameters_bands,
        };
      }
    }
    if (!blocks) {
      const ir = findIR(id);
      blocks = { acoustic_parameters: ir?.acoustic_parameters ?? ir?.acousticParameters, acoustic_parameters_bands: ir?.acoustic_parameters_bands };
    }
    const bands = bandMetricsOfIR(blocks.acoustic_parameters_bands);
    return { params: withBandHeadline(acousticParametersOfIR(blocks.acoustic_parameters), bands), bands };
  }, [sourceReceiverIRMapping, runPairMetrics, findIR]);

  // The pinned IR as it was when opened: clicking a listener or grid point can change the list (a grid run
  // lists the selected point's pairs only) without closing the panel, which only its × or another pin does.
  const [pinnedSnapshot, setPinnedSnapshot] = useState<{
    ir: ImpulseResponseMetadata;
    pairKey: string;
    metrics: ReturnType<typeof findIRMetrics> | null;
  } | null>(null);

  const closePinnedPanel = useCallback(() => {
    setPinnedIRId(null);
    if (useUIStore.getState().irPreviewOwnerId === panelOwnerId) {
      useUIStore.getState().setIrPreviewOwnerId(null);
    }
  }, [panelOwnerId]);

  // Release ownership if this list unmounts (e.g. its card collapses) while the panel is open.
  useEffect(() => () => {
    if (useUIStore.getState().irPreviewOwnerId === panelOwnerId) {
      useUIStore.getState().setIrPreviewOwnerId(null);
    }
  }, [panelOwnerId]);

  // Another list took the panel over.
  useEffect(() => {
    if (!isPanelOwner && pinnedIRId) setPinnedIRId(null);
  }, [isPanelOwner, pinnedIRId]);

  // Report the pair of the pinned IR (the selected IR) up; none when the panel closes or moves on.
  const onIRSelectRef = useRef(onIRSelect);
  onIRSelectRef.current = onIRSelect;
  const pinnedPairKey = useMemo(() => {
    if (!isPanelOwner || !pinnedIRId) return '';
    return pairKeyOf(sourceReceiverIRMapping, pinnedIRId) || (pinnedSnapshot?.ir.id === pinnedIRId ? pinnedSnapshot.pairKey : '');
  }, [isPanelOwner, pinnedIRId, sourceReceiverIRMapping, pinnedSnapshot]);
  useEffect(() => {
    const pair = pinnedPairKey ? (JSON.parse(pinnedPairKey) as [string, string]) : null;
    onIRSelectRef.current?.(pair?.[0] ?? null, pair?.[1] ?? null);
  }, [pinnedPairKey]);
  useEffect(() => () => onIRSelectRef.current?.(null, null), []);

  const pinIR = useCallback((e: React.MouseEvent<HTMLElement>, ir: ImpulseResponseMetadata) => {
    e.stopPropagation();
    if (hideTimeoutRef.current) { clearTimeout(hideTimeoutRef.current); hideTimeoutRef.current = null; }
    setHoveredIRId(null); setHoveredIRBuffer(null); setOverlayPosition(null); setIsOverlayHovered(false);
    if (IR_HOVER_LINE.ENABLED && onIRHover) onIRHover(null, null);

    // First opening (nothing remembered yet): sit where the hover preview appears.
    if (!useUIStore.getState().irPreviewPanel) {
      const rect = e.currentTarget.getBoundingClientRect();
      const sidebar = document.querySelector('aside.fixed.right-0');
      const sidebarLeft = sidebar ? sidebar.getBoundingClientRect().left : rect.left;
      const panelWidth = AUDIO_VISUALIZATION.WAVEFORM_WIDTH + 2;
      setPinnedDefaultPos(clampToViewport(
        sidebarLeft - IR_PREVIEW_PANEL.SIDEBAR_GAP - panelWidth,
        rect.top + rect.height / 2 - IR_PREVIEW_PANEL.ESTIMATED_HEIGHT / 2,
        panelWidth,
        IR_PREVIEW_PANEL.ESTIMATED_HEIGHT,
        IR_PREVIEW_PANEL.MARGIN,
      ));
    }

    setPinnedIRId(ir.id);
    setPinnedSnapshot({ ir, pairKey: pairKeyOf(sourceReceiverIRMapping, ir.id), metrics: findIRMetrics(ir.id) });
    useUIStore.getState().setIrPreviewOwnerId(panelOwnerId);
    loadIRBuffer(ir);
  }, [onIRHover, panelOwnerId, sourceReceiverIRMapping, findIRMetrics]);

  const getSourceRowInfo = useCallback((
    sourceId: string,
    fallbackName?: string,
  ): { posLabel: string | null; soundCount: number; soundNames: string } => {
    const simPos = simulationSourcePositions?.[sourceId];
    // Label with the EXACT position values the backend embeds as `source_id` when
    // naming the generated IR file (sim_..._src_{sourceId}_rcv_...wav) — sourceId IS that position key — rather
    // than the raw, un-quantized sound position, which can differ slightly.
    const keyPos = parsePositionKey(sourceId);
    const posLabel = keyPos
      ? `(${keyPos[0].toFixed(2)}, ${keyPos[1].toFixed(2)}, ${keyPos[2].toFixed(2)})`
      : null;

    let soundCount = 0;
    let soundNames = sourceDisplayNames?.[sourceId] ?? fallbackName ?? '';

    if (simPos && currentSoundPositions) {
      for (const pos of Object.values(currentSoundPositions)) {
        const dist = Math.hypot(simPos[0] - pos[0], simPos[1] - pos[1], simPos[2] - pos[2]);
        if (dist <= SIMULATION_POSITION_MATCH_THRESHOLD) {
          soundCount++;
        }
      }
    } else if (soundNames) {
      soundCount = soundNames.split(', ').filter(Boolean).length;
    }

    return { posLabel, soundCount, soundNames };
  }, [simulationSourcePositions, currentSoundPositions, sourceDisplayNames]);

  // ── On-blue token helpers (single source for row/summary colors) ────────────
  const rowTextClass = onBlueBackground ? '' : 'text-foreground';
  const rowTextStyle = onBlueBackground ? { color: 'var(--color-on-blue)' } : undefined;
  const rowMutedClass = onBlueBackground ? '' : 'text-secondary-hover';
  const rowMutedStyle = onBlueBackground ? { color: 'var(--color-on-blue-muted)' } : undefined;
  const countLabelClass = onBlueBackground ? '' : 'text-secondary-hover';
  const countLabelStyle = onBlueBackground ? { color: 'var(--color-on-blue-muted)' } : undefined;

  const softChipStyle: React.CSSProperties = onBlueBackground
    ? { backgroundColor: 'var(--color-blue-chip-bg)', borderColor: 'var(--color-on-blue-faint)' }
    : { backgroundColor: 'var(--color-secondary-lighter)', borderColor: 'var(--color-border)' };

  const formatBadge = (ir: ImpulseResponseMetadata) => {
    const channels = ir.channels ?? (ir as any).channelCount;
    const label = typeof channels === 'number' ? formatChannelLabel(channels) : ir.format ?? null;
    if (!label) return null;
    return (
      <>
        <Badge variant="neutral" size="xs" onBlueBackground={onBlueBackground}>{label}</Badge>
        {bandLimitBadge(ir, 'xs')}
      </>
    );
  };

  /** "≤ 1 kHz" on a band-limited (wave-based) IR: says why its peak reads low. */
  const bandLimitBadge = (ir: ImpulseResponseMetadata, size?: 'xs') => {
    const limit = ir.band_limit_hz;
    if (!limit) return null;
    const drop = bandLimitPeakDropDb(limit, ir.sampleRate);
    return (
      <Badge
        variant="neutral"
        size={size}
        onBlueBackground={onBlueBackground}
        title={`Band-limited response: nothing above about ${formatHz(limit)}. Its peak reads about ${Math.round(drop)} dB lower than a full-band response with the same level in every band it has.`}
      >
        ≤ {formatHz(limit)}
      </Badge>
    );
  };

  // ── Render helpers ──────────────────────────────────────────────────────────

  const renderSourceRow = (
    ir: ImpulseResponseMetadata,
    sourceId: string,
    receiverId: string,
    sourceName: string,
    options?: {
      fullName?: string;
      onClear?: () => void;
    },
  ) => {
    const isLowEnergy = lowEnergyIRIds.has(ir.id);
    const { posLabel, soundCount, soundNames } = getSourceRowInfo(sourceId, options?.fullName ?? sourceName);
    const tooltipNames = options?.fullName ?? soundNames;
    const irBuffer = bufferCache.get(ir.id) ?? null;
    const previewScale = computePreviewScale(getIRPeak(ir));
    // FPS (go-to-listener): only the powered listener's IR of the sound is highlighted.
    const rowGroupId = receiverGroups?.[receiverId]?.groupId ?? receiverId;
    const isSoundFocused = focusedSourceIds.has(sourceId) && (!activeGroupId || activeGroupId === rowGroupId);

    return (
      <div
        key={`${sourceId}-${receiverId}-${ir.id}`}
        {...{ [IR_SOURCE_ROW_ATTR]: sourceId }}
        className={`group flex items-center gap-2 px-1 py-1.5 rounded transition-colors ${
          isLowEnergy ? 'border-2 border-warning/70' : ''
        }`}
        style={isSoundFocused && !isLowEnergy ? {
          boxShadow: `inset 0 0 0 1px ${onBlueBackground ? 'var(--color-on-blue)' : 'var(--color-primary)'}`,
        } : undefined}
        onMouseEnter={(e) => handleRowMouseEnter(e, ir, sourceId, receiverId)}
        onMouseLeave={handleRowMouseLeave}
      >
        <div className="flex-1 min-w-0 flex flex-col gap-0.5">
          <div className={`text-[10px] truncate ${rowTextClass}`} style={rowTextStyle}>
            {posLabel ? (
              <span>{posLabel}</span>
            ) : (
              <OptionalHoverTip label={tooltipNames}><span>{sourceName}</span></OptionalHoverTip>
            )}
          </div>
          <OptionalHoverTip label={tooltipNames || undefined}>
            <div
              className={`flex items-center gap-1.5 text-[10px] truncate ${rowTextClass}`}
              style={rowTextStyle}
            >
              <span className={rowMutedClass} style={rowMutedStyle}>Sounds in position: </span>
              <span className="font-medium tabular-nums">{soundCount}</span>
              {formatBadge(ir)}
              {isLowEnergy && (
                <Badge variant="warning" size="xs" onBlueBackground={onBlueBackground}>Low energy</Badge>
              )}
            </div>
          </OptionalHoverTip>
        </div>
        <MiniIRWaveform
          audioBuffer={irBuffer}
          loading={bufferLoadingIds.has(ir.id)}
          onBlueBackground={onBlueBackground}
          lowEnergy={isLowEnergy}
          amplitudeScale={gainPreview ? previewScale : undefined}
          error={failedIRs.get(ir.id)}
          onClick={(e) => onThumbnailClick(e, ir)}
          pinned={pinnedIRId === ir.id && isPanelOwner}
        />
        {options?.onClear && (
          <HoverTip label="Clear this IR assignment">
            <button
              onClick={(e) => { e.stopPropagation(); options.onClear!(); }}
              className={`shrink-0 w-5 h-5 flex items-center justify-center rounded-full transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100 ${
                onBlueBackground
                  ? 'on-blue-btn close'
                  : 'text-secondary-hover hover:bg-error-light hover:text-error'
              }`}
              aria-label="Clear this IR assignment"
            >
              <Trash2 size={11} />
            </button>
          </HoverTip>
        )}
      </div>
    );
  };

  const renderPairUploadRow = (
    sourceId: string,
    receiverId: string,
    sourceName: string,
    ir: ImpulseResponseMetadata | null,
    fullName?: string,
  ) => {
    const pairKey = buildPairKey(sourceId, receiverId);

    if (ir) {
      return renderSourceRow(
        ir,
        sourceId,
        receiverId,
        sourceName,
        {
          fullName,
          onClear: onPairAssignmentCleared ? () => onPairAssignmentCleared(sourceId, receiverId) : undefined,
        },
      );
    }

    return (
      <div
        key={`${sourceId}-${receiverId}`}
        className="rounded border px-2 py-1.5"
        style={softChipStyle}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <HoverTip label={fullName ?? sourceName} onlyWhenTruncated>
              <div className={`text-[10px] truncate ${rowTextClass}`} style={rowTextStyle}>
                {sourceName}
              </div>
            </HoverTip>
          </div>
          <span className={`text-[9px] shrink-0 ${rowMutedClass}`} style={rowMutedStyle}>No IR</span>
        </div>
        <div className="mt-1.5">
          <FileDropRow
            inputId={`pair-ir-${sourceId}-${receiverId}`}
            accept=".wav,.flac,.aif,.aiff,.ogg"
            acceptLabel="wav, flac, aiff, ogg"
            onBlueBackground={onBlueBackground}
            isDragging={draggingPairKey === pairKey}
            isUploading={isUploading}
            onFileChange={handlePairFileChange(sourceId, receiverId)}
            onDragOver={handlePairDragOver(pairKey)}
            onDragLeave={handlePairDragLeave(pairKey)}
            onDrop={handlePairDrop(sourceId, receiverId, pairKey)}
          />
        </div>
      </div>
    );
  };

  // Single-IR-per-listener row: one upload slot for an entire receiver group,
  // applied to every source pair under that listener.
  const renderListenerUploadRow = (
    groupId: string,
    groupName: string,
    sources: Array<{ sourceId: string; receiverId: string; ir: ImpulseResponseMetadata | null }>,
  ) => {
    const pairs: SourceReceiverPair[] = sources.map(({ sourceId, receiverId }) => ({ sourceId, receiverId }));
    const assigned = sources.find((s) => s.ir)?.ir ?? null;
    const groupKey = `listener::${groupId}`;

    if (assigned) {
      return renderSourceRow(
        assigned,
        pairs[0]?.sourceId ?? '',
        pairs[0]?.receiverId ?? '',
        groupName,
        {
          onClear: onListenerAssignmentCleared ? () => onListenerAssignmentCleared(pairs) : undefined,
        },
      );
    }

    return (
      <div
        key={groupKey}
        className="rounded border px-2 py-1.5"
        style={softChipStyle}
      >
        <div className={`text-[10px] mb-1.5 ${rowMutedClass}`} style={rowMutedStyle}>
          One IR for this listener — applied to all {pairs.length} source pair{pairs.length === 1 ? '' : 's'}.
        </div>
        <FileDropRow
          inputId={`listener-ir-${groupId}`}
          accept=".wav,.flac,.aif,.aiff,.ogg"
          acceptLabel="wav, flac, aiff, ogg"
          onBlueBackground={onBlueBackground}
          isDragging={draggingPairKey === groupKey}
          isUploading={isUploading}
          onFileChange={handleListenerFileChange(pairs)}
          onDragOver={handlePairDragOver(groupKey)}
          onDragLeave={handlePairDragLeave(groupKey)}
          onDrop={handleListenerDrop(pairs, groupKey)}
        />
      </div>
    );
  };

  // Go-to icon (concentric circles)
  const GoToIcon = () => (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );

  const handleClearAll = () => {
    if (!groupedByReceiver) return;
    const allPairs: SourceReceiverPair[] = groupedByReceiver.groups.flatMap((g) =>
      g.sources.map(({ sourceId, receiverId }) => ({ sourceId, receiverId })),
    );
    if (singleIRPerListener) {
      onListenerAssignmentCleared?.(allPairs);
    } else {
      allPairs.forEach(({ sourceId, receiverId }) => onPairAssignmentCleared?.(sourceId, receiverId));
    }
  };

  const hoveredIR = findIR(hoveredIRId);
  const listedPinnedIR = isPanelOwner ? findIR(pinnedIRId) : undefined;
  const snapshotIR = isPanelOwner && pinnedSnapshot?.ir.id === pinnedIRId ? pinnedSnapshot.ir : undefined;
  const pinnedIR = listedPinnedIR ?? snapshotIR;
  const pinnedBuffer = pinnedIR ? bufferCache.get(pinnedIR.id) ?? null : null;
  const hoveredMetrics = hoveredIR ? findIRMetrics(hoveredIR.id) : null;
  const pinnedMetrics = listedPinnedIR ? findIRMetrics(listedPinnedIR.id) : snapshotIR ? pinnedSnapshot?.metrics ?? null : null;

  // The panel shows what the card lists: when its pair leaves the mapping (a grid run lists the selected
  // point's pairs only), it moves to the same source's IR at the newly listed listener, else the first one.
  // Until the new listener's IRs arrive (rendered on demand) it keeps the old IR.
  useEffect(() => {
    if (!isPanelOwner || !pinnedSnapshot?.pairKey || !pinnedIRId) return;
    if (pairKeyOf(sourceReceiverIRMapping, pinnedIRId)) return;
    const [sourceId] = JSON.parse(pinnedSnapshot.pairKey) as [string, string];
    const next = Object.values(sourceReceiverIRMapping?.[sourceId] ?? {})[0]
      ?? Object.values(sourceReceiverIRMapping ?? {}).flatMap((receivers) => Object.values(receivers))[0];
    if (!next) return;
    setPinnedIRId(next.id);
    setPinnedSnapshot({ ir: next, pairKey: pairKeyOf(sourceReceiverIRMapping, next.id), metrics: findIRMetrics(next.id) });
    loadIRBuffer(next);
    // loadIRBuffer is a plain function of this render; the mapping drives the follow
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPanelOwner, pinnedIRId, pinnedSnapshot, sourceReceiverIRMapping, findIRMetrics]);
  const irCount = groupedByReceiver && !allowPairUploads
    ? groupedByReceiver.groups.reduce((n, g) => n + g.sources.filter(s => s.ir).length, 0) + groupedByReceiver.unmapped.length
    : impulseResponses.length;
  const missingPairSetupMessage = (() => {
    if (!allowPairUploads) return null;
    const slotDescription = singleIRPerListener
      ? 'This card then creates one IR slot per listener, applied to all its source pairs.'
      : 'This card then creates one IR slot per source–listener pair.';
    if (availableSourceCount === 0 && availableReceiverCount === 0) {
      return `Add at least one sound source and one listener first. ${slotDescription}`;
    }
    if (availableSourceCount === 0) {
      return `Add at least one sound source first. ${slotDescription}`;
    }
    if (availableReceiverCount === 0) {
      return `Add at least one listener first. ${slotDescription}`;
    }
    return null;
  })();

  const progressPct = slotStats && slotStats.total > 0
    ? Math.round((slotStats.assigned / slotStats.total) * 100)
    : 0;
  const canClearAll = !!slotStats && slotStats.assigned > 0 &&
    (singleIRPerListener ? !!onListenerAssignmentCleared : !!onPairAssignmentCleared);

  return (
    <div className="card-stack">
      {error && (
        <Notice type="error" message={error} />
      )}

      {(uploadProgress || (isUploading && !uploadProgress)) && (
        <div className="flex items-center gap-2 text-[11px]">
          <Spinner size={12} />
          <span className={rowMutedClass} style={rowMutedStyle}>
            {uploadProgress || 'Uploading…'}
          </span>
        </div>
      )}

      {/* First library load (no mapping rows to show yet) */}
      {isLoading && impulseResponses.length === 0 && !groupedByReceiver && !error && (
        <div className="flex items-center gap-2 text-xs text-secondary-hover">
          <Spinner size={12} />
          Loading impulse responses…
        </div>
      )}

      {missingPairSetupMessage && (
        <EmptyState message={missingPairSetupMessage} />
      )}

      {/* IR Library — grouped by receiver when mapping is available */}
      {(groupedByReceiver || impulseResponses.length > 0) && (
        <div className="card-stack--md">
          <div className="flex items-center justify-between gap-2">
            <h3
              className={`text-xs font-semibold ${onBlueBackground ? '' : 'text-foreground'}`}
              style={onBlueBackground ? { color: 'var(--color-on-blue)' } : undefined}
            >
              {allowPairUploads
                ? (singleIRPerListener ? 'Listener IRs' : 'Source–listener IRs')
                : `Impulse Responses (${irCount})`}
            </h3>
            {slotStats && (
              <span
                className={`text-[10px] tabular-nums shrink-0 ${countLabelClass}`}
                style={countLabelStyle}
              >
                {slotStats.assigned} / {slotStats.total} assigned
              </span>
            )}
          </div>

          {/* Import progress bar (import-irs card only) */}
          {slotStats && slotStats.total > 0 && (
            <div className="flex items-center gap-2">
              <div
                className="h-1 flex-1 rounded-full overflow-hidden"
                style={{ backgroundColor: onBlueBackground ? 'var(--color-blue-chip-bg)' : 'var(--color-secondary-light)' }}
              >
                <div
                  className="h-full rounded-full transition-all duration-200"
                  style={{
                    width: `${progressPct}%`,
                    backgroundColor: onBlueBackground ? 'var(--color-on-blue)' : 'var(--color-primary)',
                  }}
                />
              </div>
              {canClearAll && (
                <HoverTip label="Clear all imported IRs">
                  <button
                    onClick={handleClearAll}
                    className={`text-[10px] shrink-0 transition-colors ${
                      onBlueBackground ? 'on-blue-btn' : 'text-secondary-hover hover:text-error'
                    }`}
                  >
                    Clear all
                  </button>
                </HoverTip>
              )}
            </div>
          )}

          {/* Onboarding hint when nothing is assigned yet */}
          {slotStats && slotStats.assigned === 0 && (
            <p className={`text-[10px] ${rowMutedClass}`} style={rowMutedStyle}>
              {singleIRPerListener
                ? 'Import one measured impulse response per listener below. It is applied to every source under that listener.'
                : 'Import one measured impulse response for each source–listener pair below.'}
            </p>
          )}

          <div ref={scrollContainerRef} className="card-stack--tight max-h-[min(320px,40dvh)] overflow-y-auto">
            {groupedByReceiver ? (
              <>
                {/* Receiver-grouped list */}
                {groupedByReceiver.groups.map(({ groupId, groupName, sources }) => {
                  const isCollapsed = collapsedGroups.has(groupId);
                  const hasLowEnergy = sources.some((s) => s.ir && lowEnergyIRIds.has(s.ir.id));
                  const isActive = activeGroupId === groupId;
                  const isListenerFocused = focusedGroupId === groupId;
                  const assignedCount = singleIRPerListener
                    ? (sources.some((s) => s.ir) ? 1 : 0)
                    : sources.filter((s) => s.ir).length;
                  const groupTotal = singleIRPerListener ? 1 : sources.length;
                  return (
                    <div
                      key={groupId}
                      ref={(el) => setGroupRef(groupId, el)}
                      {...{ [IR_GROUP_ATTR]: groupId }}
                      className="rounded transition-all duration-200"
                      style={{
                        border: `1px ${isActive ? 'solid' : 'dashed'} ${
                          isActive ? 'var(--color-primary)'
                            : isListenerFocused ? (onBlueBackground ? 'var(--color-on-blue-muted)' : 'var(--color-primary)')
                            : 'transparent'
                        }`,
                      }}
                    >
                      {/* Receiver header */}
                      <div className="flex items-center gap-1 px-1 py-1 group rounded">
                        <button
                          onClick={() => toggleGroup(groupId)}
                          className="flex items-center gap-1.5 flex-1 min-w-0 text-left"
                        >
                          <ChevronRight
                            size={10}
                            className={`shrink-0 transition-transform duration-150 ${isCollapsed ? '' : 'rotate-90'} ${onBlueBackground ? '' : 'text-secondary-hover'}`}
                            style={onBlueBackground ? { color: 'var(--color-on-blue-muted)' } : undefined}
                          />
                          <span
                            className={`text-[11px] font-medium truncate ${onBlueBackground ? '' : 'text-foreground'}`}
                            style={onBlueBackground ? { color: 'var(--color-on-blue)' } : undefined}
                          >
                            {groupName}
                          </span>
                          {hasLowEnergy && (
                            <span className="text-[9px] font-bold text-warning shrink-0 ml-0.5">!</span>
                          )}
                          <span className={`text-[9px] shrink-0 tabular-nums ${countLabelClass}`} style={countLabelStyle}>
                            ({assignedCount}/{groupTotal})
                          </span>
                        </button>
                        {onGoToReceiver && (
                          <HoverTip label="Go to Listener (first-person view)">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onGoToReceiver(groupId);
                              }}
                              className={`goto-listener-btn shrink-0 w-5 h-5 flex items-center justify-center rounded transition-all duration-200 ease-out${isActive ? ' goto-listener-btn--active' : ''}`}
                              style={{ color: 'var(--color-receiver)' }}
                              aria-label="Go to Listener (first-person view)"
                            >
                              <GoToIcon />
                            </button>
                          </HoverTip>
                        )}
                      </div>

                      {/* Source rows */}
                      {!isCollapsed && (
                        <div className="ml-3 card-stack--tight pb-1 pt-0.5">
                          {allowPairUploads && singleIRPerListener
                            ? renderListenerUploadRow(groupId, groupName, sources)
                            : sources.map(({ sourceId, receiverId, ir }) => {
                                const fullName = sourceDisplayNames?.[sourceId] ?? sourceId;
                                const sourceName = trimDisplayName(fullName);
                                if (allowPairUploads) {
                                  return renderPairUploadRow(sourceId, receiverId, sourceName, ir, fullName);
                                }
                                return ir
                                  ? renderSourceRow(ir, sourceId, receiverId, sourceName, { fullName })
                                  : null;
                              })}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Unmapped IRs (legacy / manual uploads) — flat */}
                {groupedByReceiver.unmapped.length > 0 && (
                  <div className="pt-1 card-stack--tight">
                    {groupedByReceiver.unmapped.map(ir => {
                      const pair = (() => {
                        if (!sourceReceiverIRMapping) return null;
                        for (const sourceId of Object.keys(sourceReceiverIRMapping)) {
                          for (const receiverId of Object.keys(sourceReceiverIRMapping[sourceId])) {
                            if (sourceReceiverIRMapping[sourceId][receiverId].id === ir.id)
                              return { sourceId, receiverId };
                          }
                        }
                        return null;
                      })();
                      return renderSourceRow(ir, pair?.sourceId ?? '', pair?.receiverId ?? '', ir.name);
                    })}
                  </div>
                )}
              </>
            ) : (
              /* Legacy flat list (no sourceReceiverIRMapping) */
              impulseResponses.map(ir => {
                const isLowEnergy = lowEnergyIRIds.has(ir.id);
                const irBuffer = bufferCache.get(ir.id) ?? null;
                const previewScale = computePreviewScale(getIRPeak(ir));
                return (
                  <div
                    key={ir.id}
                    className={`p-2 rounded transition-colors relative ${
                      isLowEnergy ? 'border-2 border-warning' : ''
                    }`}
                    onMouseEnter={async (e) => {
                      if (hideTimeoutRef.current) { clearTimeout(hideTimeoutRef.current); hideTimeoutRef.current = null; }
                      setHoveredIRId(ir.id);
                      if (IR_HOVER_LINE.ENABLED && onIRHover) onIRHover(null, null);
                      const rect = e.currentTarget.getBoundingClientRect();
                      const sidebar = document.querySelector('aside.fixed.right-0');
                      const sidebarLeft = sidebar ? sidebar.getBoundingClientRect().left : rect.left;
                      setOverlayPosition({ top: rect.top + rect.height / 2, left: sidebarLeft - 16, width: 0 });
                      const buffer = await loadIRBuffer(ir);
                      setHoveredIRBuffer(buffer);
                    }}
                    onMouseLeave={handleRowMouseLeave}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <div className={`text-xs font-medium truncate ${onBlueBackground ? '' : 'text-foreground'}`}
                          style={onBlueBackground ? { color: 'var(--color-on-blue)' } : undefined}
                        >
                          {ir.name}
                        </div>
                        <div className="flex items-center gap-2 mt-1 whitespace-nowrap">
                          {isLowEnergy && <Badge variant="warning" onBlueBackground={onBlueBackground}>Low energy</Badge>}
                          {bandLimitBadge(ir)}
                          <span className={`text-xs flex-shrink-0 ${onBlueBackground ? '' : 'text-secondary-hover'}`}
                            style={onBlueBackground ? { color: 'var(--color-on-blue-muted)' } : undefined}
                          >
                            {ir.duration.toFixed(2)}s
                          </span>
                        </div>
                      </div>
                      <MiniIRWaveform
                        audioBuffer={irBuffer}
                        loading={bufferLoadingIds.has(ir.id)}
                        onBlueBackground={onBlueBackground}
                        lowEnergy={isLowEnergy}
                        amplitudeScale={gainPreview ? previewScale : undefined}
                        error={failedIRs.get(ir.id)}
                        onClick={(e) => onThumbnailClick(e, ir)}
                        pinned={pinnedIRId === ir.id && isPanelOwner}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Empty state — pair slots exist but nothing imported and no library rows */}
      {allowPairUploads && !missingPairSetupMessage && slotStats && slotStats.total === 0 && (
        <EmptyState message="No source–listener pairs yet. Add sound sources and listeners to create IR slots." />
      )}

      {/* Waveform Overlay (hover preview; replaced by the pinned panel while that is open) */}
      {/* Portaled to the body: the card's backdrop-blur makes it the containing block of `fixed` descendants. */}
      {hoveredIRId && hoveredIRBuffer && overlayPosition && hoveredIR && !pinnedIR && createPortal(
        <div
          className="fixed z-[9999] w-fit max-w-[90vw] rounded-lg border overflow-hidden shadow-lg"
          style={{
            top: `${overlayPosition.top}px`,
            left: `${overlayPosition.left}px`,
            transform: 'translate(-100%, -50%)',
            borderColor: 'var(--color-border-strong)',
            backgroundColor: 'var(--color-surface)',
          }}
          onMouseEnter={() => setIsOverlayHovered(true)}
          onMouseLeave={() => {
            setIsOverlayHovered(false);
            setHoveredIRId(null); setHoveredIRBuffer(null); setOverlayPosition(null);
            if (IR_HOVER_LINE.ENABLED && onIRHover) onIRHover(null, null);
          }}
        >
          <IRPreviewContent
            name={hoveredIR.name}
            sampleRate={hoveredIR.sampleRate || hoveredIRBuffer.sampleRate}
            channelLabel={formatChannelLabel(hoveredIRBuffer.numberOfChannels)}
            audioBuffer={hoveredIRBuffer}
            mode={irPreviewMode}
            onModeChange={(m) => useUIStore.getState().setIrPreviewMode(m)}
            onDownload={() => handleDownloadIR(hoveredIR)}
            amplitudeScale={gainPreview ? computePreviewScale(getIRPeak(hoveredIR)) : undefined}
            fullScale={gainPreview}
            acousticParams={hoveredMetrics?.params}
            bandMetrics={hoveredMetrics?.bands}
          />
        </div>,
        document.body,
      )}

      {/* Pinned, draggable, resizable preview panel (opened by clicking a thumbnail) */}
      {pinnedIR && pinnedBuffer && (
        <IRPreviewPanel
          name={pinnedIR.name}
          sampleRate={pinnedIR.sampleRate || pinnedBuffer.sampleRate}
          channelLabel={formatChannelLabel(pinnedBuffer.numberOfChannels)}
          audioBuffer={pinnedBuffer}
          mode={irPreviewMode}
          onModeChange={(m) => useUIStore.getState().setIrPreviewMode(m)}
          onClose={closePinnedPanel}
          onDownload={() => handleDownloadIR(pinnedIR)}
          savedLayout={useUIStore.getState().irPreviewPanel}
          defaultPosition={pinnedDefaultPos ?? { x: IR_PREVIEW_PANEL.MARGIN, y: IR_PREVIEW_PANEL.MARGIN }}
          onLayoutCommit={(l) => useUIStore.getState().setIrPreviewPanel(l)}
          amplitudeScale={gainPreview ? computePreviewScale(getIRPeak(pinnedIR)) : undefined}
          fullScale={gainPreview}
          acousticParams={pinnedMetrics?.params}
          bandMetrics={pinnedMetrics?.bands}
        />
      )}

      {/* Help text — only for the read-only simulation result list */}
      {!allowPairUploads && !onBlueBackground && (
        <div className="text-[10px] text-secondary-hover">
          <strong>Supported formats:</strong> Mono (1-ch), Binaural (2-ch), FOA (4-ch), TOA (16-ch).
          Multi-channel files (8–32ch) are auto-extracted to FOA or TOA.
        </div>
      )}
    </div>
  );
}
