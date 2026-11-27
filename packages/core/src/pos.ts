/**
 * Point of sale for a store's counter. Staff (store manager, kitchen staff, theatre
 * admin) ring up walk-in sales with the same prices, stock and offers as seat orders.
 * Customers pay by UPI, with a single-use QR from the theatre's own Razorpay account,
 * or cash into the store's drawer. Cash is tracked by shifts: float, sales, count.
 */
import { randomBytes } from "node:crypto";
import { pool, transaction } from "../../db/src/index";
import { capture, hash, Problem, record, reserveAndPrice, restock, writeLines } from "./commerce";
import { assertDistinctLines, lineKey, optionsPrice, resolveOptions, type LineInput } from "./options";
import { describeOffer, pickOffer } from "./promotions";
import { checkCounterQr, closeCounterQr, createCounterQr, fixtureMode } from "./gateway";

export type Line = LineInput;
export type SaleInput = { items: Line[]; promoCode?: string; payment: "upi" | "cash"; kitchen: boolean; cashGiven?: number };

function cleanLines(items: Line[]) {
  const lines = [...items].sort((a, b) => lineKey(a).localeCompare(lineKey(b)));
  assertDistinctLines(lines);
  return lines;
}

// ── Shifts ───────────────────────────────────────────────────────
export async function openShift(store: string, user: string, openingFloat: number) {
  try {
    return (
      await pool.query("insert into pos_shifts(store_id,opened_by,opening_float) values($1,$2,$3) returning id", [store, user, openingFloat])
    ).rows[0].id as string;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new Problem(409, "A shift is already open at this counter");
    throw error;
  }
}

export async function closeShift(store: string, user: string, countedCash: number, note?: string) {
  const id = await transaction(async (c) => {
    const shift = (await c.query("select id from pos_shifts where store_id=$1 and closed_at is null for update", [store])).rows[0];
    if (!shift) throw new Problem(409, "No shift is open at this counter");
    await c.query("update pos_shifts set closed_at=now(),closed_by=$2,counted_cash=$3,note=$4 where id=$1", [shift.id, user, countedCash, note || null]);
    return shift.id as string;
  });
  return shiftSummary(id);
}

/** Expected cash = opening float + cash sales − cash refunds from the drawer. */
export async function shiftSummary(id: string) {
  const s = (
    await pool.query(
      `select sh.*, a.email as opened_by_email, b.email as closed_by_email from pos_shifts sh
       join staff a on a.id=sh.opened_by left join staff b on b.id=sh.closed_by where sh.id=$1`,
      [id],
    )
  ).rows[0];
  const sales = await pool.query(
    `select p.method, count(*)::int as count, coalesce(sum(o.total),0)::bigint::text as amount
     from orders o join payments p on p.order_id=o.id and p.main where o.shift_id=$1 group by p.method`,
    [id],
  );
  const refunds = (
    await pool.query(
      `select coalesce(sum(m.amount),0)::bigint::text as amount from movements m
       join payments p on p.provider_ref=m.payment_ref join orders o on o.id=m.order_id
       where o.shift_id=$1 and p.method='cash' and m.kind='refund' and m.status='settled'`,
      [id],
    )
  ).rows[0];
  const by = Object.fromEntries(sales.rows.map((r) => [r.method, { count: r.count, amount: Number(r.amount) }]));
  const cash = by.cash ?? { count: 0, amount: 0 }, upi = by.upi_qr ?? { count: 0, amount: 0 };
  const cashRefunds = Number(refunds.amount);
  const expected = s.opening_float + cash.amount - cashRefunds;
  return {
    id: s.id as string,
    opened_at: s.opened_at as string,
    opened_by: s.opened_by_email as string,
    closed_at: s.closed_at as string | null,
    closed_by: s.closed_by_email as string | null,
    opening_float: s.opening_float as number,
    cash,
    upi,
    cash_refunds: cashRefunds,
    expected_cash: expected,
    counted_cash: s.counted_cash as number | null,
    difference: s.counted_cash === null ? null : s.counted_cash - expected,
    note: s.note as string | null,
  };
}

