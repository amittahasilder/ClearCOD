# ClearCOD — Role-Based Access Control (RBAC) Architecture

**Milestones:** Step 06D (Team & RBAC), Step 07B (Core Business APIs & Receipt Allocation), Step 07C (Orders Management), Step 07D (Couriers & Shipments Management), Step 08B.1–08B.2 (CSV Import Preview, Atomic Commit & Import History), Step 09A (Independent COD Reconciliation Engine), Step 09B (Persistent Reconciliation Snapshots & Discrepancy Review Workflow), Step 10A (Secure Settlement Management System), Step 10B (Secure Merchant Receipt Management)  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL 18.7)  
**Source of Truth:** `src/lib/rbac/permissions.ts`, `src/server/services/organization-context.ts`, `src/server/services/team-management.ts`, `src/server/services/orders.ts`, `src/server/services/couriers.ts`, `src/server/services/shipments.ts`, `src/server/services/import-preview.ts`, `src/server/services/import-commit.ts`, `src/server/services/import-history.ts`, `src/server/services/reconciliation-preview.ts`, `src/server/services/reconciliation-runs.ts`, `src/server/services/discrepancies.ts`, `src/server/services/settlements.ts`, `src/server/services/receipts.ts`, `drizzle/migrations/0007_team_management_security.sql`, `0011_permission_sync_hardening.sql`, `0014_orders_write_gateway_security.sql`, `0016_logistics_write_gateway_security.sql`, `0018_import_write_gateway_security.sql`, `0020_reconciliation_write_gateway_security.sql`, `0021_settlement_provenance_and_integrity.sql`, `0022_settlement_write_gateway_security.sql`, `0023_receipt_provenance_and_integrity.sql`, `0024_receipt_write_gateway_security.sql`

---

## 1. Security Model & Core Principles

ClearCOD uses a **deny-by-default, server-enforced, tenant-scoped RBAC model** backed by PostgreSQL Row-Level Security (`FORCE RLS`) and isolated `SECURITY DEFINER` stored procedures:

1. **Zero Client Trust:** Roles, organization IDs, user IDs, and permissions are never accepted as authoritative from browser state, query strings, request bodies, or unsigned client flags. Every protected route re-resolves the authenticated session (`Better Auth`), verified email status, immutable `public.users` identity mapping, active `public.organization_memberships` status, and role server-side on every request.
2. **Deny by Default:** Permission checks evaluate an explicit allowlist (`ROLE_PERMISSION_ALLOWLIST`). Any unknown role, missing membership, `SUSPENDED` membership, or unlisted permission returns `false` / `403 Forbidden`.
3. **Database-Layer Defense in Depth:** Even if an application route had a bug, the `clearcod_app` runtime role holds **zero direct INSERT/UPDATE/DELETE privileges** on `organizations`, `organization_memberships`, `organization_invitations`, `audit_logs`, or any financial table. All team mutations flow exclusively through narrowly scoped `SECURITY DEFINER` functions owned by `clearcod_team_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`) that re-verify caller `ACTIVE` `OWNER` membership inside the database transaction under a per-organization advisory lock.
4. **Narrowly Scoped Operational & Financial Write Gateways (Steps 07A–07C):** `clearcod_app` still holds **zero direct table writes** on all 13 `public.*` tables. Authorized mutations flow exclusively through dedicated `SECURITY DEFINER` roles (`clearcod_financial_definer` for receipt allocation and `clearcod_order_definer` for order create/update/cancel), each re-verifying caller permissions inside PostgreSQL under the shared `clearcod:org-team:<org>` advisory lock.

---

## 2. Role Hierarchy & Permission Matrix

