import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { followOpenProject, useProjectEvents } from '@/hooks/useProjectEvents';
import { FakeEventSource } from '@/lib/model/fake-event-source';
import type { ProjectEventsStatus } from '@/lib/model/project-events';
import { apiService } from '@/services/api';
import { useModelStore, useShareViewStore } from '@/store';
import type { ProjectInfo } from '@/types';

const project = (id: string): ProjectInfo => ({
  project_id: id, name: id, save_revision: 1, model_revision: 1, import_units: null, import_up_axis: null,
  model_bytes: 0, created_at: '', updated_at: '',
});

let sources: { projectId: string; source: FakeEventSource }[] = [];
/** Stands in for `new EventSource(url)`. */
function openSource(url: string) {
  const source = new FakeEventSource();
  sources.push({ projectId: url.split('/').slice(-2)[0], source });
  return source;
}

beforeEach(() => {
  sources = [];
  vi.stubGlobal('EventSource', openSource);
  vi.spyOn(apiService, 'getProjectVersions').mockResolvedValue([]);
  useModelStore.getState().openProject(null);
});
afterEach(() => { useShareViewStore.setState({ isShareView: false }); });

describe('followOpenProject', () => {
  it('feeds the head of the open project into the store', () => {
    useModelStore.getState().openProject(project('p1'));
    const statuses: ProjectEventsStatus[] = [];
    const connection = followOpenProject((status) => statuses.push(status));
    sources[0].source.head(4);
    expect(useModelStore.getState().headRevision).toBe(4);
    expect(statuses).toEqual(['connecting', 'open']);
    connection.close();
  });

  it('changes streams with the project, and keeps the one it has through other store changes', () => {
    const onStatus = vi.fn();
    const connection = followOpenProject(onStatus);
    expect(sources).toHaveLength(0);
    useModelStore.getState().openProject(project('p1'));
    useModelStore.getState().openProject({ ...project('p1'), name: 'Renamed' });
    expect(sources.map(({ projectId }) => projectId)).toEqual(['p1']);

    useModelStore.getState().openProject(project('p2'));
    expect(sources.map(({ projectId, source }) => [projectId, source.closed])).toEqual([['p1', true], ['p2', false]]);
    sources[0].source.head(9);
    expect(useModelStore.getState().headRevision).toBe(1);

    useModelStore.getState().openProject(null);
    expect(sources[1].source.closed).toBe(true);
    expect(onStatus).toHaveBeenLastCalledWith('idle');
    connection.close();
  });

  it('tells the store while the server refuses the stream, and no more once it opens', async () => {
    useModelStore.getState().openProject(project('p1'));
    const onStatus = vi.fn();
    const connection = followOpenProject(onStatus);
    expect(useModelStore.getState().eventsBusy).toBeNull();
    sources[0].source.busy('too_many_tabs', 60_000);
    expect(onStatus).toHaveBeenLastCalledWith('busy', 'too_many_tabs');
    expect(useModelStore.getState().eventsBusy).toBe('too_many_tabs');
    vi.useFakeTimers();
    try {
      connection.reconnect();
      sources[1].source.busy('server_busy', 30_000);
      expect(useModelStore.getState().eventsBusy).toBe('server_busy');
      await vi.advanceTimersByTimeAsync(45_000); // asks again, after checking the session
      expect(sources).toHaveLength(3);
      sources[2].source.head(2);
      expect(useModelStore.getState().eventsBusy).toBeNull();
      sources[2].source.busy('server_busy', 30_000);
      expect(useModelStore.getState().eventsBusy).toBe('server_busy');
    } finally {
      connection.close();
      vi.useRealTimers();
    }
    expect(useModelStore.getState().eventsBusy).toBeNull();
  });

  it('connects no more once closed', () => {
    useModelStore.getState().openProject(project('p1'));
    const connection = followOpenProject(() => {});
    connection.close();
    expect(sources[0].source.closed).toBe(true);
    useModelStore.getState().openProject(project('p2'));
    connection.reconnect();
    expect(sources).toHaveLength(1);
  });

  it('opens no stream in the share view', () => {
    useShareViewStore.setState({ isShareView: true });
    const connection = followOpenProject(() => {});
    useModelStore.getState().openProject(project('p1'));
    connection.close();
    expect(sources).toHaveLength(0);
  });
});

describe('useProjectEvents', () => {
  it('starts idle and returns state and methods', () => {
    const Probe = () => {
      const { state, methods } = useProjectEvents();
      methods.reconnect();
      return createElement('i', null, state.status);
    };
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<i>idle</i>');
  });
});
