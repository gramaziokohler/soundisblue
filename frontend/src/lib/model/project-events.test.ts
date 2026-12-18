import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource } from '@/lib/model/fake-event-source';
import { connectProjectEvents, type ProjectEventsStatus } from '@/lib/model/project-events';
import type { ProjectBusyReason } from '@/types';
import { PROJECT_EVENTS } from '@/utils/constants';

function connect() {
  const sources: FakeEventSource[] = [];
  const heads: number[] = [];
  const statuses: ProjectEventsStatus[] = [];
  const busyReasons: (ProjectBusyReason | undefined)[] = [];
  const connection = connectProjectEvents({
    open: () => {
      const source = new FakeEventSource();
      sources.push(source);
      return source;
    },
    onHead: (revision) => heads.push(revision),
    onStatus: (status, busyReason) => {
      statuses.push(status);
      if (status === 'busy') busyReasons.push(busyReason);
    },
  });
  return { connection, sources, heads, statuses, busyReasons, latest: () => sources[sources.length - 1] };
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

  describe('when the server refuses the stream', () => {
    const RETRY_MS = 30_000;

    it('says busy with the reason, and lets go of the source', () => {
      const { latest, statuses, busyReasons } = connect();
      latest().busy('too_many_tabs', RETRY_MS);
      expect(statuses).toEqual(['connecting', 'busy']);
      expect(busyReasons).toEqual(['too_many_tabs']);
      expect(latest().closed).toBe(true);
    });

    it('asks again after retry_ms plus a random share of it, at most half', () => {
      const random = vi.spyOn(Math, 'random');
      for (const [draw, wait] of [[0, RETRY_MS], [0.5, 1.25 * RETRY_MS], [0.999, 1.4995 * RETRY_MS]] as const) {
        random.mockReturnValue(draw);
        const { sources, latest } = connect();
        latest().busy('server_busy', RETRY_MS);
        vi.advanceTimersByTime(Math.round(wait) - 1);
        expect(sources).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(sources).toHaveLength(2);
      }
      random.mockRestore();
    });

    it('does not let refusals grow the delay of errors', () => {
      const { sources, latest } = connect();
      latest().emit('error'); // one failure: the next error would wait twice as long
      vi.advanceTimersByTime(PROJECT_EVENTS.BASE_DELAY_MS);
      for (let n = 0; n < 4; n++) {
        latest().busy('server_busy', RETRY_MS);
        latest().emit('error'); // the response ended: the browser reports it, the busy retry stands
        vi.advanceTimersByTime(RETRY_MS * (1 + PROJECT_EVENTS.BUSY_JITTER));
      }
      expect(sources).toHaveLength(6);
      latest().emit('error');
      vi.advanceTimersByTime(2 * PROJECT_EVENTS.BASE_DELAY_MS);
      expect(sources).toHaveLength(7); // as after the one failure before, not after the refusals
    });

    it('opens again when room is free, and the notice ends with the head', () => {
      const { latest, statuses, heads } = connect();
      latest().busy('server_busy', RETRY_MS);
      vi.advanceTimersByTime(RETRY_MS * (1 + PROJECT_EVENTS.BUSY_JITTER));
      latest().head(3);
      expect(statuses).toEqual(['connecting', 'busy', 'open']);
      expect(heads).toEqual([3]);
    });

    it('waits the fallback when the refusal cannot be read, and treats an unknown reason as a full server', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const random = vi.spyOn(Math, 'random').mockReturnValue(0);
      const { sources, latest, busyReasons } = connect();
      latest().emit('busy', '{broken');
      expect(busyReasons).toEqual(['server_busy']);
      vi.advanceTimersByTime(PROJECT_EVENTS.BUSY_RETRY_FALLBACK_MS);
      expect(sources).toHaveLength(2);
      latest().busy('something_new', -5);
      expect(busyReasons).toEqual(['server_busy', 'server_busy']);
      vi.advanceTimersByTime(PROJECT_EVENTS.BUSY_RETRY_FALLBACK_MS);
      expect(sources).toHaveLength(3);
      random.mockRestore();
      warn.mockRestore();
    });

    it('stops asking when closed or when asked to connect now', () => {
      const { connection, sources, latest } = connect();
      latest().busy('server_busy', RETRY_MS);
      connection.reconnect();
      expect(sources).toHaveLength(2);
      vi.advanceTimersByTime(2 * RETRY_MS);
      expect(sources).toHaveLength(2); // the timer of the refusal is gone
      latest().busy('server_busy', RETRY_MS);
      connection.close();
      vi.advanceTimersByTime(2 * RETRY_MS);
      expect(sources).toHaveLength(2);
    });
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
