# Cinezo — end-to-end product, admin, UI and release specification

Status: **Target operating model, not proof of implemented or tested behavior**. Based on the 22 November 2026 source checkpoint. Explicitly distinguish current functionality from work required for production.

## 1. Roles and access

- **Customer**: enters through seat-bound QR, browses the store menu, checks out, tracks a single order, requests support under privacy-safe controls.
- **Owner**: manages store settings, catalog, ordering, team invitations, and order operations for authorized stores.
- **Kitchen**: receives and progresses kitchen orders for authorized stores.
- **Runner**: accepts/claims assigned delivery work and marks handoff, with store scope.
- **Platform admin**: creates stores and theatres, manages checkout/transfer feature switches.
- **Finance**: reviews verified payees, agreements, money movements, refund/transfer exceptions and settlement evidence.
- **Support**: needs a tightly scoped read-only operational/support console; never grant unlogged financial overrides.

## 2. Customer journey and source of truth

1. Seat QR opens a short-lived, revocable seat URL. The server derives theatre/seat; do not trust client-submitted seat identity.
2. Customer sees the theatre and seat confirmation, store status, live menu and clear collection/delivery options. Unavailable items must not remain orderable.
3. Cart displays quantity, itemized prices, taxes/fees if applicable, order minimum, and fulfillment constraints before confirmation.
4. Server reserves stock and calculates price from the authoritative catalog; reject stale totals and duplicate idempotency keys.
5. Gateway test checkout begins; live gateway acceptance remains **unverified and not enabled**. Never treat a client redirect as proof of capture.
6. Verified provider webhook/inbox updates the durable payment state idempotently. Handle out-of-order, duplicate, missing and late capture events.
7. Kitchen receives a paid/authorized order only per agreed order-acceptance policy; clearly show acceptance and estimated fulfillment.
8. Runner or counter pickup dispatches based on the store's selected fulfillment method. Record actor and transition timestamps.
9. Customer tracks ordered / accepted / preparing / ready / out for delivery / delivered, plus cancellation/refund exceptions. Avoid exposing staff private details.
10. Finance ledger reconciles captures, refunds, transfers, holds and real bank evidence. An internal "confirmed" movement is **not** proof of bank settlement.
11. Retain necessary transaction records, handle privacy requests and follow legal/commercial retention duties.

## 3. Theatre onboarding journey

1. Admin records theatre legal name, location, authorized contact, screen inventory, contract version and operating hours.
2. Provision owner identity with verified invitation and strong credentials; current store form requires an **existing staff owner account**, so this must be done first.
3. Admin creates store with theatre, linked-account reference, fee basis points and agreement version.
4. Finance independently checks legal entity, payment-provider linked account, agreement and payee identity; store remains unverified until evidence is reviewed.
5. Owner sets menu, price, taxes, item availability, kitchen users, runner users and pickup/seat-delivery choices.
6. Owner creates seat QR records, validates physical screen/row/seat layout and tests each printed QR on real devices.
7. Conduct customer test purchase, capture webhook, stock update, kitchen fulfillment, refund and settlement rehearsal.
8. Require signed activation approval, documented contact/escalation, monitoring/backup readiness and tested rollback before enabling live payments.
9. Admin may pause checkout/transfers; emergency actions require reason, audit entry, and clear recovery responsibilities.

## 4. Admin UX information architecture

- **Overview:** registered theatres/stores, activation blockers, live orders, payment health, worker health. Current ZIP only provides store-derived counts; real financial KPIs require new read APIs.
- **Theatres:** theatre profile, screens/seats, opening status, agreement and operations contacts. Full wizard is future work.
- **Stores:** linked account, verification state, accepting orders, staff assignments, catalogue health.
- **Onboarding:** staged checklist, missing documents and existing owner-account prerequisite; finance verification as a separate role.
- **Orders:** filter by theatre/store/status, view timestamped event timeline, failure queues, privacy-safe support tooling.
- **Payments:** provider captures, refunds, transfers, exception queue, settlement references and matching status; never label ledger intent "paid out" until externally verified.
- **Access:** audited role grants, MFA and invitations, session revocation, support least privilege.
- **Audit & settings:** immutable admin action history, feature flags, export logs, incident mode.

