import type { FastifyInstance, FastifyReply } from 'fastify';
import { audit } from '../audit.ts';
import { HttpError, bad, obj, str } from '../http.ts';
import { need, FRONT, STAFF } from '../guards.ts';
import { ackOrder, advanceOrder, assignOrder, cancelOrder, viewOpenOrders, withPhones } from '../orders.ts';
import { floor } from '../floor.ts';
import { listBuses } from '../buses.ts';
import { announce, changes } from '../events.ts';
import type { App } from '../app.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const oid = (req: { params: unknown }) => { const id = (req.params as { id: string }).id; if (!UUID.test(id)) throw new HttpError(404, 'not_found', 'Order not found'); return id; };

/** The kitchen screen, the floor view for waiters, and the live feed that keeps both fresh. */
export async function kitchenRoutes(app0: FastifyInstance): Promise<void> {
  const app = app0 as App;

  // Kitchen board: what is open, oldest first, with live ETAs. The "ready" column is the pick-up bell.
  app.get('/api/staff/kitchen', { onRequest: need(...STAFF) }, async () => {
    const orders = await withPhones(app.db, await viewOpenOrders(app.db));
    return { orders, columns: { new: orders.filter((o) => o.status === 'new'), cooking: orders.filter((o) => o.status === 'cooking'), ready: orders.filter((o) => o.status === 'ready') } };
  });

  app.post('/api/staff/orders/:id/advance', { onRequest: need(...STAFF) }, async (req) => {
    const b = req.body === undefined || req.body === null ? {} : obj(req.body);
    const from = b.from === undefined ? undefined : str(b.from, 'from', 3, 10);
    return { order: await advanceOrder(app.db, oid(req), req.user!, from) };
  });

  app.post('/api/staff/orders/:id/ack', { onRequest: need(...STAFF) }, async (req) => { await ackOrder(app.db, oid(req)); return { ok: true }; });

  app.post('/api/staff/orders/:id/assign', { onRequest: need(...FRONT) }, async (req) => {
    const b = obj(req.body);
    const id = oid(req); const place = str(b.place, 'place', 1, 16);
    const order = await assignOrder(app.db, id, place);
    await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'order.assign', entity: 'order', entityId: id, detail: { place }, ip: req.ip });
    return { order };
  });

  app.post('/api/staff/orders/:id/cancel', { onRequest: need('billing', 'owner') }, async (req) => {
    const b = obj(req.body);
    const id = oid(req); const reason = str(b.reason, 'reason', 3, 200);
    const order = await cancelOrder(app.db, id);
    await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'order.cancel', entity: 'order', entityId: id, detail: { reason }, ip: req.ip });
    return { order };
  });

  app.get('/api/staff/floor', { onRequest: need(...STAFF) }, async () => {
    const f = await floor(app.db);
    for (const b of (await listBuses(app.db)).filter((x) => x.due)) f.alerts.push({ key: 'b' + b.id, place: 'GRP', kind: 'bus', message: `Bus ${b.vehicle || b.name} (${b.headcount} people) arrives in`, mins: b.mins });
    f.alerts.sort((a, b) => b.mins - a.mins);
    return f;
  });

  app.post('/api/staff/calls/answer', { onRequest: need(...STAFF) }, async (req) => {
    const b = obj(req.body);
    const place = str(b.place, 'place', 1, 16);
    const kind = b.kind === undefined ? null : str(b.kind, 'kind', 3, 10);
    const r = await app.db.query('update call set done_at = now(), done_by = $3 where place_id = $1 and done_at is null and ($2::text is null or kind = $2) returning id', [place, kind, req.user!.id]);
    if (r.rowCount) announce('floor');
    return { answered: r.rowCount };
  });

  // A table is cleared and ready for the next guests.
  app.post('/api/staff/places/:id/cleared', { onRequest: need(...STAFF) }, async (req) => {
    const id = (req.params as { id: string }).id.slice(0, 16);
    const r = await app.db.query('update place_state set clearing_at = null, scan_at = null where place_id = $1 returning place_id', [id]);
    if (r.rowCount) announce('floor');
    return { ok: true };
  });

  // Live feed for staff screens. It only says "something changed: ask again", so a missed message can never leave a screen wrong for long.
  const open = new Map<string, number>();
  app.get('/api/staff/stream', { onRequest: need(...STAFF) }, async (req, reply: FastifyReply) => {
    const uid = req.user!.id;
    if ((open.get(uid) ?? 0) >= 5) throw new HttpError(429, 'slow_down', 'Too many open screens for this login.');
    open.set(uid, (open.get(uid) ?? 0) + 1);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 3000\nevent: hello\ndata: {}\n\n');
    let closed = false; let timer: NodeJS.Timeout | null = null; const dirty = new Set<string>();
    const flush = () => { timer = null; if (closed || !dirty.size) return; res.write(`event: change\ndata: ${JSON.stringify([...dirty])}\n\n`); dirty.clear(); };
    const onChange = (k: string) => { dirty.add(k); if (!timer) timer = setTimeout(flush, 150); };   // a burst of changes becomes one message
    // every heartbeat re-checks the login: a revoked, expired or deactivated session stops receiving data
    const beat = setInterval(async () => {
      if (closed) return;
      try {
        const ok = await app.db.query('select 1 from session s join staff_user u on u.id = s.user_id where s.id = $1 and s.revoked_at is null and s.expires_at > now() and u.active', [req.user!.sessionId]);
        if (!ok.rowCount) { res.write('event: bye\ndata: {}\n\n'); end(); return; }
        res.write(': keep-alive\n\n');
      } catch { /* a database blip must not drop a live screen; the next beat checks again */ }
    }, app.config.streamCheckMs);
    const end = () => { if (closed) return; closed = true; clearInterval(beat); if (timer) clearTimeout(timer); changes.off('change', onChange); const n = (open.get(uid) ?? 1) - 1; if (n <= 0) open.delete(uid); else open.set(uid, n); res.end(); };
    changes.on('change', onChange);
    req.raw.on('close', end);
  });
  void bad;
}
