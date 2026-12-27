import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  api,
  savedHouseholdId,
  saveHouseholdId,
  type AppState,
  type Favorite,
  type Item,
} from './api';

const STORE_CANDIDATES = [
  { name: 'スーパー', emoji: '🛒' },
  { name: 'ドラッグストア', emoji: '💊' },
  { name: '100均', emoji: '🧺' },
  { name: 'コンビニ', emoji: '🏪' },
];

/** cycleDays is a rough guide for display only; prediction never uses it. */
const FAVORITE_CANDIDATES = [
  { name: 'ティッシュ', emoji: '🧻', cycleDays: 14 },
  { name: 'トイレットペーパー', emoji: '🧻', cycleDays: 21 },
  { name: '歯磨き粉', emoji: '🪥', cycleDays: 45 },
  { name: 'ゴミ袋', emoji: '🗑️', cycleDays: 30 },
  { name: '洗剤', emoji: '🧴', cycleDays: 30 },
  { name: 'シャンプー', emoji: '🫧', cycleDays: 30 },
  { name: '牛乳', emoji: '🥛', cycleDays: 4 },
  { name: '卵', emoji: '🥚', cycleDays: 7 },
  { name: '米', emoji: '🍚', cycleDays: 30 },
];

type Tab = 'list' | 'favorites' | 'history';
type HistoryItem = NonNullable<AppState['selected']>['recentBought'][number];

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/**
 * Row with iOS-style swipe-to-delete: swipe right-to-left to reveal the
 * red 削除 button, then tap it. Used by every screen for consistency.
 */
