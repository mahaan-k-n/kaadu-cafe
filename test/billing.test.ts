import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { signPlace } from '../src/qr.ts';
import { calcBill } from '../src/money.ts';

let h: Harness; let owner: string, chef: string, waiter: string, cashier: string;
before(async () => {
  h = await start(); owner = await h.login('owner', '482916');
  for (const [handle, role, pin] of [['chef', 'kitchen', '615243'], ['asha', 'waiter', '739402'], ['bala', 'billing', '358019']] as const)
    assert.equal((await h.req('POST', '/api/staff', { cookie: owner, body: { handle, name: handle, role, pin } })).status, 201);
  chef = await h.login('chef', '615243'); waiter = await h.login('asha', '739402'); cashier = await h.login('bala', '358019');
});
after(async () => { await h.stop(); });

const code = (p: string) => signPlace(p, h.app.config.qrSecret);
let n = 0; const key = () => `bill-test-${Date.now()}-${++n}`;
const adv = (id: string, cookie: string) => h.req('POST', `/api/staff/orders/${id}/advance`, { cookie });
/** A guest orders and the order is cooked and served, ready to bill. */
async function served(place: string, items = [{ id: 'idli', qty: 2 }], extra: Record<string, unknown> = {}) {
  const r = await h.req('POST', '/api/orders', { body: { t: code(place), idem: key(), mode: 'dine', items, ...extra } });
  assert.equal(r.status, 201, r.raw);
  const id = r.body.order.id as string;
  for (const who of [chef, chef, waiter]) assert.equal((await adv(id, who)).status, 200);
  return { id, token: r.body.order.token as number };
}
const settleReq = (body: Record<string, unknown>, cookie = cashier) => h.req('POST', '/api/staff/bills', { cookie, body: { idem: key(), ...body } });

// The prototype's own bill maths is the reference.
function loadPrototype() {
  const src = fs.readFileSync(new URL('../../app/core.js', import.meta.url), 'utf8');
  const store: Record<string, string> = {}; const win: any = { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } } };
  win.window = win; win.addEventListener = () => {}; win.BroadcastChannel = class { postMessage() {} addEventListener() {} };
  vm.runInNewContext(src, { ...win, document: {}, location: { search: '' }, console, Date, Math, JSON, setTimeout, setInterval: () => 0, clearInterval() {} });
  return win.KC;
}

test('bill maths matches the prototype for 2,000 random bills, inclusive and exclusive GST', () => {
  const KC = loadPrototype(); let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let i = 0; i < 2000; i++) {
    const rate = [0, 5, 12, 18][Math.floor(rnd() * 4)]!, mode = rnd() < 0.5 ? 'incl' : 'excl';
    KC.setting('gstRate', rate); KC.setting('gstMode', mode);
    const items = Array.from({ length: 1 + Math.floor(rnd() * 4) }, (_, k) => ({ id: 'x' + k, name: 'x', price: 10 + Math.floor(rnd() * 400), qty: 1 + Math.floor(rnd() * 6) }));
    const disc = rnd() < 0.5 ? null : rnd() < 0.5 ? { type: 'pct', value: Math.floor(rnd() * 101) } : { type: 'amt', value: Math.floor(rnd() * 600) };
    const p = KC.calcBill(KC.db(), items, disc);
    const m = calcBill(items.map((x) => ({ unit: x.price * 100, qty: x.qty })), disc as any, rate, mode as 'incl' | 'excl');
    const same = (a: number, b: number, what: string) => assert.ok(Math.abs(a / 100 - b) < 0.0151, `${what}: ${a / 100} vs ${b} for ${JSON.stringify({ items, disc, rate, mode })}`);
    same(m.sub, p.sub, 'sub'); same(m.discount, p.discount, 'discount'); same(m.total, p.total, 'total'); same(m.gst, p.gst, 'gst'); same(m.base, p.base, 'base'); same(m.roundOff, p.roundOff, 'roundOff');
    assert.equal(m.total % 100, 0); assert.equal(m.cgst + m.sgst, m.gst);
  }
});

