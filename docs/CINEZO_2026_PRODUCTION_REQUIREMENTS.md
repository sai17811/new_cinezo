# Cinezo — signed-off business configuration and implementation / release gap

**Business decisions recorded:** 22 November 2026. **Status:** requirements baseline and partial source-code implementation; **NOT** an authorization to collect live payments.

## Approved product decisions

- Payment gateway: **Razorpay**, with Razorpay Route application **submitted, not approved**.
- Collection: customer pays the **Cinezo platform merchant arrangement**, and Razorpay Route transfers authorized merchant allocations to Razorpay linked accounts. This is not a promise that the gross proceeds settle to Cinezo's ordinary bank account first.
- Desired merchant bank settlement: **T+1 if explicitly approved**, otherwise the provider's actual schedule, bank calendar and linked-account terms. Do not display T+1 as guaranteed.
- Cinezo commercial commission: **5% charged to the theatre/store** (500 basis points). Processing/gateway fees are a **Cinezo expense**, not a deduction from the theatre/store allocation. Taxes on the commission and the food are **not resolved** by this statement.
- Multi-store theatres supported at the data-model level. Guest checkout; both seat delivery and counter collection. Store/theatre-configurable ordering window is requested.
- New theatre activation: Cinezo admin approval **plus finance verification**. Refund policy: automated only for objectively verifiable cases; staffed approval for disputes. Customer support owned centrally by Cinezo with theatre escalation.
- Expected pilot size: 4–10 theatres; rollout starts with one theatre and expands after acceptance tests.
- Desired domain: **cinezo.in** (DNS ownership and HTTPS validation not verified).
- Theatre owner reports: 1/3/7/15/30/90/365 day presets plus a customizable inclusive date range up to 366 days, exportable CSV; ability to inspect store-level and eventually consolidated theatre-level sales and settlement views.

## Critical open decisions — DO NOT GUESS IN THE PAYMENT ENGINE

1. **GST on food:** Depending on what is being sold and the actual supply arrangements, Cinezo may be a GST e-commerce operator responsible for GST under section 9(5) for restaurant service. Tax advice must determine whether theatre food sales fall under that category or other GST provisions, invoice issuer and applicable tax treatment. Do not treat the complete customer gross as Cinezo revenue.
2. **GST on Cinezo commission:** Decide contractually whether 5% means **5% plus GST** billed to the theatre, or **5% GST-inclusive**. The currently stored `orders.fee` calculates 5% of customer total and is **not** a tax invoice or proof of GST treatment.
3. **Commission base:** Clarify whether 5% applies to food price excluding GST, food price including GST, delivery fees, and discounts. Currently `fee_bps` is applied to `orders.total` in `packages/core/src/commerce.ts`.
4. **Gateway/Route fees:** Confirm Razorpay's written prices for the approved arrangement, method-specific fees, taxes, transfer fees, holds, chargebacks, and refunds. Cinezo bears these charges **without silently reducing agreed store allocations**.
5. **T+1:** Receive provider confirmation separately for linked accounts and payment methods; settlement is subject to holidays, cutoffs, balances, holds and risk controls.
6. **Multi-store carts:** Existing checkout accepts one store per order. If users should combine items from two stores into one cart/payment, implement a parent checkout and per-store allocations with partial fulfilment/refund handling before launch. Otherwise make separate orders explicit in UI.
7. **Show schedule:** Define who enters the show start/end/interval times, how to import showtimes, whether orders are accepted outside showtimes, and whether existing `show_rules` meet store-level windows. Test invalid/expired seat QR codes and theatre-specific order windows.
8. **Support/refund SLA:** Define cancellation deadline, allowed reasons, who pays for prepared but undelivered orders, cash disputes, and partial refunds by item and delivery method.
9. **Theatre owner data access:** Existing owner permissions are per **store**. Design verified theatre-level ownership and role claims before exposing multiple stores' combined data.
10. **Store and theatre onboarding:** Owner self-registration/invitation, legal agreements, FSSAI/GSTIN evidence, Route linked-account KYC, test QR seat maps, device registration, and admin activation checklist are incomplete.

## Payment and settlement operating model

```text
Seat QR -> store-specific cart -> server-priced order + idempotency key
   -> Razorpay order -> captured payment verified server-side/webhook
   -> paid order + immutable accounting events
   -> store kitchen -> runner or pickup -> complete / exception
   -> eligible Route transfer to verified linked account
   -> Razorpay settlement -> bank reference matching -> daily reconciliation
   -> platform commission invoice / tax returns / fee expense accounting
```

**Never initiate a transfer from browser callback alone.** Verify signed webhooks, capture state and provider order IDs, reject duplicated events, calculate allocation from immutable order snapshots, and use a unique transfer idempotency key. Reconcile stuck `creating`, `processing`, `held` and pending refunds. Enforce store verification and operational approval before live checkout. Failed payments and customer cancellations must not produce store transfers.

### Example — ₹1,000 captured food order, if tax rules permit commission on full gross

