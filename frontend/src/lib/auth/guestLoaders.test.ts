import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { loadDialects } from '@/hooks/useTtsLanguageResolver';
import { loadUserPreferences } from '@/lib/user-preferences-sync';
import { loadServerKeyStatus } from '@/services/elevenlabsAvailability';
import { apiService } from '@/services/api';
import { useAcousticPathsStore, useCustomMaterialStore, useDirectivityStore, useModelStore, useStorageStore, useUIStore } from '@/store';
import { useGuestStore } from '@/store/guestStore';
import { USER_PREFERENCES_SAVE_DEBOUNCE_MS } from '@/utils/constants';

/** Every call a signed-out visitor's page makes on its own, which the server would answer 401. */
const calls = {
  preferences: vi.spyOn(apiService, 'getUserPreferences'),
  savePreferences: vi.spyOn(apiService, 'updateUserPreferences'),
  dialects: vi.spyOn(apiService, 'listTtsDialects'),
  storage: vi.spyOn(apiService, 'getStorageUsage'),
  directivities: vi.spyOn(apiService, 'listDirectivities'),
  materials: vi.spyOn(apiService, 'listCustomMaterials'),
  engines: vi.spyOn(apiService, 'getAcousticsEngines'),
  tokens: vi.spyOn(apiService, 'getTokenStatus'),
  startUpload: vi.spyOn(apiService, 'startUpload'),
};

beforeEach(() => {
  Object.values(calls).forEach((spy) => spy.mockReset());
  useGuestStore.getState().enterGuest();
});

afterEach(() => {
  useGuestStore.getState().leaveGuest();
  vi.useRealTimers();
});

describe('a signed-out visitor opening Home', () => {
  it('reads and saves no preferences', async () => {
    vi.useFakeTimers();
    await loadUserPreferences();
    useUIStore.getState().setShowGroundGrid(!useUIStore.getState().showGroundGrid);
    await vi.advanceTimersByTimeAsync(USER_PREFERENCES_SAVE_DEBOUNCE_MS * 2);

    expect(calls.preferences).not.toHaveBeenCalled();
    expect(calls.savePreferences).not.toHaveBeenCalled();
  });

  it('asks for no text-to-speech dialects', async () => {
    expect(await loadDialects()).toBeNull();
    expect(calls.dialects).not.toHaveBeenCalled();
  });

  it('asks for no storage usage', async () => {
    await useStorageStore.getState().load();
    expect(calls.storage).not.toHaveBeenCalled();
    expect(useStorageStore.getState().loadError).toBeNull();
  });

  it('asks for no directivities, custom materials, engines or key status', async () => {
    await useDirectivityStore.getState().load();
    await useCustomMaterialStore.getState().load();
    await useAcousticPathsStore.getState().loadCapabilities();
    await loadServerKeyStatus();

    expect(calls.directivities).not.toHaveBeenCalled();
    expect(calls.materials).not.toHaveBeenCalled();
    expect(calls.engines).not.toHaveBeenCalled();
    expect(calls.tokens).not.toHaveBeenCalled();
  });

  it('creates no upload and opens the sign-up prompt when a model is dropped', async () => {
    const result = await useModelStore.getState().uploadModel(new File(['x'], 'hall.3dm'));

    expect(result).toBeNull();
    expect(useModelStore.getState().upload).toBeNull();
    expect(calls.startUpload).not.toHaveBeenCalled();
    expect(useGuestStore.getState().promptOpen).toBe(true);
  });

  it('gets the same for a project file', async () => {
    expect(await useModelStore.getState().importProject(new File(['x'], 'a.sibproj'))).toBeNull();
    expect(useModelStore.getState().upload).toBeNull();
    expect(useGuestStore.getState().promptOpen).toBe(true);
  });
});
