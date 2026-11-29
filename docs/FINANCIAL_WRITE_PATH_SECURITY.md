# ClearCOD — Secure Financial Write-Path & Role Security Design

**Milestone:** Step 07A — Database-Level Financial Integrity and Secure Write-Path Hardening  
**Key Components:** `drizzle/migrations/0009_financial_integrity_and_write_gateway.sql`, `scripts/db-provision-financial-role.ts`, `src/server/services/receipt-allocation.ts`, `src/server/services/financial-allocation-gateway.ts`

---

## 1. Database Integrity vs. Authenticated Server Authorization

ClearCOD maintains a strict architectural boundary between two distinct security layers:

1. **Database-Level Financial Integrity (Unconditional Ledger Invariants):**
   - Enforced by PostgreSQL `CHECK` constraints, partial unique indexes, tenant-safe composite foreign keys (`ON DELETE RESTRICT`), `ENABLE + FORCE RLS`, no-delete triggers, and locked `AFTER INSERT OR UPDATE` balance triggers.
   - Protects financial correctness **even against direct SQL writes** by any `NOBYPASSRLS` role, preventing over-allocation, negative/zero amounts, cross-courier mismatches, parent reductions below allocated balances, and stale-snapshot races.
2. **Authenticated Server Authorization (Identity + RBAC + Audit Gateway):**
   - Enforced by the Next.js server layer (`requireOrganizationPermission(headers, "receipts:write")`) **and independently re-verified** inside PostgreSQL `public.app_allocate_receipt_to_batch(...)`:
     - Live verified Better Auth session (`auth."user".email_verified = true`)
     - Active immutable domain user identity (`public.users.is_active = true`)
     - Transaction-scoped tenant context (`app.current_org_id` present and equal to target `p_organization_id`)
     - Active organization (`public.organizations.is_active = true`)
     - Active organization membership (`status = 'ACTIVE'`; `SUSPENDED` explicitly rejected)
     - Explicit financial RBAC role allowlist (`OWNER`, `ADMIN`, `FINANCE` allowed; `OPERATIONS` and `VIEWER` rejected with `42501` / `FORBIDDEN`)
     - Atomic creation of `receipt_allocations`, `settlement_batches.status` update (`PARTIALLY_CONFIRMED` / `CONFIRMED`), and immutable `RECEIPT_ALLOCATED` row in `public.audit_logs`.

> **Important Distinction:** `SET LOCAL app.current_org_id` is a PostgreSQL tenant-isolation boundary, **not** an authentication mechanism. All future HTTP routes in Step 07B must derive `authUserId`, `organizationId`, and `role` strictly from verified server sessions before invoking the gateway.

---

## 2. Seven-Role PostgreSQL Least-Privilege Model (Step 07A)

| PostgreSQL Role | Login | Purpose & Step 07A Boundaries |
| --- | :---: | --- |
| `clearcod_owner` | Yes (Migrations Only) | DDL migrations via `.env.migration.local`. Never used by application runtime. |
| `clearcod_auth` | Yes (Runtime Auth) | `auth.*` schema only. Zero privileges on `public.*` tables or financial functions. |
| `clearcod_app` | Yes (Runtime App) | `SELECT`-only on the 12 `FORCE RLS` tenant tables + `EXECUTE` on identity (2), onboarding (3), and team (8) functions. **Zero direct financial DML privileges and zero `EXECUTE` on `app_allocate_receipt_to_batch(...)` during Step 07A.** |
| `clearcod_identity_definer` | `NOLOGIN` | Owns 2 identity functions (`NOSUPERUSER`, `NOBYPASSRLS`). |
| `clearcod_org_onboarding_definer` | `NOLOGIN` | Owns 3 onboarding/membership lookup functions (`NOSUPERUSER`, `NOBYPASSRLS`). |
| `clearcod_team_definer` | `NOLOGIN` | Owns 8 team/invitation functions (`NOSUPERUSER`, `NOBYPASSRLS`). |
| `clearcod_financial_definer` | `NOLOGIN` | Owns 4 financial integrity trigger functions + `public.app_allocate_receipt_to_batch(...)` (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, `NOREPLICATION`, `NOBYPASSRLS`). |

