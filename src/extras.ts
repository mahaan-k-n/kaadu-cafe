import type { Db } from './db.ts';
import { tx } from './db.ts';
import { HttpError, bad } from './http.ts';
import { REWARD_EVERY, REWARD_ITEM } from './paid.ts';
import { viewBill } from './billing.ts';

// ── rewards ──
export type RewardState = { visits: number; inCycle: number; toNext: number; available: number; every: number; item: string };
export async function rewardState(db: Db, phone: string): Promise<RewardState> {
  const c = (await db.query<{ visits: number; redeemed: number }>('select visits, redeemed from customer where phone = $1', [phone])).rows[0];
  const visits = c?.visits ?? 0;
  return { visits, inCycle: visits % REWARD_EVERY, toNext: REWARD_EVERY - (visits % REWARD_EVERY), available: Math.floor(visits / REWARD_EVERY) - (c?.redeemed ?? 0), every: REWARD_EVERY, item: REWARD_ITEM };
}

/** Uses one earned reward. One atomic statement, so two cashiers cannot spend the same reward twice. */
export async function redeemReward(db: Db, phone: string): Promise<boolean> {
  const r = await db.query('update customer set redeemed = redeemed + 1 where phone = $1 and floor(visits / $2) - redeemed > 0 returning phone', [phone, REWARD_EVERY]);
  return !!r.rowCount;
}

// ── reviews ──
export async function submitReview(db: Db, orderId: string, starsIn: unknown, textIn: unknown) {
  const stars = typeof starsIn === 'number' ? Math.round(starsIn) : NaN;
  if (!(stars >= 1 && stars <= 5)) throw bad('invalid', 'Pick a star rating from 1 to 5');
  const text = textIn === undefined || textIn === null ? '' : typeof textIn === 'string' ? textIn.trim() : null;
  if (text === null || text.length > 400) throw bad('invalid', 'Please keep the comment under 400 characters');
  return tx(db, async (c) => {
    const o = (await c.query<{ token: number; status: string; place_id: string; assigned_place: string | null }>('select token, status, place_id, assigned_place from orders where id = $1', [orderId])).rows[0];
    if (!o) throw new HttpError(404, 'not_found', 'Order not found');
    if (!['served', 'paid'].includes(o.status)) throw new HttpError(409, 'too_early', 'You can review once your order has been served');
    const ins = await c.query('insert into review (order_id, token, place_id, stars, body) values ($1,$2,$3,$4,$5) on conflict (order_id) do nothing returning stars', [orderId, o.token, o.assigned_place ?? o.place_id, stars, text]);
    const mine = ins.rowCount ? stars : (await c.query<{ stars: number }>('select stars from review where order_id = $1', [orderId])).rows[0]!.stars;
    const url = (await c.query<{ value: unknown }>("select value from setting where key = 'googleReviewUrl'")).rows[0]?.value;
    // 4 and 5 stars are invited to review publicly; anything lower stays private so the café can put it right.
    const route = mine >= 4 ? 'google' : 'private';
    return { ok: true, route, stars: mine, already: !ins.rowCount, ...(route === 'google' && typeof url === 'string' && url ? { googleUrl: url } : {}) };
  });
}

export async function reviewSummary(db: Db) {
  const r = await db.query('select order_id, token, place_id, stars, body, created_at from review order by created_at desc limit 200');
  const a = (await db.query<{ n: string; avg: string | null }>('select count(*) n, round(avg(stars)::numeric, 1) avg from review')).rows[0]!;
  return { count: Number(a.n), average: Number(a.avg ?? 0), reviews: r.rows.map((x) => ({ orderId: x.order_id, token: x.token, place: x.place_id, stars: x.stars, text: x.body, at: x.created_at.toISOString() })) };
}

// ── receipts ──
const rs = (paise: number) => 'Rs ' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 });

export async function receiptText(db: Db, orderId: string): Promise<string> {
  const o = (await db.query<{ token: number; created_at: Date; bill_no: string | null; total_paise: number }>('select token, created_at, bill_no, total_paise from orders where id = $1', [orderId])).rows[0];
  if (!o) throw new HttpError(404, 'not_found', 'Order not found');
  const when = o.created_at.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  const head = ['Kaadu Cafe, Bandipur - Mysuru', `Order #${o.token} - ${when}`, ''];
  if (o.bill_no) {
    const b = (await viewBill(db, o.bill_no, true))!;
    return [...head, `Invoice ${b.no}${b.gstin ? ' - GSTIN ' + b.gstin : ''}`, ...b.items.map((i) => `${i.qty} x ${i.name}  ${rs(i.qty * i.unitPaise)}`), '',
      ...(b.discount ? [`Discount: -${rs(b.discount)}`] : []), `${b.gstMode === 'incl' ? 'Includes' : 'Plus'} GST ${b.rate}%: ${rs(b.gst)}`, `Total: ${rs(b.total)}`, 'Thank you for stopping by!'].join('\n');
  }
  const items = (await db.query<{ name: string; qty: number; unit_price_paise: number }>('select name, qty, unit_price_paise from order_item where order_id = $1 order by id', [orderId])).rows;
  return [...head, ...items.map((i) => `${i.qty} x ${i.name}  ${rs(i.qty * i.unit_price_paise)}`), '', `Total: ${rs(o.total_paise)}`, 'Prices as per menu. The GST invoice is issued when you pay.', 'Thank you for stopping by!'].join('\n');
}

/** Records a request to send a receipt. Nothing is sent from here: a WhatsApp or email provider is connected at deploy time. */
export async function logReceipt(db: Db, orderId: string, channelIn: unknown, toIn: unknown) {
  const channel = channelIn === 'email' ? 'email' : 'whatsapp';
  const to = typeof toIn === 'string' ? toIn.trim() : '';
  if (channel === 'whatsapp' && !/^[6-9][0-9]{9}$/.test(to)) throw bad('invalid_phone', 'Enter a 10-digit mobile number');
  if (channel === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) throw bad('invalid_email', 'Enter a valid email address');
  if (to.length > 120) throw bad('invalid', 'That address is too long');
  const exists = (await db.query('select 1 from orders where id = $1', [orderId])).rowCount;
  if (!exists) throw new HttpError(404, 'not_found', 'Order not found');
  const r = await db.query<{ id: number; status: string; created_at: Date }>(
    'insert into receipt_log (order_id, channel, to_addr) values ($1,$2,$3) on conflict (order_id, channel, to_addr) do update set order_id = excluded.order_id returning id, status, created_at', [orderId, channel, to]);
  return { receipt: { id: r.rows[0]!.id, channel, to, status: r.rows[0]!.status, at: r.rows[0]!.created_at.toISOString() }, text: await receiptText(db, orderId) };
}
