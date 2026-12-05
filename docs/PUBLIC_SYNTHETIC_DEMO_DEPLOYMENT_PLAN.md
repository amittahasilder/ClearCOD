# ClearCOD v1.0.0 — Safe Public Synthetic-Only Demo Deployment Plan

> **Purpose:** Safely host a public, read/sandbox-only demonstration of ClearCOD (`/`, `/demo`, Light/Dark/System themes, `en`/`bn`/`zh-CN` languages, and `Ctrl+K` navigation) **without** exposing private application APIs, development database credentials, authentication databases, or real financial workflows.
>
> **Status:** Architectural & operational deployment plan only. No cloud resources have been provisioned or deployed in this release.

---

## 1. Core Security Principle: Zero-Database, Static/Public-Only Isolation

Because ClearCOD's interactive synthetic demo (`/demo`) runs **100% in-memory in the browser** (`src/lib/reconciliation/fixtures.ts`, `calculations.ts`, `validation.ts`, `csv-export.ts`), a public portfolio or buyer-preview demo **does not need any PostgreSQL, Redis, Resend, or authentication credentials**.

### Mandatory Isolation Rules
1. **Never attach development or production database credentials** (`DATABASE_URL`, `AUTH_DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `DR_*`) to a public demo deployment.
2. **Never attach `RESEND_API_KEY`, `UPSTASH_REDIS_REST_TOKEN`, or `BETTER_AUTH_SECRET`** to a public static/demo host.
3. **Disable or block all private API & authenticated routes at the edge/proxy layer** when deploying as a public synthetic-only showcase:
   - **Allowlisted Public Routes ONLY:**
     - `/` (Landing page)
     - `/demo` (Interactive synthetic COD reconciliation sandbox)
     - `/api/health/live` (Static liveness probe, zero DB access)
     - Static assets (`/_next/static/*`, `/favicon.ico`)
   - **Blocked at Edge/WAF (return `404` or `403`):**
     - `/api/auth/*`, `/api/search`, `/api/orders/*`, `/api/shipments/*`, `/api/couriers/*`, `/api/imports/*`, `/api/reconciliation/*`, `/api/discrepancies/*`, `/api/settlements/*`, `/api/receipts/*`, `/api/receipt-allocations`, `/api/reports/*`, `/api/team/*`, `/api/organizations/*`, `/api/account/*`, `/api/invitations/*`
     - `/dashboard/*`, `/account`, `/onboarding`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`, `/invite/*`
4. **Enforce Existing Fail-Closed Guarantees:**
   - Even if an unblocked route were ever probed, `NODE_ENV=production` automatically blocks `SYNTHETIC_TEST_V1` CSV imports (`403`), blocks `test-capture` email transport (`503`), blocks in-memory rate-limit fallback (`503`), and refuses any unauthenticated `/api/*` call (`401`).

---

## 2. Recommended Deployment Architecture (Zero-Secret Public Demo)

```mermaid
flowchart LR
  Visitor["Public Visitor / Buyer"] -->|HTTPS + Edge WAF| Edge["CDN / Edge Proxy (Allowlist: /, /demo, /api/health/live)"]
  Edge -->|Allowed| DemoApp["ClearCOD Next.js Runtime (Zero DB / Zero Secrets)"]
  Edge -->|Blocked 404/403| Blocked["All /dashboard/*, /login, /api/* (except /api/health/live)"]
```

### Environment Variables Allowed on the Public Demo Host
Set **only** non-secret public branding variables:
```env
NODE_ENV=production
NEXT_PUBLIC_APP_NAME=ClearCOD
NEXT_PUBLIC_APP_TAGLINE="Courier COD Settlement Reconciliation"
NEXT_PUBLIC_DEFAULT_THEME=system
NEXT_PUBLIC_DEFAULT_LOCALE=en
```
*(No `DATABASE_URL`, no `AUTH_DATABASE_URL`, no `BETTER_AUTH_SECRET`, no `RESEND_API_KEY`, no `UPSTASH_*`.)*

---

## 3. Pre-Deployment Verification Checklist
1. Confirm `next.config.ts` security headers (`CSP`, `HSTS`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-Powered-By` disabled) are active on `/` and `/demo`.
2. Verify `GET /` and `GET /demo` return `HTTP 200` with zero database connections.
3. Verify `GET /api/search?q=test`, `GET /api/orders`, `GET /api/dashboard/summary`, and `POST /api/auth/sign-in/email` return `404`/`403` at edge (or `401`/`503` fail-closed at app layer).
4. Verify no dev/prod Neon endpoint hostnames, `.env*.local` files, or internal test accounts are present in the deployment bundle.
5. Verify Light, Dark, and System themes plus `English`, `বাংলা`, and `简体中文` work cleanly on `/` and `/demo` across desktop and mobile viewports.

---

## 4. What Requires Separate Full-Stack Provisioning (Not Part of Public Demo)
Hosting the **authenticated multi-tenant workspace** (`/login`, `/dashboard/*`, `/api/*`) requires a separate, isolated production environment provisioned by the buyer/owner with:
- Dedicated production PostgreSQL 16–18 with least-privilege roles (`clearcod_owner`, `clearcod_app`, `clearcod_auth`) and TLS `verify-full`
- Dedicated Upstash Redis instance for distributed rate limiting
- Verified custom domain on Resend (SPF/DKIM/DMARC)
- Automated encrypted offsite `pg_dump` backups and validated real courier adapters (`docs/RELEASE_BLOCKERS.md`)
