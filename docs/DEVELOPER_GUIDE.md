# Cinezo developer guide

## Start here

This repository is an **npm workspaces monorepo**, not a single-file application. Keep the repository as one GitHub repository; the directory boundaries are intentional.

### Requirements

- Node.js 24, npm, Git.
- For the disposable local fixture: embedded PostgreSQL must support the host operating system. The original checkpoint has only been verified on Linux, **not Windows**.
- For production-like development: PostgreSQL 18; Redis 7 when running the optional outbox.

### One-command local development

```bash
npm ci
npm run dev
```

One command runs the Vite frontend **http://127.0.0.1:5173**, Express API **http://127.0.0.1:3100**, disposable PostgreSQL (default port 54840), and background worker. The terminal prints a customer QR/seat URL, staff URL and fixture credentials. Test on port **5173**, not on the backend port. Vite forwards `/api/v1` and `/health` to Express. Stop with Ctrl+C. The database is reset each launch: **do not use this environment for persistent test records or real transactions**. Fixture payments and bank references are simulations.

The compiled single-port preview is still available:

```bash
npm run dev:preview
```

If disposable PostgreSQL cannot initialize on Windows, use WSL2 Ubuntu with Node 24; or use `infra/compose.yaml` and a persistent local PostgreSQL database with manually set environment variables and separate `pilot:api`/`pilot:worker` scripts. Note that persistent DB requires first-time provisioning and migrations. Do not commit environment files.

### Validation commands

```bash
npm run build
npm run lint
npm test
npm run test:integration
npm run test:e2e
```

E2E additionally needs Python, Playwright and Chromium. `npm run check` runs lint/build/legacy tests/integration tests. Testing requires working dependencies and a supported PostgreSQL runtime. None of the above is a substitute for real Razorpay test transactions and settlement verification.

## Repository map

```text
cinezo/
├── apps/
│   ├── web/                  # React customer, owner, staff and admin UI
│   │   ├── public/images/    # UI assets
│   │   ├── src/features/     # Screen modules (currently grouped by user role)
│   │   ├── src/shared/       # API client and shared frontend utilities
│   │   ├── src/main.tsx      # Frontend router and entry point
│   │   └── vite.config.ts    # Development server and API proxy
│   ├── api/src/             # Express HTTP routes and server entry
│   └── worker/src/          # Async processing, fulfilment and reconciliation
├── packages/
│   ├── db/                   # PostgreSQL pool, migrations and fixture seed
│   ├── core/                 # Business rules, authentication and payments
│   └── contracts/            # Shared request/response validation
├── scripts/                  # Local startup, imports, staff provision, backups
├── tests/                    # Integration, browser, load, visual suites
├── infra/                    # Docker and compose resources
├── docs/                     # Architecture, pilot gates and developer guidance
├── public/                   # LEGACY prototype static files, not current React UI
├── server.js                 # LEGACY SQLite prototype; only dev:legacy
├── *test.js                  # LEGACY test suite (preserved for regressions)
├── .github/workflows/        # GitHub CI checks
├── .env.example              # Env variable names only; no credentials
└── package.json              # Root workspace commands
```

### Rules for naming and new modules

- Folders: lowercase kebab-case when multiple words (`payment-reconciliation`).
- React components: PascalCase (`OrderTrackingPage.tsx`, `MenuItemCard.tsx`).
- Hooks: `useOrderStatus.ts` and functions/variables camelCase.
- Backend modules: descriptive kebab-case (`checkout-routes.ts`, `order-service.ts`, `refund-repository.ts`).
- Types: PascalCase; constants: SCREAMING_SNAKE_CASE; SQL migrations: monotonically numbered (`012_short_description.sql`).
- Separate HTTP routes, business rules, database queries and UI rendering. Do not add more endpoints to the existing oversized `apps/api/src/app.ts`; gradually extract them with regression tests.
- Use `@cinezo/*` workspaces for inter-package ownership; never duplicate the ledger or payment processing logic in UI handlers.

## PostgreSQL database

The database **already exists in source form**: `packages/db/migrations/001_pilot.sql` through `013_performance_indexes.sql`. Runtime local fixtures create PostgreSQL tables automatically. The important distinction is: migration code != a hosted, persistent production database. Set up dedicated staging and production PostgreSQL instances with backups, least-privilege DB users, connection TLS, monitoring and a restore drill before launch. Never point local fixture scripts at production.

## GitHub: one repository, clearly separated projects

From the `cinezo` folder:

```bash
git init
git add .
git status
git commit -m "chore: organize Cinezo monorepo and local development"
git branch -M main
git remote add origin https://github.com/YOUR_ORG/cinezo.git
git push -u origin main
```

Create an **empty** private GitHub repository first. Replace `YOUR_ORG` with your username/organization. If this project is already a Git repository, do not rerun `git init`; use your existing remote/branch. For subsequent changes: `git checkout -b feat/order-tracking`, commit, push, open a pull request. `.gitignore` excludes local environments, dependency folders and build output. Review `git status` for secrets before every commit. GitHub Actions runs checks on pushes and PRs.

Keep **one** GitHub repository for now. When deployed, create separate services from paths in this same repository: `apps/web` (static frontend), `apps/api` (backend), `apps/worker` (background jobs), plus PostgreSQL and optionally Redis. A monorepo does **not** mean frontend and backend must run on one production server.

## Production launch gates — not complete

1. Private staging domain and HTTPS, configured secrets, restricted CORS/origins and paid provider test accounts.
2. Actual Razorpay payment lifecycle verified: duplicate callbacks, failed payments, paid-but-order-not-created recovery, full/partial refunds, disputes, transfers and bank-level settlement proofs.
3. Theatre seller verification, payment terms, seller-specific commissions/GST calculation, refund liability and customer support policy approved.
4. Real infrastructure configuration: application logs, health/alerts, worker crash recovery, queues if needed, backups and a demonstrated restore.
5. Authorization and role isolation, data-retention/privacy compliance, load and mobile accessibility checks, on-call procedures.
6. Remove or isolate the legacy prototype before public deployment; keep legacy tests until its behavior is migrated and validated.

See `docs/BUILD_STATUS.md` and `docs/runbooks/PILOT.md` for checkpoint evidence and limitations.
