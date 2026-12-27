import {
  useCallback, useEffect, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react';
import {
  BellRing, Check, History, House, ListChecks, MessageSquarePlus, Minus, Pencil,
  LayoutGrid, Plus, RotateCcw, Search, Settings, Store as StoreIcon, Trash2, UserRound, X, ChevronDown, Copy, Users,
} from 'lucide-react';
import { api, savedHouseholdId, saveHouseholdId, type AppState, type Favorite, type Item } from './api';

const STORE_CANDIDATES = ['スーパー', 'ドラッグストア', '100均', 'コンビニ', 'ホームセンター', 'ネット'];
const FAVORITE_CANDIDATES = [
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
  return (
    <span className="days-stepper">
      <button type="button" disabled={disabled} aria-label={`${label}を1日減らす`}
        onClick={() => onChange(clamp(value - 1))}><Minus size={18} aria-hidden /></button>
      <input type="number" inputMode="numeric" min={1} max={365} value={value} disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(clamp(Number(e.target.value)))} />
      <button type="button" disabled={disabled} aria-label={`${label}を1日増やす`}
        onClick={() => onChange(clamp(value + 1))}><Plus size={18} aria-hidden /></button>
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
  const [inviteCode, setInviteCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showAddItem, setShowAddItem] = useState(false);
  const [itemName, setItemName] = useState('');
  const [itemMemo, setItemMemo] = useState('');
  const [itemStoreId, setItemStoreId] = useState('');
  const [itemAssigneeId, setItemAssigneeId] = useState('');
  const [alsoFavorite, setAlsoFavorite] = useState(false);
  const [assignItem, setAssignItem] = useState<Item | null>(null);
  const [assignStore, setAssignStore] = useState<{ id: string | null; label: string } | null>(null);
  const [editingItem, setEditingItem] = useState<(Item & { bought?: boolean }) | null>(null);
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
  const [undoItemId, setUndoItemId] = useState<string | null>(null);
  const [buyingIds, setBuyingIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllChips, setShowAllChips] = useState(false);
  const [historyVisible, setHistoryVisible] = useState(20);
  const undoTimer = useRef<number | null>(null);
  const autoCreating = useRef(false);
  const [hintCount] = useState(() => {
    const count = Number(localStorage.getItem('sorosoro:hintCount') ?? '0');
    localStorage.setItem('sorosoro:hintCount', String(count + 1));
    return count;
  });
  const [soonExplained, setSoonExplained] = useState(
    () => localStorage.getItem('sorosoro:soonExplained') === '1',
  );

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

  useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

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

  const favoriteCandidates = useMemo(() => {
    if (!selected) return FAVORITE_CANDIDATES;
    const registered = new Set(selected.favorites.map((f) => normalize(f.name)));
    const fromList = [...selected.items, ...selected.recentBought]
      .map((item) => item.name)
      .filter((name) => !registered.has(normalize(name)));
    const merged = new Map<string, { name: string; cycleDays: number }>();
    for (const name of fromList) merged.set(normalize(name), { name, cycleDays: 14 });
    for (const candidate of FAVORITE_CANDIDATES) {
      if (!registered.has(normalize(candidate.name)) && !merged.has(normalize(candidate.name))) {
        merged.set(normalize(candidate.name), candidate);
      }
    }
    return [...merged.values()];
  }, [selected]);

  async function saveDisplayName() {
    if (!displayName.trim()) return;
    await run(async () => {
      await api('/api/me', { method: 'PATCH', body: JSON.stringify({ displayName: displayName.trim() }) });
      setNotice('ユーザー名を保存しました');
      await load(selected?.id);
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
  async function joinHousehold() {
    await run(async () => {
      await saveNameIfChanged();
      const result = await api<{ id: string }>('/api/households/join', {
        method: 'POST', body: JSON.stringify({ inviteCode: joinCode }),
      });
      saveHouseholdId(result.id);
      setJoinCode(''); setShowHouseholds(false);
      await load(result.id);
    });
  }
  async function addItem() {
    if (!selected || !itemName.trim()) return;
    await run(async () => {
      const result = await api<{ already: boolean }>(`/api/households/${selected.id}/items`, {
        method: 'POST',
        body: JSON.stringify({
          name: itemName.trim(), storeId: itemStoreId || null, memo: itemMemo.trim(),
          alsoFavorite, assigneeId: multiMember ? (itemAssigneeId || null) : null,
        }),
      });
      setNotice(result.already ? 'すでにリストにあります' : 'リストに追加しました');
      setItemName(''); setItemMemo(''); setAlsoFavorite(false); setItemAssigneeId('');
      setShowAddItem(false);
      await load(selected.id);
    });
  }
  async function addFavoriteToList(favorite: Favorite) {
    if (!selected || isListed(favorite)) return;
    await run(async () => {
      const result = await api<{ already: boolean }>(`/api/households/${selected.id}/items`, {
        method: 'POST',
        body: JSON.stringify({ name: favorite.name, storeId: favorite.storeId, favoriteId: favorite.id }),
      });
      setNotice(result.already ? 'すでにリストにあります' : `${favorite.name}をリストに入れました`);
      await load(selected.id);
    });
  }
  async function buyItem(item: Item) {
    if (!selected || buyingIds.has(item.id)) return;
    setBuyingIds((current) => new Set(current).add(item.id));
    try { navigator.vibrate?.(30); } catch { /* unsupported */ }
    await new Promise((resolve) => window.setTimeout(resolve, 450));
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${item.id}/buy`, {
        method: 'POST', body: JSON.stringify({}),
      });
      setUndoItemId(item.id);
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
      undoTimer.current = window.setTimeout(() => setUndoItemId(null), 6000);
      await load(selected.id);
    });
    setBuyingIds((current) => { const next = new Set(current); next.delete(item.id); return next; });
  }
  async function restoreItem(itemId: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${itemId}/restore`, {
        method: 'POST', body: JSON.stringify({}),
      });
      setUndoItemId(null);
      setNotice('リストに戻しました');
      await load(selected.id);
    });
  }
  async function deleteItem(itemId: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${itemId}`, { method: 'DELETE' });
      setNotice('削除しました');
      await load(selected.id);
    });
  }
  async function saveEditingItem() {
    if (!selected || !editingItem || !editingItem.name.trim()) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${editingItem.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editingItem.name.trim(), storeId: editingItem.storeId,
          memo: editingItem.memo.trim(),
          assigneeId: multiMember ? editingItem.assigneeId : undefined,
          alsoFavorite,
        }),
      });
      setEditingItem(null); setAlsoFavorite(false);
      await load(selected.id);
    });
  }
  async function saveEditingHistory() {
    if (!selected || !editingHistory || !editingHistory.name.trim()) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${editingHistory.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editingHistory.name.trim(), storeId: editingHistory.storeId,
          memo: editingHistory.memo.trim(), alsoFavorite,
        }),
      });
      setEditingHistory(null); setAlsoFavorite(false);
      await load(selected.id);
    });
  }
  async function assignItemTo(assigneeId: string | null) {
    if (!selected || !assignItem) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${assignItem.id}`, {
        method: 'PATCH', body: JSON.stringify({ assigneeId }),
      });
      setAssignItem(null); setNotice('担当を割り振りました');
      await load(selected.id);
    });
  }
  async function assignStoreTo(assigneeId: string | null) {
    if (!selected || !assignStore) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/assign-bulk`, {
        method: 'PATCH', body: JSON.stringify({ storeId: assignStore.id, assigneeId }),
      });
      setAssignStore(null); setNotice('担当を割り振りました');
      await load(selected.id);
    });
  }
  function openFavoriteDraft(favorite?: Favorite) {
    setFavoriteDeleteArmed(false);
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
    await run(async () => {
      const body = JSON.stringify({
        name: favoriteDraft.name.trim(),
        storeId: favoriteDraft.storeId || null,
        cycleDays: favoriteDraft.unknown ? null : favoriteDraft.cycleDays,
        lastBoughtDate: favoriteDraft.lastBoughtDate || null,
      });
      if (favoriteDraft.id) {
        await api(`/api/households/${selected.id}/favorites/${favoriteDraft.id}`, { method: 'PATCH', body });
      } else {
        await api(`/api/households/${selected.id}/favorites`, { method: 'POST', body });
      }
      setFavoriteDraft(null);
      await load(selected.id);
    });
  }
  async function deleteFavorite(favoriteId: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/favorites/${favoriteId}`, { method: 'DELETE' });
      setNotice('削除しました');
      await load(selected.id);
    });
  }
  async function snoozeFavorite(days: number) {
    if (!selected || !snoozeTarget) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/favorites/${snoozeTarget.id}/snooze`, {
        method: 'POST', body: JSON.stringify({ days }),
      });
      setSnoozeTarget(null);
      await load(selected.id);
    });
  }
  async function skipFavorite() {
    if (!selected || !snoozeTarget) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/favorites/${snoozeTarget.id}/skip`, {
        method: 'POST',
        body: JSON.stringify({ cycleDays: snoozeTarget.prediction?.cycleDays }),
      });
      setSnoozeTarget(null);
      await load(selected.id);
    });
  }
  async function saveStore() {
    if (!selected || !storeDraft || !storeDraft.name.trim()) return;
    await run(async () => {
      if (storeDraft.id) {
        await api(`/api/households/${selected.id}/stores/${storeDraft.id}`, {
          method: 'PATCH', body: JSON.stringify({ name: storeDraft.name.trim() }),
        });
      } else {
        await api(`/api/households/${selected.id}/stores`, {
          method: 'POST', body: JSON.stringify({ name: storeDraft.name.trim() }),
        });
      }
      setStoreDraft(null);
      await load(selected.id);
    });
  }
  async function deleteStore(storeId: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/stores/${storeId}`, { method: 'DELETE' });
      if (selectedStoreId === storeId) setSelectedStoreId('all');
      setNotice('店を削除しました');
      await load(selected.id);
    });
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
          <button onClick={joinHousehold}>参加する</button>
        </section>
        <p className="muted">
          <a href="/privacy.html">プライバシーポリシー</a>{' / '}
          <a href="/terms.html">利用規約</a>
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
        <span className="app-title">{tab === 'list' ? (selected.items.length === 0 ? '買うものは今ないよ' : `買うもの ${selected.items.length}点`) : tab === 'favorites' ? 'いつも買うもの' : '履歴'}</span>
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
            {showHint && <p className="hint">タップで買ったことに・右スワイプで編集・左スワイプで削除</p>}
            {visibleItems.length === 0 ? (
              <div className="empty-card">
                <p>{searchQuery ? '見つかりませんでした' : '買うものは今ないよ。下のボタンから追加してね'}</p>
                {!searchQuery && selected.stores.length === 0 && (
                  <div className="chip-wrap">
                    {STORE_CANDIDATES.map((name) => (
                      <button key={name} type="button" className="chip"
                        onClick={() => run(async () => {
                          await api(`/api/households/${selected.id}/stores`, {
                            method: 'POST', body: JSON.stringify({ name }),
                          });
                          await load(selected.id);
                        })}><Plus size={14} aria-hidden />{name}</button>
                    ))}
                  </div>
                )}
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
                            aria-label={`${item.name}のメモを編集`}
                            onClick={() => { setAlsoFavorite(false); setItemDeleteArmed(false); setEditingItem(item); }}>
                            {item.memo ? <Pencil size={17} aria-hidden /> : <MessageSquarePlus size={18} aria-hidden />}
                          </button>
                          {multiMember && (
                            <button type="button" className="assignee-button"
                              aria-label={`${item.name}の担当を割り振る`}
                              onClick={() => setAssignItem(item)}>
                              {item.assigneeName ?? <UserRound size={18} aria-hidden />}
                            </button>
                          )}
                        </div>
                      </SwipeRow>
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
              <p className="empty-card fav-empty">よく買うものを登録しておくと、「＋リストへ」でリストに入れられるよ。何回か買うと、実際に買った間隔からなくなりそうな時期を教えてくれるよ。登録は画面下の「＋ いつも買うものを登録」からだよ。</p>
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
              <p className="empty-card history-empty">まだ買ったものはないよ。リストの品物をタップして買ったことにすると、ここに残るよ。</p>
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
            <select value={itemStoreId} onChange={(e) => setItemStoreId(e.target.value)}>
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
                {favoriteCandidates.map((candidate) => (
                  <button key={candidate.name} type="button" aria-pressed={favoriteDraft.name.trim() === candidate.name}
                    aria-label={`${candidate.name}を候補から選ぶ`}
                    className={favoriteDraft.name.trim() === candidate.name ? 'chip candidate-chip active' : 'chip candidate-chip'}
                    onClick={() => setFavoriteDraft({
                      ...favoriteDraft, name: candidate.name,
                      cycleDays: candidate.cycleDays, unknown: false,
                    })}>{candidate.name}</button>
                ))}
              </div>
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
            <button type="button" className="text-button" onClick={() => run(async () => {
              await api(`/api/households/${selected.id}/favorites/${favoriteDraft.id}/clear-snooze`,
                { method: 'POST', body: JSON.stringify({}) });
              setFavoriteDraft(null);
              await load(selected.id);
            })}>今すぐ出す</button></div>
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
                  onClick={() => run(async () => {
                    await api(`/api/households/${selected.id}/stores`, {
                      method: 'POST', body: JSON.stringify({ name }),
                    });
                    await load(selected.id);
                  })}><Plus size={14} aria-hidden />{name}</button>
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
            <button type="button" className="danger wide armed" onClick={() => run(async () => {
              await api(`/api/households/${selected.id}/history`, { method: 'DELETE' });
              setConfirmClearHistory(false);
              setNotice('履歴を削除しました');
              await load(selected.id);
            })}><Trash2 size={17} aria-hidden />本当に全部削除する</button>
            <button type="button" className="wide" onClick={() => setConfirmClearHistory(false)}>やめる</button>
          </>}>
          <p className="clear-history-note">買った履歴全{selected.recentBought.length}件を全部削除するよ。なくなりそうな時期の予測の材料も一緒に消えて、元に戻せないよ。</p>
        </Sheet>
      )}

      {showHouseholds && (
        <Sheet title="リストと設定" onClose={() => setShowHouseholds(false)}>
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
                    onClick={() => run(async () => {
                      await api(`/api/households/${selected.id}`, {
                        method: 'PATCH', body: JSON.stringify({ name: renameHousehold.trim() }),
                      });
                      setEditingListName(false);
                      await load(selected.id);
                    })}>保存</button>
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
                  </li>
                ))}
              </ul>
            </section>

            <section>
              <h3 className="settings-heading">招待する</h3>
              <p className="muted">家族に伝えて入力してもらってね。</p>
              {inviteCode ? (
                <>
                  <p className="invite-code">{inviteCode}</p>
                  <button type="button" className="primary wide invite-copy" onClick={() => {
                    void navigator.clipboard?.writeText(inviteCode);
                    setNotice('招待コードをコピーしました');
                  }}><Copy size={15} aria-hidden />コピー</button>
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
                  <button type="button" className="save-button alt-button" disabled={!joinCode.trim()} onClick={joinHousehold}>参加</button>
                </span>
              </label>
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
                <a href="/terms.html">利用規約</a>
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
