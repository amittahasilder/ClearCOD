# ClearCOD — Role-Based Access Control (RBAC) Architecture

**Milestone:** Step 06D — Secure Team Management, Member Invitations, and RBAC  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL 18.7)  
**Source of Truth:** `src/lib/rbac/permissions.ts`, `src/server/services/organization-context.ts`, `src/server/services/team-management.ts`, `drizzle/migrations/0007_team_management_security.sql`

---

## 1. Security Model & Core Principles

ClearCOD uses a **deny-by-default, server-enforced, tenant-scoped RBAC model** backed by PostgreSQL Row-Level Security (`FORCE RLS`) and isolated `SECURITY DEFINER` stored procedures:

1. **Zero Client Trust:** Roles, organization IDs, user IDs, and permissions are never accepted as authoritative from browser state, query strings, request bodies, or unsigned client flags. Every protected route re-resolves the authenticated session (`Better Auth`), verified email status, immutable `public.users` identity mapping, active `public.organization_memberships` status, and role server-side on every request.
2. **Deny by Default:** Permission checks evaluate an explicit allowlist (`ROLE_PERMISSION_ALLOWLIST`). Any unknown role, missing membership, `SUSPENDED` membership, or unlisted permission returns `false` / `403 Forbidden`.
3. **Database-Layer Defense in Depth:** Even if an application route had a bug, the `clearcod_app` runtime role holds **zero direct INSERT/UPDATE/DELETE privileges** on `organizations`, `organization_memberships`, `organization_invitations`, `audit_logs`, or any financial table. All team mutations flow exclusively through narrowly scoped `SECURITY DEFINER` functions owned by `clearcod_team_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`) that re-verify caller `ACTIVE` `OWNER` membership inside the database transaction under a per-organization advisory lock.
4. **No Financial Write Escalation in Step 06D:** Financial tables (`orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, `receipt_allocations`, `couriers`, `import_records`) remain strictly read-only for `clearcod_app`.

---

## 2. Role Hierarchy & Permission Matrix

ClearCOD defines five organization roles (`OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, `VIEWER`).

### 2.1 Currently Enforced Permissions (Step 06D)

These permissions are actively enforced today across server pages, API route handlers, and PostgreSQL `SECURITY DEFINER` routines:

| Permission | OWNER | ADMIN | FINANCE | OPERATIONS | VIEWER | Enforcement Scope |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| `workspace:read` | Allow | Allow | Allow | Allow | Allow | `/dashboard`, workspace switcher, `GET /api/organizations/current` |
| `team:read` | Allow | Allow | Deny | Deny | Deny | `/dashboard/team`, `GET /api/team`, `app_list_organization_team_overview()` |
| `team:invite` | Allow | Deny | Deny | Deny | Deny | `POST /api/team/invitations`, `app_create_organization_invitation()` |
| `team:manage_invitations` | Allow | Deny | Deny | Deny | Deny | `POST /api/team/invitations/[id]/resend`, `POST /api/team/invitations/[id]/revoke`, DB definer routines |
| `team:manage_members` | Allow | Deny | Deny | Deny | Deny | `PATCH /api/team/members/[membershipId]`, `app_manage_organization_member()` |

### 2.2 Future Reserved Permissions (Upcoming Operational & Financial Milestones)

These permissions are explicitly modeled in `src/lib/rbac/permissions.ts` (`FutureReservedPermission`) so future milestones adopt consistent boundaries, **without granting any financial database write privileges in Step 06D**:

| Reserved Permission | OWNER | ADMIN | FINANCE | OPERATIONS | VIEWER | Planned Module |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| `orders:read` | Reserved | Reserved | Reserved | Reserved | Reserved | Orders ledger |
| `orders:write` | Reserved | Reserved | Deny | Reserved | Deny | Order imports & management |
| `shipments:read` | Reserved | Reserved | Reserved | Reserved | Reserved | Courier shipments |
| `shipments:write` | Reserved | Reserved | Deny | Reserved | Deny | Shipment imports & updates |
| `settlements:read` | Reserved | Reserved | Reserved | Deny | Reserved | Settlement batches & items |
| `settlements:write` | Reserved | Reserved | Reserved | Deny | Deny | Settlement imports & reconciliation |
| `receipts:read` | Reserved | Reserved | Reserved | Deny | Reserved | Bank receipts & allocations |
| `receipts:write` | Reserved | Reserved | Reserved | Deny | Deny | Receipt recording & allocation |
| `reports:financial:read` | Reserved | Reserved | Reserved | Deny | Reserved | Financial summary & variance exports |

> **Important Distinction:** `OPERATIONS` is intentionally excluded from `settlements:*`, `receipts:*`, and `reports:financial:read`. `FINANCE` is excluded from `orders:write`, `shipments:write`, and all `team:*` controls. `VIEWER` has zero write permissions anywhere.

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

## 5. Six-Role PostgreSQL Privilege Separation

| PostgreSQL Role | Login | Purpose & Exact Boundaries |
| --- | :---: | --- |
| `clearcod_owner` | Yes (Migration Only) | Schema migrations & DDL via `.env.migration.local`. Never used by Next.js runtime. |
| `clearcod_auth` | Yes (Runtime Auth) | `auth.*` schema only (Better Auth). Zero privileges on `public.*`. |
| `clearcod_app` | Yes (Runtime App) | `SELECT`-only on the 12 `FORCE RLS` tenant tables + `EXECUTE` on explicitly granted identity (2), onboarding (3), and team (8) `SECURITY DEFINER` functions. Zero direct table writes. Zero access to `public.users`, `auth.*`, or `drizzle.*`. |
| `clearcod_identity_definer` | `NOLOGIN` | Owns 2 identity mapping functions (`public.users` only). `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_org_onboarding_definer` | `NOLOGIN` | Owns 3 onboarding/membership lookup functions. `NOSUPERUSER`, `NOBYPASSRLS`. |
| `clearcod_team_definer` | `NOLOGIN` | Owns 8 team/invitation functions + narrowly scoped `team_definer_invitation_by_token_hash` SELECT policy. `NOSUPERUSER`, `NOBYPASSRLS`. |

All `SECURITY DEFINER` functions declare `SET search_path = pg_catalog, pg_temp`, use static parameterized SQL (zero dynamic `EXECUTE`), and have `REVOKE ALL ON FUNCTION ... FROM PUBLIC` and `FROM clearcod_auth`.
