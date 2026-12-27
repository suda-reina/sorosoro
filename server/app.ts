import express, { type NextFunction, type Request, type Response } from 'express';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { predict } from './predict.js';

interface AuthedRequest extends Request {
  userId?: string;
}

const nameSchema = z.string().trim().min(1).max(80);
const emojiSchema = z.string().trim().min(1).max(8).default('🧺');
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

export function createApp(db: DatabaseSync) {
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
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  app.get('/healthz', (_req, res) => {
    try {
      db.prepare('SELECT 1').get();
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

  function requireUser(req: AuthedRequest, res: Response, next: NextFunction) {
    const header = req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) {
      res.status(401).json({ error: 'ログインが必要です' });
      return;
    }
    const row = db
      .prepare('SELECT id FROM users WHERE token_hash = ?')
      .get(sha256(token)) as { id: string } | undefined;
    if (!row) {
      res.status(401).json({ error: 'ログインが必要です' });
      return;
    }
    req.userId = row.id;
    next();
  }

  type Membership = { role: 'owner' | 'member' };
  function membership(householdId: string, userId: string): Membership | null {
    const row = db
      .prepare(
        'SELECT role FROM household_members WHERE household_id = ? AND user_id = ?',
      )
      .get(householdId, userId) as Membership | undefined;
    return row ?? null;
  }

  function requireMember(req: AuthedRequest, res: Response, householdId: string) {
    const member = membership(householdId, req.userId!);
    if (!member) {
      res.status(404).json({ error: '家庭が見つかりません' });
      return null;
    }
    return member;
  }

  function assigneeBelongsToHousehold(assigneeId: string | null, householdId: string) {
    if (assigneeId === null) return true;
    return membership(householdId, assigneeId) !== null;
  }

  function storeBelongsToHousehold(storeId: string | null, householdId: string) {
    if (storeId === null) return true;
    const row = db
      .prepare('SELECT id FROM stores WHERE id = ? AND household_id = ?')
      .get(storeId, householdId);
    return Boolean(row);
  }

  // --- Session -----------------------------------------------------------
  app.post('/api/session', (req, res) => {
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
    db.prepare(
      'INSERT INTO users (id, token_hash, display_name, created_at) VALUES (?, ?, ?, ?)',
    ).run(userId, sha256(token), parsed.data.displayName ?? 'メンバー', nowIso());
    res.status(201).json({ token, userId });
  });

  app.use('/api', requireUser);

  app.patch('/api/me', (req: AuthedRequest, res) => {
    const parsed = z
      .object({ displayName: z.string().trim().min(1).max(40) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'ユーザー名を入力してください' });
      return;
    }
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(
      parsed.data.displayName,
      req.userId!,
    );
    res.json({ ok: true, displayName: parsed.data.displayName });
  });

  // --- State -------------------------------------------------------------
  app.get('/api/state', (req: AuthedRequest, res) => {
    const me = db
      .prepare('SELECT id, display_name AS displayName FROM users WHERE id = ?')
      .get(req.userId!) as { id: string; displayName: string };
    const households = db
      .prepare(
        `SELECT h.id, h.name, m.role,
                (SELECT COUNT(*) FROM household_members WHERE household_id = h.id) AS member_count
           FROM households h
           JOIN household_members m ON m.household_id = h.id
          WHERE m.user_id = ?
          ORDER BY h.created_at`,
      )
      .all(req.userId!) as Array<{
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
    const stores = db
      .prepare(
        'SELECT id, name, emoji FROM stores WHERE household_id = ? ORDER BY created_at',
      )
      .all(householdId);
    const items = db
      .prepare(
        `SELECT i.id, i.store_id AS storeId, i.favorite_id AS favoriteId, i.name, i.memo,
                i.created_at AS createdAt, u.display_name AS addedByName,
                i.assigned_to AS assigneeId, a.display_name AS assigneeName
           FROM items i
           LEFT JOIN users u ON u.id = i.added_by
           LEFT JOIN users a ON a.id = i.assigned_to
          WHERE i.household_id = ? AND i.bought_at IS NULL
          ORDER BY i.created_at`,
      )
      .all(householdId);
    const recentBought = db
      .prepare(
        `SELECT i.id, i.name, i.memo, i.bought_at AS boughtAt,
                u.display_name AS boughtByName, s.name AS storeName
           FROM items i
           LEFT JOIN users u ON u.id = i.bought_by
           LEFT JOIN stores s ON s.id = i.store_id
          WHERE i.household_id = ? AND i.bought_at IS NOT NULL
          ORDER BY i.bought_at DESC LIMIT 30`,
      )
      .all(householdId);
    const members = db
      .prepare(
        `SELECT u.id, u.display_name AS displayName, m.role
           FROM household_members m JOIN users u ON u.id = m.user_id
          WHERE m.household_id = ? ORDER BY m.joined_at`,
      )
      .all(householdId);

    const favoriteRows = db
      .prepare(
        `SELECT id, store_id AS storeId, name, normalized_name AS normalizedName,
                emoji, cycle_days AS cycleDays, last_bought_date AS lastBoughtDate
           FROM favorites WHERE household_id = ? ORDER BY created_at`,
      )
      .all(householdId) as Array<{
      id: string;
      storeId: string | null;
      name: string;
      normalizedName: string;
      emoji: string;
      cycleDays: number | null;
      lastBoughtDate: string | null;
    }>;

    const frequentSuggestions = db
      .prepare(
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
          LIMIT 20`,
      )
      .all(householdId);

    const favorites = favoriteRows.map((favorite) => {
      const purchases = db
        .prepare(
          `SELECT bought_at AS boughtAt FROM purchases
            WHERE household_id = ?
              AND (favorite_id = ?
                   OR (favorite_id IS NULL AND normalized_name = ?
                       AND COALESCE(store_id, '') = COALESCE(?, '')))
            ORDER BY bought_at DESC LIMIT 24`,
        )
        .all(householdId, favorite.id, favorite.normalizedName, favorite.storeId) as Array<{
        boughtAt: string;
      }>;
      return {
        id: favorite.id,
        storeId: favorite.storeId,
        name: favorite.name,
        emoji: favorite.emoji,
        cycleDays: favorite.cycleDays,
        lastBoughtDate: favorite.lastBoughtDate,
        // cycleDays is only a rough guide for display. Prediction uses
        // actual purchase intervals only.
        prediction: predict({
          purchaseDates: purchases.map((p) => p.boughtAt),
        }),
      };
    });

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
  app.post('/api/households', (req: AuthedRequest, res) => {
    const parsed = z.object({ name: nameSchema }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '家庭名を入力してください' });
      return;
    }
    const householdId = randomUUID();
    const inviteCode = generateInviteCode();
    db.exec('BEGIN');
    try {
      db.prepare(
        'INSERT INTO households (id, name, owner_id, invite_code_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(householdId, parsed.data.name, req.userId!, sha256(inviteCode), nowIso());
      db.prepare(
        'INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)',
      ).run(householdId, req.userId!, 'owner', nowIso());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    res.status(201).json({ id: householdId, inviteCode });
  });

  app.post('/api/households/join', (req: AuthedRequest, res) => {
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
    const household = db
      .prepare('SELECT id, invite_code_hash AS hash FROM households WHERE invite_code_hash = ?')
      .get(sha256(code)) as { id: string; hash: string } | undefined;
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
    db.prepare(
      'INSERT OR IGNORE INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)',
    ).run(household.id, req.userId!, 'member', nowIso());
    res.json({ id: household.id });
  });

  app.post('/api/households/:id/regenerate-invite', (req: AuthedRequest, res) => {
    const member = requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role !== 'owner') {
      res.status(403).json({ error: '作った人だけが招待コードを作り直せます' });
      return;
    }
    const inviteCode = generateInviteCode();
    db.prepare('UPDATE households SET invite_code_hash = ? WHERE id = ?').run(
      sha256(inviteCode),
      req.params.id,
    );
    res.json({ inviteCode });
  });

  app.patch('/api/households/:id', (req: AuthedRequest, res) => {
    const member = requireMember(req, res, req.params.id);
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
    db.prepare('UPDATE households SET name = ? WHERE id = ?').run(
      parsed.data.name,
      req.params.id,
    );
    res.json({ ok: true });
  });

  app.post('/api/households/:id/leave', (req: AuthedRequest, res) => {
    const member = requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role === 'owner') {
      res.status(400).json({ error: '作った人は抜けられません。削除してください' });
      return;
    }
    db.exec('BEGIN');
    try {
      db.prepare(
        'UPDATE items SET assigned_to = NULL WHERE household_id = ? AND assigned_to = ?',
      ).run(req.params.id, req.userId!);
      db.prepare(
        'DELETE FROM household_members WHERE household_id = ? AND user_id = ?',
      ).run(req.params.id, req.userId!);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    res.json({ ok: true });
  });

  app.delete('/api/households/:id', (req: AuthedRequest, res) => {
    const member = requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role !== 'owner') {
      res.status(403).json({ error: '作った人だけが削除できます' });
      return;
    }
    db.prepare('DELETE FROM households WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  app.delete('/api/households/:id/members/:userId', (req: AuthedRequest, res) => {
    const member = requireMember(req, res, req.params.id);
    if (!member) return;
    if (member.role !== 'owner') {
      res.status(403).json({ error: '作った人だけがメンバーを外せます' });
      return;
    }
    if (req.params.userId === req.userId) {
      res.status(400).json({ error: '自分は外せません' });
      return;
    }
    db.exec('BEGIN');
    try {
      const result = db
        .prepare('DELETE FROM household_members WHERE household_id = ? AND user_id = ?')
        .run(req.params.id, req.params.userId);
      if (Number(result.changes) === 0) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'メンバーが見つかりません' });
        return;
      }
      db.prepare(
        'UPDATE items SET assigned_to = NULL WHERE household_id = ? AND assigned_to = ?',
      ).run(req.params.id, req.params.userId);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already closed */ }
      throw error;
    }
    res.json({ ok: true });
  });

  // --- Stores ------------------------------------------------------------
  app.post('/api/households/:id/stores', (req: AuthedRequest, res) => {
    if (!requireMember(req, res, req.params.id)) return;
    const parsed = z
      .object({ name: nameSchema, emoji: emojiSchema.optional() })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '店名を入力してください' });
      return;
    }
    const id = randomUUID();
    db.prepare(
      'INSERT INTO stores (id, household_id, name, emoji, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(id, req.params.id, parsed.data.name, parsed.data.emoji ?? '🛒', nowIso());
    res.status(201).json({ id });
  });

  app.delete('/api/households/:id/stores/:storeId', (req: AuthedRequest, res) => {
    if (!requireMember(req, res, req.params.id)) return;
    let result;
    try {
      db.exec('BEGIN');
      result = db
        .prepare('DELETE FROM stores WHERE id = ? AND household_id = ?')
        .run(req.params.storeId, req.params.id);
      if (Number(result.changes) > 0) {
        db.prepare(
          'UPDATE purchases SET store_id = NULL WHERE household_id = ? AND store_id = ?',
        ).run(req.params.id, req.params.storeId);
      }
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Transaction may already be closed.
      }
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

  app.post('/api/households/:id/items', (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!requireMember(req, res, householdId)) return;
    const parsed = itemBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '品名を入力してください' });
      return;
    }
    const storeId = parsed.data.storeId ?? null;
    if (!storeBelongsToHousehold(storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    const assigneeId = parsed.data.assigneeId ?? null;
    if (!assigneeBelongsToHousehold(assigneeId, householdId)) {
      res.status(400).json({ error: '担当にできるのは同じ家庭のメンバーだけです' });
      return;
    }
    let favoriteId = parsed.data.favoriteId ?? null;
    if (favoriteId) {
      const favorite = db
        .prepare('SELECT id FROM favorites WHERE id = ? AND household_id = ?')
        .get(favoriteId, householdId);
      if (!favorite) {
        res.status(400).json({ error: 'いつも買うものが見つかりません' });
        return;
      }
    }

    const id = randomUUID();
    try {
      db.exec('BEGIN');
      if (parsed.data.alsoFavorite && !favoriteId) {
        favoriteId = randomUUID();
        db.prepare(
          `INSERT OR IGNORE INTO favorites
             (id, household_id, store_id, name, normalized_name, emoji, cycle_days, last_bought_date, created_at)
           VALUES (?, ?, ?, ?, ?, '🧺', NULL, NULL, ?)`,
        ).run(
          favoriteId,
          householdId,
          storeId,
          parsed.data.name,
          normalizeName(parsed.data.name),
          nowIso(),
        );
        const row = db
          .prepare(
            `SELECT id FROM favorites
              WHERE household_id = ? AND normalized_name = ? AND COALESCE(store_id, '') = COALESCE(?, '')`,
          )
          .get(householdId, normalizeName(parsed.data.name), storeId) as
          | { id: string }
          | undefined;
        favoriteId = row?.id ?? favoriteId;
      }
      db.prepare(
        `INSERT INTO items
           (id, household_id, store_id, favorite_id, name, normalized_name, memo, added_by, assigned_to, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        householdId,
        storeId,
        favoriteId,
        parsed.data.name,
        normalizeName(parsed.data.name),
        parsed.data.memo ?? '',
        req.userId!,
        assigneeId,
        nowIso(),
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      if (isConstraintError(error)) {
        // The item is already on the list. If the caller chose an
        // assignee, apply it to the existing row instead of dropping it.
        if (assigneeId !== null) {
          db.prepare(
            `UPDATE items SET assigned_to = ?
              WHERE household_id = ? AND bought_at IS NULL
                AND normalized_name = ? AND COALESCE(store_id, '') = COALESCE(?, '')`,
          ).run(assigneeId, householdId, normalizeName(parsed.data.name), storeId);
        }
        res.json({ id: null, already: true });
        return;
      }
      throw error;
    }
    res.status(201).json({ id, already: false });
  });

  app.patch('/api/households/:id/items/assign-bulk', (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!requireMember(req, res, householdId)) return;
    const parsed = z.object({
      storeId: idSchema.nullable(),
      assigneeId: idSchema.nullable(),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    if (!storeBelongsToHousehold(parsed.data.storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    if (!assigneeBelongsToHousehold(parsed.data.assigneeId, householdId)) {
      res.status(400).json({ error: '担当にできるのは同じ家庭のメンバーだけです' });
      return;
    }
    const result = db.prepare(
      `UPDATE items SET assigned_to = ?
        WHERE household_id = ? AND bought_at IS NULL
          AND COALESCE(store_id, '') = COALESCE(?, '')`,
    ).run(parsed.data.assigneeId, householdId, parsed.data.storeId);
    res.json({ ok: true, updated: Number(result.changes) });
  });

  app.post('/api/households/:id/items/:itemId/buy', (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!requireMember(req, res, householdId)) return;
    const item = db
      .prepare(
        'SELECT id, name, store_id AS storeId, favorite_id AS favoriteId, normalized_name AS normalizedName, bought_at AS boughtAt FROM items WHERE id = ? AND household_id = ?',
      )
      .get(req.params.itemId, householdId) as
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
    db.exec('BEGIN');
    try {
      const result = db
        .prepare(
          'UPDATE items SET bought_at = ?, bought_by = ? WHERE id = ? AND household_id = ? AND bought_at IS NULL',
        )
        .run(boughtAt, req.userId!, item.id, householdId);
      if (Number(result.changes) === 1) {
        db.prepare(
          'INSERT INTO purchases (id, household_id, favorite_id, item_id, store_id, normalized_name, name, bought_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(
          randomUUID(),
          householdId,
          item.favoriteId,
          item.id,
          item.storeId,
          item.normalizedName,
          item.name,
          boughtAt,
        );
      }
      db.exec('COMMIT');
      res.json({ ok: true, alreadyBought: Number(result.changes) === 0 });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });

  app.post('/api/households/:id/items/:itemId/restore', (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!requireMember(req, res, householdId)) return;
    try {
      db.exec('BEGIN');
      const result = db
        .prepare(
          'UPDATE items SET bought_at = NULL, bought_by = NULL WHERE id = ? AND household_id = ? AND bought_at IS NOT NULL',
        )
        .run(req.params.itemId, householdId);
      if (Number(result.changes) === 0) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: '戻せる品物が見つかりません' });
        return;
      }
      db.prepare('DELETE FROM purchases WHERE household_id = ? AND item_id = ?').run(
        householdId,
        req.params.itemId,
      );
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Transaction may already be closed.
      }
      if (isConstraintError(error)) {
        res.status(409).json({ error: '同じ品物がすでにリストにあります' });
        return;
      }
      throw error;
    }
    res.json({ ok: true });
  });

  app.patch('/api/households/:id/items/:itemId', (req: AuthedRequest, res) => {
    if (!requireMember(req, res, req.params.id)) return;
    const parsed = z
      .object({
        memo: z.string().trim().max(200).optional(),
        assigneeId: idSchema.nullable().optional(),
      })
      .refine((data) => data.memo !== undefined || data.assigneeId !== undefined)
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    if (
      parsed.data.assigneeId !== undefined &&
      !assigneeBelongsToHousehold(parsed.data.assigneeId, req.params.id)
    ) {
      res.status(400).json({ error: '担当にできるのは同じ家庭のメンバーだけです' });
      return;
    }
    const current = db.prepare(
      'SELECT memo, assigned_to AS assigneeId FROM items WHERE id = ? AND household_id = ?',
    ).get(req.params.itemId, req.params.id) as { memo: string; assigneeId: string | null } | undefined;
    if (!current) {
      res.status(404).json({ error: '品物が見つかりません' });
      return;
    }
    const result = db
      .prepare('UPDATE items SET memo = ?, assigned_to = ? WHERE id = ? AND household_id = ?')
      .run(
        parsed.data.memo ?? current.memo,
        parsed.data.assigneeId === undefined ? current.assigneeId : parsed.data.assigneeId,
        req.params.itemId,
        req.params.id,
      );
    if (Number(result.changes) === 0) {
      res.status(404).json({ error: '品物が見つかりません' });
      return;
    }
    res.json({ ok: true });
  });

  app.delete('/api/households/:id/items/:itemId', (req: AuthedRequest, res) => {
    if (!requireMember(req, res, req.params.id)) return;
    // Deleting is not buying: remove any purchase-history row for this
    // item too, so a deleted history entry cannot affect prediction.
    db.exec('BEGIN');
    try {
      const result = db
        .prepare('DELETE FROM items WHERE id = ? AND household_id = ?')
        .run(req.params.itemId, req.params.id);
      if (Number(result.changes) === 0) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: '品物が見つかりません' });
        return;
      }
      db.prepare('DELETE FROM purchases WHERE household_id = ? AND item_id = ?').run(
        req.params.id,
        req.params.itemId,
      );
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Transaction may already be closed.
      }
      throw error;
    }
    res.json({ ok: true });
  });

  app.post('/api/households/:id/favorite-suggestions/dismiss', (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!requireMember(req, res, householdId)) return;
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
    if (!storeBelongsToHousehold(storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    const normalizedName = normalizeName(parsed.data.normalizedName);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS purchaseCount FROM purchases
          WHERE household_id = ? AND normalized_name = ?
            AND COALESCE(store_id, '') = COALESCE(?, '')`,
      )
      .get(householdId, normalizedName, storeId) as { purchaseCount: number };
    if (row.purchaseCount < 3) {
      res.status(404).json({ error: '提案が見つかりません' });
      return;
    }
    db.prepare(
      `INSERT INTO favorite_suggestion_dismissals
         (household_id, normalized_name, store_key, dismissed_purchase_count, dismissed_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (household_id, normalized_name, store_key)
       DO UPDATE SET dismissed_purchase_count = excluded.dismissed_purchase_count,
                     dismissed_at = excluded.dismissed_at`,
    ).run(householdId, normalizedName, storeId ?? '', row.purchaseCount, nowIso());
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

  app.post('/api/households/:id/favorites', (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!requireMember(req, res, householdId)) return;
    const parsed = favoriteBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    const storeId = parsed.data.storeId ?? null;
    if (!storeBelongsToHousehold(storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    const id = randomUUID();
    try {
      db.prepare(
        `INSERT INTO favorites
           (id, household_id, store_id, name, normalized_name, emoji, cycle_days, last_bought_date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        householdId,
        storeId,
        parsed.data.name,
        normalizeName(parsed.data.name),
        parsed.data.emoji ?? '🧺',
        parsed.data.cycleDays ?? null,
        parsed.data.lastBoughtDate ?? null,
        nowIso(),
      );
    } catch (error) {
      if (isConstraintError(error)) {
        res.json({ id: null, already: true });
        return;
      }
      throw error;
    }
    res.status(201).json({ id, already: false });
  });

  app.patch('/api/households/:id/favorites/:favoriteId', (req: AuthedRequest, res) => {
    const householdId = req.params.id;
    if (!requireMember(req, res, householdId)) return;
    const parsed = favoriteBody.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '入力を確認してください' });
      return;
    }
    const current = db
      .prepare(
        `SELECT name, store_id AS storeId, emoji, cycle_days AS cycleDays,
                last_bought_date AS lastBoughtDate
           FROM favorites WHERE id = ? AND household_id = ?`,
      )
      .get(req.params.favoriteId, householdId) as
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
    if (!storeBelongsToHousehold(next.storeId, householdId)) {
      res.status(400).json({ error: '店が見つかりません' });
      return;
    }
    try {
      db.prepare(
        `UPDATE favorites
            SET name = ?, normalized_name = ?, store_id = ?, emoji = ?,
                cycle_days = ?, last_bought_date = ?
          WHERE id = ? AND household_id = ?`,
      ).run(
        next.name,
        normalizeName(next.name),
        next.storeId,
        next.emoji,
        next.cycleDays,
        next.lastBoughtDate,
        req.params.favoriteId,
        householdId,
      );
    } catch (error) {
      if (isConstraintError(error)) {
        res.status(409).json({ error: '同じものがすでに登録されています' });
        return;
      }
      throw error;
    }
    res.json({ ok: true });
  });

  app.delete('/api/households/:id/favorites/:favoriteId', (req: AuthedRequest, res) => {
    if (!requireMember(req, res, req.params.id)) return;
    const result = db
      .prepare('DELETE FROM favorites WHERE id = ? AND household_id = ?')
      .run(req.params.favoriteId, req.params.id);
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
