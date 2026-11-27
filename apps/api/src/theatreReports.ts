/**
 * Theatre-wide sales report: every store, any date range (IST calendar days), with the
 * same-length period just before it for comparison. Sales are captured payments only;
 * refunds are those requested against orders placed in the range. Money is integer paise.
 */
import { pool } from "../../../packages/db/src/index";
import { parseReportRange } from "./storeReports";

type Totals = { orders: number; gross: number; subtotal: number; discount: number; refunds: number; refund_count: number; items: number };
const paid = "orders o join payments p on p.order_id=o.id and p.main";
const inRange = (from: string, to: string) =>
  `o.theatre_id=$1 and o.created >= (${from}::date::timestamp at time zone 'Asia/Kolkata') and o.created < ((${to}::date + 1)::timestamp at time zone 'Asia/Kolkata')`;

async function totals(theatre: string, from: string, to: string): Promise<Totals> {
  const r = (
    await pool.query(
      `with sold as (select o.id, o.total, coalesce(o.subtotal,o.total) as subtotal, o.discount from ${paid} where ${inRange("$2", "$3")}),
         refunded as (select m.amount from movements m join sold on sold.id=m.order_id where m.kind='refund' and m.status<>'cancelled')
       select (select count(*) from sold)::int as orders,
         (select coalesce(sum(total),0) from sold)::bigint::text as gross,
         (select coalesce(sum(subtotal),0) from sold)::bigint::text as subtotal,
         (select coalesce(sum(discount),0) from sold)::bigint::text as discount,
         (select coalesce(sum(l.qty),0) from order_lines l join sold on sold.id=l.order_id)::int as items,
         (select coalesce(sum(amount),0) from refunded)::bigint::text as refunds,
         (select count(*) from refunded)::int as refund_count`,
      [theatre, from, to],
    )
  ).rows[0];
  return {
    orders: r.orders, gross: Number(r.gross), subtotal: Number(r.subtotal), discount: Number(r.discount),
    refunds: Number(r.refunds), refund_count: r.refund_count, items: r.items,
  };
}

