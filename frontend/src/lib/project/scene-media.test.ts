import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/utils/api-error';

const uploadSceneAudio = vi.fn();

vi.mock('@/services/api', () => ({ apiService: { uploadSceneAudio: (...args: unknown[]) => uploadSceneAudio(...args) } }));
vi.mock('@/utils/dataUrl', () => ({ urlToBlob: async () => new Blob(['x']) }));
vi.mock('@/store', () => ({
  runWithoutUndo: (work: () => void) => work(),
  useAnalysisStore: { getState: () => ({ analysisConfigs: [] }) },
  useSoundscapeStore: { getState: () => ({ soundscapeData: [{ id: 'e1', url: 'blob:sound' }] }) },
}));

const { uploadSceneMedia } = await import('@/lib/project/scene-media');

beforeEach(() => {
  uploadSceneAudio.mockReset();
});

describe('uploadSceneMedia', () => {
  it('passes on the server’s text when a file is refused as too large', async () => {
    const text = 'The sound file is larger than 64 MB. Use a shorter or compressed file.';
    uploadSceneAudio.mockRejectedValue(new ApiError(text, 413));
    expect(await uploadSceneMedia('p1')).toEqual({ filenames: {}, isComplete: false, refusal: text });
  });

  it('passes on the server’s text when its disk is nearly full', async () => {
    const text = "The server's disk is nearly full, so it stores no new files now. Tell the administrator.";
    uploadSceneAudio.mockRejectedValue(new ApiError(text, 507));
    expect(await uploadSceneMedia('p1')).toEqual({ filenames: {}, isComplete: false, refusal: text });
  });

  it('gives no refusal for a failure that another try may fix', async () => {
    uploadSceneAudio.mockRejectedValue(new ApiError('Save sound failed (HTTP 503)', 503));
    expect(await uploadSceneMedia('p1')).toEqual({ filenames: {}, isComplete: false, refusal: undefined });
  });
});
