import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  savedHouseholdId,
  saveHouseholdId,
  type AppState,
  type Favorite,
} from './api';

const STORE_CANDIDATES = [
  { name: 'スーパー', emoji: '🛒' },
  { name: 'ドラッグストア', emoji: '💊' },
  { name: '100均', emoji: '🧺' },
  { name: 'コンビニ', emoji: '🏪' },
];

const FAVORITE_CANDIDATES = [
  { name: 'ティッシュ', emoji: '🧻', cycleDays: 14 },
  { name: 'トイレットペーパー', emoji: '🧻', cycleDays: 21 },
  { name: 'ゴミ袋', emoji: '🗑️', cycleDays: 30 },
  { name: '洗剤', emoji: '🧴', cycleDays: 30 },
  { name: 'シャンプー', emoji: '🫧', cycleDays: 30 },
  { name: '牛乳', emoji: '🥛', cycleDays: 4 },
  { name: '卵', emoji: '🥚', cycleDays: 7 },
  { name: '米', emoji: '🍚', cycleDays: 30 },
];

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedStoreId, setSelectedStoreId] = useState<string | 'all'>('all');
  const [itemName, setItemName] = useState('');
  const [itemStoreId, setItemStoreId] = useState<string>('');
  const [alsoFavorite, setAlsoFavorite] = useState(false);
  const [showHouseholds, setShowHouseholds] = useState(false);
  const [householdName, setHouseholdName] = useState('うちのリスト');
  const [joinCode, setJoinCode] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [editingFavorite, setEditingFavorite] = useState<Favorite | null>(null);
  const [undoItemId, setUndoItemId] = useState<string | null>(null);
  const undoTimer = useRef<number | null>(null);

  const selected = state?.selected ?? null;

  const load = useCallback(async (householdId?: string | null) => {
    const id = householdId ?? savedHouseholdId();
    const query = id ? `?householdId=${encodeURIComponent(id)}` : '';
    const data = await api<AppState>(`/api/state${query}`);
    setState(data);
    if (data.selected) {
      saveHouseholdId(data.selected.id);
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

  const run = useCallback(
    async (action: () => Promise<void>) => {
      setError('');
      try {
        await action();
      } catch (e) {
        setError(e instanceof Error ? e.message : '失敗しました');
      }
    },
    [],
  );

  const visibleItems = useMemo(() => {
    if (!selected) return [];
    return selectedStoreId === 'all'
      ? selected.items
      : selected.items.filter((item) => item.storeId === selectedStoreId);
  }, [selected, selectedStoreId]);

  const soonFavorites = useMemo(
    () =>
      (selected?.favorites ?? []).filter(
        (favorite) =>
          favorite.prediction?.soon &&
          !selected?.items.some((item) => item.favoriteId === favorite.id),
      ),
    [selected],
  );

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
            alsoFavorite,
          }),
        },
      );
      setNotice(result.already ? 'すでにリストにあります' : 'リストに追加しました');
      setItemName('');
      setAlsoFavorite(false);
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
          cycleDays: candidate.cycleDays,
          lastBoughtDate: new Date().toISOString().slice(0, 10),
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

  if (!state) {
    return (
      <main className="shell">
        <p className="muted">{error || '読み込み中…'}</p>
      </main>
    );
  }

  if (!selected) {
    return (
      <main className="shell">
        <header className="hero">
          <p className="eyebrow">買い忘れ防止</p>
          <h1>そろそろ</h1>
          <p>なくなりそうなものを、忘れる前に1タップ。</p>
        </header>
        {error && <p className="alert">{error}</p>}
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
      </main>
    );
  }

  return (
    <main className="shell">
      <header className="topbar">
        <button
          className="household-button"
          onClick={() => setShowHouseholds((value) => !value)}
          aria-expanded={showHouseholds}
        >
          🏠 {selected.name} <span aria-hidden>⌄</span>
        </button>
        <span className="muted">{selected.members.length}人で共有中</span>
      </header>

      {showHouseholds && (
        <section className="card" aria-label="家庭のリスト">
          {state.households.length > 1 && (
            <>
              <h2>参加している家庭</h2>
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
          <h2>家族を招待</h2>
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
          <h2>別の家庭に参加</h2>
          <div className="inline-form">
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="招待コード"
              autoCapitalize="characters"
            />
            <button onClick={joinHousehold}>参加</button>
          </div>
          <h2>新しい家庭のリスト</h2>
          <div className="inline-form">
            <input
              value={householdName}
              onChange={(e) => setHouseholdName(e.target.value)}
            />
            <button onClick={createHousehold}>作る</button>
          </div>
        </section>
      )}

      {error && <p className="alert">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <section aria-label="店ごとの買い物リスト">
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

        {visibleItems.length === 0 ? (
          <p className="empty">買うものはありません</p>
        ) : (
          <ul className="item-list">
            {visibleItems.map((item) => (
              <li key={item.id}>
                <button className="item-row" onClick={() => buyItem(item.id)}>
                  <span className="check" aria-hidden />
                  <span className="item-main">
                    <span>{item.name}</span>
                    <small>
                      {selected.stores.find((store) => store.id === item.storeId)?.name ??
                        '店未定'}
                      {item.addedByName ? ` ・ ${item.addedByName}が追加` : ''}
                    </small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {soonFavorites.length > 0 && (
        <section className="card soon" aria-label="そろそろなくなりそう">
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
        </section>
      )}

      <section aria-label="いつも買うもの">
        <h2>いつも買うもの</h2>
        <p className="muted">タップでリストに追加。長押しの代わりに「編集」で周期を変えられます。</p>
        <div className="favorite-grid">
          {selected.favorites.map((favorite) => (
            <div key={favorite.id} className="favorite-card">
              <button className="favorite-main" onClick={() => addFavoriteToList(favorite)}>
                <span className="favorite-emoji">{favorite.emoji}</span>
                <span>{favorite.name}</span>
                <small>
                  {favorite.prediction
                    ? `あと${Math.max(favorite.prediction.daysLeft, 0)}日くらい`
                    : '周期未設定'}
                </small>
              </button>
              <button className="small" onClick={() => setEditingFavorite(favorite)}>
                編集
              </button>
            </div>
          ))}
        </div>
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
              ＋ {candidate.emoji} {candidate.name}
            </button>
          ))}
        </div>
      </section>

      {editingFavorite && (
        <section className="card" aria-label="いつも買うものを編集">
          <h2>{editingFavorite.name}を編集</h2>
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
                  {store.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            何日くらい持つか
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
          <label>
            前回買った日
            <input
              type="date"
              value={editingFavorite.lastBoughtDate ?? ''}
              onChange={(e) =>
                setEditingFavorite({
                  ...editingFavorite,
                  lastBoughtDate: e.target.value || null,
                })
              }
            />
          </label>
          <div className="inline-form">
            <button className="primary" onClick={saveFavorite}>
              保存
            </button>
            <button onClick={() => setEditingFavorite(null)}>閉じる</button>
          </div>
        </section>
      )}

      {selected.recentBought.length > 0 && (
        <section aria-label="最近買ったもの">
          <h2>最近買ったもの</h2>
          <ul className="recent-list">
            {selected.recentBought.slice(0, 5).map((item) => (
              <li key={item.id}>
                <span>{item.name}</span>
                <button className="small" onClick={() => restoreItem(item.id)}>
                  戻す
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <form
        className="add-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void addItem();
        }}
      >
        <input
          value={itemName}
          onChange={(e) => setItemName(e.target.value)}
          placeholder="買うものを追加"
          aria-label="買うもの"
        />
        <select
          value={itemStoreId}
          onChange={(e) => setItemStoreId(e.target.value)}
          aria-label="買う店"
        >
          <option value="">店未定</option>
          {selected.stores.map((store) => (
            <option key={store.id} value={store.id}>
              {store.name}
            </option>
          ))}
        </select>
        <button className="primary" type="submit">
          追加
        </button>
        <label className="also-favorite">
          <input
            type="checkbox"
            checked={alsoFavorite}
            onChange={(e) => setAlsoFavorite(e.target.checked)}
          />
          いつも買うものにも登録
        </label>
      </form>

      {undoItemId && (
        <div className="toast" role="status">
          買ったことにしました
          <button onClick={() => restoreItem(undoItemId)}>戻す</button>
        </div>
      )}
    </main>
  );
}
