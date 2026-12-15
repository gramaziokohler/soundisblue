import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource } from '@/lib/model/fake-event-source';
import { connectProjectEvents, type ProjectEventsStatus } from '@/lib/model/project-events';
import { PROJECT_EVENTS } from '@/utils/constants';

function connect() {
  const sources: FakeEventSource[] = [];
  const heads: number[] = [];
  const statuses: ProjectEventsStatus[] = [];
  const connection = connectProjectEvents({
    open: () => {
      const source = new FakeEventSource();
      sources.push(source);
      return source;
    },
    onHead: (revision) => heads.push(revision),
    onStatus: (status) => statuses.push(status),
  });
  return { connection, sources, heads, statuses, latest: () => sources[sources.length - 1] };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('connectProjectEvents', () => {
  it('hands on the head of a new connection at once', () => {
    const { latest, heads, statuses } = connect();
    latest().head(4);
    expect(heads).toEqual([4]);
    expect(statuses).toEqual(['connecting', 'open']);
  });

  it('says nothing for a project without a model', () => {
    const { latest, heads, statuses } = connect();
    latest().head(null);
    expect(heads).toEqual([]);
    expect(statuses).toEqual(['connecting', 'open']);
  });

  it('acts once on a burst, on its newest revision', () => {
    const { latest, heads } = connect();
    latest().head(1);
    latest().revision(2);
    latest().revision(4);
    latest().revision(3);
    expect(heads).toEqual([1]);
    vi.advanceTimersByTime(PROJECT_EVENTS.BURST_WINDOW_MS);
    expect(heads).toEqual([1, 4]);
  });

  it('is not starved by revisions that never pause', () => {
    const { latest, heads } = connect();
    for (let revision = 1; revision <= 10; revision++) {
      latest().revision(revision);
      vi.advanceTimersByTime(PROJECT_EVENTS.BURST_WINDOW_MS / 4);
    }
    expect(heads).toEqual([4, 8]);
  });

  it('reconnects with growing delays, and starts over once a head has arrived', () => {
    const { sources, latest, statuses } = connect();
    const { BASE_DELAY_MS } = PROJECT_EVENTS;
    for (const delay of [BASE_DELAY_MS, 2 * BASE_DELAY_MS, 4 * BASE_DELAY_MS]) {
      const before = sources.length;
      latest().emit('error');
      expect(latest().closed).toBe(true);
      vi.advanceTimersByTime(delay - 1);
      expect(sources).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(sources).toHaveLength(before + 1);
    }
    expect(statuses[statuses.length - 1]).toBe('reconnecting');
    latest().head(1);
    latest().emit('error');
    vi.advanceTimersByTime(BASE_DELAY_MS);
    expect(sources).toHaveLength(5);
  });

  it('never waits longer than the maximum', () => {
    const { sources, latest } = connect();
    for (let i = 0; i < 12; i++) {
      latest().emit('error');
      vi.advanceTimersByTime(PROJECT_EVENTS.MAX_DELAY_MS);
    }
    expect(sources).toHaveLength(13);
  });

  it('connects again on demand, once', () => {
    const { connection, sources, heads } = connect();
    sources[0].emit('error');
    connection.reconnect();
    expect(sources).toHaveLength(2);
    vi.advanceTimersByTime(PROJECT_EVENTS.MAX_DELAY_MS);
    expect(sources).toHaveLength(2);
    sources[0].head(9); // late event of the replaced connection
    expect(heads).toEqual([]);
  });

  it('ends completely on close', () => {
    const { connection, sources, heads } = connect();
    sources[0].revision(2);
    connection.close();
    sources[0].head(3);
    sources[0].emit('error');
    connection.reconnect();
    vi.advanceTimersByTime(PROJECT_EVENTS.MAX_DELAY_MS);
    expect(sources[0].closed).toBe(true);
    expect(sources).toHaveLength(1);
    expect(heads).toEqual([]);
  });

  it('skips an event it cannot read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { latest, heads } = connect();
    latest().emit('model.revision', '{broken');
    latest().revision(2);
    vi.advanceTimersByTime(PROJECT_EVENTS.BURST_WINDOW_MS);
    expect(heads).toEqual([2]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
