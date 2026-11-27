# Kilo master prompt · Cinezo production build

## Start here

Extract the archive into the root of the Cinezo repository, alongside the existing package.json and server.js. The archive supplies docs/ARCHITECTURE.md and this file. Open the repository in Kilo and give it this instruction once:

> Read docs/KILO_PROMPT.md and docs/ARCHITECTURE.md. Execute the build from the first incomplete phase. Implement each step, run its tests, fix failures, record evidence in docs/BUILD_STATUS.md, and continue automatically when its gate passes. Stop at the live-pilot authorization boundary. On a resumed session, verify the checkpoint against the working tree and continue.

You are implementing Cinezo. The architecture defines product behaviour, permissions, data, screens and operations. This file defines build order and evidence. Preserve existing branding, animations, printed seat links and compatible API paths while migrating. Use React, TypeScript and Vite for new screens. Use the three apps and shared packages in architecture section 3. Deliver tested vertical slices. Do not replace the entire prototype in one change.

## Execution loop and durable checkpoint

1. Read repository instructions, the two documents, git status, current branch and any BUILD_STATUS. Preserve unrelated work. In Phase A create BUILD_STATUS with the release scope, phase checklist and next step. Record the baseline commit and local changes. When resuming, confirm files, migrations and test outputs against the current revision. Re-run affected tests after any change.
2. Work one numbered step at a time, in the listed order. Write its acceptance test and implement the change through the normal UI/API/worker path. Keep dependencies pinned. Use mock provider data or sandbox keys locally. Never copy credentials from the prototype into fixtures, outputs or commits.
3. Run focused tests, then the cumulative gate for the phase. Record exact commands, exit status, counts, environment and evidence paths. A skipped, flaky, missing or unexecuted required test leaves the gate open. Fix the cause and rerun. Review visual changes before updating snapshots. Preserve a failing record and the successful rerun.
4. Mark the phase PASS only after all exit checks pass. Record the tested revision, unresolved external actions and next step, then start that step immediately in the same session when available. A context limit or interruption leaves the next step in BUILD_STATUS for the next session. A checklist entry alone never proves completion.
5. For a genuine external dependency, record BLOCKED, the exact missing input and which checks remain. Continue independent local work. Resume the dependent gate once evidence is available. Never skip forward past an unmet dependency or declare release readiness using fixtures.
6. Routine implementation needs no further sign-off. Production deployment, live money movement, destructive data changes and new paid services require explicit authorization. Keep optional future features outside the pilot.

Checkpoint format (one row per step; include redacted traces/screenshots as attachments when useful):

| Step | Status | Revision / environment | Commands and actual result | Evidence | Next action / blocker |
|---|---|---|---|---|---|
| A.1 | TODO | — | — | — | Inspect supplied prototype |

## Commands and cumulative gate

Phase A starts with npm ci and node --test server.test.js razorpay.test.js on a supported Node runtime. During Phase 0 create real npm scripts and CI jobs as their implementations land. Until the workspace conversion, run the baseline command directly. From Phase 1 every phase runs npm ci, npm run lint, npm run typecheck, npm test, npm run build, npm run test:integration, npm run test:e2e and npm run test:visual. Add npm run test:load and npm run test:restore to Phase 5. Give each script a working implementation, fixtures and meaningful assertions. A no-op script, empty test discovery or an automatically accepted screenshot diff is a failure. Document exact local setup, browser install, service readiness and CI equivalents in the project README.

Seed two stores in one theatre and a third in another theatre, staff with distinct roles, one runner, one staff-only store, verified/pending payees, service windows and a clearly marked example fee agreement. Use disposable PostgreSQL and Redis. Run integration and concurrency tests against PostgreSQL. Keep provider stubs deterministic in CI. Track provider sandbox and live pilot checks separately. Never record personal or banking data in test artifacts.

## Phase A · Baseline and work plan

