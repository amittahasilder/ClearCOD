# ClearCOD — Zero-Cost Full-Stack Online Sandbox Architecture Evaluation

> **Status:** Architecture evaluation & owner-approval gate. No authentication or rate-limiting architecture has been changed yet; awaiting explicit owner approval before implementation.
> **Cost:** **$0** (100% Free-Tier infrastructure — Neon Free + Vercel Hobby + Google OAuth Free).

---

## 1. Isolated Database: Neon Free Project (`clearcod-online-sandbox`)
- **Action Required (Owner):** Create a brand-new free Neon project named `clearcod-online-sandbox` (database name: `clearcod`, region `ap-southeast-1`) and save its unpooled owner connection string in Git-ignored `.env.sandbox.local`.
- **Automated Provisioning:** Once `.env.sandbox.local` is saved, we will run all 28 forward-only migrations (`0000`–`0027`), provision fresh least-privilege roles (`clearcod_app`, `clearcod_auth`, and all 10 `NOLOGIN NOBYPASSRLS` definer roles) with freshly rotated passwords, and add a database-enforced sandbox attestation check (verifying exact `CLEARCOD_SANDBOX_EXACT_POOLED_HOST`, `current_database() = 'clearcod'`, TLS `verify-full`, `FORCE RLS`, and zero real-money eligibility).
- **Never Cloned / Never Shared:** Zero dev user data, zero dev passwords, zero dev endpoints (`ep-young-thunder-bi5ywtn5` and `ep-billowing-glade` are both hard-blocked).

---

## 2. Evaluation: PostgreSQL-Backed Atomic Distributed Rate Limiter (Upstash Free Alternative)

### Why Needed
Upstash Free allows **only 1 Redis database per account**, which is already used for development. We must NOT silently share the dev Redis database and must NOT fall back to in-memory rate limiting in `NODE_ENV=production`.

### Proposed Design (`RATE_LIMIT_BACKEND=postgres-sandbox` — Sandbox Only)
- **Scope:** Permitted **ONLY** when all 6 factors of `evaluateOnlineSandboxPolicy(process.env)` pass. Real production (`NODE_ENV=production` outside verified sandbox) continues to require Upstash Redis and fail closed (`503`).
- **Storage & Atomicity:** Dedicated table `auth.sandbox_rate_limits (key_hash TEXT PRIMARY KEY, window_start TIMESTAMPTZ NOT NULL, hit_count INT NOT NULL)` accessed **exclusively** via a hardened `SECURITY DEFINER` function `auth.consume_sandbox_rate_limit(p_key_hash TEXT, p_window_ms INT, p_limit INT)` using atomic `INSERT ... ON CONFLICT (key_hash) DO UPDATE ... RETURNING` inside PostgreSQL (100% race-safe across concurrent Vercel serverless instances).
- **Preserved Security Guarantees:**
  - Same 20 centralized policies (`RATE_LIMIT_POLICIES`), same HMAC-SHA256 privacy-preserving keys (never stores raw emails/UUIDs).
  - Same spoofed `X-Forwarded-For` resistance (`CLEARCOD_TRUSTED_PROXY_HEADER=x-vercel-forwarded-for`).
  - Exact `HTTP 429` with `Retry-After` header.
  - Bounded timeout (`2000ms`) + fail-closed `HTTP 503` if PostgreSQL is unreachable or times out.
- **Verdict:** **RECOMMENDED ($0 cost, zero security regression, 100% isolated from dev Redis).**

---

## 3. Evaluation: Google OAuth with Verified Identities + Test-User Allowlist (Resend Domain Alternative)

### Why Needed
Resend production email delivery requires a verified custom domain (SPF/DKIM/DMARC). Purchasing a domain is not allowed (`$0` constraint), and `test-capture` / `onboarding@resend.dev` are strictly forbidden on public hosting.

### Proposed Design (Better Auth `socialProviders.google` — Sandbox Only)
- **Verified Identity Guarantee:** Google OAuth only issues cryptographically verified Google account emails (`email_verified: true`). Email verification is **never bypassed**.
- **Strict Test-User Access Control:** Before any OAuth session or `public.users` identity mapping is created, the server checks `isApprovedSandboxUserEmail(email, process.env)` against `CLEARCOD_SANDBOX_ALLOWED_EMAILS`. Any unapproved Google account is rejected (`403 SANDBOX_ACCESS_RESTRICTED`).
- **Local Auth Preserved:** Local email/password registration, verification, and password reset (`test-capture`) remain **100% intact** for local development and buyer installations.
- **Owner Setup ($0):** Create a free Google Cloud OAuth 2.0 Web Client (`Authorized redirect URI: https://clearcod-sandbox.vercel.app/api/auth/callback/google`) and add `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` directly to Vercel `clearcod-sandbox` Environment Variables.
- **Verdict:** **RECOMMENDED ($0 cost, preserves verified email identity & strict allowlist, zero weakening of local or production auth).**

---

## 4. Exact Approval & Setup Checklist Before Implementation
1. **Owner Approval 1:** Approve `RATE_LIMIT_BACKEND=postgres-sandbox` (PostgreSQL atomic distributed rate limiter, sandbox-only).
2. **Owner Approval 2:** Approve Google OAuth (verified Google identities + `CLEARCOD_SANDBOX_ALLOWED_EMAILS`, sandbox-only).
3. **Owner Setup 1 (Neon Free):** Create free Neon project `clearcod-online-sandbox` (DB `clearcod`) and save its unpooled owner URL in Git-ignored `.env.sandbox.local`.
4. **Owner Setup 2 (Google Cloud Free):** Create free Google OAuth 2.0 Web Client for `https://clearcod-sandbox.vercel.app/api/auth/callback/google` and add `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in Vercel `clearcod-sandbox`.
