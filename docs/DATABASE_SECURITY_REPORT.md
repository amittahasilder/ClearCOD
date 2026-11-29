# ClearCOD — Database Security & Restricted Role Report (Step 05B.4A)

- **Project:** ClearCOD (`clearcod-dev` on Neon PostgreSQL 18)
- **Target Development Branch:** `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Singapore `ap-southeast-1.aws.neon.tech`)
- **Production Parent Branch (`ep-billowing-glade`):** Untouched
- **Database Name:** `clearcod` (PostgreSQL `18.7 (3190d2f)`)
- **Date:** 2026-11-28
- **Security Note:** Zero passwords, secrets, or complete connection strings are recorded in this document.

---

## 1. Restricted Runtime Role Configuration (`clearcod_app`)

Provisioned directly via SQL (`scripts/db-provision-app-role.ts`) using a locally generated 256-bit random password (`crypto.randomBytes(32).toString("base64url")`) that was never printed or logged:

| PostgreSQL Attribute | Verified Value | Security Rationale |
| --- | :---: | --- |
| `rolname` | `clearcod_app` | Dedicated least-privilege runtime role |
| `rolcanlogin` | `true` | Allows direct pooled runtime authentication |
| `rolsuper` | `false` | Not a superuser |
| `rolbypassrls` | `false` | Strictly subject to PostgreSQL `FORCE ROW LEVEL SECURITY` |
| `rolcreatedb` | `false` | Cannot create databases |
| `rolcreaterole` | `false` | Cannot create or alter roles |
| `rolreplication` | `false` | No replication access |
| `rolinherit` | `false` | Does not inherit privileges from any parent role |
| Role Memberships (`pg_auth_members`) | `[]` (none) | Zero membership in `neon_superuser`, `clearcod_owner`, or any other role |
| Owned Tables / Schemas | `[]` (none) | Does not own any application tables, functions, or schemas |
| `CREATE` on `public` schema | `false` | Cannot create tables, views, or functions |

---

## 2. Effective Privilege Matrix (PostgreSQL-Verified)

Verified live via `has_table_privilege('clearcod_app', ...)` after connecting as `clearcod_app` (`npm.cmd run db:verify-role`):

| Object | `SELECT` | `INSERT` | `UPDATE` | `DELETE` | `TRUNCATE` | RLS Enforced |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `public.users` | **No** | **No** | **No** | **No** | **No** | Global table (0 runtime grants) |
| `public.organizations` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.organization_memberships` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.couriers` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.import_records` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.orders` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.shipments` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.settlement_batches` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.settlement_items` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.receipts` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.receipt_allocations` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS |
| `public.audit_logs` | Yes | **No** | **No** | **No** | **No** | `ENABLE` + `FORCE` RLS + Immutable Trigger |
| `drizzle.__drizzle_migrations` | **No** | **No** | **No** | **No** | **No** | `drizzle` schema revoked |

- **Additional Explicit Grants:** `CONNECT` on database `clearcod`, `USAGE` on schema `public`, `EXECUTE` on `public.app_current_org_id()`.
- **`PUBLIC` Tightening:** `PUBLIC` privileges revoked on database `clearcod`, schema `public`, schema `drizzle`, and all existing/future tables & functions via `ALTER DEFAULT PRIVILEGES`.
- **Audit Correction Note:** The earlier Step 05B.3A draft of `drizzle/security/roles_and_grants.template.sql` granted excessive `INSERT`/`UPDATE` permissions on `users`, `organizations`, `organization_memberships`, and financial tables. That template was revised before execution to enforce read-only tenant-scoped access for Step 05B.4A and zero access to `public.users`.

---

## 3. Runtime & Migration Credential Separation

