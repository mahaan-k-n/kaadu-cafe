import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { signPlace } from '../src/qr.ts';

let h: Harness; let owner: string;
before(async () => { h = await start(); owner = await h.login('owner', '482916'); });
after(async () => { await h.stop(); });

const code = (p: string) => signPlace(p, h.app.config.qrSecret);
let n = 0; const idem = () => `sec-${Date.now()}-${++n}`;

test('every staff, audit and auth-protected route refuses a caller who is not logged in', async () => {
  const guarded = h.app.routeList.filter((r) => r.url.startsWith('/api/staff') || r.url.startsWith('/api/audit') || ['/api/auth/logout', '/api/auth/me', '/api/auth/change-pin'].includes(r.url));
  assert.ok(guarded.length >= 40, `expected the full staff surface, found ${guarded.length}`);
  for (const r of guarded) {
    const url = r.url.replace(/:[a-z]+/gi, '00000000-0000-0000-0000-000000000000');
    const res = await h.req(r.method, url, { body: r.method === 'GET' ? undefined : {} });
    assert.equal(res.status, 401, `${r.method} ${r.url} answered ${res.status} without a login`);
  }
});

test('a login that is allowed for one role is refused for the others (owner-only routes)', async () => {
  const mk = await h.req('POST', '/api/staff', { cookie: owner, body: { handle: 'sec-waiter', name: 'Test Waiter', role: 'waiter', pin: '739152' } });
  assert.equal(mk.status, 201);
  const waiter = await h.login('sec-waiter', '739152');
  for (const [m, u] of [['GET', '/api/staff'], ['GET', '/api/audit'], ['GET', '/api/staff/qr'], ['PATCH', '/api/staff/settings'], ['GET', '/api/staff/report']] as const) {
    const r = await h.req(m, u, { cookie: waiter, body: m === 'GET' ? undefined : {} });
    assert.equal(r.status, 403, `${m} ${u} should be forbidden for a waiter, got ${r.status}`);
  }
});

test('security headers on every response, no-store behind the login', async () => {
  const pub = await h.app.inject({ method: 'GET', url: '/api/menu' });
  assert.equal(pub.headers['x-content-type-options'], 'nosniff');
  assert.equal(pub.headers['x-frame-options'], 'DENY');
  assert.equal(pub.headers['referrer-policy'], 'no-referrer');
  const staff = await h.app.inject({ method: 'GET', url: '/api/staff/kitchen', headers: { cookie: owner } });
  assert.equal(staff.statusCode, 200);
  assert.equal(staff.headers['cache-control'], 'no-store');
  const me = await h.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: owner } });
  assert.equal(me.headers['cache-control'], 'no-store');
});

test('a write that comes from another website is refused even with a valid cookie', async () => {
  const r = await h.req('POST', '/api/staff/orders/00000000-0000-0000-0000-000000000000/ack', { cookie: owner, headers: { origin: 'https://evil.example', host: 'cafe.example' } });
  assert.equal(r.status, 403); assert.equal(r.body.error.code, 'bad_origin');
});

test('ten phones ordering at one table at once: exactly the table cap gets through', async () => {
  await h.db.query("update orders set status='cancelled' where status in ('new','cooking','ready')");
  const results = await Promise.all(Array.from({ length: 10 }, () => h.req('POST', '/api/orders', { body: { t: code('T01'), idem: idem(), mode: 'dine', items: [{ id: 'coffee', qty: 1 }] } })));
  const ok = results.filter((r) => r.status === 201 || r.status === 200).length;
  const refused = results.filter((r) => r.status === 429 && r.body.error.code === 'too_many_open').length;
  assert.equal(ok, 3, 'table cap is 3 open orders');
  assert.equal(refused, 7);
  await h.db.query("update orders set status='cancelled' where status in ('new','cooking','ready')");
});

test('the public read endpoints are limited per address', async () => {
  const cfg = h.app.config; const was = cfg.publicPerMinute;
  cfg.publicPerMinute = 5;
  try {
    const codes: number[] = [];
    for (let i = 0; i < 40; i++) codes.push((await h.req('GET', '/api/menu')).status);
    assert.ok(codes.includes(429), 'expected the limiter to trip');
    const staff = await h.req('GET', '/api/staff/kitchen', { cookie: owner });
    assert.equal(staff.status, 200, 'staff screens are not counted against the public limit');
  } finally { cfg.publicPerMinute = was; }
});

test('the staff live feed ends when the login is revoked', async () => {
  const cookie = await h.login('owner', '482916');
  const fast = h.app.config; const before = fast.streamCheckMs; fast.streamCheckMs = 200;
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (h.app.server.address() as { port: number }).port;
  const seen: string[] = [];
  const done = new Promise<void>((resolve, reject) => {
    const rq = http.get({ host: '127.0.0.1', port, path: '/api/staff/stream', headers: { cookie } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (d: string) => { seen.push(d); });
      res.on('end', () => resolve());
      res.on('error', reject);
    });
    rq.on('error', reject);
    setTimeout(() => reject(new Error('stream did not end after logout')), 4000).unref();
  });
  await new Promise((r) => setTimeout(r, 300));
  const out = await h.req('POST', '/api/auth/logout', { cookie });
  assert.equal(out.status, 200);
  await done;
  assert.ok(seen.join('').includes('event: hello'));
  assert.ok(seen.join('').includes('event: bye'));
  fast.streamCheckMs = before;
});
