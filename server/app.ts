import express, { type NextFunction, type Request, type Response } from 'express';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.js';
import { z } from 'zod';
import { predict } from './predict.js';

interface AuthedRequest extends Request {
  userId?: string;
}

const nameSchema = z.string().trim().min(1).max(80);
const emojiSchema = z.string().trim().max(8).default('');
const idSchema = z.string().min(1).max(100);

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeName(name: string): string {
  return name.trim().toLocaleLowerCase('ja-JP').replace(/\s+/g, ' ');
}

function nowIso(): string {
  return new Date().toISOString();
}

function isRealCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function generateInviteCode(): string {
  const bytes = randomBytes(10);
  let code = '';
  for (const byte of bytes) {
    code += INVITE_ALPHABET[byte % INVITE_ALPHABET.length];
  }
  return code;
}

function isConstraintError(error: unknown): boolean {
  return error instanceof Error && /constraint/i.test(error.message);
}

export function createApp(db: Db) {
  const app = express();
  app.disable('x-powered-by');
  // Only trust X-Forwarded-For when explicitly deployed behind a known
  // reverse proxy (for example Railway). Otherwise clients could spoof
  // their IP address and bypass the rate limits below.
  if (process.env.TRUST_PROXY === '1') {
    app.set('trust proxy', 1);
  }
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "img-src 'self' data:",
        "connect-src 'self'",
        "font-src 'self' https://fonts.gstatic.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  app.get('/healthz', async (_req, res) => {
    try {
      await db.get('SELECT 1');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // Simple in-memory rate limits. Keyed by IP so creating fresh anonymous
  // sessions does not reset the invite-code guessing budget.
  const joinAttempts = new Map<string, { count: number; resetAt: number }>();
  const sessionAttempts = new Map<string, { count: number; resetAt: number }>();
  const apiAttempts = new Map<string, { count: number; resetAt: number }>();

  function rateLimited(
    map: Map<string, { count: number; resetAt: number }>,
    key: string,
    limit: number,
    windowMs: number,
  ): boolean {
    const now = Date.now();
    const attempt = map.get(key);
    if (!attempt || attempt.resetAt <= now) {
      map.set(key, { count: 1, resetAt: now + windowMs });
      return false;
    }
    attempt.count += 1;
    // Opportunistically drop expired entries so a public deployment does
    // not accumulate one map entry per visitor forever.
    if (map.size > 10_000) {
      for (const [entryKey, entry] of map) {
        if (entry.resetAt <= now) map.delete(entryKey);
      }
    }
    return attempt.count > limit;
  }

  // Generous global API limit: normal household use is far below this,
  // while scripted abuse is slowed down. Stricter limits below protect
  // session creation and invite-code guessing.
  app.use('/api', (req, res, next) => {
    if (rateLimited(apiAttempts, req.ip ?? 'unknown', 600, 60 * 1000)) {
      res.status(429).json({ error: 'リクエストが多すぎます。少し待ってください' });
      return;
    }
    next();
  });

  async function requireUser(req: AuthedRequest, res: Response, next: NextFunction) {
    const header = req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) {
      res.status(401).json({ error: 'ログインが必要です' });
      return;
    }
    const row = await db.get('SELECT id FROM users WHERE token_hash = ?', [sha256(token)]) as { id: string } | undefined;
    if (!row) {
      res.status(401).json({ error: 'ログインが必要です' });
      return;
    }
    req.userId = row.id;
    next();
  }

  type Membership = { role: 'owner' | 'member' };
  async function membership(householdId: string, userId: string): Promise<Membership | null> {
    const row = await db.get(
        'SELECT role FROM household_members WHERE household_id = ? AND user_id = ?', [householdId, userId]) as Membership | undefined;
    return row ?? null;
  }

  async function requireMember(req: AuthedRequest, res: Response, householdId: string) {
    const member = await membership(householdId, req.userId!);
    if (!member) {
      res.status(404).json({ error: '家庭が見つかりません' });
      return null;
    }
    return member;
  }

  async function assigneeBelongsToHousehold(assigneeId: string | null, householdId: string) {
    if (assigneeId === null) return true;
    return await membership(householdId, assigneeId) !== null;
  }

  async function storeBelongsToHousehold(storeId: string | null, householdId: string) {
    if (storeId === null) return true;
    const row = await db.get('SELECT id FROM stores WHERE id = ? AND household_id = ?', [storeId, householdId]);
    return Boolean(row);
  }

  // --- Session -----------------------------------------------------------
  app.post('/api/session', async (req, res) => {
    if (rateLimited(sessionAttempts, req.ip ?? 'unknown', 30, 10 * 60 * 1000)) {
      res.status(429).json({ error: '試行回数が多すぎます。少し待ってください' });
      return;
    }
    const parsed = z
      .object({ displayName: z.string().trim().min(1).max(40).optional() })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    const token = randomBytes(32).toString('base64url');
    const userId = randomUUID();
    await db.run(
      'INSERT INTO users (id, token_hash, display_name, created_at) VALUES (?, ?, ?, ?)', [userId, sha256(token), parsed.data.displayName ?? 'メンバー', nowIso()]);
    res.status(201).json({ token, userId });
  });

  app.use('/api', requireUser);

  app.patch('/api/me', async (req: AuthedRequest, res) => {
    const parsed = z
      .object({ displayName: z.string().trim().min(1).max(40) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'ユーザー名を入力してください' });
      return;
    }
    await db.run('UPDATE users SET display_name = ? WHERE id = ?', [parsed.data.displayName,
      req.userId!,]);
    res.json({ ok: true, displayName: parsed.data.displayName });
  });

  // --- State -------------------------------------------------------------
  app.get('/api/state', async (req: AuthedRequest, res) => {
    const me = await db.get('SELECT id, display_name AS displayName FROM users WHERE id = ?', [req.userId!]) as { id: string; displayName: string };
    const households = await db.all(
        `SELECT h.id, h.name, m.role,
                (SELECT COUNT(*) FROM household_members WHERE household_id = h.id) AS member_count
           FROM households h
           JOIN household_members m ON m.household_id = h.id
          WHERE m.user_id = ?
          ORDER BY h.created_at`, [req.userId!]) as Array<{
      id: string;
      name: string;
      role: string;
      member_count: number;
    }>;

    const requested = typeof req.query.householdId === 'string'
      ? req.query.householdId
      : null;
    const selected = households.find((h) => h.id === requested) ?? households[0];
    if (!selected) {
      res.json({ me, households: [], selected: null });
      return;
    }

    const householdId = selected.id;
    const stores = await db.all(
        'SELECT id, name, emoji FROM stores WHERE household_id = ? ORDER BY created_at', [householdId]);
    const items = await db.all(
        `SELECT i.id, i.store_id AS storeId, i.favorite_id AS favoriteId, i.name, i.memo,
                i.created_at AS createdAt, u.display_name AS addedByName,
                i.assigned_to AS assigneeId, a.display_name AS assigneeName
           FROM items i
           LEFT JOIN users u ON u.id = i.added_by
           LEFT JOIN users a ON a.id = i.assigned_to
          WHERE i.household_id = ? AND i.bought_at IS NULL
          ORDER BY i.created_at`, [householdId]);
    const recentBought = await db.all(
        `SELECT i.id, i.name, i.memo, i.bought_at AS boughtAt, i.store_id AS storeId,
                u.display_name AS boughtByName, s.name AS storeName
           FROM items i
           LEFT JOIN users u ON u.id = i.bought_by
           LEFT JOIN stores s ON s.id = i.store_id
          WHERE i.household_id = ? AND i.bought_at IS NOT NULL
          ORDER BY i.bought_at DESC LIMIT 30`, [householdId]);
    const members = await db.all(
        `SELECT u.id, u.display_name AS displayName, m.role
           FROM household_members m JOIN users u ON u.id = m.user_id
          WHERE m.household_id = ? ORDER BY m.joined_at`, [householdId]);

    const favoriteRows = await db.all(
        `SELECT id, store_id AS storeId, name, normalized_name AS normalizedName,
                emoji, cycle_days AS cycleDays, last_bought_date AS lastBoughtDate,
                snooze_until AS snoozeUntil, skipped_due_at AS skippedDueAt
           FROM favorites WHERE household_id = ? ORDER BY created_at`, [householdId]) as Array<{
      id: string;
      storeId: string | null;
      name: string;
      normalizedName: string;
      emoji: string;
      cycleDays: number | null;
      lastBoughtDate: string | null;
      snoozeUntil: string | null;
      skippedDueAt: string | null;
    }>;

    const frequentSuggestions = await db.all(
        `SELECT p.normalized_name AS normalizedName,
                COALESCE((SELECT p3.name FROM purchases p3
                             WHERE p3.household_id = p.household_id
                               AND p3.normalized_name = p.normalized_name
                               AND COALESCE(p3.store_id, '') = COALESCE(p.store_id, '')
                             ORDER BY p3.bought_at DESC LIMIT 1), p.normalized_name) AS name,
                p.store_id AS storeId,
                s.name AS storeName,
                COUNT(*) AS purchaseCount,
                MAX(p.bought_at) AS lastBoughtAt
           FROM purchases p
           LEFT JOIN stores s ON s.id = p.store_id AND s.household_id = p.household_id
          WHERE p.household_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM favorites linked
               WHERE linked.id = p.favorite_id
                 AND linked.household_id = p.household_id
            )
            AND NOT EXISTS (
              SELECT 1 FROM favorites f
               WHERE f.household_id = p.household_id
                 AND f.normalized_name = p.normalized_name
                 AND COALESCE(f.store_id, '') = COALESCE(p.store_id, '')
            )
            AND NOT EXISTS (
              SELECT 1 FROM favorite_suggestion_dismissals d
               WHERE d.household_id = p.household_id
                 AND d.normalized_name = p.normalized_name
                 AND d.store_key = COALESCE(p.store_id, '')
                 AND d.dismissed_purchase_count >= (
                   SELECT COUNT(*) FROM purchases p2
                    WHERE p2.household_id = p.household_id
                      AND p2.normalized_name = p.normalized_name
                      AND COALESCE(p2.store_id, '') = COALESCE(p.store_id, '')
                 )
            )
          GROUP BY p.normalized_name, p.store_id
         HAVING COUNT(*) >= 3
          ORDER BY purchaseCount DESC, lastBoughtAt DESC
          LIMIT 20`, [householdId]);

    const favorites = await Promise.all(favoriteRows.map(async (favorite) => {
      const purchases = await db.all(
          `SELECT bought_at AS boughtAt FROM purchases
            WHERE household_id = ?
              AND (favorite_id = ?
                   OR (favorite_id IS NULL AND normalized_name = ?
                       AND COALESCE(store_id, '') = COALESCE(?, '')))
            ORDER BY bought_at DESC LIMIT 24`, [householdId, favorite.id, favorite.normalizedName, favorite.storeId]) as Array<{
        boughtAt: string;
      }>;
      return {
        id: favorite.id,
        storeId: favorite.storeId,
        name: favorite.name,
        emoji: favorite.emoji,
        cycleDays: favorite.cycleDays,
        lastBoughtDate: favorite.lastBoughtDate,
        snoozeUntil: favorite.snoozeUntil,
        skippedDueAt: favorite.skippedDueAt,
        prediction: predict({
          purchaseDates: purchases.map((p) => p.boughtAt),
          guideCycleDays: favorite.cycleDays,
          lastBoughtDate: favorite.lastBoughtDate,
          snoozeUntil: favorite.snoozeUntil,
          skippedDueAt: favorite.skippedDueAt,
        }),
      };
    }));

    res.json({
      me,
      households: households.map((h) => ({
        id: h.id,
        name: h.name,
        role: h.role,
        memberCount: h.member_count,
      })),
      selected: {
        id: selected.id,
        name: selected.name,
        role: selected.role,
        stores,
        items,
        favorites,
        frequentSuggestions,
        recentBought,
        members,
      },
    });
  });

  // --- Households --------------------------------------------------------
  app.post('/api/households', async (req: AuthedRequest, res) => {
    const parsed = z.object({ name: nameSchema }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '家庭名を入力してください' });
      return;
    }
    const householdId = randomUUID();
    const inviteCode = generateInviteCode();
    try {
      await db.transaction(async (db) => {
      await db.run(
        'INSERT INTO households (id, name, owner_id, invite_code_hash, created_at) VALUES (?, ?, ?, ?, ?)', [householdId, parsed.data.name, req.userId!, sha256(inviteCode), nowIso()]);
      await db.run(
        'INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)', [householdId, req.userId!, 'owner', nowIso()]);
      });
    } catch (error) {
      throw error;
    }
    res.status(201).json({ id: householdId, inviteCode });
  });

  app.post('/api/households/join', async (req: AuthedRequest, res) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    const attempt = joinAttempts.get(key);
    if (attempt && attempt.resetAt > now && attempt.count >= 10) {
      res.status(429).json({ error: '試行回数が多すぎます。少し待ってください' });
      return;
    }
    const parsed = z
      .object({ inviteCode: z.string().trim().min(4).max(32) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '招待コードを入力してください' });
      return;
    }
    const code = parsed.data.inviteCode.toUpperCase().replace(/[\s-]/g, '');
    const household = await db.get('SELECT id, invite_code_hash AS hash FROM households WHERE invite_code_hash = ?', [sha256(code)]) as { id: string; hash: string } | undefined;
    if (!household) {
      const next = attempt && attempt.resetAt > now
        ? { count: attempt.count + 1, resetAt: attempt.resetAt }
        : { count: 1, resetAt: now + 10 * 60 * 1000 };
      joinAttempts.set(key, next);
      res.status(404).json({ error: '招待コードが見つかりません' });
      return;
    }
    // Constant-time comparison as a second check on the stored hash.
    const expected = Buffer.from(household.hash);
    const actual = Buffer.from(sha256(code));
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      res.status(404).json({ error: '招待コードが見つかりません' });
      return;
    }
    await db.run(
      'INSERT OR IGNORE INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)', [household.id, req.userId!, 'member', nowIso()]);
    res.json({ id: household.id });
  });

  app.post('/api/households/:id/regenerate-invite', async (req: AuthedRequest, res) => {
    const member = await requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role !== 'owner') {
      res.status(403).json({ error: '作った人だけが招待コードを作り直せます' });
      return;
    }
    const inviteCode = generateInviteCode();
    await db.run('UPDATE households SET invite_code_hash = ? WHERE id = ?', [sha256(inviteCode),
      req.params.id,]);
    res.json({ inviteCode });
  });

  app.patch('/api/households/:id', async (req: AuthedRequest, res) => {
    const member = await requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role !== 'owner') {
      res.status(403).json({ error: '作った人だけが名前を変更できます' });
      return;
    }
    const parsed = z.object({ name: nameSchema }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '家庭名を入力してください' });
      return;
    }
    await db.run('UPDATE households SET name = ? WHERE id = ?', [parsed.data.name,
      req.params.id,]);
    res.json({ ok: true });
  });

  app.post('/api/households/:id/leave', async (req: AuthedRequest, res) => {
    const member = await requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role === 'owner') {
      res.status(400).json({ error: '作った人は抜けられません。削除してください' });
      return;
    }
    try {
      await db.transaction(async (db) => {
      await db.run(
        'UPDATE items SET assigned_to = NULL WHERE household_id = ? AND assigned_to = ?', [req.params.id, req.userId!]);
      await db.run(
        'DELETE FROM household_members WHERE household_id = ? AND user_id = ?', [req.params.id, req.userId!]);
      });
    } catch (error) {
      throw error;
    }
    res.json({ ok: true });
  });

  app.delete('/api/households/:id', async (req: AuthedRequest, res) => {
    const member = await requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role !== 'owner') {
      res.status(403).json({ error: '作った人だけが削除できます' });
      return;
    }
    await db.run('DELETE FROM households WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  });

  app.delete('/api/households/:id/members/:userId', async (req: AuthedRequest, res) => {
    const member = await requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role !== 'owner') {
      res.status(403).json({ error: '作った人だけがメンバーを外せます' });
      return;
    }
    if (req.params.userId === req.userId) {
      res.status(400).json({ error: '自分は外せません' });
      return;
    }
    try {
      await db.transaction(async (db) => {
      const result = await db.run('DELETE FROM household_members WHERE household_id = ? AND user_id = ?', [req.params.id, req.params.userId]);
      if (Number(result.changes) === 0) {
        res.status(404).json({ error: 'メンバーが見つかりません' });
        return;
      }
      await db.run(
        'UPDATE items SET assigned_to = NULL WHERE household_id = ? AND assigned_to = ?', [req.params.id, req.params.userId]);
      });
    } catch (error) {
      throw error;
    }
    if (!res.headersSent) res.json({ ok: true });
  });

  // --- Stores ------------------------------------------------------------
  app.post('/api/households/:id/stores', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    const parsed = z
      .object({ name: nameSchema, emoji: emojiSchema.optional() })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '店名を入力してください' });
      return;
    }
    const id = randomUUID();
    await db.run(
      'INSERT INTO stores (id, household_id, name, emoji, created_at) VALUES (?, ?, ?, ?, ?)', [id, req.params.id, parsed.data.name, parsed.data.emoji ?? '', nowIso()]);
    res.status(201).json({ id });
  });

  app.patch('/api/households/:id/stores/:storeId', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    const parsed = z.object({ name: nameSchema }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: '店名を入力してください' }); return; }
    const result = await db.run('UPDATE stores SET name = ? WHERE id = ? AND household_id = ?', [parsed.data.name, req.params.storeId, req.params.id]);
    if (Number(result.changes) === 0) { res.status(404).json({ error: '店が見つかりません' }); return; }
    res.json({ ok: true });
  });

  app.delete('/api/households/:id/stores/:storeId', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    let result: { changes: number } = { changes: 0 };
    try {
      await db.transaction(async (db) => {
      result = await db.run('DELETE FROM stores WHERE id = ? AND household_id = ?', [req.params.storeId, req.params.id]);
      if (Number(result.changes) > 0) {
        await db.run(
          'UPDATE purchases SET store_id = NULL WHERE household_id = ? AND store_id = ?', [req.params.id, req.params.storeId]);
      }
      });
    } catch (error) {
      if (isConstraintError(error)) {
        res.status(409).json({
          error: '店未定に移すと重複する品物があるため削除できません',
        });
        return;
      }
      throw error;
    }
    if (Number(result.changes) === 0) {
      res.status(404).json({ error: '店が見つかりません' });
      return;
    }
    res.json({ ok: true });
  });

  // --- Items -------------------------------------------------------------
  const itemBody = z.object({
    name: nameSchema,
    storeId: idSchema.nullable().optional(),
    memo: z.string().trim().max(200).optional(),
    alsoFavorite: z.boolean().optional(),
    favoriteId: idSchema.nullable().optional(),
    assigneeId: idSchema.nullable().optional(),
  });

  app.post('/api/households/:id/items', async (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!await requireMember(req, res, householdId)) return;
    const parsed = itemBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '品名を入力してください' });
      return;
    }
    const storeId = parsed.data.storeId ?? null;
    if (!await storeBelongsToHousehold(storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    const assigneeId = parsed.data.assigneeId ?? null;
    if (!await assigneeBelongsToHousehold(assigneeId, householdId)) {
      res.status(400).json({ error: '担当にできるのは同じ家庭のメンバーだけです' });
      return;
    }
    let favoriteId = parsed.data.favoriteId ?? null;
    if (favoriteId) {
      const favorite = await db.get('SELECT id FROM favorites WHERE id = ? AND household_id = ?', [favoriteId, householdId]);
      if (!favorite) {
        res.status(400).json({ error: 'いつも買うものが見つかりません' });
        return;
      }
    }

    const id = randomUUID();
    try {
      await db.transaction(async (db) => {
      if (parsed.data.alsoFavorite && !favoriteId) {
        favoriteId = randomUUID();
        await db.run(
          `INSERT OR IGNORE INTO favorites
             (id, household_id, store_id, name, normalized_name, emoji, cycle_days, last_bought_date, created_at)
           VALUES (?, ?, ?, ?, ?, '', NULL, NULL, ?)`, [favoriteId,
          householdId,
          storeId,
          parsed.data.name,
          normalizeName(parsed.data.name),
          nowIso(),]);
        const row = await db.get(
            `SELECT id FROM favorites
              WHERE household_id = ? AND normalized_name = ? AND COALESCE(store_id, '') = COALESCE(?, '')`, [householdId, normalizeName(parsed.data.name), storeId]) as
          | { id: string }
          | undefined;
        favoriteId = row?.id ?? favoriteId;
      }
      await db.run(
        `INSERT INTO items
           (id, household_id, store_id, favorite_id, name, normalized_name, memo, added_by, assigned_to, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id,
        householdId,
        storeId,
        favoriteId,
        parsed.data.name,
        normalizeName(parsed.data.name),
        parsed.data.memo ?? '',
        req.userId!,
        assigneeId,
        nowIso(),]);
      });
    } catch (error) {
      if (isConstraintError(error)) {
        // The item is already on the list. If the caller chose an
        // assignee, apply it to the existing row instead of dropping it.
        if (assigneeId !== null) {
          await db.run(
            `UPDATE items SET assigned_to = ?
              WHERE household_id = ? AND bought_at IS NULL
                AND normalized_name = ? AND COALESCE(store_id, '') = COALESCE(?, '')`, [assigneeId, householdId, normalizeName(parsed.data.name), storeId]);
        }
        res.json({ id: null, already: true });
        return;
      }
      throw error;
    }
    res.status(201).json({ id, already: false });
  });

  app.patch('/api/households/:id/items/assign-bulk', async (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!await requireMember(req, res, householdId)) return;
    const parsed = z.object({
      storeId: idSchema.nullable(),
      assigneeId: idSchema.nullable(),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    if (!await storeBelongsToHousehold(parsed.data.storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    if (!await assigneeBelongsToHousehold(parsed.data.assigneeId, householdId)) {
      res.status(400).json({ error: '担当にできるのは同じ家庭のメンバーだけです' });
      return;
    }
    const result = await db.run(
      `UPDATE items SET assigned_to = ?
        WHERE household_id = ? AND bought_at IS NULL
          AND COALESCE(store_id, '') = COALESCE(?, '')`, [parsed.data.assigneeId, householdId, parsed.data.storeId]);
    res.json({ ok: true, updated: Number(result.changes) });
  });

  app.post('/api/households/:id/items/:itemId/buy', async (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!await requireMember(req, res, householdId)) return;
    const item = await db.get(
        'SELECT id, name, store_id AS storeId, favorite_id AS favoriteId, normalized_name AS normalizedName, bought_at AS boughtAt FROM items WHERE id = ? AND household_id = ?', [req.params.itemId, householdId]) as
      | {
          id: string;
          name: string;
          storeId: string | null;
          favoriteId: string | null;
          normalizedName: string;
          boughtAt: string | null;
        }
      | undefined;
    if (!item) {
      res.status(404).json({ error: '品物が見つかりません' });
      return;
    }
    if (item.boughtAt) {
      res.json({ ok: true, alreadyBought: true });
      return;
    }
    const boughtAt = nowIso();
    let buyResult: { changes: number };
    try {
      await db.transaction(async (db) => {
      const result = await db.run(
          'UPDATE items SET bought_at = ?, bought_by = ? WHERE id = ? AND household_id = ? AND bought_at IS NULL', [boughtAt, req.userId!, item.id, householdId]);
      if (Number(result.changes) === 1) {
        await db.run(
          'INSERT INTO purchases (id, household_id, favorite_id, item_id, store_id, normalized_name, name, bought_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [randomUUID(),
          householdId,
          item.favoriteId,
          item.id,
          item.storeId,
          item.normalizedName,
          item.name,
          boughtAt,]);
      }
        buyResult = result;
      });
      res.json({ ok: true, alreadyBought: Number(buyResult!.changes) === 0 });
    } catch (error) {
      throw error;
    }
  });

  app.post('/api/households/:id/items/:itemId/restore', async (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!await requireMember(req, res, householdId)) return;
    try {
      await db.transaction(async (db) => {
      const result = await db.run(
          'UPDATE items SET bought_at = NULL, bought_by = NULL WHERE id = ? AND household_id = ? AND bought_at IS NOT NULL', [req.params.itemId, householdId]);
      if (Number(result.changes) === 0) {
        res.status(404).json({ error: '戻せる品物が見つかりません' });
        return;
      }
      await db.run('DELETE FROM purchases WHERE household_id = ? AND item_id = ?', [householdId,
        req.params.itemId,]);
      });
    } catch (error) {
      if (isConstraintError(error)) {
        res.status(409).json({ error: '同じ品物がすでにリストにあります' });
        return;
      }
      throw error;
    }
    if (!res.headersSent) if (!res.headersSent) res.json({ ok: true });
  });

  app.patch('/api/households/:id/items/:itemId', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    const parsed = z
      .object({
        name: nameSchema.optional(),
        storeId: idSchema.nullable().optional(),
        memo: z.string().trim().max(200).optional(),
        assigneeId: idSchema.nullable().optional(),
        alsoFavorite: z.boolean().optional(),
      })
      .refine((data) => Object.keys(data).length > 0)
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    if (
      parsed.data.assigneeId !== undefined &&
      !await assigneeBelongsToHousehold(parsed.data.assigneeId, req.params.id)
    ) {
      res.status(400).json({ error: '担当にできるのは同じ家庭のメンバーだけです' });
      return;
    }
    if (parsed.data.storeId !== undefined && !await storeBelongsToHousehold(parsed.data.storeId, req.params.id)) {
      res.status(400).json({ error: '店が見つかりません' }); return;
    }
    const current = await db.get(
      'SELECT name, store_id AS storeId, memo, assigned_to AS assigneeId, bought_at AS boughtAt FROM items WHERE id = ? AND household_id = ?', [req.params.itemId, req.params.id]) as { name: string; storeId: string | null; memo: string; assigneeId: string | null; boughtAt: string | null } | undefined;
    if (!current) {
      res.status(404).json({ error: '品物が見つかりません' });
      return;
    }
    const nextName = parsed.data.name ?? current.name;
    const nextStoreId = parsed.data.storeId === undefined ? current.storeId : parsed.data.storeId;
    let result: { changes: number };
    try {
      result = await db.transaction(async (tx) => {
        const updated = await tx.run('UPDATE items SET name = ?, normalized_name = ?, store_id = ?, memo = ?, assigned_to = ? WHERE id = ? AND household_id = ?', [nextName, normalizeName(nextName), nextStoreId, parsed.data.memo ?? current.memo,
          parsed.data.assigneeId === undefined ? current.assigneeId : parsed.data.assigneeId,
          req.params.itemId, req.params.id]);
        if (parsed.data.alsoFavorite) {
          await tx.run(`INSERT OR IGNORE INTO favorites (id, household_id, store_id, name, normalized_name, emoji, cycle_days, last_bought_date, created_at) VALUES (?, ?, ?, ?, ?, '', NULL, ?, ?)`,
            [randomUUID(), req.params.id, nextStoreId, nextName, normalizeName(nextName), current.boughtAt ? current.boughtAt.slice(0, 10) : null, nowIso()]);
        }
        return updated;
      });
    } catch (error) {
      if (isConstraintError(error)) { res.status(409).json({ error: '同じ品物がすでにリストにあります' }); return; }
      throw error;
    }
    if (Number(result.changes) === 0) {
      res.status(404).json({ error: '品物が見つかりません' });
      return;
    }
    res.json({ ok: true });
  });

  app.delete('/api/households/:id/items/:itemId', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    // Deleting is not buying: remove any purchase-history row for this
    // item too, so a deleted history entry cannot affect prediction.
    try {
      await db.transaction(async (db) => {
      const result = await db.run('DELETE FROM items WHERE id = ? AND household_id = ?', [req.params.itemId, req.params.id]);
      if (Number(result.changes) === 0) {
        res.status(404).json({ error: '品物が見つかりません' });
        return;
      }
      await db.run('DELETE FROM purchases WHERE household_id = ? AND item_id = ?', [req.params.id,
        req.params.itemId,]);
      });
    } catch (error) {
      throw error;
    }
    res.json({ ok: true });
  });

  app.delete('/api/households/:id/history', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    await db.transaction(async (tx) => {
      await tx.run('DELETE FROM purchases WHERE household_id = ?', [req.params.id]);
      await tx.run('DELETE FROM items WHERE household_id = ? AND bought_at IS NOT NULL', [req.params.id]);
    });
    res.json({ ok: true });
  });

  app.post('/api/households/:id/favorite-suggestions/dismiss', async (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!await requireMember(req, res, householdId)) return;
    const parsed = z
      .object({
        normalizedName: z.string().trim().min(1).max(80),
        storeId: idSchema.nullable().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    const storeId = parsed.data.storeId ?? null;
    if (!await storeBelongsToHousehold(storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    const normalizedName = normalizeName(parsed.data.normalizedName);
    const row = await db.get(
        `SELECT COUNT(*) AS purchaseCount FROM purchases
          WHERE household_id = ? AND normalized_name = ?
            AND COALESCE(store_id, '') = COALESCE(?, '')`, [householdId, normalizedName, storeId]) as { purchaseCount: number };
    if (row.purchaseCount < 3) {
      res.status(404).json({ error: '提案が見つかりません' });
      return;
    }
    await db.run(
      `INSERT INTO favorite_suggestion_dismissals
         (household_id, normalized_name, store_key, dismissed_purchase_count, dismissed_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (household_id, normalized_name, store_key)
       DO UPDATE SET dismissed_purchase_count = excluded.dismissed_purchase_count,
                     dismissed_at = excluded.dismissed_at`, [householdId, normalizedName, storeId ?? '', row.purchaseCount, nowIso()]);
    res.json({ ok: true });
  });

  // --- Favorites ---------------------------------------------------------
  const favoriteBody = z.object({
    name: nameSchema,
    storeId: idSchema.nullable().optional(),
    emoji: emojiSchema.optional(),
    cycleDays: z.number().int().min(1).max(3650).nullable().optional(),
    lastBoughtDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine(isRealCalendarDate, {
        message: '日付が正しくありません',
      })
      .nullable()
      .optional(),
  });

  app.post('/api/households/:id/favorites', async (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!await requireMember(req, res, householdId)) return;
    const parsed = favoriteBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    const storeId = parsed.data.storeId ?? null;
    if (!await storeBelongsToHousehold(storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    const id = randomUUID();
    try {
      await db.run(
        `INSERT INTO favorites
           (id, household_id, store_id, name, normalized_name, emoji, cycle_days, last_bought_date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id,
        householdId,
        storeId,
        parsed.data.name,
        normalizeName(parsed.data.name),
        parsed.data.emoji ?? '',
        parsed.data.cycleDays ?? null,
        parsed.data.lastBoughtDate ?? null,
        nowIso(),]);
    } catch (error) {
      if (isConstraintError(error)) {
        res.json({ id: null, already: true });
        return;
      }
      throw error;
    }
    res.status(201).json({ id, already: false });
  });

  app.patch('/api/households/:id/favorites/:favoriteId', async (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!await requireMember(req, res, householdId)) return;
    const parsed = favoriteBody.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    const current = await db.get(
        `SELECT name, store_id AS storeId, emoji, cycle_days AS cycleDays,
                last_bought_date AS lastBoughtDate
           FROM favorites WHERE id = ? AND household_id = ?`, [req.params.favoriteId, householdId]) as
      | {
          name: string;
          storeId: string | null;
          emoji: string;
          cycleDays: number | null;
          lastBoughtDate: string | null;
        }
      | undefined;
    if (!current) {
      res.status(404).json({ error: 'いつも買うものが見つかりません' });
      return;
    }
    const next = {
      name: parsed.data.name ?? current.name,
      storeId: parsed.data.storeId === undefined ? current.storeId : parsed.data.storeId,
      emoji: parsed.data.emoji ?? current.emoji,
      cycleDays:
        parsed.data.cycleDays === undefined ? current.cycleDays : parsed.data.cycleDays,
      lastBoughtDate:
        parsed.data.lastBoughtDate === undefined
          ? current.lastBoughtDate
          : parsed.data.lastBoughtDate,
    };
    if (!await storeBelongsToHousehold(next.storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    try {
      await db.run(
        `UPDATE favorites
            SET name = ?, normalized_name = ?, store_id = ?, emoji = ?,
                cycle_days = ?, last_bought_date = ?
          WHERE id = ? AND household_id = ?`, [next.name,
        normalizeName(next.name),
        next.storeId,
        next.emoji,
        next.cycleDays,
        next.lastBoughtDate,
        req.params.favoriteId,
        householdId,]);
    } catch (error) {
      if (isConstraintError(error)) {
        res.status(409).json({ error: '同じものがすでに登録されています' });
        return;
      }
      throw error;
    }
    res.json({ ok: true });
  });

  app.post('/api/households/:id/favorites/:favoriteId/snooze', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    const parsed = z.object({ days: z.number().int().min(1).max(365) }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: '日数は1〜365日で入力してください' }); return; }
    const until = new Date(Date.now() + parsed.data.days * 24 * 60 * 60 * 1000).toISOString();
    const result = await db.run('UPDATE favorites SET snooze_until = ?, skipped_due_at = NULL WHERE id = ? AND household_id = ?', [until, req.params.favoriteId, req.params.id]);
    if (Number(result.changes) === 0) { res.status(404).json({ error: 'いつも買うものが見つかりません' }); return; }
    res.json({ ok: true, snoozeUntil: until });
  });

  app.post('/api/households/:id/favorites/:favoriteId/skip', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    const favorite = await db.get('SELECT cycle_days AS cycleDays FROM favorites WHERE id = ? AND household_id = ?', [req.params.favoriteId, req.params.id]) as { cycleDays: number | null } | undefined;
    if (!favorite) { res.status(404).json({ error: 'いつも買うものが見つかりません' }); return; }
    const parsed = z.object({ cycleDays: z.number().int().min(1).max(3650).optional() }).safeParse(req.body ?? {});
    const cycle = parsed.success && parsed.data.cycleDays ? parsed.data.cycleDays : (favorite.cycleDays ?? 14);
    const due = new Date(Date.now() + cycle * 24 * 60 * 60 * 1000).toISOString();
    await db.run('UPDATE favorites SET skipped_due_at = ?, snooze_until = NULL WHERE id = ? AND household_id = ?', [due, req.params.favoriteId, req.params.id]);
    res.json({ ok: true, skippedDueAt: due, cycleDays: cycle });
  });

  app.post('/api/households/:id/favorites/:favoriteId/clear-snooze', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    const result = await db.run('UPDATE favorites SET snooze_until = NULL, skipped_due_at = NULL WHERE id = ? AND household_id = ?', [req.params.favoriteId, req.params.id]);
    if (Number(result.changes) === 0) { res.status(404).json({ error: 'いつも買うものが見つかりません' }); return; }
    res.json({ ok: true });
  });

  app.delete('/api/households/:id/favorites/:favoriteId', async (req: AuthedRequest, res) => {
    if (!await requireMember(req, res, req.params.id)) return;
    const result = await db.run('DELETE FROM favorites WHERE id = ? AND household_id = ?', [req.params.favoriteId, req.params.id]);
    if (Number(result.changes) === 0) {
      res.status(404).json({ error: 'いつも買うものが見つかりません' });
      return;
    }
    res.json({ ok: true });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: '見つかりません' });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof SyntaxError) {
      res.status(400).json({ error: 'JSONの形式が正しくありません' });
      return;
    }
    console.error(error);
    res.status(500).json({ error: 'サーバーエラーが発生しました' });
  });

  return app;
}
