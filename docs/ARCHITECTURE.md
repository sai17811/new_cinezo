# Cinezo · Production architecture
Revision 2 · 20 November 2026 · Implementation contract for the first theatre pilot

## 1. Product decisions

A customer scans a seat, orders from one store and pays once. The seller prepares the order. The customer receives it at the seat or collects it at a counter. Cinezo accounts for the sale and the payment provider settles the store's share to its verified linked account.

| Decision | Pilot contract |
|---|---|
| Seller | A theatre contains stores (called stalls in the prototype plan). Each order has exactly one store, theatre, payee and currency. One legal payee can operate multiple stores. Reject mixed-store carts before creating a payment. |
| Fulfilment | Each store enables seat delivery, counter pickup, or both. For seat delivery it can use staff, assigned runners or optional runner self-claim. Snapshot the customer's choice. |
| Commercial terms | Configure and version each store's fee model, gateway-charge bearer, tax/rounding rules, release policy, refund allocation and recovery terms. Finance confirms these before paid onboarding. No assumed rate or guaranteed payout date. Subscription invoicing, if selected, is separate from an order deduction unless explicitly agreed. |
| Payments | Razorpay Checkout and Orders for collection, Route linked accounts for store transfers, provider reports for bank settlement matching. Confirm provider activation, capabilities and contract for the pilot payee. Keep all real money operations disabled until approved. |
| Surfaces | Customer, owner, kitchen, runner, platform admin (including support and finance permissions). English first. Preserve existing customer and owner design and animations. Add the approved controls using the same styles. |
| Later | Multi-store baskets, NFC hardware, loyalty, row batching and optional notification channels. None is required for the pilot journey. |

## 2. Evidence and migration risks

Baseline reviewed from cinezo-main.zip. The seven existing Node tests passed with local fixtures and a mocked Razorpay provider. The baseline covers selected seat, checkout, owner and order rules. Production hosting, real credentials, bank settlements and provider approvals were not tested.

| Source | Observed risk | Required control |
|---|---|---|
| package.json and server.js startup | Embedded test credential pair and production demo fallback | Rotate the exposed pair outside the repository. Validate environment at startup. Local simulated payments must be explicitly selected. |
| public/app.js and public/sw.js | Local success fallback and stale cached checkout shell | Honest pending/unavailable states, versioned assets, network-only private responses, migration test for returning devices. |
| server.js order ID, reads, events and issue reporting | Short ID serves as identifier and access credential. Insert-or-replace can overwrite an order on collision. | Insert-only UUID, separate display code, secret tracking grant, scoped sessions and event replay. |
| server.js payment callbacks and housekeeping | Failed attempt cancels order. Pending record is deleted after an hour. Concurrent callbacks can overwrite a newer state. | Persist attempts, expire reservations separately, reconcile late capture, use conditional writes. |
| server.js checkout and stock | In-memory idempotency, global stock toggle and whole-rupee rounding | Durable request identity, explicit per-store availability, reserved capacity, integer paise. |
| server.js owner and cancellation | Shared PIN, bearer in event URL, cancellation without movement of funds | Individual revocable sessions, store memberships, separate refund execution and recovery. |
| Existing payment integration | Server prices the cart and checks provider receipt, amount and paid status | Retain these checks. Bind capture to the provider payment, order, currency, merchant context and environment. |

## 3. Deployment and repository

Use an npm workspaces monorepo with strict TypeScript. Deploy a Vite-built static web app, an Express API and a separate worker. PostgreSQL owns business records and transactions. Redis supports BullMQ, throttling and realtime fanout. A queue loss must be recoverable by scanning durable work. Use React Router and TanStack Query. Lazy-load by role. Keep the cart local until checkout. Refresh committed order data on reconnect.

~~~text
apps/
  web/
    public/images/                        Existing brand and menu assets
    src/app/                              Router, providers, session bootstrap
    src/features/customer/                Seat menu, cart, checkout, tracking
    src/features/owner/                   Orders, menu, team, fulfilment, settlements
    src/features/kitchen/                 Kitchen queue and item availability
    src/features/runner/                  Assignment, pickup, delivery, issue
    src/features/admin/                   Onboarding, support, finance exceptions
    src/shared/{api,realtime,ui}/          Contracts, reconnect handling, components
    src/styles/theme.css                  Extracted customer and owner theme
  api/src/{app.ts,server.ts,middleware/,routes/}
  worker/src/{main.ts,jobs/}              Reconcile, transfer, refund, outbox, SLA
packages/
  contracts/                              Zod request, response and event schemas
  core/src/{stores,orders,payments,fulfilment,ledger,refunds,settlements}/
  core/src/integrations/razorpay/          Server-only provider adapter
  db/{migrations,src/repositories}/       Constraints, scoped queries, transactions
tests/{integration,e2e,visual,load}/
infra/compose.yaml                        Local PostgreSQL and Redis
docs/{ARCHITECTURE.md,KILO_PROMPT.md,BUILD_STATUS.md,runbooks/}
~~~

Use one origin for customer and staff web/API traffic. Route /api before the SPA fallback. Serve admin with a separate host-only session and its own API proxy. Keep legacy seat hashes, signed stickers and #owner working through the route migration. Browser bundles may import contracts, never server or database modules. Publish immutable hashed assets and revalidate HTML. A service-worker update must allow an existing checkout to recover.

## 4. Main journey and system boundaries

