/**
 * Ambisonic impulse response convolution with rotation and binaural decoding.
 *
 * SPARTA MultiConv Approach:
 * - Mono source convolved with each IR channel (no pre-encoding)
 * - IR already contains spatial encoding from room measurement
 * - Output is ambisonic stream (FOA, SOA, or TOA)
 *
 * Pipeline:
 * For each source:
 *   1. Dry Mono Source → per-source gains → shared multi-channel convolution bank
 *      - Sources whose filter is the same AudioBuffer share ONE AmbisonicConvolver
 *        (convolution is linear: conv(Σ gᵢxᵢ, h) = Σ conv(gᵢxᵢ, h)), so variants,
 *        copies at one position and a global IR cost one convolver set, not one each
 *      - All-zero IR channels get no ConvolverNode (mono IR stored as FOA = 1 node)
 *   2. Convolution Output → ChannelMerger (sum all sources)
 *   3. Merged Ambisonic → OmnitoneDecoder: rotation (setRotationMatrix3) + HRTF → Stereo Output
 *
 * Characteristics:
 * - 3 DOF: Head rotation only (receiver mode required, position LOCKED)
 * - Multi-channel IR convolution (4/9/16 channels)
 * - Order auto-detected from IR channel count: 4=FOA, 9=SOA, 16=TOA
 * - Direct ambisonic field rotation (no re-encoding)
 * - HRTF-based binaural decoding with head tracking
 * - Physically accurate: IR contains spatial information, rotation applied to ambisonic field
 *
 * Format Specification:
 * - Channel ordering: ACN - FOA: W,Y,Z,X (AmbiX standard)
 * - Normalization: SN3D (Schmidt semi-normalized, AmbiX standard)
 * - Backend outputs AmbiX (ACN + SN3D) from pyroomacoustics directivity capture
 * - Omnitone decoder: uses AmbiX natively (no conversion)
 * - FOA IRs from pyroomacoustics use directivity-based MicrophoneArray (coincident)
 *
 * Implementation:
 * - Uses AmbisonicConvolver (utils/ambisonic-convolver.ts) for multi-channel IR convolution
 * - Uses OmnitoneDecoder for HRTF decoding and real-time head rotation
 * - Supports FOA (4-ch), SOA (9-ch), and TOA (16-ch) ambisonic IRs
 * - Per-source gain chains feeding convolver banks shared per filter buffer
 */

import type { IAudioMode } from '../core/interfaces/IAudioMode';
import type { Position, Orientation, AmbisonicOrder, AmbisonicSendTap, SourceIRStatus } from '@/types/audio';
import type { FadeOptions } from '../utils/fade-envelope';
import { applyFadeInOut } from '../utils/fade-envelope';
import type { IBinauralDecoder } from '../core/interfaces/IBinauralDecoder';
import { AudioMode } from '@/types/audio';
import { OmnitoneDecoder } from '../decoders/OmnitoneDecoder';
import { SourceLevelMeter } from '../utils/source-level';
import { AmbisonicConvolver } from '../utils/ambisonic-convolver';
import { omniLevelGain, toOmniFilter } from '../utils/global-source';
import { AMBISONIC, AUDIO_CONTROL, MEMORY_UNITS, IMPULSE_RESPONSE, IR_SWAP } from '@/utils/constants';
import { linearToDbfs } from '@/utils/utils';

/**
 * One convolver set shared by every source chain whose filter is the same
 * AudioBuffer (and the same global/spatial rendering). Disposed with its last user.
 */
interface ConvolverBank {
  convolver: AmbisonicConvolver;
  filter: AudioBuffer;
  isGlobal: boolean;
  users: number;
  /** Pending disposal after the last user left (lets the reverb tail ring out). */
  releaseTimer: ReturnType<typeof setTimeout> | null;
}

/** One source's IR for commitSourceIRs: a decoded IR, or null to mute (no IR at its position). */
export interface SourceIRCommit {
  sourceId: string;
  ir: AudioBuffer | null;
}

/**
 * Per-source audio chain for ambisonic IR convolution
 */
interface SourceChain {
  sourceId: string;
  audioBuffer: AudioBuffer;
  bufferSource: AudioBufferSourceNode | null;

  // Volume and mute control
  gainNode: GainNode;
  muteGainNode: GainNode;
  irGainNode: GainNode;

  // Realtime level probe (side tap on gainNode) for audio-reactive visuals
  levelMeter: SourceLevelMeter;

  // Shared convolver set for this chain's filter (null until a filter is loaded)
  bank: ConvolverBank | null;
  // Per-chain send into the bank (irGainNode → link → bank). Ramped on an IR swap so
  // the old bank's input fades out (its tail rings on) while the new one fades in.
  link: GainNode | null;
  filterBuffer: AudioBuffer | null; // Filter last loaded into the bank, before any omni conversion
  sourceIRBuffer: AudioBuffer | null; // Per-source IR buffer (for simulation mode)
  sourceIRPeak: number; // Peak amplitude of the IR fed to the convolver (0 = no IR / identity)
  sourceIRL2: number; // W-channel L2 norm of that IR = broadband convolution gain (0 = no IR)
  irSilenced: boolean; // True while a zero-IR mutes the source (no IR for its position)

  // Source state
  position: Position;
  isPlaying: boolean;
  isMuted: boolean;
}

export class AmbisonicIRMode implements IAudioMode {
  private audioContext: AudioContext | null = null;
  private enabled: boolean = false;
  private irBuffer: AudioBuffer | null = null;
  
  // Ambisonic configuration (auto-detected from IR)
  private ambisonicOrder: AmbisonicOrder = 1; // FOA=1, SOA=2, TOA=3
  private numAmbisonicChannels: number = 4; // 4, 9, or 16
  
  // Binaural decoder (includes rotation via Omnitone renderer)
  private binauralDecoder: IBinauralDecoder | null = null;
  
  // Pipeline initialization counter (for race condition handling)
  private pipelineInitCounter: number = 0;

  // Master output gain (user-facing volume control only)
  private masterGain: GainNode | null = null;

  // Pre-decoder ambisonic bus (ACN/SN3D). Every convolver connects here once;
  // only the bus is rewired when the decoder is rebuilt. Also the send tap.
  private irMixBus: GainNode | null = null;

  // Per-source chains
  private sourceChains: Map<string, SourceChain> = new Map();

  // Convolver banks shared per filter buffer: spatial (full IR) and omni (global sources)
  private spatialBanks: Map<AudioBuffer, ConvolverBank> = new Map();
  private omniBanks: Map<AudioBuffer, ConvolverBank> = new Map();

  // Identity / silent IRs reused per channel count, so cleared or muted sources
  // share one bank instead of each loading a fresh buffer.
  private constantIRs: Map<string, AudioBuffer> = new Map();

