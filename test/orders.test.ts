import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { signPlace } from '../src/qr.ts';
import { announce } from '../src/events.ts';

let h: Harness; let owner: string;
before(async () => { h = await start(); owner = await h.login('owner', '482916'); });
after(async () => { await h.stop(); });

const code = (p: string) => signPlace(p, h.app.config.qrSecret);
// Orders stay open until served, and a table or group only holds so many at once: tests start from a quiet café.
const clear = () => h.db.query("update orders set status='cancelled' where status in ('new','cooking','ready')");
let n = 0; const idem = () => `test-order-${Date.now()}-${++n}`;
const order = (place: string, items: Array<{ id: string; qty: number }>, extra: Record<string, unknown> = {}) =>
  h.req('POST', '/api/orders', { body: { t: code(place), idem: idem(), mode: 'dine', items, ...extra } });

test('public menu: prices in paise, availability, builders, no staff data', async () => {
  const r = await h.req('GET', '/api/menu');
  assert.equal(r.status, 200);
  const idli = r.body.items.find((i: any) => i.id === 'idli');
  assert.equal(idli.pricePaise, 8000); assert.equal(idli.soldOut, false);
  assert.ok(r.body.items.length >= 28 && r.body.categories.length === 7 && r.body.sets.length === 3);
  assert.ok(r.body.builders.dosa && r.body.thali.base.length);
  const chips = r.body.items.find((i: any) => i.id === 'chips'); assert.equal(chips.stock, 24);
  assert.equal(r.body.settings.cafe, 'Kaadu Café');
  assert.ok(!('gstin' in r.body.settings));          // only what a guest needs
  assert.ok(!JSON.stringify(r.body).includes('pin_hash'));
});

test('place code: valid, forged, counter and missing all behave', async () => {
  assert.deepEqual((await h.req('GET', `/api/place?t=${encodeURIComponent(code('T01'))}`)).body.place, { id: 'T01', kind: 'table', label: (await h.db.query("select label from place where id='T01'")).rows[0].label });
  assert.equal((await h.req('GET', '/api/place?t=T01.AAAAAAAAAAAAAAAAAAAAAA')).status, 403);
  assert.equal((await h.req('GET', `/api/place?t=${encodeURIComponent(code('COUNTER'))}`)).status, 403);
  assert.equal((await h.req('GET', '/api/place')).status, 400);
});

test('quote prices a thali and a built dish on the server and flags what is unavailable', async () => {
  const t = code('T01');
  const r = await h.req('POST', '/api/quote', { body: { t, items: [{ id: 'thali_rice_sambar-rasam_none_none', qty: 2 }, { id: 'idli', qty: 1 }] } });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, (95 * 2 + 80) * 100);
  assert.ok(r.body.waitMin >= 4 && r.body.allAvailable);
  assert.equal(r.body.lines.find((l: any) => l.id.startsWith('thali_')).detail, 'Steamed rice · Sambar · Rasam');
  const bad = await h.req('POST', '/api/quote', { body: { t, items: [{ id: 'chips', qty: 99 }] } });
  assert.equal(bad.body.allAvailable, false); assert.equal(bad.body.lines[0].reason, 'out_of_stock');
});

test('a guest orders: server prices it, numbers it, and shows live status', async () => {
  const r = await order('T01', [{ id: 'idli', qty: 2 }, { id: 'coffee', qty: 2 }], { note: 'less spicy' });
  assert.equal(r.status, 201, r.raw);
  const o = r.body.order;
  assert.equal(o.status, 'new'); assert.equal(o.token, 1); assert.equal(o.place, 'T01'); assert.equal(o.kind, 'table');
  assert.equal(o.total, 2 * 8000 + 2 * 5000); assert.equal(o.items.length, 2); assert.equal(o.note, 'less spicy');
  assert.ok(o.etaMin >= 1); assert.equal(o.aheadOfYou, 0);
  const g = await h.req('GET', `/api/orders/${o.id}`);
  assert.equal(g.status, 200); assert.equal(g.body.order.token, 1);
  const second = await order('T02', [{ id: 'idli', qty: 1 }]);
  assert.equal(second.body.order.token, 2); assert.equal(second.body.order.aheadOfYou, 1);
  assert.ok(second.body.order.etaMin >= o.etaMin);
});