1. Resolve signed seat to theatre and active show/service window. Return eligible open stores. Confirm store, fulfilment method and pickup point or seat before payment.
2. Server checks menu version, item availability, quantity, store capacity and sales window. In one transaction reserve inventory/capacity, write order and price/fee snapshots, and persist checkout intent and its idempotency key. On price change request customer confirmation before charging.
3. Create provider order using the persisted correlation reference. Launch hosted checkout. Callback, signed webhook and recovery worker converge on a single confirmCapture service. A closed tab does not stop confirmation.
4. In one transaction bind the unique capture, post balanced ledger entries, consume a valid reservation, transition the order, append an order event and enqueue an outbox record. If fulfilment is no longer possible, commit the capture and a refund obligation instead. Publish only committed events.
5. Staff accept, prepare and deliver or hand over. Timed rejection, stock loss and an unanswered order have reason codes, customer-visible status and a refund path. The operator sees actionable exceptions.
6. Transfer eligible store balances. Match provider transfers to settlement lines and bank references. Report expected, transferred, settled, held and disputed amounts separately.

## 5. PostgreSQL contracts

| Tables | Keys, ownership and invariants |
|---|---|
| theatres, screens, seats, seat_tags, service_windows | Seat belongs to screen and theatre. Record signing-key ID, revocation and show cutoff. A static QR identifies the seat. It cannot establish physical presence. |
| stores, payees, linked_accounts, commercial_terms | Store belongs to theatre. Verified payee and effective-dated agreement required for checkout. Persist immutable agreement version and linked-account destination per obligation. Audit and hold affected releases on account changes. |
| users, memberships, invites, sessions, devices | Role and scope explicit. Store roles require store ID. Verify theatre/store relationship with composite references. Store-scoped invites expire, are single use, and cannot elevate the inviter's powers. |
| menu_items, menu_prices, inventory_reservations | Store + item constraints, explicit availability updates, expiry and atomic stock/capacity reservation. Snapshot item names, quantities, amounts, per-item taxes and rounding on the order. |
| orders, order_items, order_events | UUID primary key, unique display code in defined scope, hashed tracking grant, version, store/theatre, method, seat or pickup point, show and agreement version. Composite constraints reject a foreign store's item. |
| payment_attempts, refunds, disputes | Multiple attempts per local order, unique provider payment ID, unique provider refund ID. Cap cumulative refunds including reserved pending refunds at captured value. Route an extra successful capture to refund/review. |
| journal_entries, journal_lines | Immutable balanced postings per currency with unique source type/ID/action. Correct by compensating entry. Keep per-store subledger and separate provider clearing, merchant payable, fee and adjustment accounts. |
| transfers, transfer_allocations, settlements, settlement_lines, recoveries | Support many order allocations per transfer and many transfers per settlement. Stable local operation IDs, unique provider references, release eligibility, amounts, reason, settlement reference and dates. Lock eligible funds when allocating. |
| fulfilment_settings, assignments, handoffs, tickets | One active assignment per order, membership tied to the same store, versioned claim/reassignment, timestamps and reason. Single-use hashed counter code with bounded attempts. |
| idempotency_keys, webhook_events, outbox, audit_logs | Unique actor/store/operation/key and request hash. Unique provider/environment/event ID. Durable processing status, lease expiry and retries. Event IDs support ordered replay with permission checks. |

Use UTC timestamps and integer INR paise. Index store/status/time, service window, due work, unsettled allocations and per-order event cursor. Import legacy SQLite into a staging copy and reconcile counts and paid totals. Confirm actual production data before cutover. Never guess a legacy order's store or payee. Quarantine ambiguous records for review.

## 6. Independent state transitions

| Record | Allowed progression and recovery |
|---|---|
| Customer order | PENDING_PAYMENT → RECEIVED → PREPARING → READY. Seat delivery continues OUT_FOR_DELIVERY → DELIVERED. Pickup continues READY → COLLECTED. Unpaid expired checkout → EXPIRED. Eligible cancellation or rejected order → CANCELLED with reason. |
| Attempt | Created → authorized → captured, or failed. Failure belongs to one attempt. Preserve delayed and out-of-order events. A verified capture is never downgraded. |
| Refund | Requested → submitted → processed, failed or unknown. Unknown requires provider lookup before retry. Display partial and full refunds using amounts. |
| Store transfer | Eligible → reserved → submitted → confirmed, failed or unknown. Hold contested amounts. Separate bank settlement remains pending until matched. |
| Delivery assignment | Available → assigned → picked up → delivered. Release or reassign atomically. Failed handoff opens a ticket, keeps the order visible and records custody. |
| Dispute | Open → evidence/review → won or lost. Track provider deductions, reversal, recovery and resulting store balance independently of delivery. |

**Money example.** For a ₹200 captured order and an illustrative agreed ₹10 platform fee with no other deductions, debit provider clearing ₹200, credit merchant payable ₹190 and credit platform fee ₹10. A confirmed ₹190 transfer debits merchant payable and credits clearing. Settlement confirmation attaches the bank evidence once. Production postings also reflect the contracted fee bearer, taxes and provider adjustments.

**Refund and release race.** Lock the order's refundable and allocatable balances in the same transaction. Before transfer, cancel eligible allocations and reverse the relevant payable/fee components according to the saved agreement. After transfer, track the customer refund and store recovery independently. If funds or reversal are unavailable, keep an explicit outstanding recovery and notify finance. Never silently debit another store.

