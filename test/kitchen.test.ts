import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { signPlace } from '../src/qr.ts';
import { ALERT, stateOf } from '../src/floor.ts';

let h: Harness; let owner: string, chef: string, waiter: string, cashier: string;
before(async () => {
  h = await start(); owner = await h.login('owner', '482916');
  for (const [handle, role, pin] of [['chef', 'kitchen', '615243'], ['asha', 'waiter', '739402'], ['bala', 'billing', '358019']] as const)
    assert.equal((await h.req('POST', '/api/staff', { cookie: owner, body: { handle, name: handle, role, pin } })).status, 201);
  chef = await h.login('chef', '615243'); waiter = await h.login('asha', '739402'); cashier = await h.login('bala', '358019');
});
after(async () => { await h.stop(); });

const code = (p: string) => signPlace(p, h.app.config.qrSecret);
let n = 0;
const clear = () => h.db.query("update orders set status='cancelled' where status in ('new','cooking','ready','served')").then(() => h.db.query('update call set done_at = now() where done_at is null')).then(() => h.db.query('delete from place_state'));
const order = async (place: string, items = [{ id: 'idli', qty: 1 }], extra: Record<string, unknown> = {}) => {
  const r = await h.req('POST', '/api/orders', { body: { t: code(place), idem: `kitchen-test-${Date.now()}-${++n}`, mode: 'dine', items, ...extra } });
  assert.equal(r.status, 201, r.raw); return r.body.order as { id: string; token: number };
};
const adv = (id: string, cookie: string, from?: string) => h.req('POST', `/api/staff/orders/${id}/advance`, { cookie, body: from ? { from } : {} });

test('one tap at a time: new, cooking, ready, served, with the right people and timestamps', async () => {
  await clear();
  const o = await order('T01');
  assert.equal((await adv(o.id, waiter)).status, 403);                // counter staff do not start the cooking
  let r = await adv(o.id, chef, 'new'); assert.equal(r.status, 200); assert.equal(r.body.order.status, 'cooking'); assert.ok(r.body.order.cookAt && r.body.order.ackAt);
  assert.equal((await h.req('GET', `/api/orders/${o.id}`)).body.order.status, 'cooking');   // the guest's phone sees it
  r = await adv(o.id, chef, 'cooking'); assert.equal(r.body.order.status, 'ready'); assert.ok(r.body.order.readyAt); assert.equal(r.body.order.etaMin, 0);
  assert.equal((await adv(o.id, cashier)).status, 200);                  // any staff member can hand a ready order over
  const row = (await h.db.query('select status, cook_at, ready_at, served_at from orders where id=$1', [o.id])).rows[0];
  assert.equal(row.status, 'served'); assert.ok(row.cook_at <= row.ready_at && row.ready_at <= row.served_at);
  const again = await adv(o.id, owner); assert.equal(again.status, 409); assert.equal(again.body.error.code, 'final');
});

test('a stale screen cannot skip a stage; two simultaneous taps move it once', async () => {
  await clear();
  const o = await order('T02');
  const rs = await Promise.all([adv(o.id, chef, 'new'), adv(o.id, owner, 'new'), adv(o.id, chef, 'new')]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(rs.find((r) => r.status === 409)!.body.error.code, 'stale');
  assert.equal((await h.db.query('select status from orders where id=$1', [o.id])).rows[0].status, 'cooking');
  assert.equal((await adv(o.id, chef, 'new')).status, 409);
  assert.equal((await h.req('POST', '/api/staff/orders/not-a-uuid/advance', { cookie: chef })).status, 404);
  assert.equal((await adv('00000000-0000-0000-0000-000000000000', chef)).status, 404);
});

test('kitchen board lists open orders by stage, oldest first, and needs a login', async () => {
  await clear();
  const a = await order('T01'), b = await order('T02'), c = await order('T03');
  await adv(a.id, chef); await adv(a.id, chef); await adv(b.id, chef);
  const r = await h.req('GET', '/api/staff/kitchen', { cookie: chef });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.columns.new.map((o: any) => o.id), r.body.columns.cooking.map((o: any) => o.id), r.body.columns.ready.map((o: any) => o.id)], [[c.id], [b.id], [a.id]]);
  assert.equal((await h.req('GET', '/api/staff/kitchen')).status, 401);
  await adv(a.id, waiter);
  assert.equal((await h.req('GET', '/api/staff/kitchen', { cookie: chef })).body.orders.length, 2);   // served orders leave the board
});

