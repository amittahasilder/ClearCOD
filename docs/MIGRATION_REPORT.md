# ClearCOD — Development Branch Migration Report (Step 05B.3B)

- **Project:** ClearCOD (`clearcod-dev` on Neon PostgreSQL 18)
- **Region:** Singapore (`ap-southeast-1.aws.neon.tech`)
- **Verified Target Branch:** `dev-migration-test` (isolated child branch)
- **Verified Endpoint Prefix:** `ep-young-thunder-bi5ywtn5` (confirmed NOT production `ep-billowing-glade`)
- **Database Name:** `clearcod`
- **PostgreSQL Server Version:** `18.7 (3190d2f)`
- **Date:** 2026-11-28
- **Security Note:** No credentials, passwords, usernames, or full connection strings are included in this report.

---

## 1. Pre-Migration Branch & Connection Verification

1. **Git Secret Protection:** `.env.local` confirmed Git-ignored (`.gitignore:41:.env.*`) and untracked (`git ls-files .env.local` empty).
2. **Environment Isolation:** Verified zero conflicting inherited `DATABASE_URL` / `DATABASE_URL_UNPOOLED` shell variables before loading `.env.local`.
3. **Endpoint Guard:**
   - Pooled hostname (`DATABASE_URL`): `ep-young-thunder-bi5ywtn5-pooler.c-5.ap-southeast-1.aws.neon.tech`
   - Direct hostname (`DATABASE_URL_UNPOOLED`): `ep-young-thunder-bi5ywtn5.c-5.ap-southeast-1.aws.neon.tech`
   - Production endpoint (`ep-billowing-glade`) confirmed untouched.
4. **Live Connectivity & TLS (`npm.cmd run db:check`):**
   - **Pooled (`DATABASE_URL`):** **PASS** (`SELECT 1` OK, `clearcod`, `PostgreSQL 18.7`, `TLSv1.3`, `encrypted=true`, `authorized=true`, `verify-full` enforced, `peerCN=*.c-5.ap-southeast-1.aws.neon.tech`).
   - **Direct (`DATABASE_URL_UNPOOLED`):** **PASS** (`SELECT 1` OK, `clearcod`, `PostgreSQL 18.7`, `TLSv1.3`, `encrypted=true`, `authorized=true`, `verify-full` enforced, `peerCN=*.c-5.ap-southeast-1.aws.neon.tech`).
5. **Pre-Migration Clean State (`node scripts/db-verify-schema.ts`):**
   - Verified `0` tables in `public` schema and `0` rows in `drizzle.__drizzle_migrations` before running migrations.

---

## 2. Migration Execution & Idempotency Results

- **Command Executed:** `npx.cmd drizzle-kit migrate` (using direct `DATABASE_URL_UNPOOLED` with in-memory `sslmode=verify-full`; `drizzle-kit push` was NOT used).
- **Applied Migrations:**
  1. `0000_initial_clearcod_schema.sql` — recorded in `drizzle.__drizzle_migrations` (`id = 1`, `created_at = 1795862035950`)
  2. `0001_rls_and_security_hardening.sql` — recorded in `drizzle.__drizzle_migrations` (`id = 2`, `created_at = 1795862038137`)
- **First Run Result:** **PASS** (`[✓] migrations applied successfully!`, exit code `0`).
- **Second Run (Idempotency Check):** Re-ran `npx.cmd drizzle-kit migrate` — exited cleanly (`0`), did not reapply already-recorded migrations, and `drizzle.__drizzle_migrations` remained at exactly **`2`** rows.

---

## 3. Applied Schema & Integrity Verification (`scripts/db-verify-schema.ts`)

| Verification Category | Actual Count / Result | Status |
| --- | --- | --- |
| Application Tables in `public` | **12** (`audit_logs`, `couriers`, `import_records`, `orders`, `organization_memberships`, `organizations`, `receipt_allocations`, `receipts`, `settlement_batches`, `settlement_items`, `shipments`, `users`) | Verified |
| Missing / Unexpected Tables | `0` missing, `0` unexpected | Verified |
| Primary Keys | **12** (UUID PK on all 12 tables) | Verified |
| Foreign Keys (Total) | **27** (`0` with `ON DELETE CASCADE`; all use `ON DELETE RESTRICT`) | Verified |
| Composite Tenant Foreign Keys | **15** (`FOREIGN KEY (organization_id, ...)`) | Verified |
| Unique Constraints | **12** (plus expression & partial unique indexes) | Verified |
| `CHECK` Constraints | **46** | Verified |
| Financial `BIGINT` Columns | **15** across `orders` (1), `shipments` (5), `settlement_batches` (1), `settlement_items` (6), `receipts` (1), `receipt_allocations` (1) | Verified |
| Total Indexes (`public`) | **44** (PKs, unique constraints, partial unique indexes, query indexes) | Verified |
| Database Triggers | **9** (`audit_logs_immutable_trg`, `receipt_allocations_integrity_trg`, and 7 `*_set_updated_at_trg`) | Verified |
| Migration History Entries | **2** (`drizzle.__drizzle_migrations`) | Verified |

