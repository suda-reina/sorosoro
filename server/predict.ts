export interface PredictionInput {
  purchaseDates: Array<string | number>;
  guideCycleDays?: number | null;
  lastBoughtDate?: string | null;
  snoozeUntil?: string | null;
  skippedDueAt?: string | null;
  now?: Date;
}

export interface Prediction {
  source: 'history' | 'guide';
  cycleDays: number;
  lastBoughtAt: string;
  dueAt: string;
  daysLeft: number;
  soon: boolean;
  snoozeUntil: string | null;
  skippedDueAt: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function toTime(value: string | number): number | null {
  const time = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}
/** Calendar day number in Asia/Tokyo, so due dates flip at JST midnight. */
function tokyoDayNumber(time: number): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(time));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Math.floor(Date.UTC(get('year'), get('month') - 1, get('day')) / DAY_MS);
}
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
/** Days before due date at which an item appears as そろそろ. */
export function soonWindowDays(cycleDays: number): number {
  if (cycleDays <= 7) return 1;
  if (cycleDays <= 16) return 2;
  if (cycleDays <= 29) return Math.max(3, Math.round(cycleDays * 0.15));
  return 5;
}

/**
 * Actual purchase intervals take priority. Until an interval exists,
 * last-bought date + guide days is used. Snooze suppresses soon until
 * its date; skip moves the due date to the stored next-cycle date.
 */
export function predict(input: PredictionInput): Prediction | null {
  const now = input.now ?? new Date();
  const times = input.purchaseDates.map(toTime).filter((t): t is number => t !== null).sort((a, b) => a - b);
  const days: number[] = [];
  for (const time of times) {
    const day = tokyoDayNumber(time);
    if (days.length === 0 || days[days.length - 1] !== day) days.push(day);
  }
  let cycleDays: number | null = null;
  let source: Prediction['source'] = 'guide';
  let lastBoughtMs: number | null = days.length ? days[days.length - 1] * DAY_MS : null;
  if (days.length >= 2) {
    const intervals: number[] = [];
    for (let i = 1; i < days.length; i += 1) intervals.push(days[i] - days[i - 1]);
    cycleDays = Math.max(1, Math.round(median(intervals)));
    source = 'history';
  } else if (input.guideCycleDays && input.guideCycleDays >= 1) {
    cycleDays = Math.round(input.guideCycleDays);
    if (lastBoughtMs === null && input.lastBoughtDate) {
      const parsed = Date.parse(`${input.lastBoughtDate}T00:00:00.000Z`);
      if (Number.isFinite(parsed)) lastBoughtMs = parsed;
    }
  }
  if (cycleDays === null || lastBoughtMs === null) return null;
  let dueMs = lastBoughtMs + cycleDays * DAY_MS;
  const skippedMs = input.skippedDueAt ? Date.parse(input.skippedDueAt) : NaN;
  const skipped = Number.isFinite(skippedMs) && skippedMs > dueMs;
  if (skipped) dueMs = skippedMs;
  const daysLeft = tokyoDayNumber(dueMs) - tokyoDayNumber(now.getTime());
  const snoozeMs = input.snoozeUntil ? Date.parse(input.snoozeUntil) : NaN;
  const snoozed = Number.isFinite(snoozeMs) && snoozeMs > now.getTime();
  return {
    source,
    cycleDays,
    lastBoughtAt: new Date(lastBoughtMs).toISOString(),
    dueAt: new Date(dueMs).toISOString(),
    daysLeft,
    soon: !snoozed && daysLeft <= soonWindowDays(cycleDays),
    snoozeUntil: snoozed ? new Date(snoozeMs).toISOString() : null,
    skippedDueAt: skipped ? new Date(skippedMs).toISOString() : null,
  };
}
