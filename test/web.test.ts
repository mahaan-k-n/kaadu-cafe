import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { signPlace } from '../src/qr.ts';

let h: Harness; let owner: string;
before(async () => { h = await start(); owner = await h.login('owner', '482916'); });
after(async () => { await h.stop(); });

const code = (p: string) => signPlace(p, h.app.config.qrSecret);
let n = 0; const idem = () => `web-${Date.now()}-${++n}`;

test('a signed QR link serves the guest page with its place injected and absolute script paths', async () => {
  const r = await h.app.inject({ method: 'GET', url: '/o/' + code('T02') });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /KC_REMOTE=\{"role":"guest","place":"T02"/);
  assert.match(r.body, /<script src="\/app\/core\.js">/);
  assert.match(String(r.headers['content-security-policy']), /default-src 'self'/);
});

test('a forged or edited QR code gets a 403 page, not the menu', async () => {
  const bad = code('T02').replace(/.$/, (c) => (c === 'a' ? 'b' : 'a'));
  assert.equal((await h.app.inject({ method: 'GET', url: '/o/' + bad })).statusCode, 403);
  assert.equal((await h.app.inject({ method: 'GET', url: '/o/T02.nothing' })).statusCode, 403);
});

test('staff pages are injected as staff, "/" goes to the launcher, path traversal finds nothing', async () => {
  assert.match((await h.app.inject({ method: 'GET', url: '/app/kitchen.html' })).body, /KC_REMOTE=\{"role":"staff"/);
  const root = await h.app.inject({ method: 'GET', url: '/' });
  assert.equal(root.statusCode, 302); assert.match(String(root.headers.location), /\/app\/index\.html$/);
  for (const u of ['/app/../package.json', '/app/%2e%2e/package.json', '/app/..%2fsrc%2fserver.ts', '/app/%00']) {
    const r = await h.app.inject({ method: 'GET', url: u });
    assert.ok(r.statusCode === 400 || r.statusCode === 404, `${u} answered ${r.statusCode}`);
    assert.doesNotMatch(r.body, /kaadu-backend|createServer/);
  }
});

test('the guest never sees a phone number; staff do; the guest gets the queue; rush carries the backlog', async () => {
  const a = await h.req('POST', '/api/orders', { body: { t: code('T05'), idem: idem(), mode: 'dine', phone: '9876543210', items: [{ id: 'idli', qty: 1 }] } });
  assert.equal(a.status, 201);
  const b = await h.req('POST', '/api/orders', { body: { t: code('T06'), idem: idem(), mode: 'dine', items: [{ id: 'idli', qty: 1 }] } });
  const guest = await h.req('GET', `/api/orders/${b.body.order.id}`);
  assert.equal(guest.status, 200);
  assert.doesNotMatch(guest.raw, /9876543210|"phone"/);
  assert.ok(guest.body.order.queue === null || Array.isArray(guest.body.order.queue.ahead));
  const mine = await h.req('GET', `/api/orders/${a.body.order.id}`);
  assert.doesNotMatch(mine.raw, /9876543210/);
  const staff = await h.req('GET', '/api/staff/orders', { cookie: owner });
  const found = (staff.body.orders as Array<{ id: string; phone?: string }>).find((o) => o.id === a.body.order.id);
  assert.equal(found?.phone, '9876543210');
  const rush = await h.req('GET', '/api/rush');
  assert.ok(rush.body.backlog && 'k' in rush.body.backlog && 'b' in rush.body.backlog);
});

test('customer list is for the front desk only', async () => {
  assert.equal((await h.req('GET', '/api/staff/customers')).status, 401);
  const ok = await h.req('GET', '/api/staff/customers', { cookie: owner });
  assert.equal(ok.status, 200);
});

test('a bill can be raised for one group order among several at the same place', async () => {
  const mk = () => h.req('POST', '/api/orders', { body: { t: code('GRP'), idem: idem(), mode: 'dine', items: [{ id: 'idli', qty: 10 }], group: { name: 'Test Tours', vehicle: 'KA01', driver: 'Ravi', headcount: 10 } } });
  const g1 = await mk(), g2 = await mk();
  assert.equal(g1.status, 201, g1.raw); assert.equal(g2.status, 201, g2.raw);
  for (const g of [g1, g2]) for (let i = 0; i < 3; i++) assert.equal((await h.req('POST', `/api/staff/orders/${g.body.order.id}/advance`, { cookie: owner })).status, 200);
  const pre = await h.req('GET', '/api/staff/bills/preview?place=GRP', { cookie: owner });
  assert.equal(pre.status, 200, pre.raw);
  assert.deepEqual(pre.body.orders, [g1.body.order.token, g2.body.order.token]);
  const pay = await h.req('POST', '/api/staff/bills', { cookie: owner, body: { idem: idem(), place: 'GRP', mode: 'cash', orderId: g1.body.order.id } });
  assert.equal(pay.status, 201, pay.raw);
  const left = await h.req('GET', '/api/staff/bills/preview?place=GRP', { cookie: owner });
  assert.deepEqual(left.body.orders, [g2.body.order.token]);
  assert.equal(pay.body.bill.total, pre.body.total / 2);
});