  // Raw per-source IR → FOA-converted + resampled buffer. Sources given the same
  // decoded IR (the orchestrator caches them by IR id) then get the same filter
  // buffer and share a bank.
  private processedSourceIRs: WeakMap<AudioBuffer, AudioBuffer> = new WeakMap();

  // Sources rendered as global: convolved with the IR's omni (W) channel only.
  // Kept apart from the chains so it survives order rebuilds (ensureOrder /
  // setImpulseResponse recreate every chain) and can precede createSource.
  private globalSourceIds: Set<string> = new Set();

  /** Independent, transient playback voices per source (see startVoice/IAudioMode). */
  private voices: Map<string, Set<AudioBufferSourceNode>> = new Map();
  
  // Receiver mode lock (position fixed, only rotation allowed)
  private receiverPosition: Position | null = null;

  // Current IR gain as a linear peak-offset (-1..1), applied per source chain
  private currentIRGainOffset: number = 0;

  /**
   * Initialize ambisonic IR mode
   */
  async initialize(audioContext: AudioContext): Promise<void> {
    this.audioContext = audioContext;

    // Create master gain
    this.masterGain = audioContext.createGain();
    this.masterGain.gain.value = 1.0;
    this.masterGain.connect(audioContext.destination);

    // Discrete multichannel bus summing all convolver outputs (channelCount set per order)
    this.irMixBus = audioContext.createGain();
    this.irMixBus.channelCountMode = 'explicit';
    this.irMixBus.channelInterpretation = 'discrete';

    // Initialize pipeline (even without IR buffer for simulation mode)
    await this.initializePipeline();

    console.log('[AmbisonicIRMode] Initialized');
  }

  /**
   * Set ambisonic impulse response buffer
   * Auto-detects order from channel count: (order + 1)^2 = channels
   */
  async setImpulseResponse(irBuffer: AudioBuffer): Promise<void> {
    if (!this.audioContext) {
      throw new Error('[AmbisonicIRMode] Cannot set IR - not initialized');
    }

    const channels = irBuffer.numberOfChannels;
    const previousOrder = this.ambisonicOrder;

    // Detect order from channel count
    // Mono (1ch) and Stereo (2ch) use FOA order with conversion
    let order: AmbisonicOrder;
    if (channels === 1 || channels === 2) {
      order = 1; // Mono/Stereo IR - convert to FOA
    } else if (channels === 4) {
      order = 1; // FOA
    } else if (channels === 9) {
      order = 2; // SOA
    } else if (channels === 16) {
      order = 3; // TOA
    } else {
      throw new Error(
        `[AmbisonicIRMode] Unsupported channel count: ${channels}. Expected 1 (Mono), 2 (Stereo), 4 (FOA), 9 (SOA), or 16 (TOA).`
      );
    }

    // Convert mono/stereo IR to FOA format BEFORE processing
    // This ensures processImpulseResponse treats it as ambisonic (preserves gain balance)
    let bufferToProcess = irBuffer;
    if (channels === 1) {
      bufferToProcess = this.convertMonoToFOA(irBuffer);
      console.log(`[AmbisonicIRMode] Converted mono IR to FOA (W channel only)`);
    } else if (channels === 2) {
      bufferToProcess = this.convertStereoToFOA(irBuffer);
      console.log(`[AmbisonicIRMode] Converted stereo IR to FOA (L/R at ±30°)`);
    }

    // Resample IR to match AudioContext sample rate if needed (no gain manipulation)
    const processedBuffer = this.resampleIfNeeded(bufferToProcess);

    // Check if order changed - need to recreate convolvers
    const orderChanged = previousOrder !== order;

    // Store IR and configuration
    this.irBuffer = processedBuffer;
    this.ambisonicOrder = order;
    this.numAmbisonicChannels = processedBuffer.numberOfChannels;

    console.log(`[AmbisonicIRMode] IR buffer set (order ${order}, ${channels}ch → ${processedBuffer.numberOfChannels}ch, ${processedBuffer.sampleRate}Hz, ${processedBuffer.length} samples)`);

    // Initialize pipeline with detected order
    await this.initializePipeline();

    if (orderChanged && this.sourceChains.size > 0) {
      // Order changed - must recreate source chains (convolvers are order-specific).
      // Use the persistent `audioBuffer` (always present), NOT `bufferSource?.buffer`:
      // timeline playback runs through transient `voices`, so `bufferSource` is null for
      // every source and the old code silently dropped all chains — which then made a
      // subsequent per-source (simulation) IR update fail with "source not found".
      console.log(`[AmbisonicIRMode] Order changed from ${previousOrder} to ${order}, recreating ${this.sourceChains.size} source chains`);
      const existingSources = Array.from(this.sourceChains.entries()).map(([id, chain]) => ({
        id,
        buffer: chain.audioBuffer,
        position: chain.position,
        isPlaying: chain.isPlaying,
        volume: chain.gainNode.gain.value,
        isMuted: chain.muteGainNode.gain.value === 0,
      }));

      // Remove old chains
      existingSources.forEach(({ id }) => this.removeSource(id));

      // Recreate with new order, restoring volume + mute state
      existingSources.forEach(({ id, buffer, position, volume, isMuted }) => {
        this.createSource(id, buffer, position);
        const chain = this.sourceChains.get(id);
        if (chain) {
          chain.gainNode.gain.value = volume;
          chain.muteGainNode.gain.value = isMuted ? 0 : 1;
        }
      });
    } else {
      // Same order - update IR buffers. Convolvers stay on irMixBus, which
      // initializePipeline already rewired to the new decoder.
      this.sourceChains.forEach((chain) => {
        this.updateChainIR(chain);
      });
      
      console.log(`[AmbisonicIRMode] Updated IR on ${this.sourceChains.size} sources`);
    }
  }

  /**
   * Clear the global IR buffer when using per-source (simulation) IR assignment.
   * Per-source filters set via setSourceImpulseResponse are preserved.
   */
  clearGlobalImpulseResponse(): void {
    this.irBuffer = null;
    console.log('[AmbisonicIRMode] Global IR cleared (per-source mode active)');
  }