test('a client cannot set its own price: prices in the request are ignored', async () => {
  const r = await h.req('POST', '/api/orders', { body: { t: code('T03'), idem: idem(), mode: 'dine', items: [{ id: 'idli', qty: 1, price: 1, unitPaise: 1 }], total: 1, pricePaise: 1 } });
  assert.equal(r.status, 201); assert.equal(r.body.order.total, 8000);
});

test('prices are a snapshot: a later menu change does not rewrite an old order', async () => {
  const r = await order('T04', [{ id: 'idli', qty: 1 }]);
  await h.db.query("update menu_item set price_paise = 9900 where id = 'idli'");
  assert.equal((await h.req('GET', `/api/orders/${r.body.order.id}`)).body.order.total, 8000);
  assert.equal((await order('T05', [{ id: 'idli', qty: 1 }])).body.order.total, 9900);
  await h.db.query("update menu_item set price_paise = 8000 where id = 'idli'");
});

test('retrying with the same reference returns the same order and uses no new token', async () => {
  const body = { t: code('T06'), idem: 'retry-me-12345', mode: 'dine', items: [{ id: 'idli', qty: 1 }] };
  const a = await h.req('POST', '/api/orders', { body }), b = await h.req('POST', '/api/orders', { body });
  assert.equal(a.status, 201); assert.equal(b.status, 200); assert.equal(b.body.replayed, true);
  assert.equal(a.body.order.id, b.body.order.id);
  assert.equal((await h.db.query("select count(*)::int n from orders where idem_key='retry-me-12345'")).rows[0].n, 1);
  const next = await order('T07', [{ id: 'idli', qty: 1 }]);
  assert.equal(next.body.order.token, a.body.order.token + 1);
  const clash = await h.req('POST', '/api/orders', { body: { ...body, items: [{ id: 'idli', qty: 2 }] } });
  assert.equal(clash.status, 409); assert.equal(clash.body.error.code, 'idem_conflict');
});

test('twenty simultaneous identical retries create exactly one order', async () => {
  const body = { t: code('T08'), idem: 'double-tap-0001', mode: 'dine', items: [{ id: 'idli', qty: 1 }] };
  const rs = await Promise.all(Array.from({ length: 20 }, () => h.req('POST', '/api/orders', { body })));
  assert.ok(rs.every((r) => r.status === 200 || r.status === 201));
  assert.equal(new Set(rs.map((r) => r.body.order.id)).size, 1);
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
});

test('concurrent orders get unique, gap-free token numbers', async () => {
  await clear();
  const before = (await h.db.query('select coalesce(max(token),0)::int m from orders')).rows[0].m;
  const rs = await Promise.all(Array.from({ length: 15 }, () => order('GRP', [{ id: 'idli', qty: 1 }])));
  assert.ok(rs.every((r) => r.status === 201), rs.map((r) => r.raw).join());
  const toks = rs.map((r) => r.body.order.token).sort((a, b) => a - b);
  assert.deepEqual(toks, Array.from({ length: 15 }, (_, i) => before + 1 + i));
});

test('stock: packaged goods go down with orders, never below zero, even under a rush', async () => {
  await clear();
  const before = (await h.db.query("select stock from pack_stock where item_id='jackfruit'")).rows[0].stock;
  assert.equal(before, 8);
  const rs = await Promise.all(Array.from({ length: 12 }, () => order('GRP', [{ id: 'jackfruit', qty: 1 }])));
  const ok = rs.filter((r) => r.status === 201), no = rs.filter((r) => r.status === 409);
  assert.equal(ok.length, 8); assert.equal(no.length, 4);
  assert.equal(no[0]!.body.error.code, 'unavailable'); assert.equal(no[0]!.body.error.items[0].reason, 'out_of_stock');
  assert.equal((await h.db.query("select stock from pack_stock where item_id='jackfruit'")).rows[0].stock, 0);
  assert.equal(ok[0]!.body.order.status, 'ready');         // nothing to cook: ready at once
});

test('a refused order changes nothing: no token used, no stock taken', async () => {
  const tok = (await h.db.query("select last_token t from day_counter order by day desc limit 1")).rows[0].t;
  const chips = (await h.db.query("select stock from pack_stock where item_id='chips'")).rows[0].stock;
  const r = await order('T01', [{ id: 'chips', qty: 2 }, { id: 'jackfruit', qty: 1 }]);   // jackfruit is gone
  assert.equal(r.status, 409);
  assert.equal((await h.db.query("select stock from pack_stock where item_id='chips'")).rows[0].stock, chips);
  assert.equal((await h.db.query("select last_token t from day_counter order by day desc limit 1")).rows[0].t, tok);
});