**Provider uncertainty.** Persist intent first. A timeout means unknown. Look up the original operation by supported provider reference or use provider-supported idempotency for that exact operation. If an outcome cannot be established, hold it for finance. Never submit a second transfer based solely on a timeout. Persist verified webhooks before acknowledging, replay on worker restart, and reconcile captures, refunds, transfers and settlement lines daily. Queue mismatches by age, amount and store with a named owner.

## 7. Dashboards, permissions and API boundaries

| Actor | Permitted scope and actions |
|---|---|
| Customer | Own tracking grant permits status, receipt, eligible cancellation and issue reporting. Use a separate counter code for collection. |
| Owner / delegated manager | Authorized stores only. Manage menu, staffing, fulfilment and operational board. Restrict statements, refunds and staff permissions explicitly. Owner invites or disables a runner for a selected store. |
| Kitchen / delivery staff | Store kitchen queue, accept/reject and availability. Staff with the delivery capability can take custody and mark handoff in staff-delivery mode. |
| Runner | See assigned deliveries. With self-claim enabled, see a minimal ready list for the selected store. Show seat instructions after claim. No finance, customer phone, pricing admin or other stores' queues. |
| Platform support / finance / admin | Support needs ticket-scoped access. Finance reviews payees, adjustments and settlement exceptions. Privileged actions require individual identity, MFA, reason and audit. |

All routes use /api/v1. Derive actor and authorized scope server-side. Apply identical rules to list, export, detail, command and realtime replay.

| Endpoint group | Rule |
|---|---|
| POST /orders, POST /orders/:id/verify, GET /orders/:id | One store per checkout, idempotency and signed tracking session. Verify provider capture using server-held order data. |
| POST /webhooks/razorpay | Raw-body signature, durable event deduplication, asynchronous processing. Distinct credentials per environment. |
| PATCH /stores/:id/fulfilment, POST /stores/:id/invites, DELETE /stores/:id/members/:memberId | Check store-management permission. Disabling a runner invalidates store access and exposes open assignments for reassignment. |
| POST /orders/:id/{accept,ready,claim,assign,pick-up,deliver,collect,report-issue} | Explicit actor, mode, expected version and legal transition. Concurrent claims produce one winner and a conflict response for the other device. |
| POST /orders/:id/refunds, GET /stores/:id/settlements | Reason, financial permission, amount bounds, immutable audit. Statement drilldown lists gross, fees, refunds, net, settlement reference and adjustments. |
| POST /realtime/ticket, GET /events | Short-lived single-use scoped ticket, no long-lived bearer in URL. On reconnect obtain a fresh ticket and replay authorized events. Fall back to scoped polling. |

Staff-delivery stores can operate with zero runners. With runners enabled, an owner may assign or allow self-claim. Check capability and assignment again at handoff. Staff may reassign an offline runner and record who holds prepared food. Pickup requires a single-use collection code. A settings change applies to future orders. Changing an accepted seat delivery to pickup requires the customer's explicit consent. A missing customer or wrong item opens a ticket for redelivery, partial refund or full refund.

## 8. Pending flows and forgotten implementation (Question 2)

Priority: **P0** = launch blocker · **P1** = first month live · **P2** = later. "Needs UI approval" marks items that add visible UI and must be agreed because of the no-theme-change rule.

### A. Payments and money

| ID | Pri | Item |
|---|---|---|
| A1 | P0 | **Refunds**: owner cancel/reject, SLA timeout, customer cancel, unfulfillable order → Razorpay Refunds API, `refunds` table, retry on failure, visible status. (Today cancelling a paid order does not refund.) |
| A2 | P0 | **Fix `payment.failed` handling**: it currently cancels the order, but Razorpay allows retries; a later success is then ignored and the customer is charged for nothing. |
| A3 | P0 | **Reconcile before expiry**: the hourly cleanup deletes pending orders without asking Razorpay. Replace with a job (every 2 min) that checks pending orders older than 5 min with Razorpay, confirms or expires. |
| A4 | P0 | Webhook event store with dedupe on event id; handle `payment.captured`, `order.paid`, `payment.failed`, `refund.processed`, `refund.failed`; persist verified event before acknowledgement and process asynchronously. |
| A5 | P0 | "Money taken, no order" detector → alert + auto-refund after N minutes. |
| A6 | P0 | Daily reconciliation of captures, refunds, disputes, fees, transfers, reversals and bank settlement lines. Store statements and finance exception queue. |
| A7 | P0 | GST invoice/receipt (GSTIN, FSSAI number, tax lines, order code) as a link/PDF. Confirm exact tax treatment with your CA. |
| A8 | P0 | Snapshot approved per-item tax and rounding rules in integer paise. |
| A9 | P2 | Coupons, loyalty, tips. |

### B. Orders and operations

