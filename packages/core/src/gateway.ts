/**
 * Razorpay, per theatre. Every theatre takes its customers' payments in its own
 * Razorpay account using keys it connects in the theatre console; Cinezo never
 * holds order money. Checkout, payment verification, webhooks, reconciliation,
 * refunds and disputes all use the keys of the theatre that owns the order.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, transaction } from "../../db/src/index";
import { captureBasket } from "./basket";
import { capture, Problem } from "./commerce";
import { seal, unseal } from "./secrets";

export const fixtureMode = () =>
  process.env.APP_ENV === "local" && process.env.PAYMENTS_MODE === "fixture";

/** Server-wide settings. Each theatre's own keys are checked when it connects them. */
export function requireGateway() {
  if (fixtureMode()) return;
  if (
    process.env.APP_ENV !== "staging" ||
    process.env.PAYMENTS_MODE !== "razorpay-test" ||
    !process.env.CINEZO_SECRETS_KEY
  )
    throw Error(
      "Configure staging with PAYMENTS_MODE=razorpay-test and CINEZO_SECRETS_KEY, or an explicit local fixture",
    );
}

/** Live keys stay off until live payments are certified (docs/PRODUCTION_LAUNCH_GATE.md). */
export const liveKeysAllowed = () => false;

type Query = Pick<PoolClient, "query">;
type Credentials = { theatre: string; keyId: string; keySecret: string; webhookSecret: string };
type Entity = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  receipt?: string;
  order_id?: string;
  captured?: boolean;
  items?: Entity[];
  payment_id?: string;
  image_url?: string;
  payment_amount?: number;
};

export async function theatreCredentials(theatre: string, q: Query = pool): Promise<Credentials> {
  const row = (await q.query("select * from theatre_gateways where theatre_id=$1", [theatre])).rows[0];
  if (!row) throw new Problem(409, "This theatre hasn't connected online payments yet");
  return { theatre, keyId: row.key_id, keySecret: unseal(row.key_secret), webhookSecret: unseal(row.webhook_secret) };
}
async function orderTheatre(order: string) {
  const row = (await pool.query("select theatre_id from orders where id=$1", [order])).rows[0];
  if (!row) throw new Problem(404, "Order unavailable");
  return row.theatre_id as string;
}