test('acknowledging, and moving a bay order to the table the guest chose', async () => {
  await clear();
  const o = await order('P1', [{ id: 'idli', qty: 1 }], { car: 'KA09 1111' });
  assert.equal((await h.req('POST', `/api/staff/orders/${o.id}/ack`, { cookie: waiter })).status, 200);
  assert.ok((await h.db.query('select ack_at from orders where id=$1', [o.id])).rows[0].ack_at);
  assert.equal((await h.req('POST', `/api/staff/orders/${o.id}/assign`, { cookie: chef, body: { place: 'T04' } })).status, 403);
  assert.equal((await h.req('POST', `/api/staff/orders/${o.id}/assign`, { cookie: waiter, body: { place: 'P2' } })).status, 400);   // only a table
  assert.equal((await h.req('POST', `/api/staff/orders/${o.id}/assign`, { cookie: waiter, body: { place: 'NOPE' } })).status, 400);
  const r = await h.req('POST', `/api/staff/orders/${o.id}/assign`, { cookie: waiter, body: { place: 'T04' } });
  assert.equal(r.status, 200); assert.equal(r.body.order.assignedPlace, 'T04');
  const f = await h.req('GET', '/api/staff/floor', { cookie: waiter });
  assert.equal(f.body.places.find((p: any) => p.id === 'T04').orders.length, 1);
  assert.equal(f.body.places.find((p: any) => p.id === 'P1').orders.length, 0);
});

test('cancelling needs billing or owner and a reason, returns stock and leaves a record', async () => {
  await clear();
  const before = (await h.db.query("select stock from pack_stock where item_id='pickle'")).rows[0].stock;
  const o = await order('T05', [{ id: 'pickle', qty: 3 }, { id: 'idli', qty: 1 }]);
  assert.equal((await h.db.query("select stock from pack_stock where item_id='pickle'")).rows[0].stock, before - 3);
  assert.equal((await h.req('POST', `/api/staff/orders/${o.id}/cancel`, { cookie: waiter, body: { reason: 'guest left' } })).status, 403);
  assert.equal((await h.req('POST', `/api/staff/orders/${o.id}/cancel`, { cookie: cashier, body: {} })).status, 400);
  const r = await h.req('POST', `/api/staff/orders/${o.id}/cancel`, { cookie: cashier, body: { reason: 'guest left' } });
  assert.equal(r.status, 200); assert.equal(r.body.order.status, 'cancelled');
  assert.equal((await h.db.query("select stock from pack_stock where item_id='pickle'")).rows[0].stock, before);
  assert.equal((await h.db.query("select count(*)::int n from audit_log where action='order.cancel' and entity_id=$1", [o.id])).rows[0].n, 1);
  assert.equal((await h.req('POST', `/api/staff/orders/${o.id}/cancel`, { cookie: owner, body: { reason: 'again' } })).status, 409);
});

test('call buttons: one open call per kind, shown to staff, cleared when answered or when food is served', async () => {
  await clear();
  const t = code('T06');
  const c1 = await h.req('POST', '/api/calls', { body: { t, kind: 'water' } }), c2 = await h.req('POST', '/api/calls', { body: { t, kind: 'water' } });
  assert.deepEqual([c1.body.already, c2.body.already], [false, true]);
  await h.req('POST', '/api/calls', { body: { t, kind: 'bill' } });
  assert.equal((await h.req('POST', '/api/calls', { body: { t, kind: 'karaoke' } })).status, 400);
  assert.equal((await h.req('POST', '/api/calls', { body: { t: 'T06.AAAAAAAAAAAAAAAAAAAAAA', kind: 'water' } })).status, 403);
  assert.deepEqual((await h.req('GET', `/api/place?t=${encodeURIComponent(t)}`)).body.openCalls.sort(), ['bill', 'water']);
  let f = await h.req('GET', '/api/staff/floor', { cookie: waiter });
  assert.deepEqual(f.body.places.find((p: any) => p.id === 'T06').calls.sort(), ['bill', 'water']);
  assert.equal((await h.req('POST', '/api/staff/calls/answer', { cookie: waiter, body: { place: 'T06', kind: 'water' } })).body.answered, 1);
  assert.equal((await h.req('POST', '/api/calls', { body: { t, kind: 'water' } })).body.already, false);   // can ask again once answered
  // serving the order closes what the table was waiting on
  const o = await order('T06'); await adv(o.id, chef); await adv(o.id, chef); await adv(o.id, waiter);
  assert.equal((await h.db.query("select count(*)::int n from call where place_id='T06' and done_at is null")).rows[0].n, 0);
  assert.equal((await h.req('POST', '/api/staff/calls/answer', { body: { place: 'T06' } })).status, 401);
});