test('settling a table: one invoice, GST split, orders paid, table needs clearing', async () => {
  const a = await served('T01'), b = await served('T01', [{ id: 'idli', qty: 1 }, { id: 'coffee', qty: 1 }]);
  const pre = await h.req('GET', '/api/staff/bills/preview?place=T01', { cookie: cashier });
  assert.equal(pre.status, 200); assert.deepEqual(pre.body.orders, [a.token, b.token]); assert.equal(pre.body.total, 16000 + 8000 + 5000);
  assert.deepEqual(pre.body.items.map((i: any) => [i.id, i.qty]), [['idli', 3], ['coffee', 1]]);        // lines merged across orders
  const r = await settleReq({ place: 'T01', mode: 'upi', ref: 'UPI123' });
  assert.equal(r.status, 201, r.raw);
  const bill = r.body.bill;
  assert.match(bill.no, /^KC-\d{4}$/); assert.equal(bill.total, 29000); assert.equal(bill.gstMode, 'incl'); assert.equal(bill.rate, 5);
  assert.equal(bill.base + bill.gst, 29000); assert.equal(bill.cgst + bill.sgst, bill.gst); assert.equal(bill.base, Math.round(29000 / 1.05));
  assert.deepEqual(bill.payments.map((p: any) => [p.mode, p.amount, p.ref]), [['upi', 29000, 'UPI123']]);
  assert.equal((await h.db.query("select count(*)::int n from orders where bill_no=$1 and status='paid' and paid_at is not null", [bill.no])).rows[0].n, 2);
  const f = await h.req('GET', '/api/staff/floor', { cookie: waiter });
  assert.equal(f.body.places.find((p: any) => p.id === 'T01').state, 'clearing');
  assert.equal((await settleReq({ place: 'T01', mode: 'cash' })).body.error.code, 'nothing_to_bill');
});

test('retrying the same bill returns it; a different table with that reference is refused', async () => {
  await served('T02');
  const idem = key();
  const a = await h.req('POST', '/api/staff/bills', { cookie: cashier, body: { idem, place: 'T02', mode: 'cash' } });
  const b = await h.req('POST', '/api/staff/bills', { cookie: cashier, body: { idem, place: 'T02', mode: 'cash' } });
  assert.deepEqual([a.status, b.status, b.body.replayed], [201, 200, true]); assert.equal(a.body.bill.no, b.body.bill.no);
  assert.equal((await h.req('POST', '/api/staff/bills', { cookie: cashier, body: { idem, place: 'T03', mode: 'cash' } })).status, 409);
});

test('payments must add up; a failed attempt leaves orders unpaid and burns no invoice number', async () => {
  await served('T03');
  const last = async () => (await h.db.query('select last_no from invoice_counter')).rows[0].last_no;
  const before = await last();
  const bad = await settleReq({ place: 'T03', payments: [{ mode: 'cash', amount: 100 }] });
  assert.equal(bad.status, 409); assert.equal(bad.body.error.code, 'amount_mismatch'); assert.equal(bad.body.error.total, 16000);
  assert.equal(await last(), before);
  assert.equal((await h.db.query("select count(*)::int n from orders where place_id='T03' and status='served' and bill_no is null")).rows[0].n, 1);
  for (const payments of [[], [{ mode: 'bitcoin', amount: 16000 }], [{ mode: 'cash', amount: -5 }], [{ mode: 'cash', amount: 1.5 }], [{ mode: 'upi', amount: 16000, tendered: 20000 }], [{ mode: 'cash', amount: 16000, tendered: 100 }]])
    assert.equal((await settleReq({ place: 'T03', payments })).status, payments.length === 0 ? 409 : 400, JSON.stringify(payments));
  assert.equal((await settleReq({ place: 'T03' })).status, 400);                               // how was it paid?
  assert.equal((await settleReq({ place: 'T03', mode: 'cash' }, waiter)).status, 201);          // waiters may take payment
});

test('split payment with cash change', async () => {
  await served('T04');
  const r = await settleReq({ place: 'T04', payments: [{ mode: 'upi', amount: 10000, ref: 'A1' }, { mode: 'cash', amount: 6000, tendered: 10000 }] });
  assert.equal(r.status, 201, r.raw); assert.equal(r.body.bill.payments.length, 2); assert.equal(r.body.bill.changeDue, 4000);
});