### Column-Level Minimum Privileges on `clearcod_financial_definer`
- `auth."user"`: `SELECT (id, email_verified)` only
- `public.users`: `SELECT (id, auth_user_id, is_active)` only
- `public.organizations`: `SELECT (id, is_active)` only
- `public.organization_memberships`: `SELECT (organization_id, user_id, role, status)` only
- `public.receipts`: `SELECT (id, organization_id, courier_id, amount_poisha, status, row_version)`, `UPDATE (row_version)` only (cannot alter `amount_poisha`, `status`, or `courier_id`!)
- `public.settlement_batches`: `SELECT (id, organization_id, courier_id, courier_reported_settlement_poisha, status, row_version)`, `UPDATE (status, row_version, updated_at)` only (cannot alter `courier_reported_settlement_poisha`!)
- `public.receipt_allocations`: `SELECT (...)`, `INSERT (organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id, status)` only (zero `UPDATE`, zero `DELETE`!)
- `public.audit_logs`: `SELECT (id, organization_id)`, `INSERT (...)` only (zero `UPDATE`, zero `DELETE`!)
- All 6 financial functions declare `SET search_path = pg_catalog, pg_temp`, use fully qualified object names and zero dynamic SQL, and revoke `EXECUTE` from `PUBLIC`, `clearcod_auth`, and `clearcod_app`.

---

## 3. Audit Trail & Error Sanitization

- Every successful allocation through `public.app_allocate_receipt_to_batch(...)` writes an append-only `RECEIPT_ALLOCATED` record inside the exact same transaction, recording `actor_user_id`, `entity_type = 'receipt_allocation'`, `entity_id = allocation_id`, `request_id`, `before_state` (`actorRole`, `batchStatus`, prior receipt & batch allocated sums), and `after_state` (`allocationId`, `allocatedPoisha`, updated `batchStatus`, remaining balances).
- Any failure before `COMMIT` rolls back `receipt_allocations`, `settlement_batches`, `receipts.row_version`, and `audit_logs` atomically.
- `mapDatabaseAllocationError()` translates PostgreSQL errors into sanitized `ReceiptAllocationError` codes so raw SQL, trigger names, constraint names, or internal identifiers never leak to callers.

---

## 4. Remaining Bypass Risks & Honest Security Boundaries

1. **Database Owners & Superusers:** PostgreSQL database owners (`clearcod_owner`) and platform superusers can drop triggers, alter roles, or disable RLS (`ALTER TABLE ... DISABLE TRIGGER / NO FORCE ROW LEVEL SECURITY`). Operational defense requires strict separation of `.env.migration.local`, CI/CD-only migration credentials, audit reviews on DDL changes, and never exposing `clearcod_owner` to application runtimes.
2. **Reserved Financial API Activation (Step 07B):** In Step 07A, no public financial HTTP routes exist and `clearcod_app` is explicitly revoked from `app_allocate_receipt_to_batch(...)`. Step 07B must:
   - Grant `EXECUTE` on explicitly reviewed financial gateway functions (`app_allocate_receipt_to_batch` and future receipt/order/shipment/batch gateways) to `clearcod_app` (or a dedicated runtime financial pool role) **without** granting direct financial table DML.
   - Enforce same-origin CSRF validation, rate limiting, strict request schema validation (decimal BDT string -> `bigint` poisha), and server-side RBAC (`requireOrganizationPermission`) on every route.
3. **Unreviewed Reversal & Dispute Workflows:** Formal receipt/allocation reversal procedures and negative-settlement carry-forward rules remain deferred until merchant workflows are validated with redacted real-world settlement sheets.
