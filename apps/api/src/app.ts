import { allowedMutationOrigin, permittedHost } from "./middleware/requestSecurity";
import { createAccessControl } from "./security/accessControl";
import { registerPlatformReportRoutes, registerReportRoutes } from "./routes/reportRoutes";
import { registerCustomerRoutes } from "./routes/customerRoutes";
import { registerSessionRoutes } from "./routes/sessionRoutes";
import { registerTheatreRoutes } from "./routes/theatreRoutes";
import { registerPosRoutes } from "./routes/posRoutes";
import { registerInventoryRoutes } from "./routes/inventoryRoutes";
import { acceptInvite, createInvite, inviteDetails } from "../../../packages/core/src/invites";
import { apiErrorHandler } from "./middleware/apiErrorHandler";
import express from "express";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const hashBuffer = (value: string) => createHash("sha256").update(value).digest();
import { resolve } from "node:path";
import { z } from "zod";
import { pool, transaction } from "../../../packages/db/src/index";
import { actionSchema } from "../../../packages/contracts/src/index";
import {
  refundOrder,
  releaseInterval,
  changeOrder,
  hash,
  Problem,
} from "../../../packages/core/src/commerce";
import { matches, passwordHash } from "../../../packages/core/src/auth";
import { fixtureMode, requireGateway, enqueueWebhook } from "../../../packages/core/src/gateway";
import { registry, latency } from "../../../packages/core/src/telemetry";
export function createApp() {
  requireGateway();
  const app = express();
  app.disable("x-powered-by");
  // Railway terminates TLS at its edge. Trust only the single edge hop.
  if (process.env.APP_ENV !== "local") app.set("trust proxy", 1);
  app.use((req, res, next) => {
    res.set("X-Request-Id", randomUUID());
    if (!permittedHost(req.get("host"), process.env.PUBLIC_API_HOST)) {
      return res.status(421).json({ error: "Unknown host" });
    }
    next();
  });
  const httpsOnly = process.env.APP_ENV !== "local";
  app.use((_req, res, next) => {
    // HSTS here too: staging may serve Express directly without the nginx gateway.
    if (httpsOnly) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), usb=()",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' https://checkout.razorpay.com https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com https://api.razorpay.com https://checkout.razorpay.com; connect-src 'self' https://api.razorpay.com https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    });
    next();
  });
  app.use((req, res, next) => {
    const end = latency.startTimer();
    res.on("finish", () => end({ method: req.method, status: res.statusCode }));
    next();
  });
  app.get("/metrics", async (req, res) => {
    // Constant-time token comparison (compare fixed-length digests).
    const expected = process.env.METRICS_TOKEN;
    const given = req.get("authorization") ?? "";
    if (!expected || !timingSafeEqual(hashBuffer(given), hashBuffer("Bearer " + expected)))
      throw new Problem(403, "Metrics access required");
    res.type(registry.contentType).send(await registry.metrics());
  });
  app.get("/health/live", (_req, res) => res.json({ live: true }));
  app.get("/health/ready", async (_req, res) => {
    await pool.query("select 1");
    res.json({ ready: true });
  });

  // Each theatre points its own Razorpay webhook here; its secret verifies the signature.
  app.post(
    "/api/v1/webhooks/razorpay/:theatre",
    express.raw({ type: "application/json", limit: "256kb" }),
    async (req, res) => {
      if (fixtureMode()) throw new Problem(404, "Webhook unavailable");
      await enqueueWebhook(
        String(req.params.theatre),
        req.body,
        req.get("x-razorpay-event-id") ?? "",
        req.get("x-razorpay-signature") ?? "",
      );
      res.sendStatus(204);
    },
  );
  app.use(express.json({ limit: "20kb" }));
  const api = express.Router();
  app.use("/api/v1", api);
  api.use((req, res, next) => {
    res.set({ "Cache-Control": "no-store" });
    if (process.env.ACCESS_LOG === "1") {
      const start = Date.now();
      res.on("finish", () =>
        console.log(
          JSON.stringify({
            service: "api",
            requestId: res.get("X-Request-Id"),
            method: req.method,
            route: req.route?.path,
            status: res.statusCode,
            ms: Date.now() - start,
          }),
        ),
      );
    }
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      !allowedMutationOrigin(
        req.get("origin"),
        req.get("host"),
        process.env.APP_ENV,
        process.env.CINEZO_DEV_VITE,
        process.env.CINEZO_WEB_PORT,
      )
    ) return res.status(403).json({ error: "Origin mismatch" });
    next();
  });
  const { actor, member, theatreAdmin, platform, throttle, cookie } = createAccessControl();
  const staffRoles = ["owner", "kitchen", "runner"];
  api.get("/health", async (_req, res) => {
    await pool.query("select 1");
    res.json({
      ready: true,
      payments: fixtureMode() ? "local-fixture" : "razorpay-test",
      siteKey: process.env.TURNSTILE_SITE_KEY ?? null,
    });
  });
  api.get("/menu", async (req, res) => {
    const tag = z.string().min(16).parse(req.query.tag);
    const rows = await pool.query(
      `select s.id,s.name,s.pickup,s.seat_delivery,t.label,i.id as item_id,i.name as item,i.price,i.category,i.image_key,i.description,i.popular,i.veg from seats t join stores s on s.theatre_id=t.theatre_id join items i on i.store_id=s.id where (t.tag_hash=$1 or exists(select 1 from legacy_tags lt where lt.tag_digest=$1 and lt.seat_id=t.id and lt.active)) and t.closes>now() and s.accepting and exists(select 1 from theatre_gateways g where g.theatre_id=s.theatre_id) and i.stock>0 and i.available order by s.name,i.name`,
      [hash(tag)],
    );
    res.json(rows.rows);
  });
  registerCustomerRoutes(api, { throttle, cookie, member });
  registerSessionRoutes(api, { throttle, cookie, actor });
  api.get("/stores/:store/board", async (req, res) => {
    const { role, user, store } = await member(req, staffRoles);
    res.json(
      (
        await pool.query(
          `select o.id,o.code,o.state,o.version,o.method,o.delivery,o.assigned_to,o.created,o.total,o.deliver_at,
  case when $2 <> 'runner' or assigned_to=$3 then t.label end as seat,
  (select count(*)::int from orders b where b.basket_id=o.basket_id) as counters,
  (select json_agg(json_build_object('name',l.name,'qty',l.qty,'options',l.options) order by l.id) from order_lines l where l.order_id=o.id) as items
  from orders o left join seats t on t.id=o.seat_id where store_id=$1 and state not in ('PENDING_PAYMENT','EXPIRED')
  and ($2<>'runner' or assigned_to=$3 or (delivery='claim' and method='seat' and state='READY' and assigned_to is null)) order by created desc limit 100`,
          [store, role, user],
        )
      ).rows,
    );
  });
  // What the counter prints when it accepts an order: a kitchen ticket and the customer's copy.
  api.get("/stores/:store/orders/:id/print", async (req, res) => {
    const { store } = await member(req, ["owner", "kitchen"]);
    const order = (
      await pool.query(
        `select o.id,o.code,o.state,o.method,o.deliver_at,o.created,o.subtotal,o.discount,o.total,o.seller,
           s.name as store,t.label as seat,p.name as offer,pay.method as paid_by,
           (select min(e.created) from events e where e.order_id=o.id and e.action='captured') as paid_at,
           (select coalesce(json_agg(json_build_object('name',l.name,'qty',l.qty,'price',l.price,'tax_paise',l.tax_paise,'options',l.options) order by l.id),'[]')
              from order_lines l where l.order_id=o.id) as items,
           (select coalesce(json_agg(st.name order by st.name),'[]') from orders b join stores st on st.id=b.store_id
              where b.basket_id=o.basket_id and b.id<>o.id and b.state not in ('EXPIRED','CANCELLED')) as other_counters
         from orders o join stores s on s.id=o.store_id left join seats t on t.id=o.seat_id
           left join promotions p on p.id=o.promotion_id left join payments pay on pay.order_id=o.id and pay.main
         where o.id=$1 and o.store_id=$2 and o.state not in ('PENDING_PAYMENT','EXPIRED')`,
        [z.uuid().parse(req.params.id), store],
      )
    ).rows[0];
    if (!order) throw new Problem(404, "Order unavailable");
    res.json(order);
  });
  api.post("/stores/:store/orders/:id/actions", async (req, res) => {
    const { store, user } = await member(req, staffRoles);
    if (req.body.action === "collect") await throttle("collect:" + user, 40);
    res.json(
      await changeOrder(
        z.uuid().parse(req.params.id),
        store,
        user,
        actionSchema.parse(req.body),
      ),
    );
  });
  api.get("/stores/:store/settings", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    res.json(
      (
        await pool.query(
          "select delivery,pickup,seat_delivery,accepting from stores where id=$1",
          [store],
        )
      ).rows[0],
    );
  });
  api.patch("/stores/:store/settings", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    const b = z
      .object({
        delivery: z.enum(["staff", "assigned", "claim"]),
        pickup: z.boolean(),
        seat_delivery: z.boolean(),
        accepting: z.boolean(),
      })
      .parse(req.body);
    if (!b.pickup && !b.seat_delivery)
      throw new Problem(400, "Choose a fulfilment method");
    await pool.query(
      "update stores set delivery=$2,pickup=$3,seat_delivery=$4,accepting=$5 where id=$1",
      [store, b.delivery, b.pickup, b.seat_delivery, b.accepting],
    );
    res.json(b);
  });
  api.get("/stores/:store/team", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    res.json(
      (
        await pool.query(
          "select s.id,s.email,m.role from staff s join memberships m on m.staff_id=s.id where store_id=$1",
          [store],
        )
      ).rows,
    );
  });
  api.post("/stores/:store/runners", async (req, res) => {
    if (!fixtureMode()) throw new Problem(409, "Use runner invitations");
    const { store } = await member(req, ["owner"]);
    const b = z
      .object({ email: z.email(), password: z.string().min(12).max(200) })
      .parse(req.body);
    const pass = await passwordHash(b.password);
    await transaction(async (c) => {
      const row = await c.query(
        "insert into staff(email,password_hash) values($1,$2) on conflict do nothing returning id",
        [b.email.toLowerCase(), pass],
      );
      if (!row.rowCount) throw new Problem(409, "Email already registered");
      await c.query("insert into memberships values($1,$2,'runner')", [
        row.rows[0].id,
        store,
      ]);
    });
    res.status(201).json({ ok: true });
  });
  api.post("/stores/:store/orders/:id/refunds", async (req, res) => {
    const { store, user } = await member(req, ["owner"]);
    const body = z
      .object({
        amount: z.int().positive(),
        reason: z.string().trim().min(1).max(160),
        key: z.uuid(),
      })
      .parse(req.body);
    res.json(
      await refundOrder(
        store,
        z.uuid().parse(req.params.id),
        user,
        body.amount,
        body.key,
        body.reason,
      ),
    );
  });
  api.get("/stores/:store/issues", async (req, res) => {
    const { store } = await member(req, ["owner", "kitchen"]);
    res.json(
      (
        await pool.query(
          "select t.id,o.code,t.status,t.reason from delivery_issues t join orders o on o.id=t.order_id where o.store_id=$1 order by t.created desc",
          [store],
        )
      ).rows,
    );
  });
  api.post("/stores/:store/issues/:id/resolve", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    const reason = z.string().trim().min(1).max(180).parse(req.body.resolution);
    const result = await pool.query(
      "update delivery_issues t set status='resolved',resolution=$3 from orders o where t.order_id=o.id and o.store_id=$1 and t.id=$2 and t.status='open' returning t.id",
      [store, z.uuid().parse(req.params.id), reason],
    );
    if (!result.rowCount) throw new Problem(404, "Open issue unavailable");
    res.json(result.rows[0]);
  });
  api.get("/stores/:store/menu", async (req, res) => {
    const { store } = await member(req, ["owner", "kitchen"]);
    res.json(
      (
        await pool.query(
          `select i.id,i.name,i.price,i.stock,i.low_stock,i.available,i.category,i.description,i.veg,i.popular,
             coalesce((select json_agg(json_build_object('id',o.id,'kind',o.kind,'name',o.name,'price_delta',o.price_delta,'available',o.available) order by o.kind desc,o.position,o.name)
               from item_options o where o.item_id=i.id),'[]') as options
           from items i where i.store_id=$1 order by i.name`,
          [store],
        )
      ).rows,
    );
  });
  api.post("/stores/:store/menu", async (req, res) => {
    const { store, user } = await member(req, ["owner"]);
    const b = z
      .object({
        name: z.string().trim().min(1).max(100),
        price: z.int().min(1).max(1000000),
        stock: z.int().min(0).max(10000),
        category: z.string().trim().min(1).max(50).optional(),
        description: z.string().trim().max(160).optional(),
        veg: z.boolean().optional(),
        popular: z.boolean().optional(),
      })
      .parse(req.body);
    const item = await transaction(async (c) => {
      const row = (
        await c.query(
          "insert into items(store_id,name,price,stock,category,description,veg,popular) values($1,$2,$3,$4,coalesce($5,'Snacks'),coalesce($6,''),coalesce($7,true),coalesce($8,false)) returning id",
          [store, b.name, b.price, b.stock, b.category ?? null, b.description ?? null, b.veg ?? null, b.popular ?? null],
        )
      ).rows[0];
      // The stock ledger starts with the item's opening stock.
      if (b.stock > 0)
        await c.query(
          "insert into stock_movements(item_id,store_id,kind,change,balance,reason,actor) values($1,$2,'opening',$3,$3,'Opening stock',$4)",
          [row.id, store, b.stock, user],
        );
      return row;
    });
    res.status(201).json(item);
  });
  // Sizes (customer picks one; the first is the default) and add-ons (any number).
  api.post("/stores/:store/menu/:id/options", async (req, res) => {
    const { store, user } = await member(req, ["owner"]);
    const item = z.uuid().parse(req.params.id);
    const b = z
      .object({
        kind: z.enum(["size", "addon"]),
        name: z.string().trim().min(1).max(40),
        price_delta: z.int().min(-1000000).max(1000000),
      })
      .parse(req.body);
    const row = await transaction(async (c) => {
      const owned = (await c.query("select price from items where id=$1 and store_id=$2 for update", [item, store])).rows[0];
      if (!owned) throw new Problem(404, "Menu item unavailable");
      if (owned.price + b.price_delta < 1) throw new Problem(400, "That would make the item free or negative");
      const added = await c.query(
        `insert into item_options(item_id,kind,name,price_delta,position)
         values($1,$2,$3,$4,(select coalesce(max(position)+1,0) from item_options where item_id=$1 and kind=$2))
         on conflict(item_id,kind,name) do nothing returning id,kind,name,price_delta,available`,
        [item, b.kind, b.name, b.price_delta],
      );
      if (!added.rowCount) throw new Problem(409, `There's already a ${b.kind === "size" ? "size" : "add-on"} called ${b.name}`);
      await c.query("insert into audit_log(actor,action,entity) values($1,'menu_option_added',$2)", [user, item]);
      return added.rows[0];
    });
    res.status(201).json(row);
  });
  api.delete("/stores/:store/menu/:id/options/:option", async (req, res) => {
    const { store, user } = await member(req, ["owner"]);
    const item = z.uuid().parse(req.params.id);
    const removed = await pool.query(
      "delete from item_options o using items i where o.id=$1 and o.item_id=i.id and i.id=$2 and i.store_id=$3 returning o.id",
      [z.uuid().parse(req.params.option), item, store],
    );
    if (!removed.rowCount) throw new Problem(404, "Option unavailable");
    await pool.query("insert into audit_log(actor,action,entity) values($1,'menu_option_removed',$2)", [user, item]);
    res.json({ ok: true });
  });
  // The interval has started on a screen: send everything held for it to the kitchen.
  api.post("/stores/:store/interval", async (req, res) => {
    const { store, user } = await member(req, ["owner", "kitchen"]);
    const screen = z.string().trim().min(1).max(40).parse(req.body.screen);
    res.json(await releaseInterval(store, user, screen));
  });
  api.patch("/stores/:store/menu/:id", async (req, res) => {
    const { store } = await member(req, ["owner", "kitchen"]);
    const available = z.boolean().parse(req.body.available);
    const r = await pool.query(
      "update items set available=$3 where store_id=$1 and id=$2 returning id,available",
      [store, z.uuid().parse(req.params.id), available],
    );
    if (!r.rowCount) throw new Problem(404, "Item unavailable");
    res.json(r.rows[0]);
  });
  api.put("/stores/:store/menu/:id", async (req, res) => {
    const { store, user } = await member(req, ["owner"]);
    const b = z
      .object({
        name: z.string().trim().min(1).max(100),
        price: z.int().min(1).max(1000000),
        tax_bps: z.int().min(0).max(10000),
        category: z.string().min(1).max(50),
        image_key: z
          .string()
          .regex(/^[a-zA-Z0-9_/-]+\.(webp|png|jpg)$/)
          .nullable(),
      })
      .parse(req.body);
    await transaction(async (c) => {
      const result = await c.query(
        "update items set name=$3,price=$4,tax_bps=$5,category=$6,image_key=$7 where id=$1 and store_id=$2 returning id",
        [
          req.params.id,
          store,
          b.name,
          b.price,
          b.tax_bps,
          b.category,
          b.image_key,
        ],
      );
      if (!result.rowCount) throw new Problem(404, "Menu item unavailable");
      await c.query(
        "insert into menu_price_history(item_id,price,tax_bps) values($1,$2,$3)",
        [req.params.id, b.price, b.tax_bps],
      );
      await c.query(
        "insert into menu_versions(item_id,details) values($1,$2)",
        [req.params.id, b],
      );
      await c.query(
        "insert into audit_log(actor,action,entity) values($1,'menu_updated',$2)",
        [user, req.params.id],
      );
    });
    res.json({ ok: true });
  });
  // A store manager invites a runner for their own store (theatre-wide runners are invited by the theatre admin).
  api.post("/stores/:store/invites", async (req, res) => {
    const { store, user } = await member(req, ["owner"]);
    const email = z.email().parse(req.body.email).toLowerCase();
    const invite = await transaction(async (c) => {
      const theatre = (await c.query("select theatre_id from stores where id=$1", [store])).rows[0].theatre_id;
      return createInvite(c, { email, role: "store_runner", theatre, store, actor: user });
    });
    res.status(201).json({ invite: invite.token, expires: invite.expires });
  });
  // Public: the join page reads an invite, then accepts it with a password (and authenticator code).
  api.get("/invites/:token", async (req, res) => {
    await throttle("invite-read:" + req.ip, 60);
    res.json(await inviteDetails(String(req.params.token)));
  });
  api.post("/invites/accept", async (req, res) => {
    await throttle("invite:" + req.ip, 30);
    const body = z
      .object({ token: z.string().length(64), password: z.string().min(1).max(200), code: z.string().max(6).optional() })
      .parse(req.body);
    res.json(await acceptInvite(body));
  });
  api.delete("/stores/:store/runners/:id", async (req, res) => {
    const { store, user } = await member(req, ["owner"]);
    const runner = z.uuid().parse(req.params.id);
    await transaction(async (c) => {
      const removed = await c.query(
        "delete from memberships where staff_id=$1 and store_id=$2 and role='runner'",
        [runner, store],
      );
      if (!removed.rowCount) throw new Problem(404, "Runner unavailable");
      await c.query(
        "update orders set assigned_to=null,version=version+1 where store_id=$1 and assigned_to=$2 and state='READY'",
        [store, runner],
      );
      await c.query(
        "insert into delivery_issues(order_id,actor,reason) select id,$3,'Runner disabled after pickup; verify custody and reassign' from orders where store_id=$1 and assigned_to=$2 and state='OUT_FOR_DELIVERY'",
        [store, runner, user],
      );
      await c.query(
        "insert into audit_log(actor,action,entity) values($1,'runner_disabled',$2)",
        [user, runner],
      );
    });
    res.json({ ok: true });
  });
  registerReportRoutes(api, member);
  registerPlatformReportRoutes(api, platform);
  registerTheatreRoutes(api, { theatreAdmin, platform });
  registerPosRoutes(api, member);
  registerInventoryRoutes(api, member);
  // One row per paid order. The money is in the theatre's own Razorpay account, so the
  // statement shows full price, discount, amount paid, refunds and what the store keeps.
  const statementSql = `select o.code, o.created, o.state, o.method, coalesce(o.subtotal,o.total) as subtotal, o.discount, o.total,
      coalesce(r.amount,0)::int as refunded, coalesce(r.pending,0)::int as refunds_pending,
      o.total-coalesce(r.amount,0)::int as net, coalesce(p.gateway_ref,p.provider_ref) as payment
    from orders o join payments p on p.order_id=o.id and p.main
    left join lateral (
      select sum(m.amount) as amount, count(*) filter (where m.status<>'settled') as pending
      from movements m where m.order_id=o.id and m.kind='refund' and m.status<>'cancelled'
    ) r on true
    where o.store_id=$1 order by o.created desc`;
  api.get("/stores/:store/statement", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    res.json((await pool.query(statementSql + " limit 500", [store])).rows);
  });
  api.get("/platform/roles", async (req, res) => {
    res.json(
      (
        await pool.query("select role from platform_roles where staff_id=$1", [
          await actor(req),
        ])
      ).rows,
    );
  });
  api.post("/stores/:store/seats", async (req, res) => {
    const { store, user } = await member(req, ["owner"]);
    const b = z
      .object({
        label: z.string().trim().min(1).max(60),
        closes: z.iso.datetime(),
      })
      .parse(req.body);
    const tag = randomBytes(24).toString("hex");
    const r = await transaction(async (c) => {
      const row = await c.query(
        "insert into seats(theatre_id,label,tag_hash,closes) select theatre_id,$2,$3,$4 from stores where id=$1 returning id",
        [store, b.label, hash(tag), b.closes],
      );
      await c.query(
        "insert into audit_log(actor,action,entity) values($1,'seat_created',$2)",
        [user, row.rows[0].id],
      );
      return row.rows[0];
    });
    res.status(201).json({ ...r, tag });
  });
  api.get("/sessions", async (req, res) => {
    const user = await actor(req);
    res.json(
      (
        await pool.query(
          "select public_id,created,expires from sessions where staff_id=$1 and expires>now() order by created desc",
          [user],
        )
      ).rows,
    );
  });
  api.delete("/sessions/:id", async (req, res) => {
    const user = await actor(req);
    await pool.query(
      "delete from sessions where staff_id=$1 and public_id=$2",
      [user, z.uuid().parse(req.params.id)],
    );
    res.json({ ok: true });
  });
  api.post("/platform/reset", async (req, res) => {
    const admin = await platform(req, ["admin"]);
    const email = z.email().parse(req.body.email).toLowerCase();
    const token = randomBytes(32).toString("hex");
    const issued = await pool.query(
      "insert into reset_tokens(hash,staff_id,expires,issued_by) select $1,id,now()+interval '15 minutes',$3 from staff where email=$2 returning staff_id",
      [hash(token), email, admin],
    );
    if (!issued.rowCount) throw new Problem(404, "Account unavailable");
    res.json({ token });
  });
  api.post("/reset", async (req, res) => {
    await throttle("reset:" + req.ip, 15);
    const b = z
      .object({
        token: z.string().length(64),
        password: z.string().min(12).max(200),
      })
      .parse(req.body);
    const pw = await passwordHash(b.password);
    await transaction(async (c) => {
      const row = (
        await c.query(
          "delete from reset_tokens where hash=$1 and expires>now() returning staff_id",
          [hash(b.token)],
        )
      ).rows[0];
      if (!row) throw new Problem(404, "Recovery link expired");
      await c.query("update staff set password_hash=$2 where id=$1", [
        row.staff_id,
        pw,
      ]);
      await c.query("delete from reset_tokens where staff_id=$1", [
        row.staff_id,
      ]);
      await c.query("delete from sessions where staff_id=$1", [row.staff_id]);
      await c.query(
        "insert into audit_log(actor,action,entity) values($1,'password_reset',$2)",
        [row.staff_id, row.staff_id],
      );
    });
    res.json({ ok: true });
  });
  api.get("/platform/privacy", async (req, res) => {
    await platform(req, ["admin", "support"]);
    res.json(
      (
        await pool.query(
          "select id,order_id,kind,state,created from data_requests order by created desc limit 200",
        )
      ).rows,
    );
  });
  api.get("/stores/:store/statement.csv", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    const data = (await pool.query(statementSql, [store])).rows.map((r) => ({
      order: r.code, placed: new Date(r.created).toISOString(), status: r.state, method: r.method,
      subtotal: r.subtotal, discount: r.discount, paid: r.total, refunded: r.refunded, net: r.net, payment: r.payment,
    }));
    const cell = (v: unknown) =>
      '"' +
      String(v ?? "")
        .replace(/^[=+@-]/, "'$&")
        .replaceAll('"', '""') +
      '"';
    res
      .type("text/csv")
      .attachment("cinezo-store-statement.csv")
      .send(
        [
          "order,placed,status,method,subtotal_paise,discount_paise,paid_paise,refunded_paise,net_paise,razorpay_payment",
          ...data.map((r) => Object.values(r).map(cell).join(",")),
        ].join("\r\n"),
      );
  });
  api.post("/platform/legacy-tags", async (req, res) => {
    const user = await platform(req, ["admin"]);
    const b = z
      .object({
        tag: z.string().regex(/^seat-\d{1,2}-[A-Z]{1,2}-\d{1,3}-[a-f0-9]{12}$/),
        seat: z.uuid(),
      })
      .parse(req.body);
    await pool.query(
      "insert into legacy_tags(tag_digest,seat_id,created_by) values($1,$2,$3)",
      [hash(b.tag), b.seat, user],
    );
    res.status(201).json({ ok: true });
  });
  api.get("/platform/flags", async (req, res) => {
    await platform(req, ["admin"]);
    res.json(
      (await pool.query("select name,enabled from service_flags order by name"))
        .rows,
    );
  });
  api.patch("/platform/flags/:name", async (req, res) => {
    const user = await platform(req, ["admin"]);
    const name = z.enum(["checkout", "transfers"]).parse(req.params.name),
      enabled = z.boolean().parse(req.body.enabled);
    await transaction(async (c) => {
      await c.query("update service_flags set enabled=$2 where name=$1", [
        name,
        enabled,
      ]);
      await c.query(
        "insert into audit_log(actor,action,entity) values($1,$2,$3)",
        [user, enabled ? "enable" : "pause", name],
      );
    });
    res.json({ enabled });
  });
  api.use((_req, res) => res.status(404).json({ error: "Unknown endpoint" }));
  // Backward compatible combined preview, or API-only image behind web reverse proxy.
  if (process.env.CINEZO_API_ONLY !== "1") {
    // Hashed build assets are immutable; the HTML shell always revalidates.
    app.use(
      express.static(resolve("apps/web/dist"), {
        setHeaders(res, path) {
          res.setHeader(
            "Cache-Control",
            /[\\/]assets[\\/]/.test(path) ? "public, max-age=31536000, immutable" : /\.html$/.test(path) ? "no-cache" : "public, max-age=604800",
          );
        },
      }),
    );
    app.get("/{*path}", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(resolve("apps/web/dist/index.html"));
    });
  }
  app.use(apiErrorHandler);
  return app;
}
