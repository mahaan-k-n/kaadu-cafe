import type { Db, Tx } from './db.ts';
import { tx } from './db.ts';
import { HttpError, bad } from './http.ts';
import { announce } from './events.ts';
import { calcBill } from './money.ts';
import type { BillCalc, Discount } from './money.ts';
import { markPaid } from './paid.ts';
import { placeOrderTx } from './orders.ts';
import type { CartLine } from './orders.ts';

export type PayMode = 'cash' | 'upi' | 'card';
export type PaymentIn = { mode: PayMode; amount: number; tendered?: number; ref?: string };
export type Actor = { id: string; role: string };
/** Either a list of payments, or one mode meaning "the whole bill, paid this way". */
export type Tender = PaymentIn[] | { single: PayMode; ref?: string };

export type BillView = BillCalc & {
  no: string; issuedAt: string; place: string; cafe: string; gstin: string; phone?: string; tokens: number[]; kinds: string[]; orderIds?: string[];
  discountReason: string | null; items: Array<{ id: string; name: string; qty: number; unitPaise: number }>;
  payments: Array<{ mode: string; amount: number; tendered: number | null; ref: string }>; changeDue: number;
};

const MODES = ['cash', 'upi', 'card'];

export function cleanDiscount(v: unknown): Discount | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object') throw bad('invalid', 'discount must be an object');
  const { type, value } = v as Record<string, unknown>;
  if (type !== 'pct' && type !== 'amt') throw bad('invalid', 'discount type must be pct or amt');
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (type === 'pct' && value > 100) || value > 100_000) throw bad('invalid', 'discount value is out of range');
  return value === 0 ? null : { type, value };
}

export function cleanPayments(v: unknown): PaymentIn[] {
  if (!Array.isArray(v) || v.length > 4) throw bad('invalid', 'payments must be a list of up to 4 entries');
  return v.map((p) => {
    if (!p || typeof p !== 'object') throw bad('invalid', 'Each payment needs a mode and an amount');
    const { mode, amount, tendered, ref } = p as Record<string, unknown>;
    if (typeof mode !== 'string' || !MODES.includes(mode)) throw bad('invalid', 'payment mode must be cash, upi or card');
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0) throw bad('invalid', 'payment amount must be a whole number of paise above zero');
    if (tendered !== undefined && (mode !== 'cash' || typeof tendered !== 'number' || !Number.isInteger(tendered) || tendered < amount)) throw bad('invalid', 'tendered applies to cash and must cover the amount');
    if (ref !== undefined && (typeof ref !== 'string' || ref.length > 30)) throw bad('invalid', 'payment reference is too long');
    return { mode: mode as PayMode, amount, ...(tendered !== undefined ? { tendered: tendered as number } : {}), ref: (ref as string | undefined) ?? '' };
  });
}

type Setting = { rate: number; mode: 'incl' | 'excl'; cafe: string; gstin: string; maxDiscountPct: number };
async function settings(c: Db | Tx): Promise<Setting> {
  const r = await c.query<{ key: string; value: unknown }>("select key, value from setting where key in ('gstRate','gstMode','cafe','gstin','maxDiscountPct')");
  const m = new Map(r.rows.map((x) => [x.key, x.value]));
  const rate = Number(m.get('gstRate') ?? 5);
  return { rate: Number.isFinite(rate) && rate >= 0 && rate < 100 ? rate : 5, mode: m.get('gstMode') === 'excl' ? 'excl' : 'incl', cafe: String(m.get('cafe') ?? 'Kaadu Café'), gstin: String(m.get('gstin') ?? ''), maxDiscountPct: Number(m.get('maxDiscountPct') ?? 25) };
}

type OrderRow = { id: string; token: number; kind: string; phone: string; place_id: string; assigned_place: string | null };
type Line = { id: string; name: string; unit: number; qty: number };

async function mergeLines(c: Tx, ids: string[]): Promise<Line[]> {
  const r = await c.query<{ item_id: string; name: string; unit_price_paise: number; qty: string }>(
    'select item_id, name, unit_price_paise, sum(qty) as qty from order_item where order_id = any($1) group by item_id, name, unit_price_paise order by min(id)', [ids]);
  return r.rows.map((x) => ({ id: x.item_id, name: x.name, unit: x.unit_price_paise, qty: Number(x.qty) }));
}

/** Rules for who may give how much off. The waiter cannot discount; billing is capped by a setting; the owner is not. */
export function checkDiscount(disc: Discount | null, sub: number, actor: Actor, maxPct: number, reason: string | null): void {
  if (!disc) return;
  if (actor.role === 'waiter' || actor.role === 'kitchen') throw new HttpError(403, 'forbidden', 'Your role cannot give a discount');
  if (!reason || reason.trim().length < 3) throw bad('reason_required', 'Please say why the discount is given');
  if (actor.role === 'billing' && sub > 0) {
    const pct = disc.type === 'pct' ? disc.value : (Math.min(sub, Math.round(disc.value) * 100) / sub) * 100;
    if (pct > maxPct + 1e-9) throw new HttpError(403, 'discount_too_high', `Discounts above ${maxPct}% need the owner`);
  }
}