| ID | Pri | Item |
|---|---|---|
| B1 | P0 | State machine with validated transitions, optimistic concurrency, `order_events` history (section 6). |
| B2 | P0 | **Accept-SLA timer**: if a stall doesn't accept within X minutes → alert, then auto-cancel + refund. |
| B3 | P0 | Kitchen reject with reason → refund → customer told why. |
| B4 | P0 | Customer self-cancel before PREPARING, with auto-refund. |
| B5 | P0 | Short human order code (e.g. `A-482`) shown to customer and staff; **unguessable** tracking token separate from it (today IDs are 3 random bytes and publicly readable). |
| B6 | P0 | "Not received / wrong item" → ticket → support decision (redeliver / refund). |
| B7 | P0 | Enforce service windows and show cutoff. Late capture after cutoff enters refund review or automatic refund under the agreed policy. |
| B8 | P0 | Enforce store capacity and pause controls before checkout. |
| B9 | P0 | Per-store menu and availability. Optional modifiers can follow the pilot. |
| B10 | P1 | Seat change before dispatch (re-scan updates seat; runner is notified). |
| B11 | P2 | Multi-store carts deferred. Reject mixed baskets in v1. |
| B12 | P1 | Print KOT/receipt (print stylesheet; ESC/POS bridge optional). |
| B13 | P0 | Store-controlled staff delivery, optional runner assignment or claim, and code-verified counter collection. See section 7. |
| B14 | P2 | Batch delivery by row. |
| B15 | P0 | **SSE reconnect replay** (`Last-Event-ID`) + polling fallback. |

### C. Customer experience

| ID | Pri | Item |
|---|---|---|
| C1 | P0 | Persistent tracking link that survives refresh/close (token-based). |
| C2 | P0 | Legal pages: Terms, Privacy (DPDP Act 2023 notice and consent), Refund & Cancellation, Contact. Razorpay requires these for live activation. |
| C3 | P0 | **Honest failure UX**: remove the silent `local=true` demo fallback in `app.js`; show an unavailable/retry state; offline banner; retries use the same idempotency key. |
| C4 | P1 | Notifications beyond the open page: SMS (needs TRAI DLT registration), WhatsApp Business (paid templates), or web push (iOS only for installed PWAs). Decide one. |
| C5 | P1 | Languages: English (unchanged default) + Telugu + Hindi via an i18n layer. Needs UI approval for the language switch. |
| C6 | P1 | Post-delivery rating/feedback. Needs UI approval. |
| C7 | P1 | PWA basics: manifest, **versioned service worker** (today `cinezo-v1` never changes, so users keep the old app after a deploy). No install prompt. |
| C8 | P2 | Order history via phone OTP, reorder. |
| C9 | P1 | Accessibility pass (labels, focus, ARIA) without visual change. |
| C10 | P1 | Veg/non-veg and allergen markers. Needs UI approval. |

### D. Staff and admin

| ID | Pri | Item |
|---|---|---|
| D1 | P0 | Staff accounts, roles, invites, password reset, TOTP 2FA for owner/admin, session list/revoke. Replaces the single PIN. |
| D2 | P0 | Append-only audit log (refunds, cancels, price/menu changes, logins, role changes). |
| D3 | P0 | Menu management (CRUD, categories, images to R2, availability, price history). Menu is hard-coded today. |
| D4 | P1 | Reports: sales, tax, items, hourly, cancellations/refunds, SLA, staff; CSV export; day-close report. |
| D5 | P1 | Theatre/screen/seat-map management; printable QR (and later NFC) sheets. |
| D6 | P0 | Platform admin: theatre onboarding, feature flags, health, user management. |
| D7 | P1 | Support console: order lookup, refund, resend receipt, block abusive phone/IP. |
| D8 | P0 | Versioned commercial terms, linked accounts, payables, transfers, reversals, disputes, reconciled settlements. Subscription invoicing can follow if selected. |

### E. Platform and reliability

| ID | Pri | Item |
|---|---|---|
| E1 | P0 | Postgres + migrations + tenant isolation + repository layer. |
| E2 | P0 | Fail-fast env validation; separate local/staging/prod config; no secrets in repo; **rotate the Razorpay test keys currently in `package.json`**. |
| E3 | P0 | Structured logging with request IDs (fix the `LOG_LEVEL=debug` bug; add access logs). |
| E4 | P0 | Sentry on API, worker, and browser. |
| E5 | P0 | `/health/live`, `/health/ready`, graceful shutdown, zero-downtime deploys (drop the Render disk). |
| E6 | P0 | Off-site backups + automated restore drill. |
| E7 | P0 | Rate limits at Cloudflare and in-app (Redis); Turnstile on order creation. |
| E8 | P0 | Queue/worker + transactional outbox. |
| E9 | P0 | Load test and chaos test (section 15). |
| E10 | P0 | Status page, runbooks, alert routing. |
| E11 | P0 | Kill switches and maintenance mode. |
| E12 | P1 | Data retention and DPDP export/delete. |
| E13 | P2 | Funnel analytics (scan → menu → cart → pay → delivered). |

---

## 9. Security architecture (Question 4)

### 9.1 Edge
Cloudflare proxy on, WAF managed rules, rate-limiting rules on `/api/v1/orders` and auth routes, Turnstile on order creation and login, "Always HTTPS", HSTS, TLS 1.2+, bot fight mode. Admin host behind **Cloudflare Access** (SSO/OTP) as a second gate. Origin accepts traffic only from Cloudflare where the host allows it.

### 9.2 Application
- **Headers:** Helmet; strict CSP **without `'unsafe-inline'` for scripts** (move the one-line theme script to a file or allow it by hash so there is no flash-of-theme change); `frame-ancestors 'none'`; COOP/CORP; `Referrer-Policy`; Permissions-Policy.
- **Validation:** Zod on every body/query/param; reject unknown keys; hard size limits; reject non-JSON content types.
- **CSRF:** SameSite=Lax cookies + Origin/Referer check on state-changing requests + per-session CSRF token for dashboards.
- **Output safety:** keep `esc()` for all customer-supplied text (name, note); never use `innerHTML` with unescaped data.
- **Uploads:** allow-list types, size caps, re-encode images, store on R2, never serve user SVG inline.

