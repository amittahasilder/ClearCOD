# ClearCOD Threat Model (Step 12A)

## 1. System Overview & Trust Boundaries

ClearCOD is a multi-tenant Cash-on-Delivery (COD) financial reconciliation platform for Bangladesh e-commerce merchants. Financial amounts are stored exclusively as exact integer poisha (`BIGINT`) with immutable audit trails.

### Primary Trust Boundaries
1. **Browser <-> Next.js App Router (Untrusted Client Boundary):** All cookies, query params, JSON bodies, headers (`Origin`, `X-Request-Id`, `Idempotency-Key`), and uploaded CSV files are untrusted.
2. **Next.js Server <-> Better Auth (`clearcod_auth` / `auth` schema):** Authentication identity is strictly isolated from business data (`public` schema). `clearcod_auth` has zero execute privileges on financial gateways.
3. **Next.js Server <-> PostgreSQL (`clearcod_app` / `public` schema):** Runtime queries execute under `clearcod_app` (`NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, read-only `SELECT` under `FORCE RLS`) and mutate state exclusively through vetted `SECURITY DEFINER` gateways owned by isolated `NOLOGIN` definer roles.
4. **Development / Synthetic Sandbox <-> Production Financial Posting:** Synthetic CSV adapters (`SYNTHETIC_TEST_V1`), synthetic reconciliation/settlement/receipt/allocation workflows, and unvalidated legacy receipt allocations are strictly isolated from production via server-side fail-closed policies and database provenance triggers.

---

## 2. STRIDE Threat Analysis & Mitigations

| Threat Category | Concrete Attack Scenario | Current Mitigation | Residual Risk / Follow-Up |
| --- | --- | --- | --- |
| **Spoofing** | Forged session cookies, unverified email login, or spoofed `organizationId` / `actorUserId` in API body. | Better Auth opaque DB-backed sessions (`httpOnly`, `sameSite=lax`, `cookieCache=false`), `requireEmailVerification=true`, server-derived `organizationId`/`actorUserId` re-verified inside PostgreSQL gateways. | Production SMTP/Resend transport must be configured before launch (`RELEASE_BLOCKERS.md`). |
| **Tampering** | Client-supplied settlement totals, negative COD charges, concurrent over-allocation race, or direct SQL mutation. | All settlement items & totals derived inside DB from immutable reconciliation snapshots; `CHECK` constraints + triggers enforce non-negative fees and no over-allocation; advisory locks + `FOR UPDATE` prevent races; `clearcod_app` has zero direct DML; `audit_logs` is append-only. | Real courier contractual fee rules must be formally validated before enabling real production posting. |
| **Repudiation** | Disputed financial allocation, discrepancy review, or membership role change without an audit trail. | Atomic transactional writes to `public.audit_logs` inside every `SECURITY DEFINER` gateway with actor user ID, org ID, request ID, and immutable timestamps; `DELETE`/`UPDATE` blocked by triggers. | Centralized external SIEM/log retention pipeline needed before production launch. |
| **Information Disclosure** | Cross-tenant data leak via missing `WHERE` clause, browser/proxy caching of financial JSON, or verbose SQL error leakage. | PostgreSQL `FORCE RLS` bound to transaction-local `app.current_org_id` on all 17 tenant tables; `Cache-Control: private, no-store` on all 45 API routes (including `/api/auth/*`); sanitized error envelopes; `X-Powered-By` disabled. | Ensure reverse proxy / CDN respects `private, no-store` and `Vary: Cookie`. |
| **Denial of Service** | Credential stuffing, verification email spam, oversized CSV upload, or lock contention. | DB-backed Better Auth rate limits (`auth.rate_limit`), strict CSV byte/row/column limits, bounded concurrency retry on `40001`/`40P01`/`55P03`, statement timeouts. | App-level API rate limiter (`src/server/api/rate-limit.ts`) is currently in-memory; replace with distributed Redis store for multi-instance production. |
| **Elevation of Privilege** | `VIEWER`/`OPERATIONS` invoking finance endpoints, suspended member acting during role revocation race, or `SECURITY DEFINER` search_path hijacking. | Deny-by-default RBAC matrix checked in both Next.js and PostgreSQL under shared `clearcod:org-team:<org_id>` advisory lock; all 52 `SECURITY DEFINER` functions have pinned `search_path`, dedicated `NOLOGIN NOBYPASSRLS` owners, and `PUBLIC`/`clearcod_auth` `EXECUTE` revoked. | Periodic quarterly review of DB role grants and migration PRs. |

---

## 3. Supply Chain & Client-Side Security Controls
- **Clickjacking / Framing:** Blocked by `X-Frame-Options: DENY` and CSP `frame-ancestors 'none'`.
- **MIME Sniffing & XSS:** Blocked by `X-Content-Type-Options: nosniff`, `Content-Security-Policy` (no `'unsafe-eval'` in production, `object-src 'none'`, `base-uri 'self'`), and zero unsafe DOM sinks (`dangerouslySetInnerHTML`/`eval`).
- **CSV Formula Injection:** Neutralized in `sanitizeCsvCell` for all exported reports.
- **Dependency Hygiene:** `npm audit` verified at `0` critical and `0` high vulnerabilities after patching `cross-spawn`.
