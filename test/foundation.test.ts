import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { migrate } from '../src/migrate.ts';
import { seedMenu, ensureOwner } from '../src/seed.ts';

let h: Harness;
before(async () => { h = await start(); });
after(async () => { await h.stop(); });

import fs from 'node:fs';
const LATEST = fs.readdirSync(new URL('../migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort().pop()!.replace('.sql', '');

test('migrations: idempotent, and an edited applied file is refused', async () => {
  const again = await migrate(h.db);
  assert.deepEqual(again.applied, []);
  assert.equal(again.current, LATEST);
  await h.db.query("update schema_migration set checksum = 'x' where version = '001_foundation'");
  await assert.rejects(() => migrate(h.db), /changed after it was applied/);
  const real = (await import('node:crypto')).createHash('sha256').update((await import('node:fs')).readFileSync(new URL('../migrations/001_foundation.sql', import.meta.url), 'utf8')).digest('hex');
  await h.db.query("update schema_migration set checksum = $1 where version = '001_foundation'", [real]);
});

test('seed: sample menu, places and defaults load once and reseeding keeps owner edits', async () => {
  const n = async (t: string) => (await h.db.query(`select count(*)::int as n from ${t}`)).rows[0].n;
  assert.equal(await n('menu_category'), 7);
  assert.equal(await n('menu_item'), 31);
  assert.equal(await n('group_set'), 3);
  assert.equal(await n('place'), 16);
  assert.equal(await n('builder_def'), 4);
  const masala = (await h.db.query("select price_paise, allergens, kn from (select price_paise, allergens, name_kn as kn from menu_item where id = 'masala') x")).rows[0];
  assert.equal(masala.price_paise, 11000);
  assert.deepEqual(masala.allergens, ['dairy']);
  await h.db.query("update menu_item set price_paise = 12500 where id = 'masala'");
  await seedMenu(h.db);
  assert.equal((await h.db.query("select price_paise from menu_item where id = 'masala'")).rows[0].price_paise, 12500);
  assert.equal(await ensureOwner(h.db, 'someone', 'X', '739204'), false, 'second owner is not created');
  const s = Object.fromEntries((await h.db.query('select key, value from setting')).rows.map((r) => [r.key, r.value]));
  assert.equal(s.gstRate, 5); assert.equal(s.gstMode, 'incl');
});

test('schema constraints reject bad rows', async () => {
  await assert.rejects(() => h.db.query("insert into menu_item (id, category_id, name, price_paise, prep_min, eat_min) values ('bad','si','X',-1,1,1)"), /check/);
  await assert.rejects(() => h.db.query("insert into menu_item (id, category_id, name, price_paise, prep_min, eat_min) values ('bad2','nope','X',1,1,1)"), /foreign key/);
  await assert.rejects(() => h.db.query("insert into place (id, kind, label) values ('Z','sofa','Z')"), /check/);
  await assert.rejects(() => h.db.query("insert into staff_user (handle, name, role, pin_hash) values ('Bad Handle','x','owner','h')"), /check/);
  await assert.rejects(() => h.db.query("insert into staff_user (handle, name, role, pin_hash) values ('ok','x','admin','h')"), /check/);
});

test('audit log is append-only', async () => {
  await h.db.query("insert into audit_log (action) values ('probe')");
  await assert.rejects(() => h.db.query("update audit_log set action = 'x'"), /append-only/);
  await assert.rejects(() => h.db.query('delete from audit_log'), /append-only/);
});

test('health reports ok with the migration version, and 404s are JSON', async () => {
  const r = await h.req('GET', '/health');
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.status, r.body.db, r.body.migration], ['ok', true, LATEST]);
  const nf = await h.req('GET', '/nope');
  assert.equal(nf.status, 404); assert.equal(nf.body.error.code, 'not_found');
});
