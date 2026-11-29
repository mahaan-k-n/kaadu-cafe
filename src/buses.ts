import type { Db, Tx } from './db.ts';
import { tx } from './db.ts';
import { HttpError, bad } from './http.ts';
import { announce } from './events.ts';
import { backlog, waitMin, workOf } from './load.ts';
import type { LoadItem } from './load.ts';
import { GROUP_MAX, GROUP_MIN, cleanGroup, loadOpen, placeOrderTx } from './orders.ts';

/** Timings for the bus engine, in minutes. */
export const BUS = { soonMin: 25, lateGone: 45, noticeMin: 20, keepMin: 90, etaMax: 120 } as const;

export type BusView = {
  id: string; name: string; vehicle: string; driver: string; headcount: number; setId: string | null; setName: string; status: 'expected' | 'arrived';
  etaAt: string; arrivedAt: string | null; mins: number; lead: number; startIn: number; due: boolean; late: boolean; sent: boolean; amount: number;
  order: { id: string; token: number; status: string } | null;
};

const MIN = 60_000;
const batchItem = (prep: number, qty: number): LoadItem[] => [{ cat: 'group', prep, qty, pack: false }];

/** Buses still worth showing; finished ones drop off by themselves. */
export async function listBuses(db: Db | Tx, now = Date.now()): Promise<BusView[]> {
  const r = await db.query(
    `select b.*, s.name set_name, s.price_paise, s.prep_min, o.token o_token, o.status o_status
       from bus b left join group_set s on s.id = b.set_id left join orders o on o.id = b.order_id
      where b.status <> 'gone' order by b.eta_at limit 100`);
  const bl = backlog(await loadOpen(db), now);
  const out: BusView[] = [];
  for (const b of r.rows) {
    const eta = b.eta_at.getTime(), arrived = b.arrived_at?.getTime() ?? null;
    if (b.status === 'arrived') { if (b.o_status === 'paid' || now - (arrived ?? now) >= BUS.keepMin * MIN) continue; }
    else if (now - eta >= BUS.lateGone * MIN) continue;
    const mins = Math.max(0, Math.ceil((eta - now) / MIN - 1e-9));
    const lead = b.set_id ? waitMin(batchItem(Number(b.prep_min), b.headcount), true, bl) : 0;
    out.push({
      id: b.id, name: b.name, vehicle: b.vehicle, driver: b.driver, headcount: b.headcount, setId: b.set_id, setName: b.set_name ?? '', status: b.status,
      etaAt: b.eta_at.toISOString(), arrivedAt: arrived ? new Date(arrived).toISOString() : null, mins, lead, startIn: mins - lead,
      due: b.status === 'expected' && !!b.set_id && !b.order_id && mins <= lead + 5, late: b.status === 'expected' && mins === 0, sent: !!b.order_id,
      amount: b.set_id ? b.price_paise * b.headcount : 0, order: b.order_id ? { id: b.order_id, token: b.o_token, status: b.o_status } : null,
    });
  }
  return out;
}

export async function addBus(db: Db, x: { name: unknown; vehicle?: unknown; driver?: unknown; headcount: unknown; setId?: unknown; etaMin: unknown }, by: string): Promise<string> {
  const g = cleanGroup({ name: x.name, vehicle: x.vehicle, driver: x.driver, headcount: x.headcount });
  if (!g) throw bad('invalid', 'Enter the bus details');
  const eta = x.etaMin;
  if (typeof eta !== 'number' || !Number.isInteger(eta) || eta < 1 || eta > BUS.etaMax) throw bad('invalid', `Arrival should be 1 to ${BUS.etaMax} minutes from now`);
  const setId = x.setId === undefined || x.setId === null || x.setId === '' ? null : x.setId;
  if (setId !== null) {
    if (typeof setId !== 'string' || !(await db.query('select 1 from group_set where id = $1', [setId])).rowCount) throw bad('invalid', 'Pick one of the group sets');
  }
  const r = await db.query<{ id: string }>("insert into bus (name, vehicle, driver, headcount, set_id, eta_at, created_by) values ($1,$2,$3,$4,$5, now() + make_interval(mins => $6), $7) returning id", [g.name, g.vehicle, g.driver, g.headcount, setId, eta, by]);
  announce('floor');
  return r.rows[0]!.id;
}

/** Sends the group order to the kitchen now, once. Sending again returns the same order. */
async function sendTx(c: Tx, id: string, by: string): Promise<string> {
  const r = await c.query('select * from bus where id = $1 for update', [id]);
  const b = r.rows[0]; if (!b) throw new HttpError(404, 'not_found', 'Bus not found');
  if (b.order_id) return b.order_id;
  if (!b.set_id) throw new HttpError(409, 'no_set', 'No set chosen for this bus');
  const placed = await placeOrderTx(c, { placeId: 'GRP', mode: 'dine', idem: 'bus:' + id, note: 'Bus pre-order', car: '', budget: 0, phone: '', items: [{ id: b.set_id, qty: b.headcount }], source: 'staff', createdBy: by,
    group: { name: b.name, vehicle: b.vehicle, driver: b.driver, headcount: b.headcount } });
  await c.query('update bus set order_id = $2, sent_at = now() where id = $1', [id, placed.id]);
  return placed.id;
}

export async function sendBus(db: Db, id: string, by: string): Promise<void> { await tx(db, (c) => sendTx(c, id, by)); announce('orders'); announce('floor'); }

export async function arriveBus(db: Db, id: string, by: string): Promise<void> {
  await tx(db, async (c) => {
    const r = await c.query<{ status: string; set_id: string | null; order_id: string | null }>('select status, set_id, order_id from bus where id = $1 for update', [id]);
    const b = r.rows[0]; if (!b) throw new HttpError(404, 'not_found', 'Bus not found');
    if (b.status === 'gone') throw new HttpError(409, 'gone', 'This bus was cancelled');
    if (b.status !== 'arrived') await c.query("update bus set status = 'arrived', arrived_at = now() where id = $1", [id]);
    if (b.set_id && !b.order_id) await sendTx(c, id, by);
  });
  announce('orders'); announce('floor');
}

export async function cancelBus(db: Db, id: string): Promise<void> {
  const r = await db.query("update bus set status = 'gone' where id = $1 returning id", [id]);
  if (!r.rowCount) throw new HttpError(404, 'not_found', 'Bus not found');
  announce('floor');
}

/** What a guest may see: a heads-up with no names or vehicle numbers. */
export async function busNotice(db: Db, now = Date.now()) {
  const bs = (await listBuses(db, now)).filter((b) => (b.status === 'arrived' ? now - Date.parse(b.arrivedAt!) < BUS.noticeMin * MIN : b.mins <= BUS.noticeMin && !b.late));
  if (!bs.length) return null;
  const b = bs[0]!;
  return { state: b.status === 'arrived' ? 'here' : 'soon', mins: b.mins, people: Math.max(10, Math.round(b.headcount / 5) * 5) };
}

export async function driverLedger(db: Db) {
  const r = await db.query('select * from driver order by last_at desc nulls last, vehicle_key limit 500');
  return r.rows.map((d) => ({ vehicle: d.vehicle, name: d.name, operator: d.operator, visits: d.visits, brought: d.brought, freeMeals: d.free_meals, lastAt: d.last_at ? d.last_at.toISOString() : null }));
}

export { GROUP_MAX, GROUP_MIN, workOf };
