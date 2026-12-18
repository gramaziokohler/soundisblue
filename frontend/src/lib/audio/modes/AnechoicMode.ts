/**
 * AnechoicMode
 *
 * Anechoic rendering mode: Dry source → Ambisonic encoder → Binaural decoder
 *
 * Workflow:
 * 1. Load dry audio source
 * 2. Encode to ambisonics (ACN/SN3D) based on source position using AmbisonicMonoEncoder
 * 3. Route to binaural decoder for HRTF spatialization
 * 4. Output stereo for headphones
 *
 * Characteristics:
 * - No room acoustics (anechoic = "without echo")
 * - 6 DOF: Full position + rotation movement
 * - Direct path only (no reflections)
 * - Distance attenuation via ambisonic encoding
 *
 * Physical Accuracy:
 * - Real spherical-harmonic encoding (utils/ambisonic-encoder.ts)
 * - HRTF decoding provides ITD/ILD cues
 * - No artificial reverberation
 *
 * Implementation:
 * - Uses an AmbisonicMonoEncoder for each source
 * - All encoder outputs are mixed (W+W, X+X, Y+Y, Z+Z, etc.)
 * - Mixed ambisonic stream → binaural decoder
 * - Source positions are encoded in listener-local coordinates (rotation applied before encoding)
 * - Coordinate system: Speckle Z-UP (+X=Right, -Y=Forward, +Z=Up)
 */

import type { IAudioMode } from '../core/interfaces/IAudioMode';
import type { AudioMode, Position, Orientation, AmbisonicOrder, AmbisonicSendTap } from '@/types/audio';
import type { FadeOptions } from '../utils/fade-envelope';
import { applyFadeInOut } from '../utils/fade-envelope';
import { cartesianToSpherical } from '../utils/ambisonic-utils';
import { AmbisonicMonoEncoder } from '../utils/ambisonic-encoder';
import { applyOmniToEncoder } from '../utils/global-source';
import { SourceLevelMeter } from '../utils/source-level';
import { SourceDirectivityStage, type RealtimeDirectivity } from '../utils/source-directivity';
import { AUDIO_CONTROL } from '@/utils/constants';

/**
 * Audio source with ambisonic encoding
 */
interface AnechoicSource {
  sourceId: string;
  audioBuffer: AudioBuffer;
  position: Position;

  // Web Audio nodes
  sourceNode: AudioBufferSourceNode | null;
  gainNode: GainNode;       // User volume
  muteGainNode: GainNode;   // Mute control
  distanceGainNode: GainNode; // Distance attenuation

  // Realtime level probe (side tap on gainNode) for audio-reactive visuals
  levelMeter: SourceLevelMeter;

  // ACN/SN3D encoder
  encoder: AmbisonicMonoEncoder;

  // Source radiation pattern toward the listener (bypassed for global sources)
  directivity: SourceDirectivityStage;

  // Playback state
  isPlaying: boolean;
  startTime: number;
  loop: boolean;
  isMuted: boolean;
}

export class AnechoicMode implements IAudioMode {
  private audioContext: AudioContext | null = null;
  private sources: Map<string, AnechoicSource> = new Map();
  /** Independent, transient playback voices per source (see startVoice/IAudioMode). */
  private voices: Map<string, Set<AudioBufferSourceNode>> = new Map();
  private listenerPosition: Position = { x: 0, y: 0, z: 0 } as Position;

  // Ambisonic mix bus: sums all encoder outputs
  // Using GainNode instead of ChannelMerger because we are mixing multi-channel sources
  private ambisonicMixBus: GainNode | null = null;
  private masterGain: GainNode | null = null; // Global volume control

  private ambisonicOrder: AmbisonicOrder = 1;
  private numChannels: number = 4; // FOA default

