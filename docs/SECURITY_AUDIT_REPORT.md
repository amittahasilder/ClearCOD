# ClearCOD Security Audit Report (Step 12A)

- **Audit Date:** 2026-12-02
- **Scope:** Full-stack Next.js 16.4.6 App Router application, Better Auth authentication & session layer, multi-tenant RBAC, 45 API routes, PostgreSQL 18.7 schema/RLS/SECURITY DEFINER architecture (18 public tables, 5 auth tables, 28 applied migrations), npm dependency tree, and secret/Git history hygiene.
- **Target Environment:** Isolated Neon development branch (`dev-migration-test`, `ep-young-thunder-bi5ywtn5`, database `clearcod`, TLS 1.3 `verify-full`). Production endpoint (`ep-billowing-glade`) was strictly untouched and rejected by automated guards.
- **Starting Git Checkpoint:** `a4755e8`

---

## 1. Executive Summary

ClearCOD demonstrates a strong defense-in-depth foundation across database isolation (`FORCE RLS` on all 17 tenant-scoped public tables, 52 `SECURITY DEFINER` gateways owned by dedicated `NOLOGIN NOSUPERUSER NOBYPASSRLS` roles with pinned `search_path`, zero direct DML for `clearcod_app`), strict integer `BIGINT` poisha financial arithmetic, same-origin CSRF enforcement across all state-changing API routes, and zero leaked secrets in tracked files or Git history.

The Step 12A audit identified **4 actionable findings** (1 High, 1 Medium, 1 Low, and 1 Critical dev-only transitive dependency) plus **5 formal production release blockers** documented in [`docs/RELEASE_BLOCKERS.md`](./RELEASE_BLOCKERS.md). All 4 code/dependency findings were remediated safely without weakening security controls, without `--force` upgrades, and without regressions.

---

## 2. Findings by Severity