function SwipeDeleteRow({
  children,
  onDelete,
  deleteLabel,
}: {
  children: ReactNode;
  onDelete: () => void;
  deleteLabel: string;
}) {
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState(false);
  const startX = useRef<number | null>(null);
  const startOffset = useRef(0);
  const moved = useRef(false);
  const REVEAL = 84;

  function onPointerDown(event: ReactPointerEvent) {
    startX.current = event.clientX;
    startOffset.current = open ? -REVEAL : 0;
    moved.current = false;
  }

  function onPointerMove(event: ReactPointerEvent) {
    if (startX.current === null) return;
    const delta = event.clientX - startX.current;
    if (Math.abs(delta) > 6) moved.current = true;
    const next = Math.max(-REVEAL, Math.min(0, startOffset.current + delta));
    setOffset(next);
  }

  function onPointerUp() {
    if (startX.current === null) return;
    startX.current = null;
    const shouldOpen = offset < -REVEAL / 2;
    setOpen(shouldOpen);
    setOffset(shouldOpen ? -REVEAL : 0);
  }

  return (
    <div className="swipe-row">
      <button
        type="button"
        className="swipe-delete"
        aria-label={deleteLabel}
        onFocus={() => {
          setOpen(true);
          setOffset(-REVEAL);
        }}
        onClick={() => {
          setOpen(false);
          setOffset(0);
          onDelete();
        }}
      >
        削除
      </button>
      <div
        className="swipe-content"
        style={{ transform: `translateX(${offset}px)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClickCapture={(event) => {
          // A swipe should not also trigger the row's tap action.
          if (moved.current) {
            event.preventDefault();
            event.stopPropagation();
            moved.current = false;
          } else if (open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setOffset(0);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-header">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<Tab>('list');
  const [selectedStoreId, setSelectedStoreId] = useState<string | 'all'>('all');
  const [showHouseholds, setShowHouseholds] = useState(false);
  const [householdName, setHouseholdName] = useState('うちのリスト');
  const [joinCode, setJoinCode] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showAddItem, setShowAddItem] = useState(false);
  const [itemName, setItemName] = useState('');
  const [itemMemo, setItemMemo] = useState('');
  const [itemStoreId, setItemStoreId] = useState<string>('');
  const [itemAssigneeId, setItemAssigneeId] = useState<string>('');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [assignItem, setAssignItem] = useState<Item | null>(null);
  const [assignStore, setAssignStore] = useState<{ id: string | null; label: string } | null>(null);
  const [alsoFavorite, setAlsoFavorite] = useState(false);
  const [memoItem, setMemoItem] = useState<Item | null>(null);
  const [memoText, setMemoText] = useState('');
  const [editingFavorite, setEditingFavorite] = useState<Favorite | null>(null);
  const [undoItemId, setUndoItemId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllFavoriteChips, setShowAllFavoriteChips] = useState(false);
  const undoTimer = useRef<number | null>(null);

  const selected = state?.selected ?? null;

  const load = useCallback(async (householdId?: string | null) => {
    const id = householdId ?? savedHouseholdId();
    const query = id ? `?householdId=${encodeURIComponent(id)}` : '';
    const data = await api<AppState>(`/api/state${query}`);
    setState(data);
    setDisplayName(data.me.displayName);
    if (data.selected) {
      saveHouseholdId(data.selected.id);
      setAssigneeFilter((current) =>
        current === 'all' || current === 'undecided' ||
        data.selected!.members.some((member) => member.id === current)
          ? current
          : 'all',
      );
      setItemStoreId((current) =>
        data.selected!.stores.some((store) => store.id === current)
          ? current
          : (data.selected!.stores[0]?.id ?? ''),
      );
    }
  }, []);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : '失敗しました');
    }
  }, []);

  const visibleItems = useMemo(() => {
    if (!selected) return [];
    const byStore = selectedStoreId === 'all'
      ? selected.items
      : selected.items.filter((item) => item.storeId === selectedStoreId);
    if (assigneeFilter === 'all') return byStore;
    if (assigneeFilter === 'undecided') return byStore.filter((item) => !item.assigneeId);
    return byStore.filter((item) => item.assigneeId === assigneeFilter);
  }, [selected, selectedStoreId, assigneeFilter]);

  const searchedItems = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase('ja-JP');
    if (!query) return visibleItems;
    return visibleItems.filter(
      (item) =>
        item.name.toLocaleLowerCase('ja-JP').includes(query) ||
        item.memo.toLocaleLowerCase('ja-JP').includes(query),
    );
  }, [visibleItems, searchQuery]);

  const groupedItems = useMemo(() => {
    if (!selected) return [];
    const groups = [
      ...selected.stores.map((store) => ({
        key: store.id,
        label: `${store.emoji} ${store.name}`,
        storeId: store.id as string | null,
        items: searchedItems.filter((item) => item.storeId === store.id),
      })),
      {
        key: 'undecided',
        label: '店未定',
        storeId: null as string | null,
        items: searchedItems.filter((item) => item.storeId === null),
      },
    ];
    return groups.filter((group) => group.items.length > 0);
  }, [selected, searchedItems]);

  const addSheetFavorites = useMemo(() => {
    if (!selected) return [];
    const normalize = (name: string) => name.trim().toLocaleLowerCase('ja-JP');
    return selected.favorites
      .filter(
        (favorite) =>
          !selected.items.some(
            (item) =>
              item.favoriteId === favorite.id ||
              (normalize(item.name) === normalize(favorite.name) &&
                item.storeId === favorite.storeId),
          ),
      )
      .sort((a, b) => {
        const aSoon = a.prediction?.soon ? 0 : 1;
        const bSoon = b.prediction?.soon ? 0 : 1;
        if (aSoon !== bSoon) return aSoon - bSoon;
        const aDays = a.prediction?.daysLeft ?? Number.POSITIVE_INFINITY;
        const bDays = b.prediction?.daysLeft ?? Number.POSITIVE_INFINITY;
        return aDays - bDays || a.name.localeCompare(b.name, 'ja-JP');
      });
  }, [selected]);

  const soonFavorites = useMemo(
    () =>
      (selected?.favorites ?? []).filter(
        (favorite) =>
          favorite.prediction?.soon &&
          !selected?.items.some((item) => item.favoriteId === favorite.id),
      ),
    [selected],
  );

  async function saveDisplayName() {
    if (!displayName.trim()) return;
    await run(async () => {
      await api('/api/me', {
        method: 'PATCH',
        body: JSON.stringify({ displayName: displayName.trim() }),
      });
      setNotice('ユーザー名を保存しました');
      await load(selected?.id);
    });
  }

  async function createHousehold() {
    await run(async () => {
      const result = await api<{ id: string; inviteCode: string }>('/api/households', {
        method: 'POST',
        body: JSON.stringify({ name: householdName }),
      });
      saveHouseholdId(result.id);
      setInviteCode(result.inviteCode);
      setNotice('家庭のリストを作りました。招待コードを家族に伝えてください');
      await load(result.id);
    });
  }

  async function joinHousehold() {
    await run(async () => {
      const result = await api<{ id: string }>('/api/households/join', {
        method: 'POST',
        body: JSON.stringify({ inviteCode: joinCode }),
      });
      saveHouseholdId(result.id);
      setJoinCode('');
      setShowHouseholds(false);
      await load(result.id);
    });
  }

  async function addStore(name: string, emoji: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/stores`, {
        method: 'POST',
        body: JSON.stringify({ name, emoji }),
      });
      await load(selected.id);
    });
  }

  async function addItem() {
    if (!selected || !itemName.trim()) return;
    await run(async () => {
      const result = await api<{ already: boolean }>(
        `/api/households/${selected.id}/items`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: itemName.trim(),
            storeId: itemStoreId || null,
            memo: itemMemo.trim(),
            alsoFavorite,
            assigneeId: itemAssigneeId || null,
          }),
        },
      );
      setNotice(result.already ? 'すでにリストにあります' : 'リストに追加しました');
      setItemName('');
      setItemMemo('');
      setAlsoFavorite(false);
      setItemAssigneeId('');
      setShowAddItem(false);
      await load(selected.id);
    });
  }

  async function addFavoriteToList(favorite: Favorite) {
    if (!selected) return;
    await run(async () => {
      const result = await api<{ already: boolean }>(
        `/api/households/${selected.id}/items`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: favorite.name,
            storeId: favorite.storeId,
            favoriteId: favorite.id,
          }),
        },
      );
      setNotice(result.already ? 'すでにリストにあります' : `${favorite.name}を追加しました`);
      await load(selected.id);
    });
  }

  async function buyItem(itemId: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${itemId}/buy`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setUndoItemId(itemId);
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
      undoTimer.current = window.setTimeout(() => setUndoItemId(null), 6000);
      await load(selected.id);
    });
  }

  async function restoreItem(itemId: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${itemId}/restore`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setUndoItemId(null);
      setNotice('リストに戻しました');
      await load(selected.id);
    });
  }

  async function deleteItem(itemId: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${itemId}`, {
        method: 'DELETE',
      });
      setNotice('削除しました');
      await load(selected.id);
    });
  }

  async function saveMemo() {
    if (!selected || !memoItem) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${memoItem.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ memo: memoText.trim(), assigneeId: memoItem.assigneeId }),
      });
      setMemoItem(null);
      await load(selected.id);
    });
  }

  async function assignItemTo(assigneeId: string | null) {
    if (!selected || !assignItem) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/${assignItem.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ assigneeId }),
      });
      setAssignItem(null);
      setNotice('担当を割り振りました');
      await load(selected.id);
    });
  }

  async function assignStoreTo(assigneeId: string | null) {
    if (!selected || !assignStore) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/items/assign-bulk`, {
        method: 'PATCH',
        body: JSON.stringify({ storeId: assignStore.id, assigneeId }),
      });
      setAssignStore(null);
      setNotice('担当を割り振りました');
      await load(selected.id);
    });
  }

  async function addFavoriteCandidate(candidate: (typeof FAVORITE_CANDIDATES)[number]) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/favorites`, {
        method: 'POST',
        body: JSON.stringify({
          name: candidate.name,
          emoji: candidate.emoji,
          storeId: selected.stores[0]?.id ?? null,
          // Rough guide for display only; prediction ignores this value.
          cycleDays: candidate.cycleDays,
        }),
      });
      await load(selected.id);
    });
  }

  async function saveFavorite() {
    if (!selected || !editingFavorite) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/favorites/${editingFavorite.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editingFavorite.name,
          storeId: editingFavorite.storeId,
          emoji: editingFavorite.emoji,
          cycleDays: editingFavorite.cycleDays,
          lastBoughtDate: editingFavorite.lastBoughtDate,
        }),
      });
      setEditingFavorite(null);
      await load(selected.id);
    });
  }

  async function deleteFavorite(favoriteId: string) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/favorites/${favoriteId}`, {
        method: 'DELETE',
      });
      setNotice('削除しました');
      await load(selected.id);
    });
  }

  async function registerSuggestion(suggestion: NonNullable<AppState['selected']>['frequentSuggestions'][number]) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/favorites`, {
        method: 'POST',
        body: JSON.stringify({ name: suggestion.name, storeId: suggestion.storeId }),
      });
      setNotice(`${suggestion.name}をいつも買うものに登録しました`);
      await load(selected.id);
    });
  }

  async function dismissSuggestion(suggestion: NonNullable<AppState['selected']>['frequentSuggestions'][number]) {
    if (!selected) return;
    await run(async () => {
      await api(`/api/households/${selected.id}/favorite-suggestions/dismiss`, {
        method: 'POST',
        body: JSON.stringify({
          normalizedName: suggestion.normalizedName,
          storeId: suggestion.storeId,
        }),
      });
      await load(selected.id);
    });
  }

  if (!state) {
    return (
      <main className="shell">
        <p className="muted">{error || '読み込み中…'}</p>
      </main>
    );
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
          <h2>ユーザー名</h2>
          <label>
            ユーザー名
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="ユーザー名"
              maxLength={40}
            />
          </label>
          <button onClick={saveDisplayName}>保存</button>
        </section>
        <section className="card">
          <h2>家庭のリストを作る</h2>
          <label>
            リスト名
            <input
              value={householdName}
              onChange={(e) => setHouseholdName(e.target.value)}
            />
          </label>
          <button className="primary" onClick={createHousehold}>
            作る
          </button>
        </section>
        <section className="card">
          <h2>招待コードで参加する</h2>
          <label>
            招待コード
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              autoCapitalize="characters"
            />
          </label>
          <button onClick={joinHousehold}>参加する</button>
        </section>
        <p className="muted">
          <a href="/privacy.html">プライバシーポリシー</a>
          {' / '}
          <a href="/terms.html">利用規約</a>
        </p>
      </main>
    );
  }

  const storeName = (storeId: string | null) =>
    selected.stores.find((store) => store.id === storeId)?.name ?? '店未定';

  return (
    <main className="shell app-shell">
      <header className="topbar">
        <button
          className="household-button"
          onClick={() => setShowHouseholds(true)}
          aria-haspopup="dialog"
        >
          🏠 {selected.name} <span aria-hidden>⌄</span>
        </button>
        <span className="muted">
          {state.me.displayName}・{selected.members.length}人で共有中
        </span>
      </header>

      {error && <p className="alert">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <div className="tab-panel">
        {tab === 'list' && (
          <section aria-label="店ごとの買い物リスト">
            <button className="primary add-button" onClick={() => { setShowAllFavoriteChips(false); setShowAddItem(true); }}>
              ＋ 買うものを追加
            </button>

            <div className="store-chips" role="tablist" aria-label="店の切り替え">
              <button
                role="tab"
                aria-selected={selectedStoreId === 'all'}
                className={selectedStoreId === 'all' ? 'chip active' : 'chip'}
                onClick={() => setSelectedStoreId('all')}
              >
                全部 {selected.items.length}
              </button>
              {selected.stores.map((store) => (
                <button
                  key={store.id}
                  role="tab"
                  aria-selected={selectedStoreId === store.id}
                  className={selectedStoreId === store.id ? 'chip active' : 'chip'}
                  onClick={() => setSelectedStoreId(store.id)}
                >
                  {store.emoji} {store.name}{' '}
                  {selected.items.filter((item) => item.storeId === store.id).length}
                </button>
              ))}
            </div>

            <div className="store-chips" role="tablist" aria-label="担当の切り替え">
              <button role="tab" aria-selected={assigneeFilter === 'all'} className={assigneeFilter === 'all' ? 'chip active' : 'chip'} onClick={() => setAssigneeFilter('all')}>
                担当：全員 {selected.items.length}
              </button>
              {selected.members.map((member) => (
                <button key={member.id} role="tab" aria-selected={assigneeFilter === member.id} className={assigneeFilter === member.id ? 'chip active' : 'chip'} onClick={() => setAssigneeFilter(member.id)}>
                  {member.id === state.me.id ? '自分の担当' : `${member.displayName}担当`}{' '}
                  {selected.items.filter((item) => item.assigneeId === member.id).length}
                </button>
              ))}
              <button role="tab" aria-selected={assigneeFilter === 'undecided'} className={assigneeFilter === 'undecided' ? 'chip active' : 'chip'} onClick={() => setAssigneeFilter('undecided')}>
                未定 {selected.items.filter((item) => !item.assigneeId).length}
              </button>
            </div>

            {selected.stores.length === 0 && (
              <div className="card">
                <h2>まず買う店を追加</h2>
                <div className="chip-wrap">
                  {STORE_CANDIDATES.map((store) => (
                    <button
                      key={store.name}
                      className="chip"
                      onClick={() => addStore(store.name, store.emoji)}
                    >
                      {store.emoji} {store.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {soonFavorites.length > 0 && (
              <div className="card soon" aria-label="そろそろなくなりそう">
                <h2>そろそろなくなりそう</h2>
                <div className="stack">
                  {soonFavorites.map((favorite) => (
                    <div key={favorite.id} className="soon-row">
                      <span>
                        {favorite.emoji} {favorite.name}
                        <small>
                          {favorite.prediction!.daysLeft <= 0
                            ? 'もう切れているかも'
                            : `あと${favorite.prediction!.daysLeft}日くらい`}
                        </small>
                      </span>
                      <button onClick={() => addFavoriteToList(favorite)}>リストへ</button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {selected.items.length >= 9 && (
              <label className="search-field">
                <span className="sr-only">品名・メモで検索</span>
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="品名・メモで検索"
                  type="search"
                />
              </label>
            )}

            {searchedItems.length === 0 ? (
              <p className="empty">
                {searchQuery ? '見つかりませんでした' : '買うものはありません'}
              </p>
            ) : (
              groupedItems.map((group) => (
                <div key={group.key} className="store-group">
                  <h3 className="store-heading">
                    {group.label}
                    <span className="store-heading-actions">
                      {group.items.length}点
                      <button type="button" className="assign-store-button" onClick={() => setAssignStore({ id: group.storeId, label: group.label })}>
                        担当を割り振る
                      </button>
                    </span>
                  </h3>
                  <ul className={selected.items.length >= 9 ? 'row-list compact' : 'row-list'}>
                    {group.items.map((item) => (
                      <li key={item.id}>
                        <SwipeDeleteRow
                          deleteLabel={`${item.name}を削除`}
                          onDelete={() => deleteItem(item.id)}
                        >
                          <div className="row">
                            <button
                              className="check-button"
                              onClick={() => buyItem(item.id)}
                              aria-label={`${item.name}を買った`}
                            >
                              <span className="check" aria-hidden />
                            </button>
                            <span className="row-main">
                              <span className="row-title">{item.name}</span>
                              <small>
                                {item.addedByName ? `${item.addedByName}が追加` : '追加者不明'}
                              </small>
                              {item.memo ? (
                                <button
                                  className="memo-text"
                                  onClick={() => {
                                    setMemoItem(item);
                                    setMemoText(item.memo);
                                  }}
                                >
                                  {item.memo}
                                </button>
                              ) : (
                                <button
                                  className="memo-add"
                                  onClick={() => {
                                    setMemoItem(item);
                                    setMemoText('');
                                  }}
                                >
                                  ＋メモ
                                </button>
                              )}
                              <button type="button" className={item.assigneeId ? 'assignee-chip assigned' : 'assignee-chip'} onClick={() => setAssignItem(item)}>
                                {item.assigneeName ? `${item.assigneeName}担当` : '担当未定'}
                              </button>
                            </span>
                          </div>
                        </SwipeDeleteRow>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </section>
        )}

        {tab === 'favorites' && (
          <section aria-label="いつも買うもの">
            <h2 className="section-title">いつも買うもの</h2>
            <p className="muted section-note">
              「＋リストへ」で追加。予測は実際に買った間隔だけで計算します。
            </p>
            {selected.frequentSuggestions.length > 0 && (
              <div className="card suggestion-card" aria-label="よく買ってるもの">
                <h3>よく買ってるもの</h3>
                <p className="muted">3回以上買ったものを、いつも買うものに登録できます。</p>
                <ul className="row-list">
                  {selected.frequentSuggestions.map((suggestion) => (
                    <li key={`${suggestion.normalizedName}-${suggestion.storeId ?? ''}`}>
                      <div className="row suggestion-row">
                        <button
                          className="row-main-button"
                          onClick={() => registerSuggestion(suggestion)}
                        >
                          <span className="row-title">{suggestion.name}</span>
                          <small>
                            {suggestion.storeName ?? '店未定'} ・ {suggestion.purchaseCount}回購入
                          </small>
                        </button>
                        <button className="small" onClick={() => dismissSuggestion(suggestion)}>
                          あとで
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {selected.favorites.length === 0 ? (
              <p className="empty">まだ登録がありません</p>
            ) : (
              <ul className="row-list">
                {selected.favorites.map((favorite) => (
                  <li key={favorite.id}>
                    <SwipeDeleteRow
                      deleteLabel={`${favorite.name}を削除`}
                      onDelete={() => deleteFavorite(favorite.id)}
                    >
                      <div className="row">
                        <span className="row-main">
                          <span className="row-title">
                            {favorite.emoji} {favorite.name}
                          </span>
                          <small>
                            {storeName(favorite.storeId)}
                            {favorite.cycleDays
                              ? ` ・ 目安${favorite.cycleDays}日`
                              : ''}
                            {favorite.prediction
                              ? ` ・ あと${Math.max(favorite.prediction.daysLeft, 0)}日くらい`
                              : ' ・ 購入履歴で予測'}
                          </small>
                        </span>
                        {selected.items.some(
                          (item) =>
                            item.favoriteId === favorite.id ||
                            (item.name.trim().toLocaleLowerCase('ja-JP') ===
                              favorite.name.trim().toLocaleLowerCase('ja-JP') &&
                              item.storeId === favorite.storeId),
                        ) ? (
                          <button className="small" disabled>
                            リスト入り
                          </button>
                        ) : (
                          <button className="small" onClick={() => addFavoriteToList(favorite)}>
                            ＋リストへ
                          </button>
                        )}
                        <button
                          className="icon-button"
                          onClick={() => setEditingFavorite(favorite)}
                          aria-label={`${favorite.name}を編集`}
                        >
                          ✏️
                        </button>
                      </div>
                    </SwipeDeleteRow>
                  </li>
                ))}
              </ul>
            )}
            <h3 className="section-subtitle">候補から登録</h3>
            <div className="chip-wrap">
              {FAVORITE_CANDIDATES.filter(
                (candidate) =>
                  !selected.favorites.some((favorite) => favorite.name === candidate.name),
              ).map((candidate) => (
                <button
                  key={candidate.name}
                  className="chip"
                  onClick={() => addFavoriteCandidate(candidate)}
                >
                  ＋ {candidate.emoji} {candidate.name}（目安{candidate.cycleDays}日）
                </button>
              ))}
            </div>
          </section>
        )}

        {tab === 'history' && (
          <section aria-label="買った履歴">
            <h2 className="section-title">買った履歴</h2>
            {selected.recentBought.length === 0 ? (
              <p className="empty">まだ履歴がありません</p>
            ) : (
              <ul className="row-list">
                {selected.recentBought.map((item: HistoryItem) => (
                  <li key={item.id}>
                    <SwipeDeleteRow
                      deleteLabel={`${item.name}の履歴を削除`}
                      onDelete={() => deleteItem(item.id)}
                    >
                      <div className="row">
                        <span className="row-main">
                          <span className="row-title">{item.name}</span>
                          <small>
                            {formatDateTime(item.boughtAt)}
                            {item.storeName ? ` ・ ${item.storeName}` : ''}
                            {item.boughtByName ? ` ・ ${item.boughtByName}が購入` : ''}
                          </small>
                          {item.memo && <small>{item.memo}</small>}
                        </span>
                        <button className="small" onClick={() => restoreItem(item.id)}>
                          リストに戻す
                        </button>
                      </div>
                    </SwipeDeleteRow>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      <nav className="bottom-tabs" aria-label="画面切り替え">
        <button
          className={tab === 'list' ? 'tab active' : 'tab'}
          aria-current={tab === 'list' ? 'page' : undefined}
          onClick={() => setTab('list')}
        >
          <span aria-hidden>🛒</span>
          リスト
        </button>
        <button
          className={tab === 'favorites' ? 'tab active' : 'tab'}
          aria-current={tab === 'favorites' ? 'page' : undefined}
          onClick={() => setTab('favorites')}
        >
          <span aria-hidden>⭐</span>
          いつも買うもの
        </button>
        <button
          className={tab === 'history' ? 'tab active' : 'tab'}
          aria-current={tab === 'history' ? 'page' : undefined}
          onClick={() => setTab('history')}
        >
          <span aria-hidden>🕘</span>
          買った履歴
        </button>
      </nav>

      {showAddItem && (
        <Sheet title="買うものを追加" onClose={() => setShowAddItem(false)}>
          {addSheetFavorites.length > 0 && (
            <div className="favorite-picker">
              <h3>いつも買うものから選ぶ</h3>
              <div className="chip-wrap">
                {(showAllFavoriteChips ? addSheetFavorites : addSheetFavorites.slice(0, 8)).map(
                  (favorite) => (
                    <button
                      key={favorite.id}
                      type="button"
                      className="chip"
                      onClick={() => addFavoriteToList(favorite)}
                    >
                      ＋ {favorite.emoji} {favorite.name}
                      {favorite.prediction?.soon ? ' ・そろそろ' : ''}
                    </button>
                  ),
                )}
                {!showAllFavoriteChips && addSheetFavorites.length > 8 && (
                  <button
                    type="button"
                    className="chip"
                    onClick={() => setShowAllFavoriteChips(true)}
                  >
                    ほか{addSheetFavorites.length - 8}件を表示
                  </button>
                )}
              </div>
            </div>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void addItem();
            }}
          >
            <label>
              品名
              <input
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="例：ティッシュ"
                autoFocus
                maxLength={80}
              />
            </label>
            <label>
              買う店
              <select
                value={itemStoreId}
                onChange={(e) => setItemStoreId(e.target.value)}
              >
                <option value="">店未定</option>
                {selected.stores.map((store) => (
                  <option key={store.id} value={store.id}>
                    {store.emoji} {store.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              担当
              <select value={itemAssigneeId} onChange={(e) => setItemAssigneeId(e.target.value)}>
                <option value="">未定</option>
                {selected.members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.displayName}{member.id === state.me.id ? '（自分）' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              メモ（任意）
              <input
                value={itemMemo}
                onChange={(e) => setItemMemo(e.target.value)}
                placeholder="例：5個パック、安い方"
                maxLength={200}
              />
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={alsoFavorite}
                onChange={(e) => setAlsoFavorite(e.target.checked)}
              />
              いつも買うものにも登録
            </label>
            <button className="primary wide" type="submit" disabled={!itemName.trim()}>
              追加
            </button>
          </form>
        </Sheet>
      )}

      {memoItem && (
        <Sheet title={`${memoItem.name}を編集`} onClose={() => setMemoItem(null)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveMemo();
            }}
          >
            <label>
              メモ
              <input
                value={memoText}
                onChange={(e) => setMemoText(e.target.value)}
                placeholder="例：5個パック、安い方"
                autoFocus
                maxLength={200}
              />
            </label>
            <label>
              担当
              <select
                value={memoItem.assigneeId ?? ''}
                onChange={(e) => setMemoItem({ ...memoItem, assigneeId: e.target.value || null })}
              >
                <option value="">未定</option>
                {selected.members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.displayName}{member.id === state.me.id ? '（自分）' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button className="primary wide" type="submit">
              保存
            </button>
          </form>
        </Sheet>
      )}

      {assignItem && (
        <Sheet title={`${assignItem.name}の担当`} onClose={() => setAssignItem(null)}>
          <div className="stack">
            {selected.members.map((member) => (
              <button key={member.id} type="button" className={assignItem.assigneeId === member.id ? 'selected-row' : ''} onClick={() => assignItemTo(member.id)}>
                {assignItem.assigneeId === member.id ? '✓ ' : ''}{member.displayName}担当{member.id === state.me.id ? '（自分）' : ''}
              </button>
            ))}
            <button type="button" className={!assignItem.assigneeId ? 'selected-row' : ''} onClick={() => assignItemTo(null)}>
              {!assignItem.assigneeId ? '✓ ' : ''}未定
            </button>
          </div>
        </Sheet>
      )}

      {assignStore && (
        <Sheet title={`${assignStore.label}の担当をまとめて割り振る`} onClose={() => setAssignStore(null)}>
          <div className="stack">
            {selected.members.map((member) => (
              <button key={member.id} type="button" onClick={() => assignStoreTo(member.id)}>
                {member.displayName}担当{member.id === state.me.id ? '（自分）' : ''}
              </button>
            ))}
            <button type="button" onClick={() => assignStoreTo(null)}>未定に戻す</button>
          </div>
        </Sheet>
      )}

      {editingFavorite && (
        <Sheet
          title={`${editingFavorite.name}を編集`}
          onClose={() => setEditingFavorite(null)}
        >
          <label>
            品名
            <input
              value={editingFavorite.name}
              onChange={(e) =>
                setEditingFavorite({ ...editingFavorite, name: e.target.value })
              }
              maxLength={80}
            />
          </label>
          <label>
            買う店
            <select
              value={editingFavorite.storeId ?? ''}
              onChange={(e) =>
                setEditingFavorite({
                  ...editingFavorite,
                  storeId: e.target.value || null,
                })
              }
            >
              <option value="">店未定</option>
              {selected.stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.emoji} {store.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            目安の日数（予測には使いません）
            <input
              type="number"
              min={1}
              max={3650}
              value={editingFavorite.cycleDays ?? ''}
              onChange={(e) =>
                setEditingFavorite({
                  ...editingFavorite,
                  cycleDays: e.target.value ? Number(e.target.value) : null,
                })
              }
            />
          </label>
          <button
            className="primary wide"
            onClick={saveFavorite}
            disabled={!editingFavorite.name.trim()}
          >
            保存
          </button>
        </Sheet>
      )}

      {showHouseholds && (
        <Sheet title="家庭のリスト" onClose={() => setShowHouseholds(false)}>
          <label>
            ユーザー名
            <span className="inline-form">
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="ユーザー名"
                maxLength={40}
              />
              <button type="button" onClick={saveDisplayName}>
                保存
              </button>
            </span>
          </label>

          <h3 className="section-subtitle">メンバー</h3>
          <ul className="member-list">
            {selected.members.map((member) => (
              <li key={member.id}>
                {member.displayName}
                {member.id === state.me.id ? '（自分）' : ''}
                {member.role === 'owner' ? ' ・ 作った人' : ''}
              </li>
            ))}
          </ul>

          {state.households.length > 1 && (
            <>
              <h3 className="section-subtitle">参加している家庭</h3>
              <div className="stack">
                {state.households.map((household) => (
                  <button
                    key={household.id}
                    className={household.id === selected.id ? 'selected-row' : ''}
                    onClick={() =>
                      run(async () => {
                        saveHouseholdId(household.id);
                        setShowHouseholds(false);
                        await load(household.id);
                      })
                    }
                  >
                    {household.id === selected.id ? '✓ ' : ''}
                    {household.name}（{household.memberCount}人）
                  </button>
                ))}
              </div>
            </>
          )}

          <h3 className="section-subtitle">家族を招待</h3>
          {inviteCode ? (
            <p>
              招待コード：<strong className="invite-code">{inviteCode}</strong>
            </p>
          ) : (
            <p className="muted">招待コードは作った直後と作り直した直後だけ表示されます。</p>
          )}
          {selected.role === 'owner' && (
            <button
              onClick={() =>
                run(async () => {
                  const result = await api<{ inviteCode: string }>(
                    `/api/households/${selected.id}/regenerate-invite`,
                    { method: 'POST', body: JSON.stringify({}) },
                  );
                  setInviteCode(result.inviteCode);
                })
              }
            >
              招待コードを作り直す
            </button>
          )}

          <h3 className="section-subtitle">別の家庭に参加</h3>
          <div className="inline-form">
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="招待コード"
              autoCapitalize="characters"
              aria-label="招待コード"
            />
            <button onClick={joinHousehold}>参加</button>
          </div>

          <p className="muted">
            <a href="/privacy.html">プライバシーポリシー</a>
            {' / '}
            <a href="/terms.html">利用規約</a>
          </p>

          <h3 className="section-subtitle">新しい家庭のリスト</h3>
          <div className="inline-form">
            <input
              value={householdName}
              onChange={(e) => setHouseholdName(e.target.value)}
              aria-label="リスト名"
            />
            <button onClick={createHousehold}>作る</button>
          </div>
        </Sheet>
      )}

      {undoItemId && (
        <div className="toast" role="status">
          買ったことにしました
          <button onClick={() => restoreItem(undoItemId)}>戻す</button>
        </div>
      )}
    </main>
  );
}