### 9.3 Authentication and sessions
- Staff: email/phone + password (argon2id), **TOTP 2FA mandatory for owner, admin, support**; invites expire; password reset with single-use token.
- Sessions server-side, stored hashed; cookie `__Host-` prefixed, `HttpOnly; Secure; SameSite=Lax`; idle + absolute timeout; list/revoke devices; revoke-all on password change.
- Kitchen/runner tablets: **registered devices** with long sessions + quick PIN to unlock, revocable by the owner.
- Login throttling per account **and** per IP with exponential backoff; alert on bursts; generic error messages.
- Customers stay anonymous; the order is controlled by a tracking token (stored hashed, ≥128 bits).

### 9.4 Authorization
- RBAC matrix (section 7); every route declares its required permission.
- **Tenant scoping enforced in the repository layer**, not in handlers. Test two stores inside the same theatre as well as separate theatres. Automated authorization tests: for each route, a user from theatre A must get 404/403 on theatre B's data.
- Public endpoints return minimal fields only (no customer name/note/phone).

### 9.5 Seat QR/NFC integrity
- Token = `kid · theatre · screen · row · seat · HMAC-SHA256` (≥ 96-bit signature; current 48-bit is too short for the long term).
- **Key versioning** (`kid`): rotate the signing key without invalidating printed stickers; old keys stay verify-only until retired. Per-theatre keys derived with HKDF from a master key.
- Revocation list per seat/tag; per-seat anomaly limits (e.g. max 2 open orders per seat, alert on bursts).
- QR images can be photographed and used remotely. Mitigations now: Turnstile, per-seat limits, show-time window; stronger proof later via NFC SDM (section 12).

### 9.6 Payments
Verify the webhook signature on the **raw body**; constant-time compares; dedupe on event id; always confirm amount, currency, receipt, and status server-to-server; refunds only from the server with RBAC; no card or UPI credentials ever touch your servers; demo mode **disabled** in production (startup refuses).

### 9.7 Data protection (DPDP)
- Collect the minimum: mobile number only because Razorpay needs it. Encrypt at rest (AES-256-GCM, app-level key) + a keyed hash for lookups. Mask in logs and UI (`98••••••21`).
- Consent text and a privacy notice at checkout; retention job deletes/anonymizes phone numbers after N days (config); export/delete on request.
- Backups encrypted; access to backups restricted and logged.

### 9.8 Secrets and supply chain
`.env` never committed; secrets in the host's env groups (optionally Doppler/Infisical); gitleaks pre-commit + CI; documented rotation runbook; `npm ci`, lockfile, Renovate/Dependabot, `npm audit` gate, CodeQL, container scan (Trivy); pinned Node.

### 9.9 Verification
OWASP ASVS Level 2 checklist, ZAP baseline scan on staging in CI, dependency and secret scans on every PR, a third-party penetration test before the first real-money launch, then yearly.

### 9.10 Threat model (summary)

| Threat | Control |
|---|---|
| Forged/guessed seat | Signed tokens, key versioning, revocation |
| Remote ordering with a photographed QR | Turnstile, per-seat limits, show window, NFC SDM later |
| Paid order lost / double charge | Idempotency keys, 3 confirmation paths, reconciliation, alerts |
| Fake "payment done" from client | Server-to-server confirmation only |
| Order data enumeration | Long tracking token, minimal public fields |
| Stolen owner credentials | Argon2id, TOTP, session revocation, Access on admin |
| XSS via customer text | Escaping, strict CSP, httpOnly cookies |
| Cross-theatre leakage | Tenant-scoped repositories + IDOR tests |
| DDoS / bot spam | Cloudflare WAF, rate limits, Turnstile |
| Leaked secrets | Scanning, rotation runbook, per-env keys |

---

## 10. Error handling and resilience

**Error model.** One `AppError` base class: `code` (stable string), `httpStatus`, `retryable`, `userMessage`, `details`. Subclasses: `ValidationError 400`, `AuthError 401`, `ForbiddenError 403`, `NotFoundError 404`, `ConflictError 409`, `RateLimitError 429`, `DependencyError 502/503`, `InternalError 500`.

**Response envelope (all APIs):**
```json
{ "error": { "code": "MENU_ITEM_SOLD_OUT", "message": "Coke is sold out.", "requestId": "01J…", "details": {} } }
```
No stack traces or SQL in responses.

**Server**
- Global error middleware + async handler wrapper; `unhandledRejection`/`uncaughtException` → log, Sentry, graceful exit (the platform restarts).
- Request ID via AsyncLocalStorage, returned as `X-Request-Id`, attached to logs, Sentry, and jobs.
- Every outbound call: timeout, bounded retries with jitter (idempotent calls only), **circuit breaker** around Razorpay.
- DB: transactions for multi-step writes; unique constraints as the last line of defense; statement timeout; pool limits.
- Jobs: retries with backoff, dead-letter queue, idempotent handlers; alert when DLQ > 0.
- Graceful shutdown: stop accepting, drain in-flight requests and SSE, close pools.
- Degraded modes: Razorpay down → "Payments temporarily unavailable" and ordering paused for new carts (never a fake success); Redis down → in-memory rate limit fallback and polling; kill switches and maintenance mode via feature flags.

**Frontend**
- Global error boundary and unhandled-rejection reporting to Sentry (browser).
- Offline/slow-network banner, retry with the **same idempotency key**, no duplicate orders on double-tap.
- Friendly, localized messages mapped from `error.code`; a "Contact support with code …" fallback that shows the request ID.