  /**
   * Initialize the ambisonic processing pipeline
   */
  private async initializePipeline(): Promise<void> {
    if (!this.audioContext) {
      return;
    }

    // Increment counter to track this initialization (for race condition handling)
    const initId = ++this.pipelineInitCounter;

    // Cleanup old pipeline — disconnect graph before dispose to avoid orphaned nodes
    if (this.binauralDecoder) {
      const oldDecoder = this.binauralDecoder;
      let oldInput: AudioNode | null = null;
      let oldOutput: AudioNode | null = null;
      try {
        oldInput = oldDecoder.getInputNode();
        oldOutput = oldDecoder.getOutputNode();
      } catch {
        // Decoder may be partially initialized
      }

      // Only drop the bus → old decoder link: a blanket disconnect() would also cut
      // the multichannel send tapping this bus. (No input = never connected.)
      if (this.irMixBus && oldInput) {
        try {
          this.irMixBus.disconnect(oldInput);
        } catch {
          // Already disconnected
        }
      }

      if (oldOutput && this.masterGain) {
        try {
          oldOutput.disconnect(this.masterGain);
        } catch {
          try {
            oldOutput.disconnect();
          } catch {
            // Already disconnected
          }
        }
      }

      oldDecoder.dispose();
      this.binauralDecoder = null;
    }
    // Create Omnitone decoder (FOARenderer for FOA, HOARenderer for SOA/TOA)
    this.binauralDecoder = new OmnitoneDecoder();
    await this.binauralDecoder.initialize(this.audioContext, this.ambisonicOrder);

    // Enable rotation: IR has fixed spatial encoding, rotate field for head tracking
    this.binauralDecoder.setRotationEnabled(true);

    // Check if this initialization is still current (another call may have started)
    if (initId !== this.pipelineInitCounter) {
      console.warn('[AmbisonicIRMode] Pipeline initialization superseded, aborting');
      return;
    }

    // Size the mix bus for the current order and feed it to the new decoder
    if (this.irMixBus) {
      this.irMixBus.channelCount = this.numAmbisonicChannels;
      this.irMixBus.connect(this.binauralDecoder.getInputNode());
    }

    // Connect pipeline: Convolvers → MixBus → Decoder → Master Gain → Destination
    this.binauralDecoder.getOutputNode().connect(this.masterGain!);

    console.log(`[AmbisonicIRMode] Pipeline: Convolver(s) → MixBus → BinDecoder (rotation) → MasterGain → Destination`);
  }

  /**
   * Get current ambisonic order
   */
  getAmbisonicOrder(): AmbisonicOrder {
    return this.ambisonicOrder;
  }

  /**
   * Get the processed global IR buffer (for offline export).
   * Returns the buffer after mono/stereo→FOA conversion and gain processing.
   */
  getProcessedIRBuffer(): AudioBuffer | null {
    return this.irBuffer;
  }

  /**
   * Get all per-source processed IR buffers (for offline export in simulation mode).
   * Returns a Map of sourceId → processed IR buffer.
   */
  getSourceIRBuffers(): Map<string, AudioBuffer> {
    const result = new Map<string, AudioBuffer>();
    this.sourceChains.forEach((chain, sourceId) => {
      if (chain.sourceIRBuffer) {
        result.set(sourceId, chain.sourceIRBuffer);
      }
    });
    return result;
  }

  /**
   * Resample an AudioBuffer to match the AudioContext sample rate if needed.
   * No gain manipulation — preserves the IR data exactly.
   */
  private resampleIfNeeded(buffer: AudioBuffer): AudioBuffer {
    if (!this.audioContext || buffer.sampleRate === this.audioContext.sampleRate) {
      return buffer;
    }

    const targetRate = this.audioContext.sampleRate;
    const ratio = buffer.sampleRate / targetRate;
    const outputLength = Math.floor(buffer.length / ratio);
    const resampled = this.audioContext.createBuffer(
      buffer.numberOfChannels,
      outputLength,
      targetRate
    );

    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const input = buffer.getChannelData(ch);
      const output = resampled.getChannelData(ch);
      for (let i = 0; i < outputLength; i++) {
        const srcIdx = i * ratio;
        const idx0 = Math.floor(srcIdx);
        const idx1 = Math.min(idx0 + 1, input.length - 1);
        const frac = srcIdx - idx0;
        output[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
      }
    }

    console.log(`[AmbisonicIRMode] Resampled IR: ${buffer.sampleRate}Hz → ${targetRate}Hz`);
    return resampled;
  }

  /**
   * Get IR buffer in the normalization expected by the decoder.
   * Backend outputs AmbiX (ACN + SN3D) and Omnitone decodes SN3D natively, so
   * no conversion is needed. The IR stays in the standard +Y=Left convention.
   */
  private getConvolverIR(sn3dBuffer: AudioBuffer): AudioBuffer {
    return sn3dBuffer; // Omnitone uses SN3D natively, no conversion needed
  }

  /**
   * Create a new audio source (its IR is attached through loadFilter)
   */
  createSource(sourceId: string, audioBuffer: AudioBuffer, position: Position): void {
    if (!this.audioContext) {
      console.error('[AmbisonicIRMode] Cannot create source - not initialized');
      return;
    }

    // Remove existing chain if any
    if (this.sourceChains.has(sourceId)) {
      this.removeSource(sourceId);
    }

    // Create volume and mute gain nodes
    const gainNode = this.audioContext.createGain();
    gainNode.gain.value = 1.0; // Unity gain for physically accurate convolution

    const muteGainNode = this.audioContext.createGain();
    muteGainNode.gain.value = 1.0; // Unmuted by default

    const irGainNode = this.audioContext.createGain();
    const initialIRPeak = this.irBuffer ? this.computePeak(this.irBuffer) : 0;
    irGainNode.gain.value = this.computeIRGainValue(initialIRPeak);

    // Realtime level probe — a side tap on gainNode, never inline: an inline
    // analyser keeps every convolver after it rendering while the source is silent.
    const levelMeter = new SourceLevelMeter(this.audioContext);

    // Connect: GainNode → MuteGain → IRGain → (shared bank, see loadFilter)
    gainNode.connect(muteGainNode);
    levelMeter.tap(gainNode);
    muteGainNode.connect(irGainNode);

    const chain: SourceChain = {
      sourceId,
      audioBuffer,
      bufferSource: null,
      gainNode,
      muteGainNode,
      irGainNode,
      levelMeter,
      bank: null,
      link: null,
      filterBuffer: null,
      sourceIRBuffer: null, // No per-source IR yet (will be set in simulation mode)
      sourceIRPeak: initialIRPeak,
      sourceIRL2: this.irBuffer ? this.computeL2(this.irBuffer) : 0,
      irSilenced: false,
      position,
      isPlaying: false,
      isMuted: false
    };

    // Set IR buffer if available (global IR mode)
    // In simulation mode, IR will be set per-source via setSourceImpulseResponse()
    if (this.irBuffer) {
      this.loadFilter(chain, this.getConvolverIR(this.irBuffer));
    }

    this.sourceChains.set(sourceId, chain);

    console.log(`[AmbisonicIRMode] Created source "${sourceId}" (order ${this.ambisonicOrder}, ${this.numAmbisonicChannels} channels, ${this.spatialBanks.size + this.omniBanks.size} convolver banks)`);
  }