  // Sources rendered as global (omni, no distance attenuation). Kept apart from
  // `sources` so the flag survives chain rebuilds and can precede createSource.
  private globalSourceIds: Set<string> = new Set();
  // Resolved radiation patterns; kept apart from `sources` so they survive rebuilds
  // and can precede createSource.
  private sourceDirectivities: Map<string, RealtimeDirectivity> = new Map();

  private debug: boolean = false;

  /**
   * Initialize mode with audio context
   * @param audioContext - Web Audio API context
   * @param order - Ambisonic order (1=FOA, 2=SOA, 3=TOA)
   */
  async initialize(audioContext: AudioContext, order?: AmbisonicOrder): Promise<void> {
    this.audioContext = audioContext;
    this.ambisonicOrder = order || 1;

    // Calculate number of ambisonic channels: (order + 1)^2
    this.numChannels = Math.pow(this.ambisonicOrder + 1, 2);

    // Create ambisonic mix bus to sum all encoder outputs
    // Use GainNode to mix multi-channel signals (ChannelMerger would downmix to mono)
    this.ambisonicMixBus = audioContext.createGain();
    this.ambisonicMixBus.channelCount = this.numChannels;
    this.ambisonicMixBus.channelCountMode = 'explicit';
    this.ambisonicMixBus.channelInterpretation = 'discrete'; // Critical: preserve ambisonic channels

    // Create master gain for global volume control
    this.masterGain = audioContext.createGain();
    this.masterGain.gain.value = 1.0;

    // Connect mix bus → master gain (master gain will be connected to binaural decoder by AudioOrchestrator)
    this.ambisonicMixBus.connect(this.masterGain);

    console.log(`[AnechoicMode] Initialized (order ${this.ambisonicOrder}, ${this.numChannels} channels)`);

    if (this.debug && typeof window !== 'undefined') {
      (window as any).__anechoicMode = this;
    }
  }

  /** Maps a source world-space position to ambisonic spherical coordinates relative to listener. */
  private worldSpaceSpherical(sourcePos: Position, listenerPos: Position) {
    // Speckle Z-UP (+X=Right, -Y=Forward, +Z=Up) → Ambisonic Y-UP (+X=Front, +Y=Left, +Z=Up)
    return cartesianToSpherical({
      x: -(sourcePos.y - listenerPos.y),
      y: -(sourcePos.x - listenerPos.x),
      z:   sourcePos.z - listenerPos.z,
    });
  }

  /**
   * Write the encoder gains for a source and return its distance gain.
   * Spatial: direction relative to the listener (SN3D), 1/r beyond 1 m.
   * Global: omni (W only, level-matched: as loud as at 1 m, i.e. room tone at its
   * level in the room, like the IR modes' unit-energy omni filter), no distance attenuation — `position`
   * is still stored by the caller so switching back re-encodes from it.
   */
  private encodeSource(sourceId: string, encoder: AmbisonicMonoEncoder, position: Position): number {
    if (this.globalSourceIds.has(sourceId)) {
      applyOmniToEncoder(encoder, this.ambisonicOrder);
      return 1.0;
    }

    const spherical = this.worldSpaceSpherical(position, this.listenerPosition);

    // Negated azimuth: the encoding convention this pipeline has always used
    // (kept from the JSAmbisonics era so every rendered direction is unchanged).
    encoder.setDirection(-spherical.azimuth, spherical.elevation);

    const refDistance = 1.0;
    return refDistance / Math.max(refDistance, spherical.distance);
  }