test('sold-out dishes are refused with the list; back on the menu they order again', async () => {
  await clear();
  await h.db.query("update menu_item set sold_out = true where id = 'vada'");
  const r = await order('T02', [{ id: 'vada', qty: 1 }, { id: 'idli', qty: 1 }]);
  assert.equal(r.status, 409); assert.deepEqual(r.body.error.items, [{ id: 'vada', name: (await h.db.query("select name from menu_item where id='vada'")).rows[0].name, reason: 'sold_out' }]);
  await h.db.query("update menu_item set sold_out = false where id = 'vada'");
  assert.equal((await order('T02', [{ id: 'vada', qty: 1 }])).status, 201);
});

test('bad input is refused with a clear code and nothing is saved', async () => {
  const cnt = async () => (await h.db.query('select count(*)::int n from orders')).rows[0].n;
  const before = await cnt();
  const t = code('T05');
  const base = { t, idem: 'valid-key-0001', mode: 'dine', items: [{ id: 'idli', qty: 1 }] };
  const cases: Array<[string, Record<string, unknown>, number]> = [
    ['empty cart', { items: [] }, 400], ['no items', { items: undefined }, 400], ['zero qty', { items: [{ id: 'idli', qty: 0 }] }, 400], ['qty 100', { items: [{ id: 'idli', qty: 100 }] }, 400],
    ['fractional qty', { items: [{ id: 'idli', qty: 1.5 }] }, 400], ['string qty', { items: [{ id: 'idli', qty: '2' }] }, 400], ['unknown dish', { items: [{ id: 'unicorn', qty: 1 }] }, 400],
    ['26 lines', { items: Array.from({ length: 26 }, (_, i) => ({ id: `x${i}`, qty: 1 })) }, 400],
    ['bad phone', { phone: '12345' }, 400], ['long note', { note: 'x'.repeat(201) }, 400], ['car at a table', { car: 'KA09' }, 400], ['bad mode', { mode: 'drone' }, 400],
    ['negative budget', { budget: -5 }, 400], ['huge budget', { budget: 999 }, 400], ['short idem', { idem: 'abc' }, 400],
    ['forged code', { t: 'T05.AAAAAAAAAAAAAAAAAAAAAA' }, 403], ['no code', { t: undefined }, 400],
  ];
  for (const [name, patch, status] of cases) {
    const r = await h.req('POST', '/api/orders', { body: { ...base, ...patch } });
    assert.equal(r.status, status, `${name}: ${r.raw}`);
    assert.ok(r.body?.error?.code, name);
  }
  assert.equal((await h.req('POST', '/api/orders', { body: [] as unknown as object })).status, 400);
  assert.equal(await cnt(), before);
});

test('too many open orders at one table is refused', async () => {
  await clear();
  for (let i = 0; i < 3; i++) assert.equal((await order('T07', [{ id: 'idli', qty: 1 }])).status, 201);
  const r = await order('T07', [{ id: 'idli', qty: 1 }]);
  assert.ok([201, 429].includes(r.status));
  const open = (await h.db.query("select count(*)::int n from orders where place_id='T07' and status in ('new','cooking','ready')")).rows[0].n;
  assert.ok(open <= 3);
  assert.equal((await order('T07', [{ id: 'idli', qty: 1 }])).status, 429);
});

test('bay orders carry the car number; a closed café refuses orders politely', async () => {
  await clear();
  const r = await order('P1', [{ id: 'idli', qty: 1 }], { car: 'KA09 4412', mode: 'take' });
  assert.equal(r.status, 201); assert.equal(r.body.order.car, 'KA09 4412'); assert.equal(r.body.order.kind, 'bay'); assert.equal(r.body.order.mode, 'take');
  await h.db.query("insert into setting (key, value) values ('ordersOpen','false'::jsonb) on conflict (key) do update set value='false'::jsonb");
  const c = await order('P2', [{ id: 'idli', qty: 1 }]);
  assert.equal(c.status, 503); assert.equal(c.body.error.code, 'closed');
  await h.db.query("delete from setting where key='ordersOpen'");
});

test('group orders use the batch discount in their kitchen load', async () => {
  await clear();
  const r = await order('GRP', [{ id: 'gs1', qty: 30 }]);
  assert.equal(r.status, 201); assert.equal(r.body.order.kind, 'group');
  const w = (await h.db.query('select work_k::float k from orders where id=$1', [r.body.order.id])).rows[0].k;
  assert.ok(Math.abs(w - 5 * (1 + 0.12 * 29)) < 0.5, String(w));
});