  /**
   * Convert mono IR to FOA (4-channel) format with signal in W channel only
   */
  private convertMonoToFOA(monoBuffer: AudioBuffer): AudioBuffer {
    const foaBuffer = this.audioContext!.createBuffer(
      4, // FOA = 4 channels (W, X, Y, Z)
      monoBuffer.length,
      monoBuffer.sampleRate
    );

    // Copy mono signal to W channel (omnidirectional)
    const monoData = monoBuffer.getChannelData(0);
    const wData = foaBuffer.getChannelData(0);
    wData.set(monoData);

    // X, Y, Z channels remain zeros (no directional encoding)
    // This represents an omnidirectional room response

    return foaBuffer;
  }

  /**
   * Convert stereo IR to FOA (4-channel) format
   * Encodes L/R channels as plane waves at ±30° azimuth (standard stereo speaker layout)
   * in ACN/SN3D (AmbiX): channel order W, Y, Z, X.
   */
  private convertStereoToFOA(stereoBuffer: AudioBuffer): AudioBuffer {
    const foaBuffer = this.audioContext!.createBuffer(
      AMBISONIC.CHANNELS.FOA, // ACN order: W, Y, Z, X
      stereoBuffer.length,
      stereoBuffer.sampleRate
    );

    const leftData = stereoBuffer.getChannelData(0);
    const rightData = stereoBuffer.getChannelData(1);

    const wData = foaBuffer.getChannelData(0); // ACN 0: W
    const yData = foaBuffer.getChannelData(1); // ACN 1: Y (left/right)
    // ACN 2: Z (up/down) remains zeros for horizontal stereo
    const xData = foaBuffer.getChannelData(3); // ACN 3: X (front/back)

    // Left speaker at +30° (azimuth = π/6, positive = left), right at -30°
    const azLeft = Math.PI / 6;
    const azRight = -Math.PI / 6;

    // SN3D horizontal plane wave: W = 1, Y = sin(az), X = cos(az)
    const xLeft = Math.cos(azLeft);
    const yLeft = Math.sin(azLeft);
    const xRight = Math.cos(azRight);
    const yRight = Math.sin(azRight);

    for (let i = 0; i < stereoBuffer.length; i++) {
      const L = leftData[i];
      const R = rightData[i];

      // Sum contributions from both channels
      wData[i] = L + R;
      yData[i] = yLeft * L + yRight * R;
      xData[i] = xLeft * L + xRight * R;
    }

    return foaBuffer;
  }

  /**
   * Clear per-source impulse response, replacing it with a Dirac impulse (identity filter).
   * This makes the convolver pass audio through unchanged — effectively dry playback.
   */
  async clearSourceImpulseResponse(sourceId: string): Promise<void> {
    const chain = this.sourceChains.get(sourceId);
    if (!chain) {
      console.warn(`[AmbisonicIRMode] Source "${sourceId}" not found for IR clear`);
      return;
    }

    if (!this.audioContext) return;

    // Dirac impulse on every channel (identity filter — passes audio through unchanged)
    this.loadFilter(chain, this.getConstantIR('identity'));
    chain.sourceIRBuffer = null;
    chain.sourceIRPeak = 0;
    chain.sourceIRL2 = 0;
    chain.irSilenced = false;
    this.applyIRGain(chain);

    console.log(`[AmbisonicIRMode] 🧹 Cleared IR for source "${sourceId}" — dry playback`);
  }

  /**
   * Mute a per-source impulse response by applying an all-zero buffer.
   * The convolver then outputs silence, so a source sitting outside its simulation
   * position is fully muted (instead of played dry). Reverted automatically when a
   * real IR is applied via setSourceImpulseResponse, or when clearSourceImpulseResponse
   * restores the identity filter.
   */
  async muteSourceImpulseResponse(sourceId: string): Promise<void> {
    const chain = this.sourceChains.get(sourceId);
    if (!chain) {
      console.warn(`[AmbisonicIRMode] Source "${sourceId}" not found for IR mute`);
      return;
    }

    if (!this.audioContext) return;

    // All-zero filter → silence (its bank holds no ConvolverNode at all).
    this.applySourceMute(chain, 0);

    console.log(`[AmbisonicIRMode] 🔇 Muted source "${sourceId}" (zero-IR) — out of simulation position`);
  }

  /**
   * Set impulse response for a specific source (simulation mode)
   * Allows per-source IR assignment for source-receiver pair workflows
   */
  async setSourceImpulseResponse(sourceId: string, irBuffer: AudioBuffer): Promise<void> {
    if (!this.audioContext) {
      console.error('[AmbisonicIRMode] Cannot set source IR - not initialized');
      return;
    }

    // Validate channel count (1/2 for Mono/Stereo, 4/9/16 for FOA/SOA/TOA)
    const channels = irBuffer.numberOfChannels;
    if (![1, 2, 4, 9, 16].includes(channels)) {
      console.error(`[AmbisonicIRMode] Expected mono/stereo/ambisonic IR (1/2/4/9/16 channels) for source "${sourceId}", got ${channels} channels`);
      return;
    }

    // Mono/stereo → FOA, then resample (no gain manipulation). Memoized per raw IR
    // so every source given the same IR shares one filter buffer, hence one bank.
    const processedBuffer = this.processSourceIR(irBuffer);

    // The per-source IR dictates the ambisonic order. If it differs from the
    // currently active order (e.g. an imported global IR left SOA/TOA active and
    // this is a FOA simulation IR), rebuild the convolvers/decoder at the correct
    // order first — otherwise `convolver.updateFilters` reads out of range and the
    // convolution silently breaks.
    const order: AmbisonicOrder =
      processedBuffer.numberOfChannels === 9 ? 2 :
      processedBuffer.numberOfChannels === 16 ? 3 : 1;
    await this.ensureOrder(order);

    const chain = this.sourceChains.get(sourceId);
    if (!chain) {
      console.warn(`[AmbisonicIRMode] Source "${sourceId}" not found for IR update`);
      return;
    }

    this.applySourceIR(chain, processedBuffer, 0);

    console.log(`[AmbisonicIRMode] ✅ Updated IR for source "${sourceId}" (${channels}ch → ${processedBuffer.numberOfChannels}ch, ${processedBuffer.length} samples @ ${processedBuffer.sampleRate}Hz, ${chain.bank?.convolver.activeChannels ?? 0} convolvers shared by ${chain.bank?.users ?? 0} sources)`);
  }

