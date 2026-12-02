# ClearCOD Rate Limiting & Production Email Test Report (Step 12B.1)

- **Date:** 2026-12-02
- **Target Environment:** Isolated Neon PostgreSQL 18.7 dev branch (`dev-migration-test`, `ep-young-thunder-bi5ywtn5`, database `clearcod`, TLS 1.3 `verify-full`) + local loopback Next.js server (`http://127.0.0.1:3001`). Production untouched.

---

## 1. Clear Separation: Mocked / Local Tests vs Live External Provider Tests

| Test Category | Provider Mode | Result | Exact Count / Details |
| :--- | :--- | :--- | :--- |
| **Step 12B.1 Rate-Limit & Email Unit/Mock Suite** (`npm.cmd run test:rate-limit-email`) | **Offline + Controlled Provider Mocks** | **PASS** | **8 / 8 passed** (0 failed; 1 live-provider test intentionally skipped as `PENDING`) |
| **All Offline Unit Tests** (`npm.cmd test`) | **Offline + Controlled Provider Mocks** | **PASS** | **56 / 56 passed** (48 previous + 8 Step 12B.1; 1 live-provider test skipped as `PENDING`) |
| **Step 12B.1 Live HTTP Rate-Limit Integration** (`npm.cmd run test:rate-limit-email:live`) | **Local Loopback Server + Local Dev DB** | **PASS** | **1 / 1 passed** (verified 12 rotating spoofed `X-Forwarded-For` headers still hit `429` + `Retry-After` and zero account enumeration) |
| **Full Live Integration Regression (All 19 Suites)** (`node --test --test-concurrency=1 tests/integration/*.integration.test.ts`) | **Local Loopback Server + Isolated Neon Dev DB (`test-capture` email + local memory limiter)** | **PASS** | **160 / 160 passed** (159 previous + 1 Step 12B.1 live suite; 0 failed, 0 skipped) |
| **Live Upstash Redis Verification (Dev `clearcod-dev-redis`, Singapore)** (`npm.cmd run test:upstash:live`) | **Real External Upstash Redis (Dev)** | **PASS** | **5 / 5 passed** (HTTPS `PING -> PONG`, 12-request concurrent burst exact 5 allowed / 7 `429` + `Retry-After`, tenant isolation, 2s TTL expiration without `FLUSHDB`/`FLUSHALL`, unreachable endpoint sanitized `503` fail-closed) |
| **Live Two-Instance Shared Upstash Redis Verification** (`:3001` dev + `:3002` prod) | **Real External Upstash Redis (Dev)** | **PASS** | **PASS** — 10 sign-in requests on Instance A + 10 on Instance B allowed; request #21 on Instance B returned `429 RATE_LIMIT_EXCEEDED` with `Retry-After: 38` despite rotating spoofed `X-Forwarded-For` headers |
| **Live Production Upstash Redis Secret-Manager Provisioning** | **Real Production Upstash Redis** | **PENDING** | Dev Upstash verified; separate production Upstash database + secret-manager injection still required before prod launch |
| **Live Resend Development API Verification (`onboarding@resend.dev` -> `delivered@resend.dev`)** (`npm.cmd run test:resend:live`) | **Real External Resend API (Dev Sandbox Sink)** | **PASS (Dev Only)** | **5 / 5 passed, 1 skipped (PENDING)** — verified real Resend provider acceptance (`accepted: true, delivered: false, deliveryStatus: "accepted_by_provider"`, real Resend `messageId`), live `Idempotency-Key` deduplication (identical `messageId`), sanitized `503` on invalid API key (zero key leak), bounded timeout `503`, and production fail-closed rejection of `onboarding@resend.dev` / `.local` / loopback / `test-capture`. Local `test-capture` workflow preserved. |
| **Live Production Custom Domain Email Delivery & SPF/DKIM/DMARC Verification** | **Real Production Custom Domain** | **PENDING / BLOCKED** | Awaiting custom domain purchase/DNS setup (SPF, DKIM, DMARC) and real production inbox delivery verification (`docs/RESEND_EMAIL_SETUP_GUIDE.md`). **NOT marked PASS.** |