---

## 11. Observability: logging, metrics, tracing, alerts

### 11.1 Logging
pino JSON, one line per event. Required fields: `ts, level, msg, service, env, release, requestId, route, method, status, latencyMs, userId, role, theatreId, orderId`. Redact: authorization, cookies, passwords, tokens, signatures, full phone numbers. Log levels via `LOG_LEVEL` (debug works). Access logs always on at `info`. Hot retention 14–30 days; audit events live in the DB for ≥ 1 year.

### 11.2 Metrics (`/metrics`, token-protected)
- **HTTP:** requests, errors by route/status, latency histograms.
- **Business:** orders created/paid/delivered/cancelled/refunded per minute, revenue, cart-to-paid conversion, time to accept, prep time, delivery time, SLA breaches.
- **Payments:** Razorpay API latency/errors, webhook lag, webhook failures, reconciliation mismatches, refund failures.
- **Realtime:** SSE connections, reconnect rate, event lag.
- **Infra:** DB pool usage and slow queries, Redis memory, queue depth/failed/DLQ, event-loop lag, memory, CPU.

### 11.3 Dashboards (Grafana)
API health · Orders & revenue (live) · Payments & refunds · Kitchen SLA · Queue/worker · DB/Redis · Per-theatre view.

### 11.4 SLOs (starting targets)
Availability 99.9% during show hours · order creation p95 < 400 ms · payment confirmation < 5 s after capture · kitchen event delivery < 2 s · zero "paid but no order" older than 2 min.

### 11.5 Alerts
| Severity | Condition |
|---|---|
| Page now | Readiness failing 2 min · 5xx > 2% for 5 min · any "paid but no order" > 2 min · webhook failures ≥ 3 in 5 min · DB connections > 80% · backup missing > 26 h · DLQ > 0 · SSE connections drop to 0 in show hours · cert expiring < 14 days |
| Warn | p95 > 1 s · accept-SLA breach rate high · refund failures · Razorpay error rate up · disk/memory > 80% |

Routing: Telegram/Slack + email (+ phone call via Better Stack for page-now). Synthetic probe: every 5 min on staging (and a read-only probe on production) walks scan → menu → order → webhook → kitchen event.

### 11.6 Tracing
Optional OpenTelemetry traces (HTTP, pg, redis, Razorpay) exported to Grafana Tempo or Sentry, sampled at 5–10%.

---

## 12. NFC tap-to-open (future, designed in now) (Question 5)

**Goal:** a customer taps their phone on the seat tag and the ordering page opens, no app, no scan.

**How it works**
- NFC stickers (NTAG213/215) hold one NDEF **URL record**. iPhone XS/XR and newer read such tags in the background; Android opens them with NFC enabled. No app needed.
- Use **path-based URLs**, not hash fragments: `https://cinezo.in/s/{seatToken}?c=n` (`c=q` for QR, `c=n` for NFC, for analytics only; not part of the signature). The server verifies the token, then lands the customer in the existing app with the seat locked. Legacy `#seat-…` QR links keep working.

**What to build now (so NFC is a drop-in later)**
1. The `/s/:token` route and a single token format shared by QR and NFC (section 9.5).
2. `seat_tags` table (`kind`, `tag_uid`, `status`, `key_id`, `last_seen_at`) and a `tap_events` log.
3. Admin/owner screen to list, revoke, and replace tags and export a CSV for the tag-programming tool.
4. Feature flag `NFC_ENABLED`; no customer-visible UI change.

**Later (premium anti-cloning)**
- Use **NTAG 424 DNA** tags with Secure Dynamic Messaging: each tap generates a unique URL containing encrypted tag data, a counter, and a CMAC. The server derives a per-tag key from a master key, verifies the CMAC, and rejects counters that don't increase. A cloned or photographed tag/URL can't be replayed, which gives much stronger proof that the customer is physically at the seat than a QR photo does.
- Lock tags read-only; track `last_seen_at` and counter anomalies; revoke and replace stolen tags from the admin.
- Physical: place tags where hands naturally reach (back of the chair in front, armrest side); use on-metal tags where a metal surface is involved; test on both iOS and Android in the theatre.

---

## 13. Hosting, environments, CI/CD, backups (Question: hosting details)

### 13.1 Hosting options

| | Option A — Launch (recommended) | Option B — Scale | Option C — Budget |
|---|---|---|---|
| Edge | Cloudflare | Cloudflare | Cloudflare |
| Compute | Render: Web Service (API, ≥2 instances), Background Worker, Cron Job | AWS Mumbai (ap-south-1): ECS Fargate or App Runner + ALB | One VPS in India (DigitalOcean Bangalore, AWS Lightsail Mumbai, etc.) with Docker Compose + Caddy |
| Database | Managed Postgres with PITR (Render Postgres on a paid plan, or Neon/Supabase; verify PITR on your plan) | RDS Postgres Multi-AZ | Postgres container + WAL archiving to R2 (pgBackRest/WAL-G) |
| Redis | Upstash or Render Key Value | ElastiCache | Redis container |
| Storage | Cloudflare R2 | S3 + CloudFront | R2 |
| Secrets | Render environment groups | Secrets Manager | `.env` on the server, SOPS-encrypted in Git |
| Pros | Fastest to ship, zero-downtime deploys, little ops | Best resilience and compliance story | Cheapest |
| Cons | Less control; no Mumbai region (use Singapore, ~60–90 ms from India) | More ops and cost | You own patching, failover, backups |

