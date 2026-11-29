import crypto from 'node:crypto';
import type { Db, Tx } from './db.ts';
import { tx } from './db.ts';
import { HttpError, bad } from './http.ts';
import { announce } from './events.ts';
import { markPaid } from './paid.ts';
import { ticketHealth } from './floor.ts';
import { loadCatalog, resolveItem } from './items.ts';
import type { Resolved } from './items.ts';
import { backlog, etaMin, eatMin, queueAhead, round2, spanOf, waitMin, workOf } from './load.ts';
import type { LoadItem, OpenOrder, Work } from './load.ts';

export type CartLine = { id: string; qty: number };
export type OrderInput = {
  placeId: string; mode: 'dine' | 'take'; idem: string; note: string; car: string; budget: number; phone: string;
  items: CartLine[]; source: 'guest' | 'staff'; createdBy?: string | null; group?: GroupInfo | null;
};

export const DRIVER_FREE_AT = 15;         // group size that earns a free driver meal; 30 or more earns two (driver and cleaner)
export const GROUP_MIN = 5, GROUP_MAX = 60;
export type GroupInfo = { name: string; vehicle: string; driver: string; headcount: number };
export const driverMeals = (headcount: number) => (headcount >= DRIVER_FREE_AT * 2 ? 2 : headcount >= DRIVER_FREE_AT ? 1 : 0);

export function cleanGroup(v: unknown): GroupInfo | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw bad('invalid', 'group details must be an object');
  const g = v as Record<string, unknown>;
  const name = typeof g.name === 'string' ? g.name.trim() : '';
  if (name.length < 1 || name.length > 40) throw bad('invalid', 'Enter the tour or operator name (up to 40 characters)');
  const vehicle = g.vehicle === undefined || g.vehicle === null ? '' : typeof g.vehicle === 'string' ? g.vehicle.trim().toUpperCase() : null;
  if (vehicle === null || vehicle.length > 14) throw bad('invalid', 'Vehicle number is too long');
  const driver = g.driver === undefined || g.driver === null ? '' : typeof g.driver === 'string' ? g.driver.trim() : null;
  if (driver === null || driver.length > 30) throw bad('invalid', 'Driver name is too long');
  const headcount = g.headcount;
  if (typeof headcount !== 'number' || !Number.isInteger(headcount) || headcount < GROUP_MIN || headcount > GROUP_MAX) throw bad('invalid', `People should be between ${GROUP_MIN} and ${GROUP_MAX}`);
  return { name, vehicle, driver, headcount };
}

export const MAX_LINES = 25;
const OPEN_CAP: Record<string, number> = { table: 3, bay: 3, group: 20, counter: 200 };
const FINAL = ['served', 'paid', 'cancelled'];

/** Validates and normalises a cart: whole quantities, no duplicates, sensible size. */
export function cleanCart(raw: unknown): CartLine[] {
  if (!Array.isArray(raw) || raw.length === 0) throw bad('empty_cart', 'Your order has no items');
  if (raw.length > MAX_LINES) throw bad('cart_too_big', `At most ${MAX_LINES} different items per order`);
  const merged = new Map<string, number>();
  for (const l of raw) {
    if (!l || typeof l !== 'object') throw bad('invalid', 'Each item needs an id and a quantity');
    const { id, qty } = l as Record<string, unknown>;
    if (typeof id !== 'string' || id.length < 1 || id.length > 120) throw bad('invalid', 'Each item needs an id');
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 99) throw bad('invalid', 'Quantity must be a whole number from 1 to 99');
    merged.set(id, (merged.get(id) ?? 0) + qty);
  }
  const out = [...merged].map(([id, qty]) => ({ id, qty }));
  if (out.some((l) => l.qty > 99)) throw bad('invalid', 'Quantity must be 99 or less per item');
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function requestHash(i: Pick<OrderInput, 'placeId' | 'mode' | 'note' | 'car' | 'budget' | 'phone' | 'items' | 'group'>): string {
  return crypto.createHash('sha256').update(JSON.stringify([i.placeId, i.mode, i.note, i.car, i.budget, i.phone, i.items, i.group ?? null])).digest('hex');
}

export type OrderItemView = { id: string; name: string; detail: string; cat: string; qty: number; unitPaise: number; pack: boolean };
export type OrderView = {
  id: string; token: number; place: string; assignedPlace: string | null; kind: string; mode: string; status: string; note: string; car: string;
  total: number; items: OrderItemView[]; createdAt: string; billNo: string | null; ackAt: string | null; cookAt: string | null; readyAt: string | null; servedAt: string | null;
  etaMin: number; aheadOfYou: number; queue: { ahead: Array<{ token: number; status: string }>; cooking: number } | null; health: { mins: number; level: 'ok' | 'slow' | 'late' };
  group: { name: string; vehicle: string; driver: string; headcount: number; driverMeals: number } | null;
};

