/** Customer checkout, tracking and gateway callbacks. Keep route order and auth boundary. */
import type { Router, Request } from "express";
import { z } from "zod";
import { pool } from "../../../../packages/db/src/index";
import { checkoutSchema } from "../../../../packages/contracts/src/index";
import { capture, customerCancel, checkout, hash, Problem } from "../../../../packages/core/src/commerce";
import { fixtureMode, providerCheckout, verifyCallback } from "../../../../packages/core/src/gateway";
import { startStream } from "../utils/eventStream";
import { registerBasketRoutes } from "./basketRoutes";
import { describeOffer, pickOffer, visibleOffers } from "../../../../packages/core/src/promotions";

type CustomerAccess = {
  throttle: (key: string, max: number) => Promise<void>;
  cookie: (req: Request, key: string) => string;
  member: (req: Request, roles: string[]) => Promise<{store: string; role: string; user: string}>;
};
/** The theatre behind a live seat link (same tag rules as /menu and checkout). */
async function seatTheatre(tag: string) {
  const row = (
    await pool.query(
      "select t.theatre_id from seats t where (t.tag_hash=$1 or exists(select 1 from legacy_tags lt where lt.tag_digest=$1 and lt.seat_id=t.id and lt.active)) and t.closes>now() limit 1",
      [hash(tag)],
    )
  ).rows[0];
  if (!row) throw new Problem(404, "This seat link has expired");
  return row.theatre_id as string;
}

/** Cloudflare Turnstile check that a person, not a script, is placing the order. */
export async function verifyHuman(req: Request) {
  if (!process.env.TURNSTILE_SECRET_KEY || !process.env.TURNSTILE_SITE_KEY)
    throw new Problem(503, "Checkout verification is unavailable");
  const verify = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({
      secret: process.env.TURNSTILE_SECRET_KEY,
      response: req.get("x-checkout-verification") ?? "",
    }),
    signal: AbortSignal.timeout(6000),
  });
  const checked = (await verify.json()) as { success?: boolean; action?: string; hostname?: string };
  if (!checked.success || checked.action !== "checkout" || checked.hostname !== req.hostname)
    throw new Problem(403, "Please repeat checkout verification");
}

