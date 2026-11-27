# Implementation checkpoint · 21 November 2026

## Working local pilot

The source includes the React customer, staff and platform screens, Express API, PostgreSQL migrations, worker, role checks, checkout reservations, provider inbox, per-store journal and finance exceptions. The isolated local simulator exercises fulfilment, transfers and refunds. A separate staging adapter accepts Razorpay test credentials. Real provider acceptance and bank evidence are outstanding.

| Build phase | Evidence and remaining work |
|---|---|
| Baseline and critical fixes | Nine legacy tests. Signed seat and tracking controls, insert-only creation and durable legacy checkout keys. The visual suite exercises 28 original fixture screens. A pre-existing legacy owner bearer login remains available in the separate prototype. |
| Foundation | Thirteen ordered PostgreSQL migrations (012 menu details, 013 performance indexes), store/role scope, revocable sessions, invites, password recovery and privileged MFA in staging. Legacy import quarantines records whose seller/payee cannot be established. Printed legacy seat links require explicit mappings. |
| Money | Local tests cover duplicate checkout/capture, late capture, expiry, stock rollback, refunds and post-transfer recovery. New checkout price guard rejects changes since cart review. Worker jobs run independently so a delayed event publisher does not serialize payment processing. Provider HTTP in this build has been exercised using a mocked transport. |
| Fulfilment | Customer, staff delivery, assignment, self-claim and counter pickup work through browser entry points. Store onboarding supports additional stores within a theatre. |
| Operations | Health endpoints, opt-in metrics/error reporting, load harness and encrypted backup tools. A local restore drill compares ledger totals in a second database. The previous development load run completed 12,000 checkout starts with 1,000 tracking streams over 600 seconds, zero failed starts, and approximately 71 ms p95. That run preceded subsequent changes and used a local adapter. |
| Launch | Staging and live release remain open. A real gateway or banking operation has never been run from these fixtures. |

## Remaining acceptance work

- Verify React visual parity against approved customer and owner screens. The 28 legacy comparisons cover the legacy implementation. Complete mobile-device, network interruption, and worker/Redis outage qualification on the intended deployment.
- Validate daily provider reconciliation, held reversals, disputes, seller-specific fees/taxes and privacy workflows with realistic provider data. Current finance holds include cases requiring manual evidence review.
- Provision private staging HTTPS, credentials, verified linked accounts, notification and alert destinations and offsite backups. Verify returned provider data, checkout frames, refunds, transfers and settlement matching in that environment. Running the tests locally does not establish those results.
- Obtain signed seller terms, security review, onboarding approval, operational sign-off and explicit authorization for a single-store live pilot. Match an actual store bank credit before closing the launch checklist.

## Resume

Start with the private staging provider checks and the remaining local acceptance items above. Use docs/KILO_PROMPT.md for the full cumulative gate. Preserve this checkpoint when providing credentials or merging additional work. Never promote a simulated bank reference into release evidence.

## Developer-experience updates (22 November 2026)

- Added separate Vite frontend on port 5173 behind a local API proxy, with Express on port 3100 and the pre-existing disposable PostgreSQL and worker started together via `npm run dev`.
- Kept the previous compiled pilot as `npm run dev:preview`, preserving legacy regression paths.
- Added [developer guide](DEVELOPER_GUIDE.md), explicit module naming rules and GitHub instructions.
- **Verification limitation:** dependency installation and full test execution could not finish in the current environment; the changes require a local `npm ci`, `npm run check` and smoke test before being treated as validated.

## UI, dashboards and performance (22 November 2026, later)

- **Customer:** menu rebuilt in the cinezo.in layout (seat ticket, icon chips, horizontal cards with POPULAR/Veg, cart bar) on live API data; checkout/tracking page with progress, seat, itemised bill; light/dark toggle sharing cinezo.in's `ss_theme` preference.
- **Dashboards:** store console (`/owner`, `/kitchen`, `/runner`) and admin control center (`/admin`) with sidebar navigation, KPI tiles, 14-day trends, kanban live orders and data tables. New read-only `GET /platform/overview` (admin/finance/support).
- **Local preview:** 50 sample orders with 13 days of history and short sign-in codes (`/login/code`, refused outside fixture mode).
- **Performance:** vendor bundle split (app code 9 kB gzip, libraries cached separately); immutable caching for hashed assets in Express and nginx, gzip in nginx (and nginx no longer drops security headers on static files); polling reduced ~70% since live events already refresh screens; indexes for order lines, movements, issues, order dates and menu items.
- **Verification:** `tsc` clean, lint 0 errors, 9 legacy + 5 release + 6 maintainability + 11 boundary unit tests and **11 PostgreSQL integration tests** pass (integration run now exits cleanly). `tests/e2e/pilot.py` (four Chromium journeys: staff delivery, runner self-claim, counter pickup, assigned runner) **passes twice in a row on Windows 10** with Playwright 1.65 / Chromium 159 after `npm run build`.
- **Still open:** everything in *Remaining acceptance work* above — real provider/bank evidence, staging, security review and sign-offs.

## Security review (23 November 2026)

Internal review recorded in [SECURITY_REVIEW.md](SECURITY_REVIEW.md): 4 issues fixed (login account enumeration by timing, missing HSTS when Express serves directly, non-constant-time metrics token, unthrottled issue reports), 0 vulnerable dependencies, 3 new regression tests. Checks now: lint 0 errors, 9 + 5 + 6 + 13 unit, 12 integration and the e2e browser journeys pass. An independent penetration test is still required before launch.
