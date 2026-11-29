// Runs the whole system on this machine with a throwaway embedded Postgres: no Docker, no setup.
//   npm run demo            then open http://localhost:8780/
// Data lives in a temp folder and disappears when you stop it. For real use, run the Docker image against a real database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { loadConfig } from '../src/config.ts';
import { createPool } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { buildApp } from '../src/app.ts';
import { ensureOwner, seedMenu } from '../src/seed.ts';

const port = Number(process.env.PORT ?? 8780);
const pgPort = Number(process.env.PGPORT ?? 54329);
const dir = path.join(os.tmpdir(), 'kaadu-demo-pg-' + process.pid);
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'kaadu', password: 'kaadu', port: pgPort, persistent: false, onLog: () => {}, onError: () => {} });
await pg.initialise(); await pg.start(); await pg.createDatabase('kaadu');
const config = { ...loadConfig({ NODE_ENV: 'development', DATABASE_URL: `postgres://kaadu:kaadu@localhost:${pgPort}/kaadu`, PORT: String(port), LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn', GUEST_ORDERS_PER_MINUTE: '1000', LOGIN_PER_MINUTE: '1000', PUBLIC_PER_MINUTE: '100000' }) };
const db = createPool(config.databaseUrl);
await migrate(db); await seedMenu(db); await ensureOwner(db, 'owner', 'Dhanya', '482916');
const app = await buildApp(db, config);
await app.listen({ port, host: '127.0.0.1' });
console.log(`Kaadu demo on http://localhost:${port}/   (owner / PIN 482916)`);
const stop = async () => { await app.close(); await db.end(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', () => void stop()); process.on('SIGTERM', () => void stop());
