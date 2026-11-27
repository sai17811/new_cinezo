# Cinezo internal security review — 23 November 2026

**Scope:** API (`apps/api`), domain logic (`packages/core`), database (`packages/db`), web app (`apps/web`), nginx gateway (`infrastructure/nginx`), dependencies.
**Type:** internal code review with automated regression tests. **This is not an independent penetration test** — see *Still required* below.

## Summary

| Result | Count |
|---|---|
| Issues found and fixed | 4 |
| Known-vulnerable dependencies (`npm audit`, prod + dev) | 0 |
| Controls checked and confirmed | 20 |
| New regression tests | 3 (2 unit, 1 integration) |

## Issues found and fixed

| # | Severity | Issue | Fix | Test |
|---|---|---|---|---|
| 1 | Medium | **Account enumeration by timing.** `/login` returned immediately for unknown emails but ran scrypt (~100 ms) for real ones, so response time revealed which staff emails exist. A malformed stored hash could also throw a 500. | Unknown emails are compared against a real decoy scrypt hash (`decoyHash()`); `matches()` never throws and checks lengths before `timingSafeEqual`. | `request-security.test.mjs`, integration *security hardening* |
| 2 | Medium | **No HSTS from Express.** nginx sent it, but the documented first staging deploy serves Express directly. | Express sends `Strict-Transport-Security` whenever `APP_ENV` is not `local`; added `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` and a wider `Permissions-Policy` in both Express and nginx. | Integration *security hardening* |
| 3 | Low | **`/metrics` bearer token compared with `!==`** (timing side channel). | Compared as SHA-256 digests with `timingSafeEqual`. | Integration *security hardening* |
| 4 | Low | **Customer issue reports were unthrottled**, so one tracking link could flood a store. | 5 reports per order and 30 per IP per 10 minutes. | Integration *security hardening* (6th report → 429) |

Also fixed earlier in this release: nginx static-file `add_header` silently dropped every security header (CSP, HSTS, X-Frame-Options) on JS/CSS/images — caching now uses `expires`, which keeps them.

## Controls confirmed

- **Authorization:** every store route resolves the staff session from the database and checks `memberships` for that store and role; platform routes check `platform_roles`. Roles and store ownership are never taken from the browser. Refunds, order actions, issues, menu, runners and seats are all scoped to the route's store.
- **Sessions:** 32-byte random tokens stored only as hashes; `httpOnly`, `SameSite=Strict`, `Secure` outside local mode, scoped to `/api/v1`, 8-hour expiry; logout and session listing/revocation; password reset revokes all sessions.
- **Passwords:** scrypt with per-user salt; 12–200 characters for invites and resets; constant-time comparison.
- **MFA:** TOTP required for owners and platform roles outside local mode; seeds encrypted with AES-256-GCM; replay blocked by `last_totp_step`.
- **Brute force:** database-backed throttles on sign-in (per IP and per account), invites, password reset, checkout, collection codes and issue reports.
- **Reset and invite tokens:** 32 random bytes, stored hashed, single use, 15-minute reset expiry.
- **CSRF:** `SameSite=Strict` cookies plus an `Origin`/`Host` check on every mutating request.
- **Injection:** all SQL is parameterised; the only interpolated SQL fragments are fixed constants. CSV exports neutralise spreadsheet formulas.
- **XSS:** React escaping throughout; no `dangerouslySetInnerHTML` or `innerHTML` in application code; strict CSP (`script-src 'self'` + Razorpay/Turnstile, `object-src 'none'`, `frame-ancestors 'none'`).
- **Payments:** Razorpay webhook signatures verified with HMAC + `timingSafeEqual`; amounts and receipts re-checked against the order; production checkout refused by the release preflight until a reviewed live configuration exists.
- **Errors and telemetry:** clients get generic messages with a request ID; Sentry events are scrubbed of request, user, breadcrumbs and extras.
- **Request limits:** JSON bodies capped at 20 kB (webhooks 256 kB); `x-powered-by` disabled; optional `PUBLIC_API_HOST` enforcement.
- **Local-only features:** sign-in codes (`/login/code`), test payments and sample data only work when `APP_ENV=local` **and** `PAYMENTS_MODE=fixture`; the codes live only in the preview process's memory. Tested: the route returns 404 otherwise.

## Still required before real customers (cannot be done in code)

1. **Independent penetration test** of a staging deployment, focused on: tenant isolation between stores, session and MFA flows, the payment and webhook path, refund and settlement logic, rate-limit bypass behind the real proxy, and the admin control center.
2. Secrets in a managed store (Railway or similar), with rotation of any credentials that were ever embedded in the old prototype.
3. TLS, WAF/edge rate limiting and alerting on the real domain; log retention and an incident runbook.
4. Provider-side review of the Razorpay live configuration and webhook secret handling.

## Re-running these checks

```powershell
npm.cmd audit
npm.cmd run lint
npm.cmd run test:boundary
npm.cmd run test:integration
```
