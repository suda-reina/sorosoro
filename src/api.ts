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

export interface Store {
  id: string;
  name: string;
  emoji: string;
}

export interface Item {
  id: string;
  storeId: string | null;
  favoriteId: string | null;
  name: string;
  memo: string;
  createdAt: string;
  addedByName: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
}

export interface Favorite {
  id: string;
  storeId: string | null;
  name: string;
  emoji: string;
  cycleDays: number | null;
  lastBoughtDate: string | null;
  snoozeUntil: string | null;
  skippedDueAt: string | null;
  prediction: Prediction | null;
}

export interface HouseholdSummary {
  id: string;
  name: string;
  role: 'owner' | 'member';
  memberCount: number;
}

export interface AppState {
  me: { id: string; displayName: string };
  households: HouseholdSummary[];
  selected: {
    id: string;
    name: string;
    role: 'owner' | 'member';
    stores: Store[];
    items: Item[];
    favorites: Favorite[];
    recentBought: Array<{
      id: string;
      name: string;
      memo: string;
      boughtAt: string;
      boughtByName: string | null;
      storeId: string | null;
      storeName: string | null;
    }>;
    frequentSuggestions: Array<{
      name: string;
      normalizedName: string;
      storeId: string | null;
      storeName: string | null;
      purchaseCount: number;
      lastBoughtAt: string;
    }>;
    members: Array<{ id: string; displayName: string; role: string }>;
  } | null;
}

const TOKEN_KEY = 'sorosoro:token';
const HOUSEHOLD_KEY = 'sorosoro:householdId';

export function savedHouseholdId(): string | null {
  return localStorage.getItem(HOUSEHOLD_KEY);
}

export function saveHouseholdId(id: string) {
  localStorage.setItem(HOUSEHOLD_KEY, id);
}

async function ensureToken(): Promise<string> {
  const existing = localStorage.getItem(TOKEN_KEY);
  if (existing) return existing;
  const response = await fetch('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!response.ok) throw new Error('セッションを作成できませんでした');
  const data = (await response.json()) as { token: string };
  localStorage.setItem(TOKEN_KEY, data.token);
  return data.token;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await ensureToken();
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? '通信に失敗しました');
  }
  return data;
}
