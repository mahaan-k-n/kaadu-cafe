import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { signPlace } from '../src/qr.ts';
import { forecast, rushScore } from '../src/rush.ts';

let h: Harness; let owner: string, chef: string, waiter: string, cashier: string;
before(async () => {
  h = await start(); owner = await h.login('owner', '482916');
  for (const [handle, role, pin] of [['chef', 'kitchen', '615243'], ['asha', 'waiter', '739402'], ['bala', 'billing', '358019']] as const)
    assert.equal((await h.req('POST', '/api/staff', { cookie: owner, body: { handle, name: handle, role, pin } })).status, 201);
  chef = await h.login('chef', '615243'); waiter = await h.login('asha', '739402'); cashier = await h.login('bala', '358019');
});
after(async () => { await h.stop(); });

const code = (p: string) => signPlace(p, h.app.config.qrSecret);
let n = 0; const key = () => `grp-test-${Date.now()}-${++n}`;
const clear = async () => { await h.db.query("update orders set status='cancelled' where status in ('new','cooking','ready','served')"); await h.db.query("update bus set status='gone'"); };
const groupOrder = (group: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) =>
  h.req('POST', '/api/orders', { body: { t: code('GRP'), idem: key(), mode: 'dine', items: [{ id: 'gs1', qty: (group as any)?.headcount ?? 10 }], ...(group ? { group } : {}), ...extra } });
const ledger = async (vk: string) => (await h.db.query('select * from driver where vehicle_key = $1', [vk])).rows[0];

test('a bus order feeds the driver ledger: visits, people brought, free meals; retries do not double count', async () => {
  const idem = key();
  const body = { t: code('GRP'), idem, mode: 'dine', items: [{ id: 'gs1', qty: 38 }], group: { name: 'Sri Ganesh Travels', vehicle: 'ka09 4412', driver: 'Ramesh', headcount: 38 } };
  const a = await h.req('POST', '/api/orders', { body }), again = await h.req('POST', '/api/orders', { body });
  assert.deepEqual([a.status, again.status], [201, 200]);
  assert.deepEqual(a.body.order.group, { name: 'Sri Ganesh Travels', vehicle: 'KA09 4412', driver: 'Ramesh', headcount: 38, driverMeals: 2 });
  let d = await ledger('KA094412'); assert.deepEqual([d.visits, d.brought, d.free_meals, d.name, d.operator], [1, 38, 2, 'Ramesh', 'Sri Ganesh Travels']);
  await clear();
  assert.equal((await groupOrder({ name: 'Sri Ganesh Travels', vehicle: 'KA09-4412', driver: 'Ramesh K', headcount: 20 })).status, 201);   // same bus, written differently
  d = await ledger('KA094412'); assert.deepEqual([d.visits, d.brought, d.free_meals, d.name], [2, 58, 3, 'Ramesh K']);
  await clear();
  assert.equal((await groupOrder({ name: 'Tiny Tours', vehicle: 'KA01 1', headcount: 10 })).body.order.group.driverMeals, 0);   // under 15: no free meal
  assert.equal((await groupOrder({ name: 'Mid Tours', vehicle: 'KA01 2', headcount: 15 })).body.order.group.driverMeals, 1);
});

test('group details are validated and only allowed in the group area', async () => {
  await clear();
  for (const g of [{ name: '', headcount: 10 }, { name: 'x', headcount: 4 }, { name: 'x', headcount: 61 }, { name: 'x', headcount: 10.5 }, { name: 'x'.repeat(41), headcount: 10 }, { name: 'x', headcount: 10, vehicle: 'K'.repeat(15) }, { name: 'x', headcount: 10, driver: 'd'.repeat(31) }, 'bus'])
    assert.equal((await groupOrder(g as any)).status, 400, JSON.stringify(g));
  const atTable = await h.req('POST', '/api/orders', { body: { t: code('T01'), idem: key(), mode: 'dine', items: [{ id: 'idli', qty: 1 }], group: { name: 'x', headcount: 10 } } });
  assert.equal(atTable.status, 400);
  assert.equal((await h.db.query('select count(*)::int n from driver')).rows[0].n, 3);
});