type OrderRow = {
  id: string; token: number; place_id: string; assigned_place: string | null; kind: string; mode: string; status: string; note: string; car: string;
  total_paise: number; work_k: string; work_b: string; span_min: string; created_at: Date; bill_no: string | null; ack_at: Date | null; cook_at: Date | null; ready_at: Date | null; served_at: Date | null;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const toOpen = (r: OrderRow): OpenOrder => ({ id: r.id, token: r.token, status: r.status as 'new' | 'cooking', createdAt: r.created_at.getTime(), cookAt: r.cook_at?.getTime() ?? null, work: { k: Number(r.work_k), b: Number(r.work_b) }, span: Number(r.span_min) });

export async function loadOpen(db: Db | Tx): Promise<OpenOrder[]> {
  const r = await db.query<OrderRow>("select * from orders where status in ('new','cooking') order by created_at");
  return r.rows.map(toOpen);
}

/** The server's day, in the café's time zone. Token numbers restart when this changes. */
export const venueDay = (db: Db | Tx) => db.query<{ d: string }>("select (now() at time zone (select timezone from venue where id = 1))::date::text as d").then((r) => r.rows[0]!.d);

export async function viewOrder(db: Db | Tx, id: string): Promise<OrderView | null> {
  const r = await db.query<OrderRow>('select * from orders where id = $1', [id]);
  const row = r.rows[0]; if (!row) return null;
  const items = await db.query('select item_id, name, detail, cat, qty, unit_price_paise, is_pack from order_item where order_id = $1 order by id', [id]);
  const g = await db.query('select name, vehicle, driver, headcount, driver_meals from order_group where order_id = $1', [id]);
  return buildView(await loadOpen(db), row, items.rows, g.rows[0] ? groupView(g.rows[0]) : null);
}

/** Staff-only: adds each guest's phone number (used for rewards). Never applied to what a guest is shown. */
export async function withPhones(db: Db | Tx, views: OrderView[]): Promise<Array<OrderView & { phone: string }>> {
  if (!views.length) return [];
  const r = await db.query<{ id: string; phone: string }>('select id, phone from orders where id = any($1)', [views.map((v) => v.id)]);
  const m = new Map(r.rows.map((x) => [x.id, x.phone]));
  return views.map((v) => ({ ...v, phone: m.get(v.id) ?? '' }));
}

/** Many orders with a fixed number of queries (the staff list), instead of several per order. */
export async function viewDay(db: Db | Tx, day: string, limit = 500): Promise<OrderView[]> {
  return viewRows(db, (await db.query<OrderRow>('select * from orders where order_day = $1 order by created_at limit $2', [day, limit])).rows);
}

/** Everything still in progress (new, cooking, ready), whatever day it was placed: the kitchen's list. */
export async function viewOpenOrders(db: Db | Tx): Promise<OrderView[]> {
  return viewRows(db, (await db.query<OrderRow>("select * from orders where status in ('new','cooking','ready') order by created_at limit 300")).rows);
}

async function viewRows(db: Db | Tx, rowsIn: OrderRow[]): Promise<OrderView[]> {
  const rows = { rows: rowsIn };
  if (!rows.rows.length) return [];
  const items = await db.query('select order_id, item_id, name, detail, cat, qty, unit_price_paise, is_pack from order_item where order_id = any($1) order by id', [rows.rows.map((r) => r.id)]);
  const by = new Map<string, Array<Record<string, any>>>();
  for (const i of items.rows) { const l = by.get(i.order_id) ?? []; l.push(i); by.set(i.order_id, l); }
  const gs = await db.query('select order_id, name, vehicle, driver, headcount, driver_meals from order_group where order_id = any($1)', [rows.rows.map((r) => r.id)]);
  const gm = new Map(gs.rows.map((g) => [g.order_id as string, groupView(g)]));
  const open = await loadOpen(db);
  return rows.rows.map((r) => buildView(open, r, by.get(r.id) ?? [], gm.get(r.id) ?? null));
}

const groupView = (g: Record<string, any>) => ({ name: g.name as string, vehicle: g.vehicle as string, driver: g.driver as string, headcount: g.headcount as number, driverMeals: g.driver_meals as number });

function buildView(open: OpenOrder[], row: OrderRow, itemRows: Array<Record<string, any>>, group: OrderView['group'] = null): OrderView {
  const now = Date.now();
  const me = toOpen({ ...row, status: row.status === 'new' || row.status === 'cooking' ? row.status : 'new' } as OrderRow);
  const live = row.status === 'new' || row.status === 'cooking';
  const eta = live ? etaMin(me, open, now) : 0;
  const aheadList = live ? queueAhead(me, open) : [];
  const ahead = aheadList.length;
  const items: OrderItemView[] = itemRows.map((i) => ({ id: i.item_id, name: i.name, detail: i.detail, cat: i.cat, qty: i.qty, unitPaise: i.unit_price_paise, pack: i.is_pack }));
  return {
    id: row.id, token: row.token, place: row.place_id, assignedPlace: row.assigned_place, kind: row.kind, mode: row.mode, status: row.status, note: row.note, car: row.car,
    total: row.total_paise, items, createdAt: row.created_at.toISOString(), billNo: row.bill_no, ackAt: iso(row.ack_at), cookAt: iso(row.cook_at), readyAt: iso(row.ready_at), servedAt: iso(row.served_at),
    etaMin: eta, aheadOfYou: ahead,
    queue: live ? { ahead: aheadList.map((x) => ({ token: x.token ?? 0, status: x.status })), cooking: aheadList.filter((x) => x.status === 'cooking').length } : null, health: ticketHealth(row, now), group,
  };
}

type Priced = { r: Resolved; qty: number };

/** Looks up and prices every line. Throws 400 for ids that don't exist and 409 (with the list) for dishes that can't be served right now. */
async function priceCart(c: Tx, cart: CartLine[]): Promise<Priced[]> {
  const cat = await loadCatalog(c);
  const priced: Priced[] = []; const unavailable: Array<{ id: string; name: string; reason: string }> = [];
  for (const l of cart) {
    const r = resolveItem(l.id, cat);
    if (!r) throw bad('unknown_item', 'One of the items is not on the menu', { id: l.id });
    if (!r.active) { unavailable.push({ id: r.id, name: r.name, reason: 'not_on_menu' }); continue; }
    if (r.soldOut) { unavailable.push({ id: r.id, name: r.name, reason: 'sold_out' }); continue; }
    priced.push({ r, qty: l.qty });
  }
  // packaged goods: lock the stock rows in a fixed order so two orders cannot deadlock, then check
  const packs = priced.filter((p) => p.r.pack).sort((a, b) => a.r.id.localeCompare(b.r.id));
  for (const p of packs) {
    const s = await c.query<{ stock: number }>('select stock from pack_stock where item_id = $1 for update', [p.r.id]);
    if (!s.rows[0] || s.rows[0].stock < p.qty) unavailable.push({ id: p.r.id, name: p.r.name, reason: 'out_of_stock' });
  }
  if (unavailable.length) throw new HttpError(409, 'unavailable', 'Some items just ran out', { items: unavailable });
  return priced;
}

export async function placeOrderTx(c: Tx, input: OrderInput): Promise<{ id: string; replayed: boolean }> {
  const items = cleanCart(input.items);
  const hash = requestHash({ ...input, items });
  {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['idem:' + input.idem]);   // two identical retries at once: one waits, then replays
    const prior = await c.query<{ id: string; request_hash: string }>('select id, request_hash from orders where idem_key = $1', [input.idem]);
    if (prior.rows[0]) {
      if (prior.rows[0].request_hash !== hash) throw new HttpError(409, 'idem_conflict', 'That order reference was already used for a different order');
      return { id: prior.rows[0].id, replayed: true };
    }

    const open = input.source === 'guest' ? await c.query<{ value: unknown }>("select value from setting where key = 'ordersOpen'") : { rows: [] as Array<{ value: unknown }> };
    if (open.rows[0] && open.rows[0].value === false) throw new HttpError(503, 'closed', 'We are not taking orders right now. Please order at the counter.');

    const pl = await c.query<{ id: string; kind: string; active: boolean }>('select id, kind, active from place where id = $1', [input.placeId]);
    const place = pl.rows[0];
    if (!place || !place.active) throw bad('unknown_place', 'That table or bay is not recognised');
    if (input.source === 'guest' && place.kind === 'counter') throw bad('unknown_place', 'Please scan the code at your table or bay');
    const kind = place.kind;
    if (input.car && kind !== 'bay') throw bad('invalid', 'A car number only applies to a parking bay');
    if (input.group && kind !== 'group') throw bad('invalid', 'Group details only apply to the group area');

    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['place:' + place.id]);   // two phones at one table at once cannot both slip under the open-order cap
    const cap = OPEN_CAP[kind] ?? 3;
    const busy = await c.query<{ n: string }>("select count(*) as n from orders where place_id = $1 and status in ('new','cooking','ready')", [place.id]);
    if (Number(busy.rows[0]!.n) >= cap) throw new HttpError(429, 'too_many_open', 'You already have orders in progress here. Please wait for one to be served.');

    const priced = await priceCart(c, items);
    for (const p of priced.filter((x) => x.r.pack)) await c.query('update pack_stock set stock = stock - $2, updated_at = now() where item_id = $1', [p.r.id, p.qty]);

    const load: LoadItem[] = priced.map((p) => ({ cat: p.r.cat, prep: p.r.prep, qty: p.qty, pack: p.r.pack }));
    const batch = kind === 'group';
    const work = workOf(load, batch);
    const cookable = load.some((i) => !i.pack);
    const total = priced.reduce((s, p) => s + p.r.price * p.qty, 0);

    const day = await venueDay(c);
    const tok = await c.query<{ last_token: number }>('insert into day_counter (day, last_token) values ($1, 1) on conflict (day) do update set last_token = day_counter.last_token + 1 returning last_token', [day]);
    const token = tok.rows[0]!.last_token;

    const ins = await c.query<{ id: string }>(
      `insert into orders (order_day, token, place_id, kind, mode, status, idem_key, request_hash, note, car, budget_min, phone, total_paise, work_k, work_b, span_min, source, created_by, ready_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18, $19) returning id`,
      [day, token, place.id, kind, input.mode, cookable ? 'new' : 'ready', input.idem, hash, input.note, input.car, input.budget, input.phone, total, work.k, work.b, spanOf(load), input.source, input.createdBy ?? null, cookable ? null : new Date()],
    );
    const id = ins.rows[0]!.id;
    for (const p of priced) {
      await c.query('insert into order_item (order_id, item_id, name, detail, cat, qty, unit_price_paise, is_pack) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, p.r.id, p.r.name, p.r.custom ? p.r.desc : '', p.r.cat, p.qty, p.r.price, p.r.pack]);
    }
    if (input.group) {
      const g = input.group, meals = driverMeals(g.headcount);
      await c.query('insert into order_group (order_id, name, vehicle, driver, headcount, driver_meals) values ($1,$2,$3,$4,$5,$6)', [id, g.name, g.vehicle, g.driver, g.headcount, meals]);
      if (g.vehicle) {
        const vk = g.vehicle.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        if (vk) await c.query(
          `insert into driver (vehicle_key, vehicle, name, operator, visits, brought, free_meals, last_at) values ($1,$2,$3,$4,1,$5,$6,now())
           on conflict (vehicle_key) do update set visits = driver.visits + 1, brought = driver.brought + $5, free_meals = driver.free_meals + $6, last_at = now(),
             name = case when $7 <> '' then $7 else driver.name end, operator = $4`, [vk, g.vehicle, g.driver || 'Driver', g.name, g.headcount, meals, g.driver]);
      }
    }
    return { id, replayed: false };
  }
}

