/** Hook that creates and owns the AudioOrchestrator and its AudioContext, with mode switching and IR loading. */

/**
 * useAudioOrchestrator Hook
 *
 * React hook for managing the AudioOrchestrator lifecycle and state.
 * Provides a clean API for components to interact with the new audio system.
 *
 * Features:
 * - Automatic initialization and cleanup
 * - Mode switching with smooth transitions  
 * - IR loading and management
 * - Real-time status updates
 * - Error handling with recovery
 */

import { useEffect, useRef, useState, useCallback } from 'react';
import { AudioOrchestrator } from '@/lib/audio/AudioOrchestrator';
import { AUDIO_SAMPLE_RATE } from '@/utils/constants';
import type {
  AudioModeConfig,
  OrchestratorStatus,
  AmbisonicOrder
} from '@/types/audio';

export function useAudioOrchestrator() {
  const audioContextRef = useRef<AudioContext | null>(null);
  const orchestratorRef = useRef<AudioOrchestrator | null>(null);

  // No-IR preference requested before the async orchestrator init completes
  // (e.g. AcousticsSection's mount-time auto-select effect on refresh). Deferred
  // and applied once initialization finishes instead of throwing.
  const pendingNoIRPreferenceRef = useRef<'resonance' | 'anechoic' | null>(null);

  const [isInitialized, setIsInitialized] = useState(false);
  const [status, setStatus] = useState<OrchestratorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Initialize orchestrator
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const initAudio = async () => {
      try {
        console.log('[useAudioOrchestrator] Initializing...');
        
        // Create audio context
        const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioContext) {
          throw new Error('Web Audio API not supported');
        }
        
        const audioContext = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
        audioContextRef.current = audioContext;

        // Create and initialize orchestrator
        const orchestrator = new AudioOrchestrator();
        await orchestrator.initialize(audioContext);
        
        orchestratorRef.current = orchestrator;

        // Apply any no-IR preference requested before init completed
        if (pendingNoIRPreferenceRef.current) {
          orchestrator.setNoIRPreference(pendingNoIRPreferenceRef.current);
          pendingNoIRPreferenceRef.current = null;
        }
        setIsInitialized(true);
        
        // Get initial status
        const initialStatus = orchestrator.getStatus();
        setStatus(initialStatus);

        console.log('[useAudioOrchestrator] Initialized successfully');
        console.log('  - Initial mode:', initialStatus.currentMode);
      } catch (err) {
        console.error('[useAudioOrchestrator] Initialization failed:', err);
        setError(err instanceof Error ? err.message : 'Failed to initialize audio');
        setIsInitialized(false);
      }
    };

    initAudio();

    // Cleanup on unmount
    return () => {
      console.log('[useAudioOrchestrator] Cleaning up...');
      
      if (orchestratorRef.current) {
        orchestratorRef.current.dispose();
      }
      
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(err => {
          console.warn('[useAudioOrchestrator] AudioContext close error:', err);
        });
      }
    };
  }, []);

  // Update status periodically
  useEffect(() => {
    if (!orchestratorRef.current || !isInitialized) return;
    
    const updateStatus = () => {
      const currentStatus = orchestratorRef.current!.getStatus();
      setStatus(prev => {
        // Deep comparison to allow React to bail out of updates
        if (JSON.stringify(prev) === JSON.stringify(currentStatus)) {
          return prev;
        }
        return currentStatus;
      });
    };
    
    const intervalId = setInterval(updateStatus, 100);
    
    return () => clearInterval(intervalId);
  }, [isInitialized]);

  // Set audio mode
  const setMode = useCallback(async (config: AudioModeConfig) => {
    if (!orchestratorRef.current) {
      throw new Error('Orchestrator not initialized');
    }

    try {
      console.log('[useAudioOrchestrator] Setting mode:', config.mode);
      await orchestratorRef.current.setMode(config);
      
      const newStatus = orchestratorRef.current.getStatus();
      setStatus(newStatus);
      
      console.log('[useAudioOrchestrator] Mode set successfully');
    } catch (err) {
      console.error('[useAudioOrchestrator] Mode change failed:', err);
      setError(err instanceof Error ? err.message : 'Failed to change mode');
      throw err;
    }
  }, []);

  // Load impulse response
  const loadImpulseResponse = useCallback(async (file: File) => {
    if (!orchestratorRef.current) {
      throw new Error('Orchestrator not initialized');
    }

    try {
      console.log('[useAudioOrchestrator] Loading IR:', file.name);
      await orchestratorRef.current.loadImpulseResponse(file);
      
      const newStatus = orchestratorRef.current.getStatus();
      setStatus(newStatus);
      
      console.log('[useAudioOrchestrator] IR loaded successfully');
    } catch (err) {
      console.error('[useAudioOrchestrator] IR load failed:', err);
      setError(err instanceof Error ? err.message : 'Failed to load IR');
      throw err;
    }
  }, []);

  // Select (activate) IR
  const selectImpulseResponse = useCallback(async () => {
    if (!orchestratorRef.current) {
      throw new Error('Orchestrator not initialized');
    }

    try {
      console.log('[useAudioOrchestrator] Selecting IR...');
      await orchestratorRef.current.selectImpulseResponse();
      
      const newStatus = orchestratorRef.current.getStatus();
      setStatus(newStatus);
      
      console.log('[useAudioOrchestrator] IR selected');
    } catch (err) {
      console.error('[useAudioOrchestrator] IR selection failed:', err);
      setError(err instanceof Error ? err.message : 'Failed to select IR');
      throw err;
    }
  }, []);

  // Deselect IR
  const deselectImpulseResponse = useCallback(async () => {
    if (!orchestratorRef.current) {
      throw new Error('Orchestrator not initialized');
    }

    try {
      console.log('[useAudioOrchestrator] Deselecting IR...');
      await orchestratorRef.current.deselectImpulseResponse();
      
      const newStatus = orchestratorRef.current.getStatus();
      setStatus(newStatus);
      
      console.log('[useAudioOrchestrator] IR deselected');
    } catch (err) {
      console.error('[useAudioOrchestrator] IR deselection failed:', err);
      setError(err instanceof Error ? err.message : 'Failed to deselect IR');
      throw err;
    }
  }, []);

  // Clear IR
  const clearImpulseResponse = useCallback(async () => {
    if (!orchestratorRef.current) {
      throw new Error('Orchestrator not initialized');
    }

    try {
      console.log('[useAudioOrchestrator] Clearing IR...');
      await orchestratorRef.current.clearImpulseResponse();
      
      const newStatus = orchestratorRef.current.getStatus();
      setStatus(newStatus);
      
      console.log('[useAudioOrchestrator] IR cleared');
    } catch (err) {
      console.error('[useAudioOrchestrator] IR clear failed:', err);
      setError(err instanceof Error ? err.message : 'Failed to clear IR');
      throw err;
    }
  }, []);

  // Set ambisonic order
  const setAmbisonicOrder = useCallback(async (order: AmbisonicOrder) => {
    if (!orchestratorRef.current) {
      throw new Error('Orchestrator not initialized');
    }

    try {
      console.log('[useAudioOrchestrator] Setting ambisonic order:', order);
      await orchestratorRef.current.setAmbisonicOrder(order);
      
      const newStatus = orchestratorRef.current.getStatus();
      setStatus(newStatus);
      
      console.log('[useAudioOrchestrator] Ambisonic order set');
    } catch (err) {
      console.error('[useAudioOrchestrator] Ambisonic order change failed:', err);
      setError(err instanceof Error ? err.message : 'Failed to change ambisonic order');
      throw err;
    }
  }, []);

  // Set no-IR preference
  const setNoIRPreference = useCallback((mode: 'resonance' | 'anechoic') => {
    if (!orchestratorRef.current) {
      // Orchestrator init is async — defer the preference and apply it once ready
      pendingNoIRPreferenceRef.current = mode;
      return;
    }

    orchestratorRef.current.setNoIRPreference(mode);
    
    const newStatus = orchestratorRef.current.getStatus();
    setStatus(newStatus);
  }, []);

  // Get IR state
  const getIRState = useCallback(() => {
    if (!orchestratorRef.current) {
      return { isImported: false, isSelected: false };
    }
    return orchestratorRef.current.getIRState();
  }, []);

  // Get supported orders
  const getSupportedOrders = useCallback(() => {
    if (!orchestratorRef.current) {
      return { foa: false, soa: false, toa: false };
    }
    return orchestratorRef.current.getSupportedOrders();
  }, []);

  // Get warnings
  const getWarnings = useCallback(() => {
    if (!orchestratorRef.current) {
      return [];
    }
    return orchestratorRef.current.getWarnings();
  }, []);

  // Clear warnings
  const clearWarnings = useCallback(() => {
    if (!orchestratorRef.current) return;
    orchestratorRef.current.clearWarnings();
  }, []);

  const setResonanceRooms = useCallback((specs: import('@/types/audio').ResonanceRoomSpec[]) => {
    if (!orchestratorRef.current) {
      throw new Error('Orchestrator not initialized');
    }
    orchestratorRef.current.setResonanceRooms(specs);
  }, []);

  // Set receiver mode
  const setReceiverMode = useCallback((isActive: boolean, receiverId?: string, hasReceivers?: boolean) => {
    if (!orchestratorRef.current) {
      throw new Error('Orchestrator not initialized');
    }

    console.log('[useAudioOrchestrator] Setting receiver mode:', { isActive, receiverId, hasReceivers });
    orchestratorRef.current.setReceiverMode(isActive, receiverId, hasReceivers);

    // Clear warnings when receiver mode is activated
    if (isActive) {
      orchestratorRef.current.clearWarnings();
    }

    const newStatus = orchestratorRef.current.getStatus();
    setStatus(newStatus);
  }, []);

  // Update listener position and orientation (for head tracking in AmbisonicIR modes)
  const updateListener = useCallback((position: { x: number; y: number; z: number }, orientation: { yaw: number; pitch: number; roll: number }) => {
    if (!orchestratorRef.current) return;
    orchestratorRef.current.updateListener(position as any, orientation);
  }, []);



  return {
    orchestrator: orchestratorRef.current,
    audioContext: audioContextRef.current,
    isInitialized,
    status,
    error,
    setMode,
    loadImpulseResponse,
    selectImpulseResponse,
    deselectImpulseResponse,
    clearImpulseResponse,
    setAmbisonicOrder,
    setNoIRPreference,
    getIRState,
    getSupportedOrders,
    getWarnings,
    clearWarnings,
    setResonanceRooms,
    setReceiverMode,
    updateListener
  };
}
