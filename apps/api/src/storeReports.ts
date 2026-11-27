import { z } from "zod";
import { pool } from "../../../packages/db/src/index";
import { Problem } from "../../../packages/core/src/commerce";

// Reporting dates are theatre-local (India); all monetary values remain integer paise.
export const reportRangeSchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  days: z.coerce.number().int().min(1).max(366).optional(),
}).refine(v => !(v.days && (v.from || v.to)), "Use either days or from/to");

export function parseReportRange(raw: unknown) {
  const value = reportRangeSchema.parse(raw);
  if ((value.from && !value.to) || (!value.from && value.to))
    throw new Problem(400, "Both from and to are required");
  if (value.from && value.to) {
    const start = Date.parse(value.from + "T00:00:00Z");
    const end = Date.parse(value.to + "T00:00:00Z");
    if (end < start || (end - start) / 86400000 > 365)
      throw new Problem(400, "Select a date range of at most 366 days");
  }
  return value;
}

export async function getStoreReport(store: string, raw: unknown) {
  const range = parseReportRange(raw);
  // Resolve the calendar range in SQL, eliminating browser / container timezone drift.
  const sqlRange = await pool.query(`
    select coalesce($1::date, (now() at time zone 'Asia/Kolkata')::date - ($3::integer - 1)) as from_day,
           coalesce($2::date, (now() at time zone 'Asia/Kolkata')::date) as to_day`,
    [range.from ?? null, range.to ?? null, range.days ?? 7]);
  const {from_day, to_day} = sqlRange.rows[0];
  const args = [store, from_day, to_day];
  const where = `o.store_id=$1 and o.created >= ($2::date::timestamp at time zone 'Asia/Kolkata')
     and o.created < (($3::date + 1)::timestamp at time zone 'Asia/Kolkata')`;
  // Captured primary payment only; do not treat uncollected or expired orders as sales.
  const daily = await pool.query(`
    select (o.created at time zone 'Asia/Kolkata')::date::text as day,
      count(*)::int as paid_orders,
      coalesce(sum(o.total),0)::bigint::text as gross_paise,
      coalesce(sum(o.discount),0)::bigint::text as discount_paise,
      count(*) filter (where o.method='seat')::int as seat_orders,
      count(*) filter (where o.method='pickup')::int as pickup_orders,
      count(*) filter (where o.method='counter')::int as counter_orders,
      count(*) filter (where o.state in ('DELIVERED','COLLECTED'))::int as completed_orders,
      count(*) filter (where o.state='CANCELLED')::int as cancelled_paid_orders
    from orders o join payments p on p.order_id=o.id and p.main=true
    where ${where} group by day order by day`,args);
  const refund = await pool.query(`
    select coalesce(sum(m.amount),0)::bigint::text as refund_paise,
      count(*)::int as refund_movements
    from movements m join orders o on o.id=m.order_id
    where ${where} and m.kind='refund' and m.status='settled'`,args);
  const topItems = await pool.query(`
    select l.name, sum(l.qty)::int as quantity,
      sum(l.price::bigint*l.qty)::bigint::text as item_sales_paise
    from order_lines l join orders o on o.id=l.order_id
    join payments p on p.order_id=o.id and p.main=true
    where ${where} group by l.name order by sum(l.qty) desc,l.name limit 20`,args);
  const days = daily.rows;
  const total = (key: string) => days.reduce((n: number, r: Record<string, string>) => n + Number(r[key]),0);
  return {
    timezone: 'Asia/Kolkata', from: String(from_day).slice(0,10), to: String(to_day).slice(0,10),
    currency: 'INR', monetaryUnit: 'paise',
    summary: {
      paidOrders: total('paid_orders'), grossPaise: total('gross_paise'),
      discountPaise: total('discount_paise'),
      seatOrders: total('seat_orders'), pickupOrders: total('pickup_orders'), counterOrders: total('counter_orders'),
      completedOrders: total('completed_orders'), cancelledPaidOrders: total('cancelled_paid_orders'),
      refundPaise: Number(refund.rows[0].refund_paise), refundMovements: Number(refund.rows[0].refund_movements),
    },
    daily: days.map((r: Record<string, string>) => Object.fromEntries(Object.entries(r).map(([k,v]) => k==='day' ? [k,v] : [k,Number(v)]))),
    topItems: topItems.rows.map((r: Record<string,string>) => ({name:r.name,quantity:Number(r.quantity),itemSalesPaise:Number(r.item_sales_paise)})),
    caveats: [
      'Gross is what customers paid (after offer discounts) for orders created in the selected period.',
      "Payments go straight to the theatre's Razorpay account; Cinezo takes no commission.",
      'Refunds count only once Razorpay has processed them, and belong to the order they refund.',
      'Razorpay charges and GST liability come from Razorpay and tax records; do not infer net profit from this report.',
    ],
  };
}

/** Platform-wide figures for the admin dashboard: captured (paid) orders only, IST days. */
export async function getPlatformOverview() {
  const paid = "orders o join payments p on p.order_id=o.id and p.main";
  const [daily, stores, recent, states, people] = await Promise.all([
    pool.query(`
      select d::date::text as day, count(o.id)::int as orders, coalesce(sum(o.total),0)::bigint::text as gross
      from generate_series((now() at time zone 'Asia/Kolkata')::date - 13, (now() at time zone 'Asia/Kolkata')::date, interval '1 day') d
      left join (${paid}) on (o.created at time zone 'Asia/Kolkata')::date = d::date
      group by d order by d`),
    pool.query(`
      select s.id, s.name, t.name as theatre, s.accepting,
        count(o.id) filter (where o.created > now() - interval '14 days')::int as orders,
        coalesce(sum(o.total) filter (where o.created > now() - interval '14 days'),0)::bigint::text as gross,
        count(o.id) filter (where o.state in ('HELD','RECEIVED','PREPARING','READY','OUT_FOR_DELIVERY'))::int as open,
        (select count(*) from delivery_issues di join orders io on io.id=di.order_id where io.store_id=s.id and di.status='open')::int as issues
      from stores s join theatres t on t.id=s.theatre_id
      left join (${paid}) on o.store_id=s.id
      group by s.id, t.name order by sum(o.total) desc nulls last, s.name`),
    pool.query(`
      select o.code, s.name as store, o.state, o.total, o.method, o.created
      from ${paid} join stores s on s.id=o.store_id order by o.created desc limit 8`),
    pool.query(`select o.state, count(*)::int as n from ${paid} group by o.state`),
    pool.query(`select (select count(*) from staff)::int as staff, (select count(*) from theatres)::int as theatres, (select count(*) from seats where closes > now())::int as seats`),
  ]);
  return {
    timezone: "Asia/Kolkata",
    daily: daily.rows.map((r: Record<string, string>) => ({ day: r.day, orders: Number(r.orders), gross: Number(r.gross) })),
    stores: stores.rows.map((r: Record<string, unknown>) => ({ ...r, gross: Number(r.gross) })),
    recent: recent.rows,
    states: Object.fromEntries(states.rows.map((r: { state: string; n: number }) => [r.state, r.n])),
    people: people.rows[0],
  };
}
