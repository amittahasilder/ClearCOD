# ClearCOD Production Release Blockers (Step 12A)

ClearCOD is **NOT YET APPROVED FOR REAL PRODUCTION FINANCIAL POSTING**. While the application, RBAC, HTTP security headers, and PostgreSQL security architecture are hardened and verified on the isolated `dev-migration-test` branch, the following **5 concrete release blockers** MUST be resolved before deploying to production:

---

## Blocker 1 — Unvalidated Real Courier Formats & Contractual Fee Rules (Financial Safety)
- **Status:** Intentionally Blocked (Fail-Closed in Production); **Step 13A Courier Research, Canonical Gap Analysis & Evidence Checklist Completed (`docs/COURIER_INTEGRATION_READINESS_REPORT.md`) — Awaiting Authorized Anonymized Merchant Evidence**
- **Details:** Step 13A evaluated Pathao Courier, Steadfast Courier, REDX, and Paperfly from official/public documentation. Across all four couriers, line-by-line COD settlement CSV/Excel column schemas and merchant-specific contractual fee schedules are gated behind authenticated merchant dashboards and remain **`UNVERIFIED`**. All four adapters (`PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, `PAPERFLY_SETTLEMENT`) remain `NOT_VALIDATED`, and all current workflows operate strictly under synthetic/development rules.
- **Safeguard in Place:** Both `evaluateSyntheticImportPolicy` (`SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`) and `evaluateLegacyAllocationReleasePolicy` (`LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION`) fail closed with HTTP `403` when `NODE_ENV=production`. Zero database rows have `eligible_for_real_* = true`.
- **Exit Criteria:** Project owner provides authorized, anonymized merchant evidence per [`docs/REAL_COURIER_EVIDENCE_CHECKLIST.md`](./REAL_COURIER_EVIDENCE_CHECKLIST.md), followed by validated real courier adapter implementation, independent contractual fee engine, and end-to-end financial sign-off (Step 13B+).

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

## Blocker 5 — Production Offsite Encrypted Backups, Hosted Monitoring & External Incident Alerting
- **Status:** **Isolated Neon PITR Restore Drill VERIFIED PASS (Step 12C.2B — `docs/PITR_RESTORE_DRILL_REPORT.md`)**; **Production Offsite Encrypted Logical Backup Automation, Hosted Log Sink & External Alerting PENDING**
- **Details:** `GET /api/health/live`, `GET /api/health/ready`, sanitized structured diagnostic logging, low-cardinality monitoring hooks, bounded PostgreSQL pool timeouts, and an isolated Neon PITR restore drill (`clearcod-dr-source` -> `clearcod-dr-recovery-v2` at `2026-12-03T06:36:00Z`, 13/13 checks PASS in `1.66s`) are complete and verified. Remaining production ops tasks are automated encrypted offsite logical backups (`pg_dump` + WORM bucket), production Neon PITR plan retention, hosted log aggregation, and external alerting.
- **Exit Criteria:** Provision automated encrypted offsite backups, configure production Neon Launch/Scale PITR retention, connect hosted log sink with secret redaction, and verify production on-call alerting.
