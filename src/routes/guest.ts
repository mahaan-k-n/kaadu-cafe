import type { FastifyInstance, FastifyReply } from 'fastify';
import { bad, HttpError, obj, str } from '../http.ts';
import { loadCatalog } from '../items.ts';
import { cleanCart, cleanGroup, placeOrder, quote, viewOrder } from '../orders.ts';
import type { OrderView } from '../orders.ts';
import { verifyPlaceToken } from '../qr.ts';
import { Limiter } from '../limits.ts';
import { announce, changes } from '../events.ts';
import type { App } from '../app.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PUBLIC_SETTINGS = ['cafe', 'gstRate', 'gstMode', 'banStart', 'ordersOpen', 'googleReviewUrl'];

/** Everything a guest's phone may do. No login: a guest proves where they are with the signed code printed on the table or bay. */
export async function guestRoutes(app0: FastifyInstance): Promise<void> {
  const app = app0 as App;
  const orderLimit = new Limiter(app.config.guestOrdersPerMinute, 60_000);
  const streams = new Map<string, number>();   // open live-status connections per phone, so one device cannot hold hundreds
  const quoteLimit = new Limiter(app.config.guestOrdersPerMinute * 6, 60_000);

  const placeFromToken = async (t: unknown) => {
    if (typeof t !== 'string') throw bad('invalid', 'The table or bay code is missing');
    const id = verifyPlaceToken(t, app.config.qrSecret);
    if (!id) throw new HttpError(403, 'bad_code', 'This code is not valid. Please scan the code on your table or bay again.');
    const r = await app.db.query<{ id: string; kind: string; label: string }>('select id, kind, label from place where id = $1 and active', [id]);
    if (!r.rows[0] || r.rows[0].kind === 'counter') throw new HttpError(403, 'bad_code', 'This code is not valid. Please scan the code on your table or bay again.');
    return r.rows[0];
  };

  app.get('/api/menu', async (_req, reply) => {
    const cat = await loadCatalog(app.db);
    const [cats, st, stock] = await Promise.all([
      app.db.query('select id, name from menu_category order by sort'),
      app.db.query('select key, value from setting where key = any($1)', [PUBLIC_SETTINGS]),
      app.db.query<{ item_id: string; stock: number }>('select item_id, stock from pack_stock'),
    ]);
    const stockOf = new Map(stock.rows.map((s) => [s.item_id, s.stock]));
    const full = await app.db.query('select id, was_price_paise, spice, allergens, includes, popular, chef_pick, back_at from menu_item');
    const extra = new Map(full.rows.map((r) => [r.id, r]));
    const items = [...cat.items.values()].filter((i) => i.active).map((i) => {
      const x = extra.get(i.id);
      return { id: i.id, name: i.name, nameKn: i.kn, desc: i.desc, pricePaise: i.price, wasPricePaise: x?.was_price_paise ?? null, cat: i.cat, veg: i.veg, prep: i.prep, eat: i.eat, pack: i.pack,
        spice: x?.spice ?? 0, allergens: x?.allergens ?? [], includes: x?.includes ?? [], popular: !!x?.popular, chefPick: !!x?.chef_pick, soldOut: i.soldOut, backAt: i.backAt,
        ...(i.pack ? { stock: stockOf.get(i.id) ?? 0 } : {}) };
    });
    reply.header('cache-control', 'no-cache');
    return {
      categories: cats.rows, items,
      sets: [...cat.sets.values()].map((s) => ({ id: s.id, name: s.name, desc: s.desc, pricePaise: s.price, prep: s.prep, eat: s.eat })),
      builders: cat.builders, thali: cat.thali,
      settings: Object.fromEntries(st.rows.map((r) => [r.key, r.value])),
    };
  });

  app.get('/api/place', async (req) => {
    const p = await placeFromToken((req.query as Record<string, unknown>).t);
    const calls = await app.db.query<{ kind: string }>('select kind from call where place_id = $1 and done_at is null', [p.id]);
    return { place: p, openCalls: calls.rows.map((c) => c.kind) };
  });

  // The guest opened the page at this table: staff see it as "browsing" for a few minutes.
  app.post('/api/scan', async (req) => {
    if (!quoteLimit.allow('s:' + req.ip)) throw new HttpError(429, 'slow_down', 'Too many requests. Please wait a moment.');
    const p = await placeFromToken(obj(req.body).t);
    await app.db.query('insert into place_state (place_id, scan_at) values ($1, now()) on conflict (place_id) do update set scan_at = now()', [p.id]);
    announce('floor');
    return { ok: true };
  });

  // "Call a waiter", water, napkins, the bill. A repeat press while one is open changes nothing.
  app.post('/api/calls', async (req) => {
    const b = obj(req.body);
    if (!orderLimit.allow('c:' + req.ip)) throw new HttpError(429, 'slow_down', 'Please wait a moment before asking again.');
    const p = await placeFromToken(b.t);
    const kind = b.kind === undefined ? 'waiter' : b.kind;
    if (typeof kind !== 'string' || !['waiter', 'water', 'napkins', 'bill'].includes(kind)) throw bad('invalid', 'kind must be waiter, water, napkins or bill');
    const r = await app.db.query('insert into call (place_id, kind) values ($1, $2) on conflict (place_id, kind) where done_at is null do nothing returning id', [p.id, kind]);
    if (r.rowCount) announce('floor');
    return { ok: true, already: !r.rowCount };
  });

  app.post('/api/quote', async (req) => {
    if (!quoteLimit.allow('q:' + req.ip)) throw new HttpError(429, 'slow_down', 'Too many requests. Please wait a moment.');
    const b = obj(req.body);
    const p = await placeFromToken(b.t);
    return quote(app.db, b.items, p.kind);
  });

  app.post('/api/orders', async (req, reply) => {
    const b = obj(req.body);
    if (!orderLimit.allow('o:' + req.ip)) throw new HttpError(429, 'slow_down', 'Too many orders from this phone. Please wait a minute.');
    const p = await placeFromToken(b.t);
    const idem = str(b.idem, 'idem', 8, 80);
    const mode = b.mode === 'take' ? 'take' : b.mode === 'dine' || b.mode === undefined ? 'dine' : (() => { throw bad('invalid', 'mode must be dine or take'); })();
    const note = b.note === undefined || b.note === null ? '' : str(b.note, 'note', 0, 200);
    const car = b.car === undefined || b.car === null ? '' : str(b.car, 'car', 0, 40);
    const phone = b.phone === undefined || b.phone === null ? '' : str(b.phone, 'phone', 0, 10);
    if (phone && !/^[6-9][0-9]{9}$/.test(phone)) throw bad('invalid_phone', 'Please enter a 10-digit mobile number');
    const budget = b.budget === undefined || b.budget === null ? 0 : b.budget;
    if (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 0 || budget > 240) throw bad('invalid', 'budget must be minutes from 0 to 240');
    const out = await placeOrder(app.db, { placeId: p.id, mode, idem, note, car, budget, phone, items: cleanCart(b.items), source: 'guest', group: cleanGroup(b.group) });
    const order = await viewOrder(app.db, out.id);
    reply.status(out.replayed ? 200 : 201);
    return { order, replayed: out.replayed };
  });

  // The order id is a random UUID: knowing it is the right to see that order (and nothing else).
  const need = async (id: string): Promise<OrderView> => {
    if (!UUID.test(id)) throw new HttpError(404, 'not_found', 'Order not found');
    const o = await viewOrder(app.db, id);
    if (!o) throw new HttpError(404, 'not_found', 'Order not found');
    return o;
  };
  const guestView = (o: OrderView) => ({ ...o });

  app.get('/api/orders/:id', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return { order: guestView(await need((req.params as { id: string }).id)) };
  });

  // Live status over Server-Sent Events. The phone falls back to polling the route above if this drops.
  app.get('/api/orders/:id/stream', async (req, reply: FastifyReply) => {
    const id = (req.params as { id: string }).id;
    if ((streams.get(req.ip) ?? 0) >= 6) throw new HttpError(429, 'slow_down', 'Too many open connections from this phone.');
    let last = JSON.stringify(guestView(await need(id)));
    reply.hijack();
    streams.set(req.ip, (streams.get(req.ip) ?? 0) + 1);
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(`retry: 3000\nevent: order\ndata: ${last}\n\n`);
    let closed = false; let busy = false;
    const push = async () => {
      if (closed || busy) return; busy = true;
      try {
        const o = await viewOrder(app.db, id); if (!o) return end();
        const s = JSON.stringify(guestView(o));
        if (s !== last) { last = s; res.write(`event: order\ndata: ${s}\n\n`); }
        if (['served', 'paid', 'cancelled'].includes(o.status)) end();
      } catch { /* a missed push is repaired by the next change, the next tick, or the phone's poll */ } finally { busy = false; }
    };
    const onChange = (k: string) => { if (k === 'orders') void push(); };
    const tick = setInterval(() => { if (!closed) { void push(); res.write(': keep-alive\n\n'); } }, 20_000);
    const end = () => { if (closed) return; closed = true; const n = (streams.get(req.ip) ?? 1) - 1; if (n <= 0) streams.delete(req.ip); else streams.set(req.ip, n); clearInterval(tick); changes.off('change', onChange); res.end(); };
    changes.on('change', onChange);
    req.raw.on('close', end);
  });
}