| ID | Severity | Component | Finding | Status | Remediation |
| --- | --- | --- | --- | --- | --- |
| **SEC-12A-01** | **Critical (Dev-Only)** | `node_modules/cross-spawn` (via `eslint@9.39.5`) | `cross-spawn@7.0.6` vulnerable to Windows batch command injection (`GHSA-ghv9-86vm-4v8m`). Not bundled in production runtime, but active in local dev/CI linting. | **Fixed** | Upgraded non-breaking patch via `npm audit fix` (`cross-spawn` patched; 0 critical / 0 high vulnerabilities remain). |
| **SEC-12A-02** | **High** | `src/server/services/financial-allocation-gateway.ts` | While all synthetic workflows fail closed when `NODE_ENV === "production"`, `LEGACY_UNCLASSIFIED` receipt allocation had no explicit production release safeguard even though real courier formats and contractual fee rules are not yet validated. | **Fixed** | Added pure fail-closed `evaluateLegacyAllocationReleasePolicy` (`src/server/services/production-release-policy.ts`) returning `403 LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION` in production while preserving development/test behavior. |
| **SEC-12A-03** | **Medium** | `next.config.ts` | Application served zero global HTTP security headers (`Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, production `Strict-Transport-Security`) and exposed `X-Powered-By: Next.js`. | **Fixed** | Added `poweredByHeader: false` and `buildGlobalSecurityHeaders(process.env.NODE_ENV)` in `src/lib/security/http-headers.ts` wired into `next.config.ts`. Production CSP strips `'unsafe-eval'`, adds `upgrade-insecure-requests`, and enables 2-year HSTS. |
| **SEC-12A-04** | **Low** | `src/app/api/auth/[...all]/route.ts` | Out of 45 API routes, 44 enforced `Cache-Control: private, no-store` via `apiSuccess`/`apiError`, whereas the Better Auth catch-all handler relied on default response headers without explicit `Cache-Control: private, no-store` / `Pragma: no-cache`. | **Fixed** | Added `withPrivateNoStore(response)` wrapper on both `GET` and `POST` in `src/app/api/auth/[...all]/route.ts`, preserving all `Set-Cookie` headers while preventing proxy/browser caching of session and auth responses. |
| **SEC-12A-05** | **Moderate (Dev-Only, Accepted Risk)** | `drizzle-kit` -> `@esbuild-kit/*` -> `esbuild <=0.24.2` | `GHSA-67mh-4wv8-2f99` (esbuild dev server cross-origin read). Remediation requires `npm audit fix --force` downgrading `drizzle-kit` to `0.18.1` (breaking). | **Documented / Accepted (Dev-Only)** | `drizzle-kit` is a `devDependency` used strictly for offline schema tooling; `esbuild` dev server is never exposed or shipped in runtime builds. Tracked for future upstream `drizzle-kit` major release. |

---

## 3. Verified Passing Security Controls

### 3.1 Application & API Security
- **Static Sink Audit:** `0` occurrences of `dangerouslySetInnerHTML`, `innerHTML`, `eval(`, `new Function(`, or `rejectUnauthorized: false` across `src/` and `scripts/`.
- **CSRF / Same-Origin Guard:** 100% of state-changing API endpoints enforce `validateSameOriginRequest` (rejecting cross-origin requests with `403 INVALID_ORIGIN`) or Better Auth `trustedOrigins`.
- **Open Redirect Protection:** Auth `callbackURL` and `redirectTo` parameters reject external origins (`https://evil.example`, `//evil.example`) with `403`.
- **CSV Formula Injection Protection:** `sanitizeCsvCell` (`src/lib/reconciliation/csv-export.ts`) neutralizes leading `=`, `+`, `-`, `@`, `\t`, `\r`, `\n` payloads in all exported reports.
- **Error Sanitization:** API error envelopes (`src/server/api/http.ts`) return structured `{ ok: false, requestId, error: { code, message } }` payloads with zero stack trace, SQL, or secret leakage.

### 3.2 Authentication & RBAC
- **Better Auth Configuration (`src/server/auth/auth.ts`):** 32+ char `BETTER_AUTH_SECRET`, `requireEmailVerification: true`, `disableSignUp: !isLocalDevOnly`, `autoSignIn: false`, `revokeSessionsOnPasswordReset: true`, `cookieCache.enabled: false`, `httpOnly: true`, `sameSite: "lax"`, `useSecureCookies` in production, DB-backed rate limits in `auth.rate_limit`.
- **Multi-Tenant RBAC:** Server-side `requireOrganizationPermission` verifies live session, verified email, mapped domain identity, active organization membership, and explicit deny-by-default permissions across `OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, and `VIEWER`.

### 3.3 PostgreSQL Security Posture (Live Dev Branch Verified)
- **Transport:** TLS 1.3 (`encrypted=true`, `authorized=true`, `sslmode=verify-full`) on both pooled (`clearcod_app`) and direct (`clearcod_owner`) connections.
- **Credential Separation:** Runtime `.env.local` uses `clearcod_app` (and `clearcod_auth` for Better Auth); `.env.migration.local` uses `clearcod_owner`. Both files are `.gitignore`d and untracked.
- **RLS & FORCE RLS:** 17/17 tenant-scoped public tables have both `relrowsecurity = true` and `relforcerowsecurity = true`. Only `public.users` (global identity map, directly unreadable by `clearcod_app`) is global by design.
- **Least Privilege:** `clearcod_app` has `0` direct `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` privileges on core financial/operational tables (`orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, `receipt_allocations`, `audit_logs`, `reconciliation_runs`), `rolsuper=false`, `rolbypassrls=false`, `rolinherit=false`.
- **SECURITY DEFINER Hardening:** All 52 `SECURITY DEFINER` functions are owned by dedicated `NOLOGIN NOSUPERUSER NOBYPASSRLS` roles (`0` owned by `clearcod_owner` or superuser), 100% have pinned `search_path`, and `0` are executable by `PUBLIC` or `clearcod_auth`.
- **Provenance Isolation:** `0` rows across `reconciliation_runs`, `settlement_batches`, and `receipts` have `eligible_for_real_* = true`.
- **Role Hygiene:** Exactly `13` permanent ClearCOD database roles; `0` temporary or test roles.

### 3.4 Secret & Git History Hygiene
- `git ls-files "*.env*" ".env*"` returns only `.env.example` and `.env.migration.example`.
- Full Git history scan (`git log --all`) found `0` commits containing `npg_` tokens, private key headers (`BEGIN PRIVATE KEY` / `BEGIN RSA PRIVATE KEY`), AWS access keys (`AKIA...`), or tracked `.env.local` / `.env.migration.local` files.
