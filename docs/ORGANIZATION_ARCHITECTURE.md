# ClearCOD — Organization Onboarding & Tenant Authorization Architecture (Step 06C)

- **Project:** ClearCOD
- **Database:** Neon PostgreSQL `18.7` on isolated development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Singapore)
- **Migration Applied:** `drizzle/migrations/0005_organization_onboarding_security.sql`
- **Role Provisioning Script:** `scripts/db-provision-onboarding-role.ts` (template: `drizzle/security/onboarding_role_and_grants.template.sql`)
- **Production Branch (`ep-billowing-glade`):** Untouched
- **Security Note:** Zero passwords, secrets, tokens, or connection strings appear in this document.

---

## 1. Organization Onboarding Flow & Scope

ClearCOD reuses the existing reviewed `public.organizations`, `public.organization_memberships`, and `public.audit_logs` tables without altering existing columns or adding unreviewed schema fields:

- **Supported Onboarding Fields:**
  - `Business Name` (`2..100` characters, trimmed & normalized on client and server)
  - `Country`: fixed `Bangladesh (BD)`
  - `Currency`: fixed `BDT` (enforced by `organizations_currency_bdt_chk`)
  - `Timezone`: validated allowlist defaulting to `Asia/Dhaka`
  - *(Note: `business_type` is not a column on the reviewed `public.organizations` schema and was intentionally not added in Step 06C.)*
- **Single Initial Self-Service Workspace Scope:** In Step 06C, each verified, mapped domain user can create one initial self-service business workspace. Multi-workspace creation and workspace switching will be introduced in a later milestone.
- **No Name-Based Business Joining:** Every created workspace generates a unique slug combining a sanitized prefix and a cryptographically random 8-character hex suffix (`generateOrganizationSlug`), so two merchants with identical business names always receive separate isolated `organizations` rows and never merge or join each other's workspace.

```mermaid
sequenceDiagram
    participant U as User Browser
    participant API as POST /api/organizations/onboarding
    participant Svc as organization-context.ts (clearcod_app)
    participant DB as PostgreSQL (clearcod_org_onboarding_definer)

    U->>API: POST { businessName, country: "BD", currency: "BDT", timezone }
    API->>API: validateSameOriginRequest (CSRF / Origin check)
    API->>Svc: createInitialOrganization(headers, allowlistedFieldsOnly)
    Svc->>Svc: Live Better Auth session + emailVerified + mapped domain identity
    Svc->>DB: BEGIN -> create_initial_organization_for_user(authUserId, ...)
    DB->>DB: Recheck auth.user verified + active public.users mapping
    DB->>DB: pg_advisory_xact_lock(user) — serializes concurrent attempts
    DB->>DB: Check existing memberships under role-scoped RLS (fail closed if any)
    DB->>DB: set_config('app.current_org_id', newOrgId, true)
    DB->>DB: INSERT organizations + INSERT organization_memberships (OWNER, ACTIVE) + INSERT audit_logs (ORGANIZATION_CREATED)
    DB->>DB: Clear transaction-local settings -> COMMIT
    API-->>U: 201 { ok: true, organization, membership: { role: "OWNER", status: "ACTIVE" } }
```

---

## 2. Membership Lifecycle & Initial `OWNER` Assignment

- **Server-Only `OWNER` Assignment:** `create_initial_organization_for_user(...)` hardcodes `role = 'OWNER'` and `status = 'ACTIVE'`. Client-supplied `role`, `status`, `userId`, `authUserId`, or `organizationId` fields are ignored at both the API route and database function layers.
- **Privilege Escalation Prevention:** If a user already holds ANY `ACTIVE` membership (including `VIEWER`, `FINANCE`, `OPERATIONS`, `ADMIN`, or `OWNER`), onboarding fails closed with HTTP `409 ALREADY_HAS_WORKSPACE`—an existing member cannot self-assign `OWNER` by calling onboarding again.
- **Inactive / Conflicting Membership Fail-Closed:** If a user holds an `INVITED` or `SUSPENDED` membership, onboarding fails closed with HTTP `403 CONFLICTING_MEMBERSHIP`, and dashboard/tenant API access is denied (`403` / redirect to `/account`).
- **Atomic Rollback:** Organization creation, `OWNER` membership creation, and `ORGANIZATION_CREATED` audit logging execute inside a single PostgreSQL transaction. Failure at any step rolls back all three records together.

---

## 3. Least-Privilege Database Role Architecture (5 Separated Roles)

