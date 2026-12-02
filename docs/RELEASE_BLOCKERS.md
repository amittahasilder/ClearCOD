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

## Blocker 3 — Production Custom Domain Email Verification & Delivery (Resend Dev Live-Verified in Step 12B.2B)
- **Status:** **Dev API Live-Verified (`onboarding@resend.dev` -> `delivered@resend.dev` — PASS)**; **Custom Domain SPF/DKIM/DMARC & Real Production Email Delivery PENDING**
- **Details:** `ResendEmailTransport` (`src/server/email/resend-transport.ts`) has been live-verified against the real Resend API in development using `onboarding@resend.dev` -> `delivered@resend.dev`: real provider acceptance (`accepted: true, delivered: false, deliveryStatus: "accepted_by_provider"`), live `Idempotency-Key` deduplication, sanitized `503` on invalid API key, bounded timeout `503`, and intact production fail-closed rejection of `onboarding@resend.dev` / `.local` / loopback / `test-capture` all passed. Custom sending domain verification (SPF, DKIM, DMARC), scoped production `RESEND_API_KEY` in a secret manager, and real production inbox delivery remain **PENDING**.
- **Exit Criteria:** Project owner completes [`docs/RESEND_EMAIL_SETUP_GUIDE.md`](./RESEND_EMAIL_SETUP_GUIDE.md), verifies a custom sending domain (SPF/DKIM/DMARC), provisions a domain-scoped production `RESEND_API_KEY` in the secret manager, and passes real production inbox delivery verification.

## Blocker 4 — Production Upstash Redis Provisioning (Dev Live-Verified in Step 12B.2A)
- **Status:** **Dev Live-Verified (`clearcod-dev-redis`, Singapore — PASS)**; Production Secret-Manager Provisioning **PENDING**
- **Details:** Distributed rate limiting (`src/server/rate-limit/` using `@upstash/redis` + `@upstash/ratelimit`) has now been live-verified against the real Upstash Redis dev database `clearcod-dev-redis` (Singapore): HTTPS `PING -> PONG`, atomic 12-request concurrent enforcement (`429` + `Retry-After`), cross-instance shared counters across two independent Next.js servers (`:3001` + `:3002`), tenant isolation, TTL expiration, and unreachable-endpoint sanitized `503` fail-closed behavior all passed. A separate dedicated **production** Upstash Redis instance must still be provisioned in the production secret manager before launch.
- **Exit Criteria:** Provision a dedicated production Upstash Redis instance (`docs/UPSTASH_REDIS_SETUP_GUIDE.md`), store `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` in the production secret manager, and confirm live production health.

## Blocker 5 — Production Backups (PITR), Hosted Monitoring & External Incident Alerting
- **Status:** **Health Probes, Structured Logging, Alert Hooks (Step 12C.1) & Backup/DR Architecture + `dr:verify` Script (Step 12C.2A) Ready**; **Isolated PITR Restore Drill (Step 12C.2B), Offsite Encrypted Backup Automation, Hosted Log Sink & External Alerting PENDING**
- **Details:** `GET /api/health/live`, `GET /api/health/ready`, sanitized structured diagnostic logging, low-cardinality monitoring hooks, bounded PostgreSQL pool timeouts, Backup/DR architecture docs, and the reusable `npm.cmd run dr:verify` script (`scripts/dr-verify-recovery.ts`) are complete. However, actual isolated PITR branch restore execution (`clearcod-dr-source` -> `clearcod-dr-recovery` with measured RTO/RPO), automated encrypted offsite logical backups, hosted log aggregation, and external alerting remain **PENDING**.
- **Exit Criteria:** Complete Step 12C.2B isolated PITR restore drill with measured RTO/RPO, provision automated encrypted offsite backups, connect hosted log sink with secret redaction, and verify production on-call alerting.