test('bus engine: announce, see when to start cooking, send once, arrive, cancel', async () => {
  await clear();
  assert.equal((await h.req('POST', '/api/staff/buses', { body: { name: 'x', headcount: 20, etaMin: 10 } })).status, 401);
  assert.equal((await h.req('POST', '/api/staff/buses', { cookie: chef, body: { name: 'x', headcount: 20, etaMin: 10 } })).status, 403);
  for (const b of [{ name: '', headcount: 20, etaMin: 10 }, { name: 'x', headcount: 4, etaMin: 10 }, { name: 'x', headcount: 20, etaMin: 0 }, { name: 'x', headcount: 20, etaMin: 121 }, { name: 'x', headcount: 20, etaMin: 10, setId: 'nope' }])
    assert.equal((await h.req('POST', '/api/staff/buses', { cookie: waiter, body: b })).status, 400, JSON.stringify(b));
  const add = await h.req('POST', '/api/staff/buses', { cookie: waiter, body: { name: 'Sri Ganesh Travels', vehicle: 'KA09 4412', driver: 'Ramesh', headcount: 38, setId: 'gs1', etaMin: 10 } });
  assert.equal(add.status, 201, add.raw);
  const bus = add.body.buses[0]; assert.equal(add.body.id, bus.id);
  assert.deepEqual([bus.status, bus.mins, bus.sent, bus.late, bus.amount], ['expected', 10, false, false, 38 * 14000]);
  assert.ok(bus.lead >= 8 && bus.startIn === bus.mins - bus.lead); assert.equal(bus.due, bus.mins <= bus.lead + 5);
  assert.ok(bus.due);                                                          // 10 minutes out for a 38-person batch: time to start
  const al = await h.req('GET', '/api/staff/floor', { cookie: chef });
  assert.ok(al.body.alerts.some((a: any) => a.kind === 'bus' && a.message.includes('KA09 4412')));
  const sends = await Promise.all([1, 2, 3].map(() => h.req('POST', `/api/staff/buses/${bus.id}/send`, { cookie: waiter })));
  assert.ok(sends.every((r) => r.status === 200), sends.map((r) => r.raw).join());
  assert.equal((await h.db.query("select count(*)::int n from orders where kind='group' and status='new' and note='Bus pre-order'")).rows[0].n, 1);
  const after = (await h.req('GET', '/api/staff/buses', { cookie: chef })).body.buses[0];
  assert.equal(after.sent, true); assert.equal(after.due, false); assert.equal(after.order.status, 'new');
  assert.equal((await ledger('KA094412')).visits, 3);                              // the bus order counted as the third visit
  const arr = await h.req('POST', `/api/staff/buses/${bus.id}/arrive`, { cookie: waiter });
  assert.equal(arr.body.buses[0].status, 'arrived'); assert.ok(arr.body.buses[0].arrivedAt);
  assert.equal((await h.req('POST', `/api/staff/buses/${bus.id}/arrive`, { cookie: waiter })).status, 200);
  assert.equal((await h.db.query("select count(*)::int n from orders where note='Bus pre-order'")).rows[0].n, 1);       // arriving did not send twice
  assert.equal((await h.req('POST', `/api/staff/buses/${bus.id}/cancel`, { cookie: waiter })).body.buses.length, 0);
  assert.equal((await h.req('POST', '/api/staff/buses/not-a-uuid/send', { cookie: waiter })).status, 404);
  assert.equal((await h.req('POST', '/api/staff/buses/00000000-0000-0000-0000-000000000000/send', { cookie: waiter })).status, 404);
});

test('arriving sends the order automatically; a bus with no set cannot be sent; old buses drop off', async () => {
  await clear();
  const mk = async (b: Record<string, unknown>) => (await h.req('POST', '/api/staff/buses', { cookie: waiter, body: { name: 'T', headcount: 12, etaMin: 30, ...b } })).body.id as string;
  const withSet = await mk({ setId: 'gs2' }), noSet = await mk({});
  await h.req('POST', `/api/staff/buses/${withSet}/arrive`, { cookie: waiter });
  assert.equal((await h.db.query('select order_id is not null s from bus where id=$1', [withSet])).rows[0].s, true);
  assert.equal((await h.req('POST', `/api/staff/buses/${noSet}/send`, { cookie: waiter })).body.error.code, 'no_set');
  assert.equal((await h.req('POST', `/api/staff/buses/${noSet}/arrive`, { cookie: waiter })).status, 200);
  await h.db.query("update bus set eta_at = now() - interval '46 minutes', status='expected' where id=$1", [noSet]);
  assert.ok(!(await h.req('GET', '/api/staff/buses', { cookie: waiter })).body.buses.some((b: any) => b.id === noSet));      // expected but 45+ minutes late: gone
  await h.db.query("update bus set arrived_at = now() - interval '91 minutes' where id=$1", [withSet]);
  assert.equal((await h.req('GET', '/api/staff/buses', { cookie: waiter })).body.buses.length, 0);
});

test('guests see a heads-up with no names or vehicle numbers', async () => {
  await clear();
  assert.deepEqual((await h.req('GET', '/api/bus-notice')).body, { notice: null });
  await h.req('POST', '/api/staff/buses', { cookie: waiter, body: { name: 'Secret Tours', vehicle: 'KA99 0001', driver: 'Hidden', headcount: 38, setId: 'gs1', etaMin: 12 } });
  const r = await h.req('GET', '/api/bus-notice');
  assert.deepEqual(r.body.notice, { state: 'soon', mins: 12, people: 40 });
  assert.ok(!/Secret|KA99|Hidden/.test(r.raw));
  await h.req('POST', '/api/staff/buses', { cookie: waiter, body: { name: 'Far Tours', headcount: 30, etaMin: 90 } });
  assert.equal((await h.req('GET', '/api/bus-notice')).body.notice.mins, 12);              // a bus 90 minutes away is not announced
});