export async function storeShifts(store: string) {
  const rows = (
    await pool.query("select id,closed_at from pos_shifts where store_id=$1 order by opened_at desc limit 11", [store])
  ).rows;
  const open = rows.find((r) => !r.closed_at);
  return {
    open: open ? await shiftSummary(open.id) : null,
    recent: await Promise.all(rows.filter((r) => r.closed_at).slice(0, 10).map((r) => shiftSummary(r.id))),
  };
}

// ── Sales ────────────────────────────────────────────────────────
/** Live price for the counter's cart, with the theatre's best offer. Reserves nothing. */
export async function posQuote(store: string, items: Line[], promoCode?: string) {
  const lines = cleanLines(items);
  const s = (await pool.query("select id,theatre_id from stores where id=$1", [store])).rows[0];
  const prices = new Map<string, number>(
    (
      await pool.query("select id,price from items where store_id=$1 and id=any($2::uuid[]) and available", [store, lines.map((l) => l.id)])
    ).rows.map((r) => [r.id, r.price]),
  );
  if (prices.size !== new Set(lines.map((l) => l.id)).size) throw new Problem(409, "Item unavailable");
  let subtotal = 0;
  for (const l of lines) subtotal += ((prices.get(l.id) ?? 0) + optionsPrice(await resolveOptions(pool, l.id, l.options))) * l.qty;
  const applied = await pickOffer(pool, { theatre: s.theatre_id, store, subtotal, code: promoCode });
  const discount = applied?.discount ?? 0;
  return {
    subtotal,
    discount,
    total: subtotal - discount,
    offer: applied && { name: applied.offer.name, code: applied.offer.code, text: describeOffer(applied.offer) },
  };
}

/**
 * Ring up a counter sale. The idempotency key makes a double-tap or retry return the
 * same sale. Cash is taken at once; UPI waits for the customer to pay the QR.
 */
export async function posSale(store: string, user: string, input: SaleInput, key: string) {
  if (!/^[a-f0-9-]{36}$/i.test(key)) throw new Problem(400, "Missing sale key");
  const lines = cleanLines(input.items);
  const fingerprint = hash(JSON.stringify({ store, ...input, items: lines }));
  const created = await transaction(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [hash("pos:" + key)]);
    const old = (await c.query("select id,request_hash from orders where key_hash=$1", [hash("pos:" + key)])).rows[0];
    if (old && old.request_hash !== fingerprint) throw new Problem(409, "Sale details changed");
    if (old) return { id: old.id as string, fresh: false, total: 0 };
    const s = (await c.query("select * from stores where id=$1 for update", [store])).rows[0];
    if (!s) throw new Problem(404, "Store unavailable");
    const sub = (await c.query("select status from subscriptions where theatre_id=$1", [s.theatre_id])).rows[0];
    if (sub?.status === "cancelled") throw new Problem(409, "This theatre's Cinezo subscription is cancelled");
    if (input.payment === "upi" && !(await c.query("select 1 from theatre_gateways where theatre_id=$1", [s.theatre_id])).rowCount)
      throw new Problem(409, "Connect the theatre's Razorpay account to take UPI at the counter");
    const shift = (await c.query("select id from pos_shifts where store_id=$1 and closed_at is null", [store])).rows[0];
    if (input.payment === "cash" && !shift) throw new Problem(409, "Open a shift before taking cash");
    const priced = await reserveAndPrice(c, s, lines, input.promoCode);
    if (input.payment === "cash" && input.cashGiven !== undefined && input.cashGiven < priced.total)
      throw new Problem(409, "Cash received is less than the total");
    const order = (
      await c.query(
        `insert into orders(code,theatre_id,store_id,method,delivery,key_hash,request_hash,tracking_hash,total,state,expires,
           subtotal,discount,promotion_id,sold_by,shift_id,counter_kitchen)
         values($1,$2,$3,'counter','staff',$4,$5,$6,$7,'PENDING_PAYMENT',now()+interval '15 minutes',$8,$9,$10,$11,$12,$13) returning id`,
        [randomBytes(5).toString("hex"), s.theatre_id, store, hash("pos:" + key), fingerprint, hash(randomBytes(16).toString("hex")),
          priced.total, priced.subtotal, priced.discount, priced.applied?.offer.id ?? null, user, shift?.id ?? null, input.kitchen],
      )
    ).rows[0];
    await writeLines(c, order.id, s, priced);
    await record(c, order.id, user, "counter_sale");
    return { id: order.id as string, fresh: true, total: priced.total };
  });
  if (created.fresh) {
    if (input.payment === "cash") await capture(created.id, "cash_" + created.id, created.total, "INR", "cash");
    else {
      try {
        await createCounterQr(created.id);
      } catch (error) {
        // No QR, no sale: put the stock back so the counter can retry.
        await cancelSale(store, created.id).catch(() => undefined);
        throw error;
      }
    }
  }
  return saleView(store, created.id);
}

