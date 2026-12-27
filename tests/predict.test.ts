import { describe, expect, it } from 'vitest';
import { predict } from '../server/predict';

describe('predict', () => {
  it('uses manual cycle until enough history exists', () => {
    const result = predict({
      purchaseDates: ['2026-01-01T00:00:00.000Z'],
      cycleDays: 14,
      lastBoughtDate: '2026-01-01',
      now: new Date('2026-01-10T00:00:00.000Z'),
    });
    expect(result?.source).toBe('manual');
    expect(result?.daysLeft).toBe(5);
    expect(result?.soon).toBe(false);
  });

  it('prefers learned history over manual cycle', () => {
    const result = predict({
      purchaseDates: [
        '2026-01-01T00:00:00.000Z',
        '2026-01-08T00:00:00.000Z',
        '2026-01-15T00:00:00.000Z',
      ],
      cycleDays: 30,
      lastBoughtDate: '2026-01-15',
      now: new Date('2026-01-20T00:00:00.000Z'),
    });
    expect(result?.source).toBe('history');
    expect(result?.cycleDays).toBe(7);
    expect(result?.daysLeft).toBe(2);
    expect(result?.soon).toBe(true);
  });

  it('collapses same-day purchases', () => {
    const result = predict({
      purchaseDates: [
        '2026-01-01T01:00:00.000Z',
        '2026-01-01T20:00:00.000Z',
        '2026-01-11T00:00:00.000Z',
        '2026-01-21T00:00:00.000Z',
      ],
      cycleDays: null,
      lastBoughtDate: null,
      now: new Date('2026-01-25T00:00:00.000Z'),
    });
    expect(result?.cycleDays).toBe(10);
  });

  it('returns null without cycle or history', () => {
    expect(
      predict({ purchaseDates: [], cycleDays: null, lastBoughtDate: null }),
    ).toBeNull();
  });

  it('marks overdue items as soon', () => {
    const result = predict({
      purchaseDates: [],
      cycleDays: 7,
      lastBoughtDate: '2026-01-01',
      now: new Date('2026-01-20T00:00:00.000Z'),
    });
    expect(result?.daysLeft).toBeLessThan(0);
    expect(result?.soon).toBe(true);
  });
});
