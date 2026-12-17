import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCENE_SAVE } from '@/utils/constants';
import { ApiError, SceneConflictError } from '@/utils/api-error';
import { createSceneSaver, type SceneSaverState } from './scene-saver';

const DELAY = SCENE_SAVE.AUTOSAVE_DELAY_MS;

/** A server that keeps one scene and refuses saves that are not based on its last one. */
function setup() {
  const server = { revision: 0, scene: '' };
  const local = { scene: 'saved', autosave: true, state: null as SceneSaverState | null, errors: [] as unknown[] };
  let gate: Promise<void> | null = null;
  const send = vi.fn(async (_projectId: string, baseRevision: number) => {
    const fingerprint = local.scene;
    if (gate) await gate;
    if (baseRevision !== server.revision) throw new SceneConflictError('stale', server.revision);
    server.revision += 1;
    server.scene = fingerprint;
    return { saveRevision: server.revision, fingerprint };
  });
  const saver = createSceneSaver({
    fingerprint: () => local.scene,
    send,
    isAutosaveOn: () => local.autosave,
    onState: (state) => { local.state = state; },
    onError: (error) => local.errors.push(error),
  });
  return {
    server, local, send, saver,
    edit: (scene: string) => { local.scene = scene; saver.notifyChange(); },
    /** Hold back every answer of the server until the returned function is called. */
    hold: () => {
      let release = () => {};
      gate = new Promise((resolve) => { release = () => { gate = null; resolve(); }; });
      return () => release();
    },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('autosave', () => {
  it('saves nothing before the project is open, whatever changes meanwhile', async () => {
    const { saver, send, edit } = setup();
    edit('half restored');
    await vi.advanceTimersByTimeAsync(DELAY * 2);
    expect(await saver.save()).toBe('skipped');
    expect(send).not.toHaveBeenCalled();
  });

  it('saves once, a moment after the last change', async () => {
    const { saver, send, server, edit } = setup();
    saver.open('p1', 0);
    edit('a');
    await vi.advanceTimersByTimeAsync(DELAY - 1);
    edit('b');
    await vi.advanceTimersByTimeAsync(DELAY - 1);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledExactlyOnceWith('p1', 0);
    expect(server.scene).toBe('b');
    expect(saver.hasUnsavedChanges()).toBe(false);
  });

  it('does not save what was just loaded, so a second tab never makes the first one stale', async () => {
    const { saver, send } = setup();
    saver.open('p1', 4);
    saver.notifyChange();
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(send).not.toHaveBeenCalled();
  });

  it('waits for the user while autosave is off', async () => {
    const { saver, send, local, edit } = setup();
    saver.open('p1', 0);
    local.autosave = false;
    edit('a');
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(send).not.toHaveBeenCalled();
    expect(saver.hasUnsavedChanges()).toBe(true);
    expect(await saver.save()).toBe('saved');
  });

  it('saves again an edit that came while a save was running, based on that save', async () => {
    const { saver, send, server, hold, edit } = setup();
    saver.open('p1', 0);
    edit('a');
    const release = hold();
    await vi.advanceTimersByTimeAsync(DELAY);
    edit('b');
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await vi.runAllTimersAsync();
    expect(send.mock.calls).toEqual([['p1', 0], ['p1', 1]]);
    expect(server.scene).toBe('b');
  });
});

describe('a project opened with work that is not saved yet', () => {
  it('has unsaved changes until the first save', async () => {
    const { saver, server } = setup();
    saver.open('new', 0, { isSaved: false });
    expect(saver.hasUnsavedChanges()).toBe(true);
    expect(await saver.flush()).toBe(true);
    expect(server.scene).toBe('saved');
  });
});

describe('a save that is not based on the last one', () => {
  async function conflict() {
    const env = setup();
    env.saver.open('p1', 0);
    env.server.revision = 3;
    env.server.scene = 'other tab';
    env.edit('mine');
    await vi.advanceTimersByTimeAsync(DELAY);
    return env;
  }

  it('reports the conflict and saves nothing until the user decides', async () => {
    const { saver, server, local, send, edit } = await conflict();
    expect(local.state).toEqual({ isSaving: false, hasConflict: true });
    expect(local.errors).toEqual([]);
    edit('mine, more');
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(await saver.save()).toBe('conflict');
    expect(await saver.flush()).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(server.scene).toBe('other tab');
    expect(saver.hasUnsavedChanges()).toBe(true);
  });

  it('overwrites the other version when asked to, and goes on saving', async () => {
    const { saver, server, local, edit } = await conflict();
    expect(await saver.overwrite()).toBe('saved');
    expect(server).toEqual({ revision: 4, scene: 'mine' });
    expect(local.state?.hasConflict).toBe(false);
    edit('mine, more');
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(server).toEqual({ revision: 5, scene: 'mine, more' });
  });

  it('asks again when yet another save came first', async () => {
    const { saver, server, local } = await conflict();
    server.revision = 9;
    expect(await saver.overwrite()).toBe('conflict');
    expect(local.state?.hasConflict).toBe(true);
    expect(server.scene).toBe('other tab');
  });
});

describe('failures and leaving', () => {
  it('keeps the change unsaved and tells why, then saves it with the next attempt', async () => {
    const { saver, send, local, edit } = setup();
    saver.open('p1', 0);
    send.mockRejectedValueOnce(new Error('offline'));
    edit('a');
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(local.errors).toEqual([new Error('offline')]);
    expect(local.state).toEqual({ isSaving: false, hasConflict: false });
    expect(await saver.flush()).toBe(true);
  });

  it('tries again quietly while another save of the same user is still on the server (429)', async () => {
    const { saver, send, local, server } = setup();
    saver.open('p1', 0);
    local.scene = 'a';
    const busy = () => new ApiError('Another save is on its way', 429, 'rate_limited');
    send.mockRejectedValueOnce(busy()).mockRejectedValueOnce(busy());
    const outcome = saver.save();
    await vi.advanceTimersByTimeAsync(SCENE_SAVE.BUSY_RETRY_DELAY_MS * SCENE_SAVE.BUSY_RETRY_ATTEMPTS);
    expect(await outcome).toBe('saved');
    expect(send).toHaveBeenCalledTimes(3);
    expect(local.errors).toEqual([]);
    expect(server.scene).toBe('a');
  });

  it('reports a server that stays busy after the retries', async () => {
    const { saver, send, local } = setup();
    saver.open('p1', 0);
    local.scene = 'a';
    send.mockRejectedValue(new ApiError('Another save is on its way', 429, 'rate_limited'));
    const outcome = saver.save();
    await vi.advanceTimersByTimeAsync(SCENE_SAVE.BUSY_RETRY_DELAY_MS * (SCENE_SAVE.BUSY_RETRY_ATTEMPTS + 1));
    expect(await outcome).toBe('failed');
    expect(send).toHaveBeenCalledTimes(SCENE_SAVE.BUSY_RETRY_ATTEMPTS + 1);
    expect(local.errors).toHaveLength(1);
  });

  it('a save that could not send everything leaves the scene unsaved', async () => {
    const { saver, send } = setup();
    saver.open('p1', 0);
    send.mockResolvedValueOnce({ saveRevision: 1, fingerprint: null as never });
    expect(await saver.save()).toBe('saved');
    expect(saver.hasUnsavedChanges()).toBe(true);
    send.mockResolvedValueOnce({ saveRevision: 2, fingerprint: 'saved' });
    expect(await saver.flush()).toBe(true);
    expect(send.mock.calls.map(([, base]) => base)).toEqual([0, 1]);
  });

  it('a save that ends after the project was closed changes nothing here', async () => {
    const { saver, local, hold, edit } = setup();
    saver.open('p1', 0);
    edit('a');
    const release = hold();
    const saving = saver.save();
    saver.close();
    saver.open('p2', 7);
    release();
    await saving;
    expect(saver.hasUnsavedChanges()).toBe(false);
    edit('b');
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(local.state?.hasConflict).toBe(true); // p2 is saved on its own revision, 7
  });

  it('flush sends nothing when everything is saved', async () => {
    const { saver, send } = setup();
    expect(await saver.flush()).toBe(true);
    saver.open('p1', 0);
    expect(await saver.flush()).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});