export async function saleView(store: string, id: string) {
  const o = (
    await pool.query(
      `select o.id,o.code,o.state,o.total,coalesce(o.subtotal,o.total) as subtotal,o.discount,o.counter_kitchen as kitchen,o.created,o.seller,
         coalesce(p.method, case when pp.order_id is not null then 'upi_qr' end) as payment,
         pp.image_url, pp.upi, pp.status as qr_status, pr.name as offer, pr.code as offer_code, st.email as sold_by
       from orders o left join payments p on p.order_id=o.id and p.main left join pos_payments pp on pp.order_id=o.id
       left join promotions pr on pr.id=o.promotion_id left join staff st on st.id=o.sold_by
       where o.id=$1 and o.store_id=$2 and o.method='counter'`,
      [id, store],
    )
  ).rows[0];
  if (!o) throw new Problem(404, "Sale unavailable");
  const lines = await pool.query(
    "select name,qty,price,discount_paise,tax_paise from order_lines where order_id=$1 order by name",
    [id],
  );
  return { ...o, items: lines.rows };
}

/** Current state of a sale; while a UPI QR is unpaid this also asks Razorpay (throttled). */
export async function pollSale(store: string, id: string) {
  const sale = await saleView(store, id);
  if (sale.state === "PENDING_PAYMENT" && sale.payment === "upi_qr" && (await checkCounterQr(id))) return saleView(store, id);
  return sale;
}

export async function recentSales(store: string) {
  return (
    await pool.query(
      `select o.id,o.code,o.state,o.total,o.created,o.counter_kitchen as kitchen,
         coalesce(p.method, case when pp.order_id is not null then 'upi_qr' end) as payment
       from orders o left join payments p on p.order_id=o.id and p.main left join pos_payments pp on pp.order_id=o.id
       where o.store_id=$1 and o.method='counter' and o.state<>'EXPIRED' order by o.created desc limit 20`,
      [store],
    )
  ).rows;
}

/** Abandon an unpaid UPI sale: stock goes back and the QR is closed. */
export async function cancelSale(store: string, id: string) {
  await transaction(async (c) => {
    const o = (
      await c.query("select id from orders where id=$1 and store_id=$2 and method='counter' and state='PENDING_PAYMENT' for update", [id, store])
    ).rows[0];
    if (!o) throw new Problem(409, "Only an unpaid sale can be cancelled");
    await restock(c, id);
    await c.query("update orders set state='EXPIRED',version=version+1 where id=$1", [id]);
    await record(c, id, "cashier", "counter_cancelled");
  });
  await closeCounterQr(id);
}

/** Local preview only: stand in for the customer paying the UPI QR. */
export async function simulateQrPayment(store: string, id: string) {
  if (!fixtureMode()) throw new Problem(404, "Unavailable");
  const sale = await saleView(store, id);
  if (sale.state !== "PENDING_PAYMENT" || sale.payment !== "upi_qr") throw new Problem(409, "This sale isn't waiting for UPI");
  await capture(id, "fixture_upi_" + id, sale.total, "INR", "upi_qr");
  await pool.query("update pos_payments set status='paid' where order_id=$1", [id]);
  return saleView(store, id);
}
