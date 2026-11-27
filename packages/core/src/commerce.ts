import { createHash, createHmac, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { transaction } from "../../db/src/index";
import type { Checkout, Action } from "../../contracts/src/index";
import { storeRoleQuery } from "./roles";
import { assertDistinctLines, lineKey, optionsPrice, resolveOptions, type ChosenOption, type LineInput } from "./options";
import { allocate, pickOffer } from "./promotions";
export class Problem extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function proof(key: string, label: string) {
  const secret = process.env.PILOT_SECRET;
  if (!secret || secret.length < 32)
    throw Error("PILOT_SECRET requires 32 or more characters");
  return createHmac("sha256", secret)
    .update(label + ":" + key)
    .digest("hex");
}
export async function checkout(input: Checkout, key: string) {
  if (!/^[a-f0-9-]{36}$/i.test(key))
    throw new Problem(400, "Missing checkout key");
  const lines = [...input.items].sort((a, b) => lineKey(a).localeCompare(lineKey(b)));
  assertDistinctLines(lines);
  const fingerprint = hash(JSON.stringify({ ...input, items: lines })),
    tracking = proof(key, "tracking"),
    code = proof(key, "collection").slice(0, 8);
  return transaction(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      hash(key),
    ]);
    const old = (
      await c.query("select id,request_hash from orders where key_hash=$1", [
        hash(key),
      ])
    ).rows[0];
    if (old && old.request_hash !== fingerprint)
      throw new Problem(409, "Checkout details changed");
    if (old)
      return {
        id: old.id,
        tracking,
        collection: input.method === "pickup" ? code : undefined,
      };
    const store = (
      await c.query(
        "select s.*,t.id as seat_id,t.closes from stores s join seats t on t.theatre_id=s.theatre_id where s.id=$1 and (t.tag_hash=$2 or exists(select 1 from legacy_tags lt where lt.tag_digest=$2 and lt.seat_id=t.id and lt.active)) and t.closes>now() for update of s",
        [input.store, hash(input.seatTag)],
      )
    ).rows[0];
    if (
      !store ||
      !store.accepting ||
      !(input.method === "seat" ? store.seat_delivery : store.pickup)
    )
      throw new Problem(409, "Ordering unavailable");
    if (
      !(
        await c.query("select enabled from service_flags where name='checkout'")
      ).rows[0]?.enabled
    )
      throw new Problem(503, "Ordering temporarily paused");
    // Customers pay the theatre directly, so a theatre must connect its payment account first.
    if (!(await c.query("select 1 from theatre_gateways where theatre_id=$1", [store.theatre_id])).rowCount)
      throw new Problem(409, "Online ordering isn't available at this theatre yet");
    // A theatre whose Cinezo subscription is cancelled stops taking orders.
    const subscription = (
      await c.query("select status from subscriptions where theatre_id=$1", [store.theatre_id])
    ).rows[0];
    if (subscription?.status === "cancelled") throw new Problem(409, "Ordering unavailable");
    const count = await c.query(
      "select count(*)::int as n from orders where store_id=$1 and state in ('PENDING_PAYMENT','HELD','RECEIVED','PREPARING','READY','OUT_FOR_DELIVERY')",
      [store.id],
    );
    if (count.rows[0].n >= store.max_open)
      throw new Problem(409, "Store is at capacity");
    const priced = await reserveAndPrice(c, store, lines, input.promoCode);
    const { subtotal, discount, total, applied } = priced;
    if (input.expectedTotal !== undefined && total !== input.expectedTotal) {
      throw new Problem(
        409,
        "Your total changed (a menu price or offer was updated). Review your cart before paying.",
      );
    }
    const order = (
      await c.query(
        `insert into orders(code,theatre_id,store_id,seat_id,method,delivery,key_hash,request_hash,tracking_hash,collection_hash,total,state,expires,subtotal,discount,promotion_id)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PENDING_PAYMENT',least(now()+interval '15 minutes',$12),$13,$14,$15) returning id`,
        [
          randomBytes(5).toString("hex"),
          store.theatre_id,
          store.id,
          store.seat_id,
          input.method,
          store.delivery,
          hash(key),
          fingerprint,
          hash(tracking),
          hash(code),
          total,
          store.closes,
          subtotal,
          discount,
          applied?.offer.id ?? null,
        ],
      )
    ).rows[0];
    await writeLines(c, order.id, store, priced);
    return {
      id: order.id,
      tracking,
      collection: input.method === "pickup" ? code : undefined,
    };
  });
}

