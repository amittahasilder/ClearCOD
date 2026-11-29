# ClearCOD — Authentication, Verification & Recovery Test Report (Step 06B.1)

- **Project:** ClearCOD
- **Database Branch:** Isolated Neon development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, PostgreSQL `18.7`)
- **Production Branch (`ep-billowing-glade`):** Untouched
- **Loopback Test Origin:** `http://127.0.0.1:3001` (matches `BETTER_AUTH_URL`)
- **Email Transport Under Test:** Isolated local `test-capture` transport (`.tmp-email-capture/outbox.jsonl`, Git-ignored)
- **Date:** 2026-11-29
- **Security Note:** Synthetic test accounts only (`@synthetic.clearcod.invalid`); zero passwords, hashes, reset tokens, or session tokens logged.

---

## 1. Live Authentication, Verification & Recovery Tests (`npm.cmd run test:auth`)

**Result:** `18` total | **`18` passed** | **`0` failed** | **`0` skipped** | **`0` pending** (`18.0s`)

| Test ID | Verification Scope | Result |
| --- | --- | :---: |
| `AUTH-ROLE-1` | `clearcod_auth` isolated from all `public.*` financial tables, `public.users`, and `drizzle.__drizzle_migrations` (`42501`); `clearcod_app` denied on all 5 `auth.*` tables (`42501`); TLSv1.3 `verify-full` verified | **PASS** |
| `AUTH-EMAIL-POLICY-1` | Test email transport rejected in `NODE_ENV=production` (`EmailConfigurationError`); missing/unconfigured transport fails closed with HTTP `503` (`EMAIL_SERVICE_UNAVAILABLE`) and throws `EmailServiceUnavailableError` (zero false success) | **PASS** |
| `AUTH-REG-1` | Invalid email format and weak passwords rejected (`400`) | **PASS** |
| `AUTH-REG-2` | Registration creates unverified account (`emailVerified: false`), sets **zero** session cookies (`token: null`), stores salted `scrypt` hash in `auth."account"`, captures verification email in isolated test transport | **PASS** |
| `AUTH-REG-3` | Duplicate registration creates no second user (`count = 1`), sets zero session cookies, and dispatches no duplicate verification email | **PASS** |
| `AUTH-VERIFY-1` | Unverified user login rejected (`403 EMAIL_NOT_VERIFIED`, zero cookies); previously created session row in `auth."session"` for unverified user rejected on `/account` (`307` -> `/verify-email?reason=unverified`) | **PASS** |
| `AUTH-VERIFY-2` | Invalid and expired HS256 verification JWTs rejected (`401` / `?error=INVALID_TOKEN` & `?error=TOKEN_EXPIRED`), leaving target account unverified | **PASS** |
| `AUTH-VERIFY-3` | Valid captured verification link marks only the intended account `email_verified = true` and redirects to `/verify-email?verified=1` | **PASS** |
| `AUTH-VERIFY-4` | Resend verification endpoint enforces DB-backed rate limit (`3` allowed `200`, 4th rejected `429` with `X-Retry-After`) | **PASS** |
| `AUTH-LOGIN-1` | Wrong password returns generic `401` with zero session cookies | **PASS** |
| `AUTH-CSRF-1` | Untrusted `Origin` header (`403`) and untrusted `callbackURL` / `redirectTo` (`https://evil-untrusted.example.com`, `//evil-untrusted.example.com`) rejected with `403` across sign-up, resend verification, verify-email, request-password-reset, and reset-password callback | **PASS** |
| `AUTH-PROTECT-1` | Unauthenticated and forged-cookie `/account` requests redirect `307` to `/login`; forged `/api/auth/get-session` returns `null` | **PASS** |
| `AUTH-LOGIN-2` & `AUTH-LOGOUT-1` | Verified user logs in (`200`, `HttpOnly` + `SameSite=Lax`), `/account` renders `200` with `Verified` status, logout invalidates DB session, and expired DB session is rejected | **PASS** |
| `AUTH-RESET-1` | Password reset request for unknown synthetic email returns identical generic `200` JSON as known account and captures zero emails; known account captures reset link | **PASS** |
| `AUTH-RESET-2` | Weak new password (`400`), invalid reset token (`400`), and expired reset token (`400` POST / `?error=INVALID_TOKEN` GET) rejected | **PASS** |
| `AUTH-RESET-3` | Successful password reset revokes **both** existing active sessions (`0` rows in `auth."session"`, both cookies rejected by API & `/account`), blocks reuse of used reset token (`400`), rejects old password (`401`), accepts new password (`200`), and captures password-changed notification | **PASS** |
| `AUTH-RESET-4` | Two concurrent `Promise.all` password reset attempts with the same single-use token return exactly `[200, 400]`; only the winning password works | **PASS** |
| `AUTH-RATE-1` | Database-backed rate limiting persists active entries in `auth."rate_limit"` | **PASS** |

