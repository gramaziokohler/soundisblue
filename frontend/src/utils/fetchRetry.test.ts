import { describe, expect, it, vi } from 'vitest';
import { fetchRetryingNetworkErrors, irLoadErrorMessage } from './fetchRetry';
import { IR_LOAD_ERROR } from './constants';

const noSleep = () => Promise.resolve();

function okResponse(status = 200): Response {
  return new Response('x', { status });
}

describe('fetchRetryingNetworkErrors', () => {
  it('retries a network error and returns the later response', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(okResponse());
    const response = await fetchRetryingNetworkErrors('/a.wav', { fetchImpl, sleep: noSleep, retries: 2 });
    expect(response.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not retry an HTTP error response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(okResponse(404));
    const response = await fetchRetryingNetworkErrors('/a.wav', { fetchImpl, sleep: noSleep, retries: 2 });
    expect(response.status).toBe(404);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('gives up after the retry limit with the last network error', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(
      fetchRetryingNetworkErrors('/a.wav', { fetchImpl, sleep: noSleep, retries: 2 }),
    ).rejects.toThrow('Failed to fetch');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('does not retry an abort', async () => {
    const abort = new DOMException('aborted', 'AbortError');
    const fetchImpl = vi.fn().mockRejectedValue(abort);
    await expect(
      fetchRetryingNetworkErrors('/a.wav', { fetchImpl, sleep: noSleep, retries: 2 }),
    ).rejects.toBe(abort);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('waits longer before each retry', async () => {
    const delays: number[] = [];
    const sleep = (ms: number) => { delays.push(ms); return Promise.resolve(); };
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(
      fetchRetryingNetworkErrors('/a.wav', { fetchImpl, sleep, retries: 2, baseDelayMs: 100 }),
    ).rejects.toThrow();
    expect(delays).toEqual([100, 200]);
  });
});

describe('irLoadErrorMessage', () => {
  it('explains a request that got no response at all (blocked or unreachable)', () => {
    expect(irLoadErrorMessage(new TypeError('Failed to fetch'))).toBe(IR_LOAD_ERROR.NO_RESPONSE);
  });

  it('keeps the generic message for HTTP and decode errors', () => {
    expect(irLoadErrorMessage(new Error('Failed to download IR: Not Found'))).toBe(IR_LOAD_ERROR.FAILED);
    expect(irLoadErrorMessage(new DOMException('bad data', 'EncodingError'))).toBe(IR_LOAD_ERROR.FAILED);
  });
});
