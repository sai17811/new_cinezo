# Cinezo backend maintainability — incremental refactor

## Scope and guardrails

This change starts from `Cinezo_Backend_Security_Deployment_Upgrade.zip` and preserves existing public routes, database schema, operational/payment behavior, and deployment contracts. No migration, API version bump, or new external dependencies are introduced.

## Actual changes

- `apps/api/src/security/accessControl.ts`: session lookup, owner/kitchen/runner membership authorization, finance/platform roles, and database-backed authentication throttling. All use the previous queries and `Problem` responses.
- `apps/api/src/routes/reportRoutes.ts`: owner-authorized JSON reporting and CSV export.
- `apps/api/src/middleware/apiErrorHandler.ts`: centralized error mapping and sanitized API responses.
- `apps/api/src/utils/eventStream.ts`: SSE subscription and connection lifecycle.
- `apps/api/src/app.ts`: integrates these modules. Its size was reduced from 1,096 to about 963 lines; most order/payment routes still live here and need further extraction.
- `tests/api-routes.manifest.json`, `tests/backend-maintainability.test.mjs`: preserve route inventory and structural security invariants.

## Regression and deployment procedure

1. Run `npm ci` with a supported Node version and a fully functioning npm registry.
2. Run `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:boundary`, `npm run test:integration`, and `node --test tests/backend-maintainability.test.mjs`.
3. Test login/MFA, store access isolation, reporting CSV, customer QR ordering, refund/settlement authorization, and SSE after starting PostgreSQL.
4. Deploy to Railway **staging** first. Apply migrations with the existing explicit migration job. Verify existing dashboard, owner, finance, kitchen and runner journeys before any approved production release.
5. Keep the live Razorpay payment safety block intact until Route approval and acceptance tests.

## Verification limitations in this environment

The existing dependency install is incomplete (notably Express and Node type declarations). The full build, integration tests, browser tests, and live database were **not** verified. Dependency-free TypeScript syntax checks and API route-inventory comparisons are separate, weaker checks and do not certify runtime compatibility.

## Further backend refactor work

After all tests pass with a complete dependency tree, extract order/customer routes, staff auth routes, theatre administration, finance and payment adapters individually into domain modules. Use explicit typed service contracts, a transaction boundary for state changes, structured audit logging, and security tests for every privileged route. Keep payments and settlements in one auditable domain until their distributed consistency guarantees are tested. Avoid simultaneously rewriting the database and introducing microservices.
