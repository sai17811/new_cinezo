/**
 * The theatre-wide menu and cart. The customer sees every counter in one menu, pays
 * the theatre once, and tracks each counter's part of the order on one page.
 */
import type { Request, Router } from "express";
import { z } from "zod";
import { pool } from "../../../../packages/db/src/index";
import { basketSchema } from "../../../../packages/contracts/src/index";
import {
  basketView,
  readyMinutes, cancelBasket, captureBasket, checkoutBasket, quoteBasket, trackedBasket,
} from "../../../../packages/core/src/basket";
import { hash, Problem } from "../../../../packages/core/src/commerce";
import { basketCheckout, fixtureMode, verifyBasketCallback } from "../../../../packages/core/src/gateway";
import { describeOffer, visibleOffers } from "../../../../packages/core/src/promotions";
import { startStream } from "../utils/eventStream";

type Access = {
  throttle: (key: string, max: number) => Promise<void>;
  cookie: (req: Request, key: string) => string;
  verifyHuman: (req: Request) => Promise<void>;
};

const tagSchema = z.string().min(16).max(200);
const seatMatch =
  "(t.tag_hash=$1 or exists(select 1 from legacy_tags lt where lt.tag_digest=$1 and lt.seat_id=t.id and lt.active)) and t.closes>now()";

