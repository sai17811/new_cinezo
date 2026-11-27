/**
 * One cart for the whole theatre. The customer picks from every counter and pays the
 * theatre once; behind the scenes each counter gets its own order with only the items
 * it makes, so kitchens, runners, refunds and reports work exactly as for a single order.
 *
 * A basket and its counter orders share one tracking cookie and, for pickup, one
 * collection code. The payment is recorded once per counter order, each row pointing at
 * the same Razorpay payment (`payments.gateway_ref`) so refunds go back to it.
 */
import { createHmac, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, transaction } from "../../db/src/index";
import type { BasketInput } from "../../contracts/src/index";
import {
  cancelAndRefund, captureIn, hash, Problem, reserveLines, writeLines, type PayMethod, type Snapshot,
} from "./commerce";
import { assertDistinctLines, lineKey, optionsPrice, resolveOptions, type LineInput } from "./options";
import { allocateFair, describeOffer, pickBasketOffer } from "./promotions";

type Query = Pick<PoolClient, "query">;
const open = "('PENDING_PAYMENT','HELD','RECEIVED','PREPARING','READY','OUT_FOR_DELIVERY')";

function proof(key: string, label: string) {
  const secret = process.env.PILOT_SECRET;
  if (!secret || secret.length < 32) throw Error("PILOT_SECRET requires 32 or more characters");
  return createHmac("sha256", secret).update(`basket:${label}:${key}`).digest("hex");
}

const seatMatch =
  "(t.tag_hash=$1 or exists(select 1 from legacy_tags lt where lt.tag_digest=$1 and lt.seat_id=t.id and lt.active)) and t.closes>now()";

