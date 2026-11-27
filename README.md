> **REAL-CUSTOMER LAUNCH BLOCKED:** This checkpoint does not support certified live payments. Read [`docs/PRODUCTION_LAUNCH_GATE.md`](docs/PRODUCTION_LAUNCH_GATE.md) before publishing. `APP_ENV=production` intentionally fails release preflight.

# Cinezo local pilot

Cinezo is software theatres subscribe to. A customer scans their seat, orders from every counter in the theatre in one cart, chooses now or the interval and seat delivery or pickup, and pays the theatre directly through the theatre's own Razorpay account: Cinezo never holds order money and takes no commission. Stores deliver with their own staff, assign a runner, or let runners claim ready orders. Store statements show full price, discounts, what customers paid, refunds and what the theatre keeps.

## Local development — one command

Install Node.js 24 and npm. From this `cinezo` folder:

```bash
npm ci
npm run dev
```

This starts **two development servers** (React/Vite at http://127.0.0.1:5173 and Express at http://127.0.0.1:3100), plus an embedded disposable PostgreSQL database and a background worker. Use the **seat menu URL printed in the terminal** to open an order and the **staff URL** with the printed fixture credentials. Vite proxies API requests to Express. Stop with Ctrl+C. Restarting resets fixture data. Local payments are simulated; each sample theatre has a fixture Razorpay test account and refunds settle instantly. The embedded PostgreSQL preview and integration tests run on Windows 10 with Node 26.

**Windows PowerShell:** if `npm run dev` fails with *"running scripts is disabled on this system"*, use `npm.cmd run dev` (same command, no policy change needed).

### Sample data and quick sign-in (local preview only)

Cinezo sells software to theatres on a monthly plan (no commission on food orders). Each `npm run dev` seeds **5 theatres**, each with 5 stores (Popcorn Counter, Snack Bar, Beverage Bar, Coffee & Desserts, Express Kiosk), 5 theatre-wide runners, 11 seats and 30 orders (**150 in total**) spread over the last 13 days. The theatres cover every subscription state: active, enterprise, free trial and payment overdue. Sign in with short codes typed on `/staff`:

| Code | Opens |
|---|---|
| `ADMIN-1000` | `/admin` Cinezo control center: theatres, plans, billing, onboarding |
| `THEATRE-1` … `THEATRE-5` | `/theatre` theatre console: all stores, runners, plan & billing |
| `MANAGER-11` … `MANAGER-55` | Store dashboard. `MANAGER-<theatre><store>`, e.g. `MANAGER-12` = theatre 1, Snack Bar |
| `KITCHEN-11` … `KITCHEN-55` | Kitchen board for that store |
| `RUNNER-11` … `RUNNER-55` | Deliveries for every store in that theatre. `RUNNER-<theatre><runner>` |

Every seeded email shares one disposable password, printed by `npm run dev`. Plans: Starter (2 stores), Growth (5 stores), Enterprise (unlimited); prices in `packages/db/migrations/014_theatre_subscriptions.sql`.

**Counter sales (POS) to try:** sign in as `MANAGER-11` and open **Counter sales**. Every store has yesterday's closed shift and today's open one (Saffron Cinemas' drawers came up ₹20 short). Tap items, then take **UPI QR** (the local preview shows a stand-in QR and a *Simulate customer payment* button) or **Cash** with change due. Tick *Send to kitchen* for made-to-order items; they appear on the live board and are handed over without a code. Close the shift by counting the drawer: the POS shows expected vs counted cash.

**Printing on accept:** when a counter presses **Accept**, it prints two slips in one job: a kitchen ticket (seat or pickup, items with sizes and add-ons, interval flag, the other counters in the same cart, no prices) and the customer copy (seller, GSTIN, items, offer, amount paid). Set it up on **Live orders**: *Print on accept*, the paper (*80 mm bill printer* is the default, *58 mm*, or *A4 (testing)* for an office printer) and *Print a test*. **Print slips** reprints an order that's being prepared. For printing without a dialog, open the counter screen with `scripts\counter-screen.ps1`; it prints to the Windows default printer. On the thermal printer's driver, pick its roll paper, cut after each page and trim blank paper, so the two slips come out cut. Sample: [docs/sample-slips-80mm.pdf](docs/sample-slips-80mm.pdf).

**Inventory to try:** as `MANAGER-11`, open **Inventory**. Every stock change is in the history with its reason and running balance: opening stock two weeks ago, every seat and counter sale, today's delivery, expired stock written off and a weekly count that found 2 units missing. A few items start thin and show as **Low**. Receive a delivery (supplier, invoice, quantity and unit cost; the average cost updates), record wastage, or count stock. Kitchen staff (`KITCHEN-11`) see quantities only, never costs.

**Offers to try:** every theatre runs *Interval saver* (automatic, 10% off orders over ₹300, up to ₹100), `WELCOME30` (₹30 off), `POPCORN15` (15% off at the Popcorn Counter over ₹400, up to ₹150) and an ended `FESTIVE20`. Customers always get the single best offer they qualify for; GST is charged on the discounted price. A theatre-wide offer applies to the whole cart (and counts as one use however many counters it spans); a counter's own offer only discounts that counter's items.

**Customer ordering to try:** open a seat link. The menu lists all five counters' items (about 50) by section, with sizes and add-ons, a *Most ordered here this week* row from real sales, and a sold-out item (Choco lava cake) and a nearly-gone one (Mango shake). Sample photos come from Unsplash under its free licence; credits are in `apps/web/public/images/menu/CREDITS.md`. Theatres replace them with their own. Add items from different counters, pick *Now* or *At the interval* and *To my seat* or *I'll collect*, and pay once. Each counter gets its own order with only its items; the tracking page shows every counter's progress and one collection code for pickup. "Ready in about N min" comes from each counter's own times over the last two weeks. Kitchen staff see held interval orders grouped by screen and send them with *Interval started*; managers add sizes and add-ons in **Menu**.

Codes live only in the preview server's memory and the `/login/code` route returns 404 outside `APP_ENV=local` + `PAYMENTS_MODE=fixture`. The database is wiped on every restart, so anything you create (including admins) disappears; use a persistent PostgreSQL database for records you want to keep.

### Screens

| Route | Who | What |
|---|---|---|
| `/?tag=…` | Customer | One menu for every counter (search, sections, sizes and add-ons, order again) → one cart and one payment, now or at the interval → tracking per counter with the bill; dim dark theme for the auditorium, light for daytime |
| `/theatre?view=reports` | Theatre admin | Sales for any period vs the period before: channels (seat / pickup / counter), payments (online / UPI QR / cash), busy-hours heatmap, stores, offers and refunds; CSV per day per store. The dashboard shows *Yesterday at a glance* |
| `/theatre` | Theatre admin | Sales across all stores, add stores (within the plan's limit) and runners, create and run offers, plan & invoices. No Cinezo approval needed |
| `/owner` | Store manager (and theatre admin) | Dashboard (KPIs, 14-day trend, top sellers), live orders board, menu & stock, issues, team & fulfilment, seat QR, reports, statement |
| `/owner?view=pos` | Store manager, kitchen staff | Counter POS: UPI via a single-use Razorpay QR on the theatre's account, or cash into a shift-tracked drawer; receipts print at 80 mm |
| `/owner?view=inventory` | Store manager, kitchen staff | Stock levels with days left and reorder levels, deliveries with cost, wastage, stock counts and the full stock history; managers also see average cost, stock value and margin |
| `/kitchen`, `/runner` | Store staff | Live orders, menu & issues (kitchen) · deliveries for any store in the theatre (runner) |
| `/admin` | Cinezo | Platform overview, theatres, subscription billing (MRR, overdue invoices), onboard a theatre, service controls |

For a compiled, single-port preview use `npm run dev:preview`. For folder ownership, naming conventions, a persistent database option, GitHub commands and deployment notes see [docs/DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md).

## Try an order

1. Open the seat link, add items (from more than one counter if you like) and open your order.
2. Choose *Now* and *To my seat*, place the order and complete the local test payment.
3. Open /staff in another browser session and sign in as the owner. Accept the order, mark it ready, pick it up and mark it delivered.
4. Compare the receipt with the store's statement: what the customer paid goes to the theatre in full (no commission). Refunds are paid back from the theatre's Razorpay account; locally they settle with a `fixture_refund_` reference.
5. As a theatre admin, open **Payments** to see the connected Razorpay account, the webhook URL to set in Razorpay, and refunds. A new theatre can't take orders until it connects its own keys.
6. In Fulfilment, switch to assigned runner or runner self-claim. Place a fresh order. The runner signs in on a separate browser session. Pickup orders use the customer's collection code.

## Source and tests

The new application lives in apps/web, apps/api and apps/worker. Domain transactions live in packages/core, API input contracts in packages/contracts and migrations in packages/db. The previous SQLite prototype is available separately through npm run dev:legacy. Its API and sessions are separate from the PostgreSQL pilot.

| Command | Purpose |
|---|---|
| npm run build | Type-check the new application and build its Vite assets |
| npm test | Run the legacy HTTP, startup and mocked provider tests |
| npm run test:integration | Launch an isolated PostgreSQL instance and exercise money, fulfilment, permissions, backup and recovery |
| npm run test:e2e | Launch customer and staff browsers and complete five journeys, including a two-counter cart held for the interval |
| npm run test:visual | Compare 28 legacy fixture screenshots against the original prototype |
| npm run test:load | Run 20 checkout starts per second for 10 minutes with 1,000 tracking streams, using disposable local data |
| npm run pilot:api / npm run pilot:worker | Run separate services against an already configured database |
| npm run archive -- backup FILE / npm run archive -- restore FILE | Encrypted snapshot or restore into an empty matching database using BACKUP_ENCRYPTION_KEY |

For browser checks install Python 3, playwright, pillow and Chromium (`pip install playwright pillow` then `python -m playwright install chromium`), run `npm run build` first (the e2e test drives the compiled single-port preview), and set CHROMIUM_PATH to the browser executable when needed. The original visual fixtures used Linux Chromium headless shell and fallback fonts. E2E test data is disposable. The build was verified on Linux with Node 24. Windows preview execution has not been verified.

## Staging boundary

Use a private HTTPS staging host, isolated PostgreSQL database and the settings in .env.example. For Razorpay sandbox use APP_ENV=staging and PAYMENTS_MODE=razorpay-test. Configure test keys, a webhook signing secret, Turnstile keys and a stable PILOT_SECRET with at least 32 characters. Set MFA_ENCRYPTION_KEY to 32 securely generated bytes in hex. Provision platform identities through scripts/provision-staff.mts. Before starting, keep any developer credentials previously embedded in the prototype rotated.

Use /api/v1/webhooks/razorpay for signed gateway callbacks. The actual seller must approve their agreement, verified linked account, tax settings, refund policy, support contact and release cadence. For the current implementation, order fees use basis points and delivered/collected orders become eligible for release. Further commercial models need implementation. See docs/BUILD_STATUS.md and docs/runbooks/PILOT.md before any deployment.


## End-to-end product and production acceptance

Security: see [internal security review](docs/SECURITY_REVIEW.md). See [End-to-end product, UI and release specification](docs/END_TO_END_PRODUCT_AND_RELEASE.md) for customer, owner, admin, kitchen, runner, finance and payout flows; current vs planned functionality; and production readiness criteria.

The `/admin` page covers theatres, subscription billing, theatre onboarding and service controls; do not treat it as a finished analytics or production-sign-off console.
