import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from './migrations.js';

/**
 * Minimal database interface. Two implementations with the same SQL:
 * embedded PGlite (dev, tests, single-VM installs) and node-postgres (Compose stack).
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R>;
  close(): Promise<void>;
}

export async function openDb(opts: { databaseUrl?: string; dataDir: string; inMemory?: boolean }): Promise<Db> {
  const db = opts.databaseUrl ? await openPg(opts.databaseUrl) : await openPglite(opts);
  await migrate(db);
  return db;
}

async function openPglite(opts: { dataDir: string; inMemory?: boolean }): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  let pg;
  if (opts.inMemory) pg = new PGlite();
  else {
    const dir = path.join(opts.dataDir, 'pg');
    fs.mkdirSync(dir, { recursive: true });
    pg = new PGlite(dir);
  }
  await pg.waitReady;
  type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
  const wrap = (q: Q): Omit<Db, 'transaction' | 'close'> => ({
    query: async <T>(sql: string, params?: unknown[]) => (await q.query(sql, params)) as { rows: T[] },
  });
  const db: Db = {
    ...wrap(pg),
    // A nested transaction() joins the open one (same as the node-postgres implementation).
    transaction: (fn) =>
      pg.transaction((t) => {
        const tx: Db = { ...wrap(t), transaction: (f) => f(tx), close: async () => {} };
        return fn(tx);
      }),
    close: () => pg.close(),
  };
  return db;
}

async function openPg(url: string): Promise<Db> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const db: Db = {
    query: async <T>(sql: string, params?: unknown[]) => (await pool.query(sql, params)) as unknown as { rows: T[] },
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const tx: Db = {
          query: async <T>(sql: string, params?: unknown[]) => (await client.query(sql, params)) as unknown as { rows: T[] },
          transaction: (f) => f(tx),
          close: async () => {},
        };
        const r = await fn(tx);
        await client.query('COMMIT');
        return r;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
  return db;
}

async function migrate(db: Db): Promise<void> {
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const { rows } = await db.query<{ version: number }>('SELECT version FROM schema_migrations');
  const done = new Set(rows.map((r) => r.version));
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    await db.transaction(async (tx) => {
      for (const stmt of m.sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) await tx.query(stmt);
      await tx.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m.version]);
    });
  }
}
