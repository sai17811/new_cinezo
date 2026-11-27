import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const source = (file) => readFileSync(new URL(file, root), "utf8");
const routeRegex = /\b(?:api|app)\.(get|post|put|patch|delete)\(\s*["']([^"']+)/g;

test("all baseline public API routes remain registered after extraction", () => {
  const actual = [...(["app.ts", "routes/reportRoutes.ts", "routes/sessionRoutes.ts", "routes/customerRoutes.ts", "routes/basketRoutes.ts", "routes/theatreRoutes.ts", "routes/posRoutes.ts", "routes/inventoryRoutes.ts"].map((name) => source(`apps/api/src/${name}`)).join("\n")).matchAll(routeRegex)]
    .map((match) => ({ method: match[1].toUpperCase(), path: match[2] }))
    .sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
  const expected = JSON.parse(source("tests/api-routes.manifest.json"));
  assert.deepEqual(actual, [...expected].sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method)));
});

test("store reports use a store-authorized route module", () => {
  const reports = source("apps/api/src/routes/reportRoutes.ts");
  assert.match(reports, /member\(req, \["owner"\]\)/);
  assert.match(source("apps/api/src/app.ts"), /registerReportRoutes\(api, member\)/);
});

test("privileged actions retain database-backed access checks", () => {
  const code = source("apps/api/src/security/accessControl.ts");
  for (const term of ["from sessions", "storeRoleQuery", "from theatre_members", "from platform_roles", "auth_attempts", "hash(cookie(req, \"pilot_session\"))"]) {
    assert.ok(code.includes(term.replaceAll('\\"','"')), `missing ${term}`);
  }
  // Store roles are read from the database: store memberships plus theatre-wide roles.
  const roles = source("packages/core/src/roles.ts");
  for (const term of ["from memberships", "from theatre_store_roles"]) assert.ok(roles.includes(term), `missing ${term}`);
});

test("API errors do not expose raw errors", () => {
  const code = source("apps/api/src/middleware/apiErrorHandler.ts");
  assert.match(code, /"Request failed"/);
  assert.doesNotMatch(code, /stack:\s*err\.stack/);
});


test("extracted routers are registered with the original request pipeline", () => {
  const app = source("apps/api/src/app.ts");
  const ordered = [
    "registerCustomerRoutes(api",
    "registerSessionRoutes(api",
    "registerTheatreRoutes(api",
    "api.use((_req, res)",
  ];
  let previous = -1;
  for (const marker of ordered) {
    const current = app.indexOf(marker);
    assert.ok(current > previous, `expected ${marker} after preceding routes`);
    previous = current;
  }
});

test("customer tracking, staff sessions and theatre payment settings preserve access controls", () => {
  const customer = source("apps/api/src/routes/customerRoutes.ts");
  const session = source("apps/api/src/routes/sessionRoutes.ts");
  const theatre = source("apps/api/src/routes/theatreRoutes.ts");
  assert.match(customer, /tracking_hash=\$2/);
  assert.match(customer, /idempotency-key/);
  assert.match(customer, /member\(req, staffRoles\)/);
  assert.match(session, /last_totp_step/);
  assert.match(session, /sameSite: "strict"/);
  // Only a theatre's own admin can read or change its payment account and refunds.
  for (const route of ["/payments", "/refunds"])
    assert.match(theatre, new RegExp(`"/theatres/:theatre${route}[^"]*", async \\(req, res\\) => \\{\\n    const \\{ (user, )?theatre \\} = await theatreAdmin\\(req\\)`));
});

test("theatre payment secrets are sealed and never selected for clients", () => {
  const gateway = source("packages/core/src/gateway.ts");
  assert.match(gateway, /seal\(keySecret\), seal\(webhookSecret\)/);
  assert.doesNotMatch(gateway, /select key_id,mode,verified_at,updated,last_webhook[^"]*key_secret/);
  assert.doesNotMatch(source("apps/api/src/routes/theatreRoutes.ts"), /key_secret from|webhook_secret from/);
});

test("counter sales are limited to store sellers and keep an idempotency key", () => {
  const pos = source("apps/api/src/routes/posRoutes.ts");
  assert.ok(pos.includes('const sellers = ["owner", "kitchen"];'), "runners must not sell");
  // Every POS route checks store membership first, scoped by the :store route param.
  const routes = pos.split("  api.").slice(1);
  assert.ok(routes.length >= 9);
  for (const route of routes) {
    assert.ok(route.startsWith('get("/stores/:store/') || route.startsWith('post("/stores/:store/'), route.slice(0, 60));
    assert.ok(route.includes("await member(req, sellers)"), route.slice(0, 60));
  }
  assert.ok(pos.includes('req.get("idempotency-key")'));
});

test("inventory routes check store membership and keep costs to managers", () => {
  const inv = source("apps/api/src/routes/inventoryRoutes.ts");
  const routes = inv.split("  api.").slice(1);
  assert.ok(routes.length >= 7);
  for (const route of routes) {
    assert.ok(["get", "post", "patch"].some((verb) => route.startsWith(`${verb}("/stores/:store/inventory`)), route.slice(0, 60));
    assert.ok(route.includes("await member(req, staff)") || route.includes('await member(req, ["owner"])'), route.slice(0, 60));
  }
  // Every read passes "is this a manager" through to decide whether costs are included.
  for (const read of routes.filter((r) => r.startsWith("get("))) assert.ok(read.includes('role === "owner"'), read.slice(0, 60));
});