**Recommendation:** start on **Option A** in the Singapore region (or the closest region your DB provider offers), always-on paid instances (free tiers spin down and would break the first order after idle). Move to B when you run several theatres or need multi-AZ/compliance. Remove the persistent disk (it blocks zero-downtime deploys) once data is in Postgres. Check current pricing and plan limits before committing.

### 13.2 Domains
- `cinezo.in` (+ `www` → apex redirect): customer app, `/owner`, `/kitchen`, `/runner`, `/s/:token`, `/api`
- `admin.cinezo.in`: platform admin, behind Cloudflare Access + 2FA (separate cookie scope)
- `staging.cinezo.in`: staging (basic-auth or Access, `noindex`)
- `status.cinezo.in`: public status page
- Email domain: SPF, DKIM, DMARC set up before sending any mail.

### 13.3 Environments

| | Local | Staging | Production |
|---|---|---|---|
| Run | `docker compose up` | Render service (own DB/Redis) | Render service (own DB/Redis) |
| Razorpay | Test keys | Test keys | **Live keys** |
| Data | Seed data | Anonymized/synthetic | Real |
| Webhook URL | tunnel (optional) | `staging.cinezo.in/api/v1/webhooks/razorpay` | `cinezo.in/api/v1/webhooks/razorpay` |
| Sentry env | `local` | `staging` | `production` |
| Demo payments | allowed | **forbidden** | **forbidden (startup fails)** |

### 13.4 CI/CD
- **PR:** lint, typecheck, unit, integration (service containers), e2e smoke, **visual-diff vs baseline**, gitleaks, `npm audit` (fail on high), CodeQL.
- **Merge to `main`:** auto-deploy staging → smoke tests → ZAP baseline.
- **Tag `vX.Y.Z`:** manual approval → pre-deploy migration job → production deploy → smoke test → automatic rollback on failed health check.
- Migrations are **expand/contract** so the previous release always runs against the new schema. Rollback = redeploy previous release.

### 13.5 Backups and disaster recovery
- Postgres: continuous WAL/PITR (7–14 days) **plus** a nightly logical dump encrypted and copied to R2 in a different provider/account (30 daily, 12 monthly).
- Media and invoices: R2 versioning.
- Infra config: in Git (`render.yaml`, compose files, Cloudflare notes).
- **Monthly automated restore drill** into a scratch database + integrity queries; alert on failure.
- Targets: **RPO ≤ 5 min, RTO ≤ 60 min**. Runbook: `docs/runbooks/db-restore.md`.

### 13.6 Cost control
Budget alerts on every provider; Sentry/log volume caps and sampling; log retention limits; review monthly.

### 13.7 Human actions (cannot be automated)
1. **Rotate the Razorpay test keys that were committed in `package.json`**, and check the git history for any live keys.
2. Create accounts: Cloudflare, Render (or chosen host), Postgres provider, Upstash, Sentry, Grafana Cloud, Better Stack/UptimeRobot, R2.
3. Razorpay live KYC, activate live keys, add webhook with events above and a webhook secret.
4. Publish Terms, Privacy, Refund & Cancellation pages (needed for Razorpay live activation).
5. Collect GSTIN and FSSAI details for invoices; confirm tax treatment with your CA.
6. If using SMS: TRAI DLT registration. If WhatsApp: business verification and templates.
7. Order NFC tags (NTAG213/215 now, NTAG 424 DNA for the premium phase) when ready.

---

## 14. Environment variables

All variables are validated by `server-only configuration schemas` (Zod). The app **fails to start** if a required variable is missing or invalid, and refuses unsafe combinations in production (e.g. `OPEN_SEATS=1`, `PAYMENTS_MODE=demo`). A complete `.env.example` ships in the repo (values blank, never real).