/** Which counter sells each item, for items in this seat's theatre. Unknown items are an error. */
async function groupByStore(q: Query, tag: string, lines: LineInput[]) {
  const rows = (
    await q.query(
      `select i.id,i.store_id from items i join stores s on s.id=i.store_id join seats t on t.theatre_id=s.theatre_id
       where ${seatMatch} and i.id=any($2::uuid[])`,
      [hash(tag), [...new Set(lines.map((l) => l.id))]],
    )
  ).rows as { id: string; store_id: string }[];
  const storeOf = new Map(rows.map((r) => [r.id, r.store_id]));
  const groups = new Map<string, LineInput[]>();
  for (const line of lines) {
    const store = storeOf.get(line.id);
    if (!store) throw new Problem(409, "Item unavailable");
    groups.set(store, [...(groups.get(store) ?? []), line]);
  }
  // Sorted so concurrent carts lock counters in the same order.
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

type CounterStore = {
  id: string; theatre_id: string; name: string; accepting: boolean; pickup: boolean; seat_delivery: boolean;
  delivery: string; max_open: number; seat_id: string; closes: string;
  seller_name: string | null; gstin: string | null; fssai: string | null; support_email: string | null;
};

function assertCanServe(store: CounterStore, method: "seat" | "pickup") {
  if (!store.accepting) throw new Problem(409, `${store.name} isn't taking orders right now. Remove its items to continue.`);
  if (method === "seat" && !store.seat_delivery) throw new Problem(409, `${store.name} doesn't deliver to seats. Choose pickup or remove its items.`);
  if (method === "pickup" && !store.pickup) throw new Problem(409, `${store.name} doesn't do pickup. Choose seat delivery or remove its items.`);
}

/** Split the offer's discount over the lines it applies to: the whole cart, or one counter's items. */
function share(
  counters: { store: string; snapshots: Snapshot[] }[],
  applied: { discount: number; store: string | null } | null,
) {
  const shares = counters.map((c) => c.snapshots.map(() => 0));
  if (!applied) return shares;
  const slots: [number, number][] = [];
  for (const [ci, c] of counters.entries())
    if (!applied.store || applied.store === c.store) for (const li of c.snapshots.keys()) slots.push([ci, li]);
  const split = allocateFair(slots.map(([ci, li]) => counters[ci].snapshots[li].price * counters[ci].snapshots[li].qty), applied.discount);
  slots.forEach(([ci, li], i) => { shares[ci][li] = split[i]; });
  return shares;
}

const sortLines = (items: BasketInput["items"]) => [...items].sort((a, b) => lineKey(a).localeCompare(lineKey(b)));

/** Place the cart: reserve stock at every counter, price it once, and create one order per counter. */
export async function checkoutBasket(input: BasketInput, key: string) {
  if (!/^[a-f0-9-]{36}$/i.test(key)) throw new Problem(400, "Missing checkout key");
  const lines = sortLines(input.items);
  assertDistinctLines(lines);
  const fingerprint = hash(JSON.stringify({ ...input, items: lines }));
  const tracking = proof(key, "tracking");
  const collection = proof(key, "collection").slice(0, 8);
  const reply = (id: string) => ({ id, tracking, collection: input.method === "pickup" ? collection : undefined });

  return transaction(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [hash(`basket:${key}`)]);
    const old = (await c.query("select id,request_hash from baskets where key_hash=$1", [hash(key)])).rows[0];
    if (old && old.request_hash !== fingerprint) throw new Problem(409, "Checkout details changed");
    if (old) return reply(old.id);

    const groups = await groupByStore(c, input.seatTag, lines);
    const stores = (
      await c.query(
        `select s.*,t.id as seat_id,t.closes from stores s join seats t on t.theatre_id=s.theatre_id
         where s.id=any($2::uuid[]) and ${seatMatch} order by s.id for update of s`,
        [hash(input.seatTag), groups.map(([store]) => store)],
      )
    ).rows as CounterStore[];
    if (stores.length !== groups.length) throw new Problem(409, "Ordering unavailable");
    const theatre = stores[0].theatre_id;
    for (const store of stores) assertCanServe(store, input.method);

    if (!(await c.query("select enabled from service_flags where name='checkout'")).rows[0]?.enabled)
      throw new Problem(503, "Ordering temporarily paused");
    // Customers pay the theatre directly, so the theatre must have connected its payment account.
    if (!(await c.query("select 1 from theatre_gateways where theatre_id=$1", [theatre])).rowCount)
      throw new Problem(409, "Online ordering isn't available at this theatre yet");
    const subscription = (await c.query("select status from subscriptions where theatre_id=$1", [theatre])).rows[0];
    if (subscription?.status === "cancelled") throw new Problem(409, "Ordering unavailable");

    const counters: { store: CounterStore; snapshots: Snapshot[]; subtotal: number }[] = [];
    for (const [storeId, storeLines] of groups) {
      const store = stores.find((s) => s.id === storeId) as CounterStore;
      const busy = (await c.query(`select count(*)::int as n from orders where store_id=$1 and state in ${open}`, [store.id])).rows[0].n;
      if (busy >= store.max_open) throw new Problem(409, `${store.name} is very busy right now. Try again in a few minutes.`);
      counters.push({ store, ...(await reserveLines(c, store, storeLines)) });
    }

    const subtotal = counters.reduce((n, x) => n + x.subtotal, 0);
    const applied = await pickBasketOffer(
      c,
      { theatre, groups: counters.map((x) => ({ store: x.store.id, subtotal: x.subtotal })), code: input.promoCode },
      true,
    );
    const discount = applied?.discount ?? 0;
    const total = subtotal - discount;
    if (input.expectedTotal !== undefined && total !== input.expectedTotal)
      throw new Problem(409, "Your total changed (a menu price or offer was updated). Review your cart before paying.");

    const shares = share(counters.map((x) => ({ store: x.store.id, snapshots: x.snapshots })), applied);
    const basket = (
      await c.query(
        `insert into baskets(theatre_id,seat_id,method,deliver_at,key_hash,request_hash,tracking_hash,subtotal,discount,total,promotion_id)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [theatre, stores[0].seat_id, input.method, input.deliverAt, hash(key), fingerprint, hash(tracking), subtotal, discount, total, applied?.offer.id ?? null],
      )
    ).rows[0];

    for (const [i, x] of counters.entries()) {
      const orderDiscount = shares[i].reduce((a, b) => a + b, 0);
      const order = (
        await c.query(
          `insert into orders(code,theatre_id,store_id,seat_id,method,delivery,key_hash,request_hash,tracking_hash,collection_hash,
             total,state,expires,subtotal,discount,promotion_id,basket_id,deliver_at)
           values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PENDING_PAYMENT',least(now()+interval '15 minutes',$12),$13,$14,$15,$16,$17) returning id`,
          [
            randomBytes(5).toString("hex"), theatre, x.store.id, x.store.seat_id, input.method, x.store.delivery,
            hash(`${key}:${x.store.id}`), fingerprint, hash(tracking), hash(collection),
            x.subtotal - orderDiscount, x.store.closes, x.subtotal, orderDiscount,
            orderDiscount > 0 ? (applied?.offer.id ?? null) : null, basket.id, input.deliverAt,
          ],
        )
      ).rows[0];
      await writeLines(c, order.id, x.store, { snapshots: x.snapshots, shares: shares[i] });
    }
    return reply(basket.id);
  });
}

