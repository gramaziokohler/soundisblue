/**
 * AudioOrchestrator
 *
 * Audio manager supporting multiple rendering modes:
 * - AnechoicMode: No acoustics, dry spatial audio
 * - ResonanceMode: ShoeBox acoustics with room modeling
 * - IR Modes: Precise acoustics with impulse response convolution
 */

import type { IAudioOrchestrator } from './core/interfaces/IAudioOrchestrator';
import type { IAudioMode } from './core/interfaces/IAudioMode';
import type { FadeOptions } from './utils/fade-envelope';
import type {
  AudioModeConfig,
  OrchestratorStatus,
  Position,
  Orientation,
  AmbisonicOrder,
  SourceReceiverIRMapping,
  AcousticSimulationMode,
  ImpulseResponseMetadata,
  OutputDiagnostics,
  OutputSourceDiagnostics,
  AmbisonicSendStatus,
  AmbisonicSendTarget,
  ResonanceRoomSpec,
  ResonanceExportRoom,
  IRSwapState,
} from '@/types/audio';
import { AudioMode } from '@/types/audio';

import { AnechoicMode } from './modes/AnechoicMode';
import { ResonanceMode } from './modes/ResonanceMode';
import { AmbisonicIRMode, type SourceIRCommit } from './modes/AmbisonicIRMode';
import { IRCache, defaultIRCacheBudgetBytes } from './utils/ir-cache';
import { mapWithConcurrency } from '@/utils/concurrency';
import { fetchRetryingNetworkErrors } from '@/utils/fetchRetry';
import type { IBinauralDecoder } from './core/interfaces/IBinauralDecoder';
import { OmnitoneDecoder } from './decoders/OmnitoneDecoder';

// Utilities
import {
  selectAudioMode,
  isSupportedChannelCount,
  getAmbisonicOrderFromChannels,
  isAmbisonicOrderSupported
} from './utils/mode-selector';
import type { IRState, NoIRPreferences } from './utils/mode-selector';
import { crossfadeModes, safeConnect } from './utils/mode-transition';
import { computePositionKey, directivityKeySuffix, resolveSimSourceKey } from '@/utils/positionKey';
import { resolveRealtimeDirectivity } from './utils/source-directivity';
import type { SoundDirectivity } from '@/types/directivity';
import {
  handleIRLoadFailure,
  handleUnsupportedChannelCount,
  handleUnsupportedAmbisonicOrder,
  handleModeInitializationFailure,
  logAudioError,
  recoverFromError
} from './utils/error-handling';
import {
  decodeAudioFile,
  getAudioFileMetadata,
  getAudioBufferInfo,
  formatAudioBufferInfo
} from './utils/audio-file-decoder';
import { decodeAudioAllChannels } from './utils/wav-multichannel';
import { AUDIO_CONTROL, AUDIO_SAMPLE_RATE, DEFAULT_SPEED_OF_SOUND, API_BASE_URL, IR_SWAP } from '@/utils/constants';
import { registerOutputDeviceTarget } from './output-device';
import type { AudioContextHealth, AudioMemoryStats } from '@/types';
import { OutputLevelMeter } from './utils/output-level-meter';
import { dbfsToLinear } from '@/utils/utils';
import { AmbisonicSendController } from './output/AmbisonicSendController';

export class AudioOrchestrator implements IAudioOrchestrator {
  private audioContext: AudioContext | null = null;
  private currentMode: AudioMode = AudioMode.ANECHOIC;
  private currentModeInstance: IAudioMode | null = null;
  private ambisonicOrder: AmbisonicOrder = 1; // Default to FOA

  // Mode instances (lazy-loaded)
  private anechoicMode: AnechoicMode | null = null;
  private resonanceMode: ResonanceMode | null = null;
  private ambisonicIRMode: AmbisonicIRMode | null = null;

  // Binaural decoder (shared by all ambisonic modes)
  private binauralDecoder: IBinauralDecoder | null = null;

  // Order the app / mode selector asked for, before the send's minimum applies.
  private requestedAmbisonicOrder: AmbisonicOrder = 1;

  // While the multichannel send is on, anechoic encodes at least at the send
  // order — otherwise a 16-ch send carries FOA in ch 1–4 and silence above
  // (the mode selector always picks FOA for anechoic).
  private sendOrderFloor: AmbisonicOrder | null = null;

  // Last listener orientation, re-applied when the decoder is rebuilt.
  private lastListenerOrientation: Orientation = { yaw: 0, pitch: 0, roll: 0 };

  // Multichannel (16-ch AmbiX) send to Dante / a DAW, replacing binaural while on.
  private ambisonicSend: AmbisonicSendController | null = null;

  // IR state
  private irState: IRState = {
    isImported: false,
    isSelected: false,
    channelCount: undefined,
    buffer: null,
    filename: undefined
  };

  // User preferences
  private noIRPreferences: NoIRPreferences = {
    preferredMode: 'anechoic',
    stereoIRInterpretation: 'binaural'
  };

  // Receiver mode state
  private isReceiverModeActive: boolean = false;
  private hasReceiversInScene: boolean = false;

  // Simulation-based acoustics state
  private simulationMode: AcousticSimulationMode = 'none';
  private sourceReceiverIRMapping: SourceReceiverIRMapping | null = null;
  private activeReceiverId: string | null = null;

  // Actual simulation-time coordinates of each simulated source, keyed by the same
  // posKey as sourceReceiverIRMapping. Used to resolve a source's IR by Euclidean
  // distance to the recorded coordinate (not by quantized grid-cell equality), so a
  // newly added sound placed anywhere near a simulated source inherits that IR.
  private simulationSourcePositions: Record<string, [number, number, number]> = {};
  /** sound id → simulated source key (lets a directional sound find ITS own IR row). */
  private simulationSoundToPosKey: Record<string, string> = {};

  // Source registry - tracks all sources for re-creation on mode switch
  private sourceRegistry: Map<string, { buffer: AudioBuffer; position: Position }> = new Map();

  // Silenced sources (muted or soloed out), pushed whole by useSpeckleAudioSync
  // (computeMuteSolo). Independent of source lifetime: applied to every source
  // on push, on createSource and on mode switch, so the order in which buffers
  // load, scenes switch and modes change can never leave a source unmuted.
  private silencedSources: Set<string> = new Set();

  // Global (non-spatial) sources - persists across mode switches and may be set
  // before a source's buffer has loaded. Positions stay in sourceRegistry either
  // way, so turning a source back to spatial restores where its sphere is.
  private globalSources: Set<string> = new Set();
  /** Radiation pattern per source for the dry 6-DoF modes (IR modes bake it into the IRs). */
  private sourceDirectivities: Map<string, SoundDirectivity> = new Map();
  /** Per-source sequence so a slow balloon load never overrides a newer setting. */
  private directivitySeq: Map<string, number> = new Map();

  // Pending volumes - persists per-source volume across mode switches (and caches
  // values for sources not yet created while their buffer loads asynchronously).
  // New mode instances always build their chains at unity gain, so this registry is
  // what lets `reCreateSourcesInCurrentMode` restore the user's fader values.
  private pendingVolumes: Map<string, number> = new Map();

  // Persisted master volume. Each mode owns its own masterGain (built at 1.0), so
  // this must be re-applied to the target mode on every switch, exactly like the
  // per-source volume registry above.
  private pendingMasterVolume: number = 1.0;

  // Decoded IR cache keyed by IR metadata id: shared in-flight decodes, LRU under a
  // RAM-sized budget, the playing + preparing IRs pinned (lib/audio/utils/ir-cache.ts).
  private irCache = new IRCache();
  /** Budget chosen in settings (or the RAM-sized default) and the emergency scale on top. */
  private irCacheBaseBytes = defaultIRCacheBudgetBytes();
  private irCacheBudgetScale = 1;

  // ── IR swap pipeline (swapSourceIRs) ──────────────────────────────────────
  // Every simulation / listener switch prepares ALL new IRs while the old ones keep
  // playing, then commits them at once with a crossfade. A newer request supersedes
  // (aborts) an older one; an identical request is a no-op.
  private irSwapEpoch = 0;
  private irSwapAbort: AbortController | null = null;
  private pendingIRSwap: { key: string; promise: Promise<void> } | null = null;
  /**
   * Listeners whose IRs are still being rendered (a grid point's, rendered on demand): switching to one keeps
   * the IRs being heard until the mapping holds its own, which then crossfade in like any listener switch.
   */
  private readonly pendingListeners = new Set<string>();
  private appliedIRSwapKey: string | null = null;
  /** Bumped whenever sourceReceiverIRMapping is replaced by a different object. */
  private irMappingToken = 0;
  private irSwapState: IRSwapState = { phase: 'idle', loaded: 0, total: 0 };
  private irSwapListeners = new Set<(state: IRSwapState) => void>();
  /** Card IR gain, applied with the IRs it belongs to (deferred while a swap prepares). */
  private irGainOffset = 0;

  // Per-source IR resolve sequence. Bumped every time a source's position asks for
  // a new simulation IR. Async downloads only apply when their sequence is still the
  // latest, so a stale download from a previous grid cell can never overwrite the
  // IR that belongs to the source's *current* position. This makes wet/dry state
  // deterministic regardless of network/async resolution order.
  private sourceIRSeq: Map<string, number> = new Map();

  // Position key of the IR currently APPLIED to each source's convolver. Reconciles
  // on updateSourcePosition: we re-resolve whenever this differs from the source's
  // new position key, so a source that ended up dry while sitting in a wet cell (a
  // dry-out clear followed by a drag-back whose async load was superseded, then
  // in-cell nudges — all sharing the wet posKey) self-heals back to convolved.
  private sourceIRAppliedKey: Map<string, string> = new Map();

  // IR swaps still preparing (>1 = a superseded one still winding down; performance meter).
  private irRunsInFlight = 0;
  /** Most swaps preparing at once since the last getMemoryStats() (a 1 Hz sample misses short ones). */
  private irRunsPeak = 0;
  /** IR swaps started since load (the monitor turns it into switches per window). */
  private irSwapCount = 0;

  // Browser capabilities
  private browserCapabilities: {
    foa: boolean;
    soa: boolean;
    toa: boolean;
  } = {
    foa: false,
    soa: false,
    toa: false
  };

  // Error handling
  private warnings: string[] = [];

  // Initialization state
  private initialized: boolean = false;

  // Graph-change notification. Fired whenever the audio graph is rebuilt
  // (mode switch, ambisonic-order change, IR order change). Playback lives in
  // Transport, not here, so listeners re-dispatch their in-flight voices onto the
  // new mode instance. This is what lets timeline playback survive a mode switch.
  private graphChangeListeners = new Set<() => void>();
  /** Notified when createSource registers a source (Transport starts clips it skipped). */
  private sourceAddedListeners = new Set<(sourceId: string) => void>();