type PricingStore = { id: string; theatre_id: string; name: string; seller_name?: string | null; gstin?: string | null; fssai?: string | null; support_email?: string | null };
export type Priced = Awaited<ReturnType<typeof reserveAndPrice>>;

export type Snapshot = { id: string; name: string; price: number; tax_bps: number; qty: number; stock: number; unit_cost: number | null; options: ChosenOption[] };

/** Reserve stock for each line and price it, including its size and add-ons. No offer applied. */
export async function reserveLines(c: PoolClient, store: PricingStore, lines: LineInput[]) {
  const snapshots: Snapshot[] = [];
  let subtotal = 0;
  for (const line of lines) {
    const options = await resolveOptions(c, line.id, line.options);
    const item = (
      await c.query(
        "update items set stock=stock-$3 where id=$1 and store_id=$2 and stock >= $3 and available returning id,name,price,tax_bps,stock,unit_cost",
        [line.id, store.id, line.qty],
      )
    ).rows[0];
    if (!item) throw new Problem(409, "Item unavailable");
    const unit = item.price + optionsPrice(options);
    if (unit < 1) throw new Problem(409, "Item unavailable");
    subtotal += unit * line.qty;
    snapshots.push({ ...item, price: unit, qty: line.qty, options });
  }
  return { snapshots, subtotal };
}

/**
 * Shared by online checkout and the counter POS: reserve stock for each line,
 * then apply the theatre's best offer. Must run inside the order's transaction.
 */
export async function reserveAndPrice(c: PoolClient, store: PricingStore, lines: LineInput[], promoCode?: string | null) {
  const { snapshots, subtotal } = await reserveLines(c, store, lines);
  // The theatre's best offer for this order (locked so a usage limit can't be overrun).
  const applied = await pickOffer(c, { theatre: store.theatre_id, store: store.id, subtotal, code: promoCode }, true);
  const discount = applied?.discount ?? 0;
  return {
    snapshots,
    subtotal,
    discount,
    total: subtotal - discount,
    applied,
    shares: allocate(snapshots.map((l) => l.price * l.qty), discount),
  };
}

/** Order lines (GST on the discounted price of each line) and the seller details printed on receipts. */
export async function writeLines(c: PoolClient, orderId: string, store: PricingStore, priced: { snapshots: Snapshot[]; shares: number[] }) {
  for (const [index, line] of priced.snapshots.entries()) {
    // GST is included in the price and charged on what the customer actually pays for the line.
    const net = line.price * line.qty - priced.shares[index];
    await c.query(
      "insert into order_lines(order_id,store_id,item_id,name,price,qty,tax_bps,tax_paise,discount_paise,options) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [orderId, store.id, line.id, line.name, line.price, line.qty, line.tax_bps,
        Math.round((net * line.tax_bps) / (10000 + line.tax_bps)), priced.shares[index],
        JSON.stringify(line.options.map(({ kind, name, price_delta }) => ({ kind, name, price_delta })))],
    );
    // Stock ledger: the sale, with the balance left and the cost of what was sold.
    await c.query(
      "insert into stock_movements(item_id,store_id,kind,change,balance,unit_cost,order_id) values($1,$2,'sale',$3,$4,$5,$6)",
      [line.id, store.id, -line.qty, line.stock, line.unit_cost, orderId],
    );
  }
  await c.query("update orders set seller=$2::jsonb where id=$1", [
    orderId,
    JSON.stringify({ name: store.seller_name ?? store.name, gstin: store.gstin, fssai: store.fssai, email: store.support_email }),
  ]);
}
export async function record(
  c: PoolClient,
  id: string,
  actor: string,
  action: string,
) {
  await c.query("insert into events(order_id,actor,action) values($1,$2,$3)", [
    id,
    actor,
    action,
  ]);
}
export async function restock(c: PoolClient, id: string) {
  // Items from an unpaid, cancelled or expired order go back on the shelf, and the ledger says so.
  const back = await c.query(
    "update items i set stock=i.stock+l.qty from (select item_id,sum(qty)::int as qty from order_lines where order_id=$1 group by item_id) l where i.id=l.item_id returning i.id,i.store_id,i.stock,i.unit_cost,l.qty",
    [id],
  );
  for (const r of back.rows)
    await c.query(
      "insert into stock_movements(item_id,store_id,kind,change,balance,unit_cost,order_id) values($1,$2,'cancel',$3,$4,$5,$6)",
      [r.id, r.store_id, r.qty, r.stock, r.unit_cost, id],
    );
}
export async function expireOne() {
  return transaction(async (c) => {
    const order = (
      await c.query(
        "select id from orders where state='PENDING_PAYMENT' and expires<=now() order by expires limit 1 for update skip locked",
      )
    ).rows[0];
    if (!order) return false;
    await restock(c, order.id);
    await c.query(
      "update orders set state='EXPIRED',version=version+1 where id=$1",
      [order.id],
    );
    await record(c, order.id, "worker", "expired");
    return true;
  });
}
export type PayMethod = "razorpay" | "upi_qr" | "cash";
export const capture = (
  id: string,
  ref: string,
  amount: number,
  currency: string,
  method: PayMethod = "razorpay",
) => transaction((c) => captureIn(c, id, ref, amount, currency, method, null));