  /**
   * Create audio source at given position using AmbisonicMonoEncoder
   *
   * Workflow:
   * Source → Gain → MuteGain → Encoder.in → Encoder.out → Mixer → Output
   */
  createSource(sourceId: string, audioBuffer: AudioBuffer, position: Position): void {
    if (!this.audioContext || !this.ambisonicMixBus) {
      throw new Error('[AnechoicMode] Not initialized');
    }

    // Check if source already exists
    if (this.sources.has(sourceId)) {
      console.warn(`[AnechoicMode] Source ${sourceId} already exists, removing old one`);
      this.removeSource(sourceId);
    }

    // Create gain nodes
    const gainNode = this.audioContext.createGain();
    gainNode.gain.value = 1.0;

    const muteGainNode = this.audioContext.createGain();
    muteGainNode.gain.value = 1.0; // Not muted by default

    const distanceGainNode = this.audioContext.createGain();
    distanceGainNode.gain.value = 1.0;

    // Realtime level probe — a side tap on gainNode (never inline, see
    // SourceLevelMeter) so the visuals layer can read the post-volume level.
    const levelMeter = new SourceLevelMeter(this.audioContext);

    // ACN/SN3D encoder: one GainNode per ambisonic channel
    const encoder = new AmbisonicMonoEncoder(this.audioContext, this.ambisonicOrder);
    distanceGainNode.gain.value = this.encodeSource(sourceId, encoder, position);

    // Radiation pattern toward the listener (unity for omni sources)
    const directivity = new SourceDirectivityStage(this.audioContext);
    directivity.setBypass(this.globalSourceIds.has(sourceId));
    directivity.setResolved(this.sourceDirectivities.get(sourceId) ?? null);
    directivity.update(position, this.listenerPosition);

    // Connect audio graph: Gain → MuteGain → DistanceGain → Directivity → Encoder (+ Gain → LevelMeter tap)
    gainNode.connect(muteGainNode);
    levelMeter.tap(gainNode);
    muteGainNode.connect(distanceGainNode);
    distanceGainNode.connect(directivity.input);
    directivity.output.connect(encoder.in);

    // Connect encoder output to ambisonic mix bus
    // encoder.out is a multi-channel node with all ambisonic channels
    encoder.out.connect(this.ambisonicMixBus);

    // Store source
    const source: AnechoicSource = {
      sourceId,
      audioBuffer,
      position,
      sourceNode: null,
      gainNode,
      muteGainNode,
      distanceGainNode,
      levelMeter,
      encoder,
      directivity,
      isPlaying: false,
      startTime: 0,
      loop: false,
      isMuted: false
    };

    this.sources.set(sourceId, source);
  }

  /** Live radiation pattern of a source (null = omnidirectional). */
  setSourceDirectivity(sourceId: string, resolved: RealtimeDirectivity | null): void {
    if (resolved) this.sourceDirectivities.set(sourceId, resolved);
    else this.sourceDirectivities.delete(sourceId);
    const source = this.sources.get(sourceId);
    if (source) {
      source.directivity.setResolved(resolved);
      source.directivity.update(source.position, this.listenerPosition);
    }
  }

  /**
   * Update source position (re-encodes the direction)
   */
  updateSourcePosition(sourceId: string, position: Position): void {
    const source = this.sources.get(sourceId);
    if (!source) {
      console.warn(`[AnechoicMode] Source ${sourceId} not found`);
      return;
    }

    source.position = position;

    const distanceGain = this.encodeSource(sourceId, source.encoder, position);

    if (source.distanceGainNode) {
      source.distanceGainNode.gain.setTargetAtTime(distanceGain, this.audioContext!.currentTime, 0.1);
    }
    source.directivity.update(position, this.listenerPosition);
  }

  /**
   * Update listener position and orientation
   * Called every frame for camera movement
   */
  updateListener(position: Position, _orientation: Orientation): void {
    const positionChanged =
      position.x !== this.listenerPosition.x ||
      position.y !== this.listenerPosition.y ||
      position.z !== this.listenerPosition.z;

    // Store plain-object snapshots — caller passes a live THREE.Vector3 mutated each frame
    this.listenerPosition = { x: position.x, y: position.y, z: position.z } as Position;

    // Re-encode only when listener moves; orientation is handled by OmnitoneDecoder.setRotationMatrix3
    if (positionChanged) {
      this.sources.forEach((source, sourceId) => {
        this.updateSourcePosition(sourceId, source.position);
      });
    }
  }