export async function placeOrder(db: Db, input: OrderInput): Promise<{ id: string; replayed: boolean }> {
  const result = await tx(db, (c) => placeOrderTx(c, input));
  if (!result.replayed) announce('orders');
  return result;
}



/** Price and timing for a cart before it is ordered: what the guest sees on the cart screen. */
export async function quote(db: Db, rawItems: unknown, kind: string) {
  const items = cleanCart(rawItems);
  const cat = await loadCatalog(db);
  const lines: Array<{ id: string; name: string; detail: string; qty: number; unitPaise: number; ok: boolean; reason?: string }> = [];
  const load: LoadItem[] = []; let total = 0; const eat: Array<{ eat: number }> = [];
  for (const l of items) {
    const r = resolveItem(l.id, cat);
    if (!r) throw bad('unknown_item', 'One of the items is not on the menu', { id: l.id });
    let ok = r.active && !r.soldOut; let reason = !r.active ? 'not_on_menu' : r.soldOut ? 'sold_out' : undefined;
    if (ok && r.pack) { const s = await db.query<{ stock: number }>('select stock from pack_stock where item_id = $1', [r.id]); if (!s.rows[0] || s.rows[0].stock < l.qty) { ok = false; reason = 'out_of_stock'; } }
    lines.push({ id: r.id, name: r.name, detail: r.custom ? r.desc : '', qty: l.qty, unitPaise: r.price, ok, ...(reason ? { reason } : {}) });
    if (!ok) continue;
    total += r.price * l.qty; load.push({ cat: r.cat, prep: r.prep, qty: l.qty, pack: r.pack }); if (!r.pack) eat.push({ eat: r.eat });
  }
  const bl: Work = backlog(await loadOpen(db), Date.now());
  const wait = waitMin(load, kind === 'group', bl);
  return { lines, total, waitMin: wait, eatMin: eatMin(eat), allAvailable: lines.every((x) => x.ok), work: workOf(load, kind === 'group'), backlog: { k: round2(bl.k), b: round2(bl.b) } };
}