/** What the cart will cost, without reserving anything. Same pricing and offer rules as checkout. */
export async function quoteBasket(input: Pick<BasketInput, "seatTag" | "items" | "promoCode">) {
  const lines = sortLines(input.items);
  assertDistinctLines(lines);
  const groups = await groupByStore(pool, input.seatTag, lines);
  const counters: { store: string; name: string; subtotal: number }[] = [];
  let theatre = "";
  for (const [storeId, storeLines] of groups) {
    const items = (
      await pool.query(
        "select i.id,i.price,i.stock,i.available,s.name,s.theatre_id,s.accepting from items i join stores s on s.id=i.store_id where i.id=any($1::uuid[])",
        [storeLines.map((l) => l.id)],
      )
    ).rows;
    let subtotal = 0;
    for (const line of storeLines) {
      const item = items.find((r) => r.id === line.id);
      if (!item?.available || !item.accepting) throw new Problem(409, "Item unavailable");
      if (item.stock < line.qty) throw new Problem(409, item.stock ? `Only ${item.stock} left of one of your items` : "An item in your cart just sold out");
      const unit = item.price + optionsPrice(await resolveOptions(pool, line.id, line.options));
      subtotal += unit * line.qty;
    }
    theatre = items[0].theatre_id;
    counters.push({ store: storeId, name: items[0].name, subtotal });
  }
  const subtotal = counters.reduce((n, x) => n + x.subtotal, 0);
  const applied = await pickBasketOffer(pool, { theatre, groups: counters, code: input.promoCode });
  const discount = applied?.discount ?? 0;
  return {
    subtotal,
    discount,
    total: subtotal - discount,
    counters,
    offer: applied && { name: applied.offer.name, code: applied.offer.code, text: describeOffer(applied.offer) },
  };
}

/** The basket behind a tracking cookie, or a 404. */
export async function trackedBasket(id: string, tracking: string) {
  const b = (
    await pool.query(
      "select id,theatre_id,method,deliver_at,subtotal,discount,total,created from baskets where id=$1 and tracking_hash=$2",
      [id, hash(tracking)],
    )
  ).rows[0];
  if (!b) throw new Problem(404, "Order unavailable");
  return b as { id: string; theatre_id: string; method: string; deliver_at: string; subtotal: number; discount: number; total: number; created: string };
}

/**
 * Typical minutes from payment to "ready" at each counter over the last two weeks, from
 * the counter's own order history. Counters with fewer than three such orders get 10 minutes.
 */
