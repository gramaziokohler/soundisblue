import { describe, expect, it, vi } from 'vitest';
import { createTermsRecorder } from '@/lib/auth/termsAcceptance';

function setup(accept: () => Promise<void> = async () => undefined) {
  const deps = {
    accept: vi.fn(accept),
    onRecorded: vi.fn(),
    warn: vi.fn(),
  };
  return { deps, record: createTermsRecorder(deps) };
}

describe('createTermsRecorder', () => {
  it('records the acceptance once and tells the caller', async () => {
    const { deps, record } = setup();
    await record();
    expect(deps.accept).toHaveBeenCalledTimes(1);
    expect(deps.onRecorded).toHaveBeenCalledTimes(1);
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it('sends one request however often it is asked (re-renders, strict mode, remounts)', async () => {
    let finish: () => void = () => undefined;
    const { deps, record } = setup(() => new Promise<void>((resolve) => (finish = resolve)));
    const calls = [record(), record(), record()];
    finish();
    await Promise.all(calls);
    await record();
    expect(deps.accept).toHaveBeenCalledTimes(1);
    expect(deps.onRecorded).toHaveBeenCalledTimes(1);
  });

  it('logs a failure, never throws, and waits for the next page load to try again', async () => {
    const { deps, record } = setup(() => Promise.reject(new Error('offline')));
    await expect(record()).resolves.toBeUndefined();
    expect(deps.onRecorded).not.toHaveBeenCalled();
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(String(deps.warn.mock.calls[0][0])).toMatch(/^\[account\]/);
    await record();
    expect(deps.accept).toHaveBeenCalledTimes(1);
  });

  it('a new page load (a new recorder) tries again', async () => {
    const first = setup(() => Promise.reject(new Error('offline')));
    await first.record();
    const second = setup();
    await second.record();
    expect(second.deps.accept).toHaveBeenCalledTimes(1);
    expect(second.deps.onRecorded).toHaveBeenCalledTimes(1);
  });
});
