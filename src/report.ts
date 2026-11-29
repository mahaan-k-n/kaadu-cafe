import type { Db } from './db.ts';
import { venueDay } from './orders.ts';

const KIND_LABEL = `case when o.kind = 'bay' then 'Car / parking' when o.kind = 'group' then 'Bus / group' when o.kind = 'counter' then 'Counter sale' when o.mode = 'take' then 'Takeaway' else 'Dine-in' end`;

/** The owner's report for one day, built only from bills and orders so it matches the till. Money in paise. */
export async function dayReport(db: Db, dayIn?: string) {
  const day = dayIn ?? (await venueDay(db));
  const tz = "(select timezone from venue where id = 1)";
  const [b, hours, modes, top, kinds, ord, timing, extra] = await Promise.all([
    db.query<{ n: string; sales: string; gst: string; disc: string }>(`select count(*) n, coalesce(sum(total_paise),0) sales, coalesce(sum(gst_paise),0) gst, coalesce(sum(discount_paise),0) disc from bill where (issued_at at time zone ${tz})::date = $1`, [day]),
    db.query<{ h: number; n: string; sales: string }>(`select extract(hour from issued_at at time zone ${tz})::int h, count(*) n, sum(total_paise) sales from bill where (issued_at at time zone ${tz})::date = $1 group by 1 order by 1`, [day]),
    db.query<{ mode: string; amt: string }>(`select p.mode, sum(p.amount_paise) amt from payment p join bill b on b.no = p.bill_no where (b.issued_at at time zone ${tz})::date = $1 group by 1`, [day]),
    db.query<{ item_id: string; name: string; qty: string; sales: string }>(`select i.item_id, min(i.name) name, sum(i.qty) qty, sum(i.qty * i.unit_price_paise) sales from bill_item i join bill b on b.no = i.bill_no where (b.issued_at at time zone ${tz})::date = $1 group by i.item_id order by sum(i.qty) desc, sum(i.qty * i.unit_price_paise) desc limit 8`, [day]),
    db.query<{ k: string; n: string }>(`select ${KIND_LABEL} k, count(*) n from orders o where o.order_day = $1 and o.status <> 'cancelled' group by 1`, [day]),
    db.query<{ n: string; open: string }>(`select count(*) filter (where status <> 'cancelled') n, count(*) filter (where status in ('new','cooking','ready','served')) open from orders where order_day = $1`, [day]),
    db.query<{ prep: string | null; wait: string | null; slow: string }>(`select round(avg(extract(epoch from ready_at - cook_at) / 60) filter (where cook_at is not null and ready_at is not null)::numeric, 1) prep,
        round(avg(extract(epoch from ready_at - created_at) / 60) filter (where ready_at is not null and status <> 'cancelled')::numeric, 1) wait,
        count(*) filter (where ready_at is not null and status <> 'cancelled' and extract(epoch from ready_at - created_at) / 60 > 15) slow from orders where order_day = $1`, [day]),
    db.query<{ drivers: string; rating: string | null; reviews: string; redeemed: string; customers: string }>(`select
        (select coalesce(sum(g.driver_meals), 0) from order_group g join orders o on o.id = g.order_id where o.order_day = $1 and o.status <> 'cancelled') drivers,
        (select round(avg(stars)::numeric, 1) from review) rating, (select count(*) from review) reviews,
        (select coalesce(sum(redeemed), 0) from customer) redeemed, (select count(*) from customer) customers`, [day]),
  ]);
  const n = Number(b.rows[0]!.n), sales = Number(b.rows[0]!.sales);
  return {
    day, bills: n, sales, gst: Number(b.rows[0]!.gst), discounts: Number(b.rows[0]!.disc), avgBill: n ? Math.round(sales / n / 100) * 100 : 0,
    hours: Object.fromEntries(hours.rows.map((r) => [r.h, { n: Number(r.n), sales: Number(r.sales) }])),
    modes: { cash: 0, upi: 0, card: 0, ...Object.fromEntries(modes.rows.map((r) => [r.mode, Number(r.amt)])) },
    top: top.rows.map((r) => ({ id: r.item_id, name: r.name, qty: Number(r.qty), sales: Number(r.sales) })),
    kinds: Object.fromEntries(kinds.rows.map((r) => [r.k, Number(r.n)])),
    orders: Number(ord.rows[0]!.n), open: Number(ord.rows[0]!.open),
    avgPrep: Number(timing.rows[0]!.prep ?? 0), avgWait: Number(timing.rows[0]!.wait ?? 0), slow: Number(timing.rows[0]!.slow),
    drivers: Number(extra.rows[0]!.drivers), rating: Number(extra.rows[0]!.rating ?? 0), reviews: Number(extra.rows[0]!.reviews), redeemed: Number(extra.rows[0]!.redeemed), customers: Number(extra.rows[0]!.customers),
  };
}
