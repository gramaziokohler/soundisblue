import { describe, expect, it } from 'vitest';
import { formatClockLength, sceneSummaryLine } from './sceneSummary';

describe('formatClockLength', () => {
  it('writes minutes and two-digit seconds', () => {
    expect(formatClockLength(30_000)).toBe('0:30');
    expect(formatClockLength(125_000)).toBe('2:05');
    expect(formatClockLength(0)).toBe('0:00');
  });
});

describe('sceneSummaryLine', () => {
  it('joins the space type, the count and the length', () => {
    expect(sceneSummaryLine({ spaceType: ' Cafe ', soundCount: 12, durationMs: 30_000 })).toBe('Cafe · 12 sounds · 0:30');
  });

  it('writes one sound in the singular', () => {
    expect(sceneSummaryLine({ spaceType: '', soundCount: 1, durationMs: null })).toBe('1 sound');
  });

  it('omits the parts that are unknown', () => {
    expect(sceneSummaryLine({ spaceType: 'Cafe', soundCount: 0, durationMs: null })).toBe('Cafe');
    expect(sceneSummaryLine({ spaceType: '', soundCount: 3, durationMs: 60_000 })).toBe('3 sounds · 1:00');
    expect(sceneSummaryLine({ spaceType: '', soundCount: 0, durationMs: null })).toBe('');
  });
});
