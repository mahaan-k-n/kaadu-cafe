// Kitchen load model, ported from the prototype: two lines (main kitchen, bar and desserts) so a coffee never waits behind a dosa queue.
export const LINES = { k: 3, b: 1 } as const;           // stations on each line
const BATCH_FACTOR = 0.12;                              // each extra portion in a group batch costs 12% of the first
const SINGLE_FACTOR = 0.35;                             // ... in an ordinary order, 35%

export type Line = 'k' | 'b';
export type Work = { k: number; b: number };
export type LoadItem = { cat: string; prep: number; qty: number; pack: boolean };

export const lineOf = (cat: string): Line => (cat === 'bev' || cat === 'dessert' ? 'b' : 'k');

export function workOf(items: LoadItem[], batch: boolean): Work {
  const w = { k: 0, b: 0 };
  for (const i of items) if (!i.pack && i.prep) w[lineOf(i.cat)] += i.prep * (1 + (batch ? BATCH_FACTOR : SINGLE_FACTOR) * (i.qty - 1));
  return { k: round2(w.k), b: round2(w.b) };
}
export const spanOf = (items: LoadItem[]): number => { const c = items.filter((i) => !i.pack); return c.length ? Math.max(...c.map((i) => i.prep)) + 2 : 0; };
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** The part of the kitchen's open orders that matters to the load model. */
export type OpenOrder = { id: string; token?: number; status: 'new' | 'cooking'; createdAt: number; cookAt: number | null; work: Work; span: number };

const minutes = (from: number | null, now: number) => (from ? Math.max(0, (now - from) / 60000) : 0);

/** Work still to do on an open order: untouched while waiting, shrinking as the clock runs once cooking, never below 15%. */
export function remaining(o: OpenOrder, now: number): Work {
  const f = o.status === 'cooking' ? Math.max(0.15, 1 - minutes(o.cookAt, now) / (o.span || 8)) : 1;
  return { k: o.work.k * f, b: o.work.b * f };
}

export function backlog(open: OpenOrder[], now: number): Work {
  return open.reduce((s, o) => { const r = remaining(o, now); return { k: s.k + r.k, b: s.b + r.b }; }, { k: 0, b: 0 });
}

/** Minutes until a NEW order with these items would be ready. */
export function waitMin(items: LoadItem[], batch: boolean, bl: Work): number {
  const own = workOf(items, batch); let best = 0;
  for (const L of ['k', 'b'] as const) {
    if (!own[L]) continue;
    const longest = Math.max(0, ...items.filter((i) => !i.pack && lineOf(i.cat) === L).map((i) => i.prep));
    best = Math.max(best, Math.ceil(bl[L] / LINES[L] + Math.max(longest, own[L] / LINES[L]) + 1));
  }
  return best;
}

/** Minutes until an existing order is ready: the work of earlier open orders, plus its own. */
export function etaMin(o: { id: string; status: string; createdAt: number; cookAt: number | null; work: Work; span: number }, open: OpenOrder[], now: number): number {
  if (o.status !== 'new' && o.status !== 'cooking') return 0;
  const ahead = open.filter((x) => x.id !== o.id && x.createdAt < o.createdAt).reduce((s, x) => { const r = remaining(x, now); return { k: s.k + r.k, b: s.b + r.b }; }, { k: 0, b: 0 });
  const me = remaining(o as OpenOrder, now); let best = 1;
  for (const L of ['k', 'b'] as const) if (me[L]) best = Math.max(best, Math.ceil(ahead[L] / LINES[L] + me[L] / LINES[L] + 1));
  return best;
}

/** Guest-safe view of who is ahead in the queue (only orders that share a cooking line with this one). */
export function queueAhead<T extends { id: string; createdAt: number; status: string; work: Work }>(me: T, open: T[]): T[] {
  const lines = (['k', 'b'] as const).filter((L) => me.work[L] > 0);
  return open.filter((x) => x.id !== me.id && x.createdAt < me.createdAt && lines.some((L) => x.work[L] > 0)).sort((a, b) => a.createdAt - b.createdAt);
}

/** Minutes a guest needs to eat the whole order: the longest dish plus a quarter of the rest. */
export function eatMin(items: Array<{ eat: number }>): number {
  const e = items.map((i) => i.eat).sort((a, b) => b - a);
  return e.length ? Math.round(e[0]! + 0.25 * e.slice(1).reduce((s, x) => s + x, 0)) : 0;
}
