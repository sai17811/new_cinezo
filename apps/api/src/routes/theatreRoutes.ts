/**
 * Theatres run themselves on Cinezo: a theatre admin adds stores (within the
 * plan's store limit) and theatre-wide runners, with no Cinezo approval step.
 * Cinezo platform staff onboard theatres and manage their subscriptions.
 */
import type { Request, Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { pool, transaction } from "../../../../packages/db/src/index";
import { Problem } from "../../../../packages/core/src/commerce";
import { passwordHash } from "../../../../packages/core/src/auth";
import { connectGateway, disconnectGateway, fixtureMode, gatewayStatus, resolveRefund } from "../../../../packages/core/src/gateway";
import { describeOffer, normaliseCode } from "../../../../packages/core/src/promotions";
import { getTheatreSalesReport, theatreSalesCsv } from "../theatreReports";
import { attachRole, createInvite, revokeInvite, theatreInvites, type InviteRole } from "../../../../packages/core/src/invites";

type Access = {
  theatreAdmin: (req: Request) => Promise<{ user: string; theatre: string }>;
  platform: (req: Request, roles: string[]) => Promise<string>;
};

const paid = "orders o join payments p on p.order_id=o.id and p.main";
// An unpaid invoice past its due date reads as overdue without waiting for a background job.
const invoiceStatus = "case when i.status='due' and i.due < (now() at time zone 'Asia/Kolkata')::date then 'overdue' else i.status end";
const today = "(now() at time zone 'Asia/Kolkata')::date";
const person = z.object({
  email: z.email().max(200),
  // Local preview only: create the account on the spot instead of sending an invite.
  password: z.string().min(12).max(200).optional(),
});

/**
 * Add someone to a theatre or store. In the local preview, a password creates the account
 * on the spot. Otherwise they get a one-time invite link (returned once as `invite`), so nobody
 * is attached to a theatre without accepting it themselves.
 */
async function addPerson(
  c: PoolClient,
  input: { email: string; password?: string; role: InviteRole; theatre: string; store?: string | null; actor: string },
): Promise<{ invite?: string; expires?: string }> {
  const email = input.email.toLowerCase();
  if (fixtureMode() && input.password) {
    const found = (await c.query("select id from staff where email=$1", [email])).rows[0];
    const id = found?.id ?? (await c.query("insert into staff(email,password_hash) values($1,$2) returning id", [email, await passwordHash(input.password)])).rows[0].id;
    await attachRole(c, id, { role: input.role, theatre: input.theatre, store: input.store ?? null });
    return {};
  }
  const invite = await createInvite(c, { email, role: input.role, theatre: input.theatre, store: input.store, actor: input.actor });
  return { invite: invite.token, expires: invite.expires };
}

async function audit(c: PoolClient, actor: string, action: string, entity: string) {
  await c.query("insert into audit_log(actor,action,entity) values($1,$2,$3)", [actor, action, entity]);
}

async function theatreOverview(theatre: string) {
  const [info, stores, runners, invoices, daily, plans] = await Promise.all([
    pool.query(
      `select t.id, t.name, t.city, sub.plan_id, sub.status, sub.period_start::text, sub.period_end::text,
         p.name as plan, p.monthly_paise, p.max_stores
       from theatres t left join subscriptions sub on sub.theatre_id=t.id left join plans p on p.id=sub.plan_id
       where t.id=$1`,
      [theatre],
    ),
    pool.query(
      `select s.id, s.name, s.accepting, s.pickup, s.seat_delivery, s.delivery,
         count(o.id) filter (where (o.created at time zone 'Asia/Kolkata')::date = ${today})::int as orders_today,
         coalesce(sum(o.total) filter (where (o.created at time zone 'Asia/Kolkata')::date = ${today}),0)::bigint::text as gross_today,
         coalesce(sum(o.total) filter (where o.created > now() - interval '14 days'),0)::bigint::text as gross_14d,
         count(o.id) filter (where o.state in ('HELD','RECEIVED','PREPARING','READY','OUT_FOR_DELIVERY'))::int as open,
         (select count(*) from items i where i.store_id=s.id)::int as items,
         (select count(*) from items i where i.store_id=s.id and i.available and i.stock<=i.low_stock)::int as low_stock,
         (select string_agg(st.email, ', ' order by st.email) from memberships m join staff st on st.id=m.staff_id
           where m.store_id=s.id and m.role='owner') as managers
       from stores s left join (${paid}) on o.store_id=s.id
       where s.theatre_id=$1 group by s.id order by s.name`,
      [theatre],
    ),
    pool.query(
      `select st.id, st.email, tm.created,
         (select count(*) from orders o join stores s on s.id=o.store_id
           where s.theatre_id=$1 and o.assigned_to=st.id and o.state in ('READY','OUT_FOR_DELIVERY'))::int as active,
         (select count(*) from orders o join stores s on s.id=o.store_id
           where s.theatre_id=$1 and o.assigned_to=st.id and o.state='DELIVERED'
             and (o.created at time zone 'Asia/Kolkata')::date = ${today})::int as delivered_today
       from theatre_members tm join staff st on st.id=tm.staff_id
       where tm.theatre_id=$1 and tm.role='runner' order by st.email`,
      [theatre],
    ),
    pool.query(
      `select i.id, p.name as plan, i.amount, i.period_start::text, i.period_end::text, i.due::text, ${invoiceStatus} as status, i.paid_at
       from subscription_invoices i join plans p on p.id=i.plan_id
       where i.theatre_id=$1 order by i.period_start desc limit 12`,
      [theatre],
    ),
    pool.query(
      `select d::date::text as day, count(o.id)::int as orders, coalesce(sum(o.total),0)::bigint::text as gross
       from generate_series(${today} - 13, ${today}, interval '1 day') d
       left join (select o.* from ${paid} join stores s on s.id=o.store_id where s.theatre_id=$1) o
         on (o.created at time zone 'Asia/Kolkata')::date = d::date
       group by d order by d`,
      [theatre],
    ),
    pool.query("select id,name,monthly_paise,max_stores from plans order by position"),
  ]);
  if (!info.rowCount) throw new Problem(404, "Theatre unavailable");
  return {
    theatre: info.rows[0],
    stores: stores.rows.map((s) => ({ ...s, gross_today: Number(s.gross_today), gross_14d: Number(s.gross_14d) })),
    runners: runners.rows,
    invoices: invoices.rows,
    daily: daily.rows.map((d) => ({ day: d.day, orders: d.orders, gross: Number(d.gross) })),
    plans: plans.rows,
    payments: await gatewayStatus(theatre),
  };
}

export function registerTheatreRoutes(api: Router, { theatreAdmin, platform }: Access): void {
  // ── Theatre admin ────────────────────────────────────────────────
  api.get("/theatres/:theatre", async (req, res) => {
    const { theatre } = await theatreAdmin(req);
    res.json(await theatreOverview(theatre));
  });

  api.post("/theatres/:theatre/stores", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    const b = z
      .object({
        name: z.string().trim().min(1).max(100),
        pickup: z.boolean().default(true),
        seat_delivery: z.boolean().default(true),
        manager: person.optional(),
      })
      .parse(req.body);
    if (!b.pickup && !b.seat_delivery) throw new Problem(400, "Choose seat delivery, counter pickup or both");
    const store = await transaction(async (c) => {
      // Lock the subscription so two parallel requests cannot both take the last slot.
      const sub = (
        await c.query(
          "select s.status, p.name, p.max_stores from subscriptions s join plans p on p.id=s.plan_id where s.theatre_id=$1 for update of s",
          [theatre],
        )
      ).rows[0];
      if (!sub || sub.status === "cancelled")
        throw new Problem(409, "This theatre's Cinezo subscription is not active");
      const count = (await c.query("select count(*)::int as n from stores where theatre_id=$1", [theatre])).rows[0].n;
      if (sub.max_stores !== null && count >= sub.max_stores)
        throw new Problem(409, `The ${sub.name} plan includes ${sub.max_stores} stores. Upgrade the plan to add more.`);
      if ((await c.query("select 1 from stores where theatre_id=$1 and lower(name)=lower($2)", [theatre, b.name])).rowCount)
        throw new Problem(409, "This theatre already has a store with that name");
      // Order money goes to the theatre, not Cinezo: no commission and no payee review.
      const row = (
        await c.query(
          "insert into stores(theatre_id,name,accepting,pickup,seat_delivery) values($1,$2,false,$3,$4) returning id,name",
          [theatre, b.name, b.pickup, b.seat_delivery],
        )
      ).rows[0];
      const added = b.manager
        ? await addPerson(c, { ...b.manager, role: "manager", theatre, store: row.id, actor: user })
        : {};
      await audit(c, user, "store_created", row.id);
      return { ...row, ...added };
    });
    res.status(201).json(store);
  });

  api.post("/theatres/:theatre/runners", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    const b = person.parse(req.body);
    const added = await transaction(async (c) => {
      const existing = (
        await c.query("select tm.role from theatre_members tm join staff s on s.id=tm.staff_id where s.email=$1 and tm.theatre_id=$2", [b.email.toLowerCase(), theatre])
      ).rows[0];
      if (existing) throw new Problem(409, existing.role === "admin" ? "That person is a theatre admin" : "Already a runner here");
      const result = await addPerson(c, { ...b, role: "theatre_runner", theatre, actor: user });
      await audit(c, user, result.invite ? "runner_invited" : "runner_added", theatre);
      return result;
    });
    res.status(201).json({ ok: true, ...added });
  });

  api.delete("/theatres/:theatre/runners/:id", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    const runner = z.uuid().parse(req.params.id);
    await transaction(async (c) => {
      const removed = await c.query(
        "delete from theatre_members where staff_id=$1 and theatre_id=$2 and role='runner'",
        [runner, theatre],
      );
      if (!removed.rowCount) throw new Problem(404, "Runner unavailable");
      // Same hand-back rules as removing a store runner: ready orders return to the queue,
      // orders already out for delivery are flagged for the store to check.
      await c.query(
        "update orders set assigned_to=null,version=version+1 where assigned_to=$2 and state='READY' and store_id in (select id from stores where theatre_id=$1)",
        [theatre, runner],
      );
      await c.query(
        "insert into delivery_issues(order_id,actor,reason) select id,$3,'Runner removed after pickup; verify custody and reassign' from orders where assigned_to=$2 and state='OUT_FOR_DELIVERY' and store_id in (select id from stores where theatre_id=$1)",
        [theatre, runner, user],
      );
      await audit(c, user, "runner_removed", runner);
    });
    res.json({ ok: true });
  });

  // ── Reports: sales across every store, compared with the period before ──
  api.get("/theatres/:theatre/reports/sales", async (req, res) => {
    const { theatre } = await theatreAdmin(req);
    res.json(await getTheatreSalesReport(theatre, req.query as Record<string, unknown>));
  });

  api.get("/theatres/:theatre/reports/sales.csv", async (req, res) => {
    const { theatre } = await theatreAdmin(req);
    const csv = await theatreSalesCsv(theatre, req.query as Record<string, unknown>);
    res.type("text/csv").attachment(csv.filename).send(csv.body);
  });

  // ── People: invite links for managers, kitchen staff and runners ──
  api.get("/theatres/:theatre/invites", async (req, res) => {
    const { theatre } = await theatreAdmin(req);
    res.json(await theatreInvites(theatre));
  });

  api.post("/theatres/:theatre/invites", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    const b = z
      .object({ email: z.email().max(200), role: z.enum(["runner", "manager", "kitchen"]), store: z.uuid().optional() })
      .parse(req.body);
    if (b.role !== "runner" && !b.store) throw new Problem(400, "Choose the store they'll work at");
    const invite = await transaction(async (c) => {
      if (b.store && !(await c.query("select 1 from stores where id=$1 and theatre_id=$2", [b.store, theatre])).rowCount)
        throw new Problem(404, "Store unavailable");
      return createInvite(c, {
        email: b.email, role: b.role === "runner" ? "theatre_runner" : b.role, theatre, store: b.role === "runner" ? null : b.store, actor: user,
      });
    });
    res.status(201).json({ id: invite.id, invite: invite.token, expires: invite.expires });
  });

  api.delete("/theatres/:theatre/invites/:id", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    await revokeInvite(theatre, z.uuid().parse(req.params.id), user);
    res.json({ ok: true });
  });

  // ── Payments: the theatre's own Razorpay account ────────────────
  api.get("/theatres/:theatre/payments", async (req, res) => {
    const { theatre } = await theatreAdmin(req);
    res.json(await gatewayStatus(theatre));
  });

  api.put("/theatres/:theatre/payments", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    const b = z
      .object({ key_id: z.string().max(60), key_secret: z.string().max(120), webhook_secret: z.string().max(200) })
      .parse(req.body);
    await connectGateway(theatre, user, { keyId: b.key_id, keySecret: b.key_secret, webhookSecret: b.webhook_secret });
    res.json(await gatewayStatus(theatre));
  });

  api.delete("/theatres/:theatre/payments", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    await disconnectGateway(theatre, user);
    res.json({ ok: true });
  });

  // Refunds are paid back from the theatre's account; ones that need attention come first.
  api.get("/theatres/:theatre/refunds", async (req, res) => {
    const { theatre } = await theatreAdmin(req);
    const rows = await pool.query(
      `select m.id, o.code, s.name as store, m.amount, m.status, m.reason, m.provider_ref, m.bank_ref, m.created
       from movements m join orders o on o.id=m.order_id join stores s on s.id=o.store_id
       where o.theatre_id=$1 and m.kind='refund' and m.status<>'cancelled'
       order by (m.status='held') desc, m.created desc limit 100`,
      [theatre],
    );
    res.json(rows.rows);
  });

  api.post("/theatres/:theatre/refunds/:id", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    const id = z.uuid().parse(req.params.id);
    const b = z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("retry") }),
        z.object({ action: z.literal("refunded_elsewhere"), reference: z.string().trim().min(4).max(100) }),
      ])
      .parse(req.body);
    await resolveRefund(theatre, id, user, b);
    res.json({ ok: true });
  });

  // ── Theatre offers (run by the theatre, no Cinezo approval) ─────
  api.get("/theatres/:theatre/offers", async (req, res) => {
    const { theatre } = await theatreAdmin(req);
    const rows = await pool.query(
      `select p.id, p.name, p.code, p.kind, p.value, p.max_discount, p.min_order, p.store_id, s.name as store,
         p.starts, p.ends, p.usage_limit, p.active, p.created,
         case when p.ends is not null and p.ends<=now() then 'ended' when not p.active then 'paused'
              when p.starts>now() then 'scheduled' else 'live' end as status,
         count(o.id) filter (where o.state not in ('EXPIRED','CANCELLED'))::int as used,
         count(o.id) filter (where o.state not in ('PENDING_PAYMENT','EXPIRED','CANCELLED'))::int as orders,
         coalesce(sum(o.discount) filter (where o.state not in ('PENDING_PAYMENT','EXPIRED','CANCELLED')),0)::bigint::text as discount_given,
         coalesce(sum(o.total) filter (where o.state not in ('PENDING_PAYMENT','EXPIRED','CANCELLED')),0)::bigint::text as sales
       from promotions p left join stores s on s.id=p.store_id left join orders o on o.promotion_id=p.id
       where p.theatre_id=$1 group by p.id, s.name order by p.created desc`,
      [theatre],
    );
    res.json(rows.rows.map((r) => ({ ...r, discount_given: Number(r.discount_given), sales: Number(r.sales), text: describeOffer(r) })));
  });

  api.post("/theatres/:theatre/offers", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    const b = z
      .object({
        name: z.string().trim().min(1).max(80),
        code: z.string().trim().max(20).optional().transform((c) => normaliseCode(c) || null),
        kind: z.enum(["percent", "flat"]),
        value: z.int().positive(),
        max_discount: z.int().positive().nullish(),
        min_order: z.int().min(0).default(0),
        store_id: z.uuid().nullish(),
        starts: z.iso.datetime().nullish(),
        ends: z.iso.datetime().nullish(),
        usage_limit: z.int().positive().max(1000000).nullish(),
      })
      .parse(req.body);
    if (b.code && !/^[A-Z0-9]{3,20}$/.test(b.code)) throw new Problem(400, "Codes use 3–20 letters or numbers, no spaces");
    if (b.kind === "percent" && b.value > 90) throw new Problem(400, "A percentage offer can be at most 90% off");
    if (b.ends && Date.parse(b.ends) <= Date.parse(b.starts ?? new Date().toISOString()))
      throw new Problem(400, "The end date must be after the start");
    const row = await transaction(async (c) => {
      if (b.store_id && !(await c.query("select 1 from stores where id=$1 and theatre_id=$2", [b.store_id, theatre])).rowCount)
        throw new Problem(404, "Store unavailable");
      if (b.code && (await c.query("select 1 from promotions where theatre_id=$1 and code=$2", [theatre, b.code])).rowCount)
        throw new Problem(409, `${b.code} is already used by another offer`);
      const offer = (
        await c.query(
          `insert into promotions(theatre_id,store_id,name,code,kind,value,max_discount,min_order,starts,ends,usage_limit,created_by)
           values($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9::timestamptz,now()),$10,$11,$12) returning id,name`,
          [theatre, b.store_id ?? null, b.name, b.code, b.kind, b.value, b.kind === "percent" ? (b.max_discount ?? null) : null,
            b.min_order, b.starts ?? null, b.ends ?? null, b.usage_limit ?? null, user],
        )
      ).rows[0];
      await audit(c, user, "offer_created", offer.id);
      return offer;
    });
    res.status(201).json(row);
  });

  api.patch("/theatres/:theatre/offers/:id", async (req, res) => {
    const { user, theatre } = await theatreAdmin(req);
    const id = z.uuid().parse(req.params.id);
    const b = z.object({ action: z.enum(["pause", "resume", "end"]) }).parse(req.body);
    await transaction(async (c) => {
      const sql = {
        pause: "update promotions set active=false where id=$1 and theatre_id=$2 returning id",
        resume: "update promotions set active=true where id=$1 and theatre_id=$2 and (ends is null or ends>now()) returning id",
        end: "update promotions set active=false, ends=greatest(now(), starts + interval '1 second') where id=$1 and theatre_id=$2 returning id",
      }[b.action];
      if (!(await c.query(sql, [id, theatre])).rowCount)
        throw new Problem(409, b.action === "resume" ? "This offer has ended; create a new one instead" : "Offer unavailable");
      await audit(c, user, "offer_" + b.action, id);
    });
    res.json({ ok: true });
  });

  // ── Cinezo platform: theatres and subscriptions ─────────────────
  api.get("/platform/plans", async (req, res) => {
    await platform(req, ["admin", "finance", "support"]);
    res.json((await pool.query("select id,name,monthly_paise,max_stores from plans order by position")).rows);
  });

  api.get("/platform/theatres", async (req, res) => {
    await platform(req, ["admin", "finance", "support"]);
    const rows = await pool.query(
      `select t.id, t.name, t.city, t.created, sub.status, sub.period_end::text, p.id as plan_id, p.name as plan,
         p.monthly_paise, p.max_stores,
         (select count(*) from stores s where s.theatre_id=t.id)::int as stores,
         (select count(*) from theatre_members tm where tm.theatre_id=t.id and tm.role='runner')::int as runners,
         (select string_agg(st.email, ', ' order by st.email) from theatre_members tm join staff st on st.id=tm.staff_id
           where tm.theatre_id=t.id and tm.role='admin') as admins,
         (select count(*) from ${paid} join stores s on s.id=o.store_id
           where s.theatre_id=t.id and o.created > now() - interval '14 days')::int as orders_14d,
         (select coalesce(sum(o.total),0) from ${paid} join stores s on s.id=o.store_id
           where s.theatre_id=t.id and o.created > now() - interval '14 days')::bigint::text as gross_14d,
         (select coalesce(sum(i.amount),0) from subscription_invoices i
           where i.theatre_id=t.id and i.status in ('due','overdue'))::bigint::text as outstanding
       from theatres t left join subscriptions sub on sub.theatre_id=t.id left join plans p on p.id=sub.plan_id
       order by t.name`,
    );
    const invoices = await pool.query(
      `select i.id, t.name as theatre, p.name as plan, i.amount, i.period_start::text, i.due::text, ${invoiceStatus} as status
       from subscription_invoices i join theatres t on t.id=i.theatre_id join plans p on p.id=i.plan_id
       where i.status in ('due','overdue') order by i.due`,
    );
    res.json({
      theatres: rows.rows.map((r) => ({ ...r, gross_14d: Number(r.gross_14d), outstanding: Number(r.outstanding) })),
      open_invoices: invoices.rows,
    });
  });

  api.post("/platform/theatres", async (req, res) => {
    const user = await platform(req, ["admin"]);
    const b = z
      .object({
        name: z.string().trim().min(1).max(100),
        city: z.string().trim().min(1).max(80),
        plan: z.string().min(1).max(40),
        admin: person,
      })
      .parse(req.body);
    const theatre = await transaction(async (c) => {
      if (!(await c.query("select 1 from plans where id=$1", [b.plan])).rowCount)
        throw new Problem(400, "Choose a plan");
      const row = (
        await c.query("insert into theatres(name,city) values($1,$2) returning id,name", [b.name, b.city])
      ).rows[0];
      // New theatres start on a 14-day free trial of the chosen plan.
      await c.query(
        `insert into subscriptions(theatre_id,plan_id,status,period_start,period_end)
         values($1,$2,'trial',${today},${today}+14)`,
        [row.id, b.plan],
      );
      const added = await addPerson(c, { ...b.admin, role: "theatre_admin", theatre: row.id, actor: user });
      await audit(c, user, "theatre_onboarded", row.id);
      return { ...row, ...added };
    });
    res.status(201).json(theatre);
  });

  api.patch("/platform/theatres/:theatre/subscription", async (req, res) => {
    const user = await platform(req, ["admin"]);
    const theatre = z.uuid().parse(req.params.theatre);
    const b = z
      .object({
        plan: z.string().min(1).max(40).optional(),
        status: z.enum(["trial", "active", "past_due", "cancelled"]).optional(),
      })
      .parse(req.body);
    await transaction(async (c) => {
      const sub = (await c.query("select * from subscriptions where theatre_id=$1 for update", [theatre])).rows[0];
      if (!sub) throw new Problem(404, "Subscription unavailable");
      if (b.plan) {
        const plan = (await c.query("select name,max_stores from plans where id=$1", [b.plan])).rows[0];
        if (!plan) throw new Problem(400, "Choose a plan");
        const stores = (await c.query("select count(*)::int as n from stores where theatre_id=$1", [theatre])).rows[0].n;
        if (plan.max_stores !== null && stores > plan.max_stores)
          throw new Problem(409, `This theatre runs ${stores} stores; ${plan.name} allows ${plan.max_stores}.`);
      }
      await c.query(
        "update subscriptions set plan_id=coalesce($2,plan_id), status=coalesce($3,status) where theatre_id=$1",
        [theatre, b.plan ?? null, b.status ?? null],
      );
      await audit(c, user, `subscription_changed ${b.plan ?? ""} ${b.status ?? ""}`.trim(), theatre);
    });
    res.json({ ok: true });
  });

  // Billing is recorded by hand until automatic charging is added.
  api.post("/platform/invoices/:id/paid", async (req, res) => {
    const user = await platform(req, ["admin", "finance"]);
    const id = z.uuid().parse(req.params.id);
    await transaction(async (c) => {
      const invoice = (
        await c.query(
          "update subscription_invoices set status='paid',paid_at=now() where id=$1 and status in ('due','overdue') returning theatre_id",
          [id],
        )
      ).rows[0];
      if (!invoice) throw new Problem(404, "Invoice unavailable");
      // Clearing the last open invoice brings a past-due theatre back to active.
      await c.query(
        `update subscriptions set status='active' where theatre_id=$1 and status='past_due'
           and not exists(select 1 from subscription_invoices where theatre_id=$1 and status in ('due','overdue'))`,
        [invoice.theatre_id],
      );
      await audit(c, user, "invoice_paid", id);
    });
    res.json({ ok: true });
  });
}