test('the database only lets an order move forward', async () => {
  const r = await order('T03', [{ id: 'idli', qty: 1 }]); const id = r.body.order.id;
  await h.db.query("update orders set status='cooking', cook_at=now() where id=$1", [id]);
  await h.db.query("update orders set status='ready', ready_at=now() where id=$1", [id]);
  await assert.rejects(h.db.query("update orders set status='new' where id=$1", [id]), /illegal order status change/);
  await assert.rejects(h.db.query("update orders set status='cooking' where id=$1", [id]), /illegal order status change/);
  await h.db.query("update orders set status='served', served_at=now() where id=$1", [id]);
});

test('order ids are not guessable and other ids are not leaked', async () => {
  assert.equal((await h.req('GET', '/api/orders/1')).status, 404);
  assert.equal((await h.req('GET', '/api/orders/00000000-0000-0000-0000-000000000000')).status, 404);
  assert.equal((await h.req('GET', "/api/orders/'; drop table orders;--")).status, 404);
  assert.equal((await h.req('GET', '/api/orders')).status, 404);        // there is no public list
});

test('staff: orders need a login; the QR sheet is owner-only; a waiter can key in an order', async () => {
  assert.equal((await h.req('GET', '/api/staff/orders')).status, 401);
  assert.equal((await h.req('GET', '/api/staff/qr')).status, 401);
  const list = await h.req('GET', '/api/staff/orders', { cookie: owner });
  assert.equal(list.status, 200); assert.ok(list.body.orders.length > 10); assert.match(list.body.day, /^\d{4}-\d{2}-\d{2}$/);
  const qr = await h.req('GET', '/api/staff/qr', { cookie: owner });
  assert.equal(qr.body.places.length, 15);   // 8 tables, 6 bays and the group area; the counter has no code
  assert.ok(qr.body.places.every((p: any) => p.token.startsWith(p.id + '.')));
  const w = await h.req('POST', '/api/staff', { cookie: owner, body: { handle: 'asha', name: 'Asha', role: 'waiter', pin: '739402' } });
  assert.equal(w.status, 201, w.raw);
  const waiter = await h.login('asha', '739402');
  assert.equal((await h.req('GET', '/api/staff/qr', { cookie: waiter })).status, 403);
  const keyed = await h.req('POST', '/api/staff/orders', { cookie: waiter, body: { place: 'T08', idem: 'waiter-key-0001', items: [{ id: 'idli', qty: 1 }] } });
  assert.equal(keyed.status, 201, keyed.raw);
  const row = (await h.db.query('select source, created_by from orders where id=$1', [keyed.body.order.id])).rows[0];
  assert.equal(row.source, 'staff'); assert.ok(row.created_by);
  assert.ok((await h.db.query("select 1 from audit_log where action='order.create' and entity_id=$1", [keyed.body.order.id])).rowCount === 1);
  const counter = await h.req('POST', '/api/staff/orders', { cookie: waiter, body: { place: 'COUNTER', idem: 'waiter-key-0002', items: [{ id: 'idli', qty: 1 }] } });
  assert.equal(counter.status, 201);          // staff may use the counter; guests may not
});

test('live status stream pushes a change within moments', async () => {
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (h.app.server.address() as { port: number }).port;
  const r = await order('T08', [{ id: 'idli', qty: 1 }]); const id = r.body.order.id;
  const events: string[] = [];
  const got = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no push received: ' + events.join('|'))), 5000);
    const req = http.get({ host: '127.0.0.1', port, path: `/api/orders/${id}/stream` }, (res) => {
      assert.equal(res.statusCode, 200); assert.match(String(res.headers['content-type']), /text\/event-stream/);
      let buf = '';
      res.on('data', (d) => { buf += d; for (const m of buf.split('\n\n')) { const line = m.split('\n').find((l) => l.startsWith('data: ')); if (line && !events.includes(line)) { events.push(line); if (JSON.parse(line.slice(6)).status === 'cooking') { clearTimeout(timer); req.destroy(); resolve(); } } } });
    });
    req.on('error', () => { /* destroyed on purpose */ });
    setTimeout(async () => { await h.db.query("update orders set status='cooking', cook_at=now() where id=$1", [id]); announce('orders'); }, 300);
  });
  await got;
  assert.ok(events.length >= 2 && JSON.parse(events[0]!.slice(6)).status === 'new');
});