/**
 * Record a payment for one order inside the caller's transaction. `gatewayRef` is the
 * real Razorpay payment id when one payment covers several counter orders (a cart).
 */
export async function captureIn(
  c: PoolClient,
  id: string,
  ref: string,
  amount: number,
  currency: string,
  method: PayMethod,
  gatewayRef: string | null,
) {
  const o = (
    await c.query(
      "select *,expires<=now() as expired from orders where id=$1 for update",
      [id],
    )
  ).rows[0];
  if (!o || amount !== o.total || currency !== "INR")
    throw new Problem(409, "Capture mismatch");
  const main = o.state === "PENDING_PAYMENT" && !o.expired;
  const added = await c.query(
    "insert into payments(provider_ref,order_id,amount,currency,main,method,gateway_ref) values($1,$2,$3,$4,$5,$6,$7) on conflict(provider_ref) do nothing returning provider_ref",
    [ref, id, amount, currency, main, method, gatewayRef],
  );
  if (!added.rowCount) {
    const prior = (
      await c.query("select order_id from payments where provider_ref=$1", [
        ref,
      ])
    ).rows[0];
    if (prior.order_id !== id)
      throw new Problem(409, "Payment reference mismatch");
    return;
  }
  if (!main) {
    await c.query(
      "insert into movements(order_id,payment_ref,kind,amount,request_key,reason) values($1,$2,'refund',$3,$4,'Late or extra capture')",
      [id, ref, amount, "extra:" + ref],
    );
    if (o.state === "PENDING_PAYMENT") {
      await restock(c, id);
      await c.query(
        "update orders set state='EXPIRED',version=version+1 where id=$1",
        [id],
      );
    }
    await record(c, id, "provider", "refund_due");
    return;
  }
  // Online orders wait for the store to accept them; "at the interval" orders are held until staff
  // release them. A paid counter sale is handed over on the spot, or goes into preparation when
  // staff sent it to the kitchen.
  await c.query(
    `update orders set state=case when method='counter' then (case when counter_kitchen then 'PREPARING' else 'COLLECTED' end)
         when deliver_at='interval' then 'HELD' else 'RECEIVED' end,
       accepted_deadline=case when method='counter' or deliver_at='interval' then null else now()+interval '10 minutes' end,
       version=version+1 where id=$1`,
    [id],
  );
  await record(c, id, method === "cash" ? "cashier" : "provider", "captured");
}
export async function changeOrder(
  id: string,
  store: string,
  user: string,
  input: Action,
) {
  return transaction(async (c) => {
    const role = (await c.query(storeRoleQuery, [user, store])).rows[0]?.role;
    const o = (
      await c.query(
        "select * from orders where id=$1 and store_id=$2 for update",
        [id, store],
      )
    ).rows[0];
    if (!role || !o) throw new Problem(404, "Order unavailable");
    if (o.version !== input.version)
      throw new Problem(409, "Refresh this order");
    const staff = role === "owner" || role === "kitchen";
    let state = o.state,
      assignee = o.assigned_to;
    switch (input.action) {
      case "accept":
        if (!staff || state !== "RECEIVED") break;
        state = "PREPARING";
        break;
      case "ready":
        if (!staff || state !== "PREPARING") break;
        state = "READY";
        break;
      case "collect":
        // Online pickups need the customer's collection code; a counter sale is handed
        // across the counter by the staff who rang it up.
        if (
          !staff ||
          !["pickup", "counter"].includes(o.method) ||
          state !== "READY" ||
          (o.method === "pickup" && hash(input.code ?? "") !== o.collection_hash)
        )
          break;
        state = "COLLECTED";
        break;
      case "claim":
        if (
          role !== "runner" ||
          o.delivery !== "claim" ||
          o.method !== "seat" ||
          state !== "READY" ||
          assignee
        )
          break;
        assignee = user;
        break;
      case "assign": {
        if (
          role !== "owner" ||
          o.delivery === "staff" ||
          o.method !== "seat" ||
          !input.runner ||
          !["READY", "OUT_FOR_DELIVERY"].includes(state)
        )
          break;
        // Store runners and theatre-wide runners can both be assigned.
        const runner = (await c.query(storeRoleQuery, [input.runner, store])).rows[0]?.role;
        if (runner === "runner") assignee = input.runner;
        break;
      }
      case "dispatch":
        if (
          o.method !== "seat" ||
          state !== "READY" ||
          !(o.delivery === "staff" ? staff : assignee === user)
        )
          break;
        state = "OUT_FOR_DELIVERY";
        assignee = user;
        break;
      case "deliver":
        if (state !== "OUT_FOR_DELIVERY" || assignee !== user) break;
        state = "DELIVERED";
        break;
      case "reject":
        if (!staff || !["HELD", "RECEIVED", "PREPARING"].includes(state)) break;
        state = "CANCELLED";
        break;
      case "release":
        // The interval has started: a held order joins the queue like a new order.
        if (!staff || state !== "HELD") break;
        state = "RECEIVED";
        break;
    }
    if (state === o.state && assignee === o.assigned_to)
      throw new Problem(409, "Action unavailable");
    await c.query(
      "update orders set state=$1,assigned_to=$2,version=version+1,accepted_deadline=case when $4 then now()+interval '10 minutes' else accepted_deadline end where id=$3",
      [state, assignee, id, input.action === "release"],
    );
    // A rejected order is refunded in full from the theatre's account. Fulfilled orders
    // need nothing more: the money is already in the theatre's account.
    if (state === "CANCELLED")
      await c.query(
        `insert into movements(order_id,payment_ref,kind,amount,request_key,reason,status,bank_ref) select $1,provider_ref,'refund',$2,$3,$4,case when method='cash' then 'settled' else 'due' end, case when method='cash' then 'cash drawer' end from payments where order_id=$1 and main`,
        [id, o.total, "close:" + id, state],
      );
    await record(c, id, user, input.action);
    return { state, version: o.version + 1 };
  });
}
// Local refund simulator: stands in for the theatre's Razorpay account. References are
// deterministic, so a retry is observable.
export async function simulateMovement() {
  if (
    process.env.APP_ENV !== "local" ||
    process.env.PAYMENTS_MODE !== "fixture"
  )
    throw Error("Fixture worker requires explicit local mode");
  return transaction(async (c) => {
    const m = (
      await c.query(
        "select * from movements where status='due' and kind='refund' order by created limit 1 for update skip locked",
      )
    ).rows[0];
    if (!m) return false;
    await c.query(
      "update movements set status='settled',provider_ref=$2 where id=$1",
      [m.id, "fixture_refund_" + m.id],
    );
    await record(c, m.order_id, "fixture-worker", "refund");
    return true;
  });
}