export async function readyMinutes(theatre: string) {
  const rows = (
    await pool.query(
      `select o.store_id, count(*)::int as n,
         percentile_cont(0.5) within group (order by extract(epoch from r.created-c.created)) as seconds
       from orders o
       join lateral (select min(created) as created from events where order_id=o.id and action='captured') c on true
       join lateral (select min(created) as created from events where order_id=o.id and action='ready') r on true
       where o.theatre_id=$1 and o.method<>'counter' and o.created>now()-interval '14 days' and r.created>c.created
       group by o.store_id`,
      [theatre],
    )
  ).rows as { store_id: string; n: number; seconds: number }[];
  return new Map(rows.filter((r) => r.n >= 3).map((r) => [r.store_id, Math.max(5, Math.ceil(r.seconds / 60))]));
}

/** Everything the tracking page and receipt show: each counter's progress, items, tax and refunds. */
export async function basketView(id: string, tracking: string) {
  const b = await trackedBasket(id, tracking);
  const place = (
    await pool.query(
      "select s.label as seat,th.name as theatre,p.name as offer,p.code as offer_code from baskets b join seats s on s.id=b.seat_id join theatres th on th.id=b.theatre_id left join promotions p on p.id=b.promotion_id where b.id=$1",
      [id],
    )
  ).rows[0];
  const orders = (
    await pool.query(
      `select o.id,o.code,o.state,o.version,o.total,o.subtotal,o.discount,o.seller,o.created,s.name as store,s.id as store_id,
         (select coalesce(json_agg(json_build_object('name',l.name,'qty',l.qty,'price',l.price,'tax_bps',l.tax_bps,'tax_paise',l.tax_paise,'options',l.options) order by l.id),'[]')
            from order_lines l where l.order_id=o.id) as items,
         (select coalesce(json_agg(json_build_object('amount',m.amount,'status',m.status) order by m.created),'[]')
            from movements m where m.order_id=o.id and m.kind='refund') as refunds,
         (select coalesce(json_agg(json_build_object('action',e.action,'at',e.created) order by e.id),'[]')
            from events e where e.order_id=o.id) as steps
       from orders o join stores s on s.id=o.store_id where o.basket_id=$1 order by s.name`,
      [id],
    )
  ).rows;
  const paid = orders.some((o) => !["PENDING_PAYMENT", "EXPIRED"].includes(o.state));
  // Each counter's usual time to "ready", for the "ready in about N min" on the tracking page.
  const minutes = await readyMinutes(b.theatre_id);
  return { ...b, ...place, paid, orders: orders.map((o) => ({ ...o, ready_minutes: minutes.get(o.store_id) ?? 10 })) };
}

/**
 * Record the cart's payment. One Razorpay payment pays every counter order; each gets
 * its own payment row (`<payment>:<order code>`) that points back at the real payment.
 * All counter orders are recorded together or not at all.
 */
export async function captureBasket(id: string, ref: string, amount: number, currency: string, method: PayMethod = "razorpay") {
  await transaction(async (c) => {
    const b = (await c.query("select total from baskets where id=$1 for update", [id])).rows[0];
    if (!b || amount !== b.total || currency !== "INR") throw new Problem(409, "Capture mismatch");
    const orders = (await c.query("select id,code,total from orders where basket_id=$1 order by id", [id])).rows;
    for (const o of orders) await captureIn(c, o.id, `${ref}:${o.code}`, o.total, currency, method, ref);
  });
}

/** The customer can cancel the whole cart until any counter starts on it. Paid carts are refunded. */
export async function cancelBasket(id: string) {
  await transaction(async (c) => {
    await c.query("select id from baskets where id=$1 for update", [id]);
    const orders = (await c.query("select id,state from orders where basket_id=$1 order by id for update", [id])).rows;
    const live = orders.filter((o) => !["EXPIRED", "CANCELLED"].includes(o.state));
    if (!live.length) throw new Problem(409, "This order is already closed");
    if (live.some((o) => o.state === "PENDING_PAYMENT")) throw new Problem(409, "This order hasn't been paid yet");
    if (live.some((o) => !["RECEIVED", "HELD"].includes(o.state)))
      throw new Problem(409, "A counter has already started on your order, so it can't be cancelled now");
    for (const o of live) await cancelAndRefund(c, o.id, "customer", "Customer cancelled before preparation");
  });
}
