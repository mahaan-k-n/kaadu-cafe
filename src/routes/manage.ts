import type { FastifyInstance } from 'fastify';
import { audit } from '../audit.ts';
import { HttpError, bad, obj, str } from '../http.ts';
import { need, STAFF } from '../guards.ts';
import { announce } from '../events.ts';
import { tx } from '../db.ts';
import { venueDay } from '../orders.ts';
import { floor } from '../floor.ts';
import type { App } from '../app.ts';

type Rule = (v: unknown) => unknown;
const num = (min: number, max: number): Rule => (v) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad('invalid', `must be a number from ${min} to ${max}`); return v; };
const text = (max: number): Rule => (v) => { if (typeof v !== 'string' || v.length > max) throw bad('invalid', `must be text up to ${max} characters`); return v.trim(); };
/** The settings an owner may change, each with its own check. Anything else is refused. */
const SETTINGS: Record<string, Rule> = {
  cafe: (v) => { const s = text(60)(v) as string; if (!s) throw bad('invalid', 'cannot be empty'); return s; },
  gstRate: num(0, 28),
  gstMode: (v) => { if (v !== 'incl' && v !== 'excl') throw bad('invalid', 'must be incl or excl'); return v; },
  gstin: (v) => { const s = (text(15)(v) as string).toUpperCase(); if (s && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(s)) throw bad('invalid', 'is not a valid GSTIN'); return s; },
  googleReviewUrl: (v) => { const s = text(300)(v) as string; if (s && !/^https:\/\/[^\s]+$/.test(s)) throw bad('invalid', 'must be a https link'); return s; },
  banStart: num(17, 23), maxDiscountPct: num(0, 100),
  ordersOpen: (v) => { if (typeof v !== 'boolean') throw bad('invalid', 'must be true or false'); return v; },
};

