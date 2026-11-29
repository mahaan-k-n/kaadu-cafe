import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.ts';
import type { Harness } from './helpers.ts';
import { signPlace } from '../src/qr.ts';

let h: Harness; let owner: string, chef: string, waiter: string, cashier: string;
before(async () => {
  h = await start(); owner = await h.login('owner', '482916');
  for (const [handle, role, pin] of [['chef', 'kitchen', '615243'], ['asha', 'waiter', '739402'], ['bala', 'billing', '358019']] as const)
    assert.equal((await h.req('POST', '/api/staff', { cookie: owner, body: { handle, name: handle, role, pin } })).status, 201);
  chef = await h.login('chef', '615243'); waiter = await h.login('asha', '739402'); cashier = await h.login('bala', '358019');
});
after(async () => { await h.stop(); });

const code = (p: string) => signPlace(p, h.app.config.qrSecret);
let n = 0; const key = () => `ext-test-${Date.now()}-${++n}`;
const adv = (id: string, cookie: string) => h.req('POST', `/api/staff/orders/${id}/advance`, { cookie });
async function placed(place: string, items = [{ id: 'idli', qty: 1 }], extra: Record<string, unknown> = {}) {
  const r = await h.req('POST', '/api/orders', { body: { t: code(place), idem: key(), mode: 'dine', items, ...extra } });
  assert.equal(r.status, 201, r.raw); return r.body.order.id as string;
}
async function served(place: string, items?: Array<{ id: string; qty: number }>, extra: Record<string, unknown> = {}) {
  const id = await placed(place, items, extra); for (const who of [chef, chef, waiter]) assert.equal((await adv(id, who)).status, 200); return id;
}
const pay = (place: string) => h.req('POST', '/api/staff/bills', { cookie: cashier, body: { idem: key(), place, mode: 'cash' } });
const visits = async (phone: string) => (await h.db.query('select visits from customer where phone=$1', [phone])).rows[0]?.visits ?? 0;

test('reward stamps: one per paid visit, the fifth earns a free coffee, redeemed once', async () => {
  const phone = '9876501234';
  for (let i = 1; i <= 5; i++) {
    const id = await served('T01', [{ id: 'idli', qty: 1 }], { phone }); assert.equal((await pay('T01')).status, 201);
    const rw = (await h.req('GET', `/api/orders/${id}/reward`)).body.reward;
    assert.deepEqual([rw.visits, rw.thisVisit, rw.earnedNow], [i, i, i === 5], `visit ${i}`);
    assert.equal(rw.available, i === 5 ? 1 : 0); assert.equal(rw.toNext, i === 5 ? 5 : 5 - i);
  }
  assert.equal(await visits(phone), 5);
  assert.equal((await h.req('GET', `/api/staff/rewards?phone=${phone}`, { cookie: waiter })).body.reward.available, 1);
  const rs = await Promise.all([1, 2, 3].map((i) => h.req('POST', '/api/staff/rewards/redeem', { cookie: i === 1 ? waiter : cashier, body: { phone } })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409]);                                     // three tills, one reward
  assert.equal((await h.req('GET', `/api/staff/rewards?phone=${phone}`, { cookie: waiter })).body.reward.available, 0);
  const a = (await h.db.query("select entity_id from audit_log where action='reward.redeem'")).rows;
  assert.equal(a.length, 1); assert.ok(!a[0].entity_id.includes('876501'));                              // the number is masked in the log
});

test('three rounds billed together are one visit; group orders and bad numbers earn nothing', async () => {
  const phone = '9123400001';
  await served('T02', [{ id: 'idli', qty: 1 }], { phone }); await served('T02', [{ id: 'coffee', qty: 1 }], { phone }); await served('T02', [{ id: 'vada', qty: 1 }], { phone });
  await pay('T02'); assert.equal(await visits(phone), 1);
  const g = await h.req('POST', '/api/orders', { body: { t: code('GRP'), idem: key(), mode: 'dine', items: [{ id: 'gs1', qty: 10 }], phone: '9123400002', group: { name: 'T', headcount: 10 } } });
  for (const who of [chef, chef, waiter]) await adv(g.body.order.id, who); await pay('GRP');
  assert.equal(await visits('9123400002'), 0);
  assert.equal((await h.req('POST', '/api/orders', { body: { t: code('T03'), idem: key(), items: [{ id: 'idli', qty: 1 }], phone: '1234567890' } })).status, 400);
  assert.equal((await h.req('GET', '/api/staff/rewards?phone=12345', { cookie: waiter })).status, 400);
  const noPhone = await served('T03'); await pay('T03');
  assert.equal((await h.req('GET', `/api/orders/${noPhone}/reward`)).body.reward, null);
  assert.equal((await h.req('GET', '/api/orders/nope/reward')).status, 404);
  assert.equal((await h.req('POST', '/api/staff/rewards/redeem', { cookie: waiter, body: { phone: '9123400001' } })).body.error.code, 'no_reward');
});