  /**
   * Load a processed per-source IR into a chain. With fadeS > 0 the old bank's send
   * fades out (its tail keeps ringing) while the new one fades in, and the IR gain
   * stage glides to its new value over the same time.
   */
  private applySourceIR(chain: SourceChain, processedBuffer: AudioBuffer, fadeS: number): void {
    this.loadFilter(chain, this.getConvolverIR(processedBuffer), fadeS);
    chain.sourceIRBuffer = processedBuffer;
    chain.sourceIRPeak = this.computePeak(processedBuffer);
    chain.sourceIRL2 = this.computeL2(processedBuffer);
    chain.irSilenced = false;

    // The current IR gain offset, so the rendered peak matches the preview.
    this.setParam(chain.irGainNode.gain, this.computeIRGainValue(chain.sourceIRPeak), fadeS);
  }

  /** Zero-IR mute of a chain (see muteSourceImpulseResponse), optionally crossfaded. */
  private applySourceMute(chain: SourceChain, fadeS: number): void {
    this.loadFilter(chain, this.getConstantIR('silent'), fadeS);
    chain.sourceIRBuffer = null;
    chain.sourceIRPeak = 0;
    chain.sourceIRL2 = 0;
    chain.irSilenced = true;
    this.setParam(chain.irGainNode.gain, this.computeIRGainValue(0), fadeS);
  }

  /** Set an AudioParam now, or glide to it linearly over fadeS seconds. */
  private setParam(param: AudioParam, value: number, fadeS: number): void {
    if (!this.audioContext) return;
    const now = this.audioContext.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    if (fadeS > 0) param.linearRampToValueAtTime(value, now + fadeS);
    else param.setValueAtTime(value, now);
  }

  /** Ambisonic order a set of per-source IRs needs (mono/stereo IRs render as FOA). */
  static orderForIRs(irs: Iterable<AudioBuffer>): AmbisonicOrder | null {
    let order: AmbisonicOrder | null = null;
    for (const ir of irs) {
      const channels = ir.numberOfChannels;
      const o: AmbisonicOrder =
        channels === AMBISONIC.CHANNELS.SOA ? 2 : channels === AMBISONIC.CHANNELS.TOA ? 3 : 1;
      if (order === null || o > order) order = o;
    }
    return order;
  }

  /** Rebuild this (source-free) instance's pipeline at `order` before sources are created. */
  async prepareOrder(order: AmbisonicOrder): Promise<void> {
    await this.ensureOrder(order);
  }

  /**
   * Apply a whole simulation / listener switch at once. Every IR must already be
   * decoded and match the current order (the orchestrator swaps to a fresh instance
   * when the order changes). With fadeS > 0 each source crossfades from its old IR
   * to the new one: sound never stops and old reverb tails decay naturally.
   */
  commitSourceIRs(entries: SourceIRCommit[], fadeS: number): void {
    if (!this.audioContext) return;
    for (const { sourceId, ir } of entries) {
      const chain = this.sourceChains.get(sourceId);
      if (!chain) continue;
      if (ir === null) {
        if (!chain.irSilenced) this.applySourceMute(chain, fadeS);
        continue;
      }
      const processed = this.processSourceIR(ir);
      if (processed.numberOfChannels !== this.numAmbisonicChannels) {
        console.warn(`[AmbisonicIRMode] commitSourceIRs: "${sourceId}" IR has ${processed.numberOfChannels}ch, pipeline ${this.numAmbisonicChannels}ch — skipped`);
        continue;
      }
      this.applySourceIR(chain, processed, fadeS);
    }
  }

  /** Mono/stereo IR → FOA, resampled to the context rate; cached per raw buffer. */
  private processSourceIR(irBuffer: AudioBuffer): AudioBuffer {
    const cached = this.processedSourceIRs.get(irBuffer);
    if (cached) return cached;

    let buffer = irBuffer;
    if (irBuffer.numberOfChannels === 1) {
      buffer = this.convertMonoToFOA(irBuffer);
    } else if (irBuffer.numberOfChannels === 2) {
      buffer = this.convertStereoToFOA(irBuffer);
    }
    const processed = this.resampleIfNeeded(buffer);
    this.processedSourceIRs.set(irBuffer, processed);
    return processed;
  }

  /** Shared 2-sample identity (Dirac) or all-zero filter at the current channel count. */
  private getConstantIR(kind: 'identity' | 'silent'): AudioBuffer {
    const numChannels = this.numAmbisonicChannels;
    const key = `${kind}:${numChannels}`;
    const cached = this.constantIRs.get(key);
    if (cached) return cached;

    const buffer = this.audioContext!.createBuffer(numChannels, 2, this.audioContext!.sampleRate);
    if (kind === 'identity') {
      for (let ch = 0; ch < numChannels; ch++) buffer.getChannelData(ch)[0] = 1.0;
    }
    this.constantIRs.set(key, buffer);
    return buffer;
  }

  /**
   * Rebuild the pipeline and every source chain at a new ambisonic order.
   * Used when a per-source IR changes order. Chains are recreated from their
   * persistent `audioBuffer` (never `bufferSource`, which is null during
   * timeline/voice playback). No-op when the order is unchanged.
   */
  private async ensureOrder(order: AmbisonicOrder): Promise<void> {
    if (order === this.ambisonicOrder) return;

    console.log(`[AmbisonicIRMode] Per-source order change ${this.ambisonicOrder} → ${order}; rebuilding pipeline + source chains`);
    const existing = Array.from(this.sourceChains.entries()).map(([id, chain]) => ({
      id,
      buffer: chain.audioBuffer,
      position: chain.position,
      volume: chain.gainNode.gain.value,
      isMuted: chain.muteGainNode.gain.value === 0,
    }));

    this.ambisonicOrder = order;
    this.numAmbisonicChannels = Math.pow(order + 1, 2);

    await this.initializePipeline();

    existing.forEach(({ id }) => this.removeSource(id));
    existing.forEach(({ id, buffer, position, volume, isMuted }) => {
      this.createSource(id, buffer, position);
      const chain = this.sourceChains.get(id);
      if (chain) {
        chain.gainNode.gain.value = volume;
        chain.muteGainNode.gain.value = isMuted ? 0 : 1;
      }
    });
  }