ClearCOD defines five organization roles (`OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, `VIEWER`).

### 2.1 Currently Enforced Permissions (Steps 06D–09B)

These permissions are actively enforced today across server pages, API route handlers, and PostgreSQL `SECURITY DEFINER` routines:

| Permission | OWNER | ADMIN | FINANCE | OPERATIONS | VIEWER | Enforcement Scope |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| `workspace:read` | Allow | Allow | Allow | Allow | Allow | `/dashboard`, workspace switcher, `GET /api/organizations/current`, `GET /api/dashboard/summary` |
| `team:read` | Allow | Allow | Deny | Deny | Deny | `/dashboard/team`, `GET /api/team`, `app_list_organization_team_overview()` |
| `team:invite` | Allow | Deny | Deny | Deny | Deny | `POST /api/team/invitations`, `app_create_organization_invitation()` |
| `team:manage_invitations` | Allow | Deny | Deny | Deny | Deny | `POST /api/team/invitations/[id]/resend`, `revoke`, DB definer routines |
| `team:manage_members` | Allow | Deny | Deny | Deny | Deny | `POST /api/team/members/[membershipId]`, `app_manage_organization_member()` |
| `couriers:read` | Allow | Allow | Allow | Allow | Allow | `/dashboard/couriers`, `GET /api/couriers`, `GET /api/couriers/[id]` |
| `couriers:write` | Allow | Allow | Deny | Deny | Deny | `POST /api/couriers`, `PATCH /api/couriers/[id]`, `clearcod_logistics_definer` courier gateways |
| `orders:read` | Allow | Allow | Allow | Allow | Allow | `/dashboard/orders`, `/dashboard/orders/[id]`, `GET /api/orders`, `GET /api/orders/[id]` |
| `orders:write` | Allow | Allow | Deny | Allow | Deny | `/dashboard/orders/new`, `/edit`, `POST /api/orders`, `PATCH /api/orders/[id]`, `POST /api/orders/[id]/cancel`, `clearcod_order_definer` gateways |
| `shipments:read` | Allow | Allow | Allow | Allow | Allow | `/dashboard/shipments`, `/dashboard/shipments/[id]`, `GET /api/shipments`, `GET /api/shipments/[id]` |
| `shipments:write` | Allow | Allow | Deny | Allow | Deny | `/dashboard/shipments/new`, `/edit`, `POST /api/shipments`, `PATCH /api/shipments/[id]`, `POST /api/shipments/[id]/status`, `clearcod_logistics_definer` shipment gateways |
| `settlements:read` | Allow | Allow | Allow | Deny | Allow | `/dashboard/settlements`, `/dashboard/settlements/[id]`, `GET /api/settlements`, `GET /api/settlements/[id]` |
| `settlements:write` | Allow | Allow | Allow | Deny | Deny | `POST /api/settlements`, `app_create_synthetic_settlement()` (`clearcod_settlement_definer`, synthetic snapshot-derived creation only) |
| `receipts:read` | Allow | Allow | Allow | Deny | Allow | `/dashboard/receipts`, `/dashboard/receipts/[id]`, `GET /api/receipts`, `GET /api/receipts/[id]`, `GET /api/receipt-allocations` |
| `receipts:write` | Allow | Allow | Allow | Deny | Deny | `/dashboard/receipts/new`, `POST /api/receipts`, `app_create_synthetic_receipt()` (`clearcod_receipt_definer`, synthetic test receipt creation only) |
| `receipts:allocate` | Allow | Allow | Allow | Deny | Deny | `POST /api/receipt-allocations`, `app_allocate_receipt_to_batch()` |
| `imports:preview` | Allow | Allow | Allow | Deny | Deny | `/dashboard/import`, `POST /api/imports/preview` (read-only CSV validation & signed confirmation token issuance) |
| `imports:commit` | Allow | Allow | Allow | Deny | Deny | `POST /api/imports/commit`, `app_commit_csv_import()` (`clearcod_import_definer`, atomic source record commit) |
| `imports:history:read` | Allow | Allow | Allow | Deny | Deny | `/dashboard/import/history`, `/dashboard/import/history/[id]`, `GET /api/imports`, `GET /api/imports/[id]`, `GET /api/imports/[id]/rows` |
| `reconciliation:read` | Allow | Allow | Allow | Deny | Deny | `/dashboard/reconciliation`, `/dashboard/reconciliation/runs/[id]`, `GET /api/reconciliation/preview`, `GET /api/reconciliation/runs`, `GET /api/reconciliation/runs/[id]` |
| `reconciliation:write` | Allow | Allow | Allow | Deny | Deny | `POST /api/reconciliation/runs`, `app_save_reconciliation_run()` (`clearcod_reconciliation_definer`, server-recalculated immutable snapshot & discrepancy creation) |
| `discrepancies:read` | Allow | Allow | Allow | Deny | Deny | `/dashboard/discrepancies`, `/dashboard/discrepancies/[id]`, `GET /api/discrepancies`, `GET /api/discrepancies/[id]` |
| `discrepancies:review` | Allow | Allow | Allow | Deny | Deny | `POST /api/discrepancies/[id]/review`, `app_transition_discrepancy_case()` (`clearcod_reconciliation_definer`, optimistic-locked review status, notes & reason categories) |
| `reports:financial:read` | Allow | Allow | Allow | Deny | Allow | `GET /api/dashboard/summary` financial block & live `/dashboard` financial KPIs |

### 2.2 Future Reserved Permissions

All previously reserved financial write permissions (`settlements:write` in Step 10A and `receipts:write` in Step 10B) are now actively enforced for their scoped synthetic test gateways. `FUTURE_RESERVED_PERMISSIONS` is currently empty.

> **Important Distinction:** `OPERATIONS` can manage orders (`orders:write`) and shipments (`shipments:write`) and read couriers (`couriers:read`), but is strictly excluded from `couriers:write`, `settlements:*`, `receipts:*`, and `reports:financial:read`. `FINANCE` can read couriers/orders/shipments and allocate receipts (`receipts:allocate`), but is strictly excluded from `couriers:write`, `orders:write`, `shipments:write`, and all `team:*` controls. `VIEWER` has zero write permissions anywhere.

---

## 3. Server-Side Authorization Pipeline

Every protected page and API endpoint routes through `requireOrganizationPermission(requestHeaders, permission)` in `src/server/services/organization-context.ts`:

```mermaid
flowchart TD
    Req["HTTP Request (Cookie + Origin)"] --> CSRF["Same-Origin CSRF Check (on POST/PATCH/DELETE)"]
    CSRF --> Auth["Better Auth Session Verification (auth.*)"]
    Auth -->|"Unauthenticated"| R401["401 / Redirect /login"]
    Auth --> VerifyEmail["Verified Email Check"]
    VerifyEmail -->|"Unverified"| R403E["403 / Redirect /verify-email"]
    VerifyEmail --> Identity["Immutable Domain Identity Lookup (public.users via clearcod_identity_definer)"]
    Identity -->|"Not Mapped"| R409P["409 / Redirect /account"]
    Identity --> Memberships["List User Memberships (clearcod_org_onboarding_definer)"]
    Memberships -->|"0 Active, >=1 Suspended"| R403S["403 MEMBERSHIP_SUSPENDED"]
    Memberships -->|"0 Active, 0 Suspended"| R409O["409 / Redirect /onboarding"]
    Memberships --> ActiveSelect{"Active Org Resolution"}
    ActiveSelect -->|"1 Active Org"| Resolve["Select Single Active Org"]
    ActiveSelect -->|">1 Active Orgs + Valid Cookie"| Resolve
    ActiveSelect -->|">1 Active Orgs + Missing/Invalid Cookie"| R409W["409 WORKSPACE_SELECTION_REQUIRED"]
    Resolve --> RBAC{"roleHasPermission(role, permission)"}
    RBAC -->|"False"| R403P["403 FORBIDDEN (No Team/Tenant Data Returned)"]
    RBAC -->|"True"| DB["Execute Scoped Transaction (SET LOCAL app.current_org_id + Definer Routine)"]
```

### Multi-Workspace Selection Security
- Cookie name: `clearcod_active_org_id` (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production).
- **Never silently picks an arbitrary organization** when a user has multiple `ACTIVE` memberships and no valid cookie; instead returns `WORKSPACE_SELECTION_REQUIRED` (`409`) and renders `<WorkspaceSelectorScreen />`.
- When a user selects a workspace via `POST /api/organizations/select`, the server verifies that the requested `organizationId` is an `ACTIVE` membership belonging to the authenticated user before setting the cookie.
- On every subsequent request, the cookie value is re-validated against live database memberships (so suspended or cross-tenant organization IDs in a tampered cookie are immediately rejected).

---

## 4. OWNER & Membership Safety Invariants

Enforced inside PostgreSQL (`public.app_manage_organization_member`) under transaction-scoped `pg_advisory_xact_lock(hashtext('clearcod:org-team:' || p_organization_id::text))`:

1. **OWNER-Only Team Mutations:** Only an `ACTIVE` `OWNER` of the target organization can invite, resend, revoke, change roles, suspend, or reactivate members. `ADMIN` can view team data (`team:read`) but receives `403` on all mutation endpoints.
2. **No OWNER Assignment or Escalation:** Neither invitations nor role changes may assign `OWNER`. Database `CHECK (role IN ('ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER'))` enforces this on `organization_invitations`, and `app_manage_organization_member` rejects `OWNER` as a target role. Ownership transfer is explicitly out of scope.
3. **Self-Protection:** An `OWNER` cannot change their own role or suspend themselves (`CANNOT_MODIFY_SELF`).
4. **OWNER / Last-OWNER Protection:** Target rows with `role = 'OWNER'` cannot be modified or suspended (`OWNER_PROTECTED`), and an additional active-owner count check guarantees an organization can never end up with zero active owners (`LAST_OWNER_PROTECTED`).
5. **Immediate Suspended-Member Lockout:** Because session authorization checks live membership `status = 'ACTIVE'` on every request, suspending a member revokes access to `/dashboard`, `/dashboard/team`, and all organization API routes immediately without waiting for session expiry.
6. **Atomic Audit Logging:** Every mutation writes an immutable row to `public.audit_logs` inside the exact same PostgreSQL transaction (`TEAM_INVITATION_CREATED`, `TEAM_INVITATION_RESENT`, `TEAM_INVITATION_REVOKED`, `TEAM_INVITATION_ACCEPTED`, `TEAM_MEMBER_ROLE_CHANGED`, `TEAM_MEMBER_SUSPENDED`, `TEAM_MEMBER_REACTIVATED`). If the transaction rolls back, no partial state or orphaned audit log remains.

---

## 5. Thirteen-Role PostgreSQL Privilege Separation

| PostgreSQL Role | Login | Purpose & Exact Boundaries |
| --- | :---: | --- |
| `clearcod_owner` | Yes (Migration Only) | Schema migrations & DDL via `.env.migration.local`. Never used by Next.js runtime. |
| `clearcod_auth` | Yes (Runtime Auth) | `auth.*` schema only (Better Auth). Zero privileges on `public.*`. |
| `clearcod_app` | Yes (Runtime App) | `SELECT`-only on the 17 `FORCE RLS` tenant tables + `EXECUTE` on explicitly granted identity (2), onboarding (3), team (8), receipt-allocation (1), order-management (3), courier/shipment logistics (6), atomic CSV import (1), reconciliation/discrepancy (2), synthetic settlement (1), and synthetic receipt (1) `SECURITY DEFINER` functions. Zero direct table writes. Zero access to `public.users`, `auth.*`, or `drizzle.*`. |
| `clearcod_identity_definer` | `NOLOGIN` | Owns 2 identity mapping functions (`public.users` only). `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_org_onboarding_definer` | `NOLOGIN` | Owns 3 onboarding/membership lookup functions. `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_team_definer` | `NOLOGIN` | Owns 8 team/invitation functions + narrowly scoped `team_definer_invitation_by_token_hash` SELECT policy. `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_financial_definer` | `NOLOGIN` | Owns `app_allocate_receipt_to_batch` (`OWNER`/`ADMIN`/`FINANCE` only, idempotent, advisory-locked against `clearcod:org-team:<org>`). `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_order_definer` | `NOLOGIN` | Owns `enforce_order_mutation_integrity` (trigger) and `app_create_order`, `app_update_order`, `app_cancel_order` (`OWNER`/`ADMIN`/`OPERATIONS` only, idempotent, row-version locked, advisory-locked against `clearcod:org-team:<org>`). `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_logistics_definer` | `NOLOGIN` | Owns `enforce_courier_mutation_integrity` & `enforce_shipment_mutation_integrity` (triggers) plus 6 courier/shipment gateways (`OWNER`/`ADMIN` for couriers; `OWNER`/`ADMIN`/`OPERATIONS` for shipments, `FOR UPDATE` locks on `orders`/`couriers`/`shipments`). `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_import_definer` | `NOLOGIN` | Owns `enforce_import_record_immutability`, `prevent_import_source_row_mutation` (triggers) and `app_commit_csv_import` (`OWNER`/`ADMIN`/`FINANCE` only, actor-bound durable idempotency, `FOR SHARE` courier/shipment freshness locks, `clearcod:org-team:<org>` shared lock, append-only INSERT into `import_records`/`import_source_rows`/`audit_logs` only). `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_reconciliation_definer` | `NOLOGIN` | Owns 4 immutability triggers (`enforce_reconciliation_run_immutability`, `prevent_reconciliation_result_row_mutation`, `enforce_discrepancy_case_immutability`, `prevent_discrepancy_review_event_mutation`) and 2 gateways (`app_save_reconciliation_run`, `app_transition_discrepancy_case`) restricted to `OWNER`/`ADMIN`/`FINANCE` under `clearcod:org-team:<org>` shared lock, `FOR SHARE` courier/shipment/order freshness locks, and `FOR UPDATE` discrepancy row-version concurrency locks. `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_settlement_definer` | `NOLOGIN` | Owns 3 provenance/isolation triggers (`enforce_settlement_batch_provenance_immutability`, `enforce_settlement_item_provenance_immutability`, `enforce_synthetic_settlement_not_allocatable`) and 1 gateway (`app_create_synthetic_settlement`) restricted to `OWNER`/`ADMIN`/`FINANCE`, deriving all settlement items/amounts exclusively from immutable snapshots with actor-bound idempotency, cross-batch event uniqueness, and atomic audit logging. `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_receipt_definer` | `NOLOGIN` | Owns 2 provenance/isolation triggers (`enforce_receipt_provenance_immutability`, `enforce_synthetic_receipt_not_allocatable`) and 1 gateway (`app_create_synthetic_receipt`) restricted to `OWNER`/`ADMIN`/`FINANCE`, enforcing active courier checks, case-insensitive reference uniqueness, actor-bound idempotency, and atomic audit logging. `NOSUPERUSER`, `NOBYPASSRLS`. |

All `SECURITY DEFINER` functions declare `SET search_path = pg_catalog, pg_temp`, use static parameterized SQL (zero dynamic `EXECUTE`), and have `REVOKE ALL ON FUNCTION ... FROM PUBLIC` and `FROM clearcod_auth`.


## Step 10C — Payment Reconciliation RBAC Boundaries
- `/dashboard/payment-reconciliation` and `GET /api/receipt-allocations`:
  - Allowed: `OWNER`, `ADMIN`, `FINANCE`, `VIEWER` (`VIEWER` is strictly read-only with allocation controls hidden).
  - Denied: `OPERATIONS` (`403` / Access Restricted), suspended, unverified, and unauthenticated callers.
- `POST /api/receipt-allocations` (both synthetic and legacy):
  - Allowed: `OWNER`, `ADMIN`, `FINANCE` only (re-verified live inside PostgreSQL under `pg_advisory_xact_lock_shared('clearcod:org-team:<org>')`).
  - Denied: `VIEWER`, `OPERATIONS`, suspended, unverified, and unauthenticated callers (`401`/`403`).


## Step 11 — Reporting & CSV Export RBAC Permissions
- Activated explicit reporting permissions in `src/lib/rbac/permissions.ts`:
  - `reports:financial:read`: `OWNER`, `ADMIN`, `FINANCE`, `VIEWER` (denied to `OPERATIONS`).
  - `reports:operational:read`: `OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, `VIEWER` (operational shipment analytics only, zero financial fields).
  - `reports:export`: `OWNER`, `ADMIN`, `FINANCE`, `VIEWER` (financial CSV exports; `OPERATIONS` may export operational `shipments` CSV only).
- Discrepancy reports (`/api/reports/discrepancies` and `report=discrepancies` CSV export) enforce `discrepancies:read` in addition to `reports:financial:read`, keeping `VIEWER` and `OPERATIONS` excluded (`403`).