  // Monotonic counter bumped at the start of each mode switch. A switch only
  // notifies its listeners if it is still the latest one, so rapid toggling can
  // never re-dispatch against a half-torn-down intermediate mode.
  private modeEpoch = 0;

  // Serializes mode switches. Rapid card/IR changes fire setMode() concurrently;
  // interleaved switches leave freshly-rebuilt source chains voiced/without IR.
  // Every switch runs to completion (and applies its IRs) before the next starts.
  private modeSwitchQueue: Promise<void> = Promise.resolve();

  /**
   * Subscribe to audio-graph rebuilds. Returns an unsubscribe function.
   */
  onGraphChanged(callback: () => void): () => void {
    this.graphChangeListeners.add(callback);
    return () => {
      this.graphChangeListeners.delete(callback);
    };
  }

  private notifyGraphChanged(): void {
    for (const listener of this.graphChangeListeners) {
      try {
        listener();
      } catch (error) {
        console.error('[AudioOrchestrator] graph-change listener failed:', error);
      }
    }
  }

  /**
   * Initialize orchestrator with audio context
   * Sets up binaural decoder and detects browser capabilities
   */
  // Limiter node to prevent harsh clipping
  private limiter: DynamicsCompressorNode | null = null;

  // Scene listening gain on the master bus, right before the limiter: every mode
  // output and the binaural decoder feed it (calibrated dB(A) levels need headroom).
  private listeningGain: GainNode | null = null;
  private listeningGainDb = 0;

  // Final-output probe (limiter → meter → destination): what the user actually hears.
  private outputMeter: OutputLevelMeter | null = null;

  // Detaches this context from the shared output-device registry on dispose.
  private unregisterOutputDeviceTarget: (() => void) | null = null;

  async initialize(audioContext: AudioContext): Promise<void> {
    if (this.initialized) {
      console.warn('[AudioOrchestrator] Already initialized');
      return;
    }

    this.audioContext = audioContext;

    // Route playback to the user-selected output device / sound card.
    this.unregisterOutputDeviceTarget = registerOutputDeviceTarget(audioContext);

    // Create brick-wall limiter to prevent saturation/clipping
    this.limiter = audioContext.createDynamicsCompressor();
    this.limiter.threshold.value = AUDIO_CONTROL.LIMITER.THRESHOLD_DB;
    this.limiter.knee.value = AUDIO_CONTROL.LIMITER.KNEE_DB;
    this.limiter.ratio.value = AUDIO_CONTROL.LIMITER.RATIO;
    this.limiter.attack.value = AUDIO_CONTROL.LIMITER.ATTACK_SEC;
    this.limiter.release.value = AUDIO_CONTROL.LIMITER.RELEASE_SEC;
    this.outputMeter = new OutputLevelMeter(audioContext);
    this.limiter.connect(this.outputMeter.node);
    this.outputMeter.node.connect(audioContext.destination);
    this.listeningGain = audioContext.createGain();
    this.listeningGain.gain.value = dbfsToLinear(this.listeningGainDb);
    this.listeningGain.connect(this.limiter);

    // Multichannel ambisonic send: follows the active mode's pre-decoder bus
    // across every graph rebuild (mode switch, order change, IR order change).
    this.ambisonicSend = new AmbisonicSendController(
      audioContext,
      this.outputMeter.node,
      () => this.currentModeInstance?.getAmbisonicSendTap() ?? null
    );
    this.onGraphChanged(() => this.ambisonicSend?.refreshTap());

    try {
      // Test ambisonic order support
      const foaSupported = isAmbisonicOrderSupported(audioContext, 1);
      const soaSupported = isAmbisonicOrderSupported(audioContext, 2);
      const toaSupported = isAmbisonicOrderSupported(audioContext, 3);

      this.browserCapabilities = {
        foa: foaSupported,
        soa: soaSupported,
        toa: toaSupported
      };

      console.log('[AudioOrchestrator] Ambisonic support:', {
        FOA: foaSupported,
        SOA: soaSupported,
        TOA: toaSupported
      });

      if (!foaSupported) {
        const error = handleUnsupportedAmbisonicOrder(1);
        logAudioError(error, 'AudioOrchestrator');
        this.warnings.push(error.message);
      }

      // Create binaural decoder (shared by all ambisonic modes)
      // OmnitoneDecoder: FOARenderer for order 1, HOARenderer for order 2/3
      this.binauralDecoder = new OmnitoneDecoder();
      try {
        await this.binauralDecoder.initialize(audioContext, this.ambisonicOrder);
      } catch (error) {
        const audioError = handleModeInitializationFailure(AudioMode.ANECHOIC, error as Error);
        logAudioError(audioError, 'AudioOrchestrator');
        this.warnings.push('Omnitone decoder unavailable — audio disabled');
      }

      // Initialize default mode based on preferences
      await this.autoSelectMode();

      this.initialized = true;
      console.log('[AudioOrchestrator] Initialized with mode:', this.currentMode);
    } catch (error) {
      console.error('[AudioOrchestrator] Initialization failed:', error);
      throw error;
    }
  }

  /**
   * Auto-select appropriate mode based on current IR state and preferences
   */
  private async autoSelectMode(): Promise<void> {
    console.log('[AudioOrchestrator] autoSelectMode called with IR state:', {
      isImported: this.irState.isImported,
      isSelected: this.irState.isSelected,
      channelCount: this.irState.channelCount,
      filename: this.irState.filename
    });

    const selection = selectAudioMode(this.irState, this.noIRPreferences);
    
    console.log('[AudioOrchestrator] Mode selector result:', {
      selectedMode: selection.mode,
      ambisonicOrder: selection.ambisonicOrder,
      requiresReceiver: selection.requiresReceiver,
      dof: selection.dof
    });

    // Store warnings
    this.warnings = selection.warnings;
    
    // Log warnings
    selection.warnings.forEach(warning => {
      console.warn('[AudioOrchestrator]', warning);
    });

    // Initialize and set the selected mode
    const config: AudioModeConfig = {
      mode: selection.mode,
      ambisonicOrder: selection.ambisonicOrder || this.ambisonicOrder
    };

    await this.setMode(config);
  }

  /**
   * Wire the anechoic mode through the shared binaural decoder to the limiter.
   * Must run after every decoder (re)build — `setOrder()` replaces the renderer,
   * so both its input and its output need reconnecting.
   */
  private wireAnechoicToDecoder(mode: AnechoicMode): void {
    if (!this.binauralDecoder?.isReady() || !this.listeningGain) return;
    safeConnect(mode.getOutputNode(), this.binauralDecoder.getInputNode());
    safeConnect(this.binauralDecoder.getOutputNode(), this.listeningGain);
    // Anechoic encodes world-space; delegate head rotation to the decoder
    this.binauralDecoder.setRotationEnabled(true);
    this.binauralDecoder.updateOrientation(this.lastListenerOrientation);
  }

  /**
   * Connect a mode's output through the listening gain and the limiter to destination
   * @param mode - Mode instance to connect
   */
  private connectModeToOutput(mode: IAudioMode): void {
    if (!this.audioContext || !this.listeningGain) return;
    
    const outputNode = mode.getOutputNode();
    
    // Disconnect from destination if already connected
    try {
      outputNode.disconnect();
    } catch (error) {
      // Node not connected, ignore
    }
    
    // Connect through the listening gain and the limiter
    outputNode.connect(this.listeningGain);
  }

  /**
   * Update IR buffer on a mode instance if it supports impulse responses.
   * @returns true when applying the IR rebuilt the graph (ambisonic order changed),
   *   which destroys in-flight voices and therefore needs a playback re-dispatch.
   */
  private async updateModeIRBuffer(mode: IAudioMode, irBuffer: AudioBuffer): Promise<boolean> {
    const channels = irBuffer.numberOfChannels;

    // Type guard to check if mode has setImpulseResponse method
    if ('setImpulseResponse' in mode && typeof (mode as any).setImpulseResponse === 'function') {
      // Check if buffer matches mode requirements (all supported channel counts)
      if (mode === this.ambisonicIRMode && [1, 2, 4, 9, 16].includes(channels)) {
        console.log('[AudioOrchestrator] Updating AmbisonicIRMode with new IR buffer');
        const previousOrder = this.ambisonicIRMode!.getAmbisonicOrder();
        await this.ambisonicIRMode!.setImpulseResponse(irBuffer);
        const newOrder = this.ambisonicIRMode!.getAmbisonicOrder();
        return previousOrder !== newOrder;
      }
    }
    return false;
  }

  /**
   * Initialize a specific mode (lazy initialization)
   * @param mode - Mode to initialize
   */
  private async initializeMode(mode: AudioMode): Promise<IAudioMode> {
    if (!this.audioContext) {
      throw new Error('[AudioOrchestrator] Not initialized');
    }

    try {
      switch (mode) {
        case AudioMode.NO_IR_RESONANCE:
          if (!this.resonanceMode) {
            this.resonanceMode = new ResonanceMode();
            await this.resonanceMode.initialize(this.audioContext, this._pendingSpeedOfSound);
            this.connectModeToOutput(this.resonanceMode);

            if (this._pendingResonanceRooms) {
              this.resonanceMode.setRooms(this._pendingResonanceRooms);
              this._pendingResonanceRooms = null;
            }
          }
          return this.resonanceMode;

        case AudioMode.ANECHOIC:
          if (!this.anechoicMode) {
            this.anechoicMode = new AnechoicMode();
            await this.anechoicMode.initialize(this.audioContext, this.ambisonicOrder);

            // Connect to binaural decoder, then to limiter
            this.wireAnechoicToDecoder(this.anechoicMode);
          }
          return this.anechoicMode;

        case AudioMode.AMBISONIC_IR:
          // Handles all IR types: Mono (1ch), Stereo (2ch), FOA (4ch), SOA (9ch), TOA (16ch)
          if (!this.ambisonicIRMode) {
            this.ambisonicIRMode = new AmbisonicIRMode();
            await this.ambisonicIRMode.initialize(this.audioContext);
            this.connectModeToOutput(this.ambisonicIRMode);
          }
          
          // Always update IR buffer if available (handles IR switching)
          // Supports all IR types: mono (1ch), stereo (2ch), FOA (4ch), SOA (9ch), and TOA (16ch)
          const channels = this.irState.buffer?.numberOfChannels;
          if (this.irState.buffer && channels && [1, 2, 4, 9, 16].includes(channels)) {
            await this.ambisonicIRMode.setImpulseResponse(this.irState.buffer);

            // Update ambisonic order from IR (for multi-channel IRs)
            if (channels > 1) {
              const order = getAmbisonicOrderFromChannels(channels);
              if (order) {
                this.ambisonicOrder = order;
              }
            }
          }
          
          return this.ambisonicIRMode;

        default:
          throw new Error(`[AudioOrchestrator] Unknown mode: ${mode}`);
      }
    } catch (error) {
      const audioError = handleModeInitializationFailure(mode, error as Error);
      logAudioError(audioError, 'AudioOrchestrator');
      
      // Try to recover by falling back to ANECHOIC
      if (mode !== AudioMode.ANECHOIC) {
        console.warn('[AudioOrchestrator] Falling back to ANECHOIC mode');
        return this.initializeMode(AudioMode.ANECHOIC);
      }
      
      throw error;
    }
  }

