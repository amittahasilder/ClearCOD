# ClearCOD Distributed Rate Limiting Architecture (Step 12B.1)

## 1. Overview & Goals

ClearCOD uses a server-only, distributed rate-limiting architecture (`src/server/rate-limit/` and `src/server/api/rate-limit.ts`) backed by **Upstash Redis** (`@upstash/redis` + `@upstash/ratelimit`) for production and multi-instance deployments, with an explicit local development/test in-memory mode (`MemoryRateLimitStore`) that is **strictly forbidden in production**.

Better Auth's PostgreSQL-backed rate limiter (`auth.rate_limit`) remains preserved and active on `/api/auth/*` as a complementary defense-in-depth layer.

---

## 2. Backend Selection & Fail-Closed Production Rules

Resolved centrally by `resolveRateLimitConfig(env)` in `src/server/rate-limit/engine.ts`:

| Environment | `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | `RATE_LIMIT_BACKEND` | Result |
| :--- | :--- | :--- | :--- |
| `NODE_ENV=production` | Valid HTTPS URL + token (>=16 chars) | unset or `upstash` | **Upstash Redis** (`slidingWindow`) |
| `NODE_ENV=production` | Missing / invalid | any | **Fail Closed (`503 RATE_LIMIT_SERVICE_UNAVAILABLE`)** |
| `NODE_ENV=production` | Any | `memory` | **Fail Closed (`503 RATE_LIMIT_SERVICE_UNAVAILABLE`)** — memory fallback strictly forbidden |
| `development` / `test` | Valid HTTPS URL + token | unset or `upstash` | **Upstash Redis** |
| `development` / `test` | Missing | unset or `memory` | **Explicit local `MemoryRateLimitStore`** |

### Critical SDK Timeout Override
By default, `@upstash/ratelimit` fails **open** when its `timeout` triggers by returning `{ success: true, reason: "timeout" }`. `UpstashRateLimitStore` explicitly checks `result.reason === "timeout"` AND enforces a bounded `Promise.race` timeout (`RATE_LIMIT_TIMEOUT_MS`, default `2000ms`, clamped `250–10000ms`), throwing a sanitized `503 RateLimitServiceUnavailableError` on any timeout, network error, or Redis outage. Zero credentials, URLs, or stack traces are exposed.

---

## 3. Privacy-Preserving Identities & Spoofing Resistance

- **Authenticated endpoints (`buildAuthenticatedRateLimitKey` / `buildUserRateLimitKey`):** Rate-limit keys are derived strictly from server-verified `organizationId` and `domainUserId` (and optional `resourceId`), hashed via HMAC-SHA256 (`BETTER_AUTH_SECRET`, truncated to 24 hex chars). Raw emails, UUIDs, and tokens are **never** stored in Redis keys.
- **Unauthenticated auth endpoints (`resolveUntrustedEdgeRateLimitKey`):** Arbitrary client-supplied `X-Forwarded-For` and `X-Real-IP` headers are **never trusted**. Only an operator-configured, allowlisted platform edge header (`CLEARCOD_TRUSTED_PROXY_HEADER` in `{cf-connecting-ip, x-vercel-forwarded-for, fly-client-ip, fastly-client-ip}`) is accepted; otherwise requests fall into a hashed route-scoped edge bucket (+ hashed normalized email when present) so rotating `X-Forwarded-For` cannot bypass limits.

---

## 4. Centralized Rate-Limit Policy Registry (`src/server/rate-limit/policies.ts`)

| Policy ID | Limit / Window | Scope | Rationale |
| :--- | :--- | :--- | :--- |
| `auth:sign-in` | 20 / 60s | Unauthenticated edge + hashed email | Credential stuffing protection; complements Better Auth DB limiter (10/60s). |
| `auth:sign-up` | 15 / 60s | Unauthenticated edge + hashed email | Registration flood & verification email quota protection. |
| `auth:verify-resend` | 10 / 60s | Unauthenticated edge + hashed email | Verification email resend cap; complements Better Auth DB limiter (3/60s). |
| `auth:password-reset-request` | 10 / 60s | Unauthenticated edge + hashed email | Password recovery email flood cap; complements Better Auth DB limiter (5/60s). |
| `auth:password-reset-confirm` | 15 / 60s | Unauthenticated edge | Reset token brute-force protection; complements Better Auth DB limiter (10/60s). |
| `team:invitation-create` | 15 / 60s | Authenticated org + user | Prevents workspace owners from flooding outbound invitation emails. |
| `team:invitation-resend` | 10 / 60s | Authenticated org + user + invitation | Limits invitation token rotation & resend volume. |
| `team:invitation-accept` | 15 / 60s | Authenticated user | Protects invitation token acceptance from brute-force probing. |
| `imports:preview` | 20 / 60s | Authenticated org + user | Protects CPU/memory during CSV parsing and validation. |
| `imports:commit` | 15 / 60s | Authenticated org + user | Bounds atomic multi-row CSV commit transactions. |
| `financial:allocation-write` | 40 / 60s | Authenticated org + user + receipt | Bounds receipt-to-settlement allocation lock contention. |
| `financial:settlement-write` | 20 / 60s | Authenticated org + user | Bounds settlement batch creation transactions. |
| `financial:receipt-write` | 30 / 60s | Authenticated org + user | Bounds merchant receipt recording writes. |
| `orders:write` | 60 / 60s | Authenticated org + user | Supports operational order entry while capping burst abuse. |
| `shipments:write` | 60 / 60s | Authenticated org + user | Supports courier/shipment updates while capping burst abuse. |
| `reconciliation:write` | 20 / 60s | Authenticated org + user | Protects DB from repeated heavy reconciliation snapshot runs. |
| `discrepancies:write` | 40 / 60s | Authenticated org + user | Caps rapid discrepancy review state transitions. |
| `reports:read` | 60 / 60s | Authenticated org + user | Protects analytical aggregation queries from rapid polling. |
| `reports:export` | 15 / 60s | Authenticated org + user | Tightly caps bulk CSV exports to prevent scraping & DB load. |
| `api:read-default` | 120 / 60s | Authenticated org + user | General authenticated read limit across list/detail endpoints. |

---

## 5. HTTP Error Semantics

- **Rate Limit Exceeded:** HTTP `429`, JSON `{ code: "RATE_LIMIT_EXCEEDED", message: "Too many requests. Please slow down and try again shortly." }`, header `Retry-After: <seconds>` (`>= 1`).
- **Redis Unavailable / Timeout / Missing Prod Config:** HTTP `503`, JSON `{ code: "RATE_LIMIT_SERVICE_UNAVAILABLE", message: "..." }` (sanitized, `Cache-Control: private, no-store`).