/** Writes the bill, its lines and payments, and ties the orders to it. Everything the bill shows is copied here, so it never changes afterwards. */
async function writeBill(c: Tx, a: { idem: string; place: string; orders: OrderRow[]; disc: Discount | null; reason: string | null; payments: Tender; actor: Actor }): Promise<string> {
  const st = await settings(c);
  const lines = await mergeLines(c, a.orders.map((o) => o.id));
  const calc = calcBill(lines, a.disc, st.rate, st.mode);
  checkDiscount(a.disc, calc.sub, a.actor, st.maxDiscountPct, a.reason);
  const pays: PaymentIn[] = Array.isArray(a.payments) ? a.payments : calc.total > 0 ? [{ mode: a.payments.single, amount: calc.total, ref: a.payments.ref ?? '' }] : [];
  const paid = pays.reduce((s, p) => s + p.amount, 0);
  if (paid !== calc.total) throw new HttpError(409, 'amount_mismatch', 'The payments do not add up to the bill total', { total: calc.total, paid });
  const n = await c.query<{ last_no: number }>('update invoice_counter set last_no = last_no + 1 where id = 1 returning last_no');
  const no = 'KC-' + String(n.rows[0]!.last_no).padStart(4, '0');
  const phone = a.orders.find((o) => o.phone)?.phone ?? '';
  await c.query(
    `insert into bill (no, idem_key, place_id, sub_paise, discount_paise, discount_type, discount_value, discount_reason, base_paise, gst_paise, cgst_paise, sgst_paise, round_off_paise, total_paise, gst_rate, gst_mode, cafe, gstin, phone, kinds, tokens, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
    [no, a.idem, a.place, calc.sub, calc.discount, a.disc?.type ?? null, a.disc?.value ?? null, a.disc ? a.reason : null, calc.base, calc.gst, calc.cgst, calc.sgst, calc.roundOff, calc.total, st.rate, st.mode, st.cafe, st.gstin, phone,
      [...new Set(a.orders.map((o) => o.kind))], a.orders.map((o) => o.token), a.actor.id]);
  for (const l of lines) await c.query('insert into bill_item (bill_no, item_id, name, qty, unit_price_paise) values ($1,$2,$3,$4,$5)', [no, l.id, l.name, l.qty, l.unit]);
  for (const p of pays) await c.query('insert into payment (bill_no, mode, amount_paise, tendered_paise, ref) values ($1,$2,$3,$4,$5)', [no, p.mode, p.amount, p.tendered ?? null, p.ref ?? '']);
  await c.query('update orders set bill_no = $2 where id = any($1)', [a.orders.map((o) => o.id), no]);
  return no;
}

export async function viewBill(db: Db | Tx, no: string, forGuest = false): Promise<BillView | null> {
  const b = (await db.query('select * from bill where no = $1', [no])).rows[0]; if (!b) return null;
  const [items, pays, ords] = await Promise.all([
    db.query('select item_id, name, qty, unit_price_paise from bill_item where bill_no = $1 order by id', [no]),
    db.query('select mode, amount_paise, tendered_paise, ref from payment where bill_no = $1 order by id', [no]),
    db.query('select id from orders where bill_no = $1 order by created_at', [no]),
  ]);
  const payments = pays.rows.map((p) => ({ mode: p.mode as string, amount: p.amount_paise as number, tendered: p.tendered_paise as number | null, ref: forGuest ? '' : (p.ref as string) }));
  return {
    no: b.no, issuedAt: b.issued_at.toISOString(), place: b.place_id, cafe: b.cafe, gstin: b.gstin, ...(forGuest ? {} : { phone: b.phone }), tokens: b.tokens, kinds: b.kinds, ...(forGuest ? {} : { orderIds: ords.rows.map((r) => r.id as string) }), discountReason: forGuest ? null : b.discount_reason,
    sub: b.sub_paise, discount: b.discount_paise, base: b.base_paise, gst: b.gst_paise, cgst: b.cgst_paise, sgst: b.sgst_paise, roundOff: b.round_off_paise, total: b.total_paise, rate: Number(b.gst_rate), gstMode: b.gst_mode,
    items: items.rows.map((i) => ({ id: i.item_id, name: i.name, qty: i.qty, unitPaise: i.unit_price_paise })), payments,
    changeDue: payments.reduce((s, p) => s + (p.tendered ? p.tendered - p.amount : 0), 0),
  };
}

const unpaidAt = async (c: Db | Tx, place: string, lock: boolean) => c.query<OrderRow & { status: string }>(
  `select id, token, kind, phone, place_id, assigned_place, status from orders where coalesce(assigned_place, place_id) = $1 and status in ('new','cooking','ready','served') and bill_no is null order by created_at ${lock ? 'for update' : ''}`, [place]);

/** What the cashier sees for a table or bay: served orders can be billed, anything still in the kitchen is listed as pending. */
export async function billPreview(db: Db, place: string, disc: Discount | null) {
  const r = await unpaidAt(db, place, false);
  const served = r.rows.filter((o) => o.status === 'served'), pending = r.rows.filter((o) => o.status !== 'served');
  const st = await settings(db);
  const lines = served.length ? await mergeLines(db as unknown as Tx, served.map((o) => o.id)) : [];
  return { place, orders: served.map((o) => o.token), pending: pending.map((o) => ({ token: o.token, status: o.status })), items: lines.map((l) => ({ id: l.id, name: l.name, qty: l.qty, unitPaise: l.unit })), empty: !served.length, ...calcBill(lines, disc, st.rate, st.mode) };
}

type Settle = { idem: string; place: string; orderId?: string; payments: Tender; discount: Discount | null; reason: string | null; actor: Actor };

/** Bills every served, unbilled order at a table or bay in one invoice and marks them paid. Replaying the same `idem` returns the same bill. */
export async function settle(db: Db, a: Settle): Promise<{ bill: BillView; replayed: boolean }> {
  const out = await tx(db, async (c) => {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['bill:' + a.idem]);
    const prior = await c.query<{ no: string; place_id: string }>('select no, place_id from bill where idem_key = $1', [a.idem]);
    if (prior.rows[0]) { if (prior.rows[0].place_id !== a.place) throw new HttpError(409, 'idem_conflict', 'That bill reference was already used for a different table'); return { no: prior.rows[0].no, replayed: true }; }
    const pl = await c.query<{ kind: string }>('select kind from place where id = $1 and active', [a.place]);
    if (!pl.rows[0]) throw bad('unknown_place', 'Unknown table or bay');
    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['place:' + a.place]);            // two cashiers settling the same table: one waits, then finds nothing left
    const os = (await unpaidAt(c, a.place, true)).rows.filter((o) => o.status === 'served' && (!a.orderId || o.id === a.orderId));   // a bus group can be billed on its own
    if (!os.length) throw new HttpError(409, 'nothing_to_bill', 'Nothing to bill yet');
    const no = await writeBill(c, { idem: a.idem, place: a.place, orders: os, disc: a.discount, reason: a.reason, payments: a.payments, actor: a.actor });
    await markPaid(c, os.map((o) => o.id));
    if (pl.rows[0].kind === 'table') await c.query('insert into place_state (place_id, clearing_at) values ($1, now()) on conflict (place_id) do update set clearing_at = now()', [a.place]);
    return { no, replayed: false };
  });
  if (!out.replayed) { announce('orders'); announce('floor'); }
  return { bill: (await viewBill(db, out.no))!, replayed: out.replayed };
}

type Sale = { idem: string; items: CartLine[]; note: string; phone: string; payments: Tender; discount: Discount | null; reason: string | null; actor: Actor };

/** Counter sale: the order and its payment are recorded together; the kitchen then cooks it as a prepaid takeaway. */
export async function counterSale(db: Db, a: Sale): Promise<{ orderId: string; bill: BillView; replayed: boolean }> {
  const out = await tx(db, async (c) => {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['bill:' + a.idem]);
    const placed = await placeOrderTx(c, { placeId: 'COUNTER', mode: 'take', idem: a.idem, note: a.note, car: '', budget: 0, phone: a.phone, items: a.items, source: 'staff', createdBy: a.actor.id });
    const o = (await c.query<OrderRow & { bill_no: string | null }>('select id, token, kind, phone, place_id, assigned_place, bill_no from orders where id = $1 for update', [placed.id])).rows[0]!;
    if (o.bill_no) return { orderId: o.id, no: o.bill_no, replayed: true };
    const no = await writeBill(c, { idem: a.idem, place: 'COUNTER', orders: [o], disc: a.discount, reason: a.reason, payments: a.payments, actor: a.actor });
    return { orderId: o.id, no, replayed: false };
  });
  if (!out.replayed) announce('orders');
  return { orderId: out.orderId, bill: (await viewBill(db, out.no))!, replayed: out.replayed };
}

/** Steps an order back one stage after a mis-tap. Refused once the order has a bill. */
export async function stepBack(db: Db, id: string): Promise<void> {
  await tx(db, async (c) => {
    await c.query("select set_config('kaadu.allow_back', 'on', true)");
    const r = await c.query<{ status: string; bill_no: string | null }>('select status, bill_no from orders where id = $1 for update', [id]);
    const o = r.rows[0]; if (!o) throw new HttpError(404, 'not_found', 'Order not found');
    const prev = ({ cooking: 'new', ready: 'cooking', served: 'ready' } as Record<string, string>)[o.status];
    if (!prev || o.bill_no) throw new HttpError(409, 'cannot_step_back', 'This order cannot be stepped back');
    const clear = prev === 'new' ? ', cook_at = null' : prev === 'cooking' ? ', ready_at = null' : ', served_at = null';
    await c.query(`update orders set status = $2${clear} where id = $1`, [id, prev]);
  });
  announce('orders'); announce('floor');
}
