import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createClient, type Client, type InValue } from '@libsql/client';

export type DbValue = string | number | null;
export interface Db {
  get(sql: string, args?: DbValue[]): Promise<Record<string, unknown> | undefined>;
  all(sql: string, args?: DbValue[]): Promise<Array<Record<string, unknown>>>;
  run(sql: string, args?: DbValue[]): Promise<{ changes: number }>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT 'メンバー',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS households (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id),
      invite_code_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS household_members (
      household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      joined_at TEXT NOT NULL,
      PRIMARY KEY (household_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS stores (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '🛒',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS favorites (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      store_id TEXT REFERENCES stores(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '🧺',
      cycle_days INTEGER CHECK (cycle_days IS NULL OR cycle_days BETWEEN 1 AND 3650),
      last_bought_date TEXT,
      snooze_until TEXT,
      skipped_due_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS favorites_unique
      ON favorites (household_id, normalized_name, COALESCE(store_id, ''));
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      store_id TEXT REFERENCES stores(id) ON DELETE SET NULL,
      favorite_id TEXT REFERENCES favorites(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      memo TEXT NOT NULL DEFAULT '',
      added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
      bought_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      bought_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS items_active_unique
      ON items (household_id, normalized_name, COALESCE(store_id, ''))
      WHERE bought_at IS NULL;
    CREATE TABLE IF NOT EXISTS purchases (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      favorite_id TEXT REFERENCES favorites(id) ON DELETE SET NULL,
      item_id TEXT,
      store_id TEXT,
      normalized_name TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      bought_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS favorite_suggestion_dismissals (
      household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      normalized_name TEXT NOT NULL,
      store_key TEXT NOT NULL DEFAULT '',
      dismissed_purchase_count INTEGER NOT NULL,
      dismissed_at TEXT NOT NULL,
      PRIMARY KEY (household_id, normalized_name, store_key)
    );
    CREATE INDEX IF NOT EXISTS purchases_household_name
      ON purchases (household_id, normalized_name, bought_at);
`;

async function initialize(db: Db): Promise<void> {
  await db.exec(SCHEMA);
  const purchaseColumns = await db.all("SELECT name FROM pragma_table_info('purchases')");
  const names = new Set(purchaseColumns.map((c) => String(c.name)));
  // Concurrent cold starts may race these migrations; duplicate-column
  // errors mean another instance already applied them.
  const addColumn = async (sql: string) => {
    try { await db.exec(sql); } catch (error) {
      if (!(error instanceof Error) || !/duplicate column/i.test(error.message)) throw error;
    }
  };
  if (!names.has('item_id')) await addColumn('ALTER TABLE purchases ADD COLUMN item_id TEXT');
  if (!names.has('store_id')) await addColumn('ALTER TABLE purchases ADD COLUMN store_id TEXT');
  if (!names.has('name')) await addColumn("ALTER TABLE purchases ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  const favoriteColumns = await db.all("SELECT name FROM pragma_table_info('favorites')");
  const favoriteNames = new Set(favoriteColumns.map((c) => String(c.name)));
  if (!favoriteNames.has('snooze_until')) await addColumn('ALTER TABLE favorites ADD COLUMN snooze_until TEXT');
  if (!favoriteNames.has('skipped_due_at')) await addColumn('ALTER TABLE favorites ADD COLUMN skipped_due_at TEXT');
  const itemColumns = await db.all("SELECT name FROM pragma_table_info('items')");
  if (!itemColumns.some((c) => c.name === 'assigned_to')) {
    await addColumn('ALTER TABLE items ADD COLUMN assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL');
  }
  await db.exec(`
    UPDATE purchases
       SET name = COALESCE((SELECT name FROM items WHERE items.id = purchases.item_id), normalized_name)
     WHERE name = '';
    UPDATE purchases SET store_id = NULL
     WHERE store_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM stores WHERE stores.id = purchases.store_id);
  `);
}

class LocalDb implements Db {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private raw: DatabaseSync) {}
  async get(sql: string, args: DbValue[] = []) {
    return this.raw.prepare(sql).get(...args) as Record<string, unknown> | undefined;
  }
  async all(sql: string, args: DbValue[] = []) {
    return this.raw.prepare(sql).all(...args) as Array<Record<string, unknown>>;
  }
  async run(sql: string, args: DbValue[] = []) {
    const r = this.raw.prepare(sql).run(...args);
    return { changes: Number(r.changes) };
  }
  async exec(sql: string) { this.raw.exec(sql); }
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    // Serialize transactions: node:sqlite is synchronous, but the async
    // callback could otherwise interleave with another request.
    const run = async () => {
      this.raw.exec('BEGIN');
      try {
        const result = await fn(this);
        this.raw.exec('COMMIT');
        return result;
      } catch (error) {
        try { this.raw.exec('ROLLBACK'); } catch { /* already closed */ }
        throw error;
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
  async close() { this.raw.close(); }
}

class TursoDb implements Db {
  constructor(private client: Client) {}
  private wrap(executor: Pick<Client, 'execute' | 'executeMultiple'>): Db {
    return {
      get: async (sql, args = []) => {
        const r = await executor.execute({ sql, args: args as InValue[] });
        return r.rows[0] as Record<string, unknown> | undefined;
      },
      all: async (sql, args = []) => {
        const r = await executor.execute({ sql, args: args as InValue[] });
        return r.rows as Array<Record<string, unknown>>;
      },
      run: async (sql, args = []) => {
        const r = await executor.execute({ sql, args: args as InValue[] });
        return { changes: Number(r.rowsAffected) };
      },
      exec: async (sql) => { await executor.executeMultiple(sql); },
      transaction: async (fn) => fn(this.wrap(executor)),
      close: async () => undefined,
    };
  }
  get(sql: string, args?: DbValue[]) { return this.wrap(this.client).get(sql, args); }
  all(sql: string, args?: DbValue[]) { return this.wrap(this.client).all(sql, args); }
  run(sql: string, args?: DbValue[]) { return this.wrap(this.client).run(sql, args); }
  exec(sql: string) { return this.wrap(this.client).exec(sql); }
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const tx = await this.client.transaction('write');
    try {
      const result = await fn(this.wrap(tx));
      await tx.commit();
      return result;
    } catch (error) {
      try { await tx.rollback(); } catch { /* already closed */ }
      throw error;
    } finally {
      tx.close();
    }
  }
  async close() { this.client.close(); }
}

export async function openDatabase(path: string): Promise<Db> {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA foreign_keys = ON;');
  const db = new LocalDb(raw);
  await initialize(db);
  return db;
}

/** Free-tier deployment: Turso (libSQL) when TURSO_DATABASE_URL is set,
 *  otherwise a local SQLite file. */
export async function openDatabaseFromEnv(): Promise<Db> {
  const url = process.env.TURSO_DATABASE_URL;
  if (url) {
    const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
    const db = new TursoDb(client);
    await initialize(db);
    return db;
  }
  const path = process.env.DATABASE_PATH ?? 'data/sorosoro.sqlite';
  return openDatabase(path);
}
