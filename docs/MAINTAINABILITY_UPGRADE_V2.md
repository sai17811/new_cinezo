# Cinezo — Maintainability upgrade v2 (November 2026)

## Scope and compatibility

This iteration extracts customer order lifecycle, staff login sessions and privileged finance operations from `apps/api/src/app.ts`. It extends the earlier report and access-control extraction. API URL paths and HTTP verbs have not been intentionally changed. The full route inventory is compared against `tests/api-routes.manifest.json`. No database migrations were added and the production payment block remains active.

| Module | Owner | Public endpoints |
|---|---|---|
| `routes/customerRoutes.ts` | Customer ordering and tracking | Checkout, receipts, cancellation, events, payment callbacks |
| `routes/sessionRoutes.ts` | Staff identity | Sign in, sign out, memberships |
| `routes/financeRoutes.ts` | Financial operations | Finance exception review and settlement matching |
| `routes/reportRoutes.ts` | Store analytics | Reports and CSV |
| `security/accessControl.ts` | Permission boundary | Store member, platform/finance role checks, throttling |
| `middleware/apiErrorHandler.ts` | HTTP failures | Consistent sanitized errors |
| `app.ts` | API composition and remaining domains | Store operations, platform onboarding, middleware |

## Verification completed

- `node --experimental-strip-types --test tests/backend-maintainability.test.mjs tests/release-preflight.test.mjs tests/request-security.test.mjs`: 17 checks passed.
- The 59 baseline HTTP route declarations are represented in the assembled module inventory; this is a source-level compatibility check, **not** a database-backed API regression.
- Transpilation/syntax diagnostics on the modified API files: zero errors.

## Not verified

- Complete `npm ci`, TypeScript semantic typecheck, application build, database-backed integration tests, browser E2E, dependency scans, pen test or Railway deployment.
- Razorpay live Route onboarding, GST treatment, actual refunds and settlements. These remain launch blockers.

## Next extraction steps

1. Store catalog, staff invitation and fulfilment actions into feature modules; introduce service/repository seams with transaction tests.
2. Platform onboarding and theatre activation including multi-store constraints and audit trails.
3. Payment adapter, immutable ledger, reconciliation and idempotency with provider-confirmed tax and transfer policy.
4. Route integration tests using isolated PostgreSQL and failure cases, then a full staging run.

## Developer rules

- Preserve versioned `/api/v1` contracts and run route-inventory tests on every change.
- Keep authorization server-side and consistently enforce `store_id` tenancy.
- Never trust amounts, user roles or theatre IDs from browser requests.
- Don't run production migrations in each service process.
- Don't turn on live payments until Razorpay Route approval, finance/tax review and signed test evidence are available.
