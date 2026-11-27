# Cinezo — Security, maintainability and Railway deployment release candidate

## Scope of this update

**Source baseline:** `Cinezo_Requirements_and_Reporting_Upgrade.zip` (latest available project).
**Confirmed operating decisions:** One GitHub monorepo, three independently deployed Railway application services, Railway PostgreSQL, manual production release approval, controlled 4–10 theatre rollout. **Updated 25 Nov 2026:** Cinezo is a subscription product; each theatre takes payments in its **own** Razorpay account (no Route, no transfers, no commission), so Route approval is no longer needed.

### Changes made

- Created `apps/api/src/middleware/requestSecurity.ts`: testable mutation-origin, host and session-cookie parsing rules. Existing cookie-based sessions, role checks, DB rate limits and TOTP remain unchanged.
- API now creates a request ID for all requests, rejects malformed cross-origin mutation requests without throwing, optionally enforces the canonical Host via `PUBLIC_API_HOST`, and trusts only one edge proxy hop in non-local environments.
- `CINEZO_API_ONLY=1` disables frontend static-file serving on independently deployed API service, while preserving backward compatibility for combined local preview.
- API and worker run TypeScript through `tsx` at runtime, so `tsx` is a **runtime** dependency (production `npm ci` omits dev dependencies).
- Added separate production-oriented Dockerfiles for web, API, worker. Web container is Nginx plus compiled React assets, proxying `/api/v1/` to Railway-private API. API and worker are not given public domains.
- Added release boundary tests and CI step. **Production live payments remain deliberately blocked** by the existing preflight; do not bypass this.

## Deploy layout and configuration

For each Railway service, use the **repository root `/`** as build context and select its Dockerfile in the service's build settings. Do not use `infra/Dockerfile` for the new split services.