export async function getTheatreSalesReport(theatre: string, raw: Record<string, unknown>) {
  // "yesterday" is the dashboard card; otherwise the same from/to/days rules as store reports.
  const yesterday = raw.yesterday === "1";
  const range = yesterday ? {} : parseReportRange(raw);
  const days = (
    await pool.query(
      `with r as (
         select coalesce($1::date, (now() at time zone 'Asia/Kolkata')::date - ($3::integer - 1) - $4::integer) as from_day,
                coalesce($2::date, (now() at time zone 'Asia/Kolkata')::date - $4::integer) as to_day)
       select from_day::text, to_day::text, (from_day - (to_day - from_day + 1))::text as prev_from, (from_day - 1)::text as prev_to,
         (to_day - from_day + 1)::int as length from r`,
      [range.from ?? null, range.to ?? null, yesterday ? 1 : (range.days ?? 7), yesterday ? 1 : 0],
    )
  ).rows[0];
  const args = [theatre, days.from_day, days.to_day];
  const where = inRange("$2", "$3");

  const [current, previous, daily, channels, payments, stores, heat, offers] = await Promise.all([
    totals(theatre, days.from_day, days.to_day),
    totals(theatre, days.prev_from, days.prev_to),
    pool.query(
      `select d::date::text as day, count(o.id)::int as orders, coalesce(sum(o.total),0)::bigint::text as gross
       from generate_series($2::date, $3::date, interval '1 day') d
       left join (select o.* from ${paid} where ${where}) o on (o.created at time zone 'Asia/Kolkata')::date = d::date
       group by d order by d`,
      args,
    ),
    pool.query(
      `select o.method as key, count(*)::int as orders, sum(o.total)::bigint::text as gross from ${paid} where ${where} group by o.method`,
      args,
    ),
    pool.query(`select p.method as key, count(*)::int as orders, sum(o.total)::bigint::text as gross from ${paid} where ${where} group by p.method`, args),
    pool.query(
      `select s.id, s.name,
         count(o.id) filter (where o.created >= ($2::date::timestamp at time zone 'Asia/Kolkata'))::int as orders,
         coalesce(sum(o.total) filter (where o.created >= ($2::date::timestamp at time zone 'Asia/Kolkata')),0)::bigint::text as gross,
         coalesce(sum(o.discount) filter (where o.created >= ($2::date::timestamp at time zone 'Asia/Kolkata')),0)::bigint::text as discount,
         coalesce(sum(o.total) filter (where o.created < ($2::date::timestamp at time zone 'Asia/Kolkata')),0)::bigint::text as prev_gross
       from stores s left join (select o.* from ${paid} where o.theatre_id=$1
           and o.created >= ($4::date::timestamp at time zone 'Asia/Kolkata') and o.created < (($3::date + 1)::timestamp at time zone 'Asia/Kolkata')) o
         on o.store_id=s.id
       where s.theatre_id=$1 group by s.id order by sum(o.total) filter (where o.created >= ($2::date::timestamp at time zone 'Asia/Kolkata')) desc nulls last, s.name`,
      [...args, days.prev_from],
    ),
    pool.query(
      `select extract(isodow from o.created at time zone 'Asia/Kolkata')::int as weekday,
         extract(hour from o.created at time zone 'Asia/Kolkata')::int as hour, count(*)::int as orders, sum(o.total)::bigint::text as gross
       from ${paid} where ${where} group by 1,2`,
      args,
    ),
    pool.query(
      `select pr.name, pr.code, count(*)::int as orders, sum(o.discount)::bigint::text as discount, sum(o.total)::bigint::text as gross
       from ${paid} join promotions pr on pr.id=o.promotion_id where ${where} group by pr.id order by sum(o.discount) desc limit 10`,
      args,
    ),
  ]);

  // Refunds per store against paid orders in range (not late payments on expired orders, which were never sales).
  const storeRefunds = new Map<string, number>(
    (
      await pool.query(
        `select o.store_id, sum(m.amount)::bigint::text as refunds from movements m join ${paid} on o.id=m.order_id
         where m.kind='refund' and m.status<>'cancelled' and ${where} group by o.store_id`,
        args,
      )
    ).rows.map((r) => [r.store_id, Number(r.refunds)]),
  );
  const num = (rows: { key: string; orders: number; gross: string }[]) => rows.map((r) => ({ key: r.key, orders: r.orders, gross: Number(r.gross) }));
  const hours = new Map<number, { orders: number; gross: number }>();
  for (const h of heat.rows) {
    const slot = hours.get(h.hour) ?? { orders: 0, gross: 0 };
    hours.set(h.hour, { orders: slot.orders + h.orders, gross: slot.gross + Number(h.gross) });
  }
  const busiest = [...hours.entries()].sort((a, b) => b[1].orders - a[1].orders)[0];
  return {
    timezone: "Asia/Kolkata",
    from: days.from_day as string,
    to: days.to_day as string,
    previous: { from: days.prev_from as string, to: days.prev_to as string },
    current,
    prior: previous,
    daily: daily.rows.map((d) => ({ day: d.day, orders: d.orders, gross: Number(d.gross) })),
    hourly: Array.from({ length: 24 }, (_, hour) => ({ hour, ...(hours.get(hour) ?? { orders: 0, gross: 0 }) })),
    busiest_hour: busiest ? busiest[0] : null,
    heatmap: heat.rows.map((h) => ({ weekday: h.weekday, hour: h.hour, orders: h.orders })),
    channels: num(channels.rows),
    payments: num(payments.rows),
    stores: stores.rows.map((s) => ({
      id: s.id as string, name: s.name as string, orders: s.orders as number, gross: Number(s.gross),
      discount: Number(s.discount), refunds: storeRefunds.get(s.id) ?? 0, prev_gross: Number(s.prev_gross),
    })),
    offers: offers.rows.map((r) => ({ name: r.name, code: r.code, orders: r.orders, discount: Number(r.discount), gross: Number(r.gross) })),
  };
}

/** One row per day per store, for spreadsheets. */
export async function theatreSalesCsv(theatre: string, raw: Record<string, unknown>) {
  const report = await getTheatreSalesReport(theatre, raw);
  const rows = (
    await pool.query(
      `select (o.created at time zone 'Asia/Kolkata')::date::text as day, s.name as store,
         count(*)::int as orders, sum(o.total)::bigint as paid_paise, sum(o.discount)::bigint as discount_paise,
         coalesce(sum((select sum(m.amount) from movements m where m.order_id=o.id and m.kind='refund' and m.status<>'cancelled')),0)::bigint as refunded_paise,
         count(*) filter (where o.method='seat')::int as seat_orders, count(*) filter (where o.method='pickup')::int as pickup_orders,
         count(*) filter (where o.method='counter')::int as counter_orders,
         coalesce(sum(o.total) filter (where p.method='razorpay'),0)::bigint as online_paise,
         coalesce(sum(o.total) filter (where p.method='upi_qr'),0)::bigint as upi_qr_paise,
         coalesce(sum(o.total) filter (where p.method='cash'),0)::bigint as cash_paise
       from ${paid} join stores s on s.id=o.store_id where ${inRange("$2", "$3")}
       group by 1, s.name order by 1, s.name`,
      [theatre, report.from, report.to],
    )
  ).rows;
  const columns = ["day", "store", "orders", "paid_paise", "discount_paise", "refunded_paise", "seat_orders", "pickup_orders", "counter_orders", "online_paise", "upi_qr_paise", "cash_paise"];
  // Neutralise spreadsheet formulas in text cells.
  const cell = (v: unknown) => '"' + String(v ?? "").replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"';
  return {
    filename: `cinezo-theatre-sales-${report.from}-${report.to}.csv`,
    body: [columns.join(","), ...rows.map((r) => columns.map((c) => cell(r[c])).join(","))].join("\r\n"),
  };
}