  /**
   * Start audio playback for a source
   * @param sourceId - Source identifier
   * @param loop - Whether to loop the audio
   * @param offset - Start playback from this position in seconds (default: 0)
   */
  playSource(sourceId: string, loop: boolean = false, offset: number = 0, duration?: number, opts?: FadeOptions): void {
    if (!this.audioContext) {
      console.error('[AnechoicMode] No audio context');
      return;
    }

    const source = this.sources.get(sourceId);
    if (!source) {
      console.warn(`[AnechoicMode] playSource: source ${sourceId} not found`);
      return;
    }

    if (source.sourceNode) {
      source.sourceNode.stop();
      source.sourceNode.disconnect();
    }

    const sourceNode = this.audioContext.createBufferSource();
    sourceNode.buffer = source.audioBuffer;
    sourceNode.loop = loop;

    // Insert a transient gain stage when a seam fade is requested (loopable
    // sounds), so consecutive loop windows dip to silence at the wrap. With no
    // fade this is a plain sourceNode → gainNode connection.
    applyFadeInOut(sourceNode, source.gainNode, opts ? { ...opts, durationSec: duration } : {});

    if (duration !== undefined && duration > 0) {
      sourceNode.start(0, offset, duration);
    } else {
      sourceNode.start(0, offset);
    }
    source.sourceNode = sourceNode;
    source.isPlaying = true;
    source.loop = loop;
    source.startTime = this.audioContext.currentTime;

    sourceNode.onended = () => {
      if (!source.loop) {
        source.isPlaying = false;
        source.sourceNode = null;
      }
    };
  }

  /**
   * Stop audio playback for a source
   */
  stopSource(sourceId: string): void {
    const source = this.sources.get(sourceId);
    if (!source || !source.sourceNode) return;

    try {
      source.sourceNode.stop();
      source.sourceNode.disconnect();
    } catch (error) {
      console.warn(`[AnechoicMode] Error stopping source ${sourceId}:`, error);
    }

    source.sourceNode = null;
    source.isPlaying = false;
  }

  /**
   * Stop all audio sources immediately (both the legacy single-slot playback and
   * any independent voices started via startVoice).
   */
  stopAllSources(): void {
    this.sources.forEach((_, sourceId) => {
      this.stopSource(sourceId);
    });
    this.stopAllVoices();
  }

  /**
   * Start an independent playback voice for `sourceId`, connected into that
   * source's persistent gain chain. See IAudioMode.startVoice.
   */
  startVoice(sourceId: string, when: number, offset: number = 0, duration?: number, opts?: FadeOptions): void {
    if (!this.audioContext) return;
    const source = this.sources.get(sourceId);
    if (!source) {
      console.warn(`[AnechoicMode] startVoice: source ${sourceId} not found`);
      return;
    }

    const node = this.audioContext.createBufferSource();
    node.buffer = source.audioBuffer;
    node.loop = false;
    applyFadeInOut(node, source.gainNode, opts ? { ...opts, durationSec: duration, startTimeSec: when } : {});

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
    const source = this.sources.get(sourceId);
    if (!source) return 0;
    return source.levelMeter.read();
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
    this.sources.forEach((source, sourceId) => {
      if (source.isPlaying) ids.add(sourceId);
    });
    return Array.from(ids);
  }

  /**
   * Remove audio source
   */
  removeSource(sourceId: string): void {
    const source = this.sources.get(sourceId);
    if (!source) return;

    // Stop playback if active
    if (source.sourceNode) {
      try {
        source.sourceNode.stop();
        source.sourceNode.disconnect();
      } catch (error) {
        // Ignore errors if already stopped
      }
    }

    this.stopAllVoicesForSource(sourceId);
    this.voices.delete(sourceId);

    // Disconnect all nodes
    source.gainNode.disconnect();
    source.muteGainNode.disconnect();
    source.distanceGainNode.disconnect();
    source.levelMeter.dispose();
    source.directivity.dispose();

    source.encoder.dispose();

    this.sources.delete(sourceId);
  }

