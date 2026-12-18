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
  try {
    await pg.waitReady;
  } catch (e) {
    if (opts.inMemory) throw e;
    const dir = path.join(opts.dataDir, 'pg');
    // PGlite only says "failed to initialize properly". The usual causes: another Technician process (API, seed,
    // reset-password) has the folder open, or a process was killed while writing and the database log is damaged.
    throw new Error(
      [
        `Could not open the embedded database in ${dir}.`,
        '  1. Is another Technician process running (npm run dev:api, seed, reset-password)? Stop it and try again.',
        '     Only one process can use this folder at a time.',
        '  2. If nothing else is running, the database is probably damaged (a process was killed while writing).',
        `     Rename the folder (e.g. to ${path.basename(opts.dataDir)}-damaged), then run "npm run seed" for a fresh one.`,
        '     The renamed folder is kept, so nothing is deleted.',
        `  (PGlite: ${e instanceof Error ? e.message : String(e)})`,
      ].join('\n'),
      { cause: e },
    );
  }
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