| File | Git Status | Environment Variable | Role & Connection Type | Loaded By |
| --- | --- | --- | --- | --- |
| `.env.local` | **Ignored & Untracked** | `DATABASE_URL` | `clearcod_app` — Pooled (`-pooler`) with `sslmode=verify-full` | Application runtime (`next dev`/`next build`), `db:check`, `db:verify-role` |
| `.env.migration.local` | **Ignored & Untracked** | `DATABASE_URL_UNPOOLED` | `clearcod_owner` — Direct (unpooled) with `sslmode=verify-full` | `drizzle.config.ts`, `db:check`, `scripts/db-verify-schema.ts` ONLY |
| `.env.example` | Tracked (empty) | `DATABASE_URL=` | Safe placeholder only | Developer template |
| `.env.migration.example` | Tracked (empty) | `DATABASE_URL_UNPOOLED=` | Safe placeholder only | Developer migration template |

- `DATABASE_URL_UNPOOLED` was removed from `.env.local`, and `scripts/db-check.ts` fails if administrative `DATABASE_URL_UNPOOLED` ever reappears inside `.env.local`.
- `drizzle.config.ts` reads `.env.migration.local` exclusively and never falls back to `.env.local`.

---

## 4. Actual Connection & Negative Privilege Test Results (2026-11-28)

### A. Connection & TLS Verification (`npm.cmd run db:check`)
- **Pooled Runtime (`DATABASE_URL`, `.env.local`):** **PASS**
  - `SELECT 1`: `OK`, Database: `clearcod`, Active role: **`clearcod_app`**, PostgreSQL `18.7 (3190d2f)`
  - TLS: `encrypted=true`, `authorized=true`, `protocol=TLSv1.3`, `peerCN=*.c-5.ap-southeast-1.aws.neon.tech`
- **Direct Migration (`DATABASE_URL_UNPOOLED`, `.env.migration.local`):** **PASS**
  - `SELECT 1`: `OK`, Database: `clearcod`, Active role: **`clearcod_owner`**, PostgreSQL `18.7 (3190d2f)`
  - TLS: `encrypted=true`, `authorized=true`, `protocol=TLSv1.3`, `peerCN=*.c-5.ap-southeast-1.aws.neon.tech`

### B. Direct `clearcod_app` Negative Privilege Tests (`npm.cmd run db:verify-role`)
Connected directly with `clearcod_app` credentials (`session_user = clearcod_app`, `current_user = clearcod_app`). All **10/10** rollback-protected negative tests were blocked with PostgreSQL SQLSTATE `42501` (`insufficient_privilege`):

1. `CREATE TABLE public._qa_denied_table` → **BLOCKED** (`42501: permission denied for schema public`)
2. `SELECT id FROM public.users LIMIT 1` → **BLOCKED** (`42501: permission denied for table users`)
3. `UPDATE public.audit_logs ...` → **BLOCKED** (`42501: permission denied for table audit_logs`)
4. `DELETE FROM public.audit_logs ...` → **BLOCKED** (`42501: permission denied for table audit_logs`)
5. `ALTER TABLE public.settlement_batches DISABLE ROW LEVEL SECURITY` → **BLOCKED** (`42501: must be owner of table settlement_batches`)
6. `SET ROLE "clearcod_owner"` → **BLOCKED** (`42501: permission denied to set role "clearcod_owner"`)
7. `INSERT INTO public.orders ...` → **BLOCKED** (`42501: permission denied for table orders`)
8. `INSERT INTO public.organization_memberships ...` → **BLOCKED** (`42501: permission denied for table organization_memberships`)
9. `TRUNCATE TABLE public.orders` → **BLOCKED** (`42501: permission denied for table orders`)
10. `SELECT id FROM drizzle.__drizzle_migrations` → **BLOCKED** (`42501: permission denied for schema drizzle`)

### C. Regression Suite
- **`npm.cmd test`:** **PASS** (`16` total: `14` passed, `2` pending (`todo`), `0` failed, `590ms`)
- **`npm.cmd run lint`:** **PASS** (`exit code 0`)
- **`npx.cmd tsc --noEmit`:** **PASS** (`exit code 0`)
- **`npm.cmd run build`:** **PASS** (`exit code 0`, `/` and `/demo` prerendered cleanly)

---

## 5. Pending Security Integration Tests (Step 05B.4B Plan)

