import fs from 'node:fs';
import crypto from 'node:crypto';
import type { Db } from './db.ts';

const DIR = new URL('../migrations/', import.meta.url);
const LOCK_KEY = 7_204_001;   // advisory lock so two instances never migrate at once

export type MigrationResult = { applied: string[]; current: string };

/** Applies migrations/*.sql in order, each in its own transaction. Refuses to run if an applied file was edited. */
export async function migrate(db: Db): Promise<MigrationResult> {
  const c = await db.connect();
  const applied: string[] = [];
  try {
    await c.query('select pg_advisory_lock($1)', [LOCK_KEY]);
    await c.query(`create table if not exists schema_migration (
      version text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    const done = new Map<string, string>((await c.query('select version, checksum from schema_migration')).rows.map((r) => [r.version, r.checksum]));
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sql = fs.readFileSync(new URL(f, DIR), 'utf8');
      const sum = crypto.createHash('sha256').update(sql).digest('hex');
      const version = f.replace(/\.sql$/, '');
      const prev = done.get(version);
      if (prev) {
        if (prev !== sum) throw new Error(`Migration ${version} was changed after it was applied. Add a new migration instead.`);
        continue;
      }
      try {
        await c.query('begin');
        await c.query(sql);
        await c.query('insert into schema_migration (version, checksum) values ($1, $2)', [version, sum]);
        await c.query('commit');
        applied.push(version);
      } catch (e) {
        await c.query('rollback');
        throw new Error(`Migration ${version} failed: ${(e as Error).message}`);
      }
    }
    const cur = await c.query('select max(version) as v from schema_migration');
    return { applied, current: cur.rows[0]?.v ?? '' };
  } finally {
    try { await c.query('select pg_advisory_unlock($1)', [LOCK_KEY]); } catch { /* connection closing */ }
    c.release();
  }
}
