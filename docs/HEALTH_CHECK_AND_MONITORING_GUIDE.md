# ClearCOD Health Check & Monitoring Guide (Step 12C.1)

## 1. Health Check Endpoints

| Endpoint | Purpose | External Dependencies | Success (`200`) | Failure (`503`) | Caching |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET /api/health/live` | Liveness probe (container/orchestrator restart signal) | **None** | `{ "status": "alive", "timestamp": "..." }` | Never (unless runtime dead) | `private, no-store` |
| `GET /api/health/ready` | Readiness probe (load-balancer traffic gating) | Bounded DB `SELECT 1` + Redis `PING` (parallel, `2500 ms` max) + Email config check (**never sends email**) | `{ "status": "ready", "timestamp": "...", "checks": { "database": "ok", "rateLimit": "ok", "email": "configured" } }` | `{ "status": "not_ready", ... }` | `private, no-store` |

### Public Response Security Rules
- Neither endpoint exposes hostnames, Neon/Upstash endpoints, database versions, role names, credentials, or stack traces.
- Both endpoints echo safe `X-Request-Id` correlation headers (replacing unsafe/malformed values) and return `405 Method Not Allowed` for non-`GET` methods.
- `/api/health/ready` **never sends an email**; it validates email transport configuration offline only.

## 2. Recommended Production Alert Thresholds (Pending External Alerting Provisioning)
1. **Critical — Readiness Failure:** `/api/health/ready` returns `503` for 2 consecutive probes (60s).
2. **Critical — Database / Redis Dependency Failures:** Any sustained spike in `dependencyFailures.database` or `dependencyFailures.redis` (`> 5` events/min).
3. **Warning — Rate-Limit Surge:** `http429Count` spikes above baseline (potential credential stuffing or scraping).
4. **Warning — Email Provider Errors:** `dependencyFailures.email_provider > 0` during production auth/invitation windows.
5. **Warning — Financial Gateway Errors:** Repeated `financialGatewayErrors` (`RECEIPT_OVER_ALLOCATION`, `LOCK_TIMEOUT`, `SERIALIZATION_FAILURE`).
