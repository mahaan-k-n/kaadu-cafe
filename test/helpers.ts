import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { loadConfig } from '../src/config.ts';
import { createPool } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { buildApp } from '../src/app.ts';
import type { App } from '../src/app.ts';
import { ensureOwner, seedMenu } from '../src/seed.ts';

const freePort = () => new Promise<number>((res) => { const s = net.createServer(); s.listen(0, () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });

export type Harness = {
  app: App; db: Db; stop: () => Promise<void>;
  req: (method: string, url: string, opts?: { body?: unknown; cookie?: string; headers?: Record<string, string> }) => Promise<{ status: number; body: any; cookie: string | null; raw: string }>;
  login: (handle: string, pin: string) => Promise<string>;
};

export async function start(opts: { seed?: boolean } = {}): Promise<Harness> {
  const dir = path.join(os.tmpdir(), 'kaadu-pg-' + Math.random().toString(36).slice(2));   // not pre-created: initdb makes it, which also works when the tests run as root
  const port = await freePort();
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'kaadu', password: 'kaadu', port, persistent: false, onLog: () => {}, onError: () => {} });
  await pg.initialise(); await pg.start(); await pg.createDatabase('kaadu');
  const cfg = { ...loadConfig({ NODE_ENV: 'test', DATABASE_URL: `postgres://kaadu:kaadu@localhost:${port}/kaadu` }) };
  const db = createPool(cfg.databaseUrl);
  await migrate(db);
  if (opts.seed !== false) { await seedMenu(db); await ensureOwner(db, 'owner', 'Dhanya', '482916'); }
  const app = await buildApp(db, cfg);
  const req: Harness['req'] = async (method, url, o = {}) => {
    const r = await app.inject({ method: method as 'GET', url, payload: o.body as object | undefined, headers: { ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.headers ?? {}) } });
    const set = r.headers['set-cookie']; const sc = Array.isArray(set) ? set[0] : set;
    let body: unknown = null; try { body = r.json(); } catch { /* not json */ }
    return { status: r.statusCode, body, cookie: sc ? String(sc) : null, raw: r.body };
  };
  const login = async (handle: string, pin: string) => {
    const r = await req('POST', '/api/auth/login', { body: { handle, pin } });
    if (r.status !== 200 || !r.cookie) throw new Error('login failed in test: ' + r.raw);
    return r.cookie.split(';')[0]!;
  };
  return { app, db, req, login, stop: async () => { await app.close(); await db.end(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
