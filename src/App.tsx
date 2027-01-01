import {
  useCallback, useEffect, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react';
import {
  BellRing, Check, History, House, ListChecks, MessageSquarePlus, Minus, Pencil,
  LayoutGrid, Plus, RotateCcw, Search, Settings, Store as StoreIcon, Trash2, UserRound, X, ChevronDown, Copy, Users,
} from 'lucide-react';
import { api, savedHouseholdId, saveHouseholdId, type AppState, type Favorite, type Item } from './api';
import { inviteLink, normalizeInviteCode, takeJoinParam } from './invite';
import { CANDIDATE_VISIBLE_LIMIT, orderFavoriteCandidates, type FavoriteCandidate } from './candidates';

const STORE_CANDIDATES = ['スーパー', 'ドラッグストア', '100均', 'コンビニ', 'ホームセンター', 'ネット'];
const FAVORITE_CANDIDATES: FavoriteCandidate[] = [
  { name: 'ティッシュ', cycleDays: 14 },
  { name: 'トイレットペーパー', cycleDays: 21 },
  { name: 'ゴミ袋', cycleDays: 30 },
  { name: '洗剤', cycleDays: 45 },
  { name: 'シャンプー', cycleDays: 45 },
  { name: '歯磨き粉', cycleDays: 45 },
  { name: 'ハンドソープ', cycleDays: 30 },
  { name: 'スポンジ', cycleDays: 21 },
  { name: '牛乳', cycleDays: 5 },
  { name: '卵', cycleDays: 7 },
  { name: '米', cycleDays: 30 },
  { name: '電池', cycleDays: 90 },
];

type Tab = 'list' | 'favorites' | 'history';
type HistoryItem = NonNullable<AppState['selected']>['recentBought'][number];
type Store = NonNullable<AppState['selected']>['stores'][number];
type Selected = NonNullable<AppState['selected']>;

const normalize = (name: string) => name.trim().toLocaleLowerCase('ja-JP');
function daysText(daysLeft: number): string {
  if (daysLeft < 0) return `${-daysLeft}日過ぎ`;
  if (daysLeft === 0) return '今日';
  return `あと${daysLeft}日`;
}
function soonText(daysLeft: number): string {
  if (daysLeft < 0) return `${-daysLeft}日過ぎてる`;
  if (daysLeft === 0) return '今日なくなりそう';
  return `あと${daysLeft}日でなくなりそう`;
}
function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.getMonth() + 1}/${d.getDate()}`;
}
function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '日付不明';
  const now = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400000);
  const base = `${d.getMonth() + 1}月${d.getDate()}日（${'日月火水木金土'[d.getDay()]}）`;
  if (diff === 0) return `今日 ${base}`;
  if (diff === 1) return `昨日 ${base}`;
  return d.getFullYear() === now.getFullYear() ? base : `${d.getFullYear()}年${base}`;
}
function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
}


function newTempId(): string {
  return `tmp-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}
function soonWindowDays(cycleDays: number): number {
  if (cycleDays <= 7) return 1;
  if (cycleDays <= 16) return 2;
  if (cycleDays <= 29) return Math.max(3, Math.round(cycleDays * 0.15));
  return 5;
}
/** Local approximation of the server guide prediction for optimistic display. */
function guidePrediction(
  cycleDays: number | null, lastBoughtDate: string | null,
  snoozeUntil: string | null, skippedDueAt: string | null,
): Favorite['prediction'] {
  if (!cycleDays || cycleDays < 1 || !lastBoughtDate) return null;
  const lastMs = Date.parse(`${lastBoughtDate}T00:00:00.000Z`);
  if (!Number.isFinite(lastMs)) return null;
  let dueMs = lastMs + cycleDays * 86400000;
  const skippedMs = skippedDueAt ? Date.parse(skippedDueAt) : NaN;
  const skipped = Number.isFinite(skippedMs) && skippedMs > dueMs;
  if (skipped) dueMs = skippedMs;
  const todayJst = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const todayMs = Date.parse(`${todayJst}T00:00:00.000Z`);
  const daysLeft = Math.round((dueMs - todayMs) / 86400000);
  const snoozeMs = snoozeUntil ? Date.parse(snoozeUntil) : NaN;
  const snoozed = Number.isFinite(snoozeMs) && snoozeMs > Date.now();
  return {
    source: 'guide', cycleDays,
    lastBoughtAt: new Date(lastMs).toISOString(),
    dueAt: new Date(dueMs).toISOString(),
    daysLeft,
    soon: !snoozed && daysLeft <= soonWindowDays(cycleDays),
    snoozeUntil: snoozed ? new Date(snoozeMs).toISOString() : null,
    skippedDueAt: skipped ? new Date(skippedMs).toISOString() : null,
  };
}

/** Left swipe reveals 削除, right swipe reveals 編集. */
function SwipeRow({ children, onDelete, onEdit, deleteLabel, editLabel }: {
  children: ReactNode; onDelete: () => void; onEdit: () => void;
  deleteLabel: string; editLabel: string;
}) {
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<0 | 1 | -1>(0);
  const startX = useRef<number | null>(null);
  const startOffset = useRef(0);
  const moved = useRef(false);
  const REVEAL = 88;
  const settle = (value: number) => {
    const next = value < -REVEAL / 2 ? -1 : value > REVEAL / 2 ? 1 : 0;
    setOpen(next as 0 | 1 | -1);
    setOffset(next * REVEAL);
  };
  return (
    <div className="swipe-row">
      <button type="button" className="swipe-action swipe-edit" aria-label={editLabel}
        onFocus={() => { setOpen(1); setOffset(REVEAL); }}
        onClick={() => { setOpen(0); setOffset(0); onEdit(); }}>
        <Pencil size={16} aria-hidden />編集
      </button>
      <button type="button" className="swipe-action swipe-delete" aria-label={deleteLabel}
        onFocus={() => { setOpen(-1); setOffset(-REVEAL); }}
        onClick={() => { setOpen(0); setOffset(0); onDelete(); }}>
        <Trash2 size={16} aria-hidden />削除
      </button>
      <div className="swipe-content" style={{ transform: `translateX(${offset}px)` }}
        onPointerDown={(e: ReactPointerEvent) => { startX.current = e.clientX; startOffset.current = offset; moved.current = false; }}
        onPointerMove={(e: ReactPointerEvent) => {
          if (startX.current === null) return;
          const delta = e.clientX - startX.current;
          if (Math.abs(delta) > 6) moved.current = true;
          setOffset(Math.max(-REVEAL, Math.min(REVEAL, startOffset.current + delta)));
        }}
        onPointerUp={() => { if (startX.current !== null) { startX.current = null; settle(offset); } }}
        onPointerCancel={() => { startX.current = null; settle(offset); }}
        onClickCapture={(event) => {
          if (moved.current || open !== 0) {
            event.preventDefault(); event.stopPropagation();
            moved.current = false;
            if (open !== 0) { setOpen(0); setOffset(0); }
          }
        }}>
        {children}
      </div>
    </div>
  );
}