test('discounts: not for waiters, a reason is required, billing is capped, owner is not', async () => {
  const idemOf = async (place: string) => { await served(place); };
  await idemOf('T05');
  assert.equal((await settleReq({ place: 'T05', mode: 'cash', discount: { type: 'pct', value: 10 }, reason: 'regular' }, waiter)).status, 403);
  assert.equal((await settleReq({ place: 'T05', mode: 'cash', discount: { type: 'pct', value: 10 } })).body.error.code, 'reason_required');
  assert.equal((await settleReq({ place: 'T05', mode: 'cash', discount: { type: 'pct', value: 30 }, reason: 'angry guest' })).body.error.code, 'discount_too_high');
  assert.equal((await settleReq({ place: 'T05', mode: 'cash', discount: { type: 'amt', value: 100 }, reason: 'too much' })).status, 403);      // Rs 100 off Rs 160 is 62%
  for (const d of [{ type: 'pct', value: 101 }, { type: 'pct', value: -1 }, { type: 'free', value: 5 }, { type: 'amt', value: 'x' }]) assert.equal((await settleReq({ place: 'T05', mode: 'cash', discount: d, reason: 'test' })).status, 400, JSON.stringify(d));
  const ok = await settleReq({ place: 'T05', mode: 'cash', discount: { type: 'pct', value: 10 }, reason: 'regular guest' });
  assert.equal(ok.status, 201, ok.raw); assert.equal(ok.body.bill.discount, 1600); assert.equal(ok.body.bill.total, 14400); assert.equal(ok.body.bill.discountReason, 'regular guest');
  const a = (await h.db.query("select detail from audit_log where action='bill.create' and entity_id=$1", [ok.body.bill.no])).rows[0].detail;
  assert.equal(a.discount, 1600);
  await served('T06');
  const big = await settleReq({ place: 'T06', mode: 'cash', discount: { type: 'pct', value: 100 }, reason: 'owner treat' }, owner);
  assert.equal(big.status, 201, big.raw); assert.equal(big.body.bill.total, 0); assert.deepEqual(big.body.bill.payments, []);   // a free meal still gets an invoice
});