| Item | Amount | Treatment |
|---|---:|---|
| Customer charged | ₹1,000.00 | Captured payment, not net company revenue |
| Stated 5% platform commission | ₹50.00 | Commercial commission, **tax handling TBD** |
| Provisional store allocation | ₹950.00 | Only if agreement says 5% withheld from this base |
| Razorpay processing fees + GST | Unknown | Cinezo expense, need actual invoice/contract |
| Food GST / platform tax obligations | Unknown | Need CA's legal classification and invoices |
| Cinezo net profit | **Unknown** | Commission minus actual company costs/taxes, not ₹50 by default |

**If the contract says 5% plus GST**, the allocation and invoice treatment differ. **If the 5% includes GST**, the commission-tax split differs. Neither option may be implemented by guessing.

## Target service boundaries and deployment

- `cinezo-web` — independent React frontend, HTTPS, mobile-first.
- `cinezo-api` — authentication, admin, checkout and store operations; split by domain within code first.
- `cinezo-worker` — retry, notification, expiring orders, settlement reconciliation; no public port.
- `cinezo-payments` — **future extracted service**, owner of provider API, webhooks, transfers, refunds and financial ledger after state-machine/contract tests.
- `cinezo-postgres` — persistent private PostgreSQL, backed up/restorable, migrations run as single release job; design schema-per-domain ownership before extracting further.
- `cinezo-redis` — optional durable BullMQ support, with recovery and alerting.
- Shared same-origin gateway routes `/api/v1/*` to API; independent deployments with service watch paths; staging and production environments have different provider credentials and data.

Independent services are not yet implemented simply by drawing this architecture. Live-mode gateway remains intentionally blocked in current source. Do not disable the block as a shortcut.

## Admin operating workflow (acceptance criteria)

1. Admin creates theatre, screens, valid seats, seat-specific signed QR tags and store entities.
2. Admin securely invites the designated owner; owner accepts invitation and enrolls MFA.
3. Owner uploads legal details, menus, stock, tax category and seat/pickup fulfilment configuration.
4. Finance validates Razorpay Route linked-account KYC/beneficiary, commissions and agreement versions; verification must use **independent provider evidence**.
5. Admin reviews all prerequisites, tests an order, confirms support escalation routes and activates the store with an auditable approval.
6. Customer checks out as guest, receives receipt and seat/pickup status; kitchen accepts, assigned runner delivers or pickup verifies collection token.
7. Failed, cancelled, duplicate and partial orders resolve with appropriate automatic/manual refunds and transfer holds.
8. Finance reviews gross captures, linked-account obligations, transfer confirmations, bank settlement evidence, provider fees, chargebacks, food GST, commission invoices and unsettled balances.
9. Owner gets store-level daily and custom-range performance reporting. Verified theatre-level aggregation across multiple stores is **pending**.
10. Admin can suspend checkout/transfers, manage permissions, export audit logs, contact support and initiate an incident recovery procedure.

## Reporting change implemented in this revision

- `/api/v1/stores/:store/reports?days=7` or `?from=2026-11-01&to=2026-11-21`: role-checked owner report.
- `/api/v1/stores/:store/reports.csv` with the same date parameters: owner-only daily export.
- Captured primary payments only; day buckets in `Asia/Kolkata`, integer paise for money and distinct store-scope query.
- Daily order count and gross, 5% contractual fee snapshot, seat vs pickup counts, completed/cancelled counts, top-selling items, recorded refunds and bank-matched transfers.
- **Do not present store allocation as settled cash, commission as taxable revenue net of GST, or the report as a provider statement.** Refunds/settlements are grouped by the order's creation date rather than the actual movement timestamp; a transaction-date report is a future addition.
- Report currently covers **one store** per authorized owner. Theatre-wide summary, interval trends, product margins, commissions after taxes, payment-method fees, interval performance and live dashboards remain pending.

## Release gate — no real-money launch without all passing

- Written approval for Cinezo's Razorpay Route marketplace use and linked account onboarding and actual settlement schedule.
- Tax advisor approves commission invoices, food GST treatment, merchant disclosure, TCS applicability and refund tax treatment.
- Implemented and verified production gateway credentials managed as encrypted cloud secrets; production webhook signature/replay, idempotency and reconciliation coverage.
- Verified multi-store theatre and activation permissions; no tenant data leaks; working ordering windows.
- Successful full builds, types, security lint, unit, integration, browser E2E, visual mobile checks and traffic/failure tests.
- Backup restore drill, monitoring alerts, rollback test, customer support/on-call ownership, policy pages and release approval.

## Source changes and verification in this package

Changed: `apps/api/src/storeReports.ts` (new), `apps/api/src/app.ts` (reports routes + 500 bps policy for new store agreements), `apps/web/src/features/OwnerTools.tsx` (owner report page), `apps/web/src/features/store-reports.css` (report styling), `apps/web/src/features/Platform.tsx` (5% read-only new-store fee), and this document.

**Verification limitation:** TypeScript/TSX syntax parsing passed for edited files. A fresh dependency install timed out, so full `npm run check`, browser flows and database integration tests are *not* confirmed. Previous code remains not approved for real payments.
