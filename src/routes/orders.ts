import type { FastifyInstance } from 'fastify';
import { audit } from '../audit.ts';
import { bad, HttpError, obj, str } from '../http.ts';
import { need, FRONT, STAFF } from '../guards.ts';
import { cleanCart, cleanGroup, placeOrder, venueDay, viewDay, viewOrder, withPhones } from '../orders.ts';
import { signPlace } from '../qr.ts';
import type { App } from '../app.ts';

/** Staff side of the order loop: seeing orders, taking one for a guest, and printing the codes for tables and bays. */
export async function orderRoutes(app0: FastifyInstance): Promise<void> {
  const app = app0 as App;

  // Today's orders, newest last. Capped, because a café day is a few hundred orders, not thousands.
  app.get('/api/staff/orders', { onRequest: need(...STAFF) }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const day = q.day && /^\d{4}-\d{2}-\d{2}$/.test(q.day) ? q.day : await venueDay(app.db);
    return { day, orders: await withPhones(app.db, await viewDay(app.db, day)) };
  });

  app.get('/api/staff/orders/:id', { onRequest: need(...STAFF) }, async (req) => {
    const id = (req.params as { id: string }).id;
    const o = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? await viewOrder(app.db, id) : null;
    if (!o) throw new HttpError(404, 'not_found', 'Order not found');
    return { order: o };
  });

  // A waiter or the counter keys in an order for a guest (a phone that cannot scan, an elderly guest, a walk-in).
  app.post('/api/staff/orders', { onRequest: need(...FRONT) }, async (req, reply) => {
    const b = obj(req.body);
    const place = str(b.place, 'place', 1, 16);
    const idem = str(b.idem, 'idem', 8, 80);
    const mode = b.mode === 'take' ? 'take' : 'dine';
    const note = b.note === undefined || b.note === null ? '' : str(b.note, 'note', 0, 200);
    const car = b.car === undefined || b.car === null ? '' : str(b.car, 'car', 0, 40);
    const phone = b.phone === undefined || b.phone === null ? '' : str(b.phone, 'phone', 0, 10);
    if (phone && !/^[6-9][0-9]{9}$/.test(phone)) throw bad('invalid_phone', 'Please enter a 10-digit mobile number');
    const out = await placeOrder(app.db, { placeId: place, mode, idem, note, car, budget: 0, phone, items: cleanCart(b.items), source: 'staff', createdBy: req.user!.id, group: cleanGroup(b.group) });
    if (!out.replayed) await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'order.create', entity: 'order', entityId: out.id, detail: { place }, ip: req.ip });
    reply.status(out.replayed ? 200 : 201);
    return { order: await viewOrder(app.db, out.id), replayed: out.replayed };
  });

  // The signed codes to print and stick on tables and bays. Owner only: anyone holding a code can order from that place.
  app.get('/api/staff/qr', { onRequest: need('owner') }, async () => {
    const r = await app.db.query<{ id: string; kind: string; label: string }>("select id, kind, label from place where active and kind <> 'counter' order by sort, id");
    return { places: r.rows.map((p) => ({ ...p, token: signPlace(p.id, app.config.qrSecret), path: `/o/${encodeURIComponent(signPlace(p.id, app.config.qrSecret))}` })) };
  });
}