### Financial `BIGINT` Columns Verified
- `orders.expected_cod_poisha` (`NOT NULL`)
- `shipments`: `cod_collected_poisha`, `delivery_charge_poisha`, `return_charge_poisha`, `other_charge_poisha`, `adjustment_poisha` (`NOT NULL`)
- `settlement_batches.courier_reported_settlement_poisha` (`NOT NULL`, signed)
- `settlement_items`: `expected_cod_poisha`, `expected_delivery_charge_poisha`, `expected_return_charge_poisha`, `expected_other_charge_poisha`, `expected_adjustment_poisha` (`NOT NULL`), `courier_reported_net_poisha` (`NULLABLE`, signed)
- `receipts.amount_poisha` (`NOT NULL`, `> 0`)
- `receipt_allocations.allocated_poisha` (`NOT NULL`, `> 0`)

---

## 4. Row-Level Security (RLS) Configuration Verification

- **Enabled + Forced (`relrowsecurity = true` AND `relforcerowsecurity = true`):** All **11** tenant-scoped tables:
  - `organizations`, `organization_memberships`, `couriers`, `import_records`, `orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, `receipt_allocations`, `audit_logs`
- **RLS Policies Verified:** **11** policies (`tenant_isolation_*`, command `ALL`) bound to fail-closed `public.app_current_org_id()`.
- **Global Identity Table:** `users` intentionally has `rls_enabled = false` (cross-organization user identity table governed by server authentication).
- **Important Qualification:** RLS **configuration** is verified in PostgreSQL catalog metadata (`pg_class`, `pg_policies`), but **functional RLS isolation has NOT yet been verified** because the restricted non-owner, `NOBYPASSRLS` application role (`clearcod_app`) has not been provisioned yet.

---

## 5. Regression Test Results

- **`npm.cmd test`:** **PASS** — `16` total: **`14` passed**, **`2` pending (`todo`)**, **`0` failed** (`564ms`).
  - The 2 pending (`todo`) tests remain intentionally pending for restricted-role RLS isolation and concurrent `FOR UPDATE` receipt allocation integration testing in the next security milestone.
- **`npm.cmd run lint`:** **PASS** (`exit code 0`, 0 errors, 0 warnings).
- **`npx.cmd tsc --noEmit`:** **PASS** (`exit code 0`).
- **`npm.cmd run build`:** **PASS** (`exit code 0`, `/` and `/demo` prerendered cleanly).

---

## 6. Remaining Security Requirements & Next Milestone

1. **Provision Restricted Application Role (`clearcod_app`):** Provision a non-owner, `NOBYPASSRLS` runtime role following `drizzle/security/roles_and_grants.template.sql` on `dev-migration-test` and configure a separate runtime `DATABASE_URL` using that role (keeping the owner role strictly for migrations).
2. **Execute Functional Integration & RLS Tests:** Enable and run the 2 pending tests against `dev-migration-test` using `clearcod_app` to prove:
   - Fail-closed behavior when `app.current_org_id` is unset or invalid.
   - Cross-tenant read/write/FK isolation across two synthetic organizations.
   - `audit_logs` `UPDATE`/`DELETE` rejection.
   - Concurrent `SELECT ... FOR UPDATE` receipt allocation preventing over-allocation.
3. **Production Branch Unmodified:** The `production` parent branch (`ep-billowing-glade`) remains completely untouched and should only be migrated after restricted-role integration tests and security review succeed on `dev-migration-test`.
4. **Authentication & RBAC (Step 06):** Implement server-side session authentication, narrow `SECURITY DEFINER` membership lookup for login/workspace switching, and service-layer RBAC before exposing any database-backed API endpoints.