  /**
   * Set audio rendering mode
   * Switches between modes with smooth transitions
   */
  async setMode(config: AudioModeConfig): Promise<void> {
    // Serialize switches through a single queue so overlapping requests cannot
    // interleave their initialize → recreate-sources → apply-IRs → notify steps.
    const run = this.modeSwitchQueue.then(
      () => this.applyMode(config),
      () => this.applyMode(config)
    );
    this.modeSwitchQueue = run.catch(() => {});
    return run;
  }

  private async applyMode(config: AudioModeConfig): Promise<void> {
    if (!this.audioContext) {
      throw new Error('[AudioOrchestrator] Not initialized');
    }

    const newMode = config.mode;
    
    console.log('[AudioOrchestrator] setMode called:', {
      requestedMode: newMode,
      currentMode: this.currentMode,
      ambisonicOrder: config.ambisonicOrder
    });

    // Skip if already in this mode with same ambisonic order AND mode instance exists
    // Must check currentModeInstance to ensure mode is actually initialized
    if (config.ambisonicOrder) this.requestedAmbisonicOrder = config.ambisonicOrder;
    const targetOrder = this.resolveOrder(this.requestedAmbisonicOrder);
    const sameOrder = targetOrder === this.ambisonicOrder;
    if (newMode === this.currentMode && sameOrder && this.currentModeInstance) {
      console.log(`[AudioOrchestrator] Already in ${newMode} mode (order ${this.ambisonicOrder}), skipping switch`);
      return;
    }

    console.log(`[AudioOrchestrator] Switching from ${this.currentMode} to ${newMode}`);

    // Bump the epoch so a rapid follow-up switch supersedes this one.
    const epoch = ++this.modeEpoch;

    try {
      // Apply the requested ambisonic order BEFORE building the target mode so
      // initializeMode reads the updated order. This deliberately does NOT go
      // through setAmbisonicOrder() — that would recreate the outgoing mode just
      // to tear it down again immediately.
      if (targetOrder !== this.ambisonicOrder) {
        const resolvedOrder = targetOrder;
        if (this.binauralDecoder) {
          await this.binauralDecoder.setOrder(resolvedOrder);
        }
        this.ambisonicOrder = resolvedOrder;

        // setOrder() replaced the decoder's renderer. A cached anechoic instance was
        // built for the old order and wired to the dead renderer: drop it so
        // initializeMode rebuilds it (an active one is disposed after the crossfade).
        if (this.anechoicMode && this.anechoicMode.getAmbisonicOrder() !== resolvedOrder) {
          if (this.anechoicMode !== this.currentModeInstance) {
            this.anechoicMode.dispose();
          }
          this.anechoicMode = null;
        }
      }

      const oldMode = this.currentModeInstance;

      // Initialize new mode if needed
      const newModeInstance = await this.initializeMode(newMode);

      // Flip to the new mode BEFORE re-creating sources and notifying listeners,
      // so the Transport's re-dispatch and per-source IR resolution target the
      // new instance (startVoice routes through this.currentModeInstance).
      this.currentMode = newMode;
      this.currentModeInstance = newModeInstance;

      // Update receiver mode constraint
      this.updateReceiverConstraint();

      // Restore the user's master volume — the freshly activated mode instance owns
      // a brand-new masterGain built at 1.0, so without this it would jump to unity.
      this.currentModeInstance.setMasterVolume(this.pendingMasterVolume);

      // Re-create all registered sources in the new mode AND apply their per-source
      // simulation IRs before notifying playback. Re-dispatching a voice onto a
      // chain whose convolver has no buffer yet would play silence.
      await this.reCreateSourcesInCurrentMode();

      // Tell playback to re-issue its in-flight voices onto the new mode while the
      // crossfade below ramps it up — this is what makes timeline playback survive.
      // Only the latest switch may notify (epoch guard).
      if (epoch === this.modeEpoch) {
        this.notifyGraphChanged();
      }

      // Overlapping crossfade: no silent gap between the old and new mode. The new
      // mode's output node IS its masterGain, so ramp to the persisted master volume
      // (not unity) or the crossfade would override the user's fader.
      await crossfadeModes(oldMode, newModeInstance, this.audioContext, undefined, this.pendingMasterVolume);

      // Free the outgoing mode's voices/nodes now that it is fully faded out.
      // The instance itself stays cached for a later switch back.
      if (oldMode && oldMode !== newModeInstance) {
        try {
          oldMode.stopAllVoices();
        } catch {
          // Already stopped
        }
        try {
          oldMode.stopAllSources();
        } catch {
          // Already stopped
        }
        // An anechoic instance orphaned by an order change is no longer cached.
        if (oldMode instanceof AnechoicMode && oldMode !== this.anechoicMode) {
          oldMode.dispose();
        }
      }

      console.log(`[AudioOrchestrator] Switched to ${newMode}`);
    } catch (error) {
      const audioError = handleModeInitializationFailure(newMode, error as Error);
      const fallbackMode = await recoverFromError(audioError);
      
      if (fallbackMode && fallbackMode !== newMode) {
        // Try fallback mode
        console.warn(`[AudioOrchestrator] Attempting fallback to ${fallbackMode}`);
        await this.applyMode({ mode: fallbackMode, ambisonicOrder: 1 });
      } else {
        throw error;
      }
    }
  }

  /**
   * Update receiver mode constraint based on current mode
   */
  private updateReceiverConstraint(): void {
    const requiresReceiver = this.currentModeInstance?.requiresReceiverMode() || false;

    if (requiresReceiver && !this.isReceiverModeActive) {
      if (!this.hasReceiversInScene) {
        console.warn('[AudioOrchestrator] Current mode requires receiver placement');
        this.warnings.push('Place a receiver in the scene to use IR mode');
      } else {
        console.warn('[AudioOrchestrator] Current mode requires receiver mode activation');
        this.warnings.push('Double click on a receiver to enter receiver mode');
      }
    }
  }

  /**
   * Get current audio mode
   */
  /**
   * Listener being heard: the last receiver chosen via updateActiveReceiver or a
   * mapping call. Recorded even while no mapping is set, so activating a
   * simulation keeps the listener the user picked (null until one is chosen).
   */
  getActiveReceiverId(): string | null {
    return this.activeReceiverId;
  }

  getCurrentMode(): AudioMode {
    return this.currentMode;
  }

  /**
   * Clamp a requested ambisonic order to what the browser supports, adding a
   * warning when it is reduced. Shared by setMode() and setAmbisonicOrder().
   */
  private clampToSupportedOrder(order: AmbisonicOrder): AmbisonicOrder {
    const maxSupported = Math.max(
      this.browserCapabilities.foa ? 1 : 0,
      this.browserCapabilities.soa ? 2 : 0,
      this.browserCapabilities.toa ? 3 : 0
    );

    if (order > maxSupported) {
      const orderNames = { 1: 'FOA', 2: 'SOA', 3: 'TOA' };
      console.warn(`[AudioOrchestrator] ${orderNames[order]} not supported - falling back to ${orderNames[maxSupported as 1 | 2 | 3]}`);
      this.warnings.push(`${orderNames[order]} not supported - using ${orderNames[maxSupported as 1 | 2 | 3]}`);
      return maxSupported as AmbisonicOrder;
    }

    return order;
  }

  /**
   * Set source-receiver IR mapping for simulation-based acoustics
   * Enables per-source IR assignment based on active receiver
   * @param mapping - Source-receiver IR mapping
   * @param simulationMode - Type of simulation (pyroomacoustics, pffdtd)
   * @param initialReceiverId - Receiver to activate; omitted = keep the current listener
   */
  async setSourceReceiverIRMapping(
    mapping: SourceReceiverIRMapping,
    simulationMode: AcousticSimulationMode,
    initialReceiverId?: string,
    simulationSourcePositions?: Record<string, [number, number, number]>,
    simulationSoundToPosKey?: Record<string, string>
  ): Promise<void> {
    this.setIRMapping(mapping);
    this.simulationMode = simulationMode;
    this.activeReceiverId = initialReceiverId || this.activeReceiverId;
    this.simulationSourcePositions = simulationSourcePositions || {};
    this.simulationSoundToPosKey = simulationSoundToPosKey || {};
    this.clearSimulationGlobalIR();

    console.log('[AudioOrchestrator] Source-Receiver IR mapping set:', {
      simulationMode,
      sourceCount: Object.keys(mapping).length,
      receiverCount: Object.keys(mapping[Object.keys(mapping)[0]] || {}).length,
      activeReceiverId: this.activeReceiverId
    });

    // Get first IR to determine channel count for mode selection
    const firstSourceId = Object.keys(mapping)[0];
    const firstReceiverId = Object.keys(mapping[firstSourceId] || {})[0];
    const firstIRMetadata = mapping[firstSourceId]?.[firstReceiverId];

    if (firstIRMetadata) {
      // Mark IR state as imported and selected (simulation-based)
      this.irState = {
        isImported: true,
        isSelected: true,
        channelCount: firstIRMetadata.channels,
        buffer: null, // Will be loaded per-source
        filename: `Simulation: ${simulationMode}`
      };

      console.log('[AudioOrchestrator] IR state updated for simulation:', {
        channels: firstIRMetadata.channels,
        filename: this.irState.filename,
        isImported: this.irState.isImported,
        isSelected: this.irState.isSelected
      });

      // Only switch mode if not already in AMBISONIC_IR mode with initialized instance
      // This prevents unnecessary mode switches when switching between simulation tabs
      if (this.currentMode !== AudioMode.AMBISONIC_IR || !this.currentModeInstance) {
        console.log('[AudioOrchestrator] Calling autoSelectMode() to switch to IR mode...');
        await this.autoSelectMode();
        console.log('[AudioOrchestrator] Mode after autoSelectMode:', this.currentMode);
      } else {
        console.log('[AudioOrchestrator] Already in AMBISONIC_IR mode, skipping mode switch');
      }
    } else {
      console.warn('[AudioOrchestrator] No IR metadata found in mapping - cannot determine channel count');
    }

    // Update all source IRs based on active receiver (if set). A no-op when the mode
    // switch above already applied this mapping (same swap key).
    if (this.activeReceiverId) {
      await this.swapSourceIRs(this.activeReceiverId, { fade: true });
    }
  }