> **Important Qualification:** Functional multi-tenant RLS isolation has **NOT** yet been verified. An empty database plus verified RLS metadata does **not** prove runtime isolation. Full isolation and concurrency integration tests remain marked **pending (`todo`)** until executed against synthetic two-organization test fixtures in Step 05B.4B.

### Required Integration Test Matrix for Step 05B.4B
Before granting narrow service-level write privileges (`INSERT`/`UPDATE` where needed) or building API routes, implement and pass these automated integration tests against synthetic fixtures on `dev-migration-test`:

1. **Missing Tenant Context (Fail-Closed):** Querying tenant tables as `clearcod_app` without setting `app.current_org_id` returns `0` rows and rejects writes.
2. **Invalid Tenant Context (Fail-Closed):** Setting `app.current_org_id = 'not-a-uuid'` or `''` fails closed (returns `0` rows, no unhandled exception bypass).
3. **Cross-Tenant Reads & Writes:** With two synthetic organizations (Org A, Org B), setting `SET LOCAL app.current_org_id = '<Org A>'` returns only Org A records and blocks reading, inserting, or updating Org B records.
4. **Cross-Tenant Foreign Key Violation:** Attempting to link an Org A `receipt` or `shipment` to an Org B `settlement_batch` fails at the composite tenant FK layer even if RLS were bypassed.
5. **Transaction-Local Context Under Pooled Reuse:** Reusing the same pooled PgBouncer connection across back-to-back transactions for Org A, Org B, and unset context confirms `SET LOCAL app.current_org_id` never leaks between transactions.
6. **Append-Only Audit Log Protection:** Once `INSERT` on `audit_logs` is granted for audited services, verify `INSERT` succeeds for the active tenant while `UPDATE` and `DELETE` fail both by role privilege and by `audit_logs_immutable_trg`.
7. **Concurrent Receipt Allocations (`SELECT ... FOR UPDATE`):** Two concurrent transactions attempting to allocate `BDT 1,010` each against a batch with `BDT 1,010` remaining result in exactly one commit and one rejection.
8. **Over-Allocation Prevention Across Receipts & Batches:** Attempting to allocate more than a receipt's `amount_poisha` OR more than a batch's remaining `courier_reported_settlement_poisha` is rejected cleanly.
9. **Transaction Rollback Atomicity:** A mid-transaction failure rolls back `receipts`, `receipt_allocations`, `settlement_batches.status`, and `audit_logs` together with zero partial writes.

### Architectural Reminder: Tenant Context Is Not Authentication
- `SET LOCAL app.current_org_id` is a **database defense-in-depth guardrail**, NOT an authentication mechanism.
- In Step 06, the application server MUST authenticate the session first, derive `(userId, organizationId, role)` exclusively from server-side `organization_memberships` (`status = 'ACTIVE'`), and never accept an unverified caller-supplied `organization_id` or custom PostgreSQL session variable as authorization.

---

## 6. Setup & Credential Rotation / Recovery Instructions (Secret-Free)

1. **New Developer Setup:**
   - Copy `.env.example` → `.env.local` and set `DATABASE_URL` to the restricted `clearcod_app` pooled URL (`sslmode=verify-full`).
   - Only developers running schema migrations need `.env.migration.local` (copied from `.env.migration.example`) with `DATABASE_URL_UNPOOLED` for the isolated dev branch.
   - Verify connectivity with `npm.cmd run db:check` and `npm.cmd run db:verify-role`.
2. **Rotating the `clearcod_app` Password:**
   - Connect as `clearcod_owner` over the direct endpoint (`sslmode=verify-full`), generate a new 256-bit random password locally, run `ALTER ROLE clearcod_app WITH PASSWORD '<new-secret>';` without logging the secret, update `DATABASE_URL` in `.env.local`, and verify with `npm.cmd run db:check` and `npm.cmd run db:verify-role`.
3. **Never Run Against Production:** All scripts enforce an explicit endpoint guard rejecting `ep-billowing-glade`. Production role provisioning will follow a separate change-controlled deployment runbook.
