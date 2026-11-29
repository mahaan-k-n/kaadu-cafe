import type { FastifyInstance } from 'fastify';
import { audit } from '../audit.ts';
import { HttpError, bad, obj, str } from '../http.ts';
import { need, FRONT, STAFF } from '../guards.ts';
import { billPreview, cleanDiscount, cleanPayments, counterSale, settle, stepBack, viewBill } from '../billing.ts';
import type { PayMode, Tender } from '../billing.ts';
import { cleanCart } from '../orders.ts';
import { dayReport } from '../report.ts';
import type { App } from '../app.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function tender(b: Record<string, unknown>): Tender {
  if (b.payments !== undefined) return cleanPayments(b.payments);
  if (b.mode === undefined) throw bad('invalid', 'Say how the bill was paid');
  if (typeof b.mode !== 'string' || !['cash', 'upi', 'card'].includes(b.mode)) throw bad('invalid', 'payment mode must be cash, upi or card');
  const ref = b.ref === undefined ? '' : str(b.ref, 'ref', 0, 30);
  return { single: b.mode as PayMode, ref };
}
const reasonOf = (b: Record<string, unknown>) => (b.reason === undefined || b.reason === null ? null : str(b.reason, 'reason', 0, 200));

/** Money: previewing a bill, settling a table or bay, counter sales, the day's report and receipts. */
export async function billingRoutes(app0: FastifyInstance): Promise<void> {
  const app = app0 as App;

  app.get('/api/staff/bills/preview', { onRequest: need(...FRONT) }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const place = str(q.place, 'place', 1, 16);
    const disc = q.type ? cleanDiscount({ type: q.type, value: Number(q.value) }) : null;
    return billPreview(app.db, place, disc);
  });

  app.post('/api/staff/bills', { onRequest: need(...FRONT) }, async (req, reply) => {
    const b = obj(req.body);
    const orderId = b.orderId === undefined ? undefined : str(b.orderId, 'orderId', 36, 36);
    if (orderId !== undefined && !UUID.test(orderId)) throw bad('invalid', 'orderId is not valid');
    const out = await settle(app.db, { idem: str(b.idem, 'idem', 8, 80), place: str(b.place, 'place', 1, 16), ...(orderId ? { orderId } : {}), payments: tender(b), discount: cleanDiscount(b.discount), reason: reasonOf(b), actor: req.user! });
    if (!out.replayed) await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'bill.create', entity: 'bill', entityId: out.bill.no, detail: { place: out.bill.place, total: out.bill.total, discount: out.bill.discount, reason: out.bill.discountReason }, ip: req.ip });
    reply.status(out.replayed ? 200 : 201);
    return out;
  });

  app.post('/api/staff/counter-sale', { onRequest: need(...FRONT) }, async (req, reply) => {
    const b = obj(req.body);
    const phone = b.phone === undefined || b.phone === null ? '' : str(b.phone, 'phone', 0, 10);
    if (phone && !/^[6-9][0-9]{9}$/.test(phone)) throw bad('invalid_phone', 'Please enter a 10-digit mobile number');
    const note = b.note === undefined || b.note === null ? '' : str(b.note, 'note', 0, 200);
    const out = await counterSale(app.db, { idem: str(b.idem, 'idem', 8, 80), items: cleanCart(b.items), note, phone, payments: tender(b), discount: cleanDiscount(b.discount), reason: reasonOf(b), actor: req.user! });
    if (!out.replayed) await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'bill.create', entity: 'bill', entityId: out.bill.no, detail: { place: 'COUNTER', total: out.bill.total, discount: out.bill.discount, reason: out.bill.discountReason }, ip: req.ip });
    reply.status(out.replayed ? 200 : 201);
    return out;
  });

  app.get('/api/staff/bills/:no', { onRequest: need(...FRONT) }, async (req) => {
    const bill = await viewBill(app.db, (req.params as { no: string }).no.slice(0, 20));
    if (!bill) throw new HttpError(404, 'not_found', 'Bill not found');
    return { bill };
  });

  app.get('/api/staff/bills', { onRequest: need('billing', 'owner') }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const day = q.day && DAY.test(q.day) ? q.day : null;
    const r = await app.db.query<{ no: string }>(`select no from bill where (issued_at at time zone (select timezone from venue where id = 1))::date = coalesce($1::date, (now() at time zone (select timezone from venue where id = 1))::date) order by issued_at limit 500`, [day]);
    const out = []; for (const x of r.rows) out.push(await viewBill(app.db, x.no));
    return { bills: out };
  });

  app.get('/api/staff/report', { onRequest: need('billing', 'owner') }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    return dayReport(app.db, q.day && DAY.test(q.day) ? q.day : undefined);
  });

  app.post('/api/staff/orders/:id/back', { onRequest: need(...STAFF) }, async (req) => {
    const id = (req.params as { id: string }).id;
    if (!UUID.test(id)) throw new HttpError(404, 'not_found', 'Order not found');
    await stepBack(app.db, id);
    return { ok: true };
  });

  // A guest's own receipt, once their order is paid. Contact details and staff notes are left out.
  app.get('/api/orders/:id/receipt', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!UUID.test(id)) throw new HttpError(404, 'not_found', 'Order not found');
    const r = await app.db.query<{ bill_no: string | null }>('select bill_no from orders where id = $1', [id]);
    if (!r.rows[0]) throw new HttpError(404, 'not_found', 'Order not found');
    if (!r.rows[0].bill_no) throw new HttpError(404, 'no_receipt', 'This order has not been billed yet');
    reply.header('cache-control', 'no-store');
    return { bill: await viewBill(app.db, r.rows[0].bill_no, true) };
  });
}
