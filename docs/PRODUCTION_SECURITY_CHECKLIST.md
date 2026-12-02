# ClearCOD Production Security Checklist (Step 12A)

This checklist MUST be verified and signed off before any production deployment. Items marked `[ ]` are currently blocked or pending production infrastructure provisioning (see [`docs/RELEASE_BLOCKERS.md`](./RELEASE_BLOCKERS.md)).

## 1. Environment, Secrets & Transport
- [x] `.env.local` and `.env.migration.local` are `.gitignore`d and untracked in Git.
- [x] Zero secrets, private keys, or Neon tokens (`npg_*`) exist in Git history.
- [x] Runtime (`clearcod_app`, `clearcod_auth`) and migration (`clearcod_owner`) credentials are strictly separated.
- [x] TLS `verify-full` (`rejectUnauthorized: true`, TLS 1.3) enforced on all PostgreSQL connections.
- [ ] **Production Credential Rotation Verified:** Confirm all production Neon roles (`clearcod_owner`, `clearcod_app`, `clearcod_auth`) have unique, freshly rotated production secrets stored in a secret manager (never shared with dev branches).
- [ ] **Production `BETTER_AUTH_SECRET` & `BETTER_AUTH_URL`:** High-entropy (>= 64 char) production secret and canonical `https://` origin configured.

## 2. HTTP & Browser Security
- [x] Global HTTP security headers configured in `next.config.ts` (`CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`).
- [x] `Strict-Transport-Security` (`max-age=63072000; includeSubDomains; preload`) enabled automatically when `NODE_ENV=production`.
- [x] `X-Powered-By` header disabled (`poweredByHeader: false`).
- [x] `Cache-Control: private, no-store` enforced on all 45 API routes (including `/api/auth/[...all]`).
- [x] Same-origin CSRF guard active on 100% of state-changing API endpoints.
- [x] Open-redirect validation active on auth callbacks and password reset redirects.

## 3. Authentication, Authorization & Rate Limiting
- [x] Email verification required (`requireEmailVerification: true`), auto-sign-in disabled, session revocation on password reset enabled.
- [x] Public self-signup disabled outside local dev (`disableSignUp: !isLocalDevOnly`).
- [x] DB-backed Better Auth rate limiting active (`auth.rate_limit`).
- [x] Deny-by-default multi-tenant RBAC verified in both application services and PostgreSQL `SECURITY DEFINER` gateways.
- [ ] **Production Email Transport:** Configure verified SMTP or Resend credentials with SPF/DKIM/DMARC; confirm test-capture remains disabled in production.
- [ ] **Distributed API Rate Limiter:** Replace in-memory `src/server/api/rate-limit.ts` with Redis / Upstash before running multiple production instances.

## 4. Database & Financial Integrity
- [x] All 17 tenant-scoped public tables have `RLS` + `FORCE RLS` enabled.
- [x] All 52 `SECURITY DEFINER` functions owned by dedicated `NOLOGIN NOSUPERUSER NOBYPASSRLS` roles with pinned `search_path` and `PUBLIC`/`clearcod_auth` `EXECUTE` revoked.
- [x] `clearcod_app` has zero direct `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` privileges on financial and operational tables.
- [x] Zero `CASCADE DELETE` foreign keys; `audit_logs` is append-only.
- [x] Exactly 13 permanent ClearCOD database roles; 0 temporary roles.
- [x] Production fail-closed release guards active for both synthetic workflows (`SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`) and legacy receipt allocations (`LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION`).
- [ ] **Real Courier Validation:** Complete formal validation of real Bangladesh courier CSV/API statement formats and contractual fee rules before enabling real production financial posting.

## 5. Operations, Backups & Observability
- [ ] **Automated Backups & PITR Restore Drill:** Verify Neon Point-in-Time Recovery (PITR) and document RPO/RTO restore test.
- [ ] **Monitoring & Alerting:** Configure structured log aggregation, 5xx/401/403 anomaly alerts, and DB connection pool saturation alarms.
- [ ] **CI Dependency & Secret Scanning:** Enable automated `npm audit`, secret scanning, and `test:security-hardening` in CI/CD before production release.