test('a counter sale earns its stamp when it is handed over', async () => {
  const phone = '9988776655';
  const r = await h.req('POST', '/api/staff/counter-sale', { cookie: cashier, body: { idem: key(), items: [{ id: 'coffee', qty: 1 }], mode: 'upi', phone } });
  assert.equal(r.status, 201, r.raw); assert.equal(await visits(phone), 0);
  for (const who of [chef, chef, waiter]) await adv(r.body.orderId, who);
  assert.equal(await visits(phone), 1);
});

test('reviews: after service only, once per order, 4-5 stars invited to Google, lower stays private', async () => {
  const early = await placed('T04');
  assert.equal((await h.req('POST', `/api/orders/${early}/review`, { body: { stars: 5 } })).body.error.code, 'too_early');
  await h.req('PATCH', '/api/staff/settings', { cookie: owner, body: { googleReviewUrl: 'https://g.page/r/kaadu/review' } });
  const a = await served('T05'), b = await served('T06');
  const five = await h.req('POST', `/api/orders/${a}/review`, { body: { stars: 5, text: 'Lovely filter coffee' } });
  assert.equal(five.status, 201); assert.deepEqual([five.body.route, five.body.googleUrl], ['google', 'https://g.page/r/kaadu/review']);
  const two = await h.req('POST', `/api/orders/${b}/review`, { body: { stars: 2, text: 'Slow' } });
  assert.deepEqual([two.status, two.body.route, 'googleUrl' in two.body], [201, 'private', false]);
  const again = await h.req('POST', `/api/orders/${a}/review`, { body: { stars: 1, text: 'changed my mind' } });
  assert.deepEqual([again.status, again.body.already, again.body.stars, again.body.route], [200, true, 5, 'google']);      // the first review stands
  for (const bad of [{ stars: 0 }, { stars: 6 }, { stars: 'five' }, {}, { stars: 4, text: 'x'.repeat(401) }, { stars: 4, text: 5 }]) assert.equal((await h.req('POST', `/api/orders/${a}/review`, { body: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await h.req('POST', '/api/orders/nope/review', { body: { stars: 5 } })).status, 404);
  assert.equal((await h.req('GET', '/api/staff/reviews', { cookie: waiter })).status, 403);
  const s = (await h.req('GET', '/api/staff/reviews', { cookie: owner })).body;
  assert.equal(s.count, 2); assert.equal(s.average, 3.5); assert.deepEqual(s.reviews.map((r: any) => r.stars).sort(), [2, 5]);
});

test('receipts are logged (not sent), de-duplicated, validated, and show the GST invoice once billed', async () => {
  const id = await served('T07', [{ id: 'idli', qty: 2 }]);
  const before = await h.req('POST', `/api/orders/${id}/receipt/send`, { body: { channel: 'whatsapp', to: '9876543210' } });
  assert.equal(before.status, 200); assert.equal(before.body.receipt.status, 'logged'); assert.match(before.body.text, /Prices as per menu/); assert.match(before.body.text, /Total: Rs 160/);
  const dup = await h.req('POST', `/api/orders/${id}/receipt/send`, { body: { channel: 'whatsapp', to: '9876543210' } });
  assert.equal(dup.body.receipt.id, before.body.receipt.id);
  assert.equal((await h.req('POST', `/api/orders/${id}/receipt/send`, { body: { channel: 'email', to: 'guest@example.com' } })).status, 200);
  assert.equal((await h.req('POST', `/api/orders/${id}/receipt/send`, { body: { channel: 'whatsapp', to: '12345' } })).body.error.code, 'invalid_phone');
  assert.equal((await h.req('POST', `/api/orders/${id}/receipt/send`, { body: { channel: 'email', to: 'not-an-email' } })).body.error.code, 'invalid_email');
  assert.equal((await h.req('POST', '/api/orders/00000000-0000-0000-0000-000000000000/receipt/send', { body: { channel: 'whatsapp', to: '9876543210' } })).status, 404);
  await pay('T07');
  const after = await h.req('POST', `/api/orders/${id}/receipt/send`, { body: { channel: 'whatsapp', to: '9876543210' } });
  assert.match(after.body.text, /Invoice KC-\d+/); assert.match(after.body.text, /Includes GST 5%: Rs 7\.62/); assert.match(after.body.text, /Total: Rs 160/);
  const list = await h.req('GET', `/api/staff/orders/${id}/receipts`, { cookie: waiter });
  assert.deepEqual(list.body.receipts.map((r: any) => r.channel), ['whatsapp', 'email']);
  assert.equal((await h.req('GET', `/api/staff/orders/${id}/receipts`)).status, 401);
});

test('menu: the kitchen marks sold out and back; only the owner changes prices; every change is logged', async () => {
  const patch = (id: string, body: unknown, cookie: string) => h.req('PATCH', `/api/staff/menu/${id}`, { cookie, body: body as object });
  assert.equal((await patch('vada', { soldOut: true, backAt: '5 PM' }, chef)).status, 200);
  let m = (await h.req('GET', '/api/menu')).body.items.find((i: any) => i.id === 'vada'); assert.deepEqual([m.soldOut, m.backAt], [true, '5 PM']);
  assert.equal((await h.req('POST', '/api/orders', { body: { t: code('T08'), idem: key(), items: [{ id: 'vada', qty: 1 }] } })).status, 409);
  assert.equal((await patch('vada', { soldOut: false }, chef)).status, 200);
  m = (await h.req('GET', '/api/menu')).body.items.find((i: any) => i.id === 'vada'); assert.deepEqual([m.soldOut, m.backAt], [false, null]);
  assert.equal((await patch('idli', { pricePaise: 9000 }, chef)).status, 403);
  assert.equal((await patch('idli', { soldOut: true }, waiter)).status, 403);
  assert.equal((await patch('idli', { pricePaise: 8500, prep: 5 }, owner)).status, 200);
  assert.equal((await h.req('GET', '/api/menu')).body.items.find((i: any) => i.id === 'idli').pricePaise, 8500);
  const o = await h.req('POST', '/api/orders', { body: { t: code('T08'), idem: key(), items: [{ id: 'idli', qty: 1 }] } }); assert.equal(o.body.order.total, 8500);
  for (const bad of [{ pricePaise: -1 }, { pricePaise: 1.5 }, { name: '' }, { active: 'yes' }, { prep: 99 }, { nonsense: 1 }, {}]) assert.equal((await patch('idli', bad, owner)).status, 400, JSON.stringify(bad));
  assert.equal((await patch('nope', { soldOut: true }, owner)).status, 404);
  await patch('idli', { pricePaise: 8000, prep: 4 }, owner);
  assert.equal((await patch('coffee', { active: false }, owner)).status, 200);
  assert.ok(!(await h.req('GET', '/api/menu')).body.items.some((i: any) => i.id === 'coffee'));        // off the menu for guests
  assert.equal((await h.req('POST', '/api/orders', { body: { t: code('T08'), idem: key(), items: [{ id: 'coffee', qty: 1 }] } })).status, 409);
  assert.ok((await h.req('GET', '/api/staff/menu', { cookie: waiter })).body.items.some((i: any) => i.id === 'coffee' && !i.active));
  await patch('coffee', { active: true }, owner);
  assert.ok((await h.db.query("select count(*)::int n from audit_log where action='menu.update'")).rows[0].n >= 5);
});

test('settings: owner only, whitelisted and validated; closing orders and GST take effect', async () => {
  const set = (body: unknown, cookie = owner) => h.req('PATCH', '/api/staff/settings', { cookie, body: body as object });
  assert.equal((await set({ gstRate: 12 }, waiter)).status, 403); assert.equal((await set({ gstRate: 12 }, cashier)).status, 403);
  for (const bad of [{ gstRate: 50 }, { gstRate: 'x' }, { gstMode: 'maybe' }, { gstin: '123' }, { googleReviewUrl: 'http://x.com' }, { banStart: 3 }, { ordersOpen: 'no' }, { evil: 1 }, {}, { cafe: '' }])
    assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await set({ gstin: '29abcde1234f1z5', cafe: 'Kaadu Café', maxDiscountPct: 15 })).status, 200);
  const s = (await h.req('GET', '/api/staff/settings', { cookie: cashier })).body.settings; assert.equal(s.gstin, '29ABCDE1234F1Z5'); assert.equal(s.maxDiscountPct, 15);
  assert.equal((await h.req('GET', '/api/staff/settings', { cookie: waiter })).status, 403);
  const id = await served('T01'); const b = await h.req('POST', '/api/staff/bills', { cookie: cashier, body: { idem: key(), place: 'T01', mode: 'cash', discount: { type: 'pct', value: 20 }, reason: 'regular' } });
  assert.equal(b.body.error.code, 'discount_too_high'); assert.ok(id);                                    // the lowered cap applies at once
  assert.equal((await pay('T01')).body.bill.gstin, '29ABCDE1234F1Z5');
  await set({ ordersOpen: false });
  assert.equal((await h.req('POST', '/api/orders', { body: { t: code('T02'), idem: key(), items: [{ id: 'idli', qty: 1 }] } })).body.error.code, 'closed');
  assert.equal((await h.req('GET', '/api/menu')).body.settings.ordersOpen, false);
  await set({ ordersOpen: true, maxDiscountPct: 25 });
  assert.ok((await h.db.query("select count(*)::int n from audit_log where action='settings.update'")).rows[0].n >= 3);
});

