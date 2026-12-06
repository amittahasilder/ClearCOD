# ClearCOD — Cash-on-Delivery (COD) Financial Reconciliation Platform

- **Live Synthetic Demo (Vercel):** https://clearcod.vercel.app (Interactive Demo: https://clearcod.vercel.app/demo/)
- **Live Full-Stack Online Sandbox (Vercel + Isolated Neon):** https://clearcod-sandbox.vercel.app (Google OAuth Allowlisted Login: https://clearcod-sandbox.vercel.app/login)
- **Author & GitHub Profile:** [@amittahasilder](https://github.com/amittahasilder)
- **Repository:** https://github.com/amittahasilder/ClearCOD

> **Portfolio Prototype Notice:** ClearCOD is a full-stack fintech engineering portfolio project and functional **synthetic-data SaaS prototype** built to demonstrate defense-in-depth PostgreSQL security, exact integer-poisha financial reconciliation, multi-tenant RBAC, distributed rate limiting, observability, and disaster recovery engineering. Real Bangladesh courier integrations, commercial deployment, and real financial posting are intentionally disabled (fail-closed in production) and deferred to a future SaaS launch.

---

## Business Problem & Solution

E-commerce merchants in Bangladesh rely heavily on Cash-on-Delivery (COD) couriers. Reconciling what a merchant **expects** to receive (Order COD minus agreed delivery, return, COD, and adjustment charges) against what a courier **reports** in settlement statements—and what actually arrives in the merchant's **bank or MFS (bKash/Nagad)** account—is error-prone when managed in spreadsheets.

**ClearCOD** solves this with a strict, auditable, multi-tenant reconciliation ledger:
- Stores all financial amounts as exact 64-bit PostgreSQL `BIGINT` **poisha** (`1 BDT = 100 poisha`)—zero floating-point drift, verified beyond `Number.MAX_SAFE_INTEGER`.
- Strictly separates **Merchant Expected COD**, **Courier-Reported Statements**, **Immutable Reconciliation Snapshots**, **Settlement Batches**, **Merchant Bank/MFS Receipts**, and **Receipt-to-Settlement Allocations**.
- Never trusts client-supplied financial totals, actor IDs, or organization IDs—all financial mutations execute through hardened PostgreSQL `SECURITY DEFINER` gateways with atomic `audit_logs`, durable SHA-256 idempotency, and advisory-lock concurrency protection.

---

## Application Preview (Synthetic Data)

### Landing Page (Light, EN)
![ClearCOD Landing Page](docs/screenshots/landing-desktop.png)

### Landing Page (Dark, বাংলা)
![ClearCOD Landing Page Dark Bengali](docs/screenshots/landing-dark-bn.png)

### Command Palette (`Ctrl+K`, Dark, 简体中文)
![ClearCOD Command Palette Chinese](docs/screenshots/landing-dark-zh-cmdk.png)

### Interactive Public Synthetic Demo (`/demo` — Light & Dark)
![ClearCOD Interactive Public Demo](docs/screenshots/demo-desktop.png)
![ClearCOD Interactive Public Demo Dark](docs/screenshots/demo-dark-desktop.png)

### Authentication (`/login`)
![ClearCOD Sign In](docs/screenshots/login-desktop.png)

---

## Implemented Features

- **Theme System, Multilingual UI & Enterprise UX:** Full **Light / Dark / System** mode (zero-flash pre-hydration), built-in **English (`en`)**, **Bengali (`bn`)**, and **Simplified Chinese (`zh-CN`)** with `Geist`, `Noto Sans Bengali`, and `Noto Sans SC` (SIL OFL 1.1), tenant-isolated RBAC global search (`GET /api/search`), `Ctrl+K` / `Cmd+K` Command Palette, accessible toasts, confirmation dialogs, skeleton loading, and env-configurable white-label branding.
- **Public Landing & Interactive Synthetic Demo (`/`, `/demo`):** Instant hands-on COD reconciliation demo with CSV formula-safe export and zero private data exposure.
- **Authentication & Identity Isolation:** Better Auth with PostgreSQL-backed sessions (`auth` schema isolated from `public`), mandatory email verification, password reset with session revocation, DB-backed auth rate limits, and immutable `auth.user -> public.users` identity mapping.
- **Multi-Tenant Organizations & 5-Role RBAC:** `OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, and `VIEWER` with deny-by-default server & PostgreSQL permission enforcement, team invitations with token rotation/revocation, and suspension guards.
- **Orders, Couriers & Shipments:** Full CRUD & lifecycle management with optimistic locking, exact `BIGINT` poisha validation, settlement-link deletion protection, and immutable audit trails.
- **CSV Import Preview & Atomic Commit (`SYNTHETIC_TEST_V1`):** Strict UTF-8 RFC-4180 parser, binary/formula-injection protection, HMAC-SHA256 tamper-proof preview confirmation tokens, exact-file SHA-256 & business-event deduplication, and fail-closed rejection of unvalidated real courier formats.
- **Reconciliation Engine & Discrepancy Management:** Independent expected-vs-reported calculation, immutable reconciliation snapshots, evidence-backed discrepancy classification, and auditable review workflow.
- **Settlements, Merchant Receipts & Payment Allocation:** Snapshot-derived synthetic settlements, merchant bank/MFS receipt recording, concurrent over-allocation-proof receipt allocation gateway with durable idempotency, and provenance isolation (`eligible_for_real_* = false`).
- **Financial Reports & CSV Exports (`/dashboard/reports`):** Overview, couriers, shipments, discrepancies, settlements, receipts, outstanding balances, native SVG visualizations, and formula-neutralized CSV exports.
- **Production-Grade Hardening & Operations:** Global HTTP security headers (`CSP`, `HSTS`, `X-Frame-Options: DENY`, `nosniff`, `Permissions-Policy`), distributed **Upstash Redis** rate limiting (fail-closed `503` on timeout/outage, spoofed `X-Forwarded-For` resistance), **Resend** transactional email transport (acceptance vs delivery honesty, idempotency, bounded retries), `GET /api/health/live` & `GET /api/health/ready`, sanitized structured diagnostic logging, low-cardinality metrics hooks, and verified **Neon PITR** disaster recovery runbooks & verification scripts.

---

## Technology Stack

- **Framework:** Next.js `16.4.6` (App Router, Turbopack, React `19.3`, TypeScript `5`)
- **Styling & Design System:** Tailwind CSS `4`, Geist typography, enterprise deep navy (`#0B1B34`) & blue accent (`#1D4ED8`)
- **Database & ORM:** PostgreSQL `18.7` (Neon Serverless), Drizzle ORM `0.45`, `pg` (TLS 1.3 `sslmode=verify-full`)
- **Authentication:** Better Auth `1.7` (DB-backed sessions & rate limits in isolated `auth` schema)
- **Distributed Rate Limiting:** `@upstash/redis` + `@upstash/ratelimit` (sliding window, fail-closed)
- **Transactional Email:** `resend` SDK (production) + isolated local `.tmp-email-capture` (dev/test)
- **Testing & QA:** Node.js native test runner (`node --test`), ESLint `9`, TypeScript strict mode, headless Chromium CDP Browser QA

---

## System Architecture

```mermaid
flowchart LR
  Browser["Browser (Desktop / Tablet / Mobile)"] -->|HTTPS + CSP + Same-Origin CSRF| NextApp["Next.js 16 App Router (Server & API Routes)"]
  NextApp -->|Auth & Sessions| BetterAuth["Better Auth (clearcod_auth -> auth.*)"]
  NextApp -->|Distributed Rate Limits| Upstash["Upstash Redis (Fail-Closed 503)"]
  NextApp -->|Transactional Emails| Email["Resend API / Local test-capture"]
  NextApp -->|Read-Only SELECT under FORCE RLS + SECURITY DEFINER Gateways| AppDB["PostgreSQL 18.7 (clearcod_app -> public.*)"]
  AppDB -->|Immutable Audit Trail| Audit["public.audit_logs (Append-Only)"]
```

---

## Database & Security Architecture Overview

- **18 public tables**, **5 auth tables**, **28 forward-only SQL migrations (`0000`–`0027`)**, **103 public indexes**, **54 composite tenant foreign keys**, **0 `CASCADE DELETE` FKs**, **41 triggers**.
- **13 permanent least-privilege PostgreSQL roles** (`clearcod_owner`, `clearcod_app`, `clearcod_auth`, plus 10 dedicated `NOLOGIN NOSUPERUSER NOBYPASSRLS` definer roles).
- **`FORCE RLS`** enabled on all 17 tenant-scoped public tables (`public.users` is a global identity map unreadable by `clearcod_app`).
- **52 `SECURITY DEFINER` functions**, 100% owned by isolated `NOLOGIN NOBYPASSRLS` roles, 100% with pinned `search_path`, and `PUBLIC`/`clearcod_auth` `EXECUTE` revoked.
- `clearcod_app` has **zero direct `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`** privileges on core financial and operational tables.

---

## Financial Reconciliation Workflow

```mermaid
flowchart TD
  A["1. Merchant Orders & Shipments (Expected COD)"] --> B["2. Courier Statement Import Preview (CSV + HMAC Token)"]
  B --> C["3. Atomic Import Commit (Immutable Source Rows)"]
  C --> D["4. Independent Reconciliation Run (Expected vs Courier Reported)"]
  D --> E["5a. Discrepancy Review Queue"]
  D --> F["5b. Settlement Batch Creation (Derived from Snapshot)"]
  F --> G["6. Merchant Bank/MFS Receipt Recording"]
  G --> H["7. Concurrency-Safe Receipt Allocation & Financial Reports"]
```

---

## Local Installation & Setup

### Prerequisites
- Node.js `>= 20` (tested on Node `v26.13.1`)
- PostgreSQL `18` (e.g., an isolated Neon development branch)

### 1. Clone & Install Dependencies
```bash
git clone <your-repo-url>
cd clearcod
npm install
```

### 2. Configure Environment Variables (Placeholders Only)
Copy `.env.example` to `.env.local` and `.env.migration.example` to `.env.migration.local` (both are Git-ignored):

| Variable | File | Purpose |
| :--- | :--- | :--- |
| `DATABASE_URL` | `.env.local` | Restricted pooled `clearcod_app` PostgreSQL URL (`sslmode=verify-full`) |
| `AUTH_DATABASE_URL` | `.env.local` | Restricted pooled `clearcod_auth` PostgreSQL URL (`sslmode=verify-full`) |
| `DATABASE_URL_UNPOOLED` | `.env.migration.local` | Direct unpooled `clearcod_owner` URL for migrations/audits only |
| `BETTER_AUTH_SECRET` | `.env.local` | Random 32+ character signing secret |
| `BETTER_AUTH_URL` | `.env.local` | Local loopback origin (e.g. `http://127.0.0.1:3001`) |
| `EMAIL_TRANSPORT` | `.env.local` | `test-capture` (local dev/test only) or `resend` (production) |
| `CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT` | `.env.local` | `true` in isolated local dev/test only (forbidden in production) |
| `EMAIL_FROM` | `.env.local` | Sender identity (`ClearCOD Security <no-reply@clearcod.local>` in dev) |
| `RESEND_API_KEY` | `.env.local` | Optional Resend API key (`re_...`, server-only) |
| `UPSTASH_REDIS_REST_URL` | `.env.local` | Optional Upstash Redis HTTPS REST URL (required in production) |
| `UPSTASH_REDIS_REST_TOKEN` | `.env.local` | Optional Upstash Redis REST token (required in production) |
| `CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT` | `.env.local` | `true` in local dev/test only (forbidden in production) |

### 3. Database Provisioning & Verification
```bash
npx drizzle-kit migrate
npm run db:check
npm run db:verify-role
node scripts/db-verify-schema.ts
```

### 4. Start Development Server
```bash
npx next dev -H 127.0.0.1 -p 3001
```
Open `http://127.0.0.1:3001` (landing page) or `http://127.0.0.1:3001/demo` (public interactive demo).

---

## Testing Commands & Verified Results

| Suite | Command | Verified Result |
| :--- | :--- | :--- |
| Offline Unit & Mock Tests | `npm test` | **67 PASS**, 0 FAIL, 1 PENDING (prod custom email domain) |
| Core & Security Integration Suites (20 suites) | `node --test --test-concurrency=1 tests/integration/*.integration.test.ts` (excl. external provider suites) | **165 PASS**, 0 FAIL |
| Live Upstash Redis Dev Verification | `npm run test:upstash:live` | **5 PASS**, 0 FAIL |
| Live Resend Dev Verification (Sandbox Sink) | `npm run test:resend:live` | **5 PASS**, 0 FAIL, 1 PENDING (prod custom domain) |
| Isolated Neon PITR Recovery Verification | `npm run dr:verify` | **13 / 13 PASS** (`docs/PITR_RESTORE_DRILL_REPORT.md`) |
| Static Analysis & Build | `npm run lint` / `npx tsc --noEmit` / `npm run build` | **0 errors**, **70 / 70 routes** |

---

## Folder Structure

```text
clearcod/
├── docs/                  # Architecture, security, DR, courier research & QA reports
│   └── screenshots/       # Verified synthetic-data UI screenshots
├── drizzle/migrations/    # 29 forward-only PostgreSQL migrations (0000–0028)
├── scripts/               # DB checks, role/schema verifiers, benchmarks & DR scripts
├── src/
│   ├── app/               # Next.js 16 App Router pages & 47 REST API routes
│   ├── components/        # Enterprise UI components & SVG financial charts
│   ├── lib/               # Canonical CSV model, reconciliation engine, RBAC & validators
│   └── server/            # Auth, DB pools, distributed rate limiter, email, observability & services
└── tests/                 # Offline unit tests & 22 live integration suites
```

---

## Documentation & Commercial Starter-Kit Guides

- **Changelog:** [CHANGELOG.md](CHANGELOG.md) (`v1.0.0`)
- **Buyer Installation & Troubleshooting:** [docs/BUYER_INSTALLATION_GUIDE.md](docs/BUYER_INSTALLATION_GUIDE.md)
- **Customization & White-Label Guide:** [docs/CUSTOMIZATION_GUIDE.md](docs/CUSTOMIZATION_GUIDE.md)
- **Complete Feature Specification:** [docs/PRODUCT_FEATURES.md](docs/PRODUCT_FEATURES.md)
- **Third-Party License & IP Review:** [docs/THIRD_PARTY_LICENSE_REVIEW.md](docs/THIRD_PARTY_LICENSE_REVIEW.md)
- **Security Audit & Threat Model:** [docs/SECURITY_AUDIT_REPORT.md](docs/SECURITY_AUDIT_REPORT.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md)
- **Final Release & QA Reports:** [docs/FINAL_RELEASE_REPORT.md](docs/FINAL_RELEASE_REPORT.md), [docs/FINAL_QA_REPORT.md](docs/FINAL_QA_REPORT.md)

---

## Known Limitations & Future SaaS Roadmap

- **Synthetic Data Only:** Real Bangladesh courier adapters (`Pathao`, `Steadfast`, `REDX`, `Paperfly`) are intentionally `NOT_VALIDATED` pending authorized anonymized merchant statements and contractual fee schedules (`docs/COURIER_INTEGRATION_READINESS_REPORT.md`).
- **Production Infrastructure Deferred:** Custom email domain SPF/DKIM/DMARC verification, separate production Upstash/Neon credentials, automated offsite encrypted `pg_dump` backups, and hosted log/alerting pipelines remain pending (`docs/RELEASE_BLOCKERS.md`, `docs/FUTURE_SAAS_ROADMAP.md`).
- **Online Sandbox Scope:** The live full-stack sandbox (`https://clearcod-sandbox.vercel.app`) uses isolated Neon PostgreSQL (`ap-southeast-1`), co-located Vercel Functions (`sin1`), PostgreSQL-backed atomic rate limiting (`RATE_LIMIT_BACKEND=postgres-sandbox`), and allowlisted Google OAuth. Outbound email registration, password reset, and team email invitations remain disabled on the sandbox until a custom Resend sender domain is verified.
- **Dev-Only Dependency Notice:** `npm audit` shows 0 critical and 0 high vulnerabilities; 4 moderate dev-only transitive advisories (`drizzle-kit -> esbuild <=0.24.2`) are non-runtime and tracked for upstream release.
