# ClearCOD — Full-Stack Online Sandbox Deployment Guide

> **Safety Invariant:** The existing static public demo at **https://clearcod.vercel.app** remains untouched and live until the separate full-stack sandbox (`https://clearcod-sandbox.vercel.app`) passes all security, authentication, RBAC, and functional verification checks.
>
> **Zero-Weakening Guarantee:** This deployment preserves mandatory email verification, PostgreSQL `FORCE RLS`, least-privilege roles (`clearcod_app` / `clearcod_auth`), TLS `verify-full`, Upstash Redis fail-closed rate limiting, and zero real-money posting (`eligible_for_real_* = false`).

---

## 1. Current Infrastructure Audit Summary

| Service | Current Status | Required Action for Isolated Online Sandbox |
| :--- | :--- | :--- |
| **Vercel (Hobby)** | Authenticated (`amittahasilder782-5622`, `hobby` plan). `clearcod` serves static demo (`https://clearcod.vercel.app`). Separate project `clearcod-sandbox` prepared. | Connect isolated env vars to `clearcod-sandbox` and deploy full-stack `main` branch. |
| **Neon PostgreSQL (Free)** | Only local dev branch (`ep-young-thunder-bi5ywtn5`) is configured in `.env.local`. **Must NOT be reused.** | Create a **new isolated Neon branch** (e.g., `clearcod-online-sandbox`), rotate passwords for `clearcod_app` & `clearcod_auth`, verify 28 migrations & TLS `verify-full`. |
| **Upstash Redis (Free)** | Only local dev Redis is configured in `.env.local`. Mandatory in `NODE_ENV=production` (memory fallback forbidden). | Create a **new isolated free Upstash Redis database** (`clearcod-online-sandbox`) and add `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` to Vercel. |
| **Resend (Free)** | `RESEND_API_KEY` exists locally, **but NO verified custom domain is configured**. `NODE_ENV=production` forbids `test-capture` and `onboarding@resend.dev`. | Verify a custom sending domain in **Resend Dashboard → Domains** (SPF, DKIM, DMARC) and set `EMAIL_TRANSPORT=resend` + `EMAIL_FROM="ClearCOD Sandbox <no-reply@yourdomain.com>"`. |

---

## 2. Required Environment Variables for `clearcod-sandbox` (Vercel Project Settings)

Configure these as **Encrypted/Sensitive** variables on the `clearcod-sandbox` Vercel project (never commit real values to Git):

```env
# 1. Isolated Neon Sandbox Database (pooled, least-privilege roles ONLY — NEVER clearcod_owner)
DATABASE_URL=postgresql://clearcod_app:<ROTATED_SANDBOX_APP_PASSWORD>@<SANDBOX_NEON_POOLED_HOST>/clearcod?sslmode=verify-full
AUTH_DATABASE_URL=postgresql://clearcod_auth:<ROTATED_SANDBOX_AUTH_PASSWORD>@<SANDBOX_NEON_POOLED_HOST>/clearcod?sslmode=verify-full
CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX=ep-billowing-glade

# 2. Better Auth (freshly generated 32+ byte random secret for sandbox)
BETTER_AUTH_SECRET=<NEW_32_PLUS_BYTE_RANDOM_SECRET>
BETTER_AUTH_URL=https://clearcod-sandbox.vercel.app

# 3. Resend Transactional Email (verified custom domain required in NODE_ENV=production)
EMAIL_TRANSPORT=resend
EMAIL_FROM="ClearCOD Sandbox <no-reply@yourdomain.com>"
RESEND_API_KEY=<SANDBOX_RESEND_API_KEY>
EMAIL_VERIFICATION_EXPIRES_IN=1800
PASSWORD_RESET_EXPIRES_IN=1800

# 4. Isolated Upstash Redis (mandatory for distributed rate limiting in NODE_ENV=production)
UPSTASH_REDIS_REST_URL=https://<SANDBOX_UPSTASH_HOST>
UPSTASH_REDIS_REST_TOKEN=<SANDBOX_UPSTASH_TOKEN>
CLEARCOD_TRUSTED_PROXY_HEADER=x-vercel-forwarded-for

# 5. Public White-Label / Theme / Locale Defaults
NEXT_PUBLIC_APP_NAME=ClearCOD
NEXT_PUBLIC_DEFAULT_THEME=system
NEXT_PUBLIC_DEFAULT_LOCALE=en
```

---

## 3. Important Architectural Decision: Synthetic CSV / Reconciliation in `NODE_ENV=production`

On Vercel, Next.js serverless functions **always run with `NODE_ENV=production`**.
Under ClearCOD's current strict production fail-closed policies (`src/server/services/import-preview-policy.ts`, `reconciliation-preview.ts`, `production-release-policy.ts`):
- **Works immediately in `NODE_ENV=production`:**
  - Registration, Email Verification, Login, Password Reset, Session Management
  - Workspace Onboarding, Multi-Workspace Switching, Team Invitations, 5-Role RBAC
  - Orders CRUD, Couriers CRUD, Shipments CRUD, Global Search (`/api/search`)
  - Reports, Light/Dark/System Themes, English / Bengali / Simplified Chinese UI
- **Intentionally blocked (`HTTP 403`) in `NODE_ENV=production`:**
  - `SYNTHETIC_TEST_V1` CSV import preview/commit (`SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`)
  - Synthetic reconciliation runs & discrepancy generation
  - Legacy/synthetic settlement & receipt allocation (`LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION`)

### Owner Decision Required (No Guards Weakened Without Explicit Approval)
To demonstrate **Synthetic CSV imports, Reconciliation, Discrepancies, Settlements, and Payment Allocation** on `clearcod-sandbox.vercel.app` while keeping real financial posting 100% fail-closed:
- **Option A (Strictest — Recommended for Default Production Posture):** Keep all `NODE_ENV=production` blocks unchanged (`403` on synthetic imports/allocations); use `/demo` for synthetic reconciliation calculations and the authenticated dashboard for Auth, Onboarding, Orders, Couriers, Shipments, Team/RBAC, Search, and Reports.
- **Option B (Explicit Scoped Online Sandbox Mode):** Only with explicit owner authorization, introduce a dedicated server-only `CLEARCOD_ONLINE_SANDBOX_MODE=true` flag strictly bound to the isolated sandbox host + prominent UI sandbox banner, permitting `SYNTHETIC_TEST_V1` workflows **exclusively** while keeping real courier adapters (`NOT_VALIDATED`) and `eligible_for_real_* = false` permanently locked.

---

## 4. Verification Gate Before Promoting or Linking Full-Stack Sandbox
1. `GET /api/health/live` & `GET /api/health/ready` return `HTTP 200` (verifying isolated Neon TLS `verify-full` + Upstash Redis PING + Resend config).
2. Full registration → real inbox verification email → login → `/account` → workspace onboarding flow passes end-to-end.
3. Orders, Couriers, Shipments, Global Search (`/api/search`), Team Invitations, 5-role RBAC denials, Light/Dark/System themes, and `en`/`bn`/`zh-CN` verified in live browser.
4. Confirm `https://clearcod.vercel.app` remains unaffected until all sandbox tests pass.
