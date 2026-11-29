# ClearCOD — Email Delivery & Verification Architecture (Step 06B.1)

- **Project:** ClearCOD
- **Auth Engine:** `better-auth@1.7.28` + Drizzle ORM (`pg`, `transaction: true`)
- **Database Branch:** Isolated Neon development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, PostgreSQL `18.7`)
- **Schema:** Reuses existing `auth` schema (`0002_better_auth_schema.sql`); zero new migrations required
- **Security Note:** Zero secrets, passwords, verification tokens, or connection strings appear in this document.

---

## 1. Server-Only Email Delivery Architecture

ClearCOD isolates transactional email delivery behind a reusable server-only interface under `src/server/email/`:

| Module | Purpose |
| --- | --- |
| `src/server/email/transport-policy.ts` | Environment policy resolution, fail-closed `503` pre-flight check, configurable token TTL bounds, production lockout of test transport |
| `src/server/email/templates.ts` | HTML-escaped plain-text + HTML templates for verification, password reset, and password-changed security notifications |
| `src/server/email/file-capture-transport.ts` | Isolated local-only `test-capture` transport writing JSONL records to Git-ignored `.tmp-email-capture/outbox.jsonl` (`0600`) |
| `src/server/email/delivery.ts` | Reusable `AuthEmailDeliveryService` (`sendVerificationEmail`, `sendPasswordResetEmail`, `sendPasswordChangedNotification`) |
| `src/server/email/service.ts` | Next.js `server-only` boundary export used by `src/server/auth/auth.ts` and `src/app/api/auth/[...all]/route.ts` |

### Strict Transport Policy Controls

1. **Test Transport Locked Out of Production:** `EMAIL_TRANSPORT=test-capture` is permitted **ONLY** when ALL three conditions hold:
   - `NODE_ENV !== "production"`
   - `CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT === "true"`
   - `BETTER_AUTH_URL` resolves to a local loopback host (`127.0.0.1`, `localhost`, or `[::1]`)
   - Attempting to enable `test-capture` outside these bounds throws `EmailConfigurationError` and fails closed.
2. **No Fake Delivery:** When `EMAIL_TRANSPORT` is empty, `"none"`, or points to an unprovisioned provider, `preflightEmailDelivery()` rejects email-sending auth endpoints (`/sign-up/email`, `/send-verification-email`, `/request-password-reset`) with an honest **HTTP `503 Service Unavailable`** (`EMAIL_SERVICE_UNAVAILABLE`) and `createEmailDeliveryService()` throws `EmailServiceUnavailableError`.
3. **Zero Token Exposure:** Captured test messages are never printed to stdout/console, never returned in API responses, and never exposed via any UI route or dashboard. The capture folder (`/.tmp-email-capture/`) is Git-ignored and rejects path traversal (`..`).

---

## 2. Email Verification Flow

```mermaid
sequenceDiagram
    participant U as User Browser
    participant API as /api/auth/[...all]
    participant BA as Better Auth 1.7.28
    participant Mail as EmailDeliveryService
    participant DB as auth.* (clearcod_auth)

    U->>API: POST /sign-up/email (name, email, password, callbackURL)
    API->>API: Pre-flight email transport + validate password & callbackURL
    API->>BA: Delegate registration
    BA->>DB: Insert auth.user (email_verified=false) + scrypt hash in auth.account
    BA->>Mail: sendVerificationEmail(user, signed HS256 JWT URL)
    BA-->>U: 200 { token: null, user } (NO session cookie)
    U->>API: GET /api/auth/verify-email?token=...&callbackURL=/verify-email?verified=1
    API->>BA: Validate callbackURL + verify HS256 JWT signature & expiry
    BA->>DB: Update auth.user SET email_verified = true
    BA-->>U: 302 -> /verify-email?verified=1
    U->>API: POST /sign-in/email (verified account)
    BA->>DB: Create auth.session
    BA-->>U: 200 + HttpOnly SameSite=Lax cookie
```

### Enforced Verification Security Controls

1. **Mandatory Verification Before Session Creation:** `emailAndPassword.requireEmailVerification = true`, `autoSignIn = false`, and `emailVerification.autoSignInAfterVerification = false` in ALL environments (the Step 06A local unverified-login allowance has been removed).
2. **Pre-Existing Unverified Session Protection:** `src/app/account/page.tsx` checks both server-side session validity (`getAuth().api.getSession`) AND `sessionResult.user.emailVerified === true`. Any previously created unverified session receives an immediate HTTP `307` redirect to `/verify-email?reason=unverified`.
3. **Configurable Token Lifetime:** `EMAIL_VERIFICATION_EXPIRES_IN` defaults to `1800` seconds (30 minutes), clamped safely to `[60, 86400]` seconds.
4. **Trusted Callback Validation:** Both `/api/auth/[...all]/route.ts` (`isSafeAuthCallbackDestination`) and Better Auth's `originCheck` reject cross-origin and protocol-relative (`//evil.example.com`) callback URLs with HTTP `403`.
5. **Anti-Enumeration:**
   - Duplicate registration with `requireEmailVerification: true` returns a generic response with `token: null`, zero session cookies, and no duplicate verification email.
   - `POST /api/auth/send-verification-email` returns a generic `200` response with constant-time floor (`500ms` in Better Auth) for unknown or already-verified emails.
6. **Resend Rate Limiting & Cooldown:**
   - Server-side database-backed rate limit: `/send-verification-email` limited to **`3` requests per `60` seconds** (HTTP `429` + `X-Retry-After`).
   - UI enforces a `60`-second client-side resend cooldown countdown on `/verify-email`.
7. **Public Production Sign-Up Lock:** `disableSignUp` remains `true` outside local loopback development (`NODE_ENV !== "production"` and loopback host).

---

## 3. Production Email Provider Configuration Requirements

Before enabling authentication in any staging or production deployment:

1. Provision a verified transactional email provider (e.g., **Resend**, **Amazon SES**, or authenticated **SMTP** relay) with SPF, DKIM, and DMARC configured on the verified ClearCOD sending domain.
2. Implement the concrete provider adapter under `src/server/email/` implementing the existing `EmailTransport` interface.
3. Configure production environment variables (never in Git, never `NEXT_PUBLIC_`):
   - `EMAIL_TRANSPORT=resend` (or `ses` / `smtp`)
   - `EMAIL_FROM=ClearCOD Security <no-reply@<verified-domain>>`
   - Provider API key / SMTP credentials in secret manager
   - Ensure `CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT` is **unset** (and `NODE_ENV=production` enforces hard lockout).
4. Set `BETTER_AUTH_URL` to the exact HTTPS production origin (`useSecureCookies` activates automatically).

---

## 4. Remaining Limitations

- No external paid email provider is wired yet; only the isolated local `test-capture` transport is active for local development and integration testing.
- No local SMTP preview tool (Mailpit/MailHog) is installed in this workstation environment.
- Organization onboarding, `auth.user.id` → `public.users.auth_user_id` mapping, and RBAC remain scoped to the next milestone.
