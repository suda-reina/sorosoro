import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/db';

async function createUser(app: ReturnType<typeof createApp>, displayName: string) {
  const response = await request(app)
    .post('/api/session')
    .send({ displayName })
    .expect(201);
  return response.body.token as string;
}

describe('api', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createApp(openDatabase(':memory:'));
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
    // Prediction falls back to the manual last-bought date, not the
    // restored purchase.
    expect(state.body.selected.favorites[0].prediction.lastBoughtAt).toContain(
      '2026-01-01',
    );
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
      .send({ name: '洗剤', cycleDays: 30, lastBoughtDate: '2026-99-99' })
      .expect(400);
  });

  it('requires authentication', async () => {
    await request(app).get('/api/state').expect(401);
  });
});
