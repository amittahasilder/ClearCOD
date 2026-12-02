# ClearCOD Production Release Blockers (Step 12A)

ClearCOD is **NOT YET APPROVED FOR REAL PRODUCTION FINANCIAL POSTING**. While the application, RBAC, HTTP security headers, and PostgreSQL security architecture are hardened and verified on the isolated `dev-migration-test` branch, the following **5 concrete release blockers** MUST be resolved before deploying to production:

---

## Blocker 1 — Unvalidated Real Courier Formats & Contractual Fee Rules (Financial Safety)
- **Status:** Intentionally Blocked (Fail-Closed in Production)
- **Details:** All current CSV imports, reconciliation runs, settlement batches, merchant receipts, and receipt allocations operate under `SYNTHETIC_TEST_V1` / development rules. Real courier statement schemas (e.g., Steadfast, Pathao, RedX, Paperfly) and contractual COD/delivery/return/weight fee schedules have not been formally verified against real merchant contracts.
- **Safeguard in Place:** Both `evaluateSyntheticImportPolicy` (`SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`) and `evaluateLegacyAllocationReleasePolicy` (`LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION`) fail closed with HTTP `403` when `NODE_ENV=production`. Zero database rows have `eligible_for_real_* = true`.
- **Exit Criteria:** Signed-off courier adapters, validated contractual fee engine, and end-to-end financial reconciliation sign-off on real anonymized merchant statements.

## Blocker 2 — Production Database Credential Rotation & Secret Management
- **Status:** Pending Production Ops Verification
- **Details:** Development branch (`dev-migration-test`) credentials for `clearcod_owner`, `clearcod_app`, and `clearcod_auth` were rotated and verified in Step 10A.0. Production (`ep-billowing-glade` or final production cluster) credentials must be independently rotated, isolated from dev credentials, and injected exclusively via a managed secret store (never `.env` files on disk).
- **Exit Criteria:** Verified independent credential rotation on production roles, TLS `verify-full` connectivity check, and zero shared secrets between dev and prod.

## Blocker 3 — Production Email Transport Provisioning
- **Status:** Pending Infrastructure Setup
- **Details:** Development and integration tests use local `.tmp-email-capture` email capture, which is strictly blocked in `NODE_ENV=production` (returns `503`). Without a live SMTP/Resend transport, email verification, team invitations, and password reset emails cannot be delivered in production.
- **Exit Criteria:** Provisioned production transactional email provider with verified domain SPF/DKIM/DMARC records and successful end-to-end delivery test.

## Blocker 4 — Distributed API Rate Limiting for Multi-Instance Production
- **Status:** Architectural Gap for Horizontal Scaling
- **Details:** Authentication rate limiting is already PostgreSQL-backed (`auth.rate_limit`), but application-level write rate limiting (`src/server/api/rate-limit.ts`) currently uses an in-memory `Map`. In serverless or multi-replica deployments, per-instance memory buckets can be bypassed by distributing requests across replicas.
- **Exit Criteria:** Replace the in-memory store with a shared Redis / Upstash rate limiter with atomic sliding-window counters and fail-closed/alerted behavior.

## Blocker 5 — Production Backups (PITR), Monitoring & Incident Alerting
- **Status:** Pending Production Ops Setup
- **Details:** No automated production Point-in-Time Recovery (PITR) restore drill, external centralized audit log forwarding, or real-time alerting (5xx spikes, repeated `403 INVALID_ORIGIN` / `401` spikes, DB pool exhaustion) has been provisioned yet.
- **Exit Criteria:** Verified PITR restore drill with documented RPO/RTO, centralized log sink with secret redaction, and on-call security/availability alerting.
