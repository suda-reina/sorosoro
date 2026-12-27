import { describe, expect, it } from 'vitest';
import { predict } from '../server/predict';

describe('predict', () => {
  it('does not predict from a single purchase without guide days', () => {
    const result = predict({
      purchaseDates: ['2026-01-01T00:00:00.000Z'],
      now: new Date('2026-01-10T00:00:00.000Z'),
    });
    expect(result).toBeNull();
  });

  it('predicts from guide days until an interval exists', () => {
    const result = predict({
      purchaseDates: [],
      guideCycleDays: 14,
      lastBoughtDate: '2026-01-01',
      now: new Date('2026-01-14T00:00:00.000Z'),
    });
    expect(result?.source).toBe('guide');
    expect(result?.daysLeft).toBe(1);
    expect(result?.soon).toBe(true);
  });

  it('uses tiered soon windows', () => {
    const at = (cycle: number, daysLeft: number) => predict({
      purchaseDates: ['2026-01-01T00:00:00.000Z'],
      guideCycleDays: cycle,
      now: new Date(Date.UTC(2026, 0, 1 + cycle - daysLeft)),
    })?.soon;
    expect(at(7, 2)).toBe(false); expect(at(7, 1)).toBe(true);
    expect(at(16, 3)).toBe(false); expect(at(16, 2)).toBe(true);
    expect(at(30, 6)).toBe(false); expect(at(30, 5)).toBe(true);
  });

  it('snooze suppresses soon and skip moves due date', () => {
    const base = {
      purchaseDates: ['2026-01-01T00:00:00.000Z'],
      guideCycleDays: 14,
      now: new Date('2026-01-20T00:00:00.000Z'),
    };
    expect(predict({ ...base, snoozeUntil: '2026-01-25T00:00:00.000Z' })?.soon).toBe(false);
    const skipped = predict({ ...base, skippedDueAt: '2026-02-03T00:00:00.000Z' });
    expect(skipped?.daysLeft).toBe(14);
    expect(skipped?.soon).toBe(false);
  });

  it('predicts from a single actual purchase interval', () => {
    const result = predict({
      purchaseDates: [
        '2026-01-01T00:00:00.000Z',
        '2026-01-15T00:00:00.000Z',
      ],
      now: new Date('2026-01-20T00:00:00.000Z'),
    });
    expect(result?.source).toBe('history');
    expect(result?.cycleDays).toBe(14);
    expect(result?.daysLeft).toBe(9);
    expect(result?.soon).toBe(false);
  });

  it('uses the median of purchase intervals', () => {
    const result = predict({
      purchaseDates: [
        '2026-01-01T00:00:00.000Z',
        '2026-01-08T00:00:00.000Z',
        '2026-01-15T00:00:00.000Z',
      ],
      now: new Date('2026-01-20T00:00:00.000Z'),
    });
    expect(result?.cycleDays).toBe(7);
    expect(result?.daysLeft).toBe(2);
    expect(result?.soon).toBe(false);
  });

  it('collapses same-day purchases', () => {
    const result = predict({
      purchaseDates: [
        '2026-01-01T01:00:00.000Z',
        '2026-01-01T14:00:00.000Z',
        '2026-01-11T00:00:00.000Z',
        '2026-01-21T00:00:00.000Z',
      ],
      now: new Date('2026-01-25T00:00:00.000Z'),
    });
    expect(result?.cycleDays).toBe(10);
  });

  it('returns null without history', () => {
    expect(predict({ purchaseDates: [] })).toBeNull();
  });

  it('marks overdue items as soon', () => {
    const result = predict({
      purchaseDates: [
        '2026-01-01T00:00:00.000Z',
        '2026-01-08T00:00:00.000Z',
      ],
      now: new Date('2026-01-20T00:00:00.000Z'),
    });
    expect(result?.daysLeft).toBeLessThan(0);
    expect(result?.soon).toBe(true);
  });
  it('flips due dates at JST midnight', () => {
    const result = predict({
      purchaseDates: [],
      guideCycleDays: 14,
      lastBoughtDate: '2026-01-01',
      now: new Date('2026-01-14T15:30:00.000Z'), // 2026-01-15 00:30 JST
    });
    expect(result?.daysLeft).toBe(0);
  });
});