**This delivery includes a scoped improvement to `/admin`: responsive KPI cards, store directory, onboard form, finance payee review and service controls.** It does not fabricate dashboard metrics or implement the missing APIs listed above.

## 5. UI/brand standards

Retain existing Cinezo visual design: near-black background `#0B0A12`, dark elevated cards `#151322`, champagne gold accents `#C9A227`, text `#F5F0E6`, Fraunces-style headings and responsive card hierarchy. Customer experience stays mobile-first; admin/owner consoles prioritize legibility on desktop and mobile. Prefer reduced-motion support, visible keyboard focus, 44px+ targets, aria-live submission feedback, currency/timestamp consistency and proper empty/error/loading states. Never expose sensitive account numbers or personal identification in public error messages.

## 6. Railway topology — near term

- One GitHub repository. Three independently configured Railway services: `cinezo-web` (static Vite build served by reverse proxy), `cinezo-api` (Express), `cinezo-worker` (non-public). Private PostgreSQL is fourth service.
- Use a **same-origin public reverse proxy**: `app.example.com/*` to web and `app.example.com/api/v1/*` to API. Current cookie/CSRF/origin patterns must be regression-tested before using separate subdomains.
- Separate staging/prod projects, encrypted environment secrets, service-bound credentials and per-environment keys. `PAYMENTS_MODE=razorpay-test` only in staging; do not expose fixture payments publicly.
- Set Railway paths so web code changes do not rebuild API unless a shared package changed. Test Docker image and watch path behavior on real connected GitHub project.
- Do not run migrations simultaneously from all replicas. Add an explicit, serialized migration job, backup before destructive operations and backward-compatible expand/migrate/contract schema changes.
- Confirm health checks, logs, Sentry/error monitoring, alerts, pg backups and restore rehearsals. Set resource limits and cost alerts.

## 7. Microservice extraction plan (optional, not yet implemented)

Independent deployments alone are not separate business microservices. Once boundaries justify the overhead, extract **payments/ledger** first: own data tables, authenticated internal API, outbox/idempotency contract, isolated credentials, reconciliation jobs and contract tests. Next extract order/catalog/fulfillment if measured scaling or team ownership warrants it. Preserve a single API gateway contract and avoid a distributed transaction across services. Require transactional outbox/inbox and explicit retry/dead-letter semantics. Do not move to multiple repos until ownership/versioning needs justify it.

## 8. Release gates for a defensible 10/10 target

### Architecture & code quality
- [ ] Every domain has documented ownership, contracts and data boundaries.
- [ ] API routing/business logic separated into tested units; agreed code ownership and review rules.
- [ ] Reproducible locked builds, lint/typecheck, dependency scans, API schema diff gates.

### Correctness & payment safety
- [ ] Duplicates, delayed webhook, partial refund, lost response, provider outage, worker restart and concurrent ordering tested against staging.
- [ ] Real gateway/provider integration and linked-account payouts verified with provider approval.
- [ ] Settlement matched to actual bank statement before claiming bank-paid success.
- [ ] Refund/complaint/dispute and seller contract/tax policy signed off by relevant owners.

### Security & privacy
- [ ] Independent threat model, auth/MFA/CSRF/CORS/session tests, role and tenant isolation tests, secrets/PII review.
- [ ] Third-party security assessment or scoped penetration test; findings closed and retested.
- [ ] Backup/restore, data retention/privacy request lifecycle and incident response exercised.

### Quality & operations
- [ ] Unit/integration/E2E smoke on each release, real mobile and weak-network tests, accessibility review.
- [ ] Load/soak targets documented from real pilot usage; run under production-like conditions.
- [ ] Staging deploy + rollback drill, production approval, error budgets, monitoring/on-call and paging.
- [ ] First live theatre pilot, real transaction reconciliation and end-to-end operations acceptance recorded.

**Scoring policy:** 10/10 is a target conditional on independently observed evidence of all applicable gates, not a score granted by code changes or appearance. Do not infer certification from a passing local fixture test.