| Group | Variables |
|---|---|
| App | `NODE_ENV` · `APP_ENV` (`local`/`staging`/`production`) · `PORT` · `PUBLIC_URL` · `ADMIN_URL` · `TRUST_PROXY_HOPS` · `ALLOWED_ORIGINS` · `TZ_OFFSET_MIN` · `RELEASE` (git SHA) · `MAINTENANCE_MODE` |
| Database | `DATABASE_URL` · `DATABASE_POOL_MAX` · `DATABASE_SSL` · `DB_STATEMENT_TIMEOUT_MS` |
| Redis / queue | `REDIS_URL` · `QUEUE_PREFIX` |
| Security | `APP_MASTER_KEY` (HKDF root) · `SEAT_KEYS` (JSON map `kid→secret`) · `SEAT_KEY_CURRENT_ID` · `SESSION_SECRET` · `PII_ENCRYPTION_KEY` · `PII_HASH_KEY` · `TURNSTILE_SITE_KEY` · `TURNSTILE_SECRET_KEY` · `METRICS_TOKEN` · `ADMIN_BOOTSTRAP_EMAIL` (one-time) |
| Razorpay | `PAYMENTS_MODE` (`demo`/`razorpay`) · `RAZORPAY_KEY_ID` · `RAZORPAY_KEY_SECRET` · `RAZORPAY_WEBHOOK_SECRET` |
| Business rules | `ORDER_PENDING_TTL_MIN` · `ORDER_ACCEPT_SLA_SEC` · `ORDER_AUTO_CANCEL_SEC` · `MAX_ITEMS_PER_ORDER` · `MAX_OPEN_ORDERS_PER_SEAT` · `BUSINESS_NAME` · `GSTIN` · `FSSAI_NUMBER` · `SUPPORT_PHONE` · `SUPPORT_EMAIL` · `PHONE_RETENTION_DAYS` |
| Rate limits | `RL_LOGIN_MAX` · `RL_ORDER_MAX` · `RL_ORDER_WINDOW_SEC` · `RL_PUBLIC_MAX` |
| Observability | `LOG_LEVEL` · `SERVICE_NAME` · `SENTRY_DSN_API` · `SENTRY_DSN_WEB` · `SENTRY_TRACES_SAMPLE_RATE` · `OTEL_EXPORTER_OTLP_ENDPOINT` · `ALERT_WEBHOOK_URL` · `TELEGRAM_BOT_TOKEN` · `TELEGRAM_CHAT_ID` |
| Storage | `R2_ACCOUNT_ID` · `R2_ACCESS_KEY_ID` · `R2_SECRET_ACCESS_KEY` · `R2_BUCKET_MEDIA` · `R2_BUCKET_BACKUPS` · `R2_PUBLIC_BASE_URL` · `BACKUP_ENCRYPTION_KEY` · `BACKUP_RETENTION_DAYS` |
| Notifications | `MAIL_PROVIDER` · `MAIL_API_KEY` · `MAIL_FROM` · `VAPID_PUBLIC_KEY` · `VAPID_PRIVATE_KEY` · `VAPID_SUBJECT` · `SMS_PROVIDER` · `SMS_API_KEY` · `WHATSAPP_TOKEN` (later) |
| Feature flags | `FEATURE_PUSH` · `FEATURE_NFC` · `FEATURE_I18N` · `FEATURE_FEEDBACK` |
| NFC (future) | `SEAT_URL_BASE` · `NFC_SDM_MASTER_KEY` |

Rules: one set per environment; production values only in the host's secret store; rotate on a schedule and on any suspected exposure (`docs/runbooks/rotate-secrets.md`).

---

## 15. Testing and quality gates

| Layer | What |
|---|---|
| Unit | State machine (every legal/illegal transition), pricing/tax, token signing/verification, error mapping, validators |
| Integration | Real Postgres + Redis via Testcontainers; full Razorpay flow with a mocked Razorpay API: create → verify → webhook → refund; webhook replay; wrong signature; wrong amount; payment fail then retry success; concurrent verify+webhook; expiry with reconciliation |
| Security | IDOR matrix across tenants; auth/permission matrix; rate-limit behavior; CSRF; seat tamper/replay; log-redaction test |
| E2E (Playwright, mobile viewport) | Scan → order → pay (test mode) → track → kitchen accept → runner deliver; offline/slow network; double-tap |
| **Visual regression (guards "no theme change")** | **Before any change**, capture baselines of customer and owner screens (menu, cart, checkout, tracking; owner board, reports, QR sheet) at 390×844 and 1280×800, dark and light themes. CI fails if any existing screen differs beyond a tiny tolerance. New screens are exempt but must use the shared theme |
| Load (k6) | 20 orders/s for 10 min, 1,000 SSE clients, interval-spike profile; thresholds on p95 and error rate |
| Chaos | Kill API instance mid-payment; drop Redis; delay/replay/duplicate webhooks; Razorpay timeouts; DB failover; verify no paid order is lost and no duplicate is created |
| Restore drill | Monthly automated backup restore + integrity check |

Quality gates: typecheck clean, lint clean, coverage thresholds on `orders` and `payments` modules, zero high/critical audit findings, visual baseline green.

---


## 16. Delivery sequence

The ordered implementation and commands are in KILO_PROMPT.md. Phase A measures the baseline. Phases 0–2 secure and implement the transactional foundation. Phase 3 proves staff delivery and settlement from a browser before adding optional runner and counter flows. Phase 4 completes customer recovery and support. Phase 5 verifies operational readiness. Phase 6 requires a separately authorized pilot. A successful sandbox build can be released to staging while the live pilot is awaiting approval.

## 17. Release evidence

- [ ] One clean checkout builds all three apps. Legacy link, accessibility, visual, role-isolation, concurrency and recovery tests pass against the release commit.
- [ ] Verified store/payee mapping, signed commercial terms, receipt/tax settings, service windows and fulfilment modes. Owner can operate without runners.
- [ ] Paid orders survive worker/API restarts. Daily statements tie to the ledger by currency and store. Finance can trace one order to capture, transfer, settlement and refund or recovery.
- [ ] Synthetic provider and sandbox evidence are distinguished. Store owners have reviewed statements. A named operator owns overdue transfers, unknown refunds, mismatches and payout holds.
- [ ] Rotation, MFA, alert routing, strict checkout CSP on actual mobile browsers, backup restore, previous release compatibility, rollback and fulfilment pause rehearsed.
- [ ] For an approved live pilot only, record redacted capture, fulfilment, transfer, recipient settlement or bank evidence, refund and recovery evidence as applicable. Keep the release pending while external settlement is outstanding.

## 18. Decisions owned by the business

Before live onboarding, confirm seller of record, payee identity, provider activation, charge bearer, pricing model, settlement release schedule, handling of reversals/negative balances, seller invoice details, support contacts and terms with the appropriate providers/advisers. Store these decisions as dated configuration. For staging, use clearly labelled test fixtures. Confirm hosting region, data retention and notification services before provisioning. Technical work can proceed with local substitutes. Future NFC and optional paid messaging remain separate decisions.
