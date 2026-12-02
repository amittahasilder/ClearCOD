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

## Blocker 3 — Production Email Provider Provisioning & Domain Verification (Resend)
- **Status:** Code Implemented & Mock-Verified (Step 12B.1); **Live Provider Provisioning & Domain Verification PENDING**
- **Details:** `ResendEmailTransport` (`src/server/email/resend-transport.ts`) with strict production config validation, trusted action URL checks, idempotency keys, bounded retries, HTML escaping, and acceptance-vs-delivery honesty is implemented and verified with mocked provider tests. However, `RESEND_API_KEY` and a verified custom sending domain (`EMAIL_FROM` with SPF, DKIM, DMARC) have not yet been provisioned by the project owner. Production signup and email-dependent operations remain fail-closed (`503`).
- **Exit Criteria:** Project owner completes [`docs/RESEND_EMAIL_SETUP_GUIDE.md`](./RESEND_EMAIL_SETUP_GUIDE.md), provisions scoped `RESEND_API_KEY` in the production secret manager, verifies SPF/DKIM/DMARC, and passes live end-to-end email verification & recovery tests.

## Blocker 4 — Live Upstash Redis Provisioning for Distributed Rate Limiting
- **Status:** Code Implemented & Mock-Verified (Step 12B.1); **Live Upstash Redis Provisioning PENDING**
- **Details:** Distributed rate limiting (`src/server/rate-limit/` using `@upstash/redis` + `@upstash/ratelimit`) with centralized policies, privacy-preserving hashed keys, spoofed `X-Forwarded-For` resistance, explicit SDK timeout fail-closed (`503`), and production rejection of in-memory fallback is implemented and verified with local & mocked tests. However, `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` have not yet been provisioned by the project owner.
- **Exit Criteria:** Project owner completes [`docs/UPSTASH_REDIS_SETUP_GUIDE.md`](./UPSTASH_REDIS_SETUP_GUIDE.md), provisions Upstash Redis credentials in the secret manager, and passes multi-instance live Upstash Redis verification tests.

## Blocker 5 — Production Backups (PITR), Monitoring & Incident Alerting
- **Status:** Pending Production Ops Setup
- **Details:** No automated production Point-in-Time Recovery (PITR) restore drill, external centralized audit log forwarding, or real-time alerting (5xx spikes, repeated `403 INVALID_ORIGIN` / `401` spikes, DB pool exhaustion) has been provisioned yet.
- **Exit Criteria:** Verified PITR restore drill with documented RPO/RTO, centralized log sink with secret redaction, and on-call security/availability alerting.