export function registerBasketRoutes(api: Router, { throttle, cookie, verifyHuman }: Access) {
  // Everything the theatre sells to this seat, from every counter, in one menu.
  api.get("/seat-menu", async (req, res) => {
    const tag = tagSchema.parse(req.query.tag);
    const seat = (
      await pool.query(
        `select t.id,t.label,t.closes,t.theatre_id,th.name as theatre,
           exists(select 1 from theatre_gateways g where g.theatre_id=t.theatre_id) as payments,
           coalesce((select status from subscriptions where theatre_id=t.theatre_id),'active')<>'cancelled' as subscribed
         from seats t join theatres th on th.id=t.theatre_id where ${seatMatch} limit 1`,
        [hash(tag)],
      )
    ).rows[0];
    if (!seat) throw new Problem(404, "This seat link has expired");
    const ordering = seat.payments && seat.subscribed;
    const stores = ordering
      ? (
          await pool.query(
            "select id,name,pickup,seat_delivery from stores where theatre_id=$1 and accepting order by name",
            [seat.theatre_id],
          )
        ).rows
      : [];
    const ids = stores.map((s) => s.id);
    const items = (
      await pool.query(
        `select i.id,i.store_id,i.name,i.price,i.category,i.image_key,i.description,i.veg,
           i.stock<=0 as sold_out, case when i.stock between 1 and 5 then i.stock end as left,
           coalesce((select json_agg(json_build_object('id',o.id,'kind',o.kind,'name',o.name,'price_delta',o.price_delta) order by o.kind desc,o.position,o.name)
             from item_options o where o.item_id=i.id and o.available),'[]') as options
         from items i where i.store_id=any($1::uuid[]) and i.available order by i.category,i.name`,
        [ids],
      )
    ).rows;
    // "Most ordered" is what this theatre's customers actually bought this week, not a hand-picked list.
    const popular = (
      await pool.query(
        `select l.item_id from order_lines l join orders o on o.id=l.order_id
         where o.theatre_id=$1 and o.created>now()-interval '7 days' and o.state not in ('PENDING_PAYMENT','EXPIRED','CANCELLED')
           and l.item_id=any($2::uuid[])
         group by l.item_id order by sum(l.qty) desc limit 6`,
        [seat.theatre_id, items.filter((i) => !i.sold_out).map((i) => i.id)],
      )
    ).rows.map((r) => r.item_id as string);
    const minutes = await readyMinutes(seat.theatre_id);
    const offers = new Map<string, { id: string; name: string; store_id: string | null; ends: string | null; text: string }>();
    for (const id of ids)
      for (const o of await visibleOffers(pool, seat.theatre_id, id))
        offers.set(o.id, { id: o.id, name: o.name, store_id: o.store_id, ends: o.ends, text: describeOffer(o) });
    res.json({
      theatre: seat.theatre,
      seat: { label: seat.label, closes: seat.closes },
      ordering,
      stores: stores.map((s) => ({ ...s, ready_minutes: minutes.get(s.id) ?? 10 })),
      items,
      popular,
      offers: [...offers.values()],
    });
  });

  api.post("/baskets/quote", async (req, res) => {
    if (!fixtureMode()) await throttle(`quote:${req.ip}`, 600);
    const b = basketSchema.pick({ seatTag: true, items: true, promoCode: true }).parse(req.body);
    res.json(await quoteBasket(b));
  });

  api.post("/baskets", async (req, res) => {
    if (!fixtureMode()) {
      await throttle(`checkout:${req.ip}`, 300);
      await verifyHuman(req);
    }
    const result = await checkoutBasket(basketSchema.parse(req.body), req.get("idempotency-key") ?? "");
    res.cookie(`track_b_${result.id}`, result.tracking, {
      httpOnly: true,
      secure: !fixtureMode(),
      sameSite: "strict",
      path: "/api/v1",
      maxAge: 86400000,
    });
    res.status(201).json({ id: result.id, collection: result.collection });
  });

  const trackingCookie = (req: Request) => {
    const id = z.uuid().parse(req.params.id);
    return { id, tracking: cookie(req, `track_b_${id}`) };
  };
  const view = (req: Request) => {
    const { id, tracking } = trackingCookie(req);
    return basketView(id, tracking);
  };
  const tracked = (req: Request) => {
    const { id, tracking } = trackingCookie(req);
    return trackedBasket(id, tracking);
  };

  api.get("/baskets/:id", async (req, res) => res.json(await view(req)));

  api.get("/baskets/:id/events", async (req, res) => {
    const b = await tracked(req);
    startStream(req, res, async (cursor) => {
      await tracked(req);
      return (
        await pool.query(
          "select e.id,e.action from events e join orders o on o.id=e.order_id where o.basket_id=$1 and e.id>$2 order by e.id limit 100",
          [b.id, cursor],
        )
      ).rows;
    });
  });

  api.post("/baskets/:id/cancel", async (req, res) => {
    const b = await tracked(req);
    await cancelBasket(b.id);
    res.json(await view(req));
  });

  api.post("/baskets/:id/issues", async (req, res) => {
    const b = await tracked(req);
    await throttle(`issue:${b.id}`, 5);
    await throttle(`issue-ip:${req.ip}`, 30);
    const body = z.object({ order: z.uuid(), reason: z.string().trim().min(1).max(180) }).parse(req.body);
    const row = (
      await pool.query(
        "insert into delivery_issues(order_id,actor,reason) select id,'customer',$3 from orders where id=$1 and basket_id=$2 returning id,status",
        [body.order, b.id, body.reason],
      )
    ).rows[0];
    if (!row) throw new Problem(404, "Order unavailable");
    res.status(201).json(row);
  });

  // Local preview only: stands in for the customer paying in Razorpay checkout.
  api.post("/baskets/:id/test-payment", async (req, res) => {
    if (!fixtureMode()) throw new Problem(404, "Unavailable");
    const b = await tracked(req);
    await captureBasket(b.id, `fixture_pay_${b.id}`, b.total, "INR");
    res.json(await view(req));
  });

  api.post("/baskets/:id/gateway", async (req, res) => {
    const b = await tracked(req);
    if (fixtureMode()) throw new Problem(404, "Unavailable");
    res.json(await basketCheckout(b.id));
  });

  api.post("/baskets/:id/verify", async (req, res) => {
    const b = await tracked(req);
    if (fixtureMode()) throw new Problem(404, "Unavailable");
    const body = z.object({ payment: z.string().max(100), signature: z.string().max(128) }).parse(req.body);
    await verifyBasketCallback(b.id, body.payment, body.signature);
    res.json(await view(req));
  });
}