  /**
   * Route a chain through the convolver bank for `filter`. Global chains get its
   * omni version (W only at unit energy times the omni gain: room tone plays at its
   * level in the room for every listener); the original is kept in `filterBuffer`
   * so a later global toggle can reload it either way. Peak/L2 are
   * always measured on the original IR, so every gain stage matches the spatial render.
   *
   * Chains whose filter is the same AudioBuffer share one bank — their irGain
   * outputs sum at its input, which equals summing separate convolutions.
   */
  private loadFilter(chain: SourceChain, filter: AudioBuffer, fadeS: number = 0): void {
    chain.filterBuffer = filter;
    if (!this.audioContext || !this.irMixBus) return;

    const isGlobal = this.globalSourceIds.has(chain.sourceId);
    const banks = isGlobal ? this.omniBanks : this.spatialBanks;
    let bank = banks.get(filter);
    if (bank && bank === chain.bank) return;

    if (!bank) {
      const convolver = new AmbisonicConvolver(this.audioContext, this.ambisonicOrder);
      convolver.updateFilters(isGlobal ? toOmniFilter(this.audioContext, filter) : filter);
      convolver.out.connect(this.irMixBus);
      bank = { convolver, filter, isGlobal, users: 0, releaseTimer: null };
      banks.set(filter, bank);
    }
    // A bank still ringing out its tail is reused instead of disposed.
    if (bank.releaseTimer !== null) {
      clearTimeout(bank.releaseTimer);
      bank.releaseTimer = null;
    }
    bank.users++;

    const fade = chain.bank ? fadeS : 0; // nothing to fade from on a first load
    const link = this.audioContext.createGain();
    link.gain.value = fade > 0 ? 0 : 1;
    if (fade > 0) this.setParam(link.gain, 1, fade);
    chain.irGainNode.connect(link);
    link.connect(bank.convolver.in);

    const oldBank = chain.bank;
    const oldLink = chain.link;
    chain.bank = bank;
    chain.link = link;
    this.releaseLink(oldBank, oldLink, fade);
  }

  /** Detach a chain from its bank; the last user disposes the bank's convolvers. */
  private releaseBank(chain: SourceChain): void {
    this.releaseLink(chain.bank, chain.link, 0);
    chain.bank = null;
    chain.link = null;
  }

  /**
   * Drop one chain→bank send. On a hard switch (fadeS 0) it is cut and an unused
   * bank disposed at once. When faded, the send ramps to 0 and an unused bank is
   * disposed only after its tail (≤ IR_SWAP.TAIL_RELEASE_MAX_MS), so the old
   * reverb decays instead of being cut.
   */
  private releaseLink(bank: ConvolverBank | null, link: GainNode | null, fadeS: number): void {
    if (!bank) return;
    const disconnect = () => {
      try {
        link?.disconnect();
      } catch {
        // Already disconnected
      }
    };
    if (link && fadeS > 0) {
      this.setParam(link.gain, 0, fadeS);
      setTimeout(disconnect, fadeS * 1000 + IR_SWAP.LINK_DISCONNECT_MARGIN_MS);
    } else {
      disconnect();
    }

    bank.users--;
    if (bank.users > 0) return;
    const dispose = () => {
      bank.releaseTimer = null;
      if (bank.users > 0) return;
      bank.convolver.dispose();
      const banks = bank.isGlobal ? this.omniBanks : this.spatialBanks;
      if (banks.get(bank.filter) === bank) banks.delete(bank.filter);
    };
    if (fadeS <= 0) {
      dispose();
      return;
    }
    const tailMs = Math.min(bank.filter.duration * 1000, IR_SWAP.TAIL_RELEASE_MAX_MS);
    bank.releaseTimer = setTimeout(dispose, fadeS * 1000 + tailMs);
  }

  /**
   * Convolve a source with the omni (W) part of its IR — room reverb without
   * direction — or return it to the full ambisonic IR.
   */
  setSourceGlobal(sourceId: string, isGlobal: boolean): void {
    if (this.globalSourceIds.has(sourceId) === isGlobal) return;
    if (isGlobal) this.globalSourceIds.add(sourceId);
    else this.globalSourceIds.delete(sourceId);

    const chain = this.sourceChains.get(sourceId);
    if (chain?.filterBuffer) this.loadFilter(chain, chain.filterBuffer);
  }

  /**
   * Update chain IR buffer when the global IR changes
   */
  private updateChainIR(chain: SourceChain): void {
    if (!this.irBuffer) {
      return;
    }

    this.loadFilter(chain, this.getConvolverIR(this.irBuffer));
    // Keep the chain's peak + gain offset in sync with the new global IR
    chain.sourceIRPeak = this.computePeak(this.irBuffer);
    chain.sourceIRL2 = this.computeL2(this.irBuffer);
    chain.irSilenced = false;
    this.applyIRGain(chain);
  }

  /**
   * Update source position
   * Note: In ambisonic IR mode, source position doesn't affect spatial encoding
   * The IR already contains all spatial information from the room measurement
   */
  updateSourcePosition(sourceId: string, position: Position): void {
    const chain = this.sourceChains.get(sourceId);
    if (!chain) {
      console.warn(`[AmbisonicIRMode] Source "${sourceId}" not found for position update`);
      return;
    }

    // Update stored position (for reference, but doesn't affect audio)
    chain.position = position;

    // Note: IR already contains spatial encoding, no position updates needed
  }

  /**
   * Remove audio source and clean up its chain
   */
  removeSource(sourceId: string): void {
    const chain = this.sourceChains.get(sourceId);
    if (!chain) {
      return;
    }

    // Stop if playing
    if (chain.bufferSource && chain.isPlaying) {
      try {
        chain.bufferSource.stop();
      } catch (error) {
        // Already stopped
      }
    }

    // Cleanup nodes
    this.cleanupSourceChain(chain);
    this.stopAllVoicesForSource(sourceId);
    this.voices.delete(sourceId);

    // Remove from map
    this.sourceChains.delete(sourceId);

    console.log(`[AmbisonicIRMode] Removed source "${sourceId}"`);
  }

  /**
   * Start audio playback for a source
   * @param sourceId - Source identifier
   * @param loop - Whether to loop the audio
   * @param offset - Start playback from this position in seconds (default: 0)
   */
  playSource(sourceId: string, loop: boolean = false, offset: number = 0, duration?: number, opts?: FadeOptions): void {
    if (!this.audioContext) return;

    const chain = this.sourceChains.get(sourceId);
    if (!chain) {
      console.warn(`[AmbisonicIRMode] Source ${sourceId} not found`);
      return;
    }

    // Stop existing playback if any
    if (chain.bufferSource) {
      try {
        chain.bufferSource.stop();
        chain.bufferSource.disconnect();
      } catch (error) {
        // Ignore errors if already stopped
      }
    }

    // Create new buffer source node
    const bufferSource = this.audioContext.createBufferSource();
    bufferSource.buffer = chain.audioBuffer;
    bufferSource.loop = loop;

    // Graph: bufferSource → [fade gain] → gainNode → convolver.in → convolver.out
    // A transient gain stage dips the loop wrap to silence when requested.
    applyFadeInOut(bufferSource, chain.gainNode, opts ? { ...opts, durationSec: duration } : {});

    // Start playback from offset position, optionally limited to trim duration
    if (duration !== undefined && duration > 0) {
      bufferSource.start(0, offset, duration);
    } else {
      bufferSource.start(0, offset);
    }
    chain.bufferSource = bufferSource;
    chain.isPlaying = true;

    // Handle playback end (if not looping)
    bufferSource.onended = () => {
      if (!loop) {
        chain.isPlaying = false;
        chain.bufferSource = null;
      }
    };

    console.log(`[AmbisonicIRMode] Started playback for source ${sourceId} (loop: ${loop}, offset: ${offset}s)`);
  }