function Sheet({ title, onClose, dirty = false, children, footer }: {
  title: string; onClose: () => void; dirty?: boolean;
  children: ReactNode; footer?: ReactNode;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [dragY, setDragY] = useState(0);
  const startY = useRef<number | null>(null);
  const requestClose = useCallback(() => {
    if (dirty) setConfirmDiscard(true); else onClose();
  }, [dirty, onClose]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') requestClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose]);
  return (
    <div className="sheet-backdrop" onClick={requestClose}>
      <section className="sheet" role="dialog" aria-modal="true" aria-label={title}
        style={{ transform: dragY ? `translateY(${dragY}px)` : undefined }}
        onClick={(event) => event.stopPropagation()}>
        <div className="sheet-handle" aria-hidden
          onPointerDown={(e) => { startY.current = e.clientY; }}
          onPointerMove={(e) => { if (startY.current !== null) setDragY(Math.max(0, e.clientY - startY.current)); }}
          onPointerUp={() => { const y = dragY; startY.current = null; setDragY(0); if (y > 70) requestClose(); }}
          onPointerCancel={() => { startY.current = null; setDragY(0); }} />
        <div className="sheet-header">
          <h2>{title}</h2>
          <button type="button" className="sheet-close" onClick={requestClose} aria-label="閉じる"><X size={18} aria-hidden /></button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-footer">{footer}</div>}
        {confirmDiscard && (
          <div className="discard-confirm" role="alertdialog" aria-label="入力した内容を保存せず閉じる？">
            <p>入力した内容を保存せず閉じる？</p>
            <div className="discard-actions">
              <button type="button" onClick={() => setConfirmDiscard(false)}>続けて入力する</button>
              <button type="button" className="danger" onClick={onClose}>保存せず閉じる</button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function DaysStepper({ value, onChange, disabled = false, label }: {
  value: number; onChange: (days: number) => void; disabled?: boolean; label: string;
}) {
  const clamp = (days: number) => Math.max(1, Math.min(365, Math.round(days) || 1));
  const [text, setText] = useState<string | null>(null);
  return (
    <span className="days-stepper">
      <button type="button" disabled={disabled} aria-label={`${label}を1日減らす`}
        onClick={() => { setText(null); onChange(clamp(value - 1)); }}><Minus size={18} aria-hidden /></button>
      <input type="number" inputMode="numeric" min={1} max={365} value={text ?? value} disabled={disabled}
        aria-label={label}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value !== '' && Number.isFinite(n)) onChange(clamp(n));
        }}
        onBlur={() => setText(null)} />
      <button type="button" disabled={disabled} aria-label={`${label}を1日増やす`}
        onClick={() => { setText(null); onChange(clamp(value + 1)); }}><Plus size={18} aria-hidden /></button>
    </span>
  );
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<Tab>('list');
  const [selectedStoreId, setSelectedStoreId] = useState<string>('all');
  const [selfOnly, setSelfOnly] = useState(false);
  const [showHouseholds, setShowHouseholds] = useState(false);
  const [showStores, setShowStores] = useState(false);
  const [householdName, setHouseholdName] = useState('うちのリスト');
  const [renameHousehold, setRenameHousehold] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [pendingJoinCode, setPendingJoinCode] = useState<string | null>(null);
  const [joiningLink, setJoiningLink] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showAddItem, setShowAddItem] = useState(false);
  const [itemName, setItemName] = useState('');
  const [itemMemo, setItemMemo] = useState('');
  const [dismissedCandidates, setDismissedCandidates] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('sorosoro:dismissed-candidates') ?? '[]'); } catch { return []; } });
  const [itemStoreId, setItemStoreId] = useState(() => localStorage.getItem('sorosoro:last-store') ?? '');
  const [itemAssigneeId, setItemAssigneeId] = useState('');
  const [alsoFavorite, setAlsoFavorite] = useState(false);
  const [assignItem, setAssignItem] = useState<Item | null>(null);
  const [assignStore, setAssignStore] = useState<{ id: string | null; label: string } | null>(null);
  const [editingItem, setEditingItem] = useState<(Item & { bought?: boolean }) | null>(null);
  const [memoDraft, setMemoDraft] = useState<{ id: string; memo: string; original: string } | null>(null);
  const [editingHistory, setEditingHistory] = useState<HistoryItem | null>(null);
  const [itemDeleteArmed, setItemDeleteArmed] = useState(false);
  const [favoriteDraft, setFavoriteDraft] = useState<{
    id: string | null; name: string; storeId: string; cycleDays: number;
    unknown: boolean; lastBoughtDate: string; snoozed: boolean;
  } | null>(null);
  const [favoriteDeleteArmed, setFavoriteDeleteArmed] = useState(false);
  const [snoozeTarget, setSnoozeTarget] = useState<Favorite | null>(null);
  const [snoozeDays, setSnoozeDays] = useState(3);
  const [storeDraft, setStoreDraft] = useState<{ id: string | null; name: string } | null>(null);
  const [storeDeleteArmed, setStoreDeleteArmed] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [householdActionArmed, setHouseholdActionArmed] = useState('');
  const [editingListName, setEditingListName] = useState(false);
  const [inviteRegenArmed, setInviteRegenArmed] = useState(false);
  const [memberRemoveArmed, setMemberRemoveArmed] = useState('');
  const [undoItemId, setUndoItemId] = useState<string | null>(null);
  const [buyingIds, setBuyingIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllChips, setShowAllChips] = useState(false);
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  const [historyVisible, setHistoryVisible] = useState(20);
  const memoInputRef = useRef<HTMLInputElement | null>(null);
  const undoTimer = useRef<number | null>(null);
  const pendingOps = useRef(0);
  const syncTimer = useRef<number | null>(null);
  const stateVersion = useRef(0);
  const entityChains = useRef(new Map<string, Promise<void>>());
  const pendingCreates = useRef(new Map<string, Promise<string | null>>());
  const pendingBuys = useRef(new Map<string, Promise<boolean>>());
  const stateRef = useRef<AppState | null>(null);
  const autoCreating = useRef(false);
  const initialLoadStarted = useRef(false);
  const [hintCount] = useState(() => {
    const count = Number(localStorage.getItem('sorosoro:hintCount') ?? '0');
    localStorage.setItem('sorosoro:hintCount', String(count + 1));
    return count;
  });
  const [soonExplained, setSoonExplained] = useState(
    () => localStorage.getItem('sorosoro:soonExplained') === '1',
  );

  stateRef.current = state;
  const selected = state?.selected ?? null;
  const multiMember = (selected?.members.length ?? 0) > 1;

  const load = useCallback(async (householdId?: string | null) => {
    const id = householdId ?? savedHouseholdId();
    const query = id ? `?householdId=${encodeURIComponent(id)}` : '';
    let data = await api<AppState>(`/api/state${query}`);
    if (!data.selected && data.households.length === 0
      && !localStorage.getItem('sorosoro:started') && !autoCreating.current) {
      autoCreating.current = true;
      try {
        const result = await api<{ id: string; inviteCode: string }>('/api/households', {
          method: 'POST', body: JSON.stringify({ name: 'うちのリスト' }),
        });
        localStorage.setItem('sorosoro:started', '1');
        saveHouseholdId(result.id);
        setInviteCode(result.inviteCode); localStorage.setItem(`sorosoro:invite:${result.id}`, result.inviteCode);
        data = await api<AppState>(`/api/state?householdId=${encodeURIComponent(result.id)}`);
      } finally {
        autoCreating.current = false;
      }
    }
    if (data.selected) localStorage.setItem('sorosoro:started', '1');
    setState(data);
    setDisplayName(data.me.displayName === 'メンバー' ? '' : data.me.displayName);
    if (data.selected) {
      saveHouseholdId(data.selected.id);
      setInviteCode(localStorage.getItem(`sorosoro:invite:${data.selected.id}`) ?? '');
      setRenameHousehold(data.selected.name);
      setItemStoreId((current) =>
        data.selected!.stores.some((store) => store.id === current)
          ? current : (data.selected!.stores[0]?.id ?? ''));
      if (data.selected.members.length <= 1) setSelfOnly(false);
    }
  }, []);

  useEffect(() => {
    // Guard against StrictMode double-invoking effects in development:
    // joining (and stripping the code from the URL) must happen once.
    if (initialLoadStarted.current) return;
    initialLoadStarted.current = true;
    const joinParam = takeJoinParam(window.location.search);
    if (!joinParam) {
      load().catch((e: Error) => setError(e.message));
      return;
    }
    // Remove the code from the address bar right away so it does not
    // stay in browser history or get re-shared by accident.
    window.history.replaceState(
      null, '',
      `${window.location.pathname}${joinParam.restSearch}${window.location.hash}`,
    );
    if (!joinParam.code.trim()) {
      // Malformed link (empty code): own list + error, no username screen.
      load()
        .catch(() => undefined)
        .then(() => setError('招待リンクが無効です。リンクが古くないか確認してね'));
      return;
    }
    void (async () => {
      // Prefill the username if this visitor already has one. Fetching
      // state directly (not load()) avoids auto-creating their own list
      // before they join the invited one.
      try {
        const data = await api<AppState>('/api/state');
        if (data.me.displayName && data.me.displayName !== 'メンバー') {
          setDisplayName(data.me.displayName);
        }
      } catch { /* join screen still works; joining creates the session */ }
      setPendingJoinCode(joinParam.code);
    })();
  }, [load]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // メモ行内編集を開いたら、キーボードに隠れない位置までスクロールする。
  // キーボード表示はアニメーション後にvisualViewportが縮むため、
  // 開いた直後だけでなく表示後・viewport変化時にも合わせ直す。
  const memoDraftId = memoDraft?.id;
  useEffect(() => {
    if (!memoDraftId) return;
    const scrollToMemo = (behavior: ScrollBehavior) => {
      memoInputRef.current?.scrollIntoView({ block: 'center', behavior });
    };
    const timers = [
      window.setTimeout(() => scrollToMemo('smooth'), 50),
      window.setTimeout(() => scrollToMemo('auto'), 400),
    ];
    let resizeTimer: number | null = null;
    const onViewportResize = () => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => scrollToMemo('auto'), 50);
    };
    window.visualViewport?.addEventListener('resize', onViewportResize);
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      if (resizeTimer) window.clearTimeout(resizeTimer);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
    };
  }, [memoDraftId]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setError('');
    try { await action(); }
    catch (e) {
      if (e instanceof Error && e.message.includes('家庭が見つかりません')) {
        try {
          await load(null);
          setError('リストを読み直したよ。もう一度押してね');
          return;
        } catch { /* fall through */ }
      }
      setError(e instanceof Error ? e.message : '失敗しました');
    }
  }, [load]);

  const isListed = useCallback((favorite: Favorite) =>
    Boolean(selected?.items.some((item) =>
      item.favoriteId === favorite.id ||
      (normalize(item.name) === normalize(favorite.name) && item.storeId === favorite.storeId))),
  [selected]);

  const soonFavorites = useMemo(() =>
    (selected?.favorites ?? [])
      .filter((favorite) => favorite.prediction?.soon && !isListed(favorite))
      .sort((a, b) => (a.prediction!.daysLeft - b.prediction!.daysLeft)),
  [selected, isListed]);

  const sortedFavorites = useMemo(() =>
    [...(selected?.favorites ?? [])].sort((a, b) => {
      const listed = Number(isListed(a)) - Number(isListed(b));
      if (listed) return listed;
      const aDays = a.prediction?.daysLeft ?? Number.POSITIVE_INFINITY;
      const bDays = b.prediction?.daysLeft ?? Number.POSITIVE_INFINITY;
      return aDays - bDays || a.name.localeCompare(b.name, 'ja-JP');
    }),
  [selected, isListed]);

  const visibleItems = useMemo(() => {
    if (!selected) return [];
    let items = selectedStoreId === 'all'
      ? selected.items
      : selected.items.filter((item) => selectedStoreId === 'undecided'
        ? item.storeId === null : item.storeId === selectedStoreId);
    if (selfOnly && state) items = items.filter((item) => item.assigneeId === state.me.id);
    const query = normalize(searchQuery);
    if (query) items = items.filter((item) =>
      normalize(item.name).includes(query) || normalize(item.memo).includes(query));
    return items;
  }, [selected, selectedStoreId, selfOnly, state, searchQuery]);

  const groupedItems = useMemo(() => {
    if (!selected) return [];
    return [
      ...selected.stores.map((store) => ({
        key: store.id, label: store.name, storeId: store.id as string | null,
        items: visibleItems.filter((item) => item.storeId === store.id),
      })),
      { key: 'undecided', label: '店未定', storeId: null as string | null,
        items: visibleItems.filter((item) => item.storeId === null) },
    ].filter((group) => group.items.length > 0);
  }, [selected, visibleItems]);

  const addSheetFavorites = useMemo(() =>
    sortedFavorites.filter((favorite) => !isListed(favorite)),
  [sortedFavorites, isListed]);

  // 候補は直近30日以内に入れたものを新しい順に優先し、次に標準候補、古いものは後ろへ
  const favoriteCandidates = useMemo(() => {
    if (!selected) return FAVORITE_CANDIDATES;
    return orderFavoriteCandidates({
      fromList: [
        ...selected.items.map((item) => ({ name: item.name, storeId: item.storeId, at: item.createdAt })),
        ...selected.recentBought.map((item) => ({ name: item.name, storeId: item.storeId, at: item.boughtAt })),
      ],
      standard: FAVORITE_CANDIDATES,
      registeredNames: selected.favorites.map((f) => f.name),
      dismissedNames: dismissedCandidates,
    });
  }, [selected, dismissedCandidates]);

  const memberName = (memberId: string | null) =>
    selected?.members.find((member) => member.id === memberId)?.displayName ?? null;

  const updateSelected = useCallback((householdId: string, mutator: (current: Selected) => Selected) => {
    stateVersion.current += 1;
    setState((prev) => {
      if (!prev?.selected || prev.selected.id !== householdId) return prev;
      return { ...prev, selected: mutator(prev.selected) };
    });
  }, []);

  const scheduleSync = useCallback((householdId: string) => {
    if (syncTimer.current) window.clearTimeout(syncTimer.current);
    syncTimer.current = window.setTimeout(() => {
      syncTimer.current = null;
      void (async () => {
        if (pendingOps.current > 0) { scheduleSync(householdId); return; }
        const version = stateVersion.current;
        try {
          const data = await api<AppState>(`/api/state?householdId=${encodeURIComponent(householdId)}`);
          // A newer optimistic change happened while fetching: do not
          // overwrite it with this snapshot, sync again once it settles.
          if (pendingOps.current > 0 || stateVersion.current !== version) {
            scheduleSync(householdId);
            return;
          }
          if (stateRef.current?.selected?.id !== householdId) return;
          if (data.selected?.id === householdId) {
            setState(data);
            saveHouseholdId(householdId);
            const storedInvite = localStorage.getItem(`sorosoro:invite:${householdId}`);
            if (storedInvite) setInviteCode(storedInvite);
          }
        } catch { /* background sync only; optimistic state stays */ }
      })();
    }, 700);
  }, []);

  function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = entityChains.current.get(key) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(task);
    entityChains.current.set(key, result.then(() => undefined, () => undefined));
    return result;
  }

  async function resolveId(id: string | null): Promise<string | null> {
    if (!id) return null;
    const pending = pendingCreates.current.get(id);
    if (!pending) return id;
    const realId = await pending;
    if (!realId) throw new Error('先の操作が失敗したため、もう一度試してね');
    return realId;
  }

  function registerCreate(tempId: string): (realId: string | null) => void {
    let resolve!: (realId: string | null) => void;
    const promise = new Promise<string | null>((res) => { resolve = res; });
    pendingCreates.current.set(tempId, promise);
    return resolve;
  }

  /**
   * Apply the change to the screen immediately, run the API in the
   * background, and roll the screen back if the API fails. A quiet
   * background re-fetch after operations settle reconciles derived
   * data (predictions, history, suggestions) without blocking the UI.
   */
  async function optimistic<T>(
    householdId: string,
    apply: () => void,
    request: () => Promise<T>,
    rollback: () => void,
    options: { notice?: string; queueKey?: string; onSuccess?: (result: T) => void } = {},
  ): Promise<T | undefined> {
    setError('');
    if (options.notice) setNotice(options.notice);
    pendingOps.current += 1;
    if (syncTimer.current) { window.clearTimeout(syncTimer.current); syncTimer.current = null; }
    apply();
    try {
      const result = options.queueKey
        ? await enqueue(options.queueKey, request)
        : await request();
      try { options.onSuccess?.(result); } catch { /* sync will reconcile */ }
      return result;
    } catch (e) {
      rollback();
      if (options.notice) setNotice('');
      if (e instanceof Error && e.message.includes('家庭が見つかりません')) {
        try {
          await load(null);
          setError('リストを読み直したよ。もう一度押してね');
          return undefined;
        } catch { /* fall through */ }
      }
      const message = e instanceof Error ? e.message : '失敗しました';
      setError(`${message}。元に戻しました`);
      return undefined;
    } finally {
      pendingOps.current -= 1;
      if (pendingOps.current === 0) scheduleSync(householdId);
    }
  }

  async function saveDisplayName() {
    if (!selected || !state || !displayName.trim()) return;
    const householdId = selected.id;
    const previousName = state.me.displayName;
    const nextName = displayName.trim();
    await optimistic(householdId, () => {
      stateVersion.current += 1;
      setState((prev) => prev ? {
        ...prev,
        me: { ...prev.me, displayName: nextName },
        selected: prev.selected ? {
          ...prev.selected,
          members: prev.selected.members.map((member) =>
            member.id === prev.me.id ? { ...member, displayName: nextName } : member),
        } : prev.selected,
      } : prev);
    }, async () => {
      await api('/api/me', { method: 'PATCH', body: JSON.stringify({ displayName: nextName }) });
    }, () => {
      stateVersion.current += 1;
      setState((prev) => prev ? {
        ...prev,
        me: { ...prev.me, displayName: previousName },
        selected: prev.selected ? {
          ...prev.selected,
          members: prev.selected.members.map((member) =>
            member.id === prev.me.id ? { ...member, displayName: previousName } : member),
        } : prev.selected,
      } : prev);
      setDisplayName(previousName === 'メンバー' ? '' : previousName);
    }, { notice: 'ユーザー名を保存しました' });
  }
  async function saveHouseholdName() {
    if (!selected || !renameHousehold.trim()) return;
    const householdId = selected.id;
    const previousName = selected.name;
    const nextName = renameHousehold.trim();
    setEditingListName(false);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({ ...current, name: nextName }));
      stateVersion.current += 1;
      setState((prev) => prev ? {
        ...prev,
        households: prev.households.map((household) =>
          household.id === householdId ? { ...household, name: nextName } : household),
      } : prev);
    }, async () => {
      await api(`/api/households/${householdId}`, {
        method: 'PATCH', body: JSON.stringify({ name: nextName }),
      });
    }, () => {
      updateSelected(householdId, (current) => ({ ...current, name: previousName }));
      stateVersion.current += 1;
      setState((prev) => prev ? {
        ...prev,
        households: prev.households.map((household) =>
          household.id === householdId ? { ...household, name: previousName } : household),
      } : prev);
      setRenameHousehold(previousName);
    });
  }
  async function saveNameIfChanged() {
    if (displayName.trim() && displayName.trim() !== state?.me.displayName) {
      await api('/api/me', { method: 'PATCH', body: JSON.stringify({ displayName: displayName.trim() }) });
    }
  }
  async function createHousehold() {
    await run(async () => {
      await saveNameIfChanged();
      const result = await api<{ id: string; inviteCode: string }>('/api/households', {
        method: 'POST', body: JSON.stringify({ name: householdName }),
      });
      saveHouseholdId(result.id);
      setInviteCode(result.inviteCode); localStorage.setItem(`sorosoro:invite:${result.id}`, result.inviteCode);
      setNotice('リストを作りました。招待コードを家族に伝えてください');
      await load(result.id);
    });
  }
  const hasUsername = Boolean(
    state?.me.displayName && state.me.displayName !== 'メンバー',
  );
  async function joinFromLink() {
    if (pendingJoinCode === null || !displayName.trim() || joiningLink) return;
    setJoiningLink(true);
    setError('');
    let result: { id: string };
    try {
      await api('/api/me', {
        method: 'PATCH', body: JSON.stringify({ displayName: displayName.trim() }),
      });
      result = await api<{ id: string }>('/api/households/join', {
        method: 'POST', body: JSON.stringify({ inviteCode: pendingJoinCode }),
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      if (message === '招待コードが見つかりません' || message === '招待コードを入力してください') {
        // Invalid/expired link: fall back to the visitor's own list
        // (auto-created on first visit) and tell them what happened.
        setPendingJoinCode(null);
        try { await load(); } catch { /* error below still applies */ }
        setError('招待リンクが無効です。リンクが古くないか確認してね');
      } else {
        // Transient failure: stay on the join screen so they can retry.
        setError(message || '参加できませんでした。もう一度試してね');
      }
      setJoiningLink(false);
      return;
    }
    saveHouseholdId(result.id);
    localStorage.setItem(
      `sorosoro:invite:${result.id}`, normalizeInviteCode(pendingJoinCode),
    );
    try {
      await load(result.id);
      setPendingJoinCode(null);
      setNotice('リストに参加しました');
    } catch (e) {
      setError(e instanceof Error ? e.message : '読み込みに失敗しました');
    } finally {
      setJoiningLink(false);
    }
  }
  async function joinHousehold() {
    if (!hasUsername && !displayName.trim()) {
      setError('ユーザー名を入れてね');
      return;
    }
    await run(async () => {
      await saveNameIfChanged();
      const result = await api<{ id: string }>('/api/households/join', {
        method: 'POST', body: JSON.stringify({ inviteCode: joinCode }),
      });
      saveHouseholdId(result.id);
      localStorage.setItem(
        `sorosoro:invite:${result.id}`, normalizeInviteCode(joinCode),
      );
      setJoinCode(''); setShowHouseholds(false);
      await load(result.id);
    });
  }
  async function addItem() {
    if (!selected || !state || !itemName.trim()) return;
    const householdId = selected.id;
    const name = itemName.trim();
    const memo = itemMemo.trim();
    const storeId = itemStoreId || null;
    const assigneeId = multiMember ? (itemAssigneeId || null) : null;
    const favoriteFlag = alsoFavorite;
    const existing = selected.items.find((item) =>
      normalize(item.name) === normalize(name) && item.storeId === storeId);
    const closeSheet = () => {
      setItemName(''); setItemMemo(''); setAlsoFavorite(false); setItemAssigneeId('');
      setShowAddItem(false);
    };
    if (existing) {
      const previousAssignee = { id: existing.assigneeId, name: existing.assigneeName };
      await optimistic(householdId, () => {
        closeSheet();
        if (assigneeId !== null) {
          updateSelected(householdId, (current) => ({
            ...current,
            items: current.items.map((item) => item.id === existing.id
              ? { ...item, assigneeId, assigneeName: memberName(assigneeId) } : item),
          }));
        }
      }, async () => {
        const realStoreId = await resolveId(storeId);
        return api<{ id: string | null; already: boolean }>(`/api/households/${householdId}/items`, {
          method: 'POST',
          body: JSON.stringify({ name, storeId: realStoreId, memo, alsoFavorite: favoriteFlag, assigneeId }),
        });
      }, () => {
        updateSelected(householdId, (current) => ({
          ...current,
          items: current.items.map((item) => item.id === existing.id
            ? { ...item, assigneeId: previousAssignee.id, assigneeName: previousAssignee.name } : item),
        }));
      }, { notice: 'すでにリストにあります', queueKey: existing.id });
      return;
    }
    const tempId = newTempId();
    const resolveCreate = registerCreate(tempId);
    const optimisticItem: Item = {
      id: tempId, storeId, favoriteId: null, name, memo,
      createdAt: new Date().toISOString(), addedByName: state.me.displayName,
      assigneeId, assigneeName: memberName(assigneeId),
    };
    const result = await optimistic(householdId, () => {
      closeSheet();
      updateSelected(householdId, (current) => ({ ...current, items: [...current.items, optimisticItem] }));
    }, async () => {
      const realStoreId = await resolveId(storeId);
      const created = await api<{ id: string | null; already: boolean }>(`/api/households/${householdId}/items`, {
        method: 'POST',
        body: JSON.stringify({ name, storeId: realStoreId, memo, alsoFavorite: favoriteFlag, assigneeId }),
      });
      if (created.already) {
        // Another member added it first; find the real row to swap in.
        const fresh = await api<AppState>(`/api/state?householdId=${encodeURIComponent(householdId)}`)
          .catch(() => null);
        const found = fresh?.selected?.items.find((item) =>
          normalize(item.name) === normalize(name) && item.storeId === realStoreId);
        return { ...created, id: found?.id ?? null, reconciled: found ?? null };
      }
      return { ...created, reconciled: null as Item | null };
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current, items: current.items.filter((item) => item.id !== tempId),
      }));
    }, {
      notice: 'リストに追加しました',
      queueKey: tempId,
      onSuccess: (created) => {
        if (created.already) {
          setNotice('すでにリストにあります');
          updateSelected(householdId, (current) => ({
            ...current,
            items: created.reconciled
              ? current.items.map((item) => item.id === tempId ? created.reconciled! : item)
              : current.items.filter((item) => item.id !== tempId),
          }));
        } else if (created.id) {
          updateSelected(householdId, (current) => ({
            ...current,
            items: current.items.map((item) => item.id === tempId ? { ...item, id: created.id! } : item),
            recentBought: current.recentBought.map((entry) =>
              entry.id === tempId ? { ...entry, id: created.id! } : entry),
          }));
          setUndoItemId((current) => current === tempId ? created.id : current);
        }
      },
    });
    resolveCreate(result?.id ?? null);
  }
  async function addFavoriteToList(favorite: Favorite) {
    if (!selected || !state || isListed(favorite)) return;
    const householdId = selected.id;
    const tempId = newTempId();
    const resolveCreate = registerCreate(tempId);
    const optimisticItem: Item = {
      id: tempId, storeId: favorite.storeId, favoriteId: favorite.id, name: favorite.name,
      memo: '', createdAt: new Date().toISOString(), addedByName: state.me.displayName,
      assigneeId: null, assigneeName: null,
    };
    const result = await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({ ...current, items: [...current.items, optimisticItem] }));
    }, async () => {
      const [realFavoriteId, realStoreId] = await Promise.all([
        resolveId(favorite.id), resolveId(favorite.storeId),
      ]);
      const created = await api<{ id: string | null; already: boolean }>(`/api/households/${householdId}/items`, {
        method: 'POST',
        body: JSON.stringify({ name: favorite.name, storeId: realStoreId, favoriteId: realFavoriteId }),
      });
      if (created.already) {
        const fresh = await api<AppState>(`/api/state?householdId=${encodeURIComponent(householdId)}`)
          .catch(() => null);
        const found = fresh?.selected?.items.find((item) =>
          normalize(item.name) === normalize(favorite.name) && item.storeId === realStoreId);
        return { ...created, id: found?.id ?? null, reconciled: found ?? null };
      }
      return { ...created, reconciled: null as Item | null };
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current, items: current.items.filter((item) => item.id !== tempId),
      }));
    }, {
      notice: `${favorite.name}をリストに入れました`,
      queueKey: tempId,
      onSuccess: (created) => {
        if (created.already) {
          setNotice('すでにリストにあります');
          updateSelected(householdId, (current) => ({
            ...current,
            items: created.reconciled
              ? current.items.map((item) => item.id === tempId ? created.reconciled! : item)
              : current.items.filter((item) => item.id !== tempId),
          }));
        } else if (created.id) {
          updateSelected(householdId, (current) => ({
            ...current,
            items: current.items.map((item) => item.id === tempId ? { ...item, id: created.id! } : item),
            recentBought: current.recentBought.map((entry) =>
              entry.id === tempId ? { ...entry, id: created.id! } : entry),
          }));
          setUndoItemId((current) => current === tempId ? created.id : current);
        }
      },
    });
    resolveCreate(result?.id ?? null);
  }
  async function buyItem(item: Item) {
    if (!selected || !state || buyingIds.has(item.id)) return;
    const householdId = selected.id;
    const index = selected.items.findIndex((entry) => entry.id === item.id);
    const linkedFavorite = selected.favorites.find((favorite) =>
      favorite.id === item.favoriteId
      || (normalize(favorite.name) === normalize(item.name) && favorite.storeId === item.storeId));
    const previousFavorite = linkedFavorite ? { ...linkedFavorite } : null;
    setBuyingIds((current) => new Set(current).add(item.id));
    try { navigator.vibrate?.(30); } catch { /* unsupported */ }
    let applied = false;
    let failed = false;
    // Start the API at tap time, in parallel with the check animation,
    // instead of after it.
    const requestPromise = optimistic(householdId, () => { /* removal after animation */ },
      async () => {
        try {
          const realId = await resolveId(item.id);
          await api(`/api/households/${householdId}/items/${realId}/buy`, {
            method: 'POST', body: JSON.stringify({}),
          });
          return true;
        } catch (e) { failed = true; throw e; }
      },
      () => {
        if (!applied) return;
        updateSelected(householdId, (current) => ({
          ...current,
          items: current.items.some((entry) => entry.id === item.id)
            ? current.items
            : [...current.items.slice(0, Math.max(0, index)), item, ...current.items.slice(Math.max(0, index))],
          recentBought: current.recentBought.filter((entry) => entry.id !== item.id),
          favorites: previousFavorite
            ? current.favorites.map((favorite) => favorite.id === previousFavorite.id ? previousFavorite : favorite)
            : current.favorites,
        }));
        setUndoItemId((current) => current === item.id ? null : current);
      }, { queueKey: item.id });
    pendingBuys.current.set(item.id, requestPromise.then((result) => result !== undefined));
    await new Promise((resolve) => window.setTimeout(resolve, 450));
    if (!failed) {
      applied = true;
      const boughtAt = new Date().toISOString();
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.filter((entry) => entry.id !== item.id),
        recentBought: [{
          id: item.id, name: item.name, memo: item.memo, boughtAt,
          boughtByName: state.me.displayName, storeId: item.storeId,
          storeName: current.stores.find((store) => store.id === item.storeId)?.name ?? null,
        }, ...current.recentBought.filter((entry) => entry.id !== item.id)].slice(0, 30),
        favorites: previousFavorite ? current.favorites.map((favorite) => {
          if (favorite.id !== previousFavorite.id || !favorite.prediction) return favorite;
          const cycleDays = favorite.prediction.cycleDays;
          return {
            ...favorite,
            snoozeUntil: null, skippedDueAt: null,
            prediction: {
              ...favorite.prediction, lastBoughtAt: boughtAt,
              dueAt: new Date(Date.now() + cycleDays * 86400000).toISOString(),
              daysLeft: cycleDays, soon: false, snoozeUntil: null, skippedDueAt: null,
            },
          };
        }) : current.favorites,
      }));
      setUndoItemId(item.id);
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
      undoTimer.current = window.setTimeout(() => setUndoItemId(null), 6000);
    }
    await requestPromise;
    setBuyingIds((current) => { const next = new Set(current); next.delete(item.id); return next; });
  }
  async function restoreItem(itemId: string) {
    if (!selected) return;
    const householdId = selected.id;
    let index = selected.recentBought.findIndex((entry) => entry.id === itemId);
    let entry = selected.recentBought[index];
    if (!entry) {
      // The optimistic temp id may already have been swapped for the
      // real id by a background sync; look the entry up by real id.
      const realId = await resolveId(itemId).catch(() => null);
      const current = stateRef.current?.selected;
      if (!realId || !current || current.id !== householdId) return;
      index = current.recentBought.findIndex((bought) => bought.id === realId);
      entry = current.recentBought[index];
      if (!entry) return;
      itemId = realId;
    }
    const linkedFavorite = selected.favorites.find((favorite) =>
      normalize(favorite.name) === normalize(entry.name) && favorite.storeId === entry.storeId);
    const restoredItem: Item = {
      id: entry.id, storeId: entry.storeId, favoriteId: linkedFavorite?.id ?? null,
      name: entry.name, memo: entry.memo, createdAt: entry.boughtAt,
      addedByName: entry.boughtByName, assigneeId: null, assigneeName: null,
    };
    const pendingBuy = pendingBuys.current.get(itemId);
    await optimistic(householdId, () => {
      setUndoItemId((current) => current === itemId ? null : current);
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.some((item) => item.id === itemId)
          ? current.items : [...current.items, restoredItem],
        recentBought: current.recentBought.filter((bought) => bought.id !== itemId),
      }));
    }, async () => {
      // Undo tapped while the buy is still in flight: if the buy failed,
      // the item never left the list on the server, so nothing to restore.
      if (pendingBuy && !(await pendingBuy)) return;
      const realId = await resolveId(itemId);
      await api(`/api/households/${householdId}/items/${realId}/restore`, {
        method: 'POST', body: JSON.stringify({}),
      });
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.filter((item) => item.id !== itemId),
        recentBought: current.recentBought.some((bought) => bought.id === itemId)
          ? current.recentBought
          : [...current.recentBought.slice(0, Math.max(0, index)), entry,
            ...current.recentBought.slice(Math.max(0, index))],
      }));
    }, { notice: 'リストに戻しました', queueKey: itemId });
  }
  async function deleteItem(itemId: string) {
    if (!selected) return;
    const householdId = selected.id;
    const itemIndex = selected.items.findIndex((item) => item.id === itemId);
    const item = selected.items[itemIndex];
    const historyIndex = selected.recentBought.findIndex((entry) => entry.id === itemId);
    const historyEntry = selected.recentBought[historyIndex];
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.filter((entry) => entry.id !== itemId),
        recentBought: current.recentBought.filter((entry) => entry.id !== itemId),
      }));
    }, async () => {
      const realId = await resolveId(itemId);
      await api(`/api/households/${householdId}/items/${realId}`, { method: 'DELETE' });
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: item && !current.items.some((entry) => entry.id === itemId)
          ? [...current.items.slice(0, Math.max(0, itemIndex)), item,
            ...current.items.slice(Math.max(0, itemIndex))]
          : current.items,
        recentBought: historyEntry && !current.recentBought.some((entry) => entry.id === itemId)
          ? [...current.recentBought.slice(0, Math.max(0, historyIndex)), historyEntry,
            ...current.recentBought.slice(Math.max(0, historyIndex))]
          : current.recentBought,
      }));
    }, { notice: '削除しました', queueKey: itemId });
  }
  async function saveEditingItem() {
    if (!selected || !editingItem || !editingItem.name.trim()) return;
    const householdId = selected.id;
    const draft = editingItem;
    const previous = selected.items.find((item) => item.id === draft.id);
    const next: Item = {
      ...draft, name: draft.name.trim(), memo: draft.memo.trim(),
      assigneeId: multiMember ? draft.assigneeId : (previous?.assigneeId ?? null),
      assigneeName: multiMember ? memberName(draft.assigneeId) : (previous?.assigneeName ?? null),
    };
    const favoriteFlag = alsoFavorite;
    setEditingItem(null); setAlsoFavorite(false);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.map((item) => item.id === draft.id ? next : item),
      }));
    }, async () => {
      const [realId, realStoreId] = await Promise.all([resolveId(draft.id), resolveId(draft.storeId)]);
      await api(`/api/households/${householdId}/items/${realId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: next.name, storeId: realStoreId, memo: next.memo,
          assigneeId: multiMember ? draft.assigneeId : undefined,
          alsoFavorite: favoriteFlag,
        }),
      });
    }, () => {
      if (!previous) return;
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.map((item) => item.id === draft.id ? previous : item),
      }));
    }, { queueKey: draft.id });
  }
  async function saveMemo() {
    if (!selected || !memoDraft) return;
    const householdId = selected.id;
    const draft = memoDraft;
    const nextMemo = draft.memo.trim();
    const previousMemo = selected.items.find((item) => item.id === draft.id)?.memo ?? draft.original;
    setMemoDraft(null);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.map((item) => item.id === draft.id ? { ...item, memo: nextMemo } : item),
      }));
    }, async () => {
      const realId = await resolveId(draft.id);
      await api(`/api/households/${householdId}/items/${realId}`, {
        method: 'PATCH', body: JSON.stringify({ memo: nextMemo }),
      });
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.map((item) => item.id === draft.id ? { ...item, memo: previousMemo } : item),
      }));
    }, { queueKey: draft.id });
  }
  async function saveEditingHistory() {
    if (!selected || !editingHistory || !editingHistory.name.trim()) return;
    const householdId = selected.id;
    const draft = editingHistory;
    const previous = selected.recentBought.find((entry) => entry.id === draft.id);
    const next: HistoryItem = {
      ...draft, name: draft.name.trim(), memo: draft.memo.trim(),
      storeName: selected.stores.find((store) => store.id === draft.storeId)?.name ?? null,
    };
    const favoriteFlag = alsoFavorite;
    setEditingHistory(null); setAlsoFavorite(false);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        recentBought: current.recentBought.map((entry) => entry.id === draft.id ? next : entry),
      }));
    }, async () => {
      const [realId, realStoreId] = await Promise.all([resolveId(draft.id), resolveId(draft.storeId)]);
      await api(`/api/households/${householdId}/items/${realId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: next.name, storeId: realStoreId, memo: next.memo, alsoFavorite: favoriteFlag,
        }),
      });
    }, () => {
      if (!previous) return;
      updateSelected(householdId, (current) => ({
        ...current,
        recentBought: current.recentBought.map((entry) => entry.id === draft.id ? previous : entry),
      }));
    }, { queueKey: draft.id });
  }
  async function assignItemTo(assigneeId: string | null) {
    if (!selected || !assignItem) return;
    const householdId = selected.id;
    const target = assignItem;
    setAssignItem(null);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.map((item) => item.id === target.id
          ? { ...item, assigneeId, assigneeName: memberName(assigneeId) } : item),
      }));
    }, async () => {
      const realId = await resolveId(target.id);
      await api(`/api/households/${householdId}/items/${realId}`, {
        method: 'PATCH', body: JSON.stringify({ assigneeId }),
      });
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.map((item) => item.id === target.id
          ? { ...item, assigneeId: target.assigneeId, assigneeName: target.assigneeName } : item),
      }));
    }, { notice: '担当を割り振りました', queueKey: target.id });
  }
  async function assignStoreTo(assigneeId: string | null) {
    if (!selected || !assignStore) return;
    const householdId = selected.id;
    const target = assignStore;
    const previous = selected.items
      .filter((item) => item.storeId === target.id)
      .map((item) => ({ id: item.id, assigneeId: item.assigneeId, assigneeName: item.assigneeName }));
    setAssignStore(null);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.map((item) => item.storeId === target.id
          ? { ...item, assigneeId, assigneeName: memberName(assigneeId) } : item),
      }));
    }, async () => {
      const realStoreId = await resolveId(target.id);
      await api(`/api/households/${householdId}/items/assign-bulk`, {
        method: 'PATCH', body: JSON.stringify({ storeId: realStoreId, assigneeId }),
      });
    }, () => {
      const byId = new Map(previous.map((entry) => [entry.id, entry]));
      updateSelected(householdId, (current) => ({
        ...current,
        items: current.items.map((item) => {
          const before = byId.get(item.id);
          return before ? { ...item, assigneeId: before.assigneeId, assigneeName: before.assigneeName } : item;
        }),
      }));
    }, { notice: '担当を割り振りました' });
  }
  function openFavoriteDraft(favorite?: Favorite) {
    setFavoriteDeleteArmed(false);
    setShowAllCandidates(false);
    setFavoriteDraft(favorite ? {
      id: favorite.id, name: favorite.name, storeId: favorite.storeId ?? '',
      cycleDays: favorite.cycleDays ?? 14, unknown: favorite.cycleDays === null,
      lastBoughtDate: favorite.lastBoughtDate ?? '',
      snoozed: Boolean(favorite.prediction?.snoozeUntil || favorite.prediction?.skippedDueAt),
    } : {
      id: null, name: '', storeId: selected?.stores[0]?.id ?? '',
      cycleDays: 14, unknown: false, lastBoughtDate: '', snoozed: false,
    });
  }
  async function saveFavorite() {
    if (!selected || !favoriteDraft || !favoriteDraft.name.trim()) return;
    const householdId = selected.id;
    const draft = favoriteDraft;
    const name = draft.name.trim();
    const storeId = draft.storeId || null;
    const cycleDays = draft.unknown ? null : draft.cycleDays;
    const lastBoughtDate = draft.lastBoughtDate || null;
    setFavoriteDraft(null);
    if (draft.id) {
      const previous = selected.favorites.find((favorite) => favorite.id === draft.id);
      if (!previous) return;
      const next: Favorite = {
        ...previous, name, storeId, cycleDays, lastBoughtDate,
        prediction: previous.prediction?.source === 'history'
          ? previous.prediction
          : guidePrediction(cycleDays, lastBoughtDate, previous.snoozeUntil, previous.skippedDueAt),
      };
      await optimistic(householdId, () => {
        updateSelected(householdId, (current) => ({
          ...current,
          favorites: current.favorites.map((favorite) => favorite.id === draft.id ? next : favorite),
        }));
      }, async () => {
        const [realId, realStoreId] = await Promise.all([resolveId(draft.id), resolveId(storeId)]);
        await api(`/api/households/${householdId}/favorites/${realId}`, {
          method: 'PATCH',
          body: JSON.stringify({ name, storeId: realStoreId, cycleDays, lastBoughtDate }),
        });
      }, () => {
        updateSelected(householdId, (current) => ({
          ...current,
          favorites: current.favorites.map((favorite) => favorite.id === draft.id ? previous : favorite),
        }));
      }, { queueKey: draft.id });
      return;
    }
    const tempId = newTempId();
    const resolveCreate = registerCreate(tempId);
    const optimisticFavorite: Favorite = {
      id: tempId, storeId, name, emoji: '', cycleDays, lastBoughtDate,
      snoozeUntil: null, skippedDueAt: null,
      prediction: guidePrediction(cycleDays, lastBoughtDate, null, null),
    };
    const result = await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current, favorites: [...current.favorites, optimisticFavorite],
      }));
    }, async () => {
      const realStoreId = await resolveId(storeId);
      const created = await api<{ id: string | null; already: boolean }>(
        `/api/households/${householdId}/favorites`, {
          method: 'POST',
          body: JSON.stringify({ name, storeId: realStoreId, cycleDays, lastBoughtDate }),
        });
      if (created.already) {
        const fresh = await api<AppState>(`/api/state?householdId=${encodeURIComponent(householdId)}`)
          .catch(() => null);
        const found = fresh?.selected?.favorites.find((favorite) =>
          normalize(favorite.name) === normalize(name) && favorite.storeId === realStoreId);
        return { ...created, id: found?.id ?? null, reconciled: found ?? null };
      }
      return { ...created, reconciled: null as Favorite | null };
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current, favorites: current.favorites.filter((favorite) => favorite.id !== tempId),
      }));
    }, {
      queueKey: tempId,
      onSuccess: (created) => {
        if (created.already) {
          setNotice('すでに登録されています');
          updateSelected(householdId, (current) => ({
            ...current,
            favorites: created.reconciled
              ? current.favorites.map((favorite) => favorite.id === tempId ? created.reconciled! : favorite)
              : current.favorites.filter((favorite) => favorite.id !== tempId),
          }));
        } else if (created.id) {
          updateSelected(householdId, (current) => ({
            ...current,
            favorites: current.favorites.map((favorite) =>
              favorite.id === tempId ? { ...favorite, id: created.id! } : favorite),
            items: current.items.map((item) =>
              item.favoriteId === tempId ? { ...item, favoriteId: created.id } : item),
          }));
        }
      },
    });
    resolveCreate(result?.id ?? null);
  }
  async function deleteFavorite(favoriteId: string) {
    if (!selected) return;
    const householdId = selected.id;
    const index = selected.favorites.findIndex((favorite) => favorite.id === favoriteId);
    const favorite = selected.favorites[index];
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current, favorites: current.favorites.filter((entry) => entry.id !== favoriteId),
      }));
    }, async () => {
      const realId = await resolveId(favoriteId);
      await api(`/api/households/${householdId}/favorites/${realId}`, { method: 'DELETE' });
    }, () => {
      if (!favorite) return;
      updateSelected(householdId, (current) => ({
        ...current,
        favorites: current.favorites.some((entry) => entry.id === favoriteId)
          ? current.favorites
          : [...current.favorites.slice(0, Math.max(0, index)), favorite,
            ...current.favorites.slice(Math.max(0, index))],
      }));
    }, { notice: '削除しました', queueKey: favoriteId });
  }
  async function snoozeFavorite(days: number) {
    if (!selected || !snoozeTarget) return;
    const householdId = selected.id;
    const target = snoozeTarget;
    const until = new Date(Date.now() + days * 86400000).toISOString();
    setSnoozeTarget(null);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        favorites: current.favorites.map((favorite) => favorite.id === target.id ? {
          ...favorite, snoozeUntil: until, skippedDueAt: null,
          prediction: favorite.prediction
            ? { ...favorite.prediction, soon: false, snoozeUntil: until, skippedDueAt: null }
            : favorite.prediction,
        } : favorite),
      }));
    }, async () => {
      const realId = await resolveId(target.id);
      await api(`/api/households/${householdId}/favorites/${realId}/snooze`, {
        method: 'POST', body: JSON.stringify({ days }),
      });
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        favorites: current.favorites.map((favorite) => favorite.id === target.id ? target : favorite),
      }));
    }, { queueKey: target.id });
  }
  async function skipFavorite() {
    if (!selected || !snoozeTarget) return;
    const householdId = selected.id;
    const target = snoozeTarget;
    const cycleDays = target.prediction?.cycleDays ?? target.cycleDays ?? 14;
    const dueAt = new Date(Date.now() + cycleDays * 86400000).toISOString();
    setSnoozeTarget(null);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        favorites: current.favorites.map((favorite) => favorite.id === target.id ? {
          ...favorite, snoozeUntil: null, skippedDueAt: dueAt,
          prediction: favorite.prediction ? {
            ...favorite.prediction, dueAt, daysLeft: cycleDays, soon: false,
            snoozeUntil: null, skippedDueAt: dueAt,
          } : favorite.prediction,
        } : favorite),
      }));
    }, async () => {
      const realId = await resolveId(target.id);
      await api(`/api/households/${householdId}/favorites/${realId}/skip`, {
        method: 'POST',
        body: JSON.stringify({ cycleDays: target.prediction?.cycleDays }),
      });
    }, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        favorites: current.favorites.map((favorite) => favorite.id === target.id ? target : favorite),
      }));
    }, { queueKey: target.id });
  }
  async function clearSnooze(favoriteId: string) {
    if (!selected) return;
    const householdId = selected.id;
    const previous = selected.favorites.find((favorite) => favorite.id === favoriteId);
    setFavoriteDraft(null);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        favorites: current.favorites.map((favorite) => favorite.id === favoriteId ? {
          ...favorite, snoozeUntil: null, skippedDueAt: null,
          prediction: favorite.prediction ? {
            ...favorite.prediction, snoozeUntil: null, skippedDueAt: null,
            soon: favorite.prediction.daysLeft <= soonWindowDays(favorite.prediction.cycleDays),
          } : favorite.prediction,
        } : favorite),
      }));
    }, async () => {
      const realId = await resolveId(favoriteId);
      await api(`/api/households/${householdId}/favorites/${realId}/clear-snooze`,
        { method: 'POST', body: JSON.stringify({}) });
    }, () => {
      if (!previous) return;
      updateSelected(householdId, (current) => ({
        ...current,
        favorites: current.favorites.map((favorite) => favorite.id === favoriteId ? previous : favorite),
      }));
    }, { queueKey: favoriteId });
  }
  async function addStoreCandidate(name: string) {
    if (!selected) return;
    const householdId = selected.id;
    const tempId = newTempId();
    const resolveCreate = registerCreate(tempId);
    const result = await optimistic(householdId, () => {
      updateSelected(householdId, (current) => current.stores.some((store) => store.id === tempId)
        ? current
        : { ...current, stores: [...current.stores, { id: tempId, name, emoji: '' }] });
    }, async () => api<{ id: string }>(`/api/households/${householdId}/stores`, {
      method: 'POST', body: JSON.stringify({ name }),
    }), () => {
      updateSelected(householdId, (current) => ({
        ...current,
        stores: current.stores.filter((store) => store.id !== tempId),
        items: current.items.map((item) => item.storeId === tempId ? { ...item, storeId: null } : item),
        favorites: current.favorites.map((favorite) =>
          favorite.storeId === tempId ? { ...favorite, storeId: null } : favorite),
      }));
      setSelectedStoreId((current) => current === tempId ? 'all' : current);
      setItemStoreId((current) => current === tempId ? '' : current);
    }, {
      queueKey: tempId,
      onSuccess: (created) => {
        updateSelected(householdId, (current) => ({
          ...current,
          stores: current.stores.map((store) => store.id === tempId ? { ...store, id: created.id } : store),
          items: current.items.map((item) => item.storeId === tempId ? { ...item, storeId: created.id } : item),
          favorites: current.favorites.map((favorite) =>
            favorite.storeId === tempId ? { ...favorite, storeId: created.id } : favorite),
        }));
        setSelectedStoreId((current) => current === tempId ? created.id : current);
        setItemStoreId((current) => current === tempId ? created.id : current);
      },
    });
    resolveCreate(result?.id ?? null);
  }
  async function saveStore() {
    if (!selected || !storeDraft || !storeDraft.name.trim()) return;
    const householdId = selected.id;
    const draft = storeDraft;
    const name = draft.name.trim();
    setStoreDraft(null);
    if (draft.id) {
      const previous = selected.stores.find((store) => store.id === draft.id);
      await optimistic(householdId, () => {
        updateSelected(householdId, (current) => ({
          ...current,
          stores: current.stores.map((store) => store.id === draft.id ? { ...store, name } : store),
          recentBought: current.recentBought.map((entry) =>
            entry.storeId === draft.id ? { ...entry, storeName: name } : entry),
        }));
      }, async () => {
        const realId = await resolveId(draft.id);
        await api(`/api/households/${householdId}/stores/${realId}`, {
          method: 'PATCH', body: JSON.stringify({ name }),
        });
      }, () => {
        if (!previous) return;
        updateSelected(householdId, (current) => ({
          ...current,
          stores: current.stores.map((store) => store.id === draft.id ? previous : store),
          recentBought: current.recentBought.map((entry) =>
            entry.storeId === draft.id ? { ...entry, storeName: previous.name } : entry),
        }));
      }, { queueKey: draft.id });
      return;
    }
    await addStoreCandidate(name);
  }
  async function deleteStore(storeId: string) {
    if (!selected) return;
    const householdId = selected.id;
    const index = selected.stores.findIndex((store) => store.id === storeId);
    const store = selected.stores[index];
    const itemIds = selected.items.filter((item) => item.storeId === storeId).map((item) => item.id);
    const favoriteIds = selected.favorites.filter((favorite) => favorite.storeId === storeId).map((f) => f.id);
    const historyIds = selected.recentBought.filter((entry) => entry.storeId === storeId).map((entry) => entry.id);
    if (selectedStoreId === storeId) setSelectedStoreId('all');
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({
        ...current,
        stores: current.stores.filter((entry) => entry.id !== storeId),
        items: current.items.map((item) => item.storeId === storeId ? { ...item, storeId: null } : item),
        favorites: current.favorites.map((favorite) =>
          favorite.storeId === storeId ? { ...favorite, storeId: null } : favorite),
        recentBought: current.recentBought.map((entry) =>
          entry.storeId === storeId ? { ...entry, storeId: null, storeName: null } : entry),
      }));
    }, async () => {
      const realId = await resolveId(storeId);
      await api(`/api/households/${householdId}/stores/${realId}`, { method: 'DELETE' });
    }, () => {
      if (!store) return;
      updateSelected(householdId, (current) => ({
        ...current,
        stores: current.stores.some((entry) => entry.id === storeId)
          ? current.stores
          : [...current.stores.slice(0, Math.max(0, index)), store,
            ...current.stores.slice(Math.max(0, index))],
        items: current.items.map((item) =>
          itemIds.includes(item.id) && item.storeId === null ? { ...item, storeId } : item),
        favorites: current.favorites.map((favorite) =>
          favoriteIds.includes(favorite.id) && favorite.storeId === null ? { ...favorite, storeId } : favorite),
        recentBought: current.recentBought.map((entry) =>
          historyIds.includes(entry.id) && entry.storeId === null
            ? { ...entry, storeId, storeName: store.name } : entry),
      }));
    }, { notice: '店を削除しました', queueKey: storeId });
  }
  async function clearHistory() {
    if (!selected) return;
    const householdId = selected.id;
    const previous = selected.recentBought;
    setConfirmClearHistory(false);
    await optimistic(householdId, () => {
      updateSelected(householdId, (current) => ({ ...current, recentBought: [] }));
    }, async () => {
      await api(`/api/households/${householdId}/history`, { method: 'DELETE' });
    }, () => {
      updateSelected(householdId, (current) => ({ ...current, recentBought: previous }));
    }, { notice: '履歴を削除しました' });
  }

  if (pendingJoinCode !== null) {
    return (
      <main className="shell scroll-shell">
        <header className="hero">
          <p className="eyebrow">買い忘れ防止</p>
          <h1>そろそろ</h1>
        </header>
        {error && <p className="alert">{error}</p>}
        <form className="card" onSubmit={(e) => { e.preventDefault(); void joinFromLink(); }}>
          <h2>リストに参加する</h2>
          <label>ユーザー名
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)}
              placeholder="ユーザー名" maxLength={40} autoComplete="nickname" />
          </label>
          <button type="submit" className="primary wide"
            disabled={!displayName.trim() || joiningLink}>
            {joiningLink ? '参加中…' : '参加する'}
          </button>
        </form>
      </main>
    );
  }
  if (!state) {
    return <main className="shell"><p className="muted">{error || '読み込み中…'}</p></main>;
  }
  if (!selected) {
    return (
      <main className="shell scroll-shell">
        <header className="hero">
          <p className="eyebrow">買い忘れ防止</p>
          <h1>そろそろ</h1>
          <p>なくなりそうなものを、忘れる前に1タップ。</p>
        </header>
        {error && <p className="alert">{error}</p>}
        <section className="card">
          <h2>はじめる</h2>
          <label>ユーザー名
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)}
              placeholder="ユーザー名" maxLength={40} />
          </label>
          <h3>新しく作る</h3>
          <label>リスト名
            <input value={householdName} onChange={(e) => setHouseholdName(e.target.value)} />
          </label>
          <button className="primary" onClick={createHousehold}>リストを作ってはじめる</button>
          <h3>招待コードで参加する</h3>
          <label>招待コード
            <input value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              autoCapitalize="characters" />
          </label>
          <button onClick={joinHousehold} disabled={!joinCode.trim() || (!hasUsername && !displayName.trim())}>参加する</button>
          {!hasUsername && !displayName.trim() && <p className="muted">先にユーザー名を入れてね</p>}
        </section>
        <p className="muted">
          <a href="/privacy.html">プライバシーポリシー</a>{' / '}
          <a href="/terms.html">利用規約</a>{' / '}
          <a href="https://x.com/moka_webapps" target="_blank" rel="noreferrer">感想を送る</a>
        </p>
      </main>
    );
  }

  const storeName = (storeId: string | null) =>
    selected.stores.find((store) => store.id === storeId)?.name ?? '店未定';
  const myName = state.me.displayName || 'ユーザー名未設定';
  const showHint = hintCount < 3;
  const editingFavorite = favoriteDraft?.id
    ? selected.favorites.find((f) => f.id === favoriteDraft.id) : undefined;
  const historyGroups = selected.recentBought.slice(0, historyVisible).reduce<Array<{ date: string; items: HistoryItem[] }>>(
    (groups, item) => {
      const date = formatDate(item.boughtAt);
      const group = groups.find((g) => g.date === date);
      if (group) group.items.push(item); else groups.push({ date, items: [item] });
      return groups;
    }, []);
  const historyGroupsLabeled = historyGroups.map((g) => ({ ...g, label: dayLabel(g.items[0].boughtAt) }));

  return (
    <main className="shell app-shell">
      <header className="topbar">
        <button className="household-button" onClick={() => setShowHouseholds(true)} aria-haspopup="dialog">
          <House size={14} aria-hidden />
          <span className="household-name">{selected.name}</span>
          <Settings size={14} aria-hidden />
        </button>
        <span className="app-title">{tab === 'list' ? (selected.items.length === 0 ? '今買うものはないよ' : `買うもの ${selected.items.length}点`) : tab === 'favorites' ? 'いつも買うもの' : '履歴'}</span>
      </header>
      {error && <p className="alert">{error}</p>}

      <div className="tab-panel">
        {tab === 'list' && (
          <section aria-label="店ごとの買い物リスト">
            {soonFavorites.length > 0 && (
              <div className="soon" aria-label="そろそろ">
                <h3 className="soon-heading"><BellRing size={16} aria-hidden />そろそろ</h3>
                {!soonExplained && (
                  <p className="soon-explain">
                    なくなりそうなものだよ。タップでリストに入る。
                    <button type="button" className="soon-explain-close" aria-label="説明を閉じる" onClick={() => {
                      localStorage.setItem('sorosoro:soonExplained', '1');
                      setSoonExplained(true);
                    }}><X size={16} aria-hidden /></button>
                  </p>
                )}
                <div className="stack">
                  {soonFavorites.slice(0, 3).map((favorite) => (
                    <div key={favorite.id} className="soon-row">
                      <button type="button" className="soon-main" onClick={() => addFavoriteToList(favorite)}>
                        <span className="soon-plus" aria-hidden><Plus size={17} strokeWidth={3} /></span>
                        <span><span className="row-title">{favorite.name}</span><small>{soonText(favorite.prediction!.daysLeft)}</small></span>
                      </button>
                      <button type="button" className="later-button"
                        onClick={() => { setSnoozeDays(3); setSnoozeTarget(favorite); }}>あとで</button>
                    </div>
                  ))}
                  {soonFavorites.length > 3 && (
                    <button type="button" className="soon-more" onClick={() => setTab('favorites')}>
                      ほか{soonFavorites.length - 3}件
                    </button>
                  )}
                </div>
              </div>
            )}

            {selected.items.length >= 9 && (
              <div className="search-field">
                <Search size={16} aria-hidden />
                <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="品名・メモで検索" type="search" aria-label="品名・メモで検索" />
                {searchQuery && (
                  <button type="button" className="search-clear" aria-label="検索をクリア"
                    onClick={() => setSearchQuery('')}><X size={16} aria-hidden /></button>
                )}
              </div>
            )}
            <div className="chips-row">
              <button type="button" className="chip store-manage" onClick={() => setShowStores(true)}
                aria-label="店を管理"><Settings size={14} aria-hidden />店</button>
              <div className="chips-scroll-wrap">
              <div className="store-chips" aria-label="店の切り替え">
                <button type="button" aria-pressed={selectedStoreId === 'all'}
                  className={selectedStoreId === 'all' ? 'chip active' : 'chip'}
                  onClick={() => setSelectedStoreId('all')}>
                  全部 <span className="chip-count">{selected.items.length}</span>
                </button>
                {selected.stores.map((store) => (
                  <button key={store.id} type="button" aria-pressed={selectedStoreId === store.id}
                    className={selectedStoreId === store.id ? 'chip active' : 'chip'}
                    onClick={() => setSelectedStoreId(store.id)}>
                    {store.name} <span className="chip-count">
                      {selected.items.filter((item) => item.storeId === store.id).length}
                    </span>
                  </button>
                ))}
                {selected.items.some((item) => item.storeId === null) && (
                  <button type="button" aria-pressed={selectedStoreId === 'undecided'}
                    className={selectedStoreId === 'undecided' ? 'chip active' : 'chip'}
                    onClick={() => setSelectedStoreId('undecided')}>
                    店未定 <span className="chip-count">
                      {selected.items.filter((item) => item.storeId === null).length}
                    </span>
                  </button>
                )}
              </div>
              </div>
              {multiMember && (
                <span className="self-chip-wrap">
                  <button type="button" aria-pressed={selfOnly}
                    className={selfOnly ? 'chip self-chip active' : 'chip self-chip'}
                    onClick={() => setSelfOnly(!selfOnly)}><UserRound size={13} aria-hidden />{myName}</button>
                </span>
              )}
            </div>
            {showHint && visibleItems.length > 0 && <p className="hint">タップで買ったことに・右スワイプで編集・左スワイプで削除</p>}
            {visibleItems.length === 0 ? (
              <div className="empty-card">
                <p>{searchQuery ? '見つかりませんでした' : <>今買うものはないよ。<br />下のボタンから追加してね</>}</p>
              </div>
            ) : groupedItems.map((group) => (
              <div key={group.key} className="store-group">
                <h3 className="store-heading">
                  {group.label}
                  <span className="store-heading-actions">
                    {multiMember && (
                      <button type="button" className="assign-store-button" aria-label={`${group.label}の担当をまとめて割り振る`}
                        onClick={() => setAssignStore({ id: group.storeId, label: group.label })}><UserRound size={18} aria-hidden /></button>
                    )}
                  </span>
                </h3>
                <ul className="row-list group-card">
                  {group.items.map((item) => (
                    <li key={item.id}>
                      <SwipeRow deleteLabel={`${item.name}を削除`} editLabel={`${item.name}を編集`}
                        onDelete={() => deleteItem(item.id)}
                        onEdit={() => { setAlsoFavorite(false); setItemDeleteArmed(false); setEditingItem(item); }}>
                        <div className={buyingIds.has(item.id) ? 'row buying' : 'row'}>
                          <button type="button" className="row-main-button" onClick={() => buyItem(item)}
                            aria-label={`${item.name}を買ったことにする`}>
                            <span className="check" aria-hidden>{buyingIds.has(item.id) && <Check size={14} strokeWidth={3.25} />}</span>
                            <span className="row-text">
                              <span className="row-title">{item.name}</span>
                              {item.memo && <span className="memo-line">{item.memo}</span>}
                            </span>
                          </button>
                          <button type="button" className="icon-button memo-button"
                            aria-label={`${item.name}のメモを編集`} aria-expanded={memoDraft?.id === item.id}
                            onClick={() => setMemoDraft(memoDraft?.id === item.id
                              ? null
                              : { id: item.id, memo: item.memo, original: item.memo })}>
                            {item.memo ? <Pencil size={17} aria-hidden /> : <MessageSquarePlus size={18} aria-hidden />}
                          </button>
                          {multiMember && (
                            <button type="button" className={item.assigneeId && item.assigneeId !== state.me.id ? 'assignee-button other' : 'assignee-button'}
                              aria-label={`${item.name}の担当を割り振る`}
                              onClick={() => setAssignItem(item)}>
                              {item.assigneeName ?? <UserRound size={18} aria-hidden />}
                            </button>
                          )}
                        </div>
                      </SwipeRow>
                      {memoDraft?.id === item.id && (
                        <form className="memo-inline"
                          onSubmit={(e) => { e.preventDefault(); void saveMemo(); }}>
                          <input ref={memoInputRef} value={memoDraft.memo} maxLength={200} autoFocus
                            aria-label={`${item.name}のメモ`} placeholder="例：5個パック、安い方"
                            onChange={(e) => setMemoDraft({ ...memoDraft, memo: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setMemoDraft(null);
                              // IME変換確定のEnterで保存しない
                              if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
                            }} />
                          <button type="submit" className="primary small"
                            disabled={memoDraft.memo.trim() === memoDraft.original}>保存</button>
                          <button type="button" className="icon-button memo-inline-close"
                            aria-label="メモ編集を閉じる" onClick={() => setMemoDraft(null)}>
                            <X size={18} aria-hidden />
                          </button>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        )}

        {tab === 'favorites' && (
          <section aria-label="いつも買うもの" className="fav-section">
            {(soonFavorites.length > 0 || (showHint && selected.favorites.length > 0)) && (
              <div className="tab-head-row">
                {soonFavorites.length > 0 ? (
                  <p className="soon-count"><BellRing size={16} aria-hidden />そろそろ {soonFavorites.length}件</p>
                ) : <span />}
                {showHint && selected.favorites.length > 0 && (
                  <p className="hint">タップでリストへ・右スワイプで編集・左スワイプで削除</p>
                )}
              </div>
            )}
            {selected.favorites.length === 0 ? (
              <p className="empty-card fav-empty">よく買うものを登録しておくと、「＋リストへ」でリストに入れられるよ。<br />何回か買うと、その間隔から買う時期を教えてくれるよ。<br />登録は画面下の「＋ いつも買うものを登録」から</p>
            ) : (
              <ul className="row-list group-card fav-card">
                {sortedFavorites.map((favorite) => {
                  const listed = isListed(favorite);
                  const prediction = favorite.prediction;
                  const due = Boolean(prediction?.soon && !listed);
                  const statusNote = prediction?.snoozeUntil ? 'あとで中'
                    : prediction?.skippedDueAt ? 'スキップ中' : '';
                  return (
                    <li key={favorite.id}>
                      <SwipeRow deleteLabel={`${favorite.name}を削除`} editLabel={`${favorite.name}を編集`}
                        onDelete={() => deleteFavorite(favorite.id)}
                        onEdit={() => openFavoriteDraft(favorite)}>
                        <div className="row fav-row">
                          {due && <span className="soon-dot" aria-hidden />}
                          <button type="button" className={due ? 'fav-main due' : 'fav-main'}
                            onClick={() => addFavoriteToList(favorite)}
                            aria-label={listed ? `${favorite.name}はもうリストに入ってるよ` : `${favorite.name}をタップしてリストに追加`}>
                            <span className={listed ? 'fav-name listed-name' : 'fav-name'}>{favorite.name}</span>
                            {prediction && (
                              <span className={due ? 'fav-days due' : listed ? 'fav-days listed-name' : 'fav-days'}>
                                {due ? soonText(prediction.daysLeft) : daysText(prediction.daysLeft)}
                                {statusNote && <span className="fav-status">・{statusNote}</span>}
                              </span>
                            )}
                          </button>
                          {due && (
                            <button type="button" className="later-button" aria-label={`${favorite.name}をあとで出す`}
                              onClick={() => { setSnoozeDays(3); setSnoozeTarget(favorite); }}>あとで</button>
                          )}
                          {listed ? (
                            <span className="listed-label"><Check size={13} aria-hidden />リスト入り</span>
                          ) : (
                            <button type="button" className="fav-add" aria-label={`${favorite.name}をリストに追加`}
                              onClick={() => addFavoriteToList(favorite)}>
                              <Plus size={14} strokeWidth={2.75} aria-hidden />リストへ
                            </button>
                          )}
                        </div>
                      </SwipeRow>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {tab === 'history' && (
          <section aria-label="履歴">
            <div className="tab-head-row">
              <p className="history-total">全{selected.recentBought.length}件</p>
              {showHint && selected.recentBought.length > 0 && (
                <p className="hint">左スワイプで削除・右スワイプで編集</p>
              )}
            </div>
            {selected.recentBought.length === 0 ? (
              <p className="empty-card history-empty">まだ買ったものはないよ。<br />リストの品物を買ったことにすると、ここに残るよ。</p>
            ) : (
              <>
                {historyGroupsLabeled.map((group) => (
                  <div key={group.date} className="history-group">
                    <h2 className="history-date">{group.label}</h2>
                    <ul className="row-list group-card history-card">
                      {group.items.map((item) => (
                        <li key={item.id}>
                          <SwipeRow deleteLabel={`${item.name}の履歴を削除`} editLabel={`${item.name}を編集`}
                            onDelete={() => deleteItem(item.id)}
                            onEdit={() => { setAlsoFavorite(false); setItemDeleteArmed(false); setEditingHistory(item); }}>
                            <div className="history-row-wrap">
                              <div className="history-row">
                                <span className="history-time">{formatTime(item.boughtAt)}</span>
                                <div className="history-main">
                                  <p className="history-name">{item.name}
                                    {item.memo && <span className="history-memo">{item.memo}</span>}
                                  </p>
                                  <p className="history-meta">{item.storeName ?? '店未定'}・{item.boughtByName ? `${item.boughtByName}が購入` : '購入者不明'}</p>
                                </div>
                              </div>
                              <div className="history-actions">
                                <button type="button" className="history-restore" aria-label={`${item.name}をリストに戻す`}
                                  onClick={() => restoreItem(item.id)}>
                                  <RotateCcw size={14} aria-hidden />リストに戻す
                                </button>
                              </div>
                            </div>
                          </SwipeRow>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {selected.recentBought.length > historyVisible && (
                  <button type="button" className="history-more"
                    onClick={() => setHistoryVisible((v) => v + 20)}>
                    もっと見る（全{selected.recentBought.length}件）
                  </button>
                )}
                <button type="button" className="history-clear" onClick={() => setConfirmClearHistory(true)}>
                  購入履歴を全部削除
                </button>
              </>
            )}
          </section>
        )}
      </div>

      {tab === 'list' && (
        <button type="button" className="primary add-button" onClick={() => { setShowAllChips(false); setShowAddItem(true); }}>
          <Plus size={20} strokeWidth={2.75} aria-hidden />買うものを追加
        </button>
      )}
      {tab === 'favorites' && (
        <button type="button" className="primary add-button" onClick={() => openFavoriteDraft()}>
          <Plus size={20} strokeWidth={2.75} aria-hidden />いつも買うものを登録
        </button>
      )}

      <nav className="bottom-tabs" aria-label="画面切り替え">
        <button type="button" className={tab === 'list' ? 'tab active' : 'tab'}
          aria-current={tab === 'list' ? 'page' : undefined} onClick={() => setTab('list')}>
          <span className="tab-icon"><ListChecks size={22} aria-hidden />
            {selected.items.length > 0 && <span className="badge badge-list">{selected.items.length}</span>}
          </span>
          <span className="tab-label">リスト</span>
        </button>
        <button type="button" className={tab === 'favorites' ? 'tab active' : 'tab'}
          aria-current={tab === 'favorites' ? 'page' : undefined} onClick={() => setTab('favorites')}>
          <span className="tab-icon"><LayoutGrid size={22} aria-hidden />
            {soonFavorites.length > 0 && <span className="badge badge-soon">{soonFavorites.length}</span>}
          </span>
          <span className="tab-label tab-label-fav">いつも買うもの</span>
        </button>
        <button type="button" className={tab === 'history' ? 'tab active' : 'tab'}
          aria-current={tab === 'history' ? 'page' : undefined} onClick={() => setTab('history')}>
          <span className="tab-icon"><History size={22} aria-hidden /></span>
          <span className="tab-label">履歴</span>
        </button>
      </nav>

      {showAddItem && (
        <Sheet title="買うものを追加" dirty={Boolean(itemName || itemMemo)}
          onClose={() => setShowAddItem(false)}
          footer={<button type="button" className="add-submit" disabled={!itemName.trim()} onClick={addItem}>
            <Plus size={22} aria-hidden />リストに追加する</button>}>
          {addSheetFavorites.length > 0 && (
            <div className="favorite-picker add-picker">
              <div className="add-picker-head">
                <h3>いつも買うものから選ぶ</h3>
                <span>タップですぐ追加</span>
              </div>
              <div className="chip-wrap add-chip-wrap">
                {(showAllChips ? addSheetFavorites : addSheetFavorites.slice(0, 8)).map((favorite) => (
                  <button key={favorite.id} type="button"
                    className={favorite.prediction?.soon ? 'chip add-chip due' : 'chip add-chip'}
                    onClick={() => addFavoriteToList(favorite)}>
                    <Plus size={14} aria-hidden className="add-chip-plus" />{favorite.name}
                    {favorite.prediction?.soon && (
                      <><span className="soon-dot" aria-hidden />
                      <span className="add-chip-days">{daysText(favorite.prediction.daysLeft)}</span></>
                    )}
                  </button>
                ))}
              </div>
              {!showAllChips && addSheetFavorites.length > 8 && (
                <button type="button" className="add-chip-more" onClick={() => setShowAllChips(true)}>
                  ほか{addSheetFavorites.length - 8}件を表示<ChevronDown size={16} aria-hidden />
                </button>
              )}
            </div>
          )}
          <label>買うもの
            <input value={itemName} onChange={(e) => setItemName(e.target.value)}
              placeholder="例：ティッシュ" autoFocus={addSheetFavorites.length === 0} maxLength={80} />
          </label>
          <label>買う店
            <select value={itemStoreId} onChange={(e) => { setItemStoreId(e.target.value); localStorage.setItem('sorosoro:last-store', e.target.value); }}>
              <option value="">店未定</option>
              {selected.stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select>
          </label>
          {multiMember && (
            <div className="field">
              <span className="field-label">買いに行く担当</span>
              <div className="chip-wrap">
                <button type="button" aria-pressed={!itemAssigneeId}
                  className={!itemAssigneeId ? 'chip candidate-chip active' : 'chip candidate-chip'}
                  onClick={() => setItemAssigneeId('')}>未定</button>
                {[...selected.members].sort((a, b) => Number(b.id === state.me.id) - Number(a.id === state.me.id))
                  .map((member) => (
                    <button key={member.id} type="button" aria-pressed={itemAssigneeId === member.id}
                      className={itemAssigneeId === member.id ? 'chip candidate-chip active' : 'chip candidate-chip'}
                      onClick={() => setItemAssigneeId(member.id)}>
                      {member.displayName}{member.id === state.me.id ? '（自分）' : ''}
                    </button>
                  ))}
              </div>
            </div>
          )}
          <label>メモ（任意）
            <input value={itemMemo} onChange={(e) => setItemMemo(e.target.value)}
              placeholder="例：詰め替え用、2個" maxLength={200} />
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={alsoFavorite} onChange={(e) => setAlsoFavorite(e.target.checked)} />
            いつも買うものにも登録する
          </label>
        </Sheet>
      )}

      {editingItem && (
        <Sheet title="品物を編集" onClose={() => setEditingItem(null)}
          footer={<>
            <button type="button" className="primary wide" disabled={!editingItem.name.trim()} onClick={saveEditingItem}>保存する</button>
            <button type="button" className={itemDeleteArmed ? 'danger wide armed' : 'danger wide'} onClick={() => {
              if (itemDeleteArmed) { setEditingItem(null); void deleteItem(editingItem.id); }
              else setItemDeleteArmed(true);
            }}><Trash2 size={16} aria-hidden />{itemDeleteArmed ? '本当に削除する' : '削除'}</button>
          </>}>
          <label>名前
            <input value={editingItem.name} maxLength={80}
              onChange={(e) => setEditingItem({ ...editingItem, name: e.target.value })} />
          </label>
          <label>買う店
            <select value={editingItem.storeId ?? ''}
              onChange={(e) => setEditingItem({ ...editingItem, storeId: e.target.value || null })}>
              <option value="">店未定</option>
              {selected.stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select>
          </label>
          <label>メモ
            <input value={editingItem.memo} maxLength={200} placeholder="例：5個パック、安い方"
              onChange={(e) => setEditingItem({ ...editingItem, memo: e.target.value })} />
          </label>
          {multiMember && (
            <label>担当
              <select value={editingItem.assigneeId ?? ''}
                onChange={(e) => setEditingItem({ ...editingItem, assigneeId: e.target.value || null })}>
                <option value="">未定</option>
                {selected.members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.displayName}{member.id === state.me.id ? '（自分）' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {selected.favorites.some((f) => normalize(f.name) === normalize(editingItem.name)) ? (
            <p className="muted">いつも買うものに登録済み</p>
          ) : (
            <label className="checkbox-label">
              <input type="checkbox" checked={alsoFavorite} onChange={(e) => setAlsoFavorite(e.target.checked)} />
              いつも買うものにも登録する
            </label>
          )}
        </Sheet>
      )}

      {editingHistory && (
        <Sheet title="履歴を編集" onClose={() => setEditingHistory(null)}
          footer={<>
            <button type="button" className="primary wide" disabled={!editingHistory.name.trim()} onClick={saveEditingHistory}>保存する</button>
            <button type="button" className={itemDeleteArmed ? 'danger wide armed' : 'danger wide'} onClick={() => {
              if (itemDeleteArmed) { setEditingHistory(null); void deleteItem(editingHistory.id); }
              else setItemDeleteArmed(true);
            }}><Trash2 size={16} aria-hidden />{itemDeleteArmed ? '本当に削除する' : '削除'}</button>
          </>}>
          <label>名前
            <input value={editingHistory.name} maxLength={80}
              onChange={(e) => setEditingHistory({ ...editingHistory, name: e.target.value })} />
          </label>
          <label>買った店
            <select value={editingHistory.storeId ?? ''}
              onChange={(e) => setEditingHistory({ ...editingHistory, storeId: e.target.value || null })}>
              <option value="">店未定</option>
              {selected.stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select>
          </label>
          <label>メモ
            <input value={editingHistory.memo} maxLength={200}
              onChange={(e) => setEditingHistory({ ...editingHistory, memo: e.target.value })} />
          </label>
          {selected.favorites.some((f) => normalize(f.name) === normalize(editingHistory.name)) ? (
            <p className="muted">いつも買うものに登録済み</p>
          ) : (
            <label className="checkbox-label">
              <input type="checkbox" checked={alsoFavorite} onChange={(e) => setAlsoFavorite(e.target.checked)} />
              いつも買うものにも登録する
            </label>
          )}
        </Sheet>
      )}

      {assignItem && (
        <Sheet title={`「${assignItem.name}」の担当`} onClose={() => setAssignItem(null)}>
          <p className="assign-note">誰が買いに行くか選んでね。</p>
          <div className="stack assign-stack">
            {[...selected.members].sort((a, b) => Number(b.id === state.me.id) - Number(a.id === state.me.id))
              .map((member) => (
                <button key={member.id} type="button"
                  className={assignItem.assigneeId === member.id ? 'assign-row current' : 'assign-row'}
                  onClick={() => assignItemTo(member.id)}>
                  <UserRound size={18} aria-hidden />{member.displayName}担当
                  {assignItem.assigneeId === member.id && <Check size={18} aria-hidden className="assign-check" />}
                </button>
              ))}
            <button type="button" className={!assignItem.assigneeId ? 'assign-row current' : 'assign-row'}
              onClick={() => assignItemTo(null)}><UserRound size={18} aria-hidden />未定（誰でも）
              {!assignItem.assigneeId && <Check size={18} aria-hidden className="assign-check" />}</button>
          </div>
        </Sheet>
      )}
      {assignStore && (
        <Sheet title={`${assignStore.label}の担当をまとめて割り振る`} onClose={() => setAssignStore(null)}>
          <p className="assign-note">担当を選んでね。</p>
          <div className="stack assign-stack">
            {selected.members.map((member) => (
              <button key={member.id} type="button" className="assign-row" onClick={() => assignStoreTo(member.id)}>
                <UserRound size={18} aria-hidden />{member.displayName}担当
              </button>
            ))}
            <button type="button" className="assign-row" onClick={() => assignStoreTo(null)}><UserRound size={18} aria-hidden />未定（誰でも）</button>
          </div>
        </Sheet>
      )}

      {favoriteDraft && (
        <Sheet title={favoriteDraft.id ? 'いつも買うものを編集' : 'いつも買うものを登録'}
          dirty={Boolean(favoriteDraft.name) && !favoriteDraft.id}
          onClose={() => setFavoriteDraft(null)}
          footer={<>
            <button type="button" className="primary wide" disabled={!favoriteDraft.name.trim()} onClick={saveFavorite}>
              {favoriteDraft.id ? '保存する' : '登録する'}
            </button>
            {favoriteDraft.id && (
              <button type="button" className={favoriteDeleteArmed ? 'danger wide armed' : 'danger wide'} onClick={() => {
                if (favoriteDeleteArmed) { const id = favoriteDraft.id!; setFavoriteDraft(null); void deleteFavorite(id); }
                else setFavoriteDeleteArmed(true);
              }}><Trash2 size={16} aria-hidden />{favoriteDeleteArmed ? '本当に削除する' : 'いつも買うものから削除'}</button>
            )}
          </>}>
          {editingFavorite?.prediction && (
            <p className="prediction-banner">
              前回 {formatDate(editingFavorite.prediction.lastBoughtAt)}（{Math.max(0, Math.round((Date.now() - new Date(editingFavorite.prediction.lastBoughtAt).getTime()) / 86400000))}日前）
              ・{editingFavorite.prediction.daysLeft < 0
                ? `${formatDate(editingFavorite.prediction.dueAt)} ごろに切れてるかも`
                : `次は ${formatDate(editingFavorite.prediction.dueAt)} ごろ`}
              ・約{editingFavorite.prediction.cycleDays}日
            </p>
          )}
          {!favoriteDraft.id && favoriteCandidates.length > 0 && (
            <div className="favorite-picker">
              <h3>候補から選ぶ</h3>
              <div className="chip-wrap">
                {(showAllCandidates ? favoriteCandidates : favoriteCandidates.slice(0, CANDIDATE_VISIBLE_LIMIT)).map((candidate) => (
                  <span key={candidate.name} className="candidate-wrap">
                    <button type="button" aria-pressed={favoriteDraft.name.trim() === candidate.name}
                      aria-label={`${candidate.name}を候補から選ぶ`}
                      className={favoriteDraft.name.trim() === candidate.name ? 'chip candidate-chip active' : 'chip candidate-chip'}
                      onClick={() => setFavoriteDraft({
                        ...favoriteDraft, name: candidate.name,
                        cycleDays: candidate.cycleDays, unknown: false,
                        storeId: candidate.storeId ?? favoriteDraft.storeId,
                      })}>{candidate.name}</button>
                    <button type="button" className="candidate-dismiss" aria-label={`${candidate.name}を候補から消す`}
                      onClick={() => {
                        const next = [...dismissedCandidates, normalize(candidate.name)];
                        setDismissedCandidates(next);
                        localStorage.setItem('sorosoro:dismissed-candidates', JSON.stringify(next));
                      }}><X size={12} aria-hidden /></button>
                  </span>
                ))}
              </div>
              {!showAllCandidates && favoriteCandidates.length > CANDIDATE_VISIBLE_LIMIT && (
                <button type="button" className="add-chip-more" onClick={() => setShowAllCandidates(true)}>
                  ほか{favoriteCandidates.length - CANDIDATE_VISIBLE_LIMIT}件を表示<ChevronDown size={16} aria-hidden />
                </button>
              )}
            </div>
          )}
          <label className="fav-name-label">名前
            <input className="fav-name-input" value={favoriteDraft.name} maxLength={80} placeholder="例：ティッシュ"
              onChange={(e) => setFavoriteDraft({ ...favoriteDraft, name: e.target.value })} />
          </label>
          <div className="detail-divider"><p>くわしく決める（あとからでも変えられるよ）</p></div>
          <label>いつも買う店
            <select value={favoriteDraft.storeId}
              onChange={(e) => setFavoriteDraft({ ...favoriteDraft, storeId: e.target.value })}>
              <option value="">店未定</option>
              {selected.stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select>
          </label>
          <div className="field">
            <span className="field-label">何日くらい持つ？</span>
            <p className="muted field-note">履歴が貯まるまでは、この日数で「そろそろ」を出すよ。</p>
            <div className="cycle-row">
              <button type="button" aria-pressed={favoriteDraft.unknown}
                className={favoriteDraft.unknown ? 'chip active' : 'chip'}
                onClick={() => setFavoriteDraft({ ...favoriteDraft, unknown: !favoriteDraft.unknown })}>
                わからない
              </button>
              <DaysStepper label="何日くらい持つか" value={favoriteDraft.cycleDays}
                disabled={favoriteDraft.unknown}
                onChange={(days) => setFavoriteDraft({ ...favoriteDraft, cycleDays: days })} />
              <span className="muted">日くらい</span>
            </div>
          </div>
          <label>前回買った日（任意）
            <span className="date-wrap">
              <input type="date" value={favoriteDraft.lastBoughtDate}
                onChange={(e) => setFavoriteDraft({ ...favoriteDraft, lastBoughtDate: e.target.value })} />
              {!favoriteDraft.lastBoughtDate && <span className="date-empty">未設定</span>}
              {favoriteDraft.lastBoughtDate && (
                <button type="button" className="date-clear" aria-label="前回買った日を未設定にする"
                  onClick={(e) => { e.preventDefault(); setFavoriteDraft({ ...favoriteDraft, lastBoughtDate: '' }); }}>
                  <X size={17} aria-hidden />
                </button>
              )}
            </span>
          </label>
          {favoriteDraft.id && favoriteDraft.snoozed && (
            <div className="snooze-clear-row"><span>「あとで」中</span>
            <button type="button" className="text-button" onClick={() => void clearSnooze(favoriteDraft.id!)}>今すぐ出す</button></div>
          )}
        </Sheet>
      )}

      {snoozeTarget && (
        <Sheet title={`「${snoozeTarget.name}」をあとで出す`} onClose={() => setSnoozeTarget(null)}
          footer={<button type="button" className="primary wide snooze-submit" onClick={() => snoozeFavorite(snoozeDays)}>
            {snoozeDays}日後（{formatDate(new Date(Date.now() + snoozeDays * 86400000).toISOString())}（{'日月火水木金土'[new Date(Date.now() + snoozeDays * 86400000).getDay()]}））にまた出す
          </button>}>
          <button type="button" className="skip-card" onClick={skipFavorite}>
            <span>スキップ （次回{snoozeTarget.prediction?.cycleDays ?? snoozeTarget.cycleDays ?? 14}日後）</span>
            <small>今回の購入はスキップし、次回の周期でお知らせ</small>
          </button>
          <div className="field">
            <span className="field-label">○日後にまた出す</span>
            <p className="snooze-note">まだ少しあるけど、指定した日にまた知らせるよ。スキップより短く先送りしたいときはこちら。</p>
            <div className="cycle-row">
              <DaysStepper label="何日後にまた出すか" value={snoozeDays} onChange={setSnoozeDays} />
              <span className="muted">日後</span>
            </div>
          </div>
        </Sheet>
      )}

      {showStores && (
        <Sheet title="店の管理" onClose={() => setShowStores(false)}
          footer={<button type="button" className="store-add-button"
            onClick={() => { setStoreDeleteArmed(false); setStoreDraft({ id: null, name: '' }); }}>
            <Plus size={18} aria-hidden />店を追加
          </button>}>
          {selected.stores.length === 0 ? <p className="empty">店がありません</p> : (
            <ul className="row-list group-card">
              {selected.stores.map((store: Store) => (
                <li key={store.id}>
                  <SwipeRow deleteLabel={`${store.name}を削除`} editLabel={`${store.name}を編集`}
                    onDelete={() => deleteStore(store.id)}
                    onEdit={() => { setStoreDeleteArmed(false); setStoreDraft({ id: store.id, name: store.name }); }}>
                    <div className="row">
                      <StoreIcon size={18} aria-hidden /><span className="row-title flex-main">{store.name}</span>
                      <span className="muted">
                        {selected.items.filter((item) => item.storeId === store.id).length}点
                      </span>
                    </div>
                  </SwipeRow>
                </li>
              ))}
            </ul>
          )}
          <h3 className="section-subtitle">候補</h3>
          <div className="chip-wrap">
            {STORE_CANDIDATES.filter((name) => !selected.stores.some((s) => s.name === name))
              .map((name) => (
                <button key={name} type="button" className="chip"
                  onClick={() => void addStoreCandidate(name)}><Plus size={14} aria-hidden />{name}</button>
              ))}
          </div>
        </Sheet>
      )}
      {storeDraft && (
        <Sheet title={storeDraft.id ? '店を編集' : '店を追加'} dirty={Boolean(storeDraft.name) && !storeDraft.id}
          onClose={() => setStoreDraft(null)}
          footer={<>
            <button type="button" className="primary wide" disabled={!storeDraft.name.trim()} onClick={saveStore}>{storeDraft.id ? '保存する' : '登録する'}</button>
            {storeDraft.id && (
              <button type="button" className={storeDeleteArmed ? 'danger wide armed' : 'danger wide'} onClick={() => {
                if (storeDeleteArmed) { const id = storeDraft.id!; setStoreDraft(null); void deleteStore(id); }
                else setStoreDeleteArmed(true);
              }}><Trash2 size={16} aria-hidden />{storeDeleteArmed ? '本当に削除する' : '削除'}</button>
            )}
          </>}>
          <label>店名
            <input value={storeDraft.name} maxLength={80} autoFocus
              onChange={(e) => setStoreDraft({ ...storeDraft, name: e.target.value })} />
          </label>
        </Sheet>
      )}

      {confirmClearHistory && (
        <Sheet title="履歴を全部削除" onClose={() => setConfirmClearHistory(false)}
          footer={<>
            <button type="button" className="danger wide armed" onClick={() => void clearHistory()}><Trash2 size={17} aria-hidden />本当に全部削除する</button>
            <button type="button" className="wide" onClick={() => setConfirmClearHistory(false)}>やめる</button>
          </>}>
          <p className="clear-history-note">買った履歴全{selected.recentBought.length}件を全部削除するよ。なくなりそうな時期の予測の材料も一緒に消えて、元に戻せないよ。</p>
        </Sheet>
      )}

      {showHouseholds && (
        <Sheet title="リストと設定" onClose={() => { setShowHouseholds(false); setMemberRemoveArmed(''); }}>
          <div className="settings-sections">
            <section>
              <h3 className="settings-heading">リスト</h3>
              <div className="stack settings-list">
                {state.households.map((household) => (
                  <button key={household.id} type="button"
                    className={household.id === selected.id ? 'settings-list-row current' : 'settings-list-row'}
                    onClick={() => run(async () => {
                      saveHouseholdId(household.id);
                      await load(household.id);
                    })}>
                    <House size={16} aria-hidden />
                    <span className="settings-list-name">{household.name}</span>
                    <span className="settings-list-count">{household.memberCount}人</span>
                    {household.id === selected.id && <Check size={16} aria-hidden className="settings-check" />}
                  </button>
                ))}
              </div>
              {selected.role === 'owner' && !editingListName && (
                <button type="button" className="text-button" onClick={() => setEditingListName(true)}>
                  リスト名を変える
                </button>
              )}
              {selected.role === 'owner' && editingListName && (
                <div className="inline-form">
                  <input value={renameHousehold} aria-label="リスト名"
                    onChange={(e) => setRenameHousehold(e.target.value)} />
                  <button type="button" className="primary save-button"
                    disabled={!renameHousehold.trim() || renameHousehold.trim() === selected.name}
                    onClick={() => void saveHouseholdName()}>保存</button>
                  <button type="button" onClick={() => { setRenameHousehold(selected.name); setEditingListName(false); }}>やめる</button>
                </div>
              )}
            </section>

            <section>
              <h3 className="settings-heading">ユーザー名</h3>
              {!state.me.displayName || state.me.displayName === 'メンバー' ? (
                <p className="muted">未設定だと「名前未設定」と出るよ。</p>
              ) : null}
              <div className="inline-form">
                <input value={displayName} placeholder="ユーザー名" maxLength={40} aria-label="ユーザー名"
                  onChange={(e) => setDisplayName(e.target.value)} />
                <button type="button" className="primary save-button"
                  disabled={!displayName.trim() || displayName.trim() === state.me.displayName}
                  onClick={saveDisplayName}>保存</button>
              </div>
            </section>

            <section>
              <h3 className="settings-heading"><Users size={16} aria-hidden />「{selected.name}」の参加者</h3>
              <ul className="member-card">
                {selected.members.map((member) => (
                  <li key={member.id}>
                    <span>{member.displayName}{member.id === state.me.id ? '（自分）' : ''}</span>
                    {member.role === 'owner' && <span className="member-role">作った人</span>}
                    {selected.role === 'owner' && member.id !== state.me.id && (
                      <button type="button"
                        className={memberRemoveArmed === member.id ? 'member-remove armed' : 'member-remove'}
                        aria-label={memberRemoveArmed === member.id
                          ? `${member.displayName}を本当に外す` : `${member.displayName}を外す`}
                        title={memberRemoveArmed === member.id ? '本当に外す' : '外す'}
                        onClick={() => {
                          if (memberRemoveArmed !== member.id) {
                            setMemberRemoveArmed(member.id);
                            return;
                          }
                          setMemberRemoveArmed('');
                          void run(async () => {
                            await api(`/api/households/${selected.id}/members/${member.id}`,
                              { method: 'DELETE' });
                            await load(selected.id);
                            setNotice(`${member.displayName}を外しました`);
                          });
                        }}><X size={18} aria-hidden /></button>
                    )}
                  </li>
                ))}
              </ul>
            </section>

            <section>
              <h3 className="settings-heading">招待する</h3>
              <p className="muted">リンクを送るか、コードを伝えてね。</p>
              {inviteCode ? (
                <>
                  <p className="invite-code">{inviteCode}</p>
                  <button type="button" className="primary wide invite-copy" onClick={() => {
                    void (async () => {
                      try {
                        await navigator.clipboard.writeText(inviteCode);
                        setNotice('招待コードをコピーしました');
                      } catch {
                        setError('コードをコピーできませんでした');
                      }
                    })();
                  }}><Copy size={15} aria-hidden />コードをコピー</button>
                  <button type="button" className="wide invite-copy" onClick={() => {
                    void (async () => {
                      try {
                        await navigator.clipboard.writeText(
                          inviteLink(window.location.origin, inviteCode),
                        );
                        setNotice('招待リンクをコピーしました');
                      } catch {
                        setError('リンクをコピーできませんでした');
                      }
                    })();
                  }}><Copy size={15} aria-hidden />リンクをコピー</button>
                </>
              ) : (
                <p className="muted">この端末ではコードを保存して表示します。表示されないときは作り直してね。</p>
              )}
              {selected.role === 'owner' && (
                <button type="button" className="invite-regen" onClick={() => {
                  if (!inviteRegenArmed) { setInviteRegenArmed(true); return; }
                  setInviteRegenArmed(false);
                  void run(async () => {
                    const result = await api<{ inviteCode: string }>(
                      `/api/households/${selected.id}/regenerate-invite`,
                      { method: 'POST', body: JSON.stringify({}) });
                    setInviteCode(result.inviteCode); localStorage.setItem(`sorosoro:invite:${selected.id}`, result.inviteCode);
                  });
                }}>{inviteRegenArmed ? '古いコードは使えなくなるよ。本当に作り直す？' : 'コードを作り直す'}</button>
              )}
            </section>

            <section>
              <h3 className="settings-heading">別のリスト</h3>
              <label>別のリストに参加
                <span className="inline-form">
                  <input value={joinCode} placeholder="招待コード" autoCapitalize="characters" className="join-code-input"
                    aria-label="招待コード" onChange={(e) => setJoinCode(e.target.value.toUpperCase())} />
                  <button type="button" className="save-button alt-button"
                    disabled={!joinCode.trim() || (!hasUsername && !displayName.trim())}
                    onClick={joinHousehold}>参加</button>
                </span>
              </label>
              {!hasUsername && !displayName.trim() && (
                <p className="muted">参加する前に、上のユーザー名を入れてね</p>
              )}
              <label>新しいリストを作る
                <span className="inline-form">
                  <input value={householdName} aria-label="新しいリスト名" placeholder="例：実家のリスト"
                    onChange={(e) => setHouseholdName(e.target.value)} />
                  <button type="button" className="save-button alt-button" disabled={!householdName.trim()} onClick={createHousehold}>作る</button>
                </span>
              </label>
            </section>

            <section>
              <h3 className="settings-heading">退出・削除</h3>
              {selected.role === 'owner' ? (
                <button type="button" className={householdActionArmed === 'delete' ? 'danger wide armed' : 'danger wide'} onClick={() => {
                  if (householdActionArmed === 'delete') {
                    void run(async () => {
                      await api(`/api/households/${selected.id}`, { method: 'DELETE' });
                      setShowHouseholds(false); setInviteCode('');
                      await load(null);
                    });
                  } else setHouseholdActionArmed('delete');
                }}><Trash2 size={16} aria-hidden />{householdActionArmed === 'delete' ? '本当に削除する（全部消えるよ）' : 'このリストを削除する'}</button>
              ) : (
                <button type="button" className={householdActionArmed === 'leave' ? 'danger wide armed' : 'danger wide'} onClick={() => {
                  if (householdActionArmed === 'leave') {
                    void run(async () => {
                      await api(`/api/households/${selected.id}/leave`,
                        { method: 'POST', body: JSON.stringify({}) });
                      setShowHouseholds(false);
                      await load(null);
                    });
                  } else setHouseholdActionArmed('leave');
                }}>{householdActionArmed === 'leave' ? '本当に抜ける' : 'このリストから抜ける'}</button>
              )}
              <p className="muted">
                <a href="/privacy.html">プライバシーポリシー</a>{' / '}
                <a href="/terms.html">利用規約</a>{' / '}
                <a href="https://x.com/moka_webapps" target="_blank" rel="noreferrer">感想を送る</a>
              </p>
            </section>
          </div>
        </Sheet>
      )}

      {notice && !undoItemId && (
        <div className={tab !== 'history' ? 'toast toast-with-action' : 'toast toast-no-action'} role="status">{notice}</div>
      )}
      {undoItemId && (
        <div className={tab !== 'history' ? 'toast toast-with-action' : 'toast toast-no-action'} role="status">
          買ったことにしたよ
          <button type="button" onClick={() => restoreItem(undoItemId)}><RotateCcw size={14} aria-hidden />戻す</button>
        </div>
      )}
    </main>
  );
}