A.1 Inventory legacy routes, screens, external dependencies, migrations/data, tests and exposed credential locations. Record only file locations for secrets. Run baseline tests and report the observed count and failures.
A.2 Map every P0 backlog ID in architecture section 8 and every section 17 release check to an implementation phase, named acceptance case and owner. Separate approved pilot requirements from P1/P2 backlog.
A.3 Record open commercial decisions as configuration dependencies. Seed examples only. Write a rollback/migration sequence before moving legacy traffic.

**Exit:** baseline recorded, pilot scope mapped, build order and next step recorded. Continue directly to 0.

## Phase 0 · Protect the existing customer journey

0.1 Capture deterministic light/dark visual baselines on mobile 390×844 and desktop 1280×800 for menu, cart, checkout, tracking, owner board, reports and QR sheet. Check the add-to-cart animation and legacy links. Pin browser/fonts/fixtures.
0.2 Remove embedded keys, local-success fallback and public demo behaviour. Require explicit local demo mode. Reject unsafe startup, open seats and missing payment/webhook settings outside local. Record human credential rotation as a live-release dependency. Fix debug logging and cache invalidation.
0.3 Protect existing tracking reads, recovery, issues and event subscriptions. Separate public display code from secure tracking grant, replace insert-or-replace for order creation, and throttle public confirm. Retain a safe migration path for active orders.
0.4 Stop cancelling orders on attempt failure and deleting unsettled orders on expiry. Add regression tests before introducing the full worker.

**Exit:** baseline suite and new regressions pass. Offline checkout cannot show success. Another customer cannot access an order. A failed attempt followed by capture is recovered. Existing screens pass visual comparison.

## Phase 1 · Foundation and store isolation

1.1 Set up npm workspaces, Vite role routes, Express server, worker entry, shared contracts and extracted theme. Serve old routes during migration. Prove a customer page does not import admin code.
1.2 Build migrations, constraints, seed, repositories, configuration validation and readiness probes. Dry-run SQLite import, quarantine ambiguous rows and reconcile counts. Use expand/contract migrations.
1.3 Implement individual sessions, store roles, MFA for privileged staff, scoped invites, revocation, CSRF protection and audit. Apply scope on queries, streams, exports and command handlers.
1.4 Add structured errors with request IDs, logging redaction, durable jobs/outbox primitives and CI services.

**Exit:** fresh database migrates and seeds cleanly. Role tests deny both same-theatre cross-store and cross-theatre access. Revoked sessions lose stream access. All three apps build. Run cumulative gate.

## Phase 2 · Complete money lifecycle

2.1 Build single-store checkout, agreement and price snapshots, stock reservations, show limits and durable intent before provider calls. Reject reused idempotency keys with changed payload.
2.2 Add raw-body verified webhook inbox, provider verification, single capture transaction, balanced journal, outbox, reconciliation, TTL, SLA cancellation and late-capture handling.
2.3 Implement linked-payee readiness, payable eligibility, transfer allocations and worker, reconciled settlements, daily store statements, refund/reversal/recovery and dispute exception handling. Reuse the same services for webhook and worker paths.
2.4 Exercise full, partial and post-transfer refunds; provider timeout before/after acceptance; duplicate callbacks; failed attempt then capture; late payment after close; worker crash; concurrent refund/release and multiple successful attempts. Persist and escalate unresolved provider references.

**Exit:** each capture is accounted for exactly once, every journal balances, a double click creates one checkout, refund totals are bounded, duplicate jobs cannot pay a seller twice, and an unknown transfer remains held. Prove a sample sale reconciles by store through settlement and a later refund in controlled integration fixtures. Run cumulative gate.

## Phase 3 · Pilot journey, then optional delivery modes

