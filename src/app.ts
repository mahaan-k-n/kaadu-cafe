import crypto from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { tx } from './db.ts';
import { audit } from './audit.ts';
import { ROLES, LOCK_AFTER, LOCK_MINUTES, dummyHash, hashPin, newToken, pinProblem, tokenHash, verifyPin } from './auth.ts';
import type { Role } from './auth.ts';
import { HttpError, bad, str, obj } from './http.ts';
import { need } from './guards.ts';
import { guestRoutes } from './routes/guest.ts';
import { orderRoutes } from './routes/orders.ts';
import { kitchenRoutes } from './routes/kitchen.ts';
import { billingRoutes } from './routes/billing.ts';
import { extrasRoutes } from './routes/extras.ts';
import { manageRoutes } from './routes/manage.ts';
import { Limiter } from './limits.ts';
import { webRoutes } from './web.ts';

export type SessionUser = { id: string; handle: string; name: string; role: Role; sessionId: string };

declare module 'fastify' {
  interface FastifyRequest { user: SessionUser | null }
}

export { HttpError, bad, str, obj };

const COOKIE = 'kaadu_sid';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export type App = FastifyInstance & { db: Db; config: Config; routeList: Array<{ method: string; url: string }> };

export async function buildApp(db: Db, config: Config): Promise<App> {
  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : {
      level: config.logLevel,
      redact: ['req.headers.cookie', 'req.headers.authorization'],
      // the query string can hold a phone number or a table token: never write it to the log
      serializers: { req: (r: { method: string; url: string; id: string }) => ({ method: r.method, url: String(r.url).split('?')[0], id: r.id }) },
    },
    genReqId: () => crypto.randomUUID(),
    trustProxy: process.env.TRUST_PROXY === 'true',
    bodyLimit: 64 * 1024,
  }) as unknown as App;
  app.decorate('db', db);
  app.decorate('config', config);
  app.decorateRequest('user', null);
  const routeList: Array<{ method: string; url: string }> = [];
  app.decorate('routeList', routeList);
  app.addHook('onRoute', (r) => { for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') routeList.push({ method: String(m), url: r.url }); });
  await app.register(cookie);

  // --- errors: stable codes, never a stack trace or SQL text to the client ---
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: { code: err.code, message: err.message, ...(err.extra ?? {}) } });
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) req.log.error({ err }, 'unhandled error'); else req.log.info({ err: err.message }, 'client error');
    return reply.status(status).send({ error: { code: status >= 500 ? 'server_error' : 'bad_request', message: status >= 500 ? 'Something went wrong on our side. Please try again.' : 'The request could not be understood.' } });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'not_found', message: 'Not found' } }));

  // --- headers on every response; nothing behind a login is ever cached by a browser or a proxy ---
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    if (config.env === 'production') reply.header('strict-transport-security', 'max-age=15552000');
    const u = req.url;
    if (u.startsWith('/api/staff') || u.startsWith('/api/auth') || u.startsWith('/api/audit')) reply.header('cache-control', 'no-store');
  });

  // --- one address cannot hammer the public read endpoints (menu, order status, receipts, scan) ---
  const publicLimit = new Limiter(config.publicPerMinute, 60_000);
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/staff') || req.url.startsWith('/api/auth') || req.url.startsWith('/api/audit')) return;
    publicLimit.max = config.publicPerMinute;
    if (!publicLimit.allow(req.ip)) throw new HttpError(429, 'slow_down', 'Too many requests. Please wait a moment.');
  });

  // --- CSRF: the session cookie is SameSite=Strict; as a second layer, a browser Origin must match this host on writes ---
  app.addHook('onRequest', async (req) => {
    if (!UNSAFE.has(req.method)) return;
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try { host = new URL(origin).host; } catch { /* invalid origin falls through to the refusal */ }
      if (host !== req.headers.host) throw new HttpError(403, 'bad_origin', 'Cross-site request refused');
    }
  });

  // --- session lookup on every request that carries the cookie ---
  app.addHook('onRequest', async (req) => {
    const raw = req.cookies[COOKIE];
    if (!raw) return;
    const r = await db.query(
      `select s.id as sid, s.last_seen_at, u.id, u.handle, u.name, u.role
         from session s join staff_user u on u.id = s.user_id
        where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()
          and s.last_seen_at > now() - make_interval(hours => $2::int) and u.active`,
      [tokenHash(raw), config.sessionIdleHours]);
    const row = r.rows[0];
    if (!row) return;
    req.user = { id: row.id, handle: row.handle, name: row.name, role: row.role, sessionId: row.sid };
    if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) await db.query('update session set last_seen_at = now() where id = $1', [row.sid]);
  });

  // --- health ---
  app.get('/health', async (_req, reply) => {
    try {
      const r = await db.query('select max(version) as v from schema_migration');
      return { status: 'ok', db: true, migration: r.rows[0]?.v ?? null, uptimeSeconds: Math.round(process.uptime()) };
    } catch {
      return reply.status(503).send({ status: 'down', db: false });
    }
  });

  // --- login throttle per IP (one server process; move to the database if we ever run two) ---
  const tries = new Map<string, { n: number; reset: number }>();
  const throttle = (ip: string) => {
    const now = Date.now(); const t = tries.get(ip);
    if (!t || t.reset < now) { tries.set(ip, { n: 1, reset: now + 60_000 }); return; }
    if (++t.n > config.loginPerMinute) throw new HttpError(429, 'too_many', 'Too many attempts. Wait a minute and try again.');
  };

  const setCookie = (reply: FastifyReply, token: string) => reply.setCookie(COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, path: '/', maxAge: config.sessionAbsoluteHours * 3600,
  });

  app.post('/api/auth/login', async (req, reply) => {
    throttle(req.ip);
    const b = obj(req.body);
    const handle = str(b.handle, 'handle', 2, 24).toLowerCase();
    const pin = typeof b.pin === 'string' ? b.pin : '';
    const wrong = new HttpError(401, 'wrong_login', 'Wrong login or PIN');
    const u = (await db.query('select * from staff_user where handle = $1', [handle])).rows[0];
    if (!u || !u.active) { await verifyPin(pin, await dummyHash()); await audit(db, { action: 'login_failed', detail: { handle }, ip: req.ip }); throw wrong; }
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      await audit(db, { actorId: u.id, actorRole: u.role, action: 'login_blocked', ip: req.ip });
      throw new HttpError(429, 'locked', `Too many wrong PINs. Try again in ${LOCK_MINUTES} minutes or ask the owner.`);
    }
    const ok = await verifyPin(pin, u.pin_hash);
    if (!ok) {
      const r = await db.query(
        `update staff_user set
           locked_until = case when failed_attempts + 1 >= $2 then now() + make_interval(mins => $3::int) else locked_until end,
           failed_attempts = case when failed_attempts + 1 >= $2 then 0 else failed_attempts + 1 end
         where id = $1 returning locked_until`, [u.id, LOCK_AFTER, LOCK_MINUTES]);
      await audit(db, { actorId: u.id, actorRole: u.role, action: 'login_failed', ip: req.ip, detail: { locked: !!r.rows[0]?.locked_until } });
      throw wrong;
    }
    const { token, hash } = newToken();
    await tx(db, async (c) => {
      await c.query('update staff_user set failed_attempts = 0, locked_until = null, last_login_at = now() where id = $1', [u.id]);
      await c.query('insert into session (user_id, token_hash, expires_at, ip, user_agent) values ($1, $2, now() + make_interval(hours => $3::int), $4, $5)',
        [u.id, hash, config.sessionAbsoluteHours, req.ip, String(req.headers['user-agent'] ?? '').slice(0, 200)]);
      await audit(c, { actorId: u.id, actorRole: u.role, action: 'login', ip: req.ip });
    });
    setCookie(reply, token);
    return { user: { id: u.id, handle: u.handle, name: u.name, role: u.role } };
  });

  app.post('/api/auth/logout', { onRequest: need() }, async (req, reply) => {
    await db.query('update session set revoked_at = now() where id = $1', [req.user!.sessionId]);
    await audit(db, { actorId: req.user!.id, actorRole: req.user!.role, action: 'logout', ip: req.ip });
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { onRequest: need() }, async (req) => ({ user: { id: req.user!.id, handle: req.user!.handle, name: req.user!.name, role: req.user!.role } }));

  app.post('/api/auth/change-pin', { onRequest: need() }, async (req) => {
    const b = obj(req.body); const me = req.user!;
    const next = typeof b.next === 'string' ? b.next : ''; const problem = pinProblem(next); if (problem) throw bad('weak_pin', problem);
    const u = (await db.query('select pin_hash from staff_user where id = $1', [me.id])).rows[0];
    if (!(await verifyPin(typeof b.current === 'string' ? b.current : '', u.pin_hash))) throw new HttpError(401, 'wrong_pin', 'Current PIN is wrong');
    const h = await hashPin(next);
    await tx(db, async (c) => {
      await c.query('update staff_user set pin_hash = $2 where id = $1', [me.id, h]);
      await c.query('update session set revoked_at = now() where user_id = $1 and id <> $2 and revoked_at is null', [me.id, me.sessionId]);
      await audit(c, { actorId: me.id, actorRole: me.role, action: 'pin_changed', entity: 'staff_user', entityId: me.id, ip: req.ip });
    });
    return { ok: true };
  });

  // --- staff management (owner only) ---
  const ownerOnly = { onRequest: need('owner') };
  const roleOf = (v: unknown): Role => { if (!ROLES.includes(v as Role)) throw bad('invalid', `role must be one of ${ROLES.join(', ')}`); return v as Role; };
  const view = (r: Record<string, unknown>) => ({ id: r.id, handle: r.handle, name: r.name, role: r.role, active: r.active, lastLoginAt: r.last_login_at, locked: !!r.locked_until && new Date(r.locked_until as string) > new Date() });

  app.get('/api/staff', ownerOnly, async () => ({ staff: (await db.query('select * from staff_user order by role, name')).rows.map(view) }));

  app.post('/api/staff', ownerOnly, async (req, reply) => {
    const b = obj(req.body); const me = req.user!;
    const handle = str(b.handle, 'handle', 2, 24).toLowerCase();
    if (!/^[a-z0-9._-]+$/.test(handle)) throw bad('invalid', 'handle can use letters, digits, dot, dash and underscore');
    const name = str(b.name, 'name', 1, 80); const role = roleOf(b.role);
    const pin = typeof b.pin === 'string' ? b.pin : ''; const problem = pinProblem(pin); if (problem) throw bad('weak_pin', problem);
    try {
      const r = await db.query('insert into staff_user (handle, name, role, pin_hash) values ($1, $2, $3, $4) returning *', [handle, name, role, await hashPin(pin)]);
      await audit(db, { actorId: me.id, actorRole: me.role, action: 'staff_created', entity: 'staff_user', entityId: r.rows[0].id, detail: { handle, role }, ip: req.ip });
      return reply.status(201).send({ staff: view(r.rows[0]) });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'handle_taken', 'That login is already used');
      throw e;
    }
  });

  app.patch('/api/staff/:id', ownerOnly, async (req) => {
    const b = obj(req.body); const me = req.user!; const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/.test(id)) throw bad('invalid', 'Bad id');
    return tx(db, async (c) => {
      const cur = (await c.query('select * from staff_user where id = $1 for update', [id])).rows[0];
      if (!cur) throw new HttpError(404, 'not_found', 'No such staff member');
      const name = b.name === undefined ? cur.name : str(b.name, 'name', 1, 80);
      const role = b.role === undefined ? cur.role : roleOf(b.role);
      const active = b.active === undefined ? cur.active : b.active === true;
      if (b.active !== undefined && typeof b.active !== 'boolean') throw bad('invalid', 'active must be true or false');
      if (id === me.id && (role !== 'owner' || !active)) throw new HttpError(409, 'self_lockout', 'You cannot remove your own owner access');
      if (cur.role === 'owner' && cur.active && (role !== 'owner' || !active)) {
        const others = await c.query("select count(*)::int as n from staff_user where role = 'owner' and active and id <> $1", [id]);
        if (others.rows[0].n === 0) throw new HttpError(409, 'last_owner', 'There must always be one active owner');
      }
      const r = await c.query('update staff_user set name = $2, role = $3, active = $4 where id = $1 returning *', [id, name, role, active]);
      if (!active || role !== cur.role) await c.query('update session set revoked_at = now() where user_id = $1 and revoked_at is null', [id]);
      await audit(c, { actorId: me.id, actorRole: me.role, action: 'staff_updated', entity: 'staff_user', entityId: id, detail: { from: { role: cur.role, active: cur.active }, to: { role, active } }, ip: req.ip });
      return { staff: view(r.rows[0]) };
    });
  });

  app.post('/api/staff/:id/reset-pin', ownerOnly, async (req) => {
    const b = obj(req.body); const me = req.user!; const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/.test(id)) throw bad('invalid', 'Bad id');
    const pin = typeof b.pin === 'string' ? b.pin : ''; const problem = pinProblem(pin); if (problem) throw bad('weak_pin', problem);
    const h = await hashPin(pin);
    return tx(db, async (c) => {
      const r = await c.query('update staff_user set pin_hash = $2, failed_attempts = 0, locked_until = null where id = $1 returning id', [id, h]);
      if (!r.rowCount) throw new HttpError(404, 'not_found', 'No such staff member');
      await c.query('update session set revoked_at = now() where user_id = $1 and revoked_at is null', [id]);
      await audit(c, { actorId: me.id, actorRole: me.role, action: 'pin_reset', entity: 'staff_user', entityId: id, ip: req.ip });
      return { ok: true };
    });
  });

  app.get('/api/audit', ownerOnly, async (req) => {
    const q = req.query as { limit?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '100', 10) || 100, 1), 500);
    const r = await db.query('select a.id, a.at, a.action, a.entity, a.entity_id, a.detail, a.actor_role, u.handle as actor from audit_log a left join staff_user u on u.id = a.actor_id order by a.id desc limit $1', [limit]);
    return { entries: r.rows };
  });

  await guestRoutes(app);
  await orderRoutes(app);
  await kitchenRoutes(app);
  await billingRoutes(app);
  await extrasRoutes(app);
  await manageRoutes(app);
  await webRoutes(app, config.webDir);
  return app;
}
