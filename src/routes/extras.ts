import type { FastifyInstance } from 'fastify';
import { audit } from '../audit.ts';
import { HttpError, bad, obj, str } from '../http.ts';
import { need, FRONT, STAFF } from '../guards.ts';
import { addBus, arriveBus, busNotice, cancelBus, driverLedger, listBuses, sendBus } from '../buses.ts';
import { rush, forecast } from '../rush.ts';
import { logReceipt, redeemReward, reviewSummary, rewardState, submitReview } from '../extras.ts';
import { venueDay } from '../orders.ts';
import { Limiter } from '../limits.ts';
import type { App } from '../app.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uid = (v: unknown) => { if (typeof v !== 'string' || !UUID.test(v)) throw new HttpError(404, 'not_found', 'Not found'); return v; };
const phoneOf = (v: unknown) => { const p = typeof v === 'string' ? v.replace(/\D/g, '').slice(-10) : ''; if (!/^[6-9][0-9]{9}$/.test(p)) throw bad('invalid_phone', 'Enter a 10-digit mobile number'); return p; };

/** Buses and groups, the rush meter, reward stamps, reviews and receipts. */
export async function extrasRoutes(app0: FastifyInstance): Promise<void> {
  const app = app0 as App;
  const lim = new Limiter(app.config.guestOrdersPerMinute * 2, 60_000);
  const slow = (req: { ip: string }, k: string) => { if (!lim.allow(k + req.ip)) throw new HttpError(429, 'slow_down', 'Too many requests. Please wait a moment.'); };

  // ── public heads-ups ──
  app.get('/api/bus-notice', async (_req, reply) => { reply.header('cache-control', 'no-cache'); return { notice: await busNotice(app.db) }; });
  app.get('/api/rush', async (_req, reply) => { reply.header('cache-control', 'no-cache'); const r = await rush(app.db); return { score: r.score, level: r.level, wait: r.wait, backlog: r.backlog }; });

  // ── buses (staff) ──
  app.get('/api/staff/buses', { onRequest: need(...STAFF) }, async () => ({ buses: await listBuses(app.db) }));
  app.post('/api/staff/buses', { onRequest: need(...FRONT) }, async (req, reply) => {
    const b = obj(req.body);
    const id = await addBus(app.db, { name: b.name, vehicle: b.vehicle, driver: b.driver, headcount: b.headcount, setId: b.setId, etaMin: b.etaMin }, req.user!.id);
    reply.status(201); return { id, buses: await listBuses(app.db) };
  });
  app.post('/api/staff/buses/:id/send', { onRequest: need(...FRONT) }, async (req) => { await sendBus(app.db, uid((req.params as { id: string }).id), req.user!.id); return { buses: await listBuses(app.db) }; });
  app.post('/api/staff/buses/:id/arrive', { onRequest: need(...FRONT) }, async (req) => { await arriveBus(app.db, uid((req.params as { id: string }).id), req.user!.id); return { buses: await listBuses(app.db) }; });
  app.post('/api/staff/buses/:id/cancel', { onRequest: need(...FRONT) }, async (req) => { await cancelBus(app.db, uid((req.params as { id: string }).id)); return { buses: await listBuses(app.db) }; });
  app.get('/api/staff/drivers', { onRequest: need('billing', 'owner') }, async () => ({ drivers: await driverLedger(app.db) }));

  // ── rush ──
  app.get('/api/staff/rush', { onRequest: need(...STAFF) }, async () => rush(app.db));
  app.get('/api/staff/forecast', { onRequest: need('billing', 'owner') }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const day = q.day !== undefined ? Number(q.day) : new Date(`${await venueDay(app.db)}T12:00:00Z`).getUTCDay();
    if (!Number.isInteger(day) || day < 0 || day > 6) throw bad('invalid', 'day must be 0 (Sunday) to 6 (Saturday)');
    const ban = Number((await app.db.query<{ value: unknown }>("select value from setting where key = 'banStart'")).rows[0]?.value ?? 21);
    return { day, banStart: ban, hours: forecast(day, ban), basis: 'model' };
  });

  // ── rewards ──
  // A guest sees their stamp card through an order of theirs (the order id is the proof), not by typing any phone number.
  app.get('/api/orders/:id/reward', async (req, reply) => {
    const id = uid((req.params as { id: string }).id);
    const o = (await app.db.query<{ phone: string; reward_visits: number | null; reward_earned: boolean | null }>('select phone, reward_visits, reward_earned from orders where id = $1', [id])).rows[0];
    if (!o) throw new HttpError(404, 'not_found', 'Order not found');
    reply.header('cache-control', 'no-store');
    if (!o.phone) return { reward: null };
    return { reward: { ...(await rewardState(app.db, o.phone)), earnedNow: !!o.reward_earned, thisVisit: o.reward_visits } };
  });
  app.get('/api/staff/rewards', { onRequest: need(...FRONT) }, async (req) => ({ reward: await rewardState(app.db, phoneOf((req.query as Record<string, unknown>).phone)) }));
  // Everyone with a stamp card, most recent first: the "Guests & rewards" table.
  app.get('/api/staff/customers', { onRequest: need(...FRONT) }, async () => {
    const r = await app.db.query('select phone, visits, redeemed, last_at from customer order by last_at desc nulls last, phone limit 200');
    return { customers: r.rows.map((c) => ({ phone: c.phone, visits: c.visits, redeemed: c.redeemed, lastAt: c.last_at ? c.last_at.toISOString() : null })) };
  });
  app.post('/api/staff/rewards/redeem', { onRequest: need(...FRONT) }, async (req) => {
    const phone = phoneOf(obj(req.body).phone);
    if (!(await redeemReward(app.db, phone))) throw new HttpError(409, 'no_reward', 'No reward available for this number');
    await audit(app.db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'reward.redeem', entity: 'customer', entityId: phone.slice(0, 2) + '******' + phone.slice(-2), ip: req.ip });
    return { ok: true, reward: await rewardState(app.db, phone) };
  });

  // ── reviews ──
  app.post('/api/orders/:id/review', async (req, reply) => {
    slow(req, 'rv:');
    const b = obj(req.body);
    const out = await submitReview(app.db, uid((req.params as { id: string }).id), b.stars, b.text);
    reply.status(out.already ? 200 : 201); return out;
  });
  app.get('/api/staff/reviews', { onRequest: need('billing', 'owner') }, async () => reviewSummary(app.db));

  // ── receipts (logged, not sent) ──
  app.post('/api/orders/:id/receipt/send', async (req) => { slow(req, 'rc:'); const b = obj(req.body); return logReceipt(app.db, uid((req.params as { id: string }).id), b.channel, b.to); });
  app.get('/api/staff/orders/:id/receipts', { onRequest: need(...STAFF) }, async (req) => {
    const r = await app.db.query('select id, channel, to_addr, status, created_at from receipt_log where order_id = $1 order by id', [uid((req.params as { id: string }).id)]);
    return { receipts: r.rows.map((x) => ({ id: x.id, channel: x.channel, to: x.to_addr, status: x.status, at: x.created_at.toISOString() })) };
  });
  void str;
}
