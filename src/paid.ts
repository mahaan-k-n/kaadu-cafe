import type { Tx } from './db.ts';

export const REWARD_EVERY = 5;           // placeholder rule: every 5th paid visit earns a free filter coffee
export const REWARD_ITEM = 'Filter Coffee';

/** The one place an order becomes paid, and where a paid order earns its reward stamp. */
export async function markPaid(c: Tx, orderIds: string[]): Promise<void> {
  if (!orderIds.length) return;
  const r = await c.query<{ id: string; phone: string; kind: string; reward_counted: boolean }>(
    "update orders set status = 'paid', paid_at = coalesce(paid_at, now()), served_at = coalesce(served_at, now()) where id = any($1) and status in ('ready','served') returning id, phone, kind, reward_counted", [orderIds]);
  // One stamp per phone per payment: three rounds ordered at one table and billed together are one visit.
  const stamped = new Set<string>();
  for (const o of r.rows.sort((a, b) => a.id.localeCompare(b.id))) {
    if (o.reward_counted || o.kind === 'group' || !/^[6-9][0-9]{9}$/.test(o.phone)) continue;
    if (stamped.has(o.phone)) { await c.query('update orders set reward_counted = true where id = $1', [o.id]); continue; }
    stamped.add(o.phone);
    const v = await c.query<{ visits: number }>('insert into customer (phone, visits, last_at) values ($1, 1, now()) on conflict (phone) do update set visits = customer.visits + 1, last_at = now() returning visits', [o.phone]);
    const visits = v.rows[0]!.visits;
    await c.query('update orders set reward_counted = true, reward_visits = $2, reward_earned = $3 where id = $1', [o.id, visits, visits % REWARD_EVERY === 0]);
  }
}
