import type { Db } from './db.ts';
import { LINES, backlog, waitMin, workOf } from './load.ts';
import { loadOpen } from './orders.ts';
import { floor } from './floor.ts';
import { BUS, listBuses } from './buses.ts';

type Level = 'quiet' | 'steady' | 'busy' | 'slammed';
const levelOf = (n: number): Level => (n < 25 ? 'quiet' : n < 50 ? 'steady' : n < 75 ? 'busy' : 'slammed');

export type RushIn = { q: number; used: number; tables: number; bays: number; nBays: number; waiting: number; soonPeople: number; soonQ?: number };

/** One 0-100 score from the live kitchen queue, tables and bays. `soonQ` is the kitchen queue if the buses due soon were added. */
export function rushScore(i: RushIn) {
  const k = Math.min(1, i.q / 15), occ = i.tables ? i.used / i.tables : 0, bo = i.nBays ? i.bays / i.nBays : 0, w = i.waiting ? 0.08 : 0;
  const score = Math.round(100 * Math.min(1, 0.6 * k + 0.28 * occ + 0.12 * bo + w));
  let projected = score;
  if (i.soonQ !== undefined) projected = Math.max(score, Math.round(100 * Math.min(1, 0.6 * Math.min(1, i.soonQ / 15) + 0.28 * occ + 0.12 * bo + w + 0.2 * Math.min(1, i.soonPeople / 40))));
  return { score, level: levelOf(score), projected, projectedLevel: levelOf(projected) };
}

export async function rush(db: Db, now = Date.now()) {
  const [open, fl, buses] = await Promise.all([loadOpen(db), floor(db, now), listBuses(db, now)]);
  const bl = backlog(open, now), q = Math.max(bl.k / LINES.k, bl.b / LINES.b);
  const tables = fl.places.filter((p) => p.kind === 'table'), bays = fl.places.filter((p) => p.kind === 'bay');
  const used = tables.filter((p) => p.state !== 'free' && p.state !== 'clearing').length;
  const bayUsed = bays.filter((p) => p.state !== 'free').length;
  const waiting = fl.places.filter((p) => p.state === 'waiting').length;
  const soon = buses.filter((b) => b.status === 'expected' && b.mins <= BUS.soonMin);
  const people = soon.reduce((s, b) => s + b.headcount, 0);
  const extra = await unsentLoad(db, soon.filter((b) => !b.sent));
  const idli = (await db.query<{ prep_min: string }>("select prep_min from menu_item where id = 'idli'")).rows[0];
  const base: RushIn = { q, used, tables: tables.length, bays: bayUsed, nBays: bays.length, waiting, soonPeople: people };
  const r = soon.length ? rushScore({ ...base, soonQ: Math.max((bl.k + extra) / LINES.k, bl.b / LINES.b) }) : rushScore(base);
  const openCount = (await db.query<{ n: string }>("select count(*) n from orders where status in ('new','cooking','ready','served')")).rows[0]!.n;
  return {
    ...r, incoming: soon.length ? { n: soon.length, people, mins: Math.min(...soon.map((b) => b.mins)) } : null, queue: Math.round(q),
    wait: waitMin([{ cat: 'si', prep: Number(idli?.prep_min ?? 4), qty: 2, pack: false }], false, bl), tablesUsed: used, tables: tables.length, baysUsed: bayUsed, bays: bays.length, waiting, open: Number(openCount),
    backlog: { k: Math.round(bl.k * 100) / 100, b: Math.round(bl.b * 100) / 100 },
  };
}

async function unsentLoad(db: Db, buses: Array<{ setId: string | null; headcount: number }>): Promise<number> {
  let k = 0;
  for (const b of buses) {
    if (!b.setId) continue;
    const s = (await db.query<{ prep_min: string }>('select prep_min from group_set where id = $1', [b.setId])).rows[0];
    if (s) k += workOf([{ cat: 'group', prep: Number(s.prep_min), qty: b.headcount, pack: false }], true).k;
  }
  return k;
}

/** Modelled demand by hour until real sales history exists. Replace with the average of the last four same-weekday days. */
export function forecast(dayIndex: number, banStart: number) {
  const wk = dayIndex === 0 || dayIndex === 6 ? 1.35 : 1, out: Array<{ h: number; n: number }> = [];
  const g = (h: number, c: number, a: number, w: number) => a * Math.exp(-Math.pow((h - c) / w, 2));
  for (let h = 7; h <= 22; h++) {
    let v = g(h, 9, 11, 1.4) + g(h, 13.2, 14, 1.6) + g(h, banStart - 1.6, 27, 1.5) + 3;
    if (h >= banStart) v *= 0.15;
    out.push({ h, n: Math.round(v * wk) });
  }
  return out;
}