| Role | Login | Attributes | Exact Scope |
| --- | :---: | --- | --- |
| `clearcod_owner` | Yes (`.env.migration.local`) | Schema owner / migrator | Drizzle migrations & provisioning scripts ONLY. Never used in app runtime. |
| `clearcod_auth` | Yes (`.env.local` `AUTH_DATABASE_URL`) | `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT` | CRUD ONLY on 5 `auth.*` tables. Zero access to `public.*`, `drizzle.*`, or any DB security functions. |
| `clearcod_app` | Yes (`.env.local` `DATABASE_URL`) | `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT` | **Read-only (`SELECT`)** on the 11 `FORCE RLS` tenant tables + `EXECUTE` ONLY on the 2 identity functions (`0004`) and 3 onboarding/membership functions (`0005`). **Zero** direct `INSERT/UPDATE/DELETE` on any table, **zero** direct access to `public.users` or `auth.*`. |
| `clearcod_identity_definer` | **NOLOGIN** | `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT` | Owns Step 06B.2 identity mapping functions; column-level access on `auth."user"` & `public.users` only. |
| `clearcod_org_onboarding_definer` | **NOLOGIN** | `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT` | Owns Step 06C onboarding & membership functions (`SET search_path = pg_catalog, pg_temp`, zero dynamic SQL). Holds ONLY minimal `SELECT` on `auth."user"` & `public.users`, `SELECT/INSERT` on `organizations` & `organization_memberships`, and `SELECT(id,organization_id)/INSERT` on `audit_logs`. **Zero** `UPDATE/DELETE`, **zero** access to financial tables (`orders`, `shipments`, `settlement_batches`, `receipts`, `receipt_allocations`) or sensitive `auth.*` tables. |

### FORCE RLS Bootstrap Without Weakening RLS

- **No RLS Disabling & No `BYPASSRLS`:** All 11 tenant tables keep `ENABLE + FORCE ROW LEVEL SECURITY`.
- **Two Strictly Role-Scoped Fail-Closed SELECT Policies (`TO clearcod_org_onboarding_definer` ONLY):**
  - `onboarding_definer_user_memberships_select` on `public.organization_memberships`: `FOR SELECT TO clearcod_org_onboarding_definer USING (user_id = public.app_current_user_id())`
  - `onboarding_definer_member_orgs_select` on `public.organizations`: `FOR SELECT TO clearcod_org_onboarding_definer USING (EXISTS (SELECT 1 FROM public.organization_memberships m WHERE m.organization_id = public.organizations.id AND m.user_id = public.app_current_user_id()))`
  - These policies do NOT apply to `clearcod_app` or `PUBLIC`.
- **INSERT Compliance:** Inside `create_initial_organization_for_user`, the new UUID is generated first and bound via `set_config('app.current_org_id', v_org_id::text, true)`, satisfying the existing `tenant_isolation_*` `WITH CHECK` policies on `organizations`, `organization_memberships`, and `audit_logs`. Both `app.current_org_id` and `app.current_user_id` are cleared before returning.

---

## 4. Server-Side Tenant Context & Concurrency Guarantees

1. **Trusted Server-Caller Boundary:** The 3 `clearcod_org_onboarding_definer` functions trust their authorized server caller (`clearcod_app`) and are NOT independently an authentication mechanism. Every caller in `src/server/services/organization-context.ts` MUST validate a live Better Auth session (`cookieCache: false`) and mapped `public.users` record first.
2. **Transaction-Scoped Tenant Context (`withAuthorizedTenantTransaction`):**
   - Verifies active membership in the target organization via `verify_authenticated_user_org_membership(authUserId, orgId)` **before** binding `app.current_org_id`.
   - Checks out one `clearcod_app` `PoolClient`, opens `BEGIN`, binds `SELECT pg_catalog.set_config('app.current_org_id', $1, true)` (parameterized, transaction-local), runs all tenant queries on that exact connection and transaction, and commits/rolls back before releasing the client.
   - Prevents tenant context leakage across pooled connection reuse.
3. **Concurrency Protection:** `pg_advisory_xact_lock(hashtextextended('clearcod:org-onboarding:' || domain_user_id, 0))` serializes simultaneous onboarding requests for the same user so at most one initial workspace can ever be created.

---

## 5. Future Requirements (Step 06D — Member Invitations & RBAC)

1. Implement secure token-based organization member invitation issuance, acceptance, expiration, and revocation (`INVITED` → `ACTIVE`).
2. Enforce role-based authorization checks (`OWNER`, `ADMIN`, `FINANCE`, `OPERATIONS`, `VIEWER`) on team management actions and prevent last-owner removal or unauthorized role escalation.
3. Keep financial write permissions disabled until RBAC enforcement and pre-production over-allocation database triggers are completed.
