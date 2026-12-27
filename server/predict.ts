export interface PredictionInput {
  /** Purchase timestamps (ISO strings or epoch ms), any order. */
  purchaseDates: Array<string | number>;
  /** Manual cycle in days, used until enough history exists. */
  cycleDays: number | null;
  /** Last bought date (YYYY-MM-DD) for the manual cycle. */
  lastBoughtDate: string | null;
  now?: Date;
}

export interface Prediction {
  source: 'history' | 'manual';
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
 * Predict when an item will run out.
 *
 * - With at least two purchase intervals (three purchases on different
 *   days), the learned median interval wins over the manual cycle.
 * - Same-day purchases are collapsed so they do not create a 0-day cycle.
 * - Otherwise the manual cycle + last bought date is used.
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

  let cycleDays: number | null = null;
  let lastBoughtMs: number | null = null;
  let source: Prediction['source'] | null = null;

  if (days.length >= 3) {
    const intervals: number[] = [];
    for (let i = 1; i < days.length; i += 1) {
      intervals.push(days[i] - days[i - 1]);
    }
    cycleDays = Math.max(1, Math.round(median(intervals)));
    lastBoughtMs = days[days.length - 1] * DAY_MS;
    source = 'history';
  } else if (input.cycleDays !== null && input.cycleDays > 0) {
    const manualLast = input.lastBoughtDate
      ? toTime(`${input.lastBoughtDate}T00:00:00.000Z`)
      : times.length > 0
        ? times[times.length - 1]
        : null;
    if (manualLast !== null) {
      cycleDays = input.cycleDays;
      lastBoughtMs = manualLast;
      source = 'manual';
    }
  }

  if (cycleDays === null || lastBoughtMs === null || source === null) {
    return null;
  }

  const dueMs = lastBoughtMs + cycleDays * DAY_MS;
  const daysLeft = Math.ceil((dueMs - now.getTime()) / DAY_MS);
  return {
    source,
    cycleDays,
    lastBoughtAt: new Date(lastBoughtMs).toISOString(),
    dueAt: new Date(dueMs).toISOString(),
    daysLeft,
    soon: daysLeft <= 3,
  };
}
