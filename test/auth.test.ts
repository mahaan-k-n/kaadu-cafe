import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { pinProblem, verifyPin, hashPin } from '../src/auth.ts';

let h: Harness;
before(async () => { h = await start(); });
after(async () => { await h.stop(); });

const mk = (cookie: string, handle: string, role: string, pin = '583917') => h.req('POST', '/api/staff', { cookie, body: { handle, name: handle.toUpperCase(), role, pin } });

test('PIN rules and hashing', async () => {
  for (const p of ['123', '12345678901', 'abcd', '0000', '1234', '4321', '9876', '123456']) assert.ok(pinProblem(p), p);
  for (const p of ['482916', '7391', '5820']) assert.equal(pinProblem(p), null, p);
  const hsh = await hashPin('482916');
  assert.ok(!hsh.includes('482916') && hsh.startsWith('scrypt$'));
  assert.equal(await verifyPin('482916', hsh), true);
  assert.equal(await verifyPin('482917', hsh), false);
});

test('login: cookie is HttpOnly + SameSite=Strict, token is stored only as a hash, me works, logout revokes', async () => {
  const r = await h.req('POST', '/api/auth/login', { body: { handle: 'OWNER', pin: '482916' } });
  assert.equal(r.status, 200); assert.equal(r.body.user.role, 'owner');
  assert.match(r.cookie!, /HttpOnly/i); assert.match(r.cookie!, /SameSite=Strict/i);
  const cookie = r.cookie!.split(';')[0]!; const raw = cookie.split('=')[1]!;
  const rows = (await h.db.query('select token_hash from session')).rows;
  assert.ok(rows.length >= 1 && rows.every((x) => !x.token_hash.toString('utf8').includes(raw)));
  assert.equal((await h.req('GET', '/api/auth/me', { cookie })).body.user.handle, 'owner');
  assert.equal((await h.req('POST', '/api/auth/logout', { cookie })).status, 200);
  assert.equal((await h.req('GET', '/api/auth/me', { cookie })).status, 401, 'revoked session is dead');
});

test('wrong handle and wrong PIN look identical to the caller', async () => {
  const a = await h.req('POST', '/api/auth/login', { body: { handle: 'ghost', pin: '482916' } });
  const b = await h.req('POST', '/api/auth/login', { body: { handle: 'owner', pin: '111222' } });
  assert.equal(a.status, 401); assert.equal(b.status, 401);
  assert.deepEqual(a.body, b.body);
});

test('five wrong PINs lock the account even for the right PIN; the owner can reset it', async () => {
  const oc = await h.login('owner', '482916');
  assert.equal((await mk(oc, 'ravi', 'waiter')).status, 201);
  for (let i = 0; i < 5; i++) assert.equal((await h.req('POST', '/api/auth/login', { body: { handle: 'ravi', pin: '999000' } })).status, i < 5 ? 401 : 429);
  const locked = await h.req('POST', '/api/auth/login', { body: { handle: 'ravi', pin: '583917' } });
  assert.equal(locked.status, 429); assert.equal(locked.body.error.code, 'locked');
  const staff = (await h.req('GET', '/api/staff', { cookie: oc })).body.staff;
  const ravi = staff.find((s: any) => s.handle === 'ravi'); assert.equal(ravi.locked, true);
  assert.equal((await h.req('POST', `/api/staff/${ravi.id}/reset-pin`, { cookie: oc, body: { pin: '641208' } })).status, 200);
  assert.equal((await h.req('POST', '/api/auth/login', { body: { handle: 'ravi', pin: '641208' } })).status, 200);
});

test('sessions expire: idle, absolute, and when the user is deactivated', async () => {
  const oc = await h.login('owner', '482916');
  await mk(oc, 'meena', 'kitchen');
  const c = await h.login('meena', '583917');
  assert.equal((await h.req('GET', '/api/auth/me', { cookie: c })).status, 200);
  await h.db.query("update session set last_seen_at = now() - interval '9 hours' where user_id = (select id from staff_user where handle = 'meena')");
  assert.equal((await h.req('GET', '/api/auth/me', { cookie: c })).status, 401, 'idle for 9 hours');
  const c2 = await h.login('meena', '583917');
  await h.db.query("update session set expires_at = now() - interval '1 minute' where user_id = (select id from staff_user where handle = 'meena')");
  assert.equal((await h.req('GET', '/api/auth/me', { cookie: c2 })).status, 401, 'past the absolute limit');
  const c3 = await h.login('meena', '583917');
  const id = (await h.db.query("select id from staff_user where handle = 'meena'")).rows[0].id;
  assert.equal((await h.req('PATCH', `/api/staff/${id}`, { cookie: oc, body: { active: false } })).status, 200);
  assert.equal((await h.req('GET', '/api/auth/me', { cookie: c3 })).status, 401, 'deactivated user is out at once');
  assert.equal((await h.req('POST', '/api/auth/login', { body: { handle: 'meena', pin: '583917' } })).status, 401);
});