export { FINAL };


// ── status changes made by staff ──
export type Actor = { id: string; role: string };
const NEXT: Record<string, string> = { new: 'cooking', cooking: 'ready', ready: 'served' };
/** Who may push an order from each stage. The kitchen cooks; anyone on staff can hand a ready order over. */
const MAY: Record<string, string[]> = { new: ['kitchen', 'owner'], cooking: ['kitchen', 'owner'], ready: ['waiter', 'kitchen', 'billing', 'owner'] };

/** One tap moves an order to its next stage. `from` is the stage the screen was showing: if someone else already moved it, this is refused instead of skipping a stage. */
export async function advanceOrder(db: Db, id: string, actor: Actor, from?: string): Promise<OrderView> {
  await tx(db, async (c) => {
    const r = await c.query<{ status: string; place_id: string; assigned_place: string | null; bill_no: string | null }>('select status, place_id, assigned_place, bill_no from orders where id = $1 for update', [id]);
    const o = r.rows[0]; if (!o) throw new HttpError(404, 'not_found', 'Order not found');
    const next = NEXT[o.status];
    if (!next) throw new HttpError(409, 'final', 'This order is already finished');
    if (from && from !== o.status) throw new HttpError(409, 'stale', 'Someone already updated this order', { status: o.status });
    if (!MAY[o.status]!.includes(actor.role)) throw new HttpError(403, 'forbidden', 'Your role cannot do this step');
    const col = next === 'cooking' ? 'cook_at' : next === 'ready' ? 'ready_at' : 'served_at';
    await c.query(`update orders set status = $2, ${col} = now(), ack_at = coalesce(ack_at, now()) where id = $1`, [id, next]);
    if (next === 'served' && o.bill_no) await markPaid(c, [id]);          // a counter sale was paid up front: handing it over finishes it
    if (next === 'served') await c.query('update call set done_at = now(), done_by = $2 where place_id = $1 and done_at is null', [o.assigned_place ?? o.place_id, actor.id]);
  });
  announce('orders'); announce('floor');
  return (await viewOrder(db, id))!;
}

