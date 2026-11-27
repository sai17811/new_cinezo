# Cinezo production launch gate — 22 November 2026

**Release status: BLOCKED FOR REAL CUSTOMER PAYMENTS.** This document is based on the examined checkpoint and the implemented safeguards, not a certification. Do not accept real orders or payment credentials on a public production domain until all P0 gates below have evidence.

## P0 — do not launch before these are completed

| Gate | Current evidence | Acceptance required |
| --- | --- | --- |
| Live checkout | Each theatre connects its **own** Razorpay account in the theatre console; keys are sealed with `CINEZO_SECRETS_KEY` (`packages/core/src/secrets.ts`). `packages/core/src/gateway.ts` refuses live keys (`liveKeysAllowed()` is false) and production is refused by preflight. | Complete live acceptance with Razorpay for the per-theatre model, decide on API keys vs Razorpay partner OAuth, then deliberately enable live keys. Do **not** flip `liveKeysAllowed()` without that evidence. |
| Money flow | Decided: customers pay each theatre's own Razorpay account; Cinezo holds no order money, takes no commission and makes no transfers (that code was removed). Refunds and disputes run against the theatre's account; stuck refunds are retried or recorded by the theatre. | Reconcile captures → refunds → Razorpay reports → theatre bank statements for a pilot theatre; test failed refunds and disputes end to end; confirm with advisors that Cinezo storing theatre API keys is acceptable, and the key-rotation process. |
| Customer journey | Feature code, QR flows and tests exist; full real-device live browser validation not established. | Verify real seat QR → right store → authoritative cart → payment → verified webhook → kitchen → runner/pickup → delivery/receipt and support. |
| Admin onboarding | Cinezo onboards theatres; theatres add stores, runners, offers and their payment account themselves, gated by a setup checklist. Staff invitations by email are not built. | Verified theatre-admin invitation, payment connection, activation gating and seat setup all have passing end-to-end tests. |
| Security | No independent penetration test was supplied. | Verify staff MFA, access scopes, tenant isolation, origin/cookie handling, rate limiting, webhook signatures, secret exposure, least privilege, incident runbook; complete external security testing and remediation. |
| Operations | GitHub workflow exists; no evidence of live Railway deploy/restore drills. | Staging + production isolation, TLS, health alerts, Sentry, resource alerts, database backup + restore rehearsal, audit retention, rollback exercise, staffed on-call response. |
| Compliance | No signed provider/counsel approvals established. | Merchant contracts, fee/tax/invoicing treatment, refunds, privacy/consent, retention and provider policy all reviewed and approved for operating jurisdictions. |

## Changes made in this checkpoint

1. Added `scripts/release-preflight.mjs` as a fail-closed environment check. **`APP_ENV=production` always fails** until an intentionally reviewed implementation replaces the blocker. Do not bypass to process live money.
2. API and worker call the preflight before serving work.
3. Added unit tests for safe local, test staging, bad credentials and blocked production.
4. Added explicit `npm run db:migrate`; API/worker only auto-migrate in `local` mode, not staging/production. Production release process must run the migration job before starting new services.
5. Updated CI to include preflight unit tests.

## Local verification

```bash
npm ci
npm run check
npm run dev
```

`npm run dev` runs local disposable Postgres plus Vite frontend (5173), Express API (3100) and background worker. Test real browser journeys and staff accounts on actual devices. Do not use local fixture payments for public demo access.

## Staging release order

1. Provision Railway staging PostgreSQL, API, worker and a same-origin web gateway/reverse proxy. The present combined app may be deployed as a single web service for initial staging; independent web deployment requires new reverse-proxy configuration and browser verification.
2. Set `APP_ENV=staging`, `PAYMENTS_MODE=razorpay-test`, staging DB URL, `CINEZO_SECRETS_KEY` (32 random bytes, base64; keep it with the backup key, since sealed theatre credentials can't be read without it) and the other required environment secrets. Theatres then connect their own Razorpay **test** keys and set the per-theatre webhook URL shown in their console. No credentials in GitHub source or ZIP.
3. Run `npm run release:preflight` using the staging secret environment.
4. Run `npm run db:migrate` as a **single release job**, not concurrently across replicas.
5. Deploy API and worker; verify `/health/live`, `/health/ready`, test webhooks and customer journeys.
6. Complete P0 gate evidence, then write a controlled production rollout plan with emergency shutdown, refunds, reconciliation and human ownership.

## 10/10 scoring standard

No project can be declared 10/10 solely from source review. An evidence-based score requires passing compile/lint/unit/integration/E2E/performance runs; documented security threat model and independent testing; payment provider live acceptance and first controlled payout/bank reconciliation; observed operational dashboards; backup restore drill; and signed launch approval. The current package **does not** establish these.

## Audit limitations

The current environment did not provide a completed dependency installation, end-to-end browser run, production secrets, merchant verification data, live provider access, or a real Railway environment. Five new preflight unit tests passed using Node's built-in test runner; do not confuse this with a passing full application test suite.
