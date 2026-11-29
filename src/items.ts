import type { Db, Tx } from './db.ts';

/** One orderable thing, priced by the server. Prices are paise. */
export type Resolved = {
  id: string; name: string; kn: string | null; desc: string; descKn?: string; price: number; cat: string; veg: boolean;
  prep: number; eat: number; pack: boolean; custom: boolean; soldOut: boolean; backAt: string | null; active: boolean;
};

type Opt = { k: string; n: string; kn?: string; p?: number; add?: number; veg?: boolean };
type Group = { k: string; one?: boolean; many?: boolean; max?: number; opts: Opt[] };
type Builder = { name: string; kn?: string; cat: string; prep: number; eat: number; groups: Group[] };
type Thali = { basePrice: number; maxKatori: number; base: Opt[]; katori: Opt[]; sweet: Opt[]; side: Opt[] };

export type Catalog = {
  items: Map<string, Resolved>;
  sets: Map<string, Resolved>;
  builders: Record<string, Builder>;
  thali: Thali;
};

const rupees = (n: number | undefined) => Math.round((n ?? 0) * 100);

export async function loadCatalog(db: Db | Tx): Promise<Catalog> {
  const [mi, gs, bd] = await Promise.all([
    db.query('select * from menu_item'),
    db.query('select * from group_set'),
    db.query('select key, def from builder_def'),
  ]);
  const items = new Map<string, Resolved>();
  for (const r of mi.rows) items.set(r.id, {
    id: r.id, name: r.name, kn: r.name_kn, desc: r.description, price: r.price_paise, cat: r.category_id, veg: r.veg,
    prep: Number(r.prep_min), eat: Number(r.eat_min), pack: r.is_pack, custom: false, soldOut: r.sold_out, backAt: r.back_at, active: r.active,
  });
  const sets = new Map<string, Resolved>();
  for (const r of gs.rows) sets.set(r.id, {
    id: r.id, name: r.name, kn: null, desc: r.description, price: r.price_paise, cat: 'group', veg: true,
    prep: Number(r.prep_min), eat: Number(r.eat_min), pack: false, custom: false, soldOut: false, backAt: null, active: true,
  });
  const builders: Record<string, Builder> = {};
  let thali: Thali | null = null;
  for (const r of bd.rows) { if (r.key === 'thali') thali = r.def as Thali; else builders[r.key] = r.def as Builder; }
  if (!thali) throw new Error('thali definition missing: run npm run seed');
  return { items, sets, builders, thali };
}

// ── build-your-own thali: id form thali_<base>_<katori>-<katori>..._<sweet|none>_<side|none> ──
function thaliItem(id: string, T: Thali): Resolved | undefined {
  const p = id.split('_');
  if (p[0] !== 'thali' || p.length !== 5) return undefined;
  const base = T.base.find((x) => x.k === p[1]); if (!base) return undefined;
  const ks = p[2] === 'none' ? [] : p[2]!.split('-');
  if (ks.length > T.maxKatori || new Set(ks).size !== ks.length) return undefined;
  const kat = ks.map((k) => T.katori.find((x) => x.k === k));
  if (kat.some((x) => !x)) return undefined;
  const sw = p[3] === 'none' ? null : T.sweet.find((x) => x.k === p[3]); if (p[3] !== 'none' && !sw) return undefined;
  const sd = p[4] === 'none' ? null : T.side.find((x) => x.k === p[4]); if (p[4] !== 'none' && !sd) return undefined;
  const k2 = kat as Opt[];
  const parts: Opt[] = [base, ...k2, ...(sw ? [sw] : []), ...(sd ? [sd] : [])];
  const price = rupees(T.basePrice) + rupees(base.add) + k2.reduce((s, x) => s + rupees(x.p), 0) + (sw ? rupees(sw.p) : 0) + (sd ? rupees(sd.p) : 0);
  return {
    id, name: 'Your Thali', kn: 'ನಿಮ್ಮ ಥಾಲಿ', desc: parts.map((x) => x.n).join(' · '), descKn: parts.map((x) => x.kn ?? x.n).join(' · '), price, cat: 'meals',
    veg: parts.every((x) => x.veg !== false), prep: 5 + k2.length + (sw ? 1 : 0), eat: 20, pack: false, custom: true, soldOut: false, backAt: null, active: true,
  };
}

// ── make-it-your-way dishes: id form bld_<builder>_<group1>_<group2>... (one key, several joined by "-", or "none") ──
function buildItem(id: string, B: Record<string, Builder>): Resolved | undefined {
  const p = id.split('_');
  if (p[0] !== 'bld' || !p[1] || !B[p[1]]) return undefined;
  const b = B[p[1]]!;
  if (p.length !== 2 + b.groups.length) return undefined;
  const picked: Opt[] = []; let extras = 0;
  for (let i = 0; i < b.groups.length; i++) {
    const g = b.groups[i]!, v = p[2 + i]!;
    // a pick-one group names its option literally (a coffee can be sugar 'none'); only a pick-many group uses 'none' for "nothing"
    const ks = g.one ? [v] : v === 'none' ? [] : v.split('-');
    if (g.many && (ks.length > (g.max ?? 0) || new Set(ks).size !== ks.length)) return undefined;
    for (const k of ks) { const op = g.opts.find((x) => x.k === k); if (!op) return undefined; picked.push(op); }
    if (g.many) extras += ks.length;
  }
  return {
    id, name: b.name, kn: b.kn ?? null, desc: picked.map((x) => x.n).join(' · '), descKn: picked.map((x) => x.kn ?? x.n).join(' · '),
    price: picked.reduce((s, x) => s + rupees(x.p), 0), cat: b.cat, veg: picked.every((x) => x.veg !== false),
    prep: b.prep + Math.floor(extras / 2), eat: b.eat, pack: false, custom: true, soldOut: false, backAt: null, active: true,
  };
}

/** The single place an id becomes a priced item. The client never sends a price; it only names what it wants. */
export function resolveItem(id: string, c: Catalog): Resolved | undefined {
  return c.items.get(id) ?? c.sets.get(id) ?? thaliItem(id, c.thali) ?? buildItem(id, c.builders);
}