  /**
   * Get output node for connecting to binaural decoder
   * Returns the master gain (after mixer)
   */
  getOutputNode(): AudioNode {
    if (!this.masterGain) {
      throw new Error('[AnechoicMode] Not initialized');
    }
    return this.masterGain;
  }

  /** Ambisonic order this instance was built for (fixed for its lifetime). */
  getAmbisonicOrder(): AmbisonicOrder {
    return this.ambisonicOrder;
  }

  /**
   * Pre-decoder ambisonic bus for the multichannel send: SN3D, world frame
   * (head rotation is applied by the decoder), before master volume.
   */
  getAmbisonicSendTap(): AmbisonicSendTap | null {
    if (!this.ambisonicMixBus) return null;
    return { node: this.ambisonicMixBus, order: this.ambisonicOrder, preRotated: false };
  }

  /**
   * Set volume for a specific source
   */
  setSourceVolume(sourceId: string, volume: number): void {
    const source = this.sources.get(sourceId);
    if (!source || !this.audioContext) return;

    const clampedVolume = Math.max(
      AUDIO_CONTROL.SOURCE_VOLUME.MIN,
      Math.min(AUDIO_CONTROL.SOURCE_VOLUME.MAX, volume)
    );
    source.gainNode.gain.setValueAtTime(clampedVolume, this.audioContext.currentTime);
  }

  /**
   * Set mute state for a specific source
   */
  setSourceMute(sourceId: string, muted: boolean): void {
    const source = this.sources.get(sourceId);
    if (!source || !this.audioContext) return;

    source.isMuted = muted;
    const gainValue = muted ? AUDIO_CONTROL.DEFAULTS.MUTED_GAIN : AUDIO_CONTROL.DEFAULTS.UNMUTED_GAIN;
    source.muteGainNode.gain.setValueAtTime(gainValue, this.audioContext.currentTime);
  }

  /**
   * Render a source omnidirectionally without distance attenuation, or return
   * it to spatial encoding at its stored position.
   */
  setSourceGlobal(sourceId: string, isGlobal: boolean): void {
    if (this.globalSourceIds.has(sourceId) === isGlobal) return;
    if (isGlobal) this.globalSourceIds.add(sourceId);
    else this.globalSourceIds.delete(sourceId);

    const source = this.sources.get(sourceId);
    if (source) {
      source.directivity.setBypass(isGlobal);
      this.updateSourcePosition(sourceId, source.position);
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
   * Anechoic mode does not require receiver mode (supports 6 DOF)
   */
  requiresReceiverMode(): boolean {
    return false;
  }

  /**
   * Get current mode
   */
  getMode(): AudioMode {
    return 'anechoic' as AudioMode;
  }

  /**
   * Enable mode (unmute mixer)
   */
  enable(): void {
    if (this.masterGain && this.audioContext) {
      this.masterGain.gain.setValueAtTime(1.0, this.audioContext.currentTime);
    }
    console.log('[AnechoicMode] Enabled');
  }

  /**
   * Disable mode (mute mixer)
   */
  disable(): void {
    if (this.masterGain && this.audioContext) {
      this.masterGain.gain.setValueAtTime(0.0, this.audioContext.currentTime);
    }
    console.log('[AnechoicMode] Disabled');
  }

  /**
   * Dispose of all resources
   */
  dispose(): void {
    console.log('[AnechoicMode] Disposing');

    // Remove all sources
    this.sources.forEach((_, sourceId) => {
      this.removeSource(sourceId);
    });
    this.sources.clear();
    this.voices.clear();

    // Disconnect mixer
    if (this.ambisonicMixBus) {
      this.ambisonicMixBus.disconnect();
      this.ambisonicMixBus = null;
    }

    if (this.masterGain) {
      this.masterGain.disconnect();
      this.masterGain = null;
    }

    this.audioContext = null;
  }
}