test('packaged goods: restock adds and records the batch; freshness states follow shelf life', async () => {
  const sup = async () => (await h.req('GET', '/api/staff/supply', { cookie: waiter })).body.items as any[];
  const before = (await sup()).find((i) => i.id === 'chips');
  assert.equal(before.state, 'fresh');
  assert.equal((await h.req('POST', '/api/staff/supply/restock', { cookie: waiter, body: { id: 'chips', qty: 10 } })).status, 403);
  const r = await h.req('POST', '/api/staff/supply/restock', { cookie: chef, body: { id: 'chips', qty: 10, batch: 'BC-1200' } });
  assert.equal(r.body.stock, before.stock + 10);
  const after = (await sup()).find((i) => i.id === 'chips'); assert.equal(after.batch, 'BC-1200'); assert.equal(after.daysLeft, 60);
  for (const bad of [{ id: 'chips', qty: 0 }, { id: 'chips', qty: 1.5 }, { id: 'chips', qty: 99999 }, { qty: 5 }, { id: 'chips', qty: 5, batch: 'x'.repeat(15) }]) assert.equal((await h.req('POST', '/api/staff/supply/restock', { cookie: chef, body: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await h.req('POST', '/api/staff/supply/restock', { cookie: chef, body: { id: 'idli', qty: 5 } })).status, 404);
  await h.db.query("update pack_stock set made_on = current_date - 58 where item_id = 'chips'");
  assert.equal((await sup()).find((i) => i.id === 'chips').state, 'soon');
  await h.db.query("update pack_stock set stock = 0 where item_id = 'pickle'");
  assert.equal((await sup()).find((i) => i.id === 'pickle').state, 'out');
  assert.equal((await h.req('POST', '/api/orders', { body: { t: code('T03'), idem: key(), items: [{ id: 'pickle', qty: 1 }] } })).status, 409);
});

test('overview: everyone sees the floor, only owner and billing see the money', async () => {
  const o = (await h.req('GET', '/api/staff/overview', { cookie: owner })).body, w = (await h.req('GET', '/api/staff/overview', { cookie: waiter })).body;
  assert.ok(o.sales > 0 && o.orders > 0 && o.reviews === 2 && o.avg === 3.5); assert.equal(o.tables, 8);
  assert.ok(!('sales' in w) && !('avg' in w) && w.orders === o.orders);
  assert.equal((await h.req('GET', '/api/staff/overview')).status, 401);
});