test('driver ledger is for billing and the owner only', async () => {
  assert.equal((await h.req('GET', '/api/staff/drivers')).status, 401);
  assert.equal((await h.req('GET', '/api/staff/drivers', { cookie: waiter })).status, 403);
  const r = await h.req('GET', '/api/staff/drivers', { cookie: cashier });
  assert.equal(r.status, 200); const d = r.body.drivers.find((x: any) => x.vehicle === 'KA09 4412');
  assert.deepEqual([d.visits, d.brought, d.freeMeals, d.operator], [3, 96, 5, 'Sri Ganesh Travels']);
});

test('rush score: formula cases', () => {
  const z = { q: 0, used: 0, tables: 8, bays: 0, nBays: 6, waiting: 0, soonPeople: 0 };
  assert.deepEqual(rushScore(z), { score: 0, level: 'quiet', projected: 0, projectedLevel: 'quiet' });
  assert.equal(rushScore({ ...z, q: 15, used: 8, bays: 6, waiting: 1 }).score, 100);
  assert.deepEqual([rushScore({ ...z, q: 7.5, used: 4, bays: 3 }).score, rushScore({ ...z, q: 7.5, used: 4, bays: 3 }).level], [50, 'busy']);   // 30 + 14 + 6
  assert.equal(rushScore({ ...z, waiting: 1 }).score, 8);
  assert.equal(rushScore({ ...z, q: 10 }).level, 'steady'); assert.equal(rushScore({ ...z, q: 15 }).level, 'busy'); assert.equal(rushScore({ ...z, q: 15, used: 6 }).level, 'slammed');
  assert.equal(rushScore({ ...z, q: 15, used: 8, bays: 6 }).level, 'slammed');
  const p = rushScore({ ...z, q: 3, soonQ: 15, soonPeople: 40 });
  assert.deepEqual([p.score, p.projected, p.projectedLevel], [12, 80, 'slammed']);                     // 60 + 20 for a full bus on the way
  assert.equal(rushScore({ ...z, q: 15, soonQ: 0, soonPeople: 0 }).projected, 60);                      // projection never drops below the present
});

test('forecast matches the prototype for every weekday and closing time', () => {
  const src = fs.readFileSync(new URL('../../app/core.js', import.meta.url), 'utf8');
  const store: Record<string, string> = {}; const win: any = { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } } };
  win.window = win; win.addEventListener = () => {}; win.BroadcastChannel = class { postMessage() {} addEventListener() {} };
  vm.runInNewContext(src, { ...win, document: {}, location: { search: '' }, console, Date, Math, JSON, setTimeout, setInterval: () => 0, clearInterval() {} });
  for (const ban of [19, 20, 21, 22]) { win.KC.setting('banStart', ban); for (let d = 0; d < 7; d++) assert.equal(JSON.stringify(forecast(d, ban)), JSON.stringify(win.KC.forecast(d)), `ban ${ban} day ${d}`); }
});

test('rush meter endpoints: public is trimmed, staff is full, and load raises the score', async () => {
  await clear();
  const quiet = (await h.req('GET', '/api/staff/rush', { cookie: chef })).body;
  assert.equal(quiet.level, 'quiet'); assert.equal(quiet.tables, 8); assert.equal(quiet.bays, 6);
  for (const p of ['T01', 'T02', 'T03', 'T04', 'P1', 'P2']) for (let i = 0; i < 2; i++) await h.req('POST', '/api/orders', { body: { t: code(p), idem: key(), mode: 'dine', items: [{ id: 'vbiryani', qty: 3 }, { id: 'masala', qty: 2 }] } });
  const busy = (await h.req('GET', '/api/staff/rush', { cookie: chef })).body;
  assert.ok(busy.score > quiet.score + 25, JSON.stringify(busy)); assert.equal(busy.tablesUsed, 4); assert.equal(busy.baysUsed, 2); assert.ok(busy.wait > quiet.wait);
  const pub = await h.req('GET', '/api/rush');
  assert.deepEqual(Object.keys(pub.body).sort(), ['backlog', 'level', 'score', 'wait']);
  assert.equal((await h.req('GET', '/api/staff/rush')).status, 401);
  const f = await h.req('GET', '/api/staff/forecast?day=6', { cookie: cashier });
  assert.equal(f.status, 200); assert.equal(f.body.hours.length, 16); assert.equal(f.body.basis, 'model');
  assert.equal((await h.req('GET', '/api/staff/forecast?day=9', { cookie: cashier })).status, 400);
  assert.equal((await h.req('GET', '/api/staff/forecast', { cookie: waiter })).status, 403);
});
