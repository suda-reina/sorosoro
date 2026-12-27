import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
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

    -- One active copy of the same item per household + store.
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
  `);

  // Migrations for databases created by earlier versions.
  const purchaseColumns = db
    .prepare("SELECT name FROM pragma_table_info('purchases')")
    .all() as Array<{ name: string }>;
  const columnNames = new Set(purchaseColumns.map((column) => column.name));
  if (!columnNames.has('item_id')) {
    db.exec('ALTER TABLE purchases ADD COLUMN item_id TEXT');
  }
  if (!columnNames.has('store_id')) {
    db.exec('ALTER TABLE purchases ADD COLUMN store_id TEXT');
  }
  if (!columnNames.has('name')) {
    db.exec("ALTER TABLE purchases ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  }
  const itemColumns = db
    .prepare("SELECT name FROM pragma_table_info('items')")
    .all() as Array<{ name: string }>;
  if (!itemColumns.some((column) => column.name === 'assigned_to')) {
    db.exec('ALTER TABLE items ADD COLUMN assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS favorite_suggestion_dismissals (
      household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      normalized_name TEXT NOT NULL,
      store_key TEXT NOT NULL DEFAULT '',
      dismissed_purchase_count INTEGER NOT NULL,
      dismissed_at TEXT NOT NULL,
      PRIMARY KEY (household_id, normalized_name, store_key)
    );
    UPDATE purchases
       SET name = COALESCE((SELECT name FROM items WHERE items.id = purchases.item_id), normalized_name)
     WHERE name = '';
    UPDATE purchases SET store_id = NULL
     WHERE store_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM stores WHERE stores.id = purchases.store_id);
  `);
  return db;
}