---

## 2. Offline Unit Tests (`npm.cmd test`)

**Result:** `20` total | **`20` passed** | **`0` failed** | **`0` skipped** | **`0` pending** (requires zero live DB or email service access)

- `tests/auth-validation.test.ts` (`6/6` passed): registration/login/reset validation, open-redirect & callback validation, 5-table `auth` schema exports, production email transport lockout + missing-config `503` fail-closed tests, HTML email escaping.
- `tests/poisha-schema.test.ts` (`6/6` passed): `BIGINT` poisha serialization and SQL migration security assertions.
- `tests/reconciliation.test.ts` (`8/8` passed): COD reconciliation math, receipt validation, reset, and CSV formula-injection defense.

---

## 3. Existing Database & Build Regression Suite

| Command | Result | Passed / Failed / Skipped / Pending |
| --- | :---: | --- |
| `npm.cmd run db:check` | **PASS** | Pooled `clearcod_app` + Direct `clearcod_owner` + TLSv1.3 `verify-full` + endpoint `ep-young-thunder-bi5ywtn5` verified |
| `npm.cmd run db:verify-role` | **PASS** | `10` passed / `0` failed / `0` skipped / `0` pending (`clearcod_app` strictly read-only, all 10 negative checks blocked `42501`) |
| `npm.cmd run test:integration` | **PASS** | `13` passed / `0` failed / `0` skipped / `0` pending (functional RLS, composite FKs, financial `FOR UPDATE` concurrency, rollback, audit immutability) |
| `npm.cmd run test:auth` | **PASS** | `18` passed / `0` failed / `0` skipped / `0` pending |
| `npm.cmd test` | **PASS** | `20` passed / `0` failed / `0` skipped / `0` pending |
| `npm.cmd run lint` | **PASS** | `0` errors, `0` warnings |
| `npx.cmd tsc --noEmit` | **PASS** | `0` TypeScript errors |
| `npm.cmd run build` | **PASS** | `exit code 0` — 11/11 static pages prerendered (`/`, `/demo`, `/login`, `/register`, `/verify-email`, `/forgot-password`, `/reset-password`), `/account` & `/api/auth/[...all]` dynamic; zero live DB or email access required |

---

## 4. Remaining Limitations

1. **Production Email Provider Pending:** Real transactional delivery (Resend / SES / SMTP) is not configured yet; public production sign-up remains disabled.
2. **Automated Browser Visual Verification Unavailable:** Chrome remote debugging (`DevToolsActivePort`) is inactive on this machine; all HTTP, cookie, redirect, and HTML flows were verified programmatically. Manual visual inspection of `/register`, `/login`, `/verify-email`, `/forgot-password`, `/reset-password`, and `/account` is recommended on `http://127.0.0.1:3001`.
3. **Domain Identity & Tenant Onboarding Pending:** `auth."user"` is not yet mapped to `public.users` / `public.organizations` (planned for Step 06B.2).
4. **Direct SQL Over-Allocation Trigger Pending:** Remains tracked for pre-production database hardening (`docs/FINANCIAL_TRANSACTION_DESIGN.md`).
