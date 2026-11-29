import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { App } from './app.ts';
import { verifyPlaceToken } from './qr.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

/** The screens may load fonts from Google; everything else comes from this server. Inline scripts are how the screens are written, so they stay allowed. */
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; media-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'";

/** Injects the page's role before any other script runs. A guest page also gets the table or bay the signed code proves. */
/** Pages are served from /app/ and from /o/<code>, so scripts are always given by their full path. */
const absolute = (html: string) => html.replace(/(<script[^>]*\ssrc=")([A-Za-z0-9_-]+\.js)(")/g, '$1/app/$2$3');
const withConfig = (html: string, cfg: object) => absolute(html).replace(/<head[^>]*>/i, (m) => `${m}<script>window.KC_REMOTE=${JSON.stringify(cfg).replace(/</g, '\\u003c')};</script>`);

export async function webRoutes(app0: FastifyInstance, webDir: string): Promise<void> {
  const app = app0 as App;
  const root = path.resolve(webDir);

  const send = (reply: FastifyReply, file: string, cfg: object) => {
    const ext = path.extname(file).toLowerCase();
    const type = TYPES[ext];
    if (!type) return reply.status(404).send({ error: { code: 'not_found', message: 'Not found' } });
    let body: Buffer | string;
    try { body = fs.readFileSync(file); } catch { return reply.status(404).send({ error: { code: 'not_found', message: 'Not found' } }); }
    reply.header('content-type', type);
    reply.header('cache-control', ext === '.html' || ext === '.js' ? 'no-cache' : 'public, max-age=86400');
    if (ext === '.html') { reply.header('content-security-policy', CSP); body = withConfig(body.toString('utf8'), cfg); }
    return reply.send(body);
  };

  app.get('/', async (_req, reply) => reply.redirect('/app/index.html'));

  // The page a guest reaches by scanning the sticker on a table or bay: /o/<signed code>
  app.get('/o/:t', async (req, reply) => {
    const t = (req.params as { t: string }).t;
    const place = verifyPlaceToken(t, app.config.qrSecret);
    reply.header('referrer-policy', 'no-referrer');
    if (!place) return reply.status(403).type('text/html; charset=utf-8').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Kaadu Café</title><body style="font-family:sans-serif;padding:32px"><h2>This code is not valid</h2><p>Please scan the code on your table or bay again, or order at the counter.</p>');
    return send(reply, path.join(root, 'customer.html'), { role: 'guest', place, token: t });
  });

  app.get('/app/*', async (req, reply) => {
    const rel = decodeURIComponent((req.params as { '*': string })['*']);
    const file = path.resolve(root, rel);
    if (file !== root && !file.startsWith(root + path.sep)) return reply.status(404).send({ error: { code: 'not_found', message: 'Not found' } });
    if (rel === 'customer.html') return reply.redirect('/');          // guests arrive through their signed code
    return send(reply, file, { role: 'staff' });
  });
}