export function registerCustomerRoutes(api: Router, { throttle, cookie, member }: CustomerAccess) {
  registerBasketRoutes(api, { throttle, cookie, verifyHuman });
  const staffRoles = ["owner", "kitchen", "runner"];
  // Automatic offers for the seat's theatre, shown on the menu. Code-only offers stay hidden.
  api.get("/offers", async (req, res) => {
    const theatre = await seatTheatre(z.string().min(16).max(200).parse(req.query.tag));
    const rows = await pool.query(
      "select s.id from stores s where s.theatre_id=$1 and s.accepting",
      [theatre],
    );
    const offers = new Map<string, { id: string; name: string; store_id: string | null; ends: string | null; text: string }>();
    for (const { id } of rows.rows)
      for (const o of await visibleOffers(pool, theatre, id))
        offers.set(o.id, { id: o.id, name: o.name, store_id: o.store_id, ends: o.ends, text: describeOffer(o) });
    res.json([...offers.values()]);
  });
  // Cart preview: the price the customer will pay, with the best offer and any promo code.
  api.post("/orders/quote", async (req, res) => {
    if (!fixtureMode()) await throttle("quote:" + req.ip, 600);
    const b = checkoutSchema.pick({ store: true, seatTag: true, items: true, promoCode: true }).parse(req.body);
    const theatre = await seatTheatre(b.seatTag);
    const ids = b.items.map((i) => i.id);
    const prices = new Map<string, number>(
      (
        await pool.query(
          "select i.id,i.price from items i join stores s on s.id=i.store_id where i.store_id=$1 and s.theatre_id=$2 and i.id=any($3::uuid[]) and i.available",
          [b.store, theatre, ids],
        )
      ).rows.map((r) => [r.id, r.price]),
    );
    if (prices.size !== new Set(ids).size) throw new Problem(409, "Item unavailable");
    const subtotal = b.items.reduce((n, i) => n + (prices.get(i.id) ?? 0) * i.qty, 0);
    const applied = await pickOffer(pool, { theatre, store: b.store, subtotal, code: b.promoCode });
    const discount = applied?.discount ?? 0;
    res.json({
      subtotal,
      discount,
      total: subtotal - discount,
      offer: applied && { name: applied.offer.name, code: applied.offer.code, text: describeOffer(applied.offer) },
    });
  });
  api.post("/orders", async (req, res) => {
    if (!fixtureMode()) {
      await throttle("checkout:" + req.ip, 300);
      await verifyHuman(req);
    }
    const result = await checkout(
      checkoutSchema.parse(req.body),
      req.get("idempotency-key") ?? "",
    );
    res.cookie("track_" + result.id, result.tracking, {
      httpOnly: true,
      secure: !fixtureMode(),
      sameSite: "strict",
      path: "/api/v1",
      maxAge: 86400000,
    });
    res.json({ id: result.id, collection: result.collection });
  });
  async function tracked(req: Request) {
    const id = z.uuid().parse(req.params.id);
    const o = (
      await pool.query(
        "select id,code,state,total,subtotal,discount,method,version,seller from orders where id=$1 and tracking_hash=$2",
        [id, hash(cookie(req, "track_" + id))],
      )
    ).rows[0];
    if (!o) throw new Problem(404, "Order unavailable");
    return o;
  }
  api.post("/orders/:id/issues", async (req, res) => {
    const order = await tracked(req);
    // Stop a tracking link from flooding the store with reports.
    await throttle("issue:" + order.id, 5);
    await throttle("issue-ip:" + req.ip, 30);
    const reason = z.string().trim().min(1).max(180).parse(req.body.reason);
    res
      .status(201)
      .json(
        (
          await pool.query(
            "insert into delivery_issues(order_id,actor,reason) values($1,'customer',$2) returning id,status",
            [order.id, reason],
          )
        ).rows[0],
      );
  });
  api.get("/orders/:id", async (req, res) => res.json(await tracked(req)));
  api.get("/orders/:id/receipt", async (req, res) => {
    const o = await tracked(req);
    const rows = await pool.query(
      "select name,qty,price,tax_bps,tax_paise from order_lines where order_id=$1 order by name",
      [o.id],
    );
    const place = (
      await pool.query(
        "select s.label as seat,st.name as store,o.created,p.name as offer,p.code as offer_code from orders o join seats s on s.id=o.seat_id join stores st on st.id=o.store_id left join promotions p on p.id=o.promotion_id where o.id=$1",
        [o.id],
      )
    ).rows[0];
    res.json({
      ...o,
      ...place,
      items: rows.rows,
      refunds: (
        await pool.query(
          "select amount,status from movements where order_id=$1 and kind='refund' order by created",
          [o.id],
        )
      ).rows,
    });
  });
  api.post("/orders/:id/cancel", async (req, res) => {
    const o = await tracked(req);
    await customerCancel(o.id);
    res.json(await tracked(req));
  });
  api.post("/orders/:id/privacy", async (req, res) => {
    const o = await tracked(req);
    const kind = z.enum(["erase", "export"]).parse(req.body.kind);
    res
      .status(201)
      .json(
        (
          await pool.query(
            "insert into data_requests(order_id,kind) values($1,$2) returning id,state",
            [o.id, kind],
          )
        ).rows[0],
      );
  });
  api.post("/orders/:id/test-payment", async (req, res) => {
    if (!fixtureMode()) throw new Problem(404, "Unavailable");
    const o = await tracked(req);
    await capture(o.id, "fixture_pay_" + o.id, o.total, "INR");
    res.json(await tracked(req));
  });
  api.get("/orders/:id/events", async (req, res) => {
    const o = await tracked(req);
    startStream(req, res, async (cursor) => {
      await tracked(req);
      return (
        await pool.query(
          "select id,action from events where order_id=$1 and id>$2 order by id limit 100",
          [o.id, cursor],
        )
      ).rows;
    });
  });
  api.get("/stores/:store/events", async (req, res) => {
    await member(req, staffRoles);
    startStream(req, res, async (cursor) => {
      const { store, role, user } = await member(req, staffRoles);
      return (
        await pool.query(
          `select e.id,e.action from events e join orders o on o.id=e.order_id where o.store_id=$1 and e.id>$2 and ($3<>'runner' or assigned_to=$4 or (state='READY' and delivery='claim' and method='seat' and assigned_to is null)) order by e.id limit 100`,
          [store, cursor, role, user],
        )
      ).rows;
    });
  });
  api.post("/orders/:id/gateway", async (req, res) => {
    const o = await tracked(req);
    if (fixtureMode()) throw new Problem(404, "Unavailable");
    res.json(await providerCheckout(o.id));
  });
  api.post("/orders/:id/verify", async (req, res) => {
    const o = await tracked(req);
    if (fixtureMode()) throw new Problem(404, "Unavailable");
    const body = z
      .object({ payment: z.string().max(100), signature: z.string().max(128) })
      .parse(req.body);
    await verifyCallback(o.id, body.payment, body.signature);
    res.json(await tracked(req));
  });
}
