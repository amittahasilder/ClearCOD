# ClearCOD — Authentication Architecture (Step 06A)

- **Project:** ClearCOD
- **Library:** `better-auth@1.7.28` (official PostgreSQL + Drizzle ORM adapter + `nextCookies()` plugin)
- **Database:** Neon PostgreSQL `18.7` on isolated development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Singapore)
- **Schema Isolation:** Dedicated PostgreSQL `auth` schema (`drizzle/migrations/0002_better_auth_schema.sql`)
- **Security Note:** Zero secrets, passwords, hashes, or session tokens appear in this document.

---

## 1. Architecture Overview

```mermaid
flowchart TD
    UI["Next.js App Router UI (/register, /login, /account)"]
    API["Next.js Route Handler (/api/auth/[...all])"]
    BA["Better Auth 1.7.28 (scrypt hashing, CSRF/Origin check, DB rate limit)"]
    AuthDB["Drizzle Auth Pool (AUTH_DATABASE_URL -> clearcod_auth)"]
    AuthSchema[("PostgreSQL auth.* schema (user, session, account, verification, rate_limit)")]
    AppDB["Domain Pool (DATABASE_URL -> clearcod_app, read-only)"]
    PublicSchema[("PostgreSQL public.* schema (12 financial/tenant tables + FORCE RLS)")]

    UI --> API --> BA --> AuthDB --> AuthSchema
    AppDB --> PublicSchema
```

---

## 2. Database Roles & Strict Separation

ClearCOD enforces **three completely separate PostgreSQL roles**:

| Role | Env File (Git-Ignored) | Env Variable | Connection Type | Scope & Privileges |
| --- | --- | --- | --- | --- |
| `clearcod_auth` | `.env.local` | `AUTH_DATABASE_URL` | Pooled (`-pooler`, `verify-full`) | `LOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, `NOREPLICATION`. `SELECT, INSERT, UPDATE, DELETE` **ONLY** on `auth."user"`, `auth."session"`, `auth."account"`, `auth."verification"`, `auth."rate_limit"`. **ZERO access** to `public.*` financial tables, `public.users`, or `drizzle.*`. |
| `clearcod_app` | `.env.local` | `DATABASE_URL` | Pooled (`-pooler`, `verify-full`) | Remains **read-only (`SELECT` only)** on the 11 `FORCE RLS` `public.*` tables. **ZERO access** to `auth.*`, `public.users`, or `drizzle.*`. |
| `clearcod_owner` | `.env.migration.local` | `DATABASE_URL_UNPOOLED` | Direct (unpooled, `verify-full`) | Schema migrations and authorized admin scripts ONLY. Never loaded by the Next.js runtime. |

---

## 3. Authentication Tables (`auth` Schema)

Applied via new reviewed migration `drizzle/migrations/0002_better_auth_schema.sql` (without modifying `0000`, `0001`, or any existing `public.*` tables):

1. `auth."user"` — Core authentication identity (`id`, `name`, `email` + case-insensitive unique index `auth_user_email_lower_uidx`, `email_verified`, `image`, `created_at`, `updated_at`).
2. `auth."session"` — Server-side sessions (`id`, `token` unique, `user_id` FK, `expires_at`, `ip_address`, `user_agent`, timestamps).
3. `auth."account"` — Credential & provider accounts (`id`, `account_id`, `provider_id`, `user_id` FK, salted scrypt `password` hash, OAuth token columns, timestamps).
4. `auth."verification"` — Verification tokens reserved for upcoming email verification and password recovery flows.
5. `auth."rate_limit"` — Database-backed rate-limit counters (`id`, `key` unique, `count`, `last_request`).

---

## 4. Session Lifecycle & Security Controls

1. **Password Hashing:** Better Auth's built-in salted **scrypt** hashing (no custom crypto, no plaintext storage).
2. **Server-Side Session Validation:** `session.cookieCache.enabled = false` forces every `getAuth().api.getSession({ headers })` call to validate directly against `auth."session"` in PostgreSQL. Cookie presence alone is never trusted; expired or logged-out sessions fail immediately.
3. **Protected Route Enforcement (`/account`):** Uses `export const instant = false` (per Next.js 16 `cacheComponents` guidance) so unauthenticated, forged, expired, or logged-out requests receive a true HTTP `307` server redirect to `/login` before any HTML shell streams.
4. **Session Cookies:** `HttpOnly: true`, `SameSite: "lax"`, `Path: "/"`, `Secure: true` automatically when `BETTER_AUTH_URL` uses `https://` (`false` only on local `http://127.0.0.1` loopback development). Session TTL = 7 days (`updateAge` = 24 hours).
5. **CSRF & Origin Protection:** `trustedOrigins` is strictly locked to `[new URL(BETTER_AUTH_URL).origin]`; POST requests with untrusted `Origin` headers are rejected (`403`).
6. **Database-Backed Rate Limiting:** Enabled via `auth."rate_limit"` (`window: 60s`, general `max: 30`, `/sign-in/email` `max: 10`, `/sign-up/email` `max: 10`).
7. **Open Redirect Protection:** `sanitizeInternalRedirect()` allows only relative single-slash internal paths (blocking `//evil.com`, `https://...`, `/\...`, `javascript:...`, and header injection characters).
8. **Development-Only Unverified Login Guard:** Unverified login and open local registration are permitted **ONLY** when `NODE_ENV !== "production"` AND `BETTER_AUTH_URL` targets loopback (`127.0.0.1` or `localhost`). Outside local loopback development, `requireEmailVerification` flips to `true` and `disableSignUp` flips to `true`.
9. **No Sensitive Logging:** Raw request bodies, passwords, password hashes, and session tokens are never logged.

