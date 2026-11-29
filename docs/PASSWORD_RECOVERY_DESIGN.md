# ClearCOD — Password Recovery & Session Revocation Architecture (Step 06B.1)

- **Project:** ClearCOD
- **Auth Engine:** `better-auth@1.7.28` official password reset endpoints + Drizzle ORM (`pg`, `transaction: true`)
- **Database Table:** Reuses existing `auth."verification"` and `auth."session"` tables under `clearcod_auth`
- **Security Note:** Zero passwords, password hashes, reset tokens, or session tokens appear in this document.

---

## 1. End-to-End Password Recovery Flow

```mermaid
sequenceDiagram
    participant U as User Browser
    participant API as /api/auth/[...all]
    participant BA as Better Auth 1.7.28
    participant Mail as EmailDeliveryService
    participant DB as PostgreSQL auth.* (Transaction)

    U->>API: POST /request-password-reset { email, redirectTo: "/reset-password" }
    API->>API: Pre-flight email transport + validate redirectTo
    API->>BA: Delegate reset request
    alt Email exists
        BA->>DB: Insert auth.verification (identifier="reset-password:<token>", expiresAt)
        BA->>Mail: sendPasswordResetEmail(user, callback URL)
    else Unknown email
        BA->>DB: Timing-parity dummy lookup (no email sent)
    end
    BA-->>U: 200 Generic anti-enumeration message

    U->>API: GET /api/auth/reset-password/<token>?callbackURL=/reset-password
    API->>BA: Validate callbackURL + verify token exists & unexpired
    BA-->>U: 302 -> /reset-password?token=<token> (or ?error=INVALID_TOKEN)

    U->>API: POST /api/auth/reset-password { token, newPassword }
    API->>API: Server-side password complexity check (>=10 chars, upper, lower, digit)
    API->>BA: resetCredentialPassword inside PostgreSQL transaction
    BA->>DB: BEGIN
    BA->>DB: Atomic DELETE ... RETURNING * on auth.verification (single-use claim)
    BA->>DB: DELETE FROM auth.session WHERE user_id = $1 (revokeSessionsOnPasswordReset)
    BA->>DB: UPDATE auth.account SET password = <scrypt hash>
    BA->>DB: COMMIT
    BA->>Mail: onPasswordReset -> sendPasswordChangedNotification
    BA-->>U: 200 { status: true }
```

---

## 2. Drizzle Adapter Transaction & Concurrency Verification

Inspection of the installed `@better-auth/drizzle-adapter` (`1.7.28`) confirmed a critical configuration detail:

- `drizzleAdapter(db, { provider: "pg", schema })` defaults `transaction` to **`false`**.
- ClearCOD explicitly enables **`transaction: true`** in `src/server/auth/auth.ts`:
  ```ts
  database: drizzleAdapter(getAuthDb(), {
    provider: "pg",
    schema: betterAuthDrizzleSchema,
    transaction: true,
  })
  ```
- With `transaction: true`, Better Auth's `resetCredentialPassword()` executes all three security-critical operations inside a single PostgreSQL transaction (`db.transaction((tx) => ...)`):
  1. **Atomic Single-Use Token Consumption:** `consumeVerificationValue()` calls `consumeOne()`, executing `DELETE FROM auth."verification" WHERE id IN (SELECT id FROM auth."verification" WHERE id = $1 LIMIT 1) RETURNING *`. Under concurrent requests targeting the same token, PostgreSQL's row lock on `DELETE` guarantees that **at most one** transaction claims the row; the second waits and observes 0 deleted rows, failing with HTTP `400 INVALID_TOKEN`.
  2. **Session Revocation:** `revokeSessionsOnPasswordReset: true` executes `deleteUserSessions(userId)` inside the same transaction, removing every active session in `auth."session"` for that user.
  3. **Password Hash Replacement:** `updatePassword(userId, scryptHash)` replaces the credential hash in `auth."account"`.
- If any step fails, PostgreSQL rolls back the entire transaction so sessions, token state, and password hash remain consistent.

---

## 3. Security Controls Summary

| Control | Implementation |
| --- | --- |
| **No Custom Crypto / Token System** | Exclusively uses Better Auth's built-in `scrypt` password hashing and `auth."verification"` reset token lifecycle |
| **Time-Limited Tokens** | `PASSWORD_RESET_EXPIRES_IN` defaults to `1800` seconds (30 min), clamped safely to `[60, 3600]` seconds |
| **Single-Use & Concurrency-Safe** | Verified under sequential reuse (`400`) and parallel `Promise.all` race (`[200, 400]`) |
| **Anti-Enumeration** | Identical HTTP `200` JSON response for registered and unregistered emails; zero emails sent for unknown addresses; dummy lookup for timing parity |
| **Strong Password Enforcement** | Both client (`/reset-password`) and server (`/api/auth/[...all]/route.ts`) enforce `>= 10` chars, uppercase, lowercase, and numeric digit (`max 128`) |
| **Safe Redirect Validation** | Untrusted `redirectTo` and `callbackURL` values (cross-origin, `//evil...`, `/\evil...`) rejected with HTTP `403` |
| **Full Session Revocation** | `revokeSessionsOnPasswordReset: true` + `session.cookieCache.enabled = false` ensures every previously active session immediately fails `/api/auth/get-session` (`null`) and `/account` (`307` redirect) |
| **Security Alert Notification** | `onPasswordReset` triggers a `"password_changed"` notification via `AuthEmailDeliveryService` (isolated from rollback if alert transport hiccups) |
| **Rate Limiting** | Database-backed limits in `auth."rate_limit"`: `/request-password-reset` (`5/60s`) and `/reset-password` (`10/60s`) |
| **Zero Sensitive Logging** | Raw request bodies, passwords, reset tokens, and reset URLs are never written to application logs |

---

## 4. UI Routes Implemented

- **`/forgot-password`** (`src/app/forgot-password/page.tsx`, `src/components/auth/forgot-password-form.tsx`): Accessible email form, loading state, honest `503` error handling, generic success state, linked via **"Forgot password?"** on `/login`.
- **`/reset-password`** (`src/app/reset-password/page.tsx`, `src/components/auth/reset-password-form.tsx`): Handles `?token=...` and `?error=INVALID_TOKEN`, New Password + Confirm Password inputs with Show/Hide toggles, inline validation, loading state, error recovery link to `/forgot-password`, and success state leading to `/login`.
- **`/verify-email`** (`src/app/verify-email/page.tsx`, `src/components/auth/verify-email-panel.tsx`): Handles `?verified=1`, `?token=...`, `?error=TOKEN_EXPIRED` / `INVALID_TOKEN`, `?reason=unverified`, `?sent=1`, plus rate-limited resend verification form with a 60-second cooldown timer.