export async function ackOrder(db: Db, id: string): Promise<void> {
  const r = await db.query("update orders set ack_at = now() where id = $1 and status = 'new' and ack_at is null returning id", [id]);
  if (r.rowCount) announce('orders');
  else if (!(await db.query('select 1 from orders where id = $1', [id])).rowCount) throw new HttpError(404, 'not_found', 'Order not found');
}

/** A bay order is moved to the table the guest walked to. */
export async function assignOrder(db: Db, id: string, place: string): Promise<OrderView> {
  await tx(db, async (c) => {
    const p = await c.query<{ kind: string }>('select kind from place where id = $1 and active', [place]);
    if (!p.rows[0] || p.rows[0].kind !== 'table') throw bad('unknown_place', 'Pick a table');
    const r = await c.query("update orders set assigned_place = $2 where id = $1 and status in ('new','cooking','ready','served') returning id", [id, place]);
    if (!r.rowCount) throw new HttpError(409, 'not_open', 'This order is finished or does not exist');
  });
  announce('orders'); announce('floor');
  return (await viewOrder(db, id))!;
}

/** Cancels an order before it is paid and gives packaged goods back to stock. Needs a reason; the caller writes the audit entry. */
export async function cancelOrder(db: Db, id: string): Promise<OrderView> {
  await tx(db, async (c) => {
    const r = await c.query<{ status: string }>('select status from orders where id = $1 for update', [id]);
    if (!r.rows[0]) throw new HttpError(404, 'not_found', 'Order not found');
    if (['paid', 'cancelled'].includes(r.rows[0].status)) throw new HttpError(409, 'final', 'This order is already finished');
    await c.query("update orders set status = 'cancelled' where id = $1", [id]);
    const packs = await c.query<{ item_id: string; qty: number }>('select item_id, qty from order_item where order_id = $1 and is_pack order by item_id', [id]);
    for (const p of packs.rows) await c.query('update pack_stock set stock = stock + $2, updated_at = now() where item_id = $1', [p.item_id, p.qty]);
  });
  announce('orders'); announce('floor');
  return (await viewOrder(db, id))!;
}
