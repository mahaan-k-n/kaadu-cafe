# Kaadu backend

Node 22 + TypeScript (run directly, no build) + Fastify + Postgres. One process, one database.

## Run it
    cp .env.example .env            # fill in DB_PASSWORD and OWNER_PIN
    docker compose up -d db
    DATABASE_URL=postgres://kaadu:...@localhost:5432/kaadu OWNER_PIN=... npm run seed
    docker compose up -d --build api

`npm run migrate` applies SQL files in `migrations/` in order (each in a transaction, guarded by an advisory lock). Applied files must never be edited; add a new one. `npm run seed` loads the sample menu and places once and creates the first owner from `OWNER_PIN`.

## Try it on your own machine (no Docker, no Postgres install)
    npm install && npm run demo      # fills a throwaway database with sample data, serves on http://localhost:8780
Staff open `/` (launcher), sign in as `owner` with PIN `482916`. Guests open `/o/<code>`; the owner prints the real codes from `/app/qr.html`. The demo database is wiped on every restart.

## Go live (checklist)
1. Host it on one small server with HTTPS in front (Caddy, nginx or the host's own TLS). Keep `COOKIE_SECURE=true` and `TRUST_PROXY=true`.
2. Put in `.env`: `DB_PASSWORD`, `OWNER_PIN`, and a `QR_SECRET` of 32+ random characters. **Set `QR_SECRET` once and never change it**, because every printed sticker is signed with it. Changing it invalidates all stickers.
3. `docker compose up -d db`, run `npm run seed` once (menu, tables, bays and the owner), then `docker compose up -d --build api`.
4. Sign in as the owner on `/app/counter.html`, change the PIN, add the waiter, kitchen and billing logins, then print the stickers from `/app/qr.html`.
5. Back up the Postgres volume every night (`pg_dump`) and keep a copy off the server. Orders, invoices and the audit log live only there.
6. Optional hardening: run the API with a database user that can read and write tables but not drop them, and use a separate migration user.

## What the system does not do yet
- Payments are recorded (cash, UPI, card as the counter taps them), not processed. No payment gateway is connected.
- Receipts are logged and the guest can open one on screen; nothing is sent by WhatsApp or SMS yet.
- No refunds or credit notes, and invoice numbers do not restart each financial year.
- Rate limits and live updates are held in memory, so run a single API instance.
- The menu, prices, 5% GST (inclusive), the 5th-stamp reward and the demand forecast are placeholders until Dhanya confirms them.
- The customer page loads its fonts from Google Fonts; the page's security policy allows exactly that. Self-host the fonts if you want zero outside requests.
- Browser end-to-end scripts are in `tools/e2e` (Python + Playwright, they expect `npm run demo` on port 8780).

## Test
    npm test            # starts a real throwaway Postgres, no setup needed
    npm run typecheck

## Security notes
- Staff log in with a handle and a 4-8 digit PIN. PINs are scrypt-hashed. Five wrong PINs pause the account for 15 minutes; the owner can reset.
- Sessions are random tokens kept only as SHA-256 hashes; the cookie is HttpOnly and SameSite=Strict (Secure when `COOKIE_SECURE=true`). Idle limit 8 h, absolute limit 16 h.
- Roles: waiter, kitchen, billing, owner. Everything staff do that changes data is written to an append-only audit log.
- Run behind HTTPS (a reverse proxy or the host's TLS). With a proxy, keep `TRUST_PROXY=true` so rate limits see real addresses.
- Login throttling is in memory, so run a single API instance, or move it into Postgres first.

## The order loop (slice 2)

Guest, no login (the signed code on the table or bay is the proof of place):
`GET /api/menu`, `GET /api/place?t=…`, `POST /api/quote`, `POST /api/orders`, `GET /api/orders/:id`, `GET /api/orders/:id/stream` (live status, falls back to polling).

Staff, with login: `GET /api/staff/orders`, `POST /api/staff/orders` (waiter, billing, owner), `GET /api/staff/qr` (owner: the signed codes to print).

- Prices are set by the server. The phone names dishes (including built thalis, dosas, coffees and sandwiches by id) and never sends a price.
- A retry with the same `idem` returns the same order; the same `idem` with a different cart is refused.
- Packaged goods are counted down in the database and cannot go below zero, even in a rush.
- Token numbers restart each day (café time zone) and are never repeated or skipped.
- Orders only move forward; the database refuses anything else.
- Set `QR_SECRET` once and keep it; printed codes stop working if it changes.