export async function refundOrder(
  store: string,
  id: string,
  user: string,
  amount: number,
  key: string,
  reason: string,
) {
  return transaction(async (c) => {
    const owner = (await c.query(storeRoleQuery, [user, store])).rows[0]?.role === "owner";
    const o = (
      await c.query(
        "select * from orders where id=$1 and store_id=$2 for update",
        [id, store],
      )
    ).rows[0];
    if (!owner || !o) throw new Problem(404, "Order unavailable");
    const prior = (
      await c.query(
        "select * from refund_requests where order_id=$1 and request_key=$2",
        [id, key],
      )
    ).rows[0];
    if (prior) {
      if (prior.amount !== amount || prior.reason !== reason)
        throw new Problem(409, "Refund key conflict");
      return { id: prior.id };
    }
    if (!["DELIVERED", "COLLECTED"].includes(o.state))
      throw new Problem(409, "Use rejection for an unfulfilled order");
    const payment = (
      await c.query(
        "select provider_ref,method from payments where order_id=$1 and main",
        [id],
      )
    ).rows[0];
    const refunded = (
      await c.query(
        "select coalesce(sum(amount),0)::int as amount from movements where payment_ref=$1 and kind='refund'",
        [payment.provider_ref],
      )
    ).rows[0].amount;
    if (
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount + refunded > o.total
    )
      throw new Problem(409, "Amount exceeds refundable balance");
    const r = (
      await c.query(
        "insert into refund_requests(order_id,request_key,amount,reason,actor) values($1,$2,$3,$4,$5) returning id",
        [id, key, amount, reason, user],
      )
    ).rows[0];
    // Online and UPI payments are paid back from the theatre's Razorpay account by the worker;
    // a cash sale is refunded from the drawer on the spot.
    const fromDrawer = payment.method === "cash";
    await c.query(
      "insert into movements(order_id,payment_ref,kind,amount,request_key,reason,status,bank_ref) values($1,$2,'refund',$3,$4,$5,$6,$7)",
      [id, payment.provider_ref, amount, "refund:" + r.id, reason, fromDrawer ? "settled" : "due", fromDrawer ? "cash drawer" : null],
    );
    await record(c, id, user, "refund_requested");
    return { id: r.id };
  });
}

