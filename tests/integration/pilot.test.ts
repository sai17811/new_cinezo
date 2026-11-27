import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { Server } from "node:http";
import type { seedFixture } from "../../packages/db/src/fixture";
let pgDir = "";
let cluster: EmbeddedPostgres,
  server: Server,
  fixture: Awaited<ReturnType<typeof seedFixture>>,
  origin: string;
let db: typeof import("../../packages/db/src/index"),
  core: typeof import("../../packages/core/src/commerce");
before(async () => {
  pgDir = await mkdtemp(join(tmpdir(), "cinezo-it-"));
  const dir = pgDir,
    // Random port unless pinned, so a stray server from an earlier run cannot collide.
    port = Number(process.env.TEST_PG_PORT ?? 55000 + Math.floor(Math.random() * 4000));
  const secret = randomBytes(24).toString("hex");
  cluster = new EmbeddedPostgres({
    databaseDir: dir,
    port,
    user: "pilot",
    password: secret,
    persistent: false,
    autoRehydrateSymlinks: true,
    // UTF-8 whatever the Windows code page, so ₹ and Indian-language item names store correctly.
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-c", "unix_socket_directories=", "-c", "io_method=sync"],
    onLog: () => {},
  });
  await cluster.initialise();
  await cluster.start();
  Object.assign(process.env, {
    APP_ENV: "local",
    PAYMENTS_MODE: "fixture",
    PILOT_SECRET: randomBytes(32).toString("hex"),
    DATABASE_URL:
      "postgres://pilot:" + secret + "@127.0.0.1:" + port + "/postgres",
  });
  db = await import("../../packages/db/src/index");
  core = await import("../../packages/core/src/commerce");
  await db.migrate();
  await db.migrate();
  fixture = await (await import("../../packages/db/src/fixture")).seedFixture();
  const app = (await import("../../apps/api/src/app")).createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  origin = "http://127.0.0.1:" + address.port + "/api/v1";
});
after(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((r) => server.close(() => r()));
  await db?.pool.end();
  // On Windows embedded-postgres stop() can hang; never leave the server running
  // (an orphan keeps the test port busy and breaks the next run).
  const stopped = await Promise.race([
    cluster?.stop().then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 5000)),
  ]);
  if (!stopped && pgDir) {
    const pidFile = await readFile(join(pgDir, "postmaster.pid"), "utf8").catch(() => "");
    const pid = Number.parseInt(pidFile, 10); // first line of postmaster.pid
    if (pid > 0) {
      // Windows: kill the whole tree, or worker processes keep the socket open.
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      else {
        try {
          process.kill(pid);
        } catch {
          /* already gone */
        }
      }
    }
  }
});
const body = () => ({
  store: fixture.stores[0].store,
  seatTag: fixture.tag,
  method: "seat" as const,
  items: [{ id: fixture.stores[0].item, qty: 1 }],
});
const key = () => randomUUID();
async function captured() {
  const o = await core.checkout(body(), key());
  await core.capture(o.id, "pay-" + o.id, 20000, "INR");
  return o;
}
test("duplicate intents reserve one item, mixed stores and modified replay roll back", async () => {
  const b = body(),
    k = key();
  const a = await Promise.all([core.checkout(b, k), core.checkout(b, k)]);
  assert.equal(a[0].id, a[1].id);
  await assert.rejects(core.checkout({ ...b, method: "pickup" }, k));
  await assert.rejects(
    core.checkout({ ...b, store: fixture.stores[1].store }, key()),
  );
  assert.equal(
    (
      await db.pool.query("select stock from items where id=$1", [
        b.items[0].id,
      ])
    ).rows[0].stock,
    99,
  );
});
test("capture replay is recorded once and a fulfilled order leaves the money with the theatre", async () => {
  const b = body(),
    o = await core.checkout(b, key()),
    user = fixture.members[0].user;
  await Promise.all([
    core.capture(o.id, "pay-" + o.id, 20000, "INR"),
    core.capture(o.id, "pay-" + o.id, 20000, "INR"),
  ]);
  let version = 1;
  for (const action of ["accept", "ready", "dispatch", "deliver"] as const)
    await core.changeOrder(o.id, b.store, user, { action, version: version++ });
  while (await core.simulateMovement()) {}
  // The customer paid the theatre's own Razorpay account: no commission, nothing to transfer.
  const order = (await db.pool.query("select fee,state from orders where id=$1", [o.id])).rows[0];
  assert.deepEqual(order, { fee: 0, state: "DELIVERED" });
  assert.equal(
    (await db.pool.query("select count(*)::int n from movements where order_id=$1", [o.id])).rows[0].n,
    0,
  );
  assert.equal(
    (await db.pool.query("select count(*)::int n from journal where order_id=$1", [o.id])).rows[0].n,
    0,
  );
  assert.equal(
    (
      await db.pool.query(
        "select count(*)::int as n from events where order_id=$1 and action='captured'",
        [o.id],
      )
    ).rows[0].n,
    1,
  );
});
test("two runners cannot claim one delivery and other store is denied", async () => {
  const b = body();
  await db.pool.query("update stores set delivery='claim' where id=$1", [
    b.store,
  ]);
  const o = await captured();
  await assert.rejects(
    core.changeOrder(o.id, b.store, fixture.members[4].user, {
      action: "accept",
      version: 1,
    }),
  );
  await core.changeOrder(o.id, b.store, fixture.members[0].user, {
    action: "accept",
    version: 1,
  });
  await core.changeOrder(o.id, b.store, fixture.members[0].user, {
    action: "ready",
    version: 2,
  });
  const claims = await Promise.allSettled(
    fixture.members
      .slice(1, 3)
      .map((r) =>
        core.changeOrder(o.id, b.store, r.user, {
          action: "claim",
          version: 3,
        }),
      ),
  );
  assert.equal(claims.filter((c) => c.status === "fulfilled").length, 1);
});
test("late capture after expiry restores stock once and records one refund obligation", async () => {
  const o = await core.checkout(body(), key());
  await db.pool.query(
    "update orders set expires=now()-interval '1 minute' where id=$1",
    [o.id],
  );
  assert.equal(await core.expireOne(), true);
  await core.capture(o.id, "late-" + o.id, 20000, "INR");
  await core.capture(o.id, "late-" + o.id, 20000, "INR");
  const rows = (
    await db.pool.query("select amount,kind from movements where order_id=$1", [
      o.id,
    ])
  ).rows;
  assert.deepEqual(rows, [{ amount: 20000, kind: "refund" }]);
});
test("HTTP tracking cookie, sessions, authorized statements and tenant separation", async () => {
  const f = fixture.members[0];
  const headers = { "Content-Type": "application/json" };
  const login = await fetch(origin + "/login", {
    method: "POST",
    headers,
    body: JSON.stringify({ email: f.email, password: fixture.pass }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  assert.equal(
    (
      await fetch(origin + "/stores/" + f.store + "/statement", {
        headers: { cookie },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await fetch(
        origin + "/stores/" + fixture.stores[1].store + "/statement",
        { headers: { cookie } },
      )
    ).status,
    403,
  );
  const submitted = await fetch(origin + "/orders", {
    method: "POST",
    headers: { ...headers, "idempotency-key": key() },
    body: JSON.stringify(body()),
  });
  assert.equal(submitted.status, 200);
  const { id } = (await submitted.json()) as { id: string };
  assert.equal((await fetch(origin + "/orders/" + id)).status, 404);
  assert.equal(
    (
      await fetch(origin + "/orders/" + id + "/test-payment", {
        method: "POST",
        headers: { cookie: submitted.headers.getSetCookie()[0].split(";")[0] },
      })
    ).status,
    200,
  );
});

test("partial refunds are paid from the theatre's account once each and respect the cumulative cap", async () => {
  const owner = fixture.members[0];
  await db.pool.query("update stores set delivery='staff' where id=$1", [
    owner.store,
  ]);
  const o = await captured();
  let version = 1;
  for (const action of ["accept", "ready", "dispatch", "deliver"] as const)
    await core.changeOrder(o.id, owner.store, owner.user, {
      action,
      version: version++,
    });
  while (await core.simulateMovement()) {}
  const k = key();
  await Promise.all([
    core.refundOrder(owner.store, o.id, owner.user, 5000, k, "Missing item"),
    core.refundOrder(owner.store, o.id, owner.user, 5000, k, "Missing item"),
  ]);
  await assert.rejects(
    core.refundOrder(
      owner.store,
      o.id,
      owner.user,
      15001,
      key(),
      "Remaining amount",
    ),
  );
  // The same request key twice is one refund; the rest of the order (₹150) can still be refunded.
  assert.deepEqual(
    (await db.pool.query("select kind,amount from movements where order_id=$1", [o.id])).rows,
    [{ kind: "refund", amount: 5000 }],
  );
  await core.refundOrder(owner.store, o.id, owner.user, 15000, key(), "Remaining amount");
  await assert.rejects(core.refundOrder(owner.store, o.id, owner.user, 1, key(), "Over the total"));
  while (await core.simulateMovement()) {}
  const refunds = (
    await db.pool.query("select amount,status,provider_ref from movements where order_id=$1 order by amount", [o.id])
  ).rows;
  assert.deepEqual(refunds.map((r) => [r.amount, r.status]), [[5000, "settled"], [15000, "settled"]]);
  assert.ok(refunds.every((r) => r.provider_ref.startsWith("fixture_refund_")));
});

test("counter handoff requires one valid collection, acceptance timeout refunds once", async () => {
  const f = fixture.members[0],
    o = await core.checkout({ ...body(), method: "pickup" }, key());
  await core.capture(o.id, "pickup-" + o.id, 20000, "INR");
  await core.changeOrder(o.id, f.store, f.user, {
    action: "accept",
    version: 1,
  });
  await core.changeOrder(o.id, f.store, f.user, {
    action: "ready",
    version: 2,
  });
  await assert.rejects(
    core.changeOrder(o.id, f.store, f.user, {
      action: "collect",
      code: "wrong",
      version: 3,
    }),
  );
  await core.changeOrder(o.id, f.store, f.user, {
    action: "collect",
    code: o.collection,
    version: 3,
  });
  await assert.rejects(
    core.changeOrder(o.id, f.store, f.user, {
      action: "collect",
      code: o.collection,
      version: 4,
    }),
  );
  const timed = await captured();
  await db.pool.query(
    "update orders set accepted_deadline=now()-interval '1 second' where id=$1",
    [timed.id],
  );
  assert.equal(await core.timeoutOne(), true);
  assert.equal(await core.timeoutOne(), false);
  assert.equal(
    (
      await db.pool.query(
        "select amount from movements where order_id=$1 and kind='refund'",
        [timed.id],
      )
    ).rows[0].amount,
    20000,
  );
});

test("theatre's own Razorpay keys drive checkout, callbacks and webhooks, and webhooks can't cross theatres", async () => {
  const { createHmac } = await import("node:crypto");
  const gate = await import("../../packages/core/src/gateway");
  const { seal } = await import("../../packages/core/src/secrets");
  const o = await core.checkout(body(), key()),
    providerOrder = "order_sandbox_" + o.id,
    payment = "pay_sandbox_" + o.id,
    secret = "fixture-signing-secret";
  const theatre = (await db.pool.query("select theatre_id from orders where id=$1", [o.id])).rows[0].theatre_id;
  const other = (await db.pool.query("insert into theatres(name) values('Other theatre') returning id")).rows[0].id;
  const realFetch = globalThis.fetch;
  const authorizations = new Set<string>();
  Object.assign(process.env, {
    APP_ENV: "staging",
    PAYMENTS_MODE: "razorpay-test",
    CINEZO_SECRETS_KEY: randomBytes(32).toString("base64"),
  });
  // Staging seals with CINEZO_SECRETS_KEY; give both theatres keys under it.
  await db.pool.query("update theatre_gateways set key_secret=$2, webhook_secret=$2 where theatre_id=$1", [theatre, seal(secret)]);
  await db.pool.query(
    "insert into theatre_gateways(theatre_id,key_id,key_secret,webhook_secret,mode) values($1,'rzp_test_other1',$2,$3,'test')",
    [other, seal("other-key-secret"), seal("other-webhook-secret")],
  );
  globalThis.fetch = async (url, options) => {
    authorizations.add(String((options?.headers as Record<string, string>)?.Authorization));
    if (String(url).endsWith("/v1/orders") && options?.method === "POST")
      return Response.json({
        id: providerOrder,
        receipt: o.id,
        amount: 20000,
        currency: "INR",
      });
    if (String(url).endsWith("/payments/" + payment))
      return Response.json({
        id: payment,
        order_id: providerOrder,
        amount: 20000,
        currency: "INR",
        status: "captured",
        captured: true,
      });
    throw Error("Unexpected provider request");
  };
  const signature = (s: Buffer | string) =>
    createHmac("sha256", secret).update(s).digest("hex");
  try {
    await gate.providerCheckout(o.id);
    await gate.verifyCallback(
      o.id,
      payment,
      signature(providerOrder + "|" + payment),
    );
    const raw = Buffer.from(
      JSON.stringify({
        event: "payment.captured",
        payload: {
          payment: { entity: { id: payment, order_id: providerOrder } },
        },
      }),
    );
    // A correctly signed event replayed on another theatre's webhook URL is rejected.
    await assert.rejects(gate.enqueueWebhook(other, raw, "event-demo", signature(raw)), /Invalid webhook/);
    await gate.enqueueWebhook(theatre, raw, "event-demo", signature(raw));
    await gate.enqueueWebhook(theatre, raw, "event-demo", signature(raw));
    while (await gate.processWebhook()) {}
    assert.equal(
      (
        await db.pool.query(
          "select count(*)::int n from payments where order_id=$1",
          [o.id],
        )
      ).rows[0].n,
      1,
    );
    // Another theatre can't confirm this theatre's payment either.
    await assert.rejects(gate.verifyPayment(providerOrder, payment, other), /Unmatched provider order/);
    // Every provider call used this theatre's own Key ID and Secret.
    assert.deepEqual([...authorizations], ["Basic " + Buffer.from("rzp_test_fixture1:" + secret).toString("base64")]);
    const status = await gate.gatewayStatus(theatre);
    assert.ok(status.connected && status.last_webhook && !JSON.stringify(status).includes(secret));
  } finally {
    Object.assign(process.env, { APP_ENV: "local", PAYMENTS_MODE: "fixture" });
    delete process.env.CINEZO_SECRETS_KEY;
    globalThis.fetch = realFetch;
    // Back to the local key so later tests can read the fixture theatre's credentials.
    await db.pool.query("update theatre_gateways set key_secret=$2, webhook_secret=$3 where theatre_id=$1", [
      theatre, seal("fixture-key-secret"), seal("fixture-webhook-secret"),
    ]);
  }
});

test("orders are refused until a theatre connects payments; keys are validated and stored sealed", async () => {
  const gate = await import("../../packages/core/src/gateway");
  const theatre = (await db.pool.query("select theatre_id from stores where id=$1", [fixture.stores[0].store])).rows[0].theatre_id;
  const actor = fixture.members[0].user;
  const saved = (await db.pool.query("select * from theatre_gateways where theatre_id=$1", [theatre])).rows[0];
  await gate.disconnectGateway(theatre, actor);
  try {
    await assert.rejects(core.checkout(body(), key()), /isn't available at this theatre yet/);
    await assert.rejects(gate.connectGateway(theatre, actor, { keyId: "pk_live_123", keySecret: "x".repeat(20), webhookSecret: "webhook-secret" }), /Razorpay Key ID/);
    await assert.rejects(gate.connectGateway(theatre, actor, { keyId: "rzp_live_AbCdEf123", keySecret: "x".repeat(20), webhookSecret: "webhook-secret" }), /Live keys/);
    await gate.connectGateway(theatre, actor, { keyId: "rzp_test_AbCdEf123", keySecret: "plain-key-secret", webhookSecret: "plain-webhook-secret" });
    const row = (await db.pool.query("select key_secret,webhook_secret,mode from theatre_gateways where theatre_id=$1", [theatre])).rows[0];
    assert.equal(row.mode, "test");
    assert.ok(row.key_secret.startsWith("v1.") && !row.key_secret.includes("plain"));
    assert.ok(!row.webhook_secret.includes("plain"));
    assert.ok((await core.checkout(body(), key())).id);
  } finally {
    await db.pool.query(
      `insert into theatre_gateways(theatre_id,key_id,key_secret,webhook_secret,mode) values($1,$2,$3,$4,$5)
       on conflict(theatre_id) do update set key_id=excluded.key_id,key_secret=excluded.key_secret,webhook_secret=excluded.webhook_secret,mode=excluded.mode`,
      [theatre, saved.key_id, saved.key_secret, saved.webhook_secret, saved.mode],
    );
  }
});

test("encrypted pilot backup restores financial records into a second migrated database", async () => {
  const { snapshot, restore } = await import("../../packages/db/src/archive");
  const backupKey = randomBytes(32);
  const blob = await snapshot(db.pool, backupKey);
  await db.pool.query("create database restore_drill");
  const { Pool } = await import("pg");
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = "/restore_drill";
  const target = new Pool({ connectionString: url.toString() });
  try {
    const { readdir, readFile } = await import("node:fs/promises");
    const folder = "packages/db/migrations";
    await target.query(
      "create table schema_versions(version integer primary key)",
    );
    for (const [index, name] of (await readdir(folder)).sort().entries()) {
      await target.query(await readFile(join(folder, name), "utf8"));
      await target.query("insert into schema_versions values($1)", [index + 1]);
    }
    await assert.rejects(restore(target, randomBytes(32), blob));
    await restore(target, backupKey, blob);
    const sql =
      "select debit,credit,sum(amount)::text as amount from journal group by debit,credit order by debit,credit";
    assert.deepEqual(
      (await target.query(sql)).rows,
      (await db.pool.query(sql)).rows,
    );
    await assert.rejects(restore(target, backupKey, blob));
  } finally {
    await target.end();
  }
});

test("stale cart price rolls back stock and permits confirmed retry", async () => {
  const input = body(),
    k = key(),
    item = input.items[0].id;
  const before = (
    await db.pool.query("select stock from items where id=$1", [item])
  ).rows[0].stock;
  await assert.rejects(
    core.checkout({ ...input, expectedTotal: 19900 }, k),
    /total changed/,
  );
  assert.equal(
    (await db.pool.query("select stock from items where id=$1", [item])).rows[0]
      .stock,
    before,
  );
  const accepted = await core.checkout({ ...input, expectedTotal: 20000 }, k);
  assert.ok(accepted.id);
});

test("dashboard APIs: sign-in codes, board fields, menu details and platform overview", async () => {
  const headers = { "Content-Type": "application/json" };
  const { registerDevCode } = await import("../../packages/core/src/devCodes");
  const owner = fixture.members[0]; // owner of store 0, also admin + finance
  const runner = fixture.members.find((m) => m.role === "runner" && m.store === owner.store)!;
  registerDevCode("IT-OWNER", owner.user);
  registerDevCode("IT-RUNNER", runner.user);
  const signIn = async (code: string) => {
    const r = await fetch(origin + "/login/code", { method: "POST", headers, body: JSON.stringify({ code }) });
    return { status: r.status, cookie: r.headers.getSetCookie()[0]?.split(";")[0] ?? "" };
  };

  // Codes: case-insensitive, unknown codes refused, and the route is closed outside fixture mode.
  assert.equal((await signIn("nope-0000")).status, 401);
  const ownerSession = await signIn("it-owner");
  assert.equal(ownerSession.status, 200);
  process.env.PAYMENTS_MODE = "razorpay-test";
  try {
    assert.equal((await signIn("IT-OWNER")).status, 404);
  } finally {
    process.env.PAYMENTS_MODE = "fixture";
  }

  // Live board now carries order time and total for the dashboard.
  await captured();
  const board = await fetch(origin + "/stores/" + owner.store + "/board", { headers: { cookie: ownerSession.cookie } });
  assert.equal(board.status, 200);
  const rows = (await board.json()) as { created: string; total: number }[];
  assert.ok(rows.length > 0);
  assert.ok(Date.parse(rows[0].created) > 0);
  assert.ok(rows[0].total > 0);

  // Menu details (migration 012): owners can set them, customers see them.
  const added = await fetch(origin + "/stores/" + owner.store + "/menu", {
    method: "POST",
    headers: { ...headers, cookie: ownerSession.cookie },
    body: JSON.stringify({ name: "Peri-peri fries", price: 19000, stock: 5, category: "Snacks", description: "Spicy & crisp", veg: true, popular: true }),
  });
  assert.equal(added.status, 201);
  const menu = (await (await fetch(origin + "/menu?tag=" + fixture.tag)).json()) as { item: string; description: string; popular: boolean; veg: boolean }[];
  const fries = menu.find((m) => m.item === "Peri-peri fries");
  assert.deepEqual([fries?.description, fries?.popular, fries?.veg], ["Spicy & crisp", true, true]);

  // Platform overview: admins get 14 zero-filled days and per-store figures; others are refused.
  const overview = await fetch(origin + "/platform/overview", { headers: { cookie: ownerSession.cookie } });
  assert.equal(overview.status, 200);
  const data = (await overview.json()) as { daily: { gross: number }[]; stores: { id: string; orders: number }[]; states: Record<string, number> };
  assert.equal(data.daily.length, 14);
  assert.ok(data.daily.at(-1)!.gross > 0);
  assert.ok(data.stores.find((s) => s.id === owner.store)!.orders > 0);
  const runnerSession = await signIn("IT-RUNNER");
  assert.equal((await fetch(origin + "/platform/overview", { headers: { cookie: runnerSession.cookie } })).status, 403);
  assert.equal((await fetch(origin + "/platform/overview")).status, 401);
});

test("security hardening: enumeration-safe sign-in, headers, metrics token and issue throttle", async () => {
  const headers = { "Content-Type": "application/json" };
  const owner = fixture.members[0];
  const attempt = async (email: string) => {
    const start = performance.now();
    const r = await fetch(origin + "/login", { method: "POST", headers, body: JSON.stringify({ email, password: "definitely-wrong-password" }) });
    return { status: r.status, body: (await r.json()) as { error: string }, ms: performance.now() - start };
  };
  // Warm up the decoy hash, then compare an unknown email with a real one.
  await attempt("warmup-" + randomUUID() + "@example.invalid");
  const unknown = await attempt("nobody-" + randomUUID() + "@example.invalid");
  const known = await attempt(owner.email);
  assert.equal(unknown.status, 401);
  assert.equal(known.status, 401);
  assert.equal(unknown.body.error, known.body.error);
  // Both paths run scrypt, so an unknown email is not dramatically faster.
  assert.ok(unknown.ms > known.ms * 0.4, `unknown ${unknown.ms.toFixed(0)}ms vs known ${known.ms.toFixed(0)}ms`);

  // Security headers on API and app responses.
  const health = await fetch(origin.replace("/api/v1", "") + "/health/live");
  for (const [name, value] of [
    ["x-content-type-options", "nosniff"],
    ["x-frame-options", "DENY"],
    ["cross-origin-opener-policy", "same-origin-allow-popups"],
    ["cross-origin-resource-policy", "same-origin"],
  ]) assert.equal(health.headers.get(name), value, name);
  assert.match(health.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);

  // Metrics stay closed without the right token (none is configured here).
  assert.equal((await fetch(origin.replace("/api/v1", "") + "/metrics", { headers: { authorization: "Bearer guess" } })).status, 403);

  // A tracking link can report at most 5 issues per 10 minutes.
  const submitted = await fetch(origin + "/orders", { method: "POST", headers: { ...headers, "idempotency-key": randomUUID() }, body: JSON.stringify(body()) });
  const { id } = (await submitted.json()) as { id: string };
  const track = submitted.headers.getSetCookie()[0].split(";")[0];
  await fetch(origin + "/orders/" + id + "/test-payment", { method: "POST", headers: { cookie: track } });
  const report = () => fetch(origin + "/orders/" + id + "/issues", { method: "POST", headers: { ...headers, cookie: track }, body: JSON.stringify({ reason: "Missing straw" }) });
  for (let i = 0; i < 5; i++) assert.equal((await report()).status, 201);
  assert.equal((await report()).status, 429);
});

test("counter POS: shifts, cash with change, double-tap safety, kitchen hand-over, UPI cancel, cash refunds and drawer count", async () => {
  const pos = await import("../../packages/core/src/pos");
  const owner = fixture.members[0], store = owner.store, item = fixture.stores[0].item;
  const stock = async () => (await db.pool.query("select stock from items where id=$1", [item])).rows[0].stock as number;
  const sale = (payment: "cash" | "upi", extra: Partial<import("../../packages/core/src/pos").SaleInput> = {}) =>
    ({ items: [{ id: item, qty: 1 }], payment, kitchen: false, ...extra });
  await assert.rejects(pos.posSale(store, owner.user, sale("cash"), key()), /Open a shift/);
  const shift = await pos.openShift(store, owner.user, 100000);
  await assert.rejects(pos.openShift(store, owner.user, 0), /already open/);
  await assert.rejects(pos.posSale(store, owner.user, sale("cash", { cashGiven: 100 }), key()), /less than the total/);

  // Cash: handed over at once; a double-tap with the same key is one sale and one stock decrement.
  const before = await stock(), k = key();
  const [a, b] = await Promise.all([pos.posSale(store, owner.user, sale("cash", { cashGiven: 50000 }), k), pos.posSale(store, owner.user, sale("cash", { cashGiven: 50000 }), k)]);
  assert.equal(a.id, b.id);
  assert.equal(await stock(), before - 1);
  assert.deepEqual([a.state, a.payment, a.total], ["COLLECTED", "cash", 20000]);

  // Sent to the kitchen: prepared on the board, then handed over without a collection code.
  const cooked = await pos.posSale(store, owner.user, sale("cash", { kitchen: true }), key());
  assert.equal(cooked.state, "PREPARING");
  await core.changeOrder(cooked.id, store, owner.user, { action: "ready", version: 1 });
  await core.changeOrder(cooked.id, store, owner.user, { action: "collect", version: 2 });
  assert.equal((await pos.saleView(store, cooked.id)).state, "COLLECTED");

  // UPI: waits for the QR; cancelling restocks. A paid QR completes the sale.
  const waiting = await pos.posSale(store, owner.user, sale("upi"), key());
  assert.equal(waiting.state, "PENDING_PAYMENT");
  assert.match(waiting.upi, /^upi:\/\/pay\?/);
  const held = await stock();
  await pos.cancelSale(store, waiting.id);
  assert.equal(await stock(), held + 1);
  await assert.rejects(pos.simulateQrPayment(store, waiting.id), /isn't waiting for UPI/);
  const paidUpi = await pos.simulateQrPayment(store, (await pos.posSale(store, owner.user, sale("upi"), key())).id);
  assert.deepEqual([paidUpi.state, paidUpi.payment], ["COLLECTED", "upi_qr"]);

  // A cash refund comes out of the drawer straight away; it never goes to Razorpay.
  await core.refundOrder(store, a.id, owner.user, 5000, key(), "Spilled drink");
  const refund = (await db.pool.query("select status,bank_ref from movements where order_id=$1", [a.id])).rows[0];
  assert.deepEqual(refund, { status: "settled", bank_ref: "cash drawer" });

  // Expected cash = float ₹1,000 + cash sales ₹400 − refund ₹50 = ₹1,350. Counted ₹1,345 → ₹5 short.
  const closed = await pos.closeShift(store, owner.user, 134500, "Counted twice");
  assert.equal(closed.id, shift);
  assert.deepEqual([closed.cash, closed.upi, closed.cash_refunds, closed.expected_cash, closed.difference],
    [{ count: 2, amount: 40000 }, { count: 1, amount: 20000 }, 5000, 135000, -500]);
  await assert.rejects(pos.closeShift(store, owner.user, 0), /No shift is open/);
});

test("counter UPI uses a single-use QR on the theatre's own Razorpay account and confirms from its payments", async () => {
  const pos = await import("../../packages/core/src/pos");
  const gate = await import("../../packages/core/src/gateway");
  const { seal } = await import("../../packages/core/src/secrets");
  const { createHmac } = await import("node:crypto");
  const owner = fixture.members[0], store = owner.store;
  const theatre = (await db.pool.query("select theatre_id from stores where id=$1", [store])).rows[0].theatre_id;
  const saved = (await db.pool.query("select key_secret,webhook_secret from theatre_gateways where theatre_id=$1", [theatre])).rows[0];
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  let created: Record<string, unknown> = {};
  Object.assign(process.env, { APP_ENV: "staging", PAYMENTS_MODE: "razorpay-test", CINEZO_SECRETS_KEY: randomBytes(32).toString("base64") });
  await db.pool.query("update theatre_gateways set key_secret=$2, webhook_secret=$3 where theatre_id=$1", [theatre, seal("qr-key-secret"), seal("qr-webhook-secret")]);
  globalThis.fetch = async (url, options) => {
    const path = String(url).replace("https://api.razorpay.com/v1", "");
    calls.push(`${options?.method ?? "GET"} ${path}`);
    assert.equal((options?.headers as Record<string, string> | undefined)?.Authorization, "Basic " + Buffer.from("rzp_test_fixture1:qr-key-secret").toString("base64"));
    if (path === "/payments/qr_codes" && options?.method === "POST") {
      created = JSON.parse(String(options.body));
      return Response.json({ id: "qr_test_1", image_url: "https://rzp.io/qr_test_1.png", payment_amount: created.payment_amount });
    }
    if (path === "/payments/qr_codes/qr_test_1/payments")
      return Response.json({ items: [{ id: "pay_qr_1", status: "captured", amount: created.payment_amount, currency: "INR" }] });
    throw Error("Unexpected provider request " + path);
  };
  try {
    const sale = await pos.posSale(store, owner.user, { items: [{ id: fixture.stores[0].item, qty: 2 }], payment: "upi", kitchen: false }, key());
    assert.deepEqual([sale.state, sale.image_url], ["PENDING_PAYMENT", "https://rzp.io/qr_test_1.png"]);
    assert.deepEqual([created.type, created.usage, created.fixed_amount, created.payment_amount], ["upi_qr", "single_use", true, sale.total]);
    // Razorpay's webhook for the paid QR completes the sale; replays and polls don't double-record it.
    const raw = Buffer.from(JSON.stringify({ event: "qr_code.credited", payload: { qr_code: { entity: { id: "qr_test_1" } }, payment: { entity: { id: "pay_qr_1" } } } }));
    await gate.enqueueWebhook(theatre, raw, "evt-qr-1", createHmac("sha256", "qr-webhook-secret").update(raw).digest("hex"));
    while (await gate.processWebhook()) {}
    const done = await pos.pollSale(store, sale.id);
    assert.deepEqual([done.state, done.payment], ["COLLECTED", "upi_qr"]);
    assert.equal((await db.pool.query("select count(*)::int n from payments where order_id=$1", [sale.id])).rows[0].n, 1);
    assert.ok(calls.includes("POST /payments/qr_codes"));
  } finally {
    Object.assign(process.env, { APP_ENV: "local", PAYMENTS_MODE: "fixture" });
    delete process.env.CINEZO_SECRETS_KEY;
    globalThis.fetch = realFetch;
    await db.pool.query("update theatre_gateways set key_secret=$2, webhook_secret=$3 where theatre_id=$1", [theatre, saved.key_secret, saved.webhook_secret]);
  }
});

test("inventory: every stock change is in the ledger, deliveries average cost, wastage and counts adjust stock, kitchen sees no costs", async () => {
  const inv = await import("../../packages/core/src/inventory");
  const owner = fixture.members[0], store = owner.store;
  const kitchenMember = fixture.members.find((m) => m.store === store && m.role === "kitchen")!;
  const item = (await db.pool.query("insert into items(store_id,name,price,stock,category) values($1,'Nachos tub',25000,10,'Snacks') returning id", [store])).rows[0].id;
  await db.pool.query("insert into stock_movements(item_id,store_id,kind,change,balance,reason) values($1,$2,'opening',10,10,'Opening stock')", [item, store]);
  const row = async () => (await db.pool.query("select stock,unit_cost from items where id=$1", [item])).rows[0];
  // Ledger balances always chain: each entry's balance = previous balance + change.
  const chains = async () => {
    const moves = (await db.pool.query("select change,balance from stock_movements where item_id=$1 order by id", [item])).rows;
    for (const [i, m] of moves.entries()) assert.equal(m.balance, (i ? moves[i - 1].balance : 0) + m.change);
    return moves;
  };

  // A sale and its cancellation are both recorded against the order.
  const o = await core.checkout({ store, seatTag: fixture.tag, method: "seat", items: [{ id: item, qty: 2 }] }, key());
  await db.pool.query("update orders set expires=now()-interval '1 minute' where id=$1", [o.id]);
  while (await core.expireOne()) {}
  const kinds = (await db.pool.query("select kind,change,order_id from stock_movements where item_id=$1 order by id", [item])).rows;
  assert.deepEqual(kinds.map((k) => [k.kind, k.change]), [["opening", 10], ["sale", -2], ["cancel", 2]]);
  assert.ok(kinds.slice(1).every((k) => k.order_id === o.id));

  // Deliveries: first costed delivery sets the cost, the next averages it with stock on hand.
  await inv.receiveDelivery(store, owner.user, { supplier: "Metro", lines: [{ item, qty: 10, unitCost: 8000 }] });
  assert.deepEqual(await row(), { stock: 20, unit_cost: 8000 });
  await inv.receiveDelivery(store, owner.user, { supplier: "Metro", invoice: "INV-9", lines: [{ item, qty: 20, unitCost: 11000 }] });
  assert.deepEqual(await row(), { stock: 40, unit_cost: 9500 }); // (20×80 + 20×110) / 40
  await assert.rejects(inv.receiveDelivery(store, owner.user, { supplier: "X", lines: [{ item, qty: 1 }, { item, qty: 1 }] }), /only once/);
  await assert.rejects(inv.receiveDelivery(store, owner.user, { supplier: "X", lines: [{ item: fixture.stores[1].item, qty: 1 }] }), /unavailable/);

  // Wastage comes off stock and can't take more than there is.
  await assert.rejects(inv.recordWastage(store, owner.user, [{ item, qty: 41, reason: "expired" }]), /Only 40/);
  const wasted = await inv.recordWastage(store, owner.user, [{ item, qty: 4, reason: "spilled", note: "Tray dropped" }]);
  assert.equal(wasted.value, 38000);
  // A count sets stock to what's on the shelf and records the difference.
  const count = await inv.recordCount(store, owner.user, [{ item, counted: 33 }], "Spot check");
  assert.deepEqual([count.variance_units, count.variance_value, (await row()).stock], [-3, -28500, 33]);
  assert.equal((await chains()).at(-1)?.balance, 33);

  // Overview: costs for managers only; kitchen staff get quantities.
  const managerView = await inv.inventoryOverview(store, true);
  const mine = managerView.items.find((i) => i.id === item)!;
  assert.deepEqual([mine.stock, "value" in mine ? mine.value : undefined, mine.wasted_30d], [33, 33 * 9500, 4]);
  const login = await fetch(origin + "/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: kitchenMember.email, password: fixture.pass }) });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const kitchenView = await (await fetch(origin + `/stores/${store}/inventory`, { headers: { cookie } })).json();
  assert.equal(kitchenView.costs, false);
  assert.ok(!JSON.stringify(kitchenView).includes("unit_cost") && kitchenView.summary.stock_value === undefined);
  assert.equal((await fetch(origin + `/stores/${store}/inventory/items/${item}`, { method: "PATCH", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ low_stock: 5 }) })).status, 403);
});

test("theatre sales report: every breakdown adds up to the totals, compares with the previous period, admin only", async () => {
  const reports = await import("../../apps/api/src/theatreReports");
  const theatre = (await db.pool.query("select theatre_id from stores where id=$1", [fixture.stores[0].store])).rows[0].theatre_id;
  const r = await reports.getTheatreSalesReport(theatre, { days: "7" });
  const today = (await db.pool.query("select (now() at time zone 'Asia/Kolkata')::date::text as d")).rows[0].d;
  assert.equal(r.to, today);
  // Seven days, and the comparison is the seven days before.
  const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000 + 1;
  assert.deepEqual([days(r.from, r.to), days(r.previous.from, r.previous.to), days(r.previous.to, r.from)], [7, 7, 2]);
  // Independent count of paid orders and refunds for the same range.
  const truth = (
    await db.pool.query(
      `select count(*)::int as orders, coalesce(sum(o.total),0)::int as gross,
         coalesce((select sum(m.amount) from movements m join orders x on x.id=m.order_id join payments px on px.order_id=x.id and px.main
           where x.theatre_id=$1 and m.kind='refund' and m.status<>'cancelled' and (x.created at time zone 'Asia/Kolkata')::date between $2 and $3),0)::int as refunds
       from orders o join payments p on p.order_id=o.id and p.main where o.theatre_id=$1 and (o.created at time zone 'Asia/Kolkata')::date between $2 and $3`,
      [theatre, r.from, r.to],
    )
  ).rows[0];
  assert.ok(truth.orders > 0, "earlier tests created paid orders");
  assert.deepEqual([r.current.orders, r.current.gross, r.current.refunds], [truth.orders, truth.gross, truth.refunds]);
  const sum = <T,>(rows: T[], pick: (x: T) => number) => rows.reduce((n, x) => n + pick(x), 0);
  for (const split of [r.channels, r.payments]) {
    assert.equal(sum(split, (x) => x.orders), r.current.orders);
    assert.equal(sum(split, (x) => x.gross), r.current.gross);
  }
  assert.equal(sum(r.stores, (s) => s.gross), r.current.gross);
  assert.equal(sum(r.stores, (s) => s.refunds), r.current.refunds);
  assert.equal(sum(r.daily, (d) => d.orders), r.current.orders);
  assert.equal(sum(r.heatmap, (h) => h.orders), r.current.orders);
  assert.equal(sum(r.hourly, (h) => h.gross), r.current.gross);
  assert.ok(r.payments.some((x) => x.key === "cash") && r.channels.some((x) => x.key === "counter"), "POS sales are included");

  const y = await reports.getTheatreSalesReport(theatre, { yesterday: "1" });
  assert.equal(y.from, y.to);
  assert.equal(days(y.to, today), 2);
  await assert.rejects(reports.getTheatreSalesReport(theatre, { from: "2026-02-10", to: "2026-01-01" }), /at most 366 days/);

  // Only the theatre's own admin can read it.
  const adminId = (await db.pool.query("insert into staff(email,password_hash) select 'report-admin@fixture.invalid',password_hash from staff where id=$1 returning id", [fixture.members[0].user])).rows[0].id;
  await db.pool.query("insert into theatre_members(staff_id,theatre_id,role) values($1,$2,'admin')", [adminId, theatre]);
  const login = async (email: string) => {
    const res = await fetch(origin + "/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: fixture.pass }) });
    return res.headers.getSetCookie()[0].split(";")[0];
  };
  const admin = await login("report-admin@fixture.invalid"), manager = await login(fixture.members[0].email);
  assert.equal((await fetch(`${origin}/theatres/${theatre}/reports/sales?days=7`, { headers: { cookie: manager } })).status, 403);
  const csv = await fetch(`${origin}/theatres/${theatre}/reports/sales.csv?days=7`, { headers: { cookie: admin } });
  assert.equal(csv.status, 200);
  const lines = (await csv.text()).split("\r\n");
  assert.equal(lines[0], "day,store,orders,paid_paise,discount_paise,refunded_paise,seat_orders,pickup_orders,counter_orders,online_paise,upi_qr_paise,cash_paise");
  assert.equal(lines.slice(1).reduce((n, l) => n + Number(JSON.parse(`[${l}]`)[2]), 0), r.current.orders);
});

test("invites: one-time links create accounts or add roles, can't be reused, replaced or expired, and only theatre admins issue them", async () => {
  const inv = await import("../../packages/core/src/invites");
  const store = fixture.stores[0].store, actor = fixture.members[0].user;
  const theatre = (await db.pool.query("select theatre_id from stores where id=$1", [store])).rows[0].theatre_id;
  const issue = (email: string, role: import("../../packages/core/src/invites").InviteRole, onStore: string | null = null) =>
    db.transaction((c) => inv.createInvite(c, { email, role, theatre, store: onStore, actor }));

  // New runner: the link creates the account and the theatre-wide runner role.
  const first = await issue("New.Runner@Example.com", "theatre_runner");
  const details = await inv.inviteDetails(first.token);
  assert.deepEqual([details.email, details.role_name, details.existing_account, details.enrol], ["new.runner@example.com", "Runner", false, null]);
  await assert.rejects(inv.acceptInvite({ token: first.token, password: "short" }), /at least 12/);
  await inv.acceptInvite({ token: first.token, password: "runner-password-123" });
  const runner = (await db.pool.query("select s.id,tm.role from staff s join theatre_members tm on tm.staff_id=s.id where s.email='new.runner@example.com'")).rows[0];
  assert.equal(runner.role, "runner");
  await assert.rejects(inv.acceptInvite({ token: first.token, password: "runner-password-123" }), /already been used/);
  await assert.rejects(inv.inviteDetails("ab".repeat(32)), /isn't valid/);

  // Inviting again replaces the old link; expired links are refused.
  const old = await issue("kitchen.person@example.com", "kitchen", store);
  const fresh = await issue("kitchen.person@example.com", "kitchen", store);
  await assert.rejects(inv.inviteDetails(old.token), /replaced or cancelled/);
  await db.pool.query("update staff_invites set expires=now()-interval '1 minute' where id=$1", [fresh.id]);
  await assert.rejects(inv.acceptInvite({ token: fresh.token, password: "kitchen-password-123" }), /expired/);

  // An existing account adds a role only with its own password.
  const extra = await issue("new.runner@example.com", "kitchen", store);
  assert.equal((await inv.inviteDetails(extra.token)).existing_account, true);
  await assert.rejects(inv.acceptInvite({ token: extra.token, password: "wrong-password-123" }), /doesn't match/);
  await inv.acceptInvite({ token: extra.token, password: "runner-password-123" });
  assert.equal((await db.pool.query("select role from memberships where staff_id=$1 and store_id=$2", [runner.id, store])).rows[0].role, "kitchen");

  // A manager invite makes the person the store's owner; cancelled invites stop working.
  const manager = await issue("store.manager@example.com", "manager", store);
  await inv.acceptInvite({ token: manager.token, password: "manager-password-123" });
  assert.equal((await db.pool.query("select m.role from memberships m join staff s on s.id=m.staff_id where s.email='store.manager@example.com'")).rows[0].role, "owner");
  const cancelled = await issue("gone@example.com", "theatre_runner");
  await inv.revokeInvite(theatre, cancelled.id, actor);
  await assert.rejects(inv.acceptInvite({ token: cancelled.token, password: "gone-password-1234" }), /replaced or cancelled/);
  assert.deepEqual((await inv.theatreInvites(theatre)).filter((i) => i.email === "gone@example.com").map((i) => i.status), ["cancelled"]);

  // Over HTTP: store managers can't issue theatre invites; the join page reads an invite without signing in.
  const login = await fetch(origin + "/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: fixture.members[0].email, password: fixture.pass }) });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  assert.equal((await fetch(`${origin}/theatres/${theatre}/invites`, { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ email: "x@example.com", role: "runner" }) })).status, 403);
  const pendingLink = await issue("reader@example.com", "theatre_runner");
  const read = await fetch(`${origin}/invites/${pendingLink.token}`);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).theatre, "Cinezo preview");
});

test("staging: a manager invite requires enrolling an authenticator, and that manager then signs in only with a code", async () => {
  const inv = await import("../../packages/core/src/invites");
  const { createHmac } = await import("node:crypto");
  const store = fixture.stores[1].store;
  const theatre = (await db.pool.query("select theatre_id from stores where id=$1", [store])).rows[0].theatre_id;
  // RFC 6238 code for a base32 secret, as an authenticator app would show it.
  const totp = (base32: string) => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const bits = [...base32].map((ch) => alphabet.indexOf(ch).toString(2).padStart(5, "0")).join("");
    const seed = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const digest = createHmac("sha1", seed).update(counter).digest(), offset = digest.at(-1)! & 15;
    return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, "0");
  };
  Object.assign(process.env, { APP_ENV: "staging", PAYMENTS_MODE: "razorpay-test", MFA_ENCRYPTION_KEY: randomBytes(32).toString("hex") });
  try {
    const invite = await db.transaction((c) => inv.createInvite(c, { email: "secure.manager@example.com", role: "manager", theatre, store, actor: null }));
    const details = await inv.inviteDetails(invite.token);
    assert.ok(details.enrol && details.enrol.uri.startsWith("otpauth://totp/Cinezo%3Asecure.manager%40example.com?issuer=Cinezo&secret="));
    await assert.rejects(inv.acceptInvite({ token: invite.token, password: "manager-password-123" }), /didn't match/);
    await assert.rejects(inv.acceptInvite({ token: invite.token, password: "manager-password-123", code: "000000" }), /didn't match/);
    await inv.acceptInvite({ token: invite.token, password: "manager-password-123", code: totp(details.enrol.secret) });
    assert.ok((await db.pool.query("select totp_secret from staff where email='secure.manager@example.com'")).rows[0].totp_secret);
    // Sign-in: password alone is refused; password plus a fresh code works (a used step can't be replayed).
    const signIn = (code?: string) => fetch(origin + "/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "secure.manager@example.com", password: "manager-password-123", code }) });
    assert.equal((await signIn()).status, 401);
    await new Promise((r) => setTimeout(r, 30000 - (Date.now() % 30000) + 50)); // next 30-second step
    assert.equal((await signIn(totp(details.enrol.secret))).status, 200);
  } finally {
    Object.assign(process.env, { APP_ENV: "local", PAYMENTS_MODE: "fixture" });
    delete process.env.MFA_ENCRYPTION_KEY;
  }
});

/* ── One cart for the whole theatre ───────────────────────────── */
async function cartSetup() {
  const [popcorn, coffee] = fixture.stores;
  const owners = fixture.members.filter((m) => m.role === "owner");
  const theatre = (await db.pool.query("select theatre_id from stores where id=$1", [popcorn.store])).rows[0].theatre_id as string;
  const option = async (item: string, kind: string, name: string, delta: number) =>
    (
      await db.pool.query(
        "insert into item_options(item_id,kind,name,price_delta,position) values($1,$2,$3,$4,(select count(*) from item_options where item_id=$1)) on conflict(item_id,kind,name) do update set price_delta=excluded.price_delta returning id",
        [item, kind, name, delta],
      )
    ).rows[0].id as string;
  const regular = await option(popcorn.item, "size", "Regular", 0);
  const large = await option(popcorn.item, "size", "Large", 8000);
  const butter = await option(popcorn.item, "addon", "Butter", 3000);
  return { popcorn, coffee, owners, theatre, regular, large, butter };
}
const basketModule = () => import("../../packages/core/src/basket");

test("one cart across counters: one payment, an order per counter, options priced, interval hold and release", async () => {
  const basket = await basketModule();
  const { popcorn, coffee, owners, large, butter, regular } = await cartSetup();
  const input = {
    seatTag: fixture.tag,
    method: "seat" as const,
    deliverAt: "interval" as const,
    items: [
      { id: popcorn.item, qty: 2, options: [butter, large] },
      { id: popcorn.item, qty: 1 }, // no size chosen: the first size, Regular
      { id: coffee.item, qty: 1 },
    ],
  };
  // 2 × (200 + 80 + 30) + 200 + 200, in paise.
  const quote = await basket.quoteBasket(input);
  assert.deepEqual([quote.subtotal, quote.discount, quote.total], [102000, 0, 102000]);
  const k = key();
  const [a, b] = await Promise.all([basket.checkoutBasket(input, k), basket.checkoutBasket(input, k)]);
  assert.equal(a.id, b.id);
  await assert.rejects(basket.checkoutBasket({ ...input, method: "pickup" }, k), /Checkout details changed/);
  await assert.rejects(basket.checkoutBasket({ ...input, items: [{ id: popcorn.item, qty: 1, options: [regular, large] }] }, key()), /Pick one size/);

  const orders = (await db.pool.query("select id,code,store_id,total,state,deliver_at from orders where basket_id=$1 order by total desc", [a.id])).rows;
  assert.equal(orders.length, 2);
  assert.deepEqual(orders.map((o) => [o.store_id, o.total, o.deliver_at]), [[popcorn.store, 82000, "interval"], [coffee.store, 20000, "interval"]]);
  const lines = (await db.pool.query("select qty,price,options from order_lines where order_id=$1 order by price desc", [orders[0].id])).rows;
  assert.deepEqual(lines.map((l) => [l.qty, l.price, l.options.map((o: { name: string }) => o.name)]), [[2, 31000, ["Large", "Butter"]], [1, 20000, ["Regular"]]]);

  await assert.rejects(basket.captureBasket(a.id, "pay_cart_" + a.id, 101900, "INR"), /Capture mismatch/);
  await Promise.all([basket.captureBasket(a.id, "pay_cart_" + a.id, 102000, "INR"), basket.captureBasket(a.id, "pay_cart_" + a.id, 102000, "INR")]);
  const payments = (await db.pool.query("select provider_ref,gateway_ref,amount from payments where order_id=any($1::uuid[]) order by amount desc", [orders.map((o) => o.id)])).rows;
  assert.deepEqual(payments, [
    { provider_ref: `pay_cart_${a.id}:${orders[0].code}`, gateway_ref: "pay_cart_" + a.id, amount: 82000 },
    { provider_ref: `pay_cart_${a.id}:${orders[1].code}`, gateway_ref: "pay_cart_" + a.id, amount: 20000 },
  ]);
  const state = async (id: string) => (await db.pool.query("select state,version,accepted_deadline from orders where id=$1", [id])).rows[0];
  assert.equal((await state(orders[0].id)).state, "HELD");
  assert.equal((await state(orders[0].id)).accepted_deadline, null);

  // Kitchen staff can't start a held order; the interval starting on its screen releases it.
  const popcornOwner = owners.find((m) => m.store === popcorn.store)!.user;
  await assert.rejects(core.changeOrder(orders[0].id, popcorn.store, popcornOwner, { action: "accept", version: (await state(orders[0].id)).version }), /Action unavailable/);
  assert.deepEqual(await core.releaseInterval(popcorn.store, popcornOwner, "Screen 2"), { released: 0 });
  assert.deepEqual(await core.releaseInterval(popcorn.store, popcornOwner, "Screen 1"), { released: 1 });
  const released = await state(orders[0].id);
  assert.equal(released.state, "RECEIVED");
  assert.ok(released.accepted_deadline);
  await assert.rejects(core.releaseInterval(coffee.store, popcornOwner, "Screen 1"), /Store unavailable/);

  // The coffee counter rejects its part: only that part is refunded, against the cart's real payment.
  const coffeeOwner = owners.find((m) => m.store === coffee.store)!.user;
  await core.changeOrder(orders[1].id, coffee.store, coffeeOwner, { action: "reject", version: (await state(orders[1].id)).version });
  const refunds = (await db.pool.query("select payment_ref,amount from movements where order_id=$1", [orders[1].id])).rows;
  assert.deepEqual(refunds, [{ payment_ref: `pay_cart_${a.id}:${orders[1].code}`, amount: 20000 }]);
  assert.equal((await state(orders[0].id)).state, "RECEIVED");
});

test("cart offers: a theatre-wide offer covers the cart and counts once; a counter's offer only discounts that counter", async () => {
  const basket = await basketModule();
  const { popcorn, coffee, theatre, owners } = await cartSetup();
  await db.pool.query(
    `insert into promotions(theatre_id,store_id,name,code,kind,value,max_discount,min_order,starts,ends,usage_limit,active,created_by) values
      ($1,null,'Cart ten','CART10','percent',10,null,0,now()-interval '1 day',null,1,true,$3),
      ($1,$2,'Coffee fifty','COFFEE50','flat',5000,null,0,now()-interval '1 day',null,null,true,$3)`,
    [theatre, coffee.store, owners[0].user],
  );
  const items = [{ id: popcorn.item, qty: 1 }, { id: coffee.item, qty: 2 }];
  const seat = { seatTag: fixture.tag, method: "seat" as const, deliverAt: "now" as const };
  const first = await basket.checkoutBasket({ ...seat, items, promoCode: "CART10" }, key());
  const split = (await db.pool.query("select store_id,subtotal,discount,total,promotion_id is not null as offer from orders where basket_id=$1 order by subtotal", [first.id])).rows;
  // ₹600 cart, 10% = ₹60, split by value: ₹20 off the popcorn, ₹40 off the coffee.
  assert.deepEqual(split.map((o) => [o.subtotal, o.discount, o.total, o.offer]), [[20000, 2000, 18000, true], [40000, 4000, 36000, true]]);
  assert.equal((await db.pool.query("select discount from baskets where id=$1", [first.id])).rows[0].discount, 6000);
  // Two counter orders, one use: the limit of 1 is now reached.
  await assert.rejects(basket.checkoutBasket({ ...seat, items, promoCode: "CART10" }, key()), /fully used/);
  await assert.rejects(basket.quoteBasket({ seatTag: fixture.tag, items: [{ id: popcorn.item, qty: 1 }], promoCode: "COFFEE50" }), /different counter/);
  const quote = await basket.quoteBasket({ seatTag: fixture.tag, items, promoCode: "COFFEE50" });
  assert.deepEqual([quote.discount, quote.offer?.code], [5000, "COFFEE50"]);
  const second = await basket.checkoutBasket({ ...seat, items, promoCode: "COFFEE50", expectedTotal: quote.total }, key());
  const counterOnly = (await db.pool.query("select store_id,discount from orders where basket_id=$1 order by subtotal", [second.id])).rows;
  assert.deepEqual(counterOnly, [{ store_id: popcorn.store, discount: 0 }, { store_id: coffee.store, discount: 5000 }]);
  await db.pool.query("update promotions set active=false where theatre_id=$1 and code in ('CART10','COFFEE50')", [theatre]);
});

test("cart over HTTP: one menu for every counter, a private tracking cookie, and cancelling refunds every counter", async () => {
  const headers = { "Content-Type": "application/json" };
  const menu = (await (await fetch(origin + "/seat-menu?tag=" + fixture.tag)).json()) as {
    ordering: boolean; stores: { id: string; ready_minutes: number }[]; items: { id: string; options: { name: string }[] }[];
  };
  assert.equal(menu.ordering, true);
  assert.equal(menu.stores.length, 2);
  assert.ok(menu.stores.every((s) => s.ready_minutes >= 5));
  assert.deepEqual(menu.items.find((i) => i.id === fixture.stores[0].item)?.options.map((o) => o.name), ["Regular", "Large", "Butter"]);
  const cart = { seatTag: fixture.tag, method: "pickup", items: [{ id: fixture.stores[0].item, qty: 1 }, { id: fixture.stores[1].item, qty: 1 }] };
  const placed = await fetch(origin + "/baskets", { method: "POST", headers: { ...headers, "idempotency-key": key() }, body: JSON.stringify(cart) });
  assert.equal(placed.status, 201);
  const { id, collection } = (await placed.json()) as { id: string; collection: string };
  assert.match(collection, /^[a-f0-9]{8}$/);
  const cookie = placed.headers.getSetCookie()[0].split(";")[0];
  assert.ok(cookie.startsWith("track_b_" + id + "="));
  assert.equal((await fetch(origin + "/baskets/" + id)).status, 404);
  const paid = await fetch(origin + "/baskets/" + id + "/test-payment", { method: "POST", headers: { cookie } });
  const view = (await paid.json()) as { paid: boolean; total: number; orders: { state: string; store_id: string }[] };
  assert.equal(view.paid, true);
  assert.deepEqual(view.orders.map((o) => o.state), ["RECEIVED", "RECEIVED"]);
  // Both counters accept the same collection code.
  const pickupHashes = (await db.pool.query("select distinct collection_hash from orders where basket_id=$1", [id])).rows;
  assert.equal(pickupHashes.length, 1);
  const cancelled = (await (await fetch(origin + "/baskets/" + id + "/cancel", { method: "POST", headers: { cookie } })).json()) as { orders: { state: string; refunds: { amount: number }[] }[] };
  assert.deepEqual(cancelled.orders.map((o) => [o.state, o.refunds.reduce((n, r) => n + r.amount, 0)]), [["CANCELLED", 20000], ["CANCELLED", 20000]]);
  assert.equal((await fetch(origin + "/baskets/" + id + "/cancel", { method: "POST", headers: { cookie } })).status, 409);
});

test("cart on Razorpay: one provider order for the cart, verified once, and refunds go back to the real payment", async () => {
  const { createHmac } = await import("node:crypto");
  const gate = await import("../../packages/core/src/gateway");
  const basket = await basketModule();
  const { seal } = await import("../../packages/core/src/secrets");
  const placed = await basket.checkoutBasket(
    { seatTag: fixture.tag, method: "seat", deliverAt: "now", items: [{ id: fixture.stores[0].item, qty: 1 }, { id: fixture.stores[1].item, qty: 1 }] },
    key(),
  );
  const theatre = (await db.pool.query("select theatre_id from baskets where id=$1", [placed.id])).rows[0].theatre_id;
  const providerOrder = "order_cart_" + placed.id.slice(0, 8), payment = "pay_cart_live_" + placed.id.slice(0, 8), secret = "cart-signing-secret";
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  Object.assign(process.env, { APP_ENV: "staging", PAYMENTS_MODE: "razorpay-test", CINEZO_SECRETS_KEY: randomBytes(32).toString("base64") });
  await db.pool.query("update theatre_gateways set key_secret=$2, webhook_secret=$2 where theatre_id=$1", [theatre, seal(secret)]);
  globalThis.fetch = async (url, options) => {
    const path = String(url).replace("https://api.razorpay.com/v1", "");
    calls.push((options?.method ?? "GET") + " " + path);
    if (path === "/orders" && options?.method === "POST") return Response.json({ id: providerOrder, receipt: placed.id, amount: 40000, currency: "INR" });
    if (path === "/payments/" + payment) return Response.json({ id: payment, order_id: providerOrder, amount: 40000, currency: "INR", status: "captured", captured: true });
    if (path === "/payments/" + payment + "/refund") return Response.json({ id: "rfnd_cart_1" });
    if (path === "/refunds/rfnd_cart_1") return Response.json({ id: "rfnd_cart_1", payment_id: payment, amount: 20000, currency: "INR", status: "processed" });
    throw Error("Unexpected provider request " + path);
  };
  try {
    const checkout = await gate.basketCheckout(placed.id);
    assert.deepEqual(checkout, { key: "rzp_test_fixture1", order_id: providerOrder, amount: 40000, currency: "INR" });
    await assert.rejects(gate.verifyBasketCallback(placed.id, payment, "0".repeat(64)), /Invalid confirmation/);
    await gate.verifyBasketCallback(placed.id, payment, createHmac("sha256", secret).update(providerOrder + "|" + payment).digest("hex"));
    // The webhook for the same payment changes nothing.
    await gate.verifyPayment(providerOrder, payment, theatre);
    const orders = (await db.pool.query("select id,state,version,store_id from orders where basket_id=$1 order by store_id", [placed.id])).rows;
    assert.deepEqual(orders.map((o) => o.state), ["RECEIVED", "RECEIVED"]);
    assert.equal((await db.pool.query("select count(*)::int n from payments where gateway_ref=$1", [payment])).rows[0].n, 2);
    // One counter rejects its part; the refund is sent against the real Razorpay payment.
    const owner = fixture.members.find((m) => m.store === orders[0].store_id && m.role === "owner")!.user;
    await core.changeOrder(orders[0].id, orders[0].store_id, owner, { action: "reject", version: orders[0].version });
    while (await gate.submitMovement()) {}
    await db.pool.query("update movements set checked=now()-interval '2 minutes' where order_id=$1", [orders[0].id]);
    while (await gate.reconcileMovement()) {}
    assert.ok(calls.includes("POST /payments/" + payment + "/refund"));
    assert.deepEqual((await db.pool.query("select status,provider_ref from movements where order_id=$1", [orders[0].id])).rows, [{ status: "settled", provider_ref: "rfnd_cart_1" }]);
  } finally {
    Object.assign(process.env, { APP_ENV: "local", PAYMENTS_MODE: "fixture" });
    delete process.env.CINEZO_SECRETS_KEY;
    globalThis.fetch = realFetch;
    await db.pool.query("update theatre_gateways set key_secret=$2, webhook_secret=$3 where theatre_id=$1", [theatre, seal("fixture-key-secret"), seal("fixture-webhook-secret")]);
  }
});

test("printing on accept: the counter gets its own slip data, with options and the other counters, and nothing else", async () => {
  const basket = await basketModule();
  const { popcorn, coffee, large } = await cartSetup();
  const owner = fixture.members.find((m) => m.store === popcorn.store && m.role === "owner")!;
  const login = await fetch(origin + "/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: owner.email, password: fixture.pass }) });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const placed = await basket.checkoutBasket(
    { seatTag: fixture.tag, method: "seat", deliverAt: "interval", items: [{ id: popcorn.item, qty: 2, options: [large] }, { id: coffee.item, qty: 1 }] },
    key(),
  );
  const orders = (await db.pool.query("select id,store_id from orders where basket_id=$1", [placed.id])).rows;
  const mine = orders.find((o) => o.store_id === popcorn.store)!.id, theirs = orders.find((o) => o.store_id === coffee.store)!.id;
  const slip = (id: string, store = popcorn.store) => fetch(`${origin}/stores/${store}/orders/${id}/print`, { headers: { cookie } });
  assert.equal((await slip(mine)).status, 404); // not paid yet
  const { total } = (await db.pool.query("select total from baskets where id=$1", [placed.id])).rows[0];
  await basket.captureBasket(placed.id, "pay_print_" + placed.id, total, "INR");
  const data = (await (await slip(mine)).json()) as {
    code: string; deliver_at: string; seat: string; paid_by: string; paid_at: string; other_counters: string[]; items: { name: string; qty: number; price: number; options: { name: string }[] }[];
  };
  assert.deepEqual([data.deliver_at, data.seat, data.paid_by, data.other_counters], ["interval", "Screen 1 · F12", "razorpay", ["Coffee counter"]]);
  assert.ok(data.paid_at);
  assert.deepEqual(data.items.map((i) => [i.qty, i.price, i.options.map((o) => o.name)]), [[2, 28000, ["Large"]]]);
  // Another counter's order, even in the same cart, isn't this counter's to print.
  assert.equal((await slip(theirs)).status, 404);
  assert.equal((await slip(theirs, coffee.store)).status, 403);
});

test("the database stores ₹ and Indian-language menu text unchanged", async () => {
  assert.equal((await db.pool.query("show server_encoding")).rows[0].server_encoding, "UTF8");
  const name = "पॉपकॉर्न · பாப்கார்ன் · ₹10 combo";
  const row = (await db.pool.query("update items set description=$2 where id=$1 returning description", [fixture.stores[1].item, name])).rows[0];
  assert.equal(row.description, name);
});