  /**
   * Stop audio playback for a source
   */
  stopSource(sourceId: string): void {
    const chain = this.sourceChains.get(sourceId);
    if (!chain || !chain.bufferSource) return;

    try {
      chain.bufferSource.stop();
      chain.bufferSource.disconnect();
    } catch (error) {
      console.warn(`[AmbisonicIRMode] Error stopping source ${sourceId}:`, error);
    }

    chain.bufferSource = null;
    chain.isPlaying = false;

    console.log(`[AmbisonicIRMode] Stopped playback for source ${sourceId}`);
  }

  /**
   * Stop all audio sources immediately (both the legacy single-slot playback and
   * any independent voices started via startVoice).
   */
  stopAllSources(): void {
    console.log(`[AmbisonicIRMode] Stopping all ${this.sourceChains.size} sources`);
    this.sourceChains.forEach((_, sourceId) => {
      this.stopSource(sourceId);
    });
    this.stopAllVoices();
  }

  /**
   * Start an independent playback voice for `sourceId`, connected into that
   * source's persistent gain chain (feeds muteGain → irGain →
   * convolver, so it is convolved with exactly the same IR every other voice
   * on this source uses). See IAudioMode.startVoice.
   */
  startVoice(sourceId: string, when: number, offset: number = 0, duration?: number, opts?: FadeOptions): void {
    if (!this.audioContext) return;
    const chain = this.sourceChains.get(sourceId);
    if (!chain) {
      console.warn(`[AmbisonicIRMode] startVoice: source ${sourceId} not found`);
      return;
    }

    const node = this.audioContext.createBufferSource();
    node.buffer = chain.audioBuffer;
    node.loop = false;
    applyFadeInOut(node, chain.gainNode, opts ? { ...opts, durationSec: duration, startTimeSec: when } : {});

    if (duration !== undefined && duration > 0) {
      node.start(when, offset, duration);
    } else {
      node.start(when, offset);
    }

    let set = this.voices.get(sourceId);
    if (!set) {
      set = new Set();
      this.voices.set(sourceId, set);
    }
    set.add(node);
    node.onended = () => {
      set!.delete(node);
    };
  }

  stopAllVoicesForSource(sourceId: string): void {
    const set = this.voices.get(sourceId);
    if (!set) return;
    set.forEach((node) => {
      try {
        node.stop();
        node.disconnect();
      } catch {
        // Already stopped
      }
    });
    set.clear();
  }

  stopAllVoices(): void {
    this.voices.forEach((_set, sourceId) => this.stopAllVoicesForSource(sourceId));
  }

  /**
   * Smoothed realtime signal level (0..1) for a source.
   */
  getSourceLevel(sourceId: string): number {
    const chain = this.sourceChains.get(sourceId);
    if (!chain) return 0;
    return chain.levelMeter.read();
  }

  /**
   * Sources with at least one in-flight voice, or the legacy single-slot source
   * still playing.
   */
  getPlayingSourceIds(): string[] {
    const ids = new Set<string>();
    this.voices.forEach((set, sourceId) => {
      if (set.size > 0) ids.add(sourceId);
    });
    this.sourceChains.forEach((chain, sourceId) => {
      if (chain.isPlaying) ids.add(sourceId);
    });
    return Array.from(ids);
  }

  /**
   * Update listener orientation (rotation only - position is LOCKED in receiver mode)
   * Uses camera orientation for head rotation in the ambisonic field.
   */
  updateListener(position: Position, orientation: Orientation): void {
    // Position is IGNORED in receiver mode (3 DOF - rotation only)
    // Store initial position on first call
    if (!this.receiverPosition) {
      this.receiverPosition = position.clone();
      console.log(`[AmbisonicIRMode] Receiver position locked at (${position.x.toFixed(2)}, ${position.y.toFixed(2)}, ${position.z.toFixed(2)})`);
    }

    // Update binaural decoder with camera orientation (head rotation inside OmnitoneDecoder)
    // The ambisonic IR contains spatial information, so we rotate the field with head movement
    if (this.binauralDecoder) {
      this.binauralDecoder.updateOrientation(orientation);
    }
  }

  /**
   * Get output node for connection
   */
  getOutputNode(): AudioNode {
    if (!this.masterGain) {
      throw new Error('[AmbisonicIRMode] Not initialized');
    }
    return this.masterGain;
  }

  /**
   * Pre-decoder ambisonic bus for the multichannel send (ACN/SN3D,
   * receiver frame — rotation happens in the decoder).
   */
  getAmbisonicSendTap(): AmbisonicSendTap | null {
    if (!this.irMixBus) return null;
    return { node: this.irMixBus, order: this.ambisonicOrder, preRotated: false };
  }

  /**
   * Check if receiver mode is required (position locked, rotation only)
   */
  requiresReceiverMode(): boolean {
    return true; // 3 DOF - head rotation only
  }

  /**
   * Get current audio mode
   */
  getMode(): AudioMode {
    return AudioMode.AMBISONIC_IR;
  }

  /**
   * Enable the mode (connects audio graph, unmutes master gain).
   * Does NOT auto-start sources — the scheduler is solely responsible for
   * starting playback via playSource(). Auto-starting here bypasses the
   * scheduler and would cause audio to play even when the timeline is stopped.
   */
  enable(): void {
    if (this.enabled) {
      return;
    }
    
    this.enabled = true;
    console.log(`[AmbisonicIRMode] Enabled (${this.sourceChains.size} sources, order ${this.ambisonicOrder})`);
  }

  /**
   * Disable playback for all sources
   */
  disable(): void {
    if (!this.enabled) {
      return;
    }
    
    this.enabled = false;
    
    // Stop playback for all sources
    this.sourceChains.forEach((chain) => {
      this.stopSourcePlayback(chain);
    });
    
    console.log('[AmbisonicIRMode] Disabled');
  }

