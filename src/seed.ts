import fs from 'node:fs';
import type { Db } from './db.ts';
import { tx } from './db.ts';
import { hashPin, pinProblem } from './auth.ts';

type Menu = {
  cats: Record<string, string>;
  menu: Array<{ id: string; name: string; kn?: string; desc?: string; price: number; was?: number; cat: string; veg?: boolean; prep: number; eat: number; pack?: boolean; spice?: number; allergens?: string[]; includes?: string[]; pop?: boolean; chef?: boolean }>;
  sets: Array<{ id: string; name: string; desc?: string; price: number; prep: number; eat: number }>;
  tables: string[]; bays: string[];
  builders: Record<string, unknown>; thali: unknown;
};

export const DEFAULT_SETTINGS: Record<string, unknown> = { cafe: 'Kaadu Café', gstRate: 5, gstMode: 'incl', gstin: '', googleReviewUrl: '', banStart: 21, maxDiscountPct: 25 };

/** Loads the sample menu, places and defaults. Safe to run twice: existing rows are left alone, so owner edits survive a reseed. */
export async function seedMenu(db: Db): Promise<{ items: number }> {
  const m: Menu = JSON.parse(fs.readFileSync(new URL('../data/menu.json', import.meta.url), 'utf8'));
  return tx(db, async (c) => {
    let sort = 0;
    for (const [id, name] of Object.entries(m.cats)) await c.query('insert into menu_category (id, name, sort) values ($1, $2, $3) on conflict (id) do nothing', [id, name, sort++]);
    for (const i of m.menu) {
      await c.query(
        `insert into menu_item (id, category_id, name, name_kn, description, price_paise, was_price_paise, veg, prep_min, eat_min, is_pack, spice, allergens, includes, popular, chef_pick)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) on conflict (id) do nothing`,
        [i.id, i.cat, i.name, i.kn ?? null, i.desc ?? '', i.price * 100, i.was ? i.was * 100 : null, i.veg !== false, i.prep, i.eat, !!i.pack, i.spice ?? 0, i.allergens ?? [], i.includes ?? [], !!i.pop, !!i.chef]);
    }
    for (const s of m.sets) await c.query('insert into group_set (id, name, description, price_paise, prep_min, eat_min) values ($1,$2,$3,$4,$5,$6) on conflict (id) do nothing', [s.id, s.name, s.desc ?? '', s.price * 100, s.prep, s.eat]);
    let n = 0;
    for (const t of m.tables) await c.query("insert into place (id, kind, label, sort) values ($1, 'table', $2, $3) on conflict (id) do nothing", [t, t, n++]);
    for (const b of m.bays) await c.query("insert into place (id, kind, label, sort) values ($1, 'bay', $2, $3) on conflict (id) do nothing", [b, 'Parking ' + b, n++]);
    await c.query("insert into place (id, kind, label, sort) values ('COUNTER', 'counter', 'Counter', $1), ('GRP', 'group', 'Bus group', $2) on conflict (id) do nothing", [n++, n++]);
    for (const [k, v] of Object.entries(m.builders)) await c.query('insert into builder_def (key, def) values ($1, $2) on conflict (key) do nothing', [k, JSON.stringify(v)]);
    await c.query("insert into builder_def (key, def) values ('thali', $1) on conflict (key) do nothing", [JSON.stringify(m.thali)]);
    // sample stock for the packaged goods; real numbers come from the processing unit
    for (const [id, stock, batch, shelf] of [['chips', 24, 'BC-1102', 60], ['jackfruit', 8, 'JH-0420', 25], ['pickle', 15, 'MP-0311', 180]] as const)
      await c.query('insert into pack_stock (item_id, stock, batch, shelf_days, made_on) values ($1,$2,$3,$4,current_date) on conflict (item_id) do nothing', [id, stock, batch, shelf]);
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) await c.query('insert into setting (key, value) values ($1, $2) on conflict (key) do nothing', [k, JSON.stringify(v)]);
    return { items: m.menu.length };
  });
}

/** Creates the first owner if none exists. The PIN comes from the caller; nothing is ever printed or defaulted here. */
export async function ensureOwner(db: Db, handle: string, name: string, pin: string): Promise<boolean> {
  const bad = pinProblem(pin);
  if (bad) throw new Error(bad);
  const has = await db.query("select 1 from staff_user where role = 'owner' limit 1");
  if (has.rowCount) return false;
  await db.query("insert into staff_user (handle, name, role, pin_hash) values ($1, $2, 'owner', $3)", [handle, name, await hashPin(pin)]);
  return true;
}