3.1 Wire a thin customer React journey, owner order board, store statement and kitchen queue to real staging-like APIs. Finish the first browser slice with a staff member delivering without any runner. Check the bank-matching flow with provider fixtures.
3.2 Add store owner Team and Fulfilment settings, invite/disable runner, explicit assignment and optional self-claim. Recheck role at pickup, support reassignment and failed handoff.
3.3 Add counter pickup and single-use collection code. Snapshot the choice and support consented changes. Implement menu management, explicit stock writes, pause controls, printable QR sheets and per-store reports.
3.4 Build admin onboarding, support and finance exception views. Separate finance permission and audit access. Verify mobile runner/kitchen reconnect, event replay and polling fallback.

**Exit:** Playwright covers staff-only delivery, assigned runner, self-claim and pickup. Two claims produce one winner. Wrong-store runner is denied, reused pickup code fails and changed settings preserve existing orders. Owner can trace gross to net. Run cumulative gate.

## Phase 4 · Customer migration and support

4.1 Complete React migration of existing customer and owner screens. Preserve deep links, cart animation, receipts, accessibility, dark/light themes and service-worker upgrade from the old shell.
4.2 Implement tracking recovery after a closed tab, checking-payment UX, out-of-stock and show-ending outcomes, cancellation, refund status, wrong-item/missing delivery ticket, redelivery and receipt access. Prepare seller-specific receipt fields and legal/contact pages for business review.
4.3 Remove obsolete PIN and legacy endpoints only after active callers and transition paths are accounted for. Document feature-flag rollback. Keep optional language and messaging work in the backlog unless selected.

**Exit:** test a returning mobile browser and a slow/offline browser, closed payment tab, double-tap, rejection, unaccepted order timeout, cancelled paid order and support resolution. Private data stays out of shared caches. Run cumulative gate.

## Phase 5 · Operational acceptance

5.1 Implement architecture sections 9–15 for the pilot: monitoring, redacted traces, CSP, alerts, CI/CD, environment separation, backup/restore, privacy handling, incident response and staging synthetic checks. Set finance alerts for unknown transfers, unmatched settlements and overdue refunds.
5.2 Run load profile (20 order starts/s for 10 min and 1,000 SSE clients per instance) against a controlled provider adapter. Record instance sizes, p95/errors and bottlenecks. Distinguish local commit time from external checkout latency. Run crash, retry, replay, queue outage, database recovery and rollback drills.
5.3 Use actual provider sandbox capabilities for checkout and refund; exercise Route in sandbox where enabled. List each scenario as fixture, sandbox or live. If the provider cannot simulate bank settlement, reserve final confirmation for the live pilot.
5.4 Produce docs/GO_LIVE.md with evidence for architecture section 17, outstanding business sign-offs, runbooks, release revision and named operators. Test the staged release on actual mobile browsers, including checkout frames and theatre connectivity.

**Exit:** cumulative gate, load and restore suites green, staging smoke passed, required alerts and rollback demonstrated; material defects resolved and remaining external checks explicitly pending. Stop before activating live payments.

## Phase 6 · Authorized pilot and completion

6.1 Once explicitly authorized, verify live account/linked payee, commercial terms, seller details, approved amount, store roster, real seat stickers, alert contacts and rollback ownership. Restrict pilot to the named store.
6.2 Trace one approved real checkout through fulfilment, transfer and bank settlement. Verify an authorized real refund and the related transfer adjustment or recovery. Record redacted references, amounts, dates, operator and ledger-to-statement match. Check actual store receipt with the owner.
6.3 If a dependency fails, pause new checkouts/releases as appropriate, preserve in-flight work, reconcile and follow the incident runbook. Roll back only compatible software. Continue tracking outstanding money records.
6.4 Re-run release checks on the exact release revision, close the section 17 checklist and deliver a final report of shipped surfaces, commands, pass/fail totals, external evidence, known limitations and rollback instructions.

**Final states:** BUILD VERIFIED means mandatory implementation and automated gates passed. STAGING VERIFIED additionally requires staging and provider sandbox evidence. LIVE PILOT VERIFIED requires actual settlement and refund evidence plus sign-off. Keep a pending or blocked state wherever evidence is outstanding. Future NFC, optional notifications and multi-store carts need separate scope.