export async function cancelAndRefund(
  c: PoolClient,
  id: string,
  actor: string,
  reason: string,
) {
  const o = (await c.query("select * from orders where id=$1 for update", [id]))
    .rows[0];
  if (!o || !["RECEIVED", "HELD"].includes(o.state))
    throw new Problem(409, "Kitchen has already started or order is closed");
  await c.query(
    "update orders set state='CANCELLED',version=version+1 where id=$1",
    [id],
  );
  await restock(c, id);
  await c.query(
    "insert into movements(order_id,payment_ref,kind,amount,request_key,reason,status,bank_ref) select $1,provider_ref,'refund',$2,$3,$4,case when method='cash' then 'settled' else 'due' end, case when method='cash' then 'cash drawer' end from payments where order_id=$1 and main",
    [id, o.total, "close:" + id, reason],
  );
  await record(c, id, actor, reason);
}
export const customerCancel = (id: string) =>
  transaction((c) =>
    cancelAndRefund(c, id, "customer", "Customer cancelled before preparation"),
  );
export const timeoutOne = () =>
  transaction(async (c) => {
    const row = (
      await c.query(
        "select id from orders where state='RECEIVED' and accepted_deadline<now() order by accepted_deadline limit 1 for update skip locked",
      )
    ).rows[0];
    if (!row) return false;
    await cancelAndRefund(c, row.id, "worker", "Kitchen acceptance timed out");
    return true;
  });

/**
 * The interval has started on a screen: every order held for it at this counter joins
 * the queue as a new order. Seats are labelled "<screen> · <seat>", e.g. "Screen 2 · F12".
 */
export async function releaseInterval(store: string, user: string, screen: string) {
  return transaction(async (c) => {
    const role = (await c.query(storeRoleQuery, [user, store])).rows[0]?.role;
    if (role !== "owner" && role !== "kitchen") throw new Problem(404, "Store unavailable");
    const held = (
      await c.query(
        "update orders o set state='RECEIVED',version=version+1,accepted_deadline=now()+interval '10 minutes' from seats t where t.id=o.seat_id and o.store_id=$1 and o.state='HELD' and split_part(t.label,' · ',1)=$2 returning o.id",
        [store, screen],
      )
    ).rows;
    for (const o of held) await record(c, o.id, user, "release");
    return { released: held.length };
  });
}
