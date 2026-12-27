export interface PredictionInput {
  /** Purchase timestamps (ISO strings or epoch ms), any order. */
  purchaseDates: Array<string | number>;
  now?: Date;
}

export interface Prediction {
  source: 'history';
  cycleDays: number;
  lastBoughtAt: string;
  dueAt: string;
  daysLeft: number;
  /** True when due within 3 days or overdue. */
  soon: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function toTime(value: string | number): number | null {
  const time = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Predict when an item will run out from actual purchase intervals only.
 *
 * Guide cycle days shown for candidates are intentionally not an input:
 * they are a rough reference for display and must not affect prediction.
 * At least two purchases on different days (one interval) are required.
 * Same-day purchases are collapsed so they do not create a 0-day cycle.
 */
export function predict(input: PredictionInput): Prediction | null {
  const now = input.now ?? new Date();
  const times = input.purchaseDates
    .map(toTime)
    .filter((t): t is number => t !== null)
    .sort((a, b) => a - b);

  // Collapse purchases on the same calendar day (UTC) into one.
  const days: number[] = [];
  for (const time of times) {
    const day = Math.floor(time / DAY_MS);
    if (days.length === 0 || days[days.length - 1] !== day) {
      days.push(day);
    }
  }

  if (days.length < 2) {
    return null;
  }

  const intervals: number[] = [];
  for (let i = 1; i < days.length; i += 1) {
    intervals.push(days[i] - days[i - 1]);
  }
  const cycleDays = Math.max(1, Math.round(median(intervals)));
  const lastBoughtMs = days[days.length - 1] * DAY_MS;
  const dueMs = lastBoughtMs + cycleDays * DAY_MS;
  const daysLeft = Math.ceil((dueMs - now.getTime()) / DAY_MS);

  return {
    source: 'history',
    cycleDays,
    lastBoughtAt: new Date(lastBoughtMs).toISOString(),
    dueAt: new Date(dueMs).toISOString(),
    daysLeft,
    soon: daysLeft <= 3,
  };
}
