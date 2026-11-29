# ClearCOD — Identity Mapping Security & Regression Test Report (Step 06B.2)

- **Project:** ClearCOD
- **Database Branch:** Isolated Neon development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, PostgreSQL `18.7`)
- **Production Branch (`ep-billowing-glade`):** Untouched
- **Loopback Test Origin:** `http://127.0.0.1:3001` (matches `BETTER_AUTH_URL`)
- **Date:** 2026-11-29
- **Security Note:** Synthetic verified accounts only (`@synthetic.clearcod.invalid`), verified through the real email verification flow (never faked in DB). Zero passwords, tokens, or connection strings logged.

---

## 1. Live Identity Mapping Security Suite (`npm.cmd run test:identity`)

**Result:** `10` total | **`10` passed** | **`0` failed** | **`0` skipped** | **`0` pending** (`12.1s`)

| Test ID | Security & Concurrency Scope | Result |
| --- | --- | :---: |
| `ID-1` | Unauthenticated `POST /api/account/profile-setup` (no cookie / forged cookie) rejected (`401`); `GET /api/account/profile-setup` rejected (`405`); loading `GET /account` as a verified unmapped user shows `Setup Required` and creates `0` rows in `public.users` | **PASS** |
| `ID-2` | Cross-origin (`Origin: https://evil-untrusted.example.com`), missing `Origin`, and `Sec-Fetch-Site: cross-site` requests rejected (`403`) | **PASS** |
| `ID-3` | Unverified user cannot create domain identity via HTTP (`403 EMAIL_NOT_VERIFIED`) or via direct DB call to `ensure_authenticated_user_identity` (`42501`); `0` rows created | **PASS** |
| `ID-4` | Revoked (logged-out) and expired sessions rejected (`401`) on `POST /api/account/profile-setup` | **PASS** |
| `ID-5` & `ID-6` | Verified User A creates own domain identity (`201`, `created: true`); repeated call returns exact same `domainUserId` (`200`, `created: false`); `/account` renders `Profile Ready`; `0` organizations, memberships, or financial rows created | **PASS** |
| `ID-7` & `ID-8` | 4 concurrent `Promise.all` mapping requests for freshly verified User B produce exactly `1` `created: true` (`201`), `3` `created: false` (`200`), and `1` unique `domainUserId`; User A and User B receive distinct UUIDs | **PASS** |
| `ID-9` | Client-supplied body spoofing (`authUserId`, `userId`, `email`, `organizationId`, `role: "OWNER"`) targeting User B is strictly ignored; returns User A's own identity only | **PASS** |
| `ID-10` | Matching legacy unmapped email (`auth_user_id IS NULL`) fails closed with `409 EMAIL_CONFLICT_UNMAPPED_DOMAIN_USER`, never claims or modifies legacy record, never leaks legacy UUID | **PASS** |
| `ID-11` & `ID-12` | Existing `auth_user_id` mapping cannot be reassigned or cleared (`23514` trigger); invalid `auth_user_id` violates FK (`23503`); deleting a mapped `auth."user"` is blocked by `ON DELETE RESTRICT` (`23001`) | **PASS** |
| `ID-13` & `ID-14` | `PUBLIC` lacks `EXECUTE` on both identity functions; `clearcod_auth` denied `EXECUTE` (`42501`) and denied all `public.*`; `clearcod_identity_definer` verified `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS` with zero access to `auth."account"`, `auth."session"`, `password_hash`, `UPDATE`/`DELETE`, or financial tables; `clearcod_app` denied direct `public.users` & `auth.*` access; `FORCE RLS` fail-closed isolation intact | **PASS** |

---

## 2. Full Regression Suite Results

| Command | Result | Passed | Failed | Skipped | Pending | Notes |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| `npm.cmd run db:check` | **PASS** | 2/2 connections | 0 | 0 | 0 | Pooled `clearcod_app` + direct `clearcod_owner`, TLSv1.3 `verify-full`, `ep-young-thunder-bi5ywtn5` |
| `npm.cmd run db:verify-role` | **PASS** | 10 | 0 | 0 | 0 | `clearcod_app` strictly read-only on 11 `FORCE RLS` tables; 0 direct privileges on `public.users` |
| `npm.cmd run test:integration` | **PASS** | 13 | 0 | 0 | 0 | Functional RLS, composite FKs, `FOR UPDATE` concurrency, rollback, audit immutability |
| `npm.cmd run test:auth` | **PASS** | 18 | 0 | 0 | 0 | Registration, mandatory email verification, resend rate limits, password recovery & session revocation |
| `npm.cmd run test:identity` | **PASS** | 10 | 0 | 0 | 0 | Live Step 06B.2 identity mapping & least-privilege security suite |
| `npm.cmd test` | **PASS** | 22 | 0 | 0 | 0 | Offline unit tests (zero live DB or email service access required) |
| `npm.cmd run lint` | **PASS** | — | 0 | 0 | 0 | 0 ESLint errors, 0 warnings |
| `npx.cmd tsc --noEmit` | **PASS** | — | 0 | 0 | 0 | 0 TypeScript errors |
| `npm.cmd run build` | **PASS** | — | 0 | 0 | 0 | `exit code 0` — 12/12 static pages prerendered, `/account`, `/api/account/profile-setup` & `/api/auth/[...all]` dynamic; zero live DB or email access required |

---

## 3. Remaining Limitations & Risks

1. **No Organization Creation or RBAC Yet:** Profile setup creates only a personal `public.users` domain identity; no organization, membership, or business role (`OWNER`, `ADMIN`, etc.) is created yet (scoped to Step 06C).
2. **Legacy Unmapped Email Collisions Require Manual Support Resolution:** By design, colliding unmapped legacy emails fail closed (`409`) to prevent account takeover; an administrative reconciliation workflow will be needed if real legacy imports ever coexist with self-registration.
3. **Production Email Provider & Public Registration Still Pending:** Isolated `test-capture` email transport is local-dev/test only; public production registration remains locked off.
4. **Automated Browser Visual Verification Unavailable:** Chrome remote debugging (`DevToolsActivePort`) is inactive on this workstation; manual browser verification of `http://127.0.0.1:3001/account` is recommended.
5. **Direct SQL Over-Allocation Trigger Pending:** Tracked for pre-production database hardening (`docs/FINANCIAL_TRANSACTION_DESIGN.md`).