test('floor states follow the table through its evening, and alerts appear on time', async () => {
  await clear();
  const state = async (id: string) => (await h.req('GET', '/api/staff/floor', { cookie: waiter })).body.places.find((p: any) => p.id === id).state;
  assert.equal(await state('T07'), 'free');
  await h.req('POST', '/api/scan', { body: { t: code('T07') } });
  assert.equal(await state('T07'), 'browsing');
  const o = await order('T07'); assert.equal(await state('T07'), 'ordered');
  await h.db.query("update orders set created_at = now() - interval '4 minutes' where id=$1", [o.id]);
  assert.equal(await state('T07'), 'waiting');
  let f = (await h.req('GET', '/api/staff/floor', { cookie: waiter })).body;
  assert.ok(f.alerts.some((a: any) => a.kind === 'unacked' && a.place === 'T07' && a.mins >= 4));
  await h.req('POST', `/api/staff/orders/${o.id}/ack`, { cookie: waiter });
  assert.equal(await state('T07'), 'ordered');                              // acknowledged: no longer shouting
  await adv(o.id, chef); await adv(o.id, chef);
  await h.db.query("update orders set ready_at = now() - interval '4 minutes' where id=$1", [o.id]);
  f = (await h.req('GET', '/api/staff/floor', { cookie: waiter })).body;
  assert.ok(f.alerts.some((a: any) => a.kind === 'unserved' && a.message.includes(`#${o.token}`)));
  await adv(o.id, waiter); assert.equal(await state('T07'), 'dining');
  await h.db.query("insert into place_state (place_id, clearing_at) values ('T07', now() - interval '5 minutes') on conflict (place_id) do update set clearing_at = excluded.clearing_at");
  await h.db.query("update orders set status='cancelled' where id=$1", [o.id]);
  assert.equal(await state('T07'), 'clearing');
  assert.ok((await h.req('GET', '/api/staff/floor', { cookie: waiter })).body.alerts.some((a: any) => a.kind === 'clearing'));
  await h.req('POST', '/api/staff/places/T07/cleared', { cookie: waiter });
  assert.equal(await state('T07'), 'free');
});

test('place state rules in isolation', () => {
  const now = 10_000_000, min = 60_000;
  const o = (status: string, ageMin: number, extra = {}) => ({ id: 'x', token: 1, status, createdAt: now - ageMin * min, readyAt: null, servedAt: null, ackAt: null, ...extra });
  const none = { scanAt: null, clearingAt: null };
  assert.equal(stateOf([o('new', 1)], [], none, now).state, 'ordered');
  assert.equal(stateOf([o('new', ALERT.unacked)], [], none, now).state, 'waiting');
  assert.equal(stateOf([o('cooking', 30)], [], none, now).state, 'ordered');            // cooking for long is not the waiter's alarm
  assert.equal(stateOf([o('cooking', 1)], [{ kind: 'water', at: now - 3 * min }], none, now).state, 'waiting');
  assert.equal(stateOf([o('served', 5, { servedAt: now - 2 * min })], [], none, now).state, 'dining');
  assert.equal(stateOf([], [], { scanAt: now - 11 * min, clearingAt: null }, now).state, 'free');
  assert.equal(stateOf([], [], { scanAt: now - 2 * min, clearingAt: null }, now).state, 'browsing');
  assert.equal(stateOf([], [], { scanAt: now, clearingAt: now - min }, now).state, 'clearing');
});

test('staff live feed: login required, and a change reaches the screen quickly', async () => {
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (h.app.server.address() as { port: number }).port;
  assert.equal((await h.req('GET', '/api/staff/stream')).status, 401);
  await clear();
  const seen: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no change event: ' + seen.join('|'))), 5000);
    const req = http.get({ host: '127.0.0.1', port, path: '/api/staff/stream', headers: { cookie: chef } }, (res) => {
      assert.equal(res.statusCode, 200);
      res.on('data', (d) => { const t = String(d); seen.push(t); if (t.includes('event: change') && t.includes('orders')) { clearTimeout(timer); req.destroy(); resolve(); } });
    });
    req.on('error', () => {});
    setTimeout(() => { void order('T08'); }, 300);
  });
  assert.ok(seen.join('').includes('event: hello'));
});