---

## 5. Identity Separation & Future Mapping Plan (Step 06B)

- In Step 06A, `auth."user"` is intentionally kept separate from `public.users` (and no automatic linking by email address is ever performed, preventing account takeover via unverified email collision).
- **Planned Step 06B Mapping:**
  1. Add a nullable unique `auth_user_id TEXT UNIQUE` column on `public.users` (via a new reviewed migration `0003_*`), storing Better Auth's stable `auth.user.id` rather than matching by mutable email.
  2. Link or provision a `public.users` domain record ONLY after verified authentication and explicit organization onboarding/invitation acceptance.
  3. Introduce a narrowly scoped `SECURITY DEFINER` PostgreSQL function to look up active `organization_memberships` for the verified `auth_user_id` before executing tenant-scoped transactions under `SET LOCAL app.current_org_id`.

---

## 6. Environment Variables

| Variable | Location | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `.env.local` (ignored) | `clearcod_app` pooled read-only domain URL |
| `AUTH_DATABASE_URL` | `.env.local` (ignored) | `clearcod_auth` pooled auth URL |
| `BETTER_AUTH_SECRET` | `.env.local` (ignored) | 256-bit cryptographic signing secret (`>= 32` chars) |
| `BETTER_AUTH_URL` | `.env.local` (ignored) | Exact loopback origin (`http://127.0.0.1:3001`) |
| `DATABASE_URL_UNPOOLED` | `.env.migration.local` (ignored) | `clearcod_owner` direct URL for Drizzle migrations only |

None of these variables use the `NEXT_PUBLIC_` prefix.

---

## 7. Next Steps (Step 06B+)

1. Configure transactional email delivery (e.g., Resend / SES) and enable mandatory email verification + secure password reset flows before any non-local deployment.
2. Map verified `auth.user.id` → `public.users.auth_user_id` (never by email matching).
3. Build organization onboarding, member invitation, and server-side RBAC middleware (`OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, `VIEWER`).
4. Provision narrowly scoped authenticated write permissions (and DB-level over-allocation trigger/function) and re-run full concurrency & RLS integration tests through the authenticated write path.