  /**
   * Update active receiver (called when receiver selection changes)
   * Loads corresponding IRs for all sources based on the new receiver
   * @param receiverId - ID of the receiver to activate
   */
  async updateActiveReceiver(receiverId: string): Promise<void> {
    console.log('[AudioOrchestrator] 🎯 updateActiveReceiver called:', receiverId);

    // Record the choice even without a mapping: a listener picked before a
    // simulation is activated must be the one heard once it is.
    this.activeReceiverId = receiverId;
    console.log('[AudioOrchestrator] 📍 Set active receiver to:', receiverId);

    if (!this.sourceReceiverIRMapping) {
      console.log('[AudioOrchestrator] No source-receiver mapping yet — IRs load on activation');
      return;
    }

    await this.swapSourceIRs(receiverId, { fade: true });
  }

  /** Replace the IR mapping; a different object invalidates the applied swap key. */
  private setIRMapping(mapping: SourceReceiverIRMapping | null): void {
    if (mapping !== this.sourceReceiverIRMapping) this.irMappingToken++;
    this.sourceReceiverIRMapping = mapping;
  }

  /** Subscribe to IR swap progress (drives the "applying IRs" indicator). */
  onIRSwapState(listener: (state: IRSwapState) => void): () => void {
    this.irSwapListeners.add(listener);
    listener(this.irSwapState);
    return () => {
      this.irSwapListeners.delete(listener);
    };
  }

  private publishIRSwapState(state: IRSwapState): void {
    this.irSwapState = state;
    for (const listener of this.irSwapListeners) {
      try {
        listener(state);
      } catch (error) {
        console.error('[AudioOrchestrator] IR swap listener failed:', error);
      }
    }
  }

  /**
   * Give every registered source the IR of `receiverId` from the current mapping.
   *
   * Coalesced: identical to the pending or applied swap → no-op; a newer swap
   * aborts the one still preparing. The old IRs keep playing while all new IRs are
   * fetched and decoded in parallel (shared with any concurrent request for the
   * same IR); then they are committed together. `fade` crossfades each source from
   * its old IR (live switches); without it the IRs are set at once (fresh chains
   * after a mode switch). `force` skips the no-op check.
   */
  /**
   * Mark a listener whose IRs are being rendered (a grid point's, on demand): until the IR mapping holds an IR
   * for it, switching to it keeps the current IRs playing instead of muting the sources. `pending = false`
   * drops the mark (its render failed): a switch then mutes as for any listener without IRs.
   */
  markListenerPending(receiverId: string, pending = true): void {
    if (pending) this.pendingListeners.add(receiverId);
    else this.pendingListeners.delete(receiverId);
  }

  private mappingHolds(receiverId: string): boolean {
    const mapping = this.sourceReceiverIRMapping;
    return !!mapping && Object.values(mapping).some((receivers) => !!receivers?.[receiverId]);
  }

  private async swapSourceIRs(receiverId: string, opts: { fade: boolean; force?: boolean }): Promise<void> {
    if (this.pendingListeners.has(receiverId)) {
      // still rendering: keep what plays; the mapping push with its IRs swaps them in (with a fade)
      if (!this.mappingHolds(receiverId)) return;
      this.pendingListeners.delete(receiverId);
      opts = { ...opts, fade: true };
    }
    const key = `${this.irMappingToken}|${receiverId}|${[...this.sourceRegistry.keys()].sort().join(',')}`;
    if (!opts.force) {
      if (this.pendingIRSwap?.key === key) return this.pendingIRSwap.promise;
      if (!this.pendingIRSwap && this.appliedIRSwapKey === key) {
        return;
      }
    }

    this.irSwapAbort?.abort();
    const abort = new AbortController();
    this.irSwapAbort = abort;
    const epoch = ++this.irSwapEpoch;
    const promise = this.runIRSwap(epoch, key, receiverId, opts.fade, abort.signal);
    this.pendingIRSwap = { key, promise };
    try {
      await promise;
    } finally {
      if (this.pendingIRSwap?.promise === promise) this.pendingIRSwap = null;
    }
  }

  private async runIRSwap(
    epoch: number,
    key: string,
    receiverId: string,
    fade: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const mapping = this.sourceReceiverIRMapping;
    const mode = this.currentModeInstance;
    if (!mapping || !(mode instanceof AmbisonicIRMode)) {
      console.warn('[AudioOrchestrator] IR swap skipped — no mapping or not in AMBISONIC_IR mode');
      return;
    }

    // Resolve each source's IR now. Bumping its sequence discards any older
    // per-source resolve still downloading; a newer one (a drag during the swap)
    // makes the commit below leave that source alone.
    const plan = [...this.sourceRegistry].map(([sourceId, { position }]) => {
      const posKey = this.resolveSimSourcePosKey([position.x, position.y, position.z], sourceId);
      const seq = (this.sourceIRSeq.get(sourceId) || 0) + 1;
      this.sourceIRSeq.set(sourceId, seq);
      return { sourceId, posKey, seq, meta: mapping[posKey]?.[receiverId] ?? null };
    });

    this.irRunsInFlight++;
    this.irRunsPeak = Math.max(this.irRunsPeak, this.irRunsInFlight);
    this.irSwapCount++;
    this.irCache.pin(plan.flatMap((p) => (p.meta ? [p.meta.id] : [])), true);
    this.publishIRSwapState({ phase: 'preparing', loaded: 0, total: plan.length });

    try {
      // Prepare: every IR fetched + decoded before anything changes in the graph.
      // undefined = failed / aborted (that source keeps its current IR).
      const buffers: Array<AudioBuffer | null | undefined> = new Array(plan.length);
      let loaded = 0;
      const { errors } = await mapWithConcurrency(plan, async (p, index) => {
        try {
          buffers[index] = p.meta ? await this.irCache.get(p.meta.id, () => this.fetchAndDecodeIR(p.meta!)) : null;
        } finally {
          loaded++;
          if (epoch === this.irSwapEpoch) this.publishIRSwapState({ phase: 'preparing', loaded, total: plan.length });
        }
      }, IR_SWAP.FETCH_CONCURRENCY, signal);
      for (const { item, error } of errors) {
        console.error(`[AudioOrchestrator] IR for "${item.sourceId}" failed to load — it keeps its current IR:`, error);
      }

      if (epoch !== this.irSwapEpoch || this.currentModeInstance !== mode) {
        return;
      }

      // Commit: one batch, one order check.
      const entries: SourceIRCommit[] = [];
      const appliedKeys: Array<[string, string]> = [];
      const playingIRIds: string[] = [];
      plan.forEach((p, index) => {
        const ir = buffers[index];
        if (ir === undefined || this.sourceIRSeq.get(p.sourceId) !== p.seq || !this.sourceRegistry.has(p.sourceId)) return;
        entries.push({ sourceId: p.sourceId, ir });
        appliedKeys.push([p.sourceId, p.posKey]);
        if (p.meta) playingIRIds.push(p.meta.id);
      });

      const order = AmbisonicIRMode.orderForIRs(entries.flatMap((e) => (e.ir ? [e.ir] : [])));
      const orderChanges = order !== null && order !== mode.getAmbisonicOrder();
      if (orderChanges && fade) {
        await this.swapIRModeInstance(order, entries);
      } else {
        mode.setIRGain(this.irGainOffset, false);
        if (orderChanges) await mode.prepareOrder(order);
        mode.commitSourceIRs(entries, fade ? IR_SWAP.CROSSFADE_S : 0);
        // A rebuilt pipeline recreated the chains and stopped their voices.
        if (orderChanges) this.notifyGraphChanged();
      }

      // Recorded like resolveSourceIR does, or the source's first clip dispatch
      // (Transport → updateSourcePosition) re-applies the same IR mid-playback.
      for (const [sourceId, posKey] of appliedKeys) this.sourceIRAppliedKey.set(sourceId, posKey);
      this.irCache.pin(playingIRIds);
      this.appliedIRSwapKey = key;
    } finally {
      this.irRunsInFlight--;
      if (epoch === this.irSwapEpoch) this.publishIRSwapState({ phase: 'idle', loaded: 0, total: 0 });
    }
  }

  /**
   * The new IRs need another ambisonic order: build a second AmbisonicIRMode off the
   * graph at that order, give it every source and its IR, hand playback over to it
   * and crossfade (the same handover as a mode switch) — no silent pipeline rebuild.
   */
  private async swapIRModeInstance(order: AmbisonicOrder, entries: SourceIRCommit[]): Promise<void> {
    const ctx = this.audioContext;
    const oldMode = this.ambisonicIRMode;
    if (!ctx || !oldMode) return;

    const next = new AmbisonicIRMode();
    await next.initialize(ctx);
    await next.prepareOrder(order);
    next.setIRGain(this.irGainOffset, false);
    this.connectModeToOutput(next);

    this.ambisonicIRMode = next;
    this.currentModeInstance = next;
    next.setMasterVolume(this.pendingMasterVolume);
    this.recreateRegisteredSources(next);
    next.commitSourceIRs(entries, 0);
    this.notifyGraphChanged();

    await crossfadeModes(oldMode, next, ctx, undefined, this.pendingMasterVolume);
    try {
      oldMode.stopAllVoices();
      oldMode.stopAllSources();
    } catch {
      // Already stopped
    }
    oldMode.dispose();
  }