  /**
   * Dispose of all resources
   */
  dispose(): void {
    // Stop and cleanup all sources
    this.sourceChains.forEach((chain) => {
      this.cleanupSourceChain(chain);
    });
    this.sourceChains.clear();
    this.voices.clear();
    const disposeBank = (bank: ConvolverBank) => {
      if (bank.releaseTimer !== null) clearTimeout(bank.releaseTimer);
      bank.convolver.dispose();
    };
    this.spatialBanks.forEach(disposeBank);
    this.omniBanks.forEach(disposeBank);
    this.spatialBanks.clear();
    this.omniBanks.clear();
    this.constantIRs.clear();

    // Disconnect and cleanup nodes
    if (this.binauralDecoder) {
      this.binauralDecoder.dispose();
      this.binauralDecoder = null;
    }
    
    if (this.masterGain) {
      this.masterGain.disconnect();
      this.masterGain = null;
    }

    if (this.irMixBus) {
      this.irMixBus.disconnect();
      this.irMixBus = null;
    }

    this.irBuffer = null;
    this.audioContext = null;
    this.receiverPosition = null;
    
    console.log('[AmbisonicIRMode] Disposed');
  }

  /**
   * Set volume for a specific source
   */
  setSourceVolume(sourceId: string, volume: number): void {
    const chain = this.sourceChains.get(sourceId);
    if (!chain || !this.audioContext) return;

    // Apply volume control with physically accurate scaling
    const clampedVolume = Math.max(
      AUDIO_CONTROL.SOURCE_VOLUME.MIN,
      Math.min(AUDIO_CONTROL.SOURCE_VOLUME.MAX, volume)
    );
    chain.gainNode.gain.setValueAtTime(clampedVolume, this.audioContext.currentTime);
  }

  /**
   * Set mute state for a specific source (stub - to be implemented)
   */
  setSourceMute(sourceId: string, muted: boolean): void {
    const chain = this.sourceChains.get(sourceId);
    if (!chain || !this.audioContext) return;

    chain.isMuted = muted;
    const gainValue = muted ? AUDIO_CONTROL.DEFAULTS.MUTED_GAIN : AUDIO_CONTROL.DEFAULTS.UNMUTED_GAIN;
    chain.muteGainNode.gain.setValueAtTime(gainValue, this.audioContext.currentTime);
  }

  /** Peak absolute sample (max across channels) of an IR buffer. */
  private computePeak(buffer: AudioBuffer): number {
    let peak = 0;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const abs = Math.abs(data[i]);
        if (abs > peak) peak = abs;
      }
    }
    return peak;
  }

  /**
   * L2 norm of the W (omni) channel — the broadband gain the convolution applies
   * to a white-ish signal. Peak alone under-reports diffuse, far-field IRs.
   */
  private computeL2(buffer: AudioBuffer): number {
    const data = buffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    return Math.sqrt(sum);
  }

  /**
   * Convolution status for a source, used by the low-output hints.
   * gainDb folds in the live IR-gain node value.
   */
  getSourceIRStatus(sourceId: string): SourceIRStatus | null {
    const chain = this.sourceChains.get(sourceId);
    if (!chain) return null;
    if (chain.irSilenced) return { state: 'silenced', gainDb: -Infinity };
    if (!(chain.sourceIRL2 > 0)) return { state: 'dry', gainDb: 0 };
    // A global source's omni filter has unit W energy times the omni gain (toOmniFilter).
    const filterL2 = this.globalSourceIds.has(sourceId) ? omniLevelGain(this.ambisonicOrder) : chain.sourceIRL2;
    const linear = filterL2 * chain.irGainNode.gain.value;
    return { state: 'convolved', gainDb: linearToDbfs(linear) };
  }

  /** Live convolver banks, their ConvolverNodes and filter bytes (performance monitor). */
  getConvolverStats(): { banks: number; nodes: number; filterBytes: number } {
    let nodes = 0;
    let filterBytes = 0;
    for (const banks of [this.spatialBanks, this.omniBanks]) {
      for (const bank of banks.values()) {
        nodes += bank.convolver.activeChannels;
        filterBytes += bank.filter.length * bank.filter.numberOfChannels * MEMORY_UNITS.BYTES_PER_SAMPLE;
      }
    }
    return { banks: this.spatialBanks.size + this.omniBanks.size, nodes, filterBytes };
  }

  /**
   * Gain multiplier that realises the current peak offset for a chain whose IR
   * has the given natural peak: (peak + offset) / peak. Returns 1.0 for identity /
   * no-IR chains, and 0 when the offset reaches the mute point (peak + offset <= 0).
   */
  private computeIRGainValue(sourceIRPeak: number): number {
    if (!(sourceIRPeak > 0)) return 1.0;
    return Math.max(0, (sourceIRPeak + this.currentIRGainOffset) / sourceIRPeak);
  }

  /** Re-apply the current peak-offset gain to a single chain. */
  private applyIRGain(chain: SourceChain): void {
    if (!this.audioContext) return;
    chain.irGainNode.gain.setValueAtTime(this.computeIRGainValue(chain.sourceIRPeak), this.audioContext.currentTime);
  }

  /**
   * Set the IR gain as a linear peak-offset (-1..1) applied uniformly to all
   * source chains. Each IR is scaled so its convolver-input peak becomes
   * peak + offset; reaching 0 mutes, reaching 1 clips.
   */
  setIRGain(offset: number, apply: boolean = true): void {
    this.currentIRGainOffset = Math.max(
      IMPULSE_RESPONSE.GAIN_OFFSET_MIN,
      Math.min(IMPULSE_RESPONSE.GAIN_OFFSET_MAX, offset)
    );
    // apply=false: only record it — commitSourceIRs applies it with the new IRs.
    if (!apply) return;
    for (const chain of this.sourceChains.values()) {
      this.applyIRGain(chain);
    }
  }

  /**
   * Set master volume
   */
  setMasterVolume(volume: number): void {
    if (!this.masterGain || !this.audioContext) return;

    const clampedVolume = Math.max(
      AUDIO_CONTROL.MASTER_VOLUME.MIN,
      Math.min(AUDIO_CONTROL.MASTER_VOLUME.MAX, volume)
    );
    this.masterGain.gain.setValueAtTime(clampedVolume, this.audioContext.currentTime);
  }

  /**
   * Stop playback for a source chain
   */
  private stopSourcePlayback(chain: SourceChain): void {
    if (!chain.bufferSource || !chain.isPlaying) {
      return;
    }

    try {
      chain.bufferSource.stop();
      chain.bufferSource.disconnect();
    } catch (error) {
      // Already stopped or disconnected
    }

    chain.bufferSource = null;
    chain.isPlaying = false;
  }

  /**
   * Cleanup a source chain (disconnect all nodes)
   */
  private cleanupSourceChain(chain: SourceChain): void {
    // Stop playback
    this.stopSourcePlayback(chain);

    // Disconnect nodes
    try {
      chain.levelMeter.dispose();
      chain.gainNode.disconnect();
      chain.muteGainNode.disconnect();
    } catch (error) {
      // Already disconnected
    }

    // Leave the shared bank (disposed when this was its last user)
    this.releaseBank(chain);
  }
}
