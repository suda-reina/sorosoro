import { describe, expect, it } from 'vitest';
import { predict } from '../server/predict';

describe('predict', () => {
  it('does not predict from a single purchase', () => {
    // Guide cycle days are display-only and are not an input, so one
    // purchase (no interval yet) cannot produce a prediction.
    const result = predict({
      purchaseDates: ['2026-01-01T00:00:00.000Z'],
      now: new Date('2026-01-10T00:00:00.000Z'),
    });
    expect(result).toBeNull();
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
});
