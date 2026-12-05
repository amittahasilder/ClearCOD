# ClearCOD v1.0.0 — Buyer Installation & Troubleshooting Guide

> **Platform Verification Status:**
> - **Windows 10/11 (PowerShell / Node.js v20+ / `npm.cmd`):** **TESTED & VERIFIED** on the reference development workstation.
> - **macOS & Linux (bash/zsh / `npm`):** Standard Node.js/PostgreSQL commands are provided below, but **macOS and Linux clean-machine installs have NOT been executed in this release (`PENDING`)**.
> - **Clean Buyer-Owned Cloud Provisioning:** Fresh installation against a brand-new buyer-owned PostgreSQL/Upstash/Resend account has **NOT** been executed in this release (`PENDING` — buyer must supply their own isolated credentials).

---

## 1. Prerequisites
- **Node.js `>= 20.x`** (`node -v`) and `npm`
- **PostgreSQL `16–18`** (recommended: [Neon Serverless PostgreSQL](https://neon.tech/) — free tier works for development; any standard PostgreSQL 16–18 with TLS `verify-full` is supported)
- **Optional for Distributed Rate Limiting:** [Upstash Redis](https://upstash.com/) (required in `NODE_ENV=production`; local development supports explicit in-memory mode)
- **Optional for Real Email Delivery:** [Resend](https://resend.com/) (required in `NODE_ENV=production`; local development supports isolated `.tmp-email-capture` mode)

---

## 2. Step-by-Step Local Installation

### Step 1: Extract & Install Dependencies
**Windows (PowerShell):**
```powershell
Expand-Archive -Path clearcod-v1.0.0.zip -DestinationPath clearcod
cd clearcod
npm.cmd ci
```

**macOS / Linux (Untested in release — standard Node workflow):**
```bash
unzip clearcod-v1.0.0.zip -d clearcod
cd clearcod
npm ci
```

### Step 2: Configure Environment Files (Placeholders Only)
Copy the example templates — **never commit `.env.local` or `.env.migration.local` to Git**:
```bash
# macOS / Linux
cp .env.example .env.local
cp .env.migration.example .env.migration.local
```
```powershell
# Windows PowerShell
Copy-Item .env.example .env.local
Copy-Item .env.migration.example .env.migration.local
```

Fill in `.env.migration.local`:
```env
DATABASE_URL_UNPOOLED=postgresql://<owner_role>:<owner_password>@<your-direct-pg-host>/clearcod?sslmode=verify-full
```

Fill in `.env.local`:
```env
DATABASE_URL=postgresql://<app_role>:<app_password>@<your-pooled-pg-host>/clearcod?sslmode=verify-full
AUTH_DATABASE_URL=postgresql://<auth_role>:<auth_password>@<your-pooled-pg-host>/clearcod?sslmode=verify-full
BETTER_AUTH_SECRET=<generate-at-least-32-random-characters>
BETTER_AUTH_URL=http://127.0.0.1:3001
EMAIL_TRANSPORT=test-capture
CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT=true
EMAIL_FROM="ClearCOD Security <no-reply@clearcod.local>"
CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT=true
CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX=<your-production-db-host-prefix>
```

*(Optional white-label & UX overrides: set `NEXT_PUBLIC_APP_NAME`, `NEXT_PUBLIC_LOGO_URL`, `NEXT_PUBLIC_FAVICON_URL`, `NEXT_PUBLIC_DEFAULT_THEME=light|dark|system`, and `NEXT_PUBLIC_DEFAULT_LOCALE=en|bn|zh-CN` — see `docs/CUSTOMIZATION_GUIDE.md`.)*

*(Optional cloud services: add `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` for live Redis rate limiting, and `RESEND_API_KEY` for Resend email testing — see `docs/UPSTASH_REDIS_SETUP_GUIDE.md` and `docs/RESEND_EMAIL_SETUP_GUIDE.md`.)*

### Step 3: Run Migrations & Verify Database
```bash
# Apply all 28 forward-only SQL migrations
npx drizzle-kit migrate

# Verify TLS verify-full connectivity & credential separation
npm run db:check

# Verify least-privilege runtime role permissions
npm run db:verify-role

# Verify schema, FKs, triggers, and migration history
node scripts/db-verify-schema.ts
```
*(On Windows PowerShell, use `npm.cmd` and `npx.cmd`.)*

### Step 4: Start the Development Server & Explore Synthetic Demo
```bash
npx next dev -H 127.0.0.1 -p 3001
```
- **Landing Page:** `http://127.0.0.1:3001/`
- **Instant Interactive Synthetic Demo (no login required):** `http://127.0.0.1:3001/demo`
- **Health Probes:** `http://127.0.0.1:3001/api/health/live` & `/api/health/ready`

---

## 3. Troubleshooting Common Issues
- **`EMAIL_SERVICE_UNAVAILABLE (503)` on Signup/Reset:** Confirm `EMAIL_TRANSPORT=test-capture`, `CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT=true`, and `BETTER_AUTH_URL=http://127.0.0.1:3001` in `.env.local` (in `NODE_ENV=production`, `test-capture` is intentionally forbidden; configure `EMAIL_TRANSPORT=resend` + verified domain).
- **`RATE_LIMIT_SERVICE_UNAVAILABLE (503)` in Production Build (`next start`):** In `NODE_ENV=production`, ClearCOD intentionally forbids in-memory rate limiting. Configure `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
- **`permission denied for table orders (42501)`:** Expected security behavior for `clearcod_app` — all financial mutations MUST execute through `SECURITY DEFINER` gateways, never direct SQL DML.
- **Provisioning Scripts (`scripts/db-provision-*.ts`):** These scripts enforce strict dev-host guards (`REQUIRED_DEV_PREFIX` / `FORBIDDEN_PROD_PREFIX`). Update the guard prefix to match your buyer-owned dev host before running them on a new Neon project.