test('roles: unauthenticated 401, wrong role 403, owner 200', async () => {
  const oc = await h.login('owner', '482916');
  await mk(oc, 'suresh', 'billing');
  const sc = await h.login('suresh', '583917');
  assert.equal((await h.req('GET', '/api/staff')).status, 401);
  assert.equal((await h.req('GET', '/api/staff', { cookie: sc })).status, 403);
  assert.equal((await h.req('POST', '/api/staff', { cookie: sc, body: { handle: 'x1', name: 'x', role: 'owner', pin: '583917' } })).status, 403, 'a cashier cannot create an owner');
  assert.equal((await h.req('GET', '/api/audit', { cookie: sc })).status, 403);
  assert.equal((await h.req('GET', '/api/staff', { cookie: oc })).status, 200);
});

test('owner invariants: cannot lock yourself out, cannot remove the last owner, handles are unique', async () => {
  const oc = await h.login('owner', '482916');
  const me = (await h.req('GET', '/api/auth/me', { cookie: oc })).body.user.id;
  const r1 = await h.req('PATCH', `/api/staff/${me}`, { cookie: oc, body: { role: 'waiter' } });
  assert.equal(r1.status, 409); assert.equal(r1.body.error.code, 'self_lockout');
  assert.equal((await mk(oc, 'owner', 'waiter')).status, 409);
  assert.equal((await mk(oc, 'o2', 'owner')).status, 201);
  const o2 = (await h.req('GET', '/api/staff', { cookie: oc })).body.staff.find((s: any) => s.handle === 'o2');
  const c2 = await h.login('o2', '583917');
  // o2 tries to demote the original owner while still being a different owner: allowed. Then the original owner is the only one left? no: o2 is owner.
  assert.equal((await h.req('PATCH', `/api/staff/${me}`, { cookie: c2, body: { role: 'waiter' } })).status, 200);
  const r2 = await h.req('PATCH', `/api/staff/${o2.id}`, { cookie: c2, body: { active: false } });
  assert.equal(r2.status, 409);
});

test('CSRF: a write with a foreign Origin is refused, same-origin passes', async () => {
  const c = await h.login('o2', '583917');
  const bad = await h.req('POST', '/api/staff', { cookie: c, body: { handle: 'zz', name: 'z', role: 'waiter', pin: '583917' }, headers: { origin: 'https://evil.example', host: 'cafe.example' } });
  assert.equal(bad.status, 403); assert.equal(bad.body.error.code, 'bad_origin');
  const ok = await h.req('POST', '/api/staff', { cookie: c, body: { handle: 'zz', name: 'z', role: 'waiter', pin: '583917' }, headers: { origin: 'https://cafe.example', host: 'cafe.example' } });
  assert.equal(ok.status, 201);
});

test('input validation and error shape: no stack traces or SQL leak', async () => {
  const c = await h.login('o2', '583917');
  for (const body of [{}, { handle: 'a' }, { handle: 'ok1', name: '', role: 'waiter', pin: '583917' }, { handle: 'ok1', name: 'n', role: 'god', pin: '583917' }, { handle: 'ok1', name: 'n', role: 'waiter', pin: '1234' }, { handle: 'bad handle', name: 'n', role: 'waiter', pin: '583917' }]) {
    const r = await h.req('POST', '/api/staff', { cookie: c, body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok(r.body.error.code && !/at |select|insert|Error:/.test(r.raw), r.raw);
  }
  const bad = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: '{not json', headers: { 'content-type': 'application/json' } });
  assert.equal(bad.statusCode, 400);
});

test('audit trail records logins, failures and staff changes, and the owner can read it', async () => {
  const c = await h.login('o2', '583917');
  const r = await h.req('GET', '/api/audit?limit=500', { cookie: c });
  const actions = new Set(r.body.entries.map((e: any) => e.action));
  for (const a of ['login', 'login_failed', 'login_blocked', 'staff_created', 'staff_updated', 'pin_reset', 'logout']) assert.ok(actions.has(a), a);
  assert.ok(!JSON.stringify(r.body).includes('583917') && !JSON.stringify(r.body).includes('pin_hash'), 'no PINs in the audit log');
});

test('change-pin needs the current PIN, refuses weak PINs, and signs other devices out', async () => {
  const oc = await h.login('o2', '583917');
  const other = await h.login('o2', '583917');
  assert.equal((await h.req('POST', '/api/auth/change-pin', { cookie: oc, body: { current: '000000', next: '719204' } })).status, 401);
  assert.equal((await h.req('POST', '/api/auth/change-pin', { cookie: oc, body: { current: '583917', next: '1234' } })).status, 400);
  assert.equal((await h.req('POST', '/api/auth/change-pin', { cookie: oc, body: { current: '583917', next: '719204' } })).status, 200);
  assert.equal((await h.req('GET', '/api/auth/me', { cookie: other })).status, 401);
  assert.equal((await h.req('GET', '/api/auth/me', { cookie: oc })).status, 200);
  assert.equal((await h.req('POST', '/api/auth/login', { body: { handle: 'o2', pin: '583917' } })).status, 401);
});

test('login throttle: too many attempts from one address get 429', async () => {
  const t = await start({ seed: false });
  try {
    (t.app.config as { loginPerMinute: number }).loginPerMinute = 3;
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await t.req('POST', '/api/auth/login', { body: { handle: 'nobody', pin: '482916' } })).status);
    assert.deepEqual(codes, [401, 401, 401, 429, 429]);
  } finally { await t.stop(); }
});