async function provider(
  creds: Pick<Credentials, "keyId" | "keySecret">,
  path: string,
  method = "GET",
  body?: unknown,
  extra: Record<string, string> = {},
): Promise<Entity> {
  requireGateway();
  if (fixtureMode()) throw Error("Provider access is disabled in local fixture mode");
  const token = Buffer.from(creds.keyId + ":" + creds.keySecret).toString("base64");
  const r = await fetch("https://api.razorpay.com/v1" + path, {
    method,
    headers: { Authorization: "Basic " + token, "Content-Type": "application/json", ...extra },
    signal: AbortSignal.timeout(10000),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status === 401) throw new Problem(502, "Razorpay rejected this theatre's keys");
  if (!r.ok) throw new Problem(503, "Payment provider unavailable");
  return r.json() as Promise<Entity>;
}
function signed(body: Buffer | string, signature: string, secret: string) {
  const digest = createHmac("sha256", secret).update(body).digest();
  return /^[a-f0-9]{64}$/.test(signature) && timingSafeEqual(digest, Buffer.from(signature, "hex"));
}

// ── Connecting a theatre's account ───────────────────────────────
export type GatewayInput = { keyId: string; keySecret: string; webhookSecret: string };

export async function connectGateway(theatre: string, actor: string, input: GatewayInput) {
  const keyId = input.keyId.trim(), keySecret = input.keySecret.trim(), webhookSecret = input.webhookSecret.trim();
  const match = /^rzp_(test|live)_[A-Za-z0-9]{6,40}$/.exec(keyId);
  if (!match) throw new Problem(400, "That doesn't look like a Razorpay Key ID (it starts with rzp_test_ or rzp_live_)");
  const mode = match[1] as "test" | "live";
  if (mode === "live" && !liveKeysAllowed())
    throw new Problem(400, "Live keys can't be used yet. Connect your Razorpay test keys for now.");
  if (keySecret.length < 10 || keySecret.length > 100) throw new Problem(400, "Enter the Key Secret shown next to the Key ID");
  if (webhookSecret.length < 8 || webhookSecret.length > 200) throw new Problem(400, "Enter the webhook secret you set in Razorpay (8+ characters)");
  // Ask Razorpay whether the keys work before saving them. The local preview has no network access to Razorpay.
  let verified = false;
  if (!fixtureMode()) {
    try {
      await provider({ keyId, keySecret }, "/orders?count=1");
      verified = true;
    } catch (error) {
      if (error instanceof Problem && error.status === 502)
        throw new Problem(400, "Razorpay didn't accept these keys. Check the Key ID and Key Secret.");
      throw new Problem(503, "Couldn't reach Razorpay to check the keys. Try again in a minute.");
    }
  }
  await transaction(async (c) => {
    await c.query(
      `insert into theatre_gateways(theatre_id,key_id,key_secret,webhook_secret,mode,verified_at,connected_by,updated)
       values($1,$2,$3,$4,$5,case when $6 then now() end,$7,now())
       on conflict(theatre_id) do update set key_id=excluded.key_id,key_secret=excluded.key_secret,
         webhook_secret=excluded.webhook_secret,mode=excluded.mode,verified_at=excluded.verified_at,
         connected_by=excluded.connected_by,updated=now()`,
      [theatre, keyId, seal(keySecret), seal(webhookSecret), mode, verified, actor],
    );
    await c.query("insert into audit_log(actor,action,entity) values($1,'payments_connected',$2)", [actor, theatre]);
  });
}

export async function disconnectGateway(theatre: string, actor: string) {
  await transaction(async (c) => {
    if (!(await c.query("delete from theatre_gateways where theatre_id=$1", [theatre])).rowCount)
      throw new Problem(404, "Payments aren't connected");
    await c.query("insert into audit_log(actor,action,entity) values($1,'payments_disconnected',$2)", [actor, theatre]);
  });
}

/** What the theatre console shows. Secrets never leave the server. */
export async function gatewayStatus(theatre: string) {
  const row = (
    await pool.query("select key_id,mode,verified_at,updated,last_webhook from theatre_gateways where theatre_id=$1", [theatre])
  ).rows[0];
  if (!row) return { connected: false as const };
  return {
    connected: true as const,
    provider: "razorpay",
    key: row.key_id.slice(0, 9) + "••••" + row.key_id.slice(-4),
    mode: row.mode as "test" | "live",
    verified_at: row.verified_at as string | null,
    updated: row.updated as string,
    last_webhook: row.last_webhook as string | null,
    checked: !fixtureMode(),
  };
}

// ── Customer checkout ────────────────────────────────────────────
export async function providerCheckout(id: string) {
  const existing = (
    await pool.query(
      "select o.total,o.state,o.theatre_id,g.provider_order from orders o left join gateway_orders g on g.order_id=o.id where o.id=$1",
      [id],
    )
  ).rows[0];
  if (existing?.state !== "PENDING_PAYMENT") throw new Problem(409, "Checkout is no longer pending");
  const creds = await theatreCredentials(existing.theatre_id);
  let providerId = existing.provider_order;
  if (!providerId) {
    const inserted = await pool.query(
      "insert into gateway_orders(order_id,status) values($1,'creating') on conflict do nothing returning order_id",
      [id],
    );
    if (!inserted.rowCount) throw new Problem(409, "Checking the original payment request");
    try {
      const result = await provider(creds, "/orders", "POST", { amount: existing.total, currency: "INR", receipt: id });
      if (!result.id || result.receipt !== id || result.amount !== existing.total || result.currency !== "INR")
        throw Error("Unexpected order response");
      providerId = result.id;
      await pool.query("update gateway_orders set provider_order=$2,status='ready' where order_id=$1", [id, providerId]);
    } catch {
      await pool.query("update gateway_orders set status='held' where order_id=$1", [id]);
      throw new Problem(503, "Checkout awaiting reconciliation");
    }
  }
  return { key: creds.keyId, order_id: providerId, amount: existing.total, currency: "INR" };
}

/**
 * Confirm a payment with the theatre's Razorpay account, then record it. `theatre`
 * (from a webhook URL) must own the order, so one theatre's events can't touch another's.
 */
export async function verifyPayment(providerId: string, paymentId: string, theatre?: string) {
  const local = (
    await pool.query(
      "select g.order_id,o.total,o.theatre_id from gateway_orders g join orders o on o.id=g.order_id where provider_order=$1",
      [providerId],
    )
  ).rows[0];
  if (!local) return verifyBasketPayment(providerId, paymentId, theatre);
  if (theatre && local.theatre_id !== theatre) throw new Problem(409, "Unmatched provider order");
  const p = await provider(await theatreCredentials(local.theatre_id), "/payments/" + encodeURIComponent(paymentId));
  if (
    p.id !== paymentId ||
    p.order_id !== providerId ||
    p.status !== "captured" ||
    p.captured !== true ||
    p.amount !== local.total ||
    p.currency !== "INR"
  )
    throw new Problem(409, "Payment verification pending");
  await capture(local.order_id, p.id, p.amount, p.currency);
}

/** The same checks for a theatre-wide cart: one Razorpay payment for every counter's order. */
async function verifyBasketPayment(providerId: string, paymentId: string, theatre?: string) {
  const local = (
    await pool.query(
      "select g.basket_id,b.total,b.theatre_id from basket_gateway_orders g join baskets b on b.id=g.basket_id where provider_order=$1",
      [providerId],
    )
  ).rows[0];
  if (!local || (theatre && local.theatre_id !== theatre)) throw new Problem(409, "Unmatched provider order");
  const p = await provider(await theatreCredentials(local.theatre_id), "/payments/" + encodeURIComponent(paymentId));
  if (
    p.id !== paymentId ||
    p.order_id !== providerId ||
    p.status !== "captured" ||
    p.captured !== true ||
    p.amount !== local.total ||
    p.currency !== "INR"
  )
    throw new Problem(409, "Payment verification pending");
  await captureBasket(local.basket_id, p.id, p.amount, p.currency);
}

/** Razorpay checkout for a cart: one provider order for the cart's total. */
export async function basketCheckout(id: string) {
  const b = (
    await pool.query(
      `select b.total,b.theatre_id,g.provider_order,
         bool_and(o.state='PENDING_PAYMENT' and o.expires>now()) as pending
       from baskets b join orders o on o.basket_id=b.id left join basket_gateway_orders g on g.basket_id=b.id
       where b.id=$1 group by b.id,g.provider_order`,
      [id],
    )
  ).rows[0];
  if (!b?.pending) throw new Problem(409, "Checkout is no longer pending");
  const creds = await theatreCredentials(b.theatre_id);
  let providerId = b.provider_order;
  if (!providerId) {
    const inserted = await pool.query(
      "insert into basket_gateway_orders(basket_id,status) values($1,'creating') on conflict do nothing returning basket_id",
      [id],
    );
    if (!inserted.rowCount) throw new Problem(409, "Checking the original payment request");
    try {
      const result = await provider(creds, "/orders", "POST", { amount: b.total, currency: "INR", receipt: id });
      if (!result.id || result.receipt !== id || result.amount !== b.total || result.currency !== "INR")
        throw Error("Unexpected order response");
      providerId = result.id;
      await pool.query("update basket_gateway_orders set provider_order=$2,status='ready' where basket_id=$1", [id, providerId]);
    } catch {
      await pool.query("update basket_gateway_orders set status='held' where basket_id=$1", [id]);
      throw new Problem(503, "Checkout awaiting reconciliation");
    }
  }
  return { key: creds.keyId, order_id: providerId, amount: b.total, currency: "INR" };
}

export async function verifyBasketCallback(id: string, payment: string, signature: string) {
  const row = (
    await pool.query(
      "select g.provider_order,b.theatre_id from basket_gateway_orders g join baskets b on b.id=g.basket_id where g.basket_id=$1",
      [id],
    )
  ).rows[0];
  if (!row?.provider_order) throw new Problem(400, "Invalid confirmation");
  const creds = await theatreCredentials(row.theatre_id);
  if (!signed(row.provider_order + "|" + payment, signature, creds.keySecret)) throw new Problem(400, "Invalid confirmation");
  await verifyBasketPayment(row.provider_order, payment, row.theatre_id);
}

export async function verifyCallback(id: string, payment: string, signature: string) {
  const row = (
    await pool.query(
      "select g.provider_order,o.theatre_id from gateway_orders g join orders o on o.id=g.order_id where g.order_id=$1",
      [id],
    )
  ).rows[0];
  if (!row?.provider_order) throw new Problem(400, "Invalid confirmation");
  const creds = await theatreCredentials(row.theatre_id);
  if (!signed(row.provider_order + "|" + payment, signature, creds.keySecret))
    throw new Problem(400, "Invalid confirmation");
  await verifyPayment(row.provider_order, payment, row.theatre_id);
}

// ── Webhooks: one URL per theatre, checked with that theatre's secret ──
export async function enqueueWebhook(theatre: string, raw: Buffer, id: string, signature: string) {
  if (!/^[0-9a-f-]{36}$/i.test(theatre) || !id || id.length > 200) throw new Problem(400, "Invalid webhook");
  const creds = await theatreCredentials(theatre).catch(() => null);
  if (!creds || !signed(raw, signature, creds.webhookSecret)) throw new Problem(400, "Invalid webhook");
  const body = JSON.parse(raw.toString("utf8")),
    p = body.payload?.payment?.entity;
  const dispute = body.payload?.dispute?.entity,
    refund = body.payload?.refund?.entity,
    qr = body.payload?.qr_code?.entity;
  const resource = {
    id: dispute?.id ?? refund?.id ?? qr?.id ?? null,
    payment: dispute?.payment_id ?? refund?.payment_id ?? null,
    amount: dispute?.amount ?? null,
  };
  await pool.query(
    "insert into webhook_inbox(id,kind,payment_ref,provider_order,resource,theatre_id) values($1,$2,$3,$4,$5,$6) on conflict do nothing",
    [theatre + ":" + id, body.event, p?.id ?? null, p?.order_id ?? body.payload?.order?.entity?.id ?? null, resource, theatre],
  );
  await pool.query("update theatre_gateways set last_webhook=now() where theatre_id=$1", [theatre]);
}

export async function processWebhook() {
  const event = await transaction(
    async (c) =>
      (
        await c.query(
          `update webhook_inbox set attempts=attempts+1,available=now()+interval '60 seconds' where id=(select id from webhook_inbox where processed is null and available<=now() and attempts<20 order by received limit 1 for update skip locked) returning *`,
        )
      ).rows[0],
  );
  if (!event) return false;
  const theatre = event.theatre_id as string | null;
  if (theatre) {
    if (event.kind === "payment.captured") await verifyPayment(event.provider_order, event.payment_ref, theatre);
    if (event.kind === "order.paid" && event.provider_order) {
      const result = await provider(
        await theatreCredentials(theatre),
        "/orders/" + encodeURIComponent(event.provider_order) + "/payments",
      );
      for (const p of result.items ?? []) if (p.status === "captured") await verifyPayment(event.provider_order, p.id, theatre);
    }
    if (event.kind === "qr_code.credited" && event.resource?.id) {
      const sale = (
        await pool.query(
          "select pp.order_id from pos_payments pp join orders o on o.id=pp.order_id where pp.qr_id=$1 and o.theatre_id=$2",
          [event.resource.id, theatre],
        )
      ).rows[0];
      if (!sale) throw new Problem(409, "Unmatched QR code");
      await checkCounterQr(sale.order_id, true);
    }
    if (event.kind.startsWith("refund."))
      await pool.query(
        "update movements set checked=now()-interval '5 minutes' where provider_ref=$1 and order_id in (select id from orders where theatre_id=$2)",
        [event.resource?.id, theatre],
      );
    if (event.kind.startsWith("payment.dispute.") && event.resource?.id) {
      const d = await provider(await theatreCredentials(theatre), "/disputes/" + encodeURIComponent(event.resource.id));
      const pay = (
        await pool.query(
          "select p.order_id from payments p join orders o on o.id=p.order_id where (p.provider_ref=$1 or p.gateway_ref=$1) and o.theatre_id=$2 order by p.order_id limit 1",
          [d.payment_id, theatre],
        )
      ).rows[0];
      if (!pay) throw new Problem(409, "Unmatched dispute");
      await pool.query(
        "insert into provider_disputes values($1,$2,$3,$4,now()) on conflict(id) do update set state=excluded.state,updated=now()",
        [d.id, pay.order_id, d.amount, d.status],
      );
    }
  }
  await pool.query("update webhook_inbox set processed=now() where id=$1", [event.id]);
  return true;
}

/** Recover payments whose confirmation never arrived (closed tab, lost webhook). */
export async function reconcilePayment() {
  const row = await transaction(
    async (c) =>
      (
        await c.query(
          `update gateway_orders g set checked=now() where order_id=(select g2.order_id from gateway_orders g2 join orders o on o.id=g2.order_id where o.state in ('PENDING_PAYMENT','EXPIRED') and g2.checked<now()-interval '2 minutes' and o.created>now()-interval '7 days' order by g2.checked limit 1 for update of g2 skip locked) returning *`,
        )
      ).rows[0],
  );
  if (!row) return false;
  const theatre = await orderTheatre(row.order_id);
  const creds = await theatreCredentials(theatre);
  if (!row.provider_order) {
    const possible = await provider(creds, "/orders?receipt=" + encodeURIComponent(row.order_id));
    const matches = possible.items?.filter((o) => o.receipt === row.order_id) ?? [];
    if (matches.length !== 1) return true;
    await pool.query("update gateway_orders set provider_order=$2,status='ready' where order_id=$1", [row.order_id, matches[0].id]);
    row.provider_order = matches[0].id;
  }
  const payments = await provider(creds, "/orders/" + encodeURIComponent(row.provider_order) + "/payments");
  for (const p of payments.items ?? []) if (p.status === "captured") await verifyPayment(row.provider_order, p.id, theatre);
  return true;
}

/** The same recovery for carts paid once across several counters. */
export async function reconcileBasketPayment() {
  const row = await transaction(
    async (c) =>
      (
        await c.query(
          `update basket_gateway_orders g set checked=now() where basket_id=(select g2.basket_id from basket_gateway_orders g2 join baskets b on b.id=g2.basket_id
             where g2.checked<now()-interval '2 minutes' and b.created>now()-interval '7 days'
               and exists(select 1 from orders o where o.basket_id=b.id and o.state in ('PENDING_PAYMENT','EXPIRED'))
             order by g2.checked limit 1 for update of g2 skip locked) returning g.*,(select theatre_id from baskets where id=g.basket_id) as theatre_id`,
        )
      ).rows[0],
  );
  if (!row) return false;
  const creds = await theatreCredentials(row.theatre_id);
  if (!row.provider_order) {
    const possible = await provider(creds, "/orders?receipt=" + encodeURIComponent(row.basket_id));
    const matches = possible.items?.filter((o) => o.receipt === row.basket_id) ?? [];
    if (matches.length !== 1) return true;
    await pool.query("update basket_gateway_orders set provider_order=$2,status='ready' where basket_id=$1", [row.basket_id, matches[0].id]);
    row.provider_order = matches[0].id;
  }
  const payments = await provider(creds, "/orders/" + encodeURIComponent(row.provider_order) + "/payments");
  for (const p of payments.items ?? []) if (p.status === "captured") await verifyBasketPayment(row.provider_order, p.id, row.theatre_id);
  return true;
}

/** The Razorpay payment behind a payment row: itself, or the cart payment it is part of. */
async function gatewayPayment(ref: string) {
  const row = (await pool.query("select coalesce(gateway_ref,provider_ref) as ref from payments where provider_ref=$1", [ref])).rows[0];
  return (row?.ref ?? ref) as string;
}

// ── Refunds, paid back from the theatre's own account ────────────
export async function submitMovement() {
  const m = await transaction(
    async (c) =>
      (
        await c.query(
          `update movements set status='processing',checked=now() where id=(select id from movements where status='due' and kind='refund' order by created limit 1 for update skip locked) returning *`,
        )
      ).rows[0],
  );
  if (!m) return false;
  try {
    const creds = await theatreCredentials(await orderTheatre(m.order_id));
    // The movement id is the idempotency key, so a retry can never refund twice.
    const ref = (
      await provider(
        creds,
        "/payments/" + encodeURIComponent(await gatewayPayment(m.payment_ref)) + "/refund",
        "POST",
        { amount: m.amount, receipt: m.id },
        { "X-Refund-Idempotency": m.id },
      )
    ).id;
    if (!ref) throw Error("Missing refund reference");
    await pool.query("update movements set provider_ref=$2 where id=$1", [m.id, ref]);
  } catch {
    await pool.query("update movements set status='held' where id=$1", [m.id]);
  }
  return true;
}

export async function reconcileMovement() {
  const m = await transaction(
    async (c) =>
      (
        await c.query(
          `update movements set checked=now() where id=(select id from movements where status='processing' and kind='refund' and checked < now()-interval '60 seconds' order by checked limit 1 for update skip locked) returning *`,
        )
      ).rows[0],
  );
  if (!m) return false;
  if (!m.provider_ref) {
    // A worker may have stopped after Razorpay accepted the refund; the theatre can retry safely.
    await pool.query(
      "update movements set status='held' where id=$1 and provider_ref is null and created<now()-interval '10 minutes'",
      [m.id],
    );
    return true;
  }
  const observed = await provider(
    await theatreCredentials(await orderTheatre(m.order_id)),
    "/refunds/" + encodeURIComponent(m.provider_ref),
  );
  if (
    observed.payment_id !== (await gatewayPayment(m.payment_ref)) ||
    observed.id !== m.provider_ref ||
    observed.amount !== m.amount ||
    observed.currency !== "INR" ||
    observed.status === "failed"
  ) {
    await pool.query("update movements set status='held' where id=$1", [m.id]);
    return true;
  }
  if (observed.status === "processed")
    await pool.query("update movements set status='settled' where id=$1 and status='processing'", [m.id]);
  return true;
}

/**
 * A refund that needs attention, handled by the theatre that owns the order:
 * try again through Razorpay, or record that it was refunded another way.
 */
export async function resolveRefund(
  theatre: string,
  id: string,
  actor: string,
  input: { action: "retry" } | { action: "refunded_elsewhere"; reference: string },
) {
  await transaction(async (c) => {
    const m = (
      await c.query(
        "select m.* from movements m join orders o on o.id=m.order_id where m.id=$1 and m.kind='refund' and o.theatre_id=$2 for update of m",
        [id, theatre],
      )
    ).rows[0];
    if (!m || m.status !== "held") throw new Problem(409, "This refund doesn't need attention");
    if (input.action === "retry")
      await c.query(
        m.provider_ref
          ? "update movements set status='processing',checked=now()-interval '2 minutes' where id=$1"
          : "update movements set status='due' where id=$1",
        [id],
      );
    else await c.query("update movements set status='settled',bank_ref=$2 where id=$1", [id, input.reference]);
    await c.query("insert into audit_log(actor,action,entity) values($1,$2,$3)", [
      actor,
      input.action === "retry" ? "refund_retried" : "refund_marked_paid " + input.reference,
      id,
    ]);
  });
}

// ── Counter sales: a single-use UPI QR from the theatre's Razorpay account ──
const QR_MINUTES = 15;

/** Create the QR a customer scans at the counter. Fixed amount, single use, closes after 15 minutes. */
export async function createCounterQr(orderId: string) {
  const o = (
    await pool.query(
      "select o.total,o.code,o.theatre_id,s.name as store from orders o join stores s on s.id=o.store_id where o.id=$1 and o.method='counter' and o.state='PENDING_PAYMENT'",
      [orderId],
    )
  ).rows[0];
  if (!o) throw new Problem(409, "This sale is no longer waiting for payment");
  if (fixtureMode()) {
    // The local preview can't reach Razorpay: show a stand-in UPI QR and a "simulate payment" button.
    const upi = `upi://pay?pa=cinezo-preview@razorpay&pn=${encodeURIComponent(o.store)}&am=${(o.total / 100).toFixed(2)}&cu=INR&tn=${o.code}`;
    await pool.query("insert into pos_payments(order_id,upi) values($1,$2) on conflict(order_id) do nothing", [orderId, upi]);
    return { qr_id: null, image_url: null, upi };
  }
  const creds = await theatreCredentials(o.theatre_id);
  const qr = await provider(creds, "/payments/qr_codes", "POST", {
    type: "upi_qr",
    name: String(o.store).slice(0, 40),
    usage: "single_use",
    fixed_amount: true,
    payment_amount: o.total,
    description: "Order " + o.code,
    close_by: Math.floor(Date.now() / 1000) + QR_MINUTES * 60,
    notes: { cinezo_order: orderId },
  });
  if (!qr.id || !qr.image_url || qr.payment_amount !== o.total) throw new Problem(503, "Payment provider unavailable");
  await pool.query("insert into pos_payments(order_id,qr_id,image_url) values($1,$2,$3)", [orderId, qr.id, qr.image_url]);
  return { qr_id: qr.id, image_url: qr.image_url, upi: null };
}

/**
 * Ask Razorpay whether the sale's QR has been paid, and record the payment if so.
 * Throttled to one provider call every few seconds per sale unless `force` (a webhook).
 */
export async function checkCounterQr(orderId: string, force = false) {
  if (fixtureMode()) return false;
  const row = (
    await pool.query(
      `update pos_payments set checked=now() where order_id=$1 and status='waiting' and qr_id is not null
         and ($2 or checked < now()-interval '3 seconds') returning qr_id`,
      [orderId, force],
    )
  ).rows[0];
  if (!row) return false;
  const o = (await pool.query("select total,theatre_id from orders where id=$1", [orderId])).rows[0];
  const paid = await provider(await theatreCredentials(o.theatre_id), "/payments/qr_codes/" + encodeURIComponent(row.qr_id) + "/payments");
  const payment = paid.items?.find((p) => p.status === "captured" && p.amount === o.total && p.currency === "INR");
  if (!payment) return false;
  await capture(orderId, payment.id, payment.amount, "INR", "upi_qr");
  await pool.query("update pos_payments set status='paid' where order_id=$1", [orderId]);
  return true;
}

/** Close the QR when a sale is cancelled, so it can't be paid afterwards. */
export async function closeCounterQr(orderId: string) {
  const row = (await pool.query("update pos_payments set status='closed' where order_id=$1 and status='waiting' returning qr_id", [orderId])).rows[0];
  if (!row?.qr_id || fixtureMode()) return;
  const o = (await pool.query("select theatre_id from orders where id=$1", [orderId])).rows[0];
  // Best effort: an unpaid QR also closes itself after 15 minutes, and a late payment is refunded.
  await provider(await theatreCredentials(o.theatre_id), "/payments/qr_codes/" + encodeURIComponent(row.qr_id) + "/close", "POST").catch(() => undefined);
}

/** Worker: catch QR payments whose webhook never arrived while the POS screen was closed. */
export async function reconcileCounterQr() {
  const row = (
    await pool.query(
      `select pp.order_id from pos_payments pp join orders o on o.id=pp.order_id
       where pp.status='waiting' and pp.qr_id is not null and o.state='PENDING_PAYMENT' and pp.checked < now()-interval '30 seconds'
       order by pp.checked limit 1`,
    )
  ).rows[0];
  if (!row) return false;
  await checkCounterQr(row.order_id);
  return true;
}