test('two cashiers settling the same table at once: one bill, the other told there is nothing left', async () => {
  await served('T07');
  const rs = await Promise.all([settleReq({ place: 'T07', mode: 'cash' }), settleReq({ place: 'T07', mode: 'upi' }, owner), settleReq({ place: 'T07', mode: 'cash' }, waiter)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
  assert.equal((await h.db.query("select count(*)::int n from orders where place_id='T07' and status='paid'")).rows[0].n, 1);
});

test('invoice numbers are consecutive with no gaps, even when many tables are billed at once and some bills fail', async () => {
  const places = ['T08', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'GRP'];
  for (const p of places) await served(p);
  const rs = await Promise.all([...places.map((p) => settleReq({ place: p, mode: 'cash' })), settleReq({ place: 'T08', mode: 'cash' }), settleReq({ place: 'P1', payments: [{ mode: 'cash', amount: 1 }] })]);
  assert.equal(rs.filter((r) => r.status === 201).length, places.length);
  const nos = (await h.db.query("select substr(no,4)::int n from bill order by n")).rows.map((r) => r.n);
  assert.deepEqual(nos, Array.from({ length: nos.length }, (_, i) => i + 1));
});

test('anything still cooking at the table stays unpaid and is listed as pending', async () => {
  await served('T01');
  const o = await h.req('POST', '/api/orders', { body: { t: code('T01'), idem: key(), mode: 'dine', items: [{ id: 'coffee', qty: 1 }] } });
  const pre = await h.req('GET', '/api/staff/bills/preview?place=T01', { cookie: cashier });
  assert.deepEqual(pre.body.pending, [{ token: o.body.order.token, status: 'new' }]);
  assert.equal((await settleReq({ place: 'T01', mode: 'cash' })).status, 201);
  assert.equal((await h.db.query('select status from orders where id=$1', [o.body.order.id])).rows[0].status, 'new');
});

test('counter sale: order and payment recorded together, cooked, handed over and finished', async () => {
  const body = { idem: key(), items: [{ id: 'idli', qty: 1 }, { id: 'coffee', qty: 2 }], mode: 'cash', phone: '9876543210' };
  const r = await h.req('POST', '/api/staff/counter-sale', { cookie: cashier, body });
  assert.equal(r.status, 201, r.raw); assert.equal(r.body.bill.total, 18000); assert.deepEqual(r.body.bill.kinds, ['counter']);
  const id = r.body.orderId;
  const again = await h.req('POST', '/api/staff/counter-sale', { cookie: cashier, body });
  assert.deepEqual([again.status, again.body.replayed, again.body.bill.no], [200, true, r.body.bill.no]);
  assert.equal((await h.db.query("select count(*)::int n from orders where idem_key=$1", [body.idem])).rows[0].n, 1);
  assert.equal((await h.db.query('select status, kind, mode from orders where id=$1', [id])).rows[0].status, 'new');
  await adv(id, chef); await adv(id, chef);
  const done = await adv(id, waiter);
  assert.equal(done.body.order.status, 'paid');                                   // prepaid: handing it over finishes it
  assert.equal((await h.db.query('select paid_at is not null p from orders where id=$1', [id])).rows[0].p, true);
});

test('a failed counter sale creates nothing: no order, no token, no stock taken', async () => {
  const tok = async () => (await h.db.query('select max(token)::int t from orders')).rows[0].t;
  const t0 = await tok(); const chips = (await h.db.query("select stock from pack_stock where item_id='chips'")).rows[0].stock;
  const r = await h.req('POST', '/api/staff/counter-sale', { cookie: cashier, body: { idem: key(), items: [{ id: 'chips', qty: 2 }], payments: [{ mode: 'cash', amount: 5 }] } });
  assert.equal(r.status, 409);
  assert.equal(await tok(), t0); assert.equal((await h.db.query("select stock from pack_stock where item_id='chips'")).rows[0].stock, chips);
  assert.equal((await h.req('POST', '/api/staff/counter-sale', { cookie: chef, body: { idem: key(), items: [{ id: 'idli', qty: 1 }], mode: 'cash' } })).status, 403);
});

test('bills, bill lines and payments can never be changed or deleted', async () => {
  const no = (await h.db.query('select no from bill limit 1')).rows[0].no;
  for (const sql of ["update bill set total_paise = 0 where no = $1", "delete from bill where no = $1", "update bill_item set qty = 99 where bill_no = $1", "delete from bill_item where bill_no = $1", "update payment set amount_paise = 1 where bill_no = $1", "delete from payment where bill_no = $1"])
    await assert.rejects(h.db.query(sql, [no]), /cannot be changed or deleted/, sql);
  await assert.rejects(h.db.query("update orders set status = 'paid' where id = (select id from orders where status = 'new' limit 1)"), /illegal order status change|violates check constraint/);
});

test('a bill keeps the GST and prices it was made with; later changes apply to new bills only', async () => {
  const first = (await h.db.query('select no, total_paise, gst_paise from bill order by issued_at limit 1')).rows[0];
  await h.db.query("update setting set value = '12'::jsonb where key = 'gstRate'"); await h.db.query("update setting set value = '\"excl\"'::jsonb where key = 'gstMode'");
  await served('T04', [{ id: 'idli', qty: 1 }]);
  const r = await settleReq({ place: 'T04', mode: 'cash' });
  assert.equal(r.status, 201, r.raw); assert.equal(r.body.bill.gstMode, 'excl'); assert.equal(r.body.bill.rate, 12); assert.equal(r.body.bill.gst, 960); assert.equal(r.body.bill.roundOff, 40); assert.equal(r.body.bill.total, 9000);
  const again = (await h.db.query('select total_paise, gst_paise from bill where no=$1', [first.no])).rows[0];
  assert.deepEqual(again, { total_paise: first.total_paise, gst_paise: first.gst_paise });
  await h.db.query("update setting set value = '5'::jsonb where key = 'gstRate'"); await h.db.query("update setting set value = '\"incl\"'::jsonb where key = 'gstMode'");
});

test('step back after a mis-tap works until the order is billed; other backward moves stay blocked', async () => {
  const r = await h.req('POST', '/api/orders', { body: { t: code('T05'), idem: key(), mode: 'dine', items: [{ id: 'idli', qty: 1 }] } });
  const id = r.body.order.id;
  await adv(id, chef);
  assert.equal((await h.req('POST', `/api/staff/orders/${id}/back`, { cookie: chef })).status, 200);
  const row = (await h.db.query('select status, cook_at from orders where id=$1', [id])).rows[0]; assert.deepEqual([row.status, row.cook_at], ['new', null]);
  assert.equal((await h.req('POST', `/api/staff/orders/${id}/back`, { cookie: chef })).body.error.code, 'cannot_step_back');   // already at the start
  const s = await served('T06'); await settleReq({ place: 'T06', mode: 'cash' });
  assert.equal((await h.req('POST', `/api/staff/orders/${s.id}/back`, { cookie: owner })).status, 409);                    // billed: locked
  await assert.rejects(h.db.query("update orders set status = 'new' where id = $1", [id + '']).then(() => h.db.query("update orders set status='cooking' where id=$1", [id])).then(() => h.db.query("update orders set status='new' where id=$1", [id])), /illegal order status change/);
});

test('guest receipt: only after billing, without phone or staff notes', async () => {
  const s = await served('T07', [{ id: 'idli', qty: 1 }], { phone: '9123456789' });
  assert.equal((await h.req('GET', `/api/orders/${s.id}/receipt`)).status, 404);
  await settleReq({ place: 'T07', mode: 'cash' });
  const r = await h.req('GET', `/api/orders/${s.id}/receipt`);
  assert.equal(r.status, 200); assert.equal(r.body.bill.total, 8000); assert.ok(!('phone' in r.body.bill)); assert.equal(r.body.bill.discountReason, null);
  assert.equal((await h.req('GET', '/api/orders/nope/receipt')).status, 404);
});

test('staff bill lookups and the day report match the till', async () => {
  assert.equal((await h.req('GET', '/api/staff/report')).status, 401);
  assert.equal((await h.req('GET', '/api/staff/report', { cookie: waiter })).status, 403);
  assert.equal((await h.req('GET', '/api/staff/bills', { cookie: waiter })).status, 403);
  const list = await h.req('GET', '/api/staff/bills', { cookie: cashier });
  const rep = await h.req('GET', '/api/staff/report', { cookie: owner });
  assert.equal(rep.status, 200);
  const sum = list.body.bills.reduce((s: number, b: any) => s + b.total, 0);
  assert.equal(rep.body.bills, list.body.bills.length); assert.equal(rep.body.sales, sum);
  assert.equal(rep.body.modes.cash + rep.body.modes.upi + rep.body.modes.card, sum);
  assert.equal(rep.body.gst, list.body.bills.reduce((s: number, b: any) => s + b.gst, 0));
  assert.equal(rep.body.discounts, list.body.bills.reduce((s: number, b: any) => s + b.discount, 0));
  assert.equal(rep.body.avgBill, Math.round(sum / rep.body.bills / 100) * 100);
  assert.ok(rep.body.top[0].qty >= rep.body.top[1].qty && rep.body.top.length <= 8);
  assert.ok(rep.body.kinds['Dine-in'] > 0 && rep.body.kinds['Counter sale'] >= 1);
  assert.ok(rep.body.avgWait >= 0); assert.equal(Object.values(rep.body.hours).reduce((s: number, x: any) => s + x.n, 0), rep.body.bills);
  const one = await h.req('GET', `/api/staff/bills/${list.body.bills[0].no}`, { cookie: waiter });
  assert.equal(one.status, 200); assert.equal((await h.req('GET', '/api/staff/bills/KC-9999', { cookie: waiter })).status, 404);
  const old = await h.req('GET', '/api/staff/report?day=2020-01-01', { cookie: owner }); assert.equal(old.body.bills, 0);
});
