import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/db';

async function createUserWithId(app: ReturnType<typeof createApp>, displayName: string) {
  const response = await request(app)
    .post('/api/session')
    .send({ displayName })
    .expect(201);
  return { token: response.body.token as string, userId: response.body.userId as string };
}

async function createUser(app: ReturnType<typeof createApp>, displayName: string) {
  const response = await request(app)
    .post('/api/session')
    .send({ displayName })
    .expect(201);
  return response.body.token as string;
}

describe('api', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    app = createApp(await openDatabase(':memory:'));
  });

  it('separates households and joins by invite code', async () => {
    const alice = await createUser(app, 'Alice');
    const bob = await createUser(app, 'Bob');
    const carol = await createUser(app, 'Carol');

    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'うちのリスト' })
      .expect(201);
    const householdId = created.body.id as string;
    const inviteCode = created.body.inviteCode as string;
    expect(inviteCode).toHaveLength(10);

    const store = await request(app)
      .post(`/api/households/${householdId}/stores`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'スーパー', emoji: '🛒' })
      .expect(201);

    await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '牛乳', storeId: store.body.id })
      .expect(201);

    // Carol is not a member: she cannot see the household or add to it.
    const carolState = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${carol}`)
      .expect(200);
    expect(carolState.body.selected).toBeNull();

    await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${carol}`)
      .send({ name: '卵', storeId: store.body.id })
      .expect(404);

    // Bob joins with the invite code and sees the same list.
    await request(app)
      .post('/api/households/join')
      .set('Authorization', `Bearer ${bob}`)
      .send({ inviteCode })
      .expect(200);

    const bobState = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${bob}`)
      .expect(200);
    expect(bobState.body.selected.items).toHaveLength(1);
    expect(bobState.body.selected.items[0].name).toBe('牛乳');
  });

  it('prevents duplicate active items and double-buy history', async () => {
    const alice = await createUser(app, 'Alice');
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'うち' })
      .expect(201);
    const householdId = created.body.id as string;
    const store = await request(app)
      .post(`/api/households/${householdId}/stores`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '100均', emoji: '🧺' })
      .expect(201);

    const first = await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'ゴミ袋', storeId: store.body.id, alsoFavorite: true })
      .expect(201);
    expect(first.body.already).toBe(false);

    const duplicate = await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: ' ゴミ袋 ', storeId: store.body.id })
      .expect(200);
    expect(duplicate.body.already).toBe(true);

    const itemId = first.body.id as string;
    await request(app)
      .post(`/api/households/${householdId}/items/${itemId}/buy`)
      .set('Authorization', `Bearer ${alice}`)
      .send({})
      .expect(200);
    const secondBuy = await request(app)
      .post(`/api/households/${householdId}/items/${itemId}/buy`)
      .set('Authorization', `Bearer ${alice}`)
      .send({})
      .expect(200);
    expect(secondBuy.body.alreadyBought).toBe(true);

    const state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.items).toHaveLength(0);
    expect(state.body.selected.recentBought).toHaveLength(1);

    await request(app)
      .post(`/api/households/${householdId}/items/${itemId}/restore`)
      .set('Authorization', `Bearer ${alice}`)
      .send({})
      .expect(200);
    const restored = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(restored.body.selected.items).toHaveLength(1);
  });

  it('rejects stores from another household', async () => {
    const alice = await createUser(app, 'Alice');
    const bob = await createUser(app, 'Bob');
    const a = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'A家' })
      .expect(201);
    const b = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${bob}`)
      .send({ name: 'B家' })
      .expect(201);
    const bStore = await request(app)
      .post(`/api/households/${b.body.id}/stores`)
      .set('Authorization', `Bearer ${bob}`)
      .send({ name: 'スーパー' })
      .expect(201);

    await request(app)
      .post(`/api/households/${a.body.id}/items`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '牛乳', storeId: bStore.body.id })
      .expect(400);
  });

  it('removes purchase history when an item is restored', async () => {
    const alice = await createUser(app, 'Alice');
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'うち' })
      .expect(201);
    const householdId = created.body.id as string;
    const favorite = await request(app)
      .post(`/api/households/${householdId}/favorites`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '洗剤', cycleDays: 30, lastBoughtDate: '2026-01-01' })
      .expect(201);
    const item = await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '洗剤', favoriteId: favorite.body.id })
      .expect(201);
    await request(app)
      .post(`/api/households/${householdId}/items/${item.body.id}/buy`)
      .set('Authorization', `Bearer ${alice}`)
      .send({})
      .expect(200);
    await request(app)
      .post(`/api/households/${householdId}/items/${item.body.id}/restore`)
      .set('Authorization', `Bearer ${alice}`)
      .send({})
      .expect(200);
    const state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    // The restored purchase is removed from history, so prediction
    // falls back to guide days + manual last-bought date.
    expect(state.body.selected.favorites[0].prediction.source).toBe('guide');
  });

  it('rejects invalid calendar dates', async () => {
    const alice = await createUser(app, 'Alice');
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'うち' })
      .expect(201);
    await request(app)
      .post(`/api/households/${created.body.id}/favorites`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '洗剤', cycleDays: 30, lastBoughtDate: '2026-02-31' })
      .expect(400);
  });

  it('requires authentication', async () => {
    await request(app).get('/api/state').expect(401);
  });

  it('updates the display name and shows it for members and items', async () => {
    const alice = await createUser(app, 'メンバー');
    await request(app)
      .patch('/api/me')
      .set('Authorization', `Bearer ${alice}`)
      .send({ displayName: 'ユーザー名' })
      .expect(200);
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'うち' })
      .expect(201);
    const householdId = created.body.id as string;
    await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '牛乳', memo: '低脂肪' })
      .expect(201);
    const state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.me.displayName).toBe('ユーザー名');
    expect(state.body.selected.members[0].displayName).toBe('ユーザー名');
    expect(state.body.selected.items[0].addedByName).toBe('ユーザー名');
    expect(state.body.selected.items[0].memo).toBe('低脂肪');
  });

  it('edits an item memo and rejects other households', async () => {
    const alice = await createUser(app, 'Alice');
    const carol = await createUser(app, 'Carol');
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'うち' })
      .expect(201);
    const householdId = created.body.id as string;
    const item = await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'ティッシュ' })
      .expect(201);
    await request(app)
      .patch(`/api/households/${householdId}/items/${item.body.id}`)
      .set('Authorization', `Bearer ${carol}`)
      .send({ memo: '勝手なメモ' })
      .expect(404);
    await request(app)
      .patch(`/api/households/${householdId}/items/${item.body.id}`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ memo: '5個パック' })
      .expect(200);
    const state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.items[0].memo).toBe('5個パック');
  });

  it('deleting a history item removes its purchase from prediction', async () => {
    const alice = await createUser(app, 'Alice');
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'うち' })
      .expect(201);
    const householdId = created.body.id as string;
    const favorite = await request(app)
      .post(`/api/households/${householdId}/favorites`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'ティッシュ', cycleDays: 14 })
      .expect(201);

    async function buyOnce() {
      const item = await request(app)
        .post(`/api/households/${householdId}/items`)
        .set('Authorization', `Bearer ${alice}`)
        .send({ name: 'ティッシュ', favoriteId: favorite.body.id })
        .expect(201);
      await request(app)
        .post(`/api/households/${householdId}/items/${item.body.id}/buy`)
        .set('Authorization', `Bearer ${alice}`)
        .send({})
        .expect(200);
      return item.body.id as string;
    }

    const firstId = await buyOnce();
    await buyOnce();
    let state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.recentBought).toHaveLength(2);
    expect(state.body.selected.recentBought[0].boughtByName).toBe('Alice');

    // Swipe-delete on the history tab: the purchase must not remain.
    await request(app)
      .delete(`/api/households/${householdId}/items/${firstId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.recentBought).toHaveLength(1);
    expect(state.body.selected.items).toHaveLength(0);
  });

  it('suggests frequently bought unregistered items and re-suggests after dismissal', async () => {
    const alice = await createUser(app, 'Alice');
    const carol = await createUser(app, 'Carol');
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'うち' })
      .expect(201);
    const householdId = created.body.id as string;
    const store = await request(app)
      .post(`/api/households/${householdId}/stores`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: 'スーパー' })
      .expect(201);

    async function buyMilk() {
      const item = await request(app)
        .post(`/api/households/${householdId}/items`)
        .set('Authorization', `Bearer ${alice}`)
        .send({ name: '牛乳', storeId: store.body.id })
        .expect(201);
      await request(app)
        .post(`/api/households/${householdId}/items/${item.body.id}/buy`)
        .set('Authorization', `Bearer ${alice}`)
        .send({})
        .expect(200);
    }

    await buyMilk();
    await buyMilk();
    let state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.frequentSuggestions).toHaveLength(0);

    await buyMilk();
    state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.frequentSuggestions).toHaveLength(1);
    expect(state.body.selected.frequentSuggestions[0]).toMatchObject({
      name: '牛乳',
      storeId: store.body.id,
      purchaseCount: 3,
    });

    // Other households cannot dismiss this household's suggestion.
    await request(app)
      .post(`/api/households/${householdId}/favorite-suggestions/dismiss`)
      .set('Authorization', `Bearer ${carol}`)
      .send({ normalizedName: '牛乳', storeId: store.body.id })
      .expect(404);

    await request(app)
      .post(`/api/households/${householdId}/favorite-suggestions/dismiss`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ normalizedName: '牛乳', storeId: store.body.id })
      .expect(200);
    state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.frequentSuggestions).toHaveLength(0);

    // Buying it again brings the suggestion back.
    await buyMilk();
    state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.frequentSuggestions[0].purchaseCount).toBe(4);

    // Registering it removes the suggestion.
    await request(app)
      .post(`/api/households/${householdId}/favorites`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '牛乳', storeId: store.body.id })
      .expect(201);
    state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`)
      .expect(200);
    expect(state.body.selected.frequentSuggestions).toHaveLength(0);
  });

  it('assigns items to household members and clears on leave/remove', async () => {
    const alice = await createUserWithId(app, 'Alice');
    const bob = await createUserWithId(app, 'Bob');
    const carol = await createUserWithId(app, 'Carol');
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'うち' })
      .expect(201);
    const householdId = created.body.id as string;
    await request(app)
      .post('/api/households/join')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ inviteCode: created.body.inviteCode })
      .expect(200);
    const store = await request(app)
      .post(`/api/households/${householdId}/stores`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'スーパー' })
      .expect(201);
    const otherStore = await request(app)
      .post(`/api/households/${householdId}/stores`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: '100均' })
      .expect(201);

    // Non-members cannot be assigned, on create or on update.
    await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: '牛乳', storeId: store.body.id, assigneeId: carol.userId })
      .expect(400);
    const milk = await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: '牛乳', storeId: store.body.id, assigneeId: bob.userId })
      .expect(201);
    await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: '卵', storeId: store.body.id })
      .expect(201);
    const bag = await request(app)
      .post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'ゴミ袋', storeId: otherStore.body.id })
      .expect(201);
    await request(app)
      .patch(`/api/households/${householdId}/items/${bag.body.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ assigneeId: carol.userId })
      .expect(400);

    let state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    const milkState = state.body.selected.items.find((i: any) => i.id === milk.body.id);
    expect(milkState.assigneeId).toBe(bob.userId);
    expect(milkState.assigneeName).toBe('Bob');

    // Bulk-assign one store only.
    const bulk = await request(app)
      .patch(`/api/households/${householdId}/items/assign-bulk`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ storeId: store.body.id, assigneeId: alice.userId })
      .expect(200);
    expect(bulk.body.updated).toBe(2);
    await request(app)
      .patch(`/api/households/${householdId}/items/assign-bulk`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ storeId: store.body.id, assigneeId: carol.userId })
      .expect(400);
    state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(state.body.selected.items.filter((i: any) => i.assigneeId === alice.userId)).toHaveLength(2);
    expect(state.body.selected.items.find((i: any) => i.id === bag.body.id).assigneeId).toBeNull();

    // Assign Bob, then Bob leaves: assignment returns to undecided.
    await request(app)
      .patch(`/api/households/${householdId}/items/assign-bulk`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ storeId: store.body.id, assigneeId: bob.userId })
      .expect(200);
    await request(app)
      .post(`/api/households/${householdId}/leave`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({})
      .expect(200);
    state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(state.body.selected.items.every((i: any) => i.assigneeId === null)).toBe(true);

    // Rejoin, assign, then owner removes Bob: also cleared.
    await request(app)
      .post('/api/households/join')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ inviteCode: created.body.inviteCode })
      .expect(200);
    await request(app)
      .patch(`/api/households/${householdId}/items/${milk.body.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ assigneeId: bob.userId })
      .expect(200);
    await request(app)
      .delete(`/api/households/${householdId}/members/${bob.userId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    state = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(state.body.selected.items.every((i: any) => i.assigneeId === null)).toBe(true);
  });

  it('only the owner can remove members or regenerate the invite code', async () => {
    const alice = await createUserWithId(app, 'Alice');
    const bob = await createUserWithId(app, 'Bob');
    const carol = await createUserWithId(app, 'Carol');
    const created = await request(app)
      .post('/api/households')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'うち' })
      .expect(201);
    const householdId = created.body.id as string;
    for (const user of [bob, carol]) {
      await request(app)
        .post('/api/households/join')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ inviteCode: created.body.inviteCode })
        .expect(200);
    }

    // A non-owner member cannot remove anyone, not even themselves this way.
    await request(app)
      .delete(`/api/households/${householdId}/members/${carol.userId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(403);
    await request(app)
      .delete(`/api/households/${householdId}/members/${bob.userId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(403);
    // A non-owner cannot regenerate the invite code either.
    await request(app)
      .post(`/api/households/${householdId}/regenerate-invite`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({})
      .expect(403);
    // The owner cannot remove themselves.
    await request(app)
      .delete(`/api/households/${householdId}/members/${alice.userId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(400);
    // Removing someone who is not a member is a 404.
    const dave = await createUserWithId(app, 'Dave');
    await request(app)
      .delete(`/api/households/${householdId}/members/${dave.userId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(404);

    // Owner removes Bob: the household disappears from Bob's state.
    await request(app)
      .delete(`/api/households/${householdId}/members/${bob.userId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    const bobState = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .expect(200);
    expect(bobState.body.selected).toBeNull();
    expect(bobState.body.households).toHaveLength(0);
    const aliceState = await request(app)
      .get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(200);
    expect(aliceState.body.selected.members.map((m: any) => m.id).sort())
      .toEqual([alice.userId, carol.userId].sort());
  });

  it('snoozes, skips, renames stores, edits items and clears history', async () => {
    const alice = await createUser(app, 'Alice');
    const created = await request(app).post('/api/households')
      .set('Authorization', `Bearer ${alice}`).send({ name: 'うち' }).expect(201);
    const householdId = created.body.id;
    const store = await request(app).post(`/api/households/${householdId}/stores`)
      .set('Authorization', `Bearer ${alice}`).send({ name: '店A' }).expect(201);
    await request(app).patch(`/api/households/${householdId}/stores/${store.body.id}`)
      .set('Authorization', `Bearer ${alice}`).send({ name: '店B' }).expect(200);
    const favorite = await request(app).post(`/api/households/${householdId}/favorites`)
      .set('Authorization', `Bearer ${alice}`)
      .send({ name: '洗剤', storeId: store.body.id, cycleDays: 14, lastBoughtDate: '2020-01-01' })
      .expect(201);
    await request(app).post(`/api/households/${householdId}/favorites/${favorite.body.id}/snooze`)
      .set('Authorization', `Bearer ${alice}`).send({ days: 3 }).expect(200);
    let state = await request(app).get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`).expect(200);
    expect(state.body.selected.stores[0].name).toBe('店B');
    expect(state.body.selected.favorites[0].prediction.soon).toBe(false);
    expect(state.body.selected.favorites[0].prediction.snoozeUntil).toBeTruthy();
    await request(app).post(`/api/households/${householdId}/favorites/${favorite.body.id}/skip`)
      .set('Authorization', `Bearer ${alice}`).send({ cycleDays: 14 }).expect(200);
    state = await request(app).get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`).expect(200);
    expect(state.body.selected.favorites[0].prediction.skippedDueAt).toBeTruthy();
    expect(state.body.selected.favorites[0].prediction.daysLeft).toBe(14);
    const item = await request(app).post(`/api/households/${householdId}/items`)
      .set('Authorization', `Bearer ${alice}`).send({ name: '牛乳', storeId: store.body.id }).expect(201);
    await request(app).patch(`/api/households/${householdId}/items/${item.body.id}`)
      .set('Authorization', `Bearer ${alice}`).send({ name: '卵', memo: '10個' }).expect(200);
    await request(app).post(`/api/households/${householdId}/items/${item.body.id}/buy`)
      .set('Authorization', `Bearer ${alice}`).send({}).expect(200);
    await request(app).delete(`/api/households/${householdId}/history`)
      .set('Authorization', `Bearer ${alice}`).expect(200);
    state = await request(app).get(`/api/state?householdId=${householdId}`)
      .set('Authorization', `Bearer ${alice}`).expect(200);
    expect(state.body.selected.recentBought).toHaveLength(0);
  });

  it('exposes a health check and security headers without authentication', async () => {
    const response = await request(app).get('/healthz').expect(200);
    expect(response.body).toEqual({ ok: true });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    expect(response.headers['referrer-policy']).toBe('no-referrer');
  });
});

describe('turso adapter (local libSQL file)', () => {
  it('initializes schema and serves the API', async () => {
    const { openDatabaseFromEnv } = await import('../server/db');
    process.env.TURSO_DATABASE_URL = 'file:/tmp/sorosoro-test-libsql.db';
    try {
      const app = createApp(await openDatabaseFromEnv());
      const token = await createUser(app, 'TursoUser');
      const created = await request(app)
        .post('/api/households')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'うちのリスト' })
        .expect(201);
      expect(created.body.id).toBeTruthy();
    } finally {
      delete process.env.TURSO_DATABASE_URL;
    }
  });
});