---

## 2. Detailed Verification Matrix

| Gate | Command | Result | Details |
| :--- | :--- | :--- | :--- |
| **TypeScript Strict Check** | `npx.cmd tsc --noEmit` | **PASS** | 0 errors |
| **ESLint** | `npm.cmd run lint` | **PASS** | 0 errors, 0 warnings |
| **Production Build** | `npm.cmd run build` | **PASS** | **67 / 67 routes** compiled cleanly (Next.js 16.4.6 Turbopack) |
| **DB Connectivity & TLS** | `npm.cmd run db:check` | **PASS** | TLSv1.3 `authorized=true`, credential separation verified |
| **DB Role Security** | `npm.cmd run db:verify-role` | **PASS** | `allChecksPassed: true`, 14/14 negative privilege tests blocked (`42501`) |
| **DB Schema & Roles** | `node scripts/db-verify-schema.ts` | **PASS** | 18 public tables, 5 auth tables, 28 migrations, 13 permanent roles, 0 temporary roles |
| **Dependency Audit** | `npm.cmd audit --omit=dev` & `npm.cmd ls cross-spawn` | **PASS** | `cross-spawn@7.1.2` verified (`GHSA-ghv9-86vm-4v8m` fixed); 0 critical, 0 high; only 4 dev-only `drizzle-kit`/`esbuild` moderate advisories |
| **Headless Chromium Browser QA** | `bqa-step12b1.mjs` (CDP) | **PASS** | `/register`, `/verify-email`, `/login`, `/forgot-password`, `/reset-password`, `/invite/accept` across desktop & mobile: **0 console errors, 0 page errors, 0 failed requests, 0 horizontal overflow** |
| **Secret & Env Hygiene** | `git ls-files "*.env*" ".env*"` | **PASS** | Only `.env.example` and `.env.migration.example` tracked; `.env.local` and `.env.migration.local` remain ignored & untracked |

---

## 3. Step 12B.1 Covered Security Scenarios

- **RL-1:** Centralized policy registry (`20` policies covering auth, recovery, invitations, CSV preview/commit, financial allocations/settlements/receipts, orders, shipments, reconciliation, discrepancies, reports, exports).
- **RL-2:** HMAC-SHA256 privacy-preserving Redis key hashing (zero raw emails/UUIDs in keys) + strict org/user isolation.
- **RL-3:** Spoofed `X-Forwarded-For` / `X-Real-IP` header resistance; allowlisted platform edge headers only when explicitly configured.
- **RL-4:** Concurrent burst enforcement (`12` parallel requests against limit `5` -> exactly `5` allowed, `7` rejected with `429`), multi-instance shared store simulation, and TTL counter expiration.
- **RL-5:** Production rejection of memory fallback (`503`), production rejection of missing Upstash credentials (`503`), explicit fail-closed override of `@upstash/ratelimit` SDK timeout (`{ success: true, reason: "timeout" }` -> `503`), hung-promise timeout (`503`), and sanitized Redis error handling (zero URL/token leakage).
- **EM-1:** Strict Resend production config validation (rejects missing/invalid `RESEND_API_KEY`, rejects `.local`/`example.com`/`resend.dev` in production, rejects non-HTTPS/loopback `BETTER_AUTH_URL` in production, rejects `test-capture` in production).
- **EM-2:** HTML injection escaping (`<script>`, `<img onerror>`) + plain-text alternatives across all 4 email templates + `assertTrustedActionUrl` origin enforcement.
- **EM-3:** Mocked Resend provider acceptance vs delivery honesty (`accepted: true, delivered: false, deliveryStatus: "accepted_by_provider"`), privacy-preserving `Idempotency-Key` forwarding, bounded transient retries (`503` x2 -> success on 3rd attempt), zero retries on permanent `401`, and sanitized `EmailProviderError` (zero API key leakage).
- **LIVE-RL-1:** Live HTTP `/api/auth/request-password-reset` resists 12 rotating spoofed `X-Forwarded-For` headers, returns `429` with `Retry-After`, and prevents account enumeration.