| Railway service | Dockerfile | Start | Required variables / notes |
|---|---|---|---|
| cinezo-web | `infrastructure/docker/web.Dockerfile` | Container default (Nginx port 8080) | `CINEZO_API_HOST`=private hostname of API service (e.g. `cinezo-api.railway.internal`), `CINEZO_API_PORT=3100`, `PORT=8080`; only public service |
| cinezo-api | `infrastructure/docker/api.Dockerfile` | Container default | `APP_ENV=staging`, `PAYMENTS_MODE=razorpay-test`, `DATABASE_URL` from PostgreSQL private connection, `BIND_HOST=0.0.0.0`, `PORT=3100`, `CINEZO_API_ONLY=1`, `PUBLIC_API_HOST` (exact public hostname), `PILOT_SECRET`, `CINEZO_SECRETS_KEY` (base64, 32 bytes), `MFA_ENCRYPTION_KEY` (hex, 32 bytes), `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `METRICS_TOKEN`; optional `REDIS_URL`, `SENTRY_DSN`. See `.env.staging.example`. There are no platform Razorpay keys: preflight rejects them |
| cinezo-worker | `infrastructure/docker/worker.Dockerfile` | Container default | Same `APP_ENV`, `PAYMENTS_MODE`, `DATABASE_URL`, `PILOT_SECRET`, `CINEZO_SECRETS_KEY`, `MFA_ENCRYPTION_KEY`; no public domain |
| cinezo-postgres | Railway PostgreSQL | Managed | Private database; restrict exposure, configure automated backup and tested restore |

**Important:** Railway config-as-code conventions are changing in late 2026; use dashboard settings or current Railway Infrastructure-as-Code rather than adding old `railway.json` files. Disable automatic production deployments where manual approval is required. Verify that no connected GitHub integration bypasses the approval gate.

### Domain and proxy

Point `app.cinezo.in` (or public `cinezo.in` if used directly) at the web service. The Nginx reverse proxy serves React and sends `/api/v1/*` to the private API with original Host and cookies. API's `PUBLIC_API_HOST` should be the *exact* public web host including port if any, with no scheme. The API origin check is applied to that forwarded host. Do not publicly expose the backend service; `/metrics` also requires a bearer token.

`CINEZO_API_HOST` is a trusted internal hostname, **not** a URL and not an untrusted user input. Confirm Railway's currently assigned private hostname and actual port in its dashboard. Session cookies use SameSite=Strict and Secure outside fixture mode. Browser redirects and cookies should be retested under the actual HTTPS domain.

### Staging deployment order

1. Push to private GitHub repository and require CI on pull requests.
2. Provision PostgreSQL and configure backups and least-privilege connection access.
3. Configure secrets in Railway staging environment (never commit `.env`).
4. Run `npm run release:preflight` for staging.
5. Execute **one serialized migration** using `npm run db:migrate` in a Railway pre-deploy or temporary migration job; keep API and worker startup migrations disabled outside `APP_ENV=local`. Snapshot database first. Review SQL for forward-only compatibility before every change.
6. Deploy API and worker to private network; then deploy web and set the public domain. Confirm frontend-to-API proxy path, session cookies and health checks.
7. Create the first Cinezo admin with `scripts/provision-staff.mts` (`STAFF_ROLE=admin`; it prints an authenticator URI to deliver privately). Everyone else joins by **invite link**: the admin onboards a theatre and gets its admin's link; the theatre admin invites managers, kitchen staff and runners from *People*. Admins and managers enrol an authenticator app while accepting.
8. Each pilot theatre connects its Razorpay **test** keys under *Payments* and adds the webhook URL shown there in its Razorpay dashboard (enable QR Codes for counter UPI).
9. Test one order per fulfilment mode, counter UPI QR and cash sales, webhook retries/duplicates, refunds from the theatre account, permissions, tenant boundaries, interruptions and mobile browsers.
10. Verify monitoring/alerts, access logs, backups and a database restore drill (restored theatre credentials need the same `CINEZO_SECRETS_KEY`). Write rollback and incident response contacts.
11. Require a human production approval after staging checks and Razorpay live acceptance for the per-theatre model. Do not enable `APP_ENV=production` while the existing live payment preflight blocks it; the block is intentional.

### Production launch gates — currently NOT cleared

- Razorpay live acceptance for theatres' own accounts; advisor sign-off on Cinezo storing theatre API keys (sealed with `CINEZO_SECRETS_KEY`) and a key-rotation process; tax/legal treatment of the subscription confirmed.
- Live payment capture, per-theatre webhook idempotency, refunds and disputes from theatre accounts, and counter UPI QR validated with real payments.
- Full application lint/typecheck/build/unit/integration/E2E/security checks pass on actual deployment artifacts.
- Authentication, CSRF, privilege escalation, IDOR/cross-tenant access, brute-force and rate-limit tests executed.
- Confirm all theatre activation workflows and report accuracy; sign-off by business and finance owners.
- Load testing and recovery: simulate peak interval orders, workers crashing and database restoration.

### Verification status in this delivery

- New boundary tests: executed with Node 22 experimental TS stripping.
- Release preflight tests: executed.
- Nginx generated configuration: syntactically validated on available Nginx installation.
- Full `npm ci`: **timed out** in this environment. Thus no valid claim for successful full build, E2E tests or Docker build.
- Railway deployment: **not executed**. Production payment preflight remains blocked intentionally.

### Maintainability: subsequent refactor boundaries

Current `apps/api/src/app.ts` remains large. Break it down incrementally with contract and regression tests. Recommended migration order: read-only reporting, store/theatre routes, staff admin auth, order/fulfilment, finally payment/settlement. Keep existing `/api/v1` endpoints compatible while moving routes into `routes`, `service`, `repository` modules; do not duplicate financial ownership across services. Separate microservices only after domain contracts, ownership and distributed failure handling are tested.

**No score of 10/10 is warranted yet.** This is a targeted infrastructure and request-security improvement, not full microservice extraction or a live-payment approval.