  /** Download and decode one IR (callers go through irCache, never this directly). */
  private async fetchAndDecodeIR(irMetadata: ImpulseResponseMetadata): Promise<AudioBuffer> {
    if (!this.audioContext) {
      throw new Error('[AudioOrchestrator] Not initialized');
    }
    // metadata.url is relative like "/static/impulse_responses/file.wav"
    const response = await fetchRetryingNetworkErrors(`${API_BASE_URL}${irMetadata.url}`);
    if (!response.ok) {
      throw new Error(`Failed to download IR ${irMetadata.name}: ${response.statusText}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    // Decode keeping every channel (the browser decoder stops at 8: a 3rd-order IR has 16)
    return decodeAudioAllChannels(this.audioContext, arrayBuffer);
  }

  /** Cached / shared download + decode of one IR. */
  private downloadAndDecodeIR(irMetadata: ImpulseResponseMetadata): Promise<AudioBuffer> {
    return this.irCache.get(irMetadata.id, () => this.fetchAndDecodeIR(irMetadata));
  }

  /**
   * Clear IR cache (called when simulation changes)
   */
  private clearIRCache(): void {
    this.irCache.clear();
    this.appliedIRSwapKey = null;
    console.log('[AudioOrchestrator] IR cache cleared');
  }

  /**
   * Hot-swap source-receiver IR mapping without stopping playback.
   * Only updates the mapping and per-source IRs — no mode switch, no source re-creation,
   * no timeline reset. Used when switching between completed simulations while audio is playing.
   * @param mapping - New source-receiver IR mapping
   * @param simulationMode - Type of simulation (pyroomacoustics, pffdtd)
   * @param activeReceiverId - Receiver to use for IR selection
   */
  async hotSwapSourceReceiverIRMapping(
    mapping: SourceReceiverIRMapping,
    simulationMode: AcousticSimulationMode,
    activeReceiverId?: string,
    simulationSourcePositions?: Record<string, [number, number, number]>,
    simulationSoundToPosKey?: Record<string, string>
  ): Promise<void> {
    this.setIRMapping(mapping);
    this.simulationMode = simulationMode;
    this.activeReceiverId = activeReceiverId || this.activeReceiverId;
    this.simulationSourcePositions = simulationSourcePositions || {};
    this.simulationSoundToPosKey = simulationSoundToPosKey || {};
    this.clearSimulationGlobalIR();

    console.log('[AudioOrchestrator] Hot-swapping IR mapping (no stop):', {
      simulationMode,
      sourceCount: Object.keys(mapping).length,
      activeReceiverId: this.activeReceiverId
    });

    // Prepare every IR of the new mapping while the current ones keep playing, then
    // crossfade them in at once — no mode switch, no source re-creation.
    if (this.activeReceiverId) {
      await this.swapSourceIRs(this.activeReceiverId, { fade: true });
    }
  }

  /**
   * Clear global IR in AmbisonicIRMode when using per-source simulation mapping.
   * Prevents createSource/updateChainIR from overriding per-source filters.
   */
  private clearSimulationGlobalIR(): void {
    this.ambisonicIRMode?.clearGlobalImpulseResponse();
  }

  /**
   * Clear source-receiver IR mapping (exit simulation mode)
   */
  clearSourceReceiverIRMapping(): void {
    this.irSwapAbort?.abort();
    this.irSwapEpoch++;
    this.publishIRSwapState({ phase: 'idle', loaded: 0, total: 0 });
    this.setIRMapping(null);
    this.simulationMode = 'none';
    // activeReceiverId is kept: the listener choice outlives the simulation, so
    // re-activating one (or another) plays the same listener.
    this.simulationSourcePositions = {};
    this.clearIRCache();

    console.log('[AudioOrchestrator] Source-receiver IR mapping cleared');
  }

  /**
   * Get orchestrator status for UI display
   */
  getStatus(): OrchestratorStatus {
    const requiresReceiver = this.currentModeInstance?.requiresReceiverMode() || false;
    const isAmbisonic = [
      AudioMode.ANECHOIC,
      AudioMode.AMBISONIC_IR
    ].includes(this.currentMode);

    // Determine DOF description
    let dofDescription: string;
    if (requiresReceiver && this.isReceiverModeActive) {
      dofDescription = '3 DOF (Rotation only - Receiver active)';
    } else if (requiresReceiver && !this.isReceiverModeActive) {
      dofDescription = '3 DOF (Rotation only - Receiver required)';
    } else {
      dofDescription = '6 DOF (Position + Rotation)';
    }

    // Generate UI notice
    const notices: string[] = [];

    // Receiver warning
    if (requiresReceiver && !this.isReceiverModeActive) {
      if (!this.hasReceiversInScene) {
        notices.push('⚠️ Place a receiver in the scene to use IR mode');
      } else {
        notices.push('💡 Double click on a receiver to enter receiver mode');
      }
    }
    
    // Ambisonic order info
    if (isAmbisonic) {
      const orderNames = { 1: 'FOA (4ch)', 2: 'SOA (9ch)', 3: 'TOA (16ch)' };
      notices.push(`🎵 ${orderNames[this.ambisonicOrder]} ambisonic rendering`);
    }
    
    // Add any other warnings
    this.warnings.forEach(warning => {
      if (!notices.some(n => n.includes(warning))) {
        notices.push(`⚠️ ${warning}`);
      }
    });

    return {
      currentMode: this.currentMode,
      isReceiverModeActive: this.isReceiverModeActive,
      isIRActive: this.irState.isImported && this.irState.isSelected,
      ambisonicOrder: this.ambisonicOrder,
      dofDescription,
      uiNotice: notices.length > 0 ? notices.join(' | ') : null
    };
  }

  /**
   * Load impulse response from file
   * Updates IR state and auto-selects appropriate mode
   */
  async loadImpulseResponse(file: File): Promise<void> {
    if (!this.audioContext) {
      throw new Error('[AudioOrchestrator] Not initialized');
    }

    try {
      console.log('[AudioOrchestrator] Loading IR:', file.name);

      // Extract file metadata for diagnostics
      const metadata = getAudioFileMetadata(file);
      console.log('[AudioOrchestrator] File info:', {
        size: `${metadata.fileSizeMB} MB`,
        type: metadata.mimeType
      });

      // Read file as ArrayBuffer
      const arrayBuffer = await file.arrayBuffer();

      // Decode audio data with fallback strategy
      let audioBuffer: AudioBuffer;
      try {
        audioBuffer = await decodeAudioFile(this.audioContext, arrayBuffer, metadata);

        // Log success with full buffer info
        const bufferInfo = getAudioBufferInfo(audioBuffer, metadata);
        console.log('[AudioOrchestrator] ✅ Decode successful:', formatAudioBufferInfo(bufferInfo));
      } catch (error) {
        const audioError = handleIRLoadFailure(error as Error);
        logAudioError(audioError, 'AudioOrchestrator');
        throw audioError;
      }

      // Validate channel count
      const channels = audioBuffer.numberOfChannels;
      if (!isSupportedChannelCount(channels)) {
        const audioError = handleUnsupportedChannelCount(channels);
        logAudioError(audioError, 'AudioOrchestrator');
        throw audioError;
      }

      // Update IR state
      this.irState = {
        isImported: true,
        isSelected: false, // Not selected yet
        channelCount: channels,
        buffer: audioBuffer,
        filename: file.name
      };

      console.log(`[AudioOrchestrator] IR loaded: ${channels} channels, ${audioBuffer.duration.toFixed(2)}s`);

      // If currently in an IR mode, update the IR buffer immediately
      // This ensures that switching between IRs works correctly
      if (this.currentModeInstance) {
        const orderChanged = await this.updateModeIRBuffer(this.currentModeInstance, audioBuffer);
        // An order change rebuilds the IR graph (killing in-flight voices and
        // recreating every source chain), so re-apply per-source simulation IRs
        // onto the fresh chains and tell playback to re-dispatch. Same-order IR
        // swaps update convolvers in place and are intentionally left alone to
        // avoid an unnecessary restart.
        if (orderChanged) {
          if (this.sourceReceiverIRMapping && this.activeReceiverId && this.simulationMode !== 'none') {
            await this.swapSourceIRs(this.activeReceiverId, { fade: false, force: true });
          }
          this.notifyGraphChanged();
        }
      }

      // Mode will be auto-selected when IR is activated via selectImpulseResponse()
    } catch (error) {
      // Clear IR state on error
      this.irState = {
        isImported: false,
        isSelected: false,
        channelCount: undefined,
        buffer: null,
        filename: undefined
      };
      throw error;
    }
  }

  /**
   * Select/activate the loaded impulse response
   * Triggers mode switch to appropriate IR mode
   */
  async selectImpulseResponse(): Promise<void> {
    if (!this.irState.isImported) {
      throw new Error('[AudioOrchestrator] No IR imported. Load IR first.');
    }

    this.irState.isSelected = true;
    
    // Auto-select appropriate mode based on IR channels
    await this.autoSelectMode();
    
    console.log('[AudioOrchestrator] IR activated');
  }

  /**
   * Deselect impulse response
   * Reverts to Anechoic or user's preferred no-IR mode
   */
  async deselectImpulseResponse(): Promise<void> {
    this.irState.isSelected = false;
    
    // Auto-select appropriate mode (will use no-IR or anechoic)
    await this.autoSelectMode();
    
    console.log('[AudioOrchestrator] IR deactivated');
  }

  /**
   * Clear impulse response
   * Removes IR data and reverts to no-IR mode
   */
  async clearImpulseResponse(): Promise<void> {
    this.irState = {
      isImported: false,
      isSelected: false,
      channelCount: undefined,
      buffer: null,
      filename: undefined
    };
    
    // Auto-select appropriate mode
    await this.autoSelectMode();
    
    console.log('[AudioOrchestrator] IR cleared');
  }

  /**
   * Set user preference for no-IR mode
   */
  setNoIRPreference(mode: 'resonance' | 'anechoic'): void {
    this.noIRPreferences.preferredMode = mode;
    
    // If currently in a no-IR mode, switch to preferred
    if (!this.irState.isImported || !this.irState.isSelected) {
      this.autoSelectMode();
    }
  }

  /**
   * Set receiver mode (for IR-based modes)
   * Locks listener position, allows only head rotation
   * @param isActive Whether receiver mode is active (first-person view)
   * @param receiverId ID of the active receiver (optional)
   * @param hasReceivers Whether any receivers exist in the scene
   */
  setReceiverMode(isActive: boolean, receiverId?: string, hasReceivers?: boolean): void {
    this.isReceiverModeActive = isActive;
    if (hasReceivers !== undefined) {
      this.hasReceiversInScene = hasReceivers;
    }

    console.log(
      `[AudioOrchestrator] Receiver mode ${isActive ? 'activated' : 'deactivated'}` +
      (receiverId ? ` (receiver: ${receiverId})` : '') +
      ` | Receivers in scene: ${this.hasReceiversInScene}`
    );
  }

  /**
   * Set ambisonic order for anechoic and IR modes
   * Updates both the mode and the binaural decoder
   * Checks browser support and adds warnings if needed
   */
  async setAmbisonicOrder(order: AmbisonicOrder): Promise<void> {
    if (!this.audioContext) {
      throw new Error('[AudioOrchestrator] Not initialized');
    }
    this.requestedAmbisonicOrder = order;
    await this.applyAmbisonicOrder(this.resolveOrder(order));
  }

  /**
   * Requested order raised to the send's minimum (while the send is on) and
   * clamped to what the browser supports.
   */
  private resolveOrder(requested: AmbisonicOrder): AmbisonicOrder {
    const floor = this.sendOrderFloor ?? requested;
    return this.clampToSupportedOrder(Math.max(requested, floor) as AmbisonicOrder);
  }

  /**
   * Raise (or release, with null) the minimum encoding order the multichannel
   * send needs. Applies immediately in anechoic mode; other modes pick it up on
   * their next switch to anechoic (IR order comes from the IR, Resonance is TOA).
   */
  private async setSendOrderFloor(floor: AmbisonicOrder | null): Promise<void> {
    if (floor === this.sendOrderFloor) return;
    this.sendOrderFloor = floor;
    if (this.initialized && this.currentMode === AudioMode.ANECHOIC) {
      await this.applyAmbisonicOrder(this.resolveOrder(this.requestedAmbisonicOrder));
    }
  }

  /** Rebuild the decoder (and anechoic mode) at an already-resolved order. */
  private async applyAmbisonicOrder(order: AmbisonicOrder): Promise<void> {
    if (order === this.ambisonicOrder) {
      return;
    }

    console.log(`[AudioOrchestrator] Changing ambisonic order from ${this.ambisonicOrder} to ${order}`);

    // Update binaural decoder
    if (this.binauralDecoder) {
      await this.binauralDecoder.setOrder(order);
    }

    // Recreate current mode with new order (if ambisonic)
    const isAnechoic = this.currentMode === AudioMode.ANECHOIC;
    const isAmbisonicIR = this.currentMode === AudioMode.AMBISONIC_IR;

    if (isAnechoic && this.anechoicMode) {
      // Save old mode
      const oldMode = this.anechoicMode;

      // Create new mode with new order
      this.anechoicMode = new AnechoicMode();
      await this.anechoicMode.initialize(this.audioContext!, order);

      // Reconnect to the rebuilt decoder (input AND output)
      this.wireAnechoicToDecoder(this.anechoicMode);

      // Swap the active instance, rebuild its sources, and let playback re-dispatch
      // onto it while the crossfade ramps it up (same handover as setMode). The new
      // instance owns a fresh masterGain, so restore the persisted master volume and
      // ramp the crossfade to it (ramping to unity would override the fader).
      this.currentModeInstance = this.anechoicMode;
      this.currentModeInstance.setMasterVolume(this.pendingMasterVolume);
      await this.reCreateSourcesInCurrentMode();
      this.notifyGraphChanged();
      await crossfadeModes(oldMode, this.anechoicMode, this.audioContext!, undefined, this.pendingMasterVolume);

      // Cleanup old mode
      oldMode.dispose();
    } else if (isAmbisonicIR && this.ambisonicIRMode) {
      // AmbisonicIRMode order is determined by IR channel count, cannot be changed manually
      const currentOrder = this.ambisonicIRMode.getAmbisonicOrder();
      console.warn(
        `[AudioOrchestrator] Cannot change ambisonic order in AmbisonicIRMode - order is determined by IR channel count (current: ${currentOrder})`
      );

      // Keep the current order from IR
      order = currentOrder;
    }

    this.ambisonicOrder = order;
    console.log(`[AudioOrchestrator] Ambisonic order updated to ${order}`);
  }


  /**
   * Scene listening gain (dB) on the master bus, before the limiter. Ramped so a
   * slider move does not click.
   */
  setListeningGainDb(db: number): void {
    this.listeningGainDb = db;
    if (!this.audioContext || !this.listeningGain) return;
    this.listeningGain.gain.setTargetAtTime(
      dbfsToLinear(db),
      this.audioContext.currentTime,
      AUDIO_CONTROL.LISTENING_GAIN_RAMP_SEC,
    );
  }

  /**
   * Set the IR peak-offset gain applied to all source chains in AmbisonicIRMode.
   * @param offset - Linear peak offset (-1 to +1): 0 = unchanged, +raises peaks toward clip, -lowers toward mute
   */
  setIRGain(offset: number): void {
    this.irGainOffset = offset;
    // While a swap prepares, the new card's gain waits for its own IRs (applied at
    // commit) — applied to the outgoing IRs it could mute them.
    if (this.pendingIRSwap) return;
    this.ambisonicIRMode?.setIRGain(offset);
  }

  /**
   * Replace the set of powered Resonance (ShoeBox) rooms. Applied immediately
   * if the mode exists, otherwise queued until first init.
   */
  setResonanceRooms(specs: ResonanceRoomSpec[]): void {
    this._pendingResonanceRooms = specs;
    if (this.resonanceMode) {
      this.resonanceMode.setRooms(specs);
    }
  }

  /** Pending rooms to apply once ResonanceMode is initialized */
  private _pendingResonanceRooms: ResonanceRoomSpec[] | null = null;

  /** Pending speed of sound to apply once ResonanceMode is initialized */
  private _pendingSpeedOfSound: number = DEFAULT_SPEED_OF_SOUND;

  /** Update speed of sound for Resonance Audio; reinitializes scene if active. */
  async setSpeedOfSound(c: number): Promise<void> {
    this._pendingSpeedOfSound = c;
    if (this.resonanceMode) {
      await this.resonanceMode.setSpeedOfSound(c);
      // A new Resonance scene brings a new ambisonic output node.
      this.ambisonicSend?.refreshTap();
    }
  }

  /**
   * Get the current audio state needed for offline export.
   * Returns mode, source registry, listener state, and IR buffers.
   */
  getExportState(): {
    mode: AudioMode;
    ambisonicOrder: AmbisonicOrder;
    sampleRate: number;
    sourceRegistry: Map<string, { buffer: AudioBuffer; position: Position }>;
    listenerPosition: Position;
    listenerOrientation: Orientation;
    irBuffer: AudioBuffer | null;
    perSourceIRBuffers: Map<string, AudioBuffer>;
    originalIRChannelCount: number;
    rooms: ResonanceExportRoom[];
    speedOfSound: number;
  } {
    // Extract listener state from current mode instance
    let listenerPosition: Position = { x: 0, y: 0, z: 0 } as Position;
    let listenerOrientation: Orientation = { yaw: 0, pitch: 0, roll: 0 };

    if (this.currentModeInstance) {
      const modeAny = this.currentModeInstance as any;
      if (modeAny.listenerPosition) listenerPosition = modeAny.listenerPosition;
      if (modeAny.listenerOrientation) listenerOrientation = modeAny.listenerOrientation;
    }

    // Get processed IR buffers from AmbisonicIRMode
    let irBuffer: AudioBuffer | null = null;
    let perSourceIRBuffers = new Map<string, AudioBuffer>();

    if (this.currentMode === AudioMode.AMBISONIC_IR && this.ambisonicIRMode) {
      irBuffer = this.ambisonicIRMode.getProcessedIRBuffer();
      perSourceIRBuffers = this.ambisonicIRMode.getSourceIRBuffers();
    }

    const rooms = this.resonanceMode ? this.resonanceMode.getExportRooms() : [];
    const speedOfSound = (this.resonanceMode as { speedOfSound?: number } | null)?.speedOfSound ?? 343;

    return {
      mode: this.currentMode,
      ambisonicOrder: this.ambisonicOrder,
      sampleRate: this.audioContext?.sampleRate ?? AUDIO_SAMPLE_RATE,
      sourceRegistry: new Map(this.sourceRegistry),
      listenerPosition,
      listenerOrientation,
      irBuffer,
      perSourceIRBuffers,
      originalIRChannelCount: this.irState.channelCount ?? 0,
      rooms,
      speedOfSound,
    };
  }

  /**
   * Get current warnings
   */
  getWarnings(): string[] {
    return [...this.warnings];
  }

  /**
   * Clear all warnings
   */
  clearWarnings(): void {
    this.warnings = [];
  }

  /**
   * Get IR state
   */
  getIRState(): IRState {
    return { ...this.irState };
  }

  /**
   * Get supported ambisonic orders
   */
  getSupportedOrders(): { foa: boolean; soa: boolean; toa: boolean } {
    return { ...this.browserCapabilities };
  }

  /**
   * Create audio source at given position
   * Routes to current mode implementation
   */
  /** Returns true if a source with the given ID has been registered (buffer loaded). */
  hasSource(sourceId: string): boolean {
    return this.sourceRegistry.has(sourceId);
  }

  createSource(
    sourceId: string,
    audioBuffer: AudioBuffer,
    position: Position
  ): void {
    if (!this.currentModeInstance) {
      throw new Error('[AudioOrchestrator] No mode active');
    }

    // Register source for re-creation on mode switch
    this.sourceRegistry.set(sourceId, { buffer: audioBuffer, position });

    this.currentModeInstance.createSource(sourceId, audioBuffer, position);
    this.currentModeInstance.setSourceGlobal(sourceId, this.globalSources.has(sourceId));
    this.pushSourceDirectivity(sourceId);

    // Apply any pending volume that was set before the source was created
    const pendingVolume = this.pendingVolumes.get(sourceId);
    if (pendingVolume !== undefined) {
      this.currentModeInstance.setSourceVolume(sourceId, pendingVolume);
    }

    // Mute/solo is pushed before buffers finish loading, so apply it on creation.
    if (this.silencedSources.has(sourceId)) {
      this.currentModeInstance.setSourceMute(sourceId, true);
    }

    // If in simulation mode with active receiver, apply source-specific IR immediately
    // (sequenced via resolveSourceIR so creation can never be clobbered by a stale load)
    if (this.sourceReceiverIRMapping && this.activeReceiverId && this.simulationMode !== 'none') {
      const posKey = this.resolveSimSourcePosKey([position.x, position.y, position.z], sourceId);
      this.resolveSourceIR(sourceId, posKey);
    }

    // Let playback start clips it had to skip while this source was still loading.
    for (const listener of this.sourceAddedListeners) {
      try {
        listener(sourceId);
      } catch (error) {
        console.error('[AudioOrchestrator] source-added listener failed:', error);
      }
    }
  }

  /** Subscribe to source creation (a sound finished loading). Returns an unsubscribe function. */
  onSourceAdded(callback: (sourceId: string) => void): () => void {
    this.sourceAddedListeners.add(callback);
    return () => {
      this.sourceAddedListeners.delete(callback);
    };
  }

  /**
   * Re-create all registered sources in the current mode
   * Called after mode switch to ensure sources exist.
   * Awaits per-source simulation IR application so a subsequent playback
   * re-dispatch never starts a voice on a chain whose convolver has no buffer.
   */
  private async reCreateSourcesInCurrentMode(): Promise<void> {
    if (!this.currentModeInstance) return;

    console.log(`[AudioOrchestrator] Re-creating ${this.sourceRegistry.size} sources in new mode`);
    this.recreateRegisteredSources(this.currentModeInstance);

    // If in simulation mode with active receiver, re-apply all source IRs and wait
    // for them so the following re-dispatch has convolved chains ready. Forced: the
    // chains are new even when the mapping and listener are unchanged.
    if (this.sourceReceiverIRMapping && this.activeReceiverId && this.simulationMode !== 'none') {
      console.log('[AudioOrchestrator] Re-applying simulation IRs after mode switch');
      try {
        await this.swapSourceIRs(this.activeReceiverId, { fade: false, force: true });
      } catch (error) {
        console.error('[AudioOrchestrator] Failed to re-apply simulation IRs:', error);
      }
    }
  }

  /** Create every registered source on `mode` with its persisted volume, mute, global flag and directivity. */
  private recreateRegisteredSources(mode: IAudioMode): void {
    for (const [sourceId, { buffer, position }] of this.sourceRegistry) {
      try {
        mode.createSource(sourceId, buffer, position);
        mode.setSourceGlobal(sourceId, this.globalSources.has(sourceId));
        this.pushSourceDirectivity(sourceId);

        // Reapply persisted volume — new mode chains always start at unity gain, so
        // without this the user's per-source fader is silently reset on every switch.
        const volume = this.pendingVolumes.get(sourceId);
        if (volume !== undefined) {
          mode.setSourceVolume(sourceId, volume);
        }

        // Reapply persisted mute state — new mode instances start unmuted by default
        if (this.silencedSources.has(sourceId)) {
          mode.setSourceMute(sourceId, true);
        }
      } catch (error) {
        console.error(`[AudioOrchestrator] ❌ Failed to re-create source ${sourceId}:`, error);
      }
    }
  }

  /**
   * Update source position (when source moves)
   * Routes to current mode implementation
   */
  updateSourcePosition(sourceId: string, position: Position): void {
    const existing = this.sourceRegistry.get(sourceId);
    if (existing) {
      // Check if the source's convolver state no longer matches its current position
      const newPosKey = this.resolveSimSourcePosKey([position.x, position.y, position.z], sourceId);
      this.sourceRegistry.set(sourceId, { ...existing, position });

      // Re-assign simulation IR whenever the last-APPLIED key differs from the
      // current position key. Gating on posKey-change alone is fragile: once a
      // source is dry inside a wet cell, in-cell position nudges all share the wet
      // posKey and would never re-trigger the load. Comparing against the applied
      // key makes every position update self-heal to the correct wet/dry state.
      // The load is sequenced per source so the source's *latest* position always
      // wins — a slow download that resolves after a newer clear/set is dropped.
      if (this.sourceIRAppliedKey.get(sourceId) !== newPosKey && this.sourceReceiverIRMapping && this.activeReceiverId && this.simulationMode !== 'none') {
        this.resolveSourceIR(sourceId, newPosKey);
      }
    }

    if (!this.currentModeInstance) {
      return;
    }

    this.currentModeInstance.updateSourcePosition(sourceId, position);
  }

  /**
   * Resolve a source's current position to the most appropriate simulation posKey.
   *
   * Prefers the quantized grid-cell row when its simulated position is within the match radius. Failing that, it falls back to
   * the nearest ACTUAL simulation source coordinate within SIMULATION_POSITION_MATCH_THRESHOLD.
   * This is what makes simulation IRs sound-agnostic: a newly added sound placed near
   * (not necessarily grid-cell-exact to) a previously simulated source position inherits
   * that source's IR, instead of silently muting.
   *
   * Always returns a posKey (the grid key as a fallback) so downstream mute/apply
   * bookkeeping stays well-defined.
   */
  private resolveSimSourcePosKey(position: [number, number, number], sourceId?: string): string {
    const mapping = this.sourceReceiverIRMapping;
    if (!mapping) return computePositionKey(position);
    // A sound simulated with a directivity owns a `pos_…~d…` row: use it while the sound still sits at its
    // simulated position (other sounds never inherit it). The grid-key row only counts within the match radius
    // of its simulated position; a directional row is inherited by another sound only when it is the sole
    // source nearby (a simulation card is tied to positions in space, not to sounds). See `resolveSimSourceKey`.
    const ownKey = sourceId ? this.simulationSoundToPosKey[sourceId] : undefined;
    return resolveSimSourceKey(position, (posKey) => Boolean(mapping[posKey]), this.simulationSourcePositions, ownKey);
  }

  /**
   * Resolve the per-source simulation IR for a given position key.
   *
   * Bumps a per-source sequence; the async IR download only applies if its sequence
   * is still the latest for that source. This eliminates the race between the
   * synchronous clearSourceImpulseResponse (dry) and the asynchronous
   * downloadAndDecodeIR (wet): whichever position was requested LAST always wins,
   * so a sound that is dragged out quickly then back to its simulation position ends
   * deterministically convolved (not randomly dry).
   */
  private resolveSourceIR(sourceId: string, targetPosKey: string): void {
    const seq = (this.sourceIRSeq.get(sourceId) || 0) + 1;
    this.sourceIRSeq.set(sourceId, seq);

    const receiverId = this.activeReceiverId;
    if (!receiverId) return;
    const irMetadata = this.sourceReceiverIRMapping?.[targetPosKey]?.[receiverId];
    const mode = this.currentModeInstance;

    if (!irMetadata) {
      // No valid simulation IR at this position → mute the source completely rather
      // than playing it dry.
      if (mode && 'muteSourceImpulseResponse' in mode) {
        (mode as any).muteSourceImpulseResponse(sourceId);
        this.sourceIRAppliedKey.set(sourceId, targetPosKey);
      }
      return;
    }

    this.downloadAndDecodeIR(irMetadata)
      .then((irBuffer) => {
        if ((this.sourceIRSeq.get(sourceId) || 0) !== seq) {
          return;
        }
        const liveMode = this.currentModeInstance;
        if (liveMode && 'setSourceImpulseResponse' in liveMode) {
          (liveMode as any).setSourceImpulseResponse(sourceId, irBuffer);
          this.sourceIRAppliedKey.set(sourceId, targetPosKey);
        }
      })
      .catch((err) => console.error(`[AudioOrchestrator] Failed IR update on position change for "${sourceId}":`, err));
  }

  /**
   * Remove audio source
   * Routes to current mode implementation
   */
  removeSource(sourceId: string): void {
    // Remove from registries regardless of mode state
    this.sourceRegistry.delete(sourceId);
    this.pendingVolumes.delete(sourceId);
    this.sourceIRSeq.delete(sourceId);
    this.sourceIRAppliedKey.delete(sourceId);

    if (!this.currentModeInstance) {
      // No mode active — source was only registered, nothing to tear down
      console.warn('[AudioOrchestrator] removeSource: no mode active, skipping', sourceId);
      return;
    }

    this.currentModeInstance.removeSource(sourceId);
  }

  /**
   * Start audio playback for a source
   * Routes to current mode implementation
   * @param sourceId - Source identifier
   * @param loop - Whether to loop the audio
   * @param offset - Start playback from this position in seconds (default: 0)
   */
  playSource(sourceId: string, loop: boolean = false, offset: number = 0, duration?: number, opts?: FadeOptions): void {
    if (!this.currentModeInstance) {
      console.error('[AudioOrchestrator] ❌ playSource failed: No mode active');
      throw new Error('[AudioOrchestrator] No mode active');
    }

    console.log(`[AudioOrchestrator] 🎵 Routing playback to ${this.currentMode} mode`);
    console.log(`  - Source ID: ${sourceId}`);
    console.log(`  - Loop: ${loop}`);
    console.log(`  - Offset: ${offset}s`);
    console.log(`  - Duration: ${duration ?? 'full'}s`);
    console.log(`  - Mode instance:`, this.currentModeInstance.constructor.name);

    this.currentModeInstance.playSource(sourceId, loop, offset, duration, opts);
  }

  /**
   * Stop audio playback for a source
   * Routes to current mode implementation
   */
  stopSource(sourceId: string): void {
    if (!this.currentModeInstance) {
      throw new Error('[AudioOrchestrator] No mode active');
    }

    this.currentModeInstance.stopSource(sourceId);
  }

  /**
   * Stop all audio sources immediately
   * Routes to current mode implementation
   */
  stopAllSources(): void {
    if (!this.currentModeInstance) {
      console.warn('[AudioOrchestrator] No mode active for stopAllSources');
      return;
    }

    console.log('[AudioOrchestrator] Stopping all sources');
    this.currentModeInstance.stopAllSources();
  }

  /**
   * Start an independent playback voice for `sourceId` at an absolute AudioContext
   * time. This is the primitive `Transport` uses for all timeline playback — see
   * IAudioMode.startVoice for why it is distinct from playSource/stopSource.
   */
  startVoice(sourceId: string, when: number, offset: number = 0, duration?: number, opts?: FadeOptions): void {
    if (!this.currentModeInstance) return;
    this.currentModeInstance.startVoice(sourceId, when, offset, duration, opts);
  }

  /** Immediately stop every in-flight voice for one source. */
  stopAllVoicesForSource(sourceId: string): void {
    this.currentModeInstance?.stopAllVoicesForSource(sourceId);
  }

  /** Immediately stop every in-flight voice for every source — the transport's "kill everything" primitive. */
  stopAllVoices(): void {
    this.currentModeInstance?.stopAllVoices();
  }

  /**
   * Smoothed realtime signal level (0..1) for a source, or 0 if unknown.
   * Drives audio-reactive visuals (playing highlight / dark-mode light intensity).
   */
  getSourceLevel(sourceId: string): number {
    return this.currentModeInstance?.getSourceLevel(sourceId) ?? 0;
  }

  /** IDs of sources currently producing sound (in-flight voices or legacy playback). */
  getPlayingSourceIds(): string[] {
    return this.currentModeInstance?.getPlayingSourceIds() ?? [];
  }

  /** Returns the duration (seconds) of the buffer registered for `sourceId`, or undefined if unknown. */
  getSourceBufferDuration(sourceId: string): number | undefined {
    return this.sourceRegistry.get(sourceId)?.buffer.duration;
  }

  /**
   * Update listener position and orientation (called every frame)
   * Routes to current mode implementation
   * Also updates binaural decoder for head rotation
   */
  updateListener(position: Position, orientation: Orientation): void {
    if (!this.currentModeInstance) {
      return;
    }

    // Update mode (for position-based encoding)
    this.currentModeInstance.updateListener(position, orientation);

    // Update binaural decoder (for head rotation)
    this.lastListenerOrientation = orientation;
    if (this.binauralDecoder) {
      this.binauralDecoder.updateOrientation(orientation);
    }
    this.ambisonicSend?.setOrientation(orientation);
  }

  /**
   * Set volume for a specific source (0.0 to 1.0)
   * Routes to current mode implementation
   */
  setSourceVolume(sourceId: string, volume: number): void {
    this.pendingVolumes.set(sourceId, volume);
    if (!this.currentModeInstance) {
      return;
    }

    this.currentModeInstance.setSourceVolume(sourceId, volume);
  }

  /**
   * Replace the whole set of silenced sources (muted or soloed out), computed
   * by computeMuteSolo. Every registered source not in the set is unmuted, so
   * the engine always equals the latest set; sources created later read it in
   * createSource / reCreateSourcesInCurrentMode.
   */
  setSilencedSources(ids: ReadonlySet<string>): void {
    this.silencedSources = new Set(ids);
    if (!this.currentModeInstance) return;
    for (const sourceId of this.sourceRegistry.keys()) {
      this.currentModeInstance.setSourceMute(sourceId, this.silencedSources.has(sourceId));
    }
  }

  /** Whether a source is currently silenced (muted or soloed out). */
  isSourceSilenced(sourceId: string): boolean {
    return this.silencedSources.has(sourceId);
  }

  /**
   * Play a source as a global bed (no direction or distance attenuation, still
   * convolved / through the room) or as a spatial source at its stored position.
   * Persisted so it survives mode switches and applies to sources created later.
   */
  setSourceGlobal(sourceId: string, isGlobal: boolean): void {
    if (isGlobal) this.globalSources.add(sourceId);
    else this.globalSources.delete(sourceId);
    this.currentModeInstance?.setSourceGlobal(sourceId, isGlobal);
  }

  /** Whether a source currently plays as a global (non-spatial) bed. */
  isSourceGlobal(sourceId: string): boolean {
    return this.globalSources.has(sourceId);
  }

  /**
   * Radiation pattern + orientation of a source for the dry modes (undefined = omni).
   * Idempotent: the same pattern twice is a no-op, so the sphere manager may call it
   * on every sync. Measured balloons load asynchronously and apply when ready.
   */
  setSourceDirectivity(sourceId: string, directivity: SoundDirectivity | undefined): void {
    const previous = this.sourceDirectivities.get(sourceId);
    if (directivityKeySuffix(previous) === directivityKeySuffix(directivity)) return;
    if (directivity && directivityKeySuffix(directivity)) this.sourceDirectivities.set(sourceId, directivity);
    else this.sourceDirectivities.delete(sourceId);
    this.pushSourceDirectivity(sourceId);
  }

  /** Resolve the stored pattern of a source and hand it to the current mode (if it applies one). */
  private pushSourceDirectivity(sourceId: string): void {
    const mode = this.currentModeInstance;
    if (!mode?.setSourceDirectivity) return;
    const directivity = this.sourceDirectivities.get(sourceId);
    const seq = (this.directivitySeq.get(sourceId) ?? 0) + 1;
    this.directivitySeq.set(sourceId, seq);
    if (!directivity) {
      mode.setSourceDirectivity(sourceId, null);
      return;
    }
    void resolveRealtimeDirectivity(directivity).then((resolved) => {
      if (this.directivitySeq.get(sourceId) !== seq || this.currentModeInstance !== mode) return;
      mode.setSourceDirectivity?.(sourceId, resolved);
    });
  }

  /**
   * Set master/global volume (0.0 to 1.0)
   * Routes to current mode implementation
   */
  setMasterVolume(volume: number): void {
    // Persist before the mode guard so the value survives a later mode switch.
    this.pendingMasterVolume = volume;
    // The send taps before each mode's masterGain, so it applies master volume itself.
    this.ambisonicSend?.setVolume(volume);

    if (!this.currentModeInstance) {
      return;
    }

    this.currentModeInstance.setMasterVolume(volume);
  }

  /**
   * Stream the active mode's AmbiX bus at `order` ((order+1)² channels) to
   * `target` — an output device (e.g. DVS on macOS) or the local ASIO bridge
   * (DVS on Windows) — instead of binaural, or return to binaural. Resolves with
   * the resulting status (including why enabling failed).
   */
  async setAmbisonicSend(
    enabled: boolean,
    target: AmbisonicSendTarget,
    order: AmbisonicOrder
  ): Promise<AmbisonicSendStatus | null> {
    if (!this.ambisonicSend) return null;
    const status = await this.ambisonicSend.setEnabled(enabled, target, order);
    await this.setSendOrderFloor(status.enabled ? status.order : null);
    return status;
  }

  /** Rotate the sent field with the listener (camera), or keep it world-fixed. */
  setAmbisonicSendRotateWithListener(enabled: boolean): void {
    this.ambisonicSend?.setRotateWithListener(enabled);
  }

  /** Subscribe to send status changes (enabled/disabled/errors). */
  onAmbisonicSendStatus(listener: (status: AmbisonicSendStatus) => void): () => void {
    return this.ambisonicSend?.onStatus(listener) ?? (() => {});
  }

  /** Current master volume (0..1), including values set before the mode existed. */
  getMasterVolume(): number {
    return this.pendingMasterVolume;
  }

  /** Resume a context the browser suspended (autoplay policy). */
  async resumeAudioContext(): Promise<void> {
    if (this.audioContext && this.audioContext.state !== 'running') {
      await this.audioContext.resume();
    }
  }

  /**
   * Master safety limiter's current gain reduction in dB (0 = untouched). It only
   * catches the overs of the summed mix; a sustained reduction means the mix is too
   * hot, so raising a sound's level no longer makes it louder.
   */
  getLimiterReductionDb(): number {
    return this.limiter ? Math.max(0, -this.limiter.reduction) : 0;
  }

  /** Forget the averaged output level (call when playback starts). */
  resetOutputLevel(): void {
    this.outputMeter?.reset();
  }

  /**
   * Snapshot of the final output level and every gain stage that could make it
   * quiet. Call at `LOW_OUTPUT_HINT.POLL_MS` — each call advances the output average.
   * Returns null before initialization.
   */
  getOutputDiagnostics(): OutputDiagnostics | null {
    if (!this.audioContext || !this.outputMeter) return null;

    const mode = this.currentMode;
    const modeAny = this.currentModeInstance as { listenerPosition?: Position } | null;
    const listener = modeAny?.listenerPosition ?? null;
    // AMBISONIC_IR is 3DOF: the receiver is locked, so camera distance is irrelevant.
    const distanceMatters = mode === AudioMode.ANECHOIC || mode === AudioMode.NO_IR_RESONANCE;
    const irMode = mode === AudioMode.AMBISONIC_IR ? this.ambisonicIRMode : null;

    const sources: OutputSourceDiagnostics[] = [];
    for (const id of this.getPlayingSourceIds()) {
      const entry = this.sourceRegistry.get(id);
      if (!entry) continue;
      const { x, y, z } = entry.position;
      sources.push({
        id,
        position: { x, y, z },
        level: this.getSourceLevel(id),
        muted: this.silencedSources.has(id),
        // Global sources have no distance attenuation.
        distance: distanceMatters && listener && !this.globalSources.has(id)
          ? Math.hypot(x - listener.x, y - listener.y, z - listener.z)
          : null,
        ir: irMode?.getSourceIRStatus(id) ?? null,
      });
    }

    return {
      contextState: this.audioContext.state,
      outputDbfs: this.outputMeter.sample(),
      // DynamicsCompressorNode.reduction is ≤ 0 dB; report it as a positive reduction.
      limiterReductionDb: this.getLimiterReductionDb(),
      masterVolume: this.pendingMasterVolume,
      mode,
      sources,
    };
  }

  /**
   * AudioContext health for the performance monitor: state, latencies and the output
   * timestamp (dropout detection), plus the browser's underrun count where reported
   * (`AudioContext.playbackStats`, feature-detected). Null before initialization.
   */
  getContextHealth(): AudioContextHealth | null {
    const ctx = this.audioContext;
    if (!ctx) return null;
    const timestamp = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
    const stats = (ctx as AudioContext & { playbackStats?: { underrunEvents?: number } }).playbackStats;
    return {
      state: ctx.state,
      sampleRate: ctx.sampleRate,
      baseLatency: ctx.baseLatency ?? 0,
      outputLatency: ctx.outputLatency ?? 0,
      contextTime: timestamp?.contextTime ?? 0,
      performanceTime: timestamp?.performanceTime ?? 0,
      underruns: typeof stats?.underrunEvents === 'number' ? stats.underrunEvents : null,
    };
  }

  /**
   * Give every registered source its simulation IR for the current listener in one swap
   * (after a scene reload replaced the sources). Resolves once the IRs are committed;
   * a no-op without an active simulation mapping.
   */
  async refreshSourceIRs(): Promise<void> {
    if (!this.sourceReceiverIRMapping || !this.activeReceiverId || this.simulationMode === 'none') return;
    await this.swapSourceIRs(this.activeReceiverId, { fade: true });
  }

  /** Abandon the IR swap still preparing (its IRs are never committed). */
  cancelIRSwap(): void {
    if (!this.pendingIRSwap) return;
    this.irSwapAbort?.abort();
    this.irSwapEpoch++;
    this.publishIRSwapState({ phase: 'idle', loaded: 0, total: 0 });
    // The card gain deferred for that swap would otherwise never land.
    this.ambisonicIRMode?.setIRGain(this.irGainOffset);
  }

  /** Drop every cached IR that is not playing or being prepared (emergency memory release). */
  releaseIRMemory(): void {
    this.irCache.shrinkToPinned();
  }

  /** Scale the IR cache budget (1 = the RAM-sized default). */
  setIRCacheBudgetScale(scale: number): void {
    this.irCacheBudgetScale = scale;
    this.irCache.setBudgetBytes(this.irCacheBaseBytes * scale);
  }

  /** IR cache budget from Advanced settings (bytes); null = the RAM-sized default. */
  setIRCacheBudget(bytes: number | null): void {
    this.irCacheBaseBytes = bytes ?? defaultIRCacheBudgetBytes();
    this.irCache.setBudgetBytes(this.irCacheBaseBytes * this.irCacheBudgetScale);
  }

  /** Peak concurrent IR swaps since the last read, then reset to the current count. */
  private takeIRRunsPeak(): number {
    const peak = this.irRunsPeak;
    this.irRunsPeak = this.irRunsInFlight;
    return peak;
  }

  /** IR cache, convolver and in-flight IR-run stats (performance monitor). */
  getMemoryStats(): AudioMemoryStats {
    const cache = this.irCache.stats();
    const convolvers = this.ambisonicIRMode?.getConvolverStats() ?? { banks: 0, nodes: 0, filterBytes: 0 };
    return {
      irCacheCount: cache.count,
      irCacheBytes: cache.bytes,
      irCacheBudgetBytes: cache.budgetBytes,
      irDecodes: cache.decodes,
      irRedecodes: cache.redecodes,
      convolverBanks: convolvers.banks,
      convolverNodes: convolvers.nodes,
      convolverFilterBytes: convolvers.filterBytes,
      irRunsInFlight: this.irRunsInFlight,
      irRunsPeak: this.takeIRRunsPeak(),
      irSwaps: this.irSwapCount,
    };
  }

  /**
   * Dispose of all resources
   */
  dispose(): void {
    console.log('[AudioOrchestrator] Disposing');

    this.ambisonicSend?.dispose();
    this.ambisonicSend = null;

    this.outputMeter?.dispose();
    this.outputMeter = null;
    this.listeningGain?.disconnect();
    this.listeningGain = null;

    // Dispose all mode instances
    if (this.anechoicMode) {
      this.anechoicMode.dispose();
      this.anechoicMode = null;
    }
    if (this.resonanceMode) {
      this.resonanceMode.dispose();
      this.resonanceMode = null;
    }
    if (this.ambisonicIRMode) {
      this.ambisonicIRMode.dispose();
      this.ambisonicIRMode = null;
    }

    // Dispose binaural decoder
    if (this.binauralDecoder) {
      this.binauralDecoder.dispose();
      this.binauralDecoder = null;
    }

    this.currentModeInstance = null;
    this.audioContext = null;
    this.initialized = false;

    if (this.unregisterOutputDeviceTarget) {
      this.unregisterOutputDeviceTarget();
      this.unregisterOutputDeviceTarget = null;
    }
  }
}