/** Running the café: menu edits, settings, packaged-goods stock, and the owner's overview. */
export async function manageRoutes(app0: FastifyInstance): Promise<void> {
  const app = app0 as App;

  app.get('/api/staff/menu', { onRequest: need(...STAFF) }, async () => {
    const r = await app.db.query('select id, category_id, name, price_paise, was_price_paise, prep_min, eat_min, is_pack, sold_out, back_at, active from menu_item order by category_id, name');
    return { items: r.rows.map((i) => ({ id: i.id, cat: i.category_id, name: i.name, pricePaise: i.price_paise, wasPricePaise: i.was_price_paise, prep: Number(i.prep_min), eat: Number(i.eat_min), pack: i.is_pack, soldOut: i.sold_out, backAt: i.back_at, active: i.active })) };
  });

  // The kitchen can mark a dish sold out or back; only the owner changes prices, times or what is on the menu.
  app.patch('/api/staff/menu/:id', { onRequest: need('kitchen', 'owner') }, async (req) => {
    const id = (req.params as { id: string }).id.slice(0, 40), b = obj(req.body);
    const sets: string[] = [], vals: unknown[] = [id]; const changed: Record<string, unknown> = {};
    const put = (col: string, key: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); changed[key] = v; };
    const ownerOnly = ['pricePaise', 'name', 'active', 'prep', 'eat'];
    if (req.user!.role !== 'owner' && ownerOnly.some((k) => k in b)) throw new HttpError(403, 'forbidden', 'Only the owner can change prices, times or the menu');
    for (const k of Object.keys(b)) if (![...ownerOnly, 'soldOut', 'backAt'].includes(k)) throw bad('invalid', `Unknown field ${k}`);
    if ('soldOut' in b) { if (typeof b.soldOut !== 'boolean') throw bad('invalid', 'soldOut must be true or false'); put('sold_out', 'soldOut', b.soldOut); if (!b.soldOut) put('back_at', 'backAt', null); }
    if ('backAt' in b) { if (b.backAt !== null && (typeof b.backAt !== 'string' || b.backAt.length > 20)) throw bad('invalid', 'backAt must be short text or null'); if (!('soldOut' in b && b.soldOut === false)) put('back_at', 'backAt', b.backAt); }
    if ('pricePaise' in b) { const p = b.pricePaise; if (typeof p !== 'number' || !Number.isInteger(p) || p < 0 || p > 1_000_000) throw bad('invalid', 'pricePaise must be a whole number of paise'); put('price_paise', 'pricePaise', p); }
    if ('name' in b) { const n = str(b.name, 'name', 1, 120); put('name', 'name', n); }
    if ('active' in b) { if (typeof b.active !== 'boolean') throw bad('invalid', 'active must be true or false'); put('active', 'active', b.active); }
    if ('prep' in b) put('prep_min', 'prep', num(0, 60)(b.prep));
    if ('eat' in b) put('eat_min', 'eat', num(0, 120)(b.eat));
    if (!sets.length) throw bad('invalid', 'Nothing to change');
    const r = await app.db.query(`update menu_item set ${sets.join(', ')}, updated_at = now() where id = $1 returning id`, vals);
    if (!r.rowCount) throw new HttpError(404, 'not_found', 'Dish not found');
    await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'menu.update', entity: 'menu_item', entityId: id, detail: changed, ip: req.ip });
    announce('menu');
    return { ok: true };
  });

  app.get('/api/staff/settings', { onRequest: need('billing', 'owner') }, async () => {
    const r = await app.db.query('select key, value from setting order by key');
    return { settings: Object.fromEntries(r.rows.map((s) => [s.key, s.value])) };
  });
  app.patch('/api/staff/settings', { onRequest: need('owner') }, async (req) => {
    const b = obj(req.body); const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(b)) { const rule = SETTINGS[k]; if (!rule) throw bad('invalid', `Unknown setting ${k}`); try { clean[k] = rule(v); } catch (e) { throw bad('invalid', `${k} ${(e as Error).message}`); } }
    if (!Object.keys(clean).length) throw bad('invalid', 'Nothing to change');
    await tx(app.db, async (c) => { for (const [k, v] of Object.entries(clean)) await c.query('insert into setting (key, value, updated_by) values ($1, $2, $3) on conflict (key) do update set value = $2, updated_at = now(), updated_by = $3', [k, JSON.stringify(v), req.user!.id]); });
    await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'settings.update', entity: 'setting', detail: clean, ip: req.ip });
    announce('menu');
    return { ok: true };
  });

  // ── packaged goods from the processing unit ──
  app.get('/api/staff/supply', { onRequest: need(...STAFF) }, async () => {
    const r = await app.db.query('select s.item_id, m.name, s.stock, s.batch, s.shelf_days, (current_date - s.made_on) as age from pack_stock s join menu_item m on m.id = s.item_id order by m.name');
    return { items: r.rows.map((s) => { const daysLeft = s.shelf_days === null || s.age === null ? null : s.shelf_days - s.age; return { id: s.item_id, name: s.name, stock: s.stock, batch: s.batch, daysLeft, state: s.stock === 0 ? 'out' : daysLeft !== null && daysLeft <= 5 ? 'soon' : 'fresh' }; }) };
  });
  app.post('/api/staff/supply/restock', { onRequest: need('kitchen', 'owner') }, async (req) => {
    const b = obj(req.body);
    const id = str(b.id, 'id', 1, 40), qty = b.qty;
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 10_000) throw bad('invalid', 'qty must be a whole number from 1 to 10000');
    const batch = b.batch === undefined || b.batch === null || b.batch === '' ? null : str(b.batch, 'batch', 1, 14);
    const r = await app.db.query('update pack_stock set stock = stock + $2, batch = coalesce($3, batch), made_on = case when $3::text is null then made_on else current_date end, restocked_at = now(), updated_at = now() where item_id = $1 returning stock', [id, qty, batch]);
    if (!r.rowCount) throw new HttpError(404, 'not_found', 'That is not a packaged item');
    await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'supply.restock', entity: 'pack_stock', entityId: id, detail: { qty, batch }, ip: req.ip });
    announce('menu');
    return { ok: true, stock: r.rows[0].stock };
  });

  // ── the owner's home screen ──
  app.get('/api/staff/overview', { onRequest: need(...STAFF) }, async (req) => {
    const day = await venueDay(app.db), money = req.user!.role === 'owner' || req.user!.role === 'billing';
    const [fl, o, rv] = await Promise.all([floor(app.db),
      app.db.query<{ n: string; sales: string; collect: string }>("select count(*) filter (where status <> 'cancelled') n, coalesce(sum(total_paise) filter (where status = 'paid'),0) sales, coalesce(sum(total_paise) filter (where status in ('new','cooking','ready','served')),0) collect from orders where order_day = $1", [day]),
      app.db.query<{ n: string; avg: string | null }>('select count(*) n, round(avg(stars)::numeric, 1) avg from review')]);
    const tables = fl.places.filter((p) => p.kind === 'table');
    return { busy: tables.filter((p) => p.state !== 'free').length, tables: tables.length, orders: Number(o.rows[0]!.n),
      ...(money ? { sales: Number(o.rows[0]!.sales), toCollect: Number(o.rows[0]!.collect), avg: Number(rv.rows[0]!.avg ?? 0), reviews: Number(rv.rows[0]!.n) } : {}) };
  });
}
