# ClearCOD — Security Architecture

- **Project:** ClearCOD (Multi-Tenant B2B Financial SaaS)
- **Stage:** Step 05A — Security Architecture Blueprint (No authentication or live DB connected yet)
- **Security Posture:** Defense-in-depth multi-tenant isolation for sensitive merchant COD settlement data

---

## 1. Multi-Tenant Isolation Architecture

Because ClearCOD stores financial settlement data for multiple competing Bangladesh ecommerce merchants in a shared PostgreSQL database, tenant isolation is enforced at **four independent layers** so a single bug in one layer cannot leak another merchant's data.

```mermaid
flowchart LR
    Req["Incoming HTTP Request"]
    Sess["1. Auth Session Verification (Server-Only)"]
    Mem["2. Server-Side Membership & RBAC Check (organization_memberships)"]
    Query["3. Parameterized Tenant-Scoped Queries (WHERE organization_id = ctx.orgId)"]
    RLS["4. PostgreSQL Row-Level Security + Composite Tenant FKs"]
    Audit["Append-Only audit_logs"]

    Req --> Sess --> Mem --> Query --> RLS
    Mem -. "Denied -> 403 + Audit" .-> Audit
    RLS --> Audit
```

### Core Rule: Never Trust Client-Supplied Organization IDs
- **Forbidden Pattern:** Accepting `organizationId` from request body, URL query string, or custom header and passing it directly into database queries.
- **Required Pattern:**
  1. Authenticate the user strictly on the server (HTTP-only, `Secure`, `SameSite=Lax` session cookie in Step 06).
  2. Derive the user's authorized `organizationId` and `role` from `organization_memberships` (`WHERE user_id = $1 AND status = 'ACTIVE'`).
  3. If a user belongs to multiple organizations and requests switching workspaces, verify that an `ACTIVE` membership exists for `(user_id, target_org_id)` on the server before updating their active session context.

---

## 2. Role-Based Access Control (RBAC) Matrix

All authorization checks run server-side inside the Application Service Layer before any database read/write.

| Action / Resource | `OWNER` | `ADMIN` | `FINANCE` | `OPERATIONS` | `VIEWER` |
| --- | :---: | :---: | :---: | :---: | :---: |
| View dashboards, shipments, settlements, variances | Yes | Yes | Yes | Yes | Yes |
| Export reconciliation CSV | Yes | Yes | Yes | Yes | Yes |
| Import orders & shipment dispatch files | Yes | Yes | Yes | Yes | No |
| Import courier settlement statements | Yes | Yes | Yes | No | No |
| Record confirmed receipts & receipt allocations | Yes | Yes | Yes | No | No |
| Reverse a receipt / receipt allocation | Yes | Yes | Yes | No | No |
| Manage courier registry | Yes | Yes | No | Yes | No |
| Invite / remove organization members & edit roles | Yes | Yes (non-Owner) | No | No | No |
| View `audit_logs` | Yes | Yes | Yes | No | No |
| Organization billing / ownership transfer | Yes | No | No | No | No |

---

## 3. Tenant-Safe PostgreSQL Defenses

### 3.1 Composite Tenant Foreign Keys
Every tenant-owned parent table defines `UNIQUE (organization_id, id)`, and every child table references `(organization_id, parent_id)`. Even a buggy server query cannot link a `receipt` from Organization A to a `settlement_batch` from Organization B—PostgreSQL rejects the insert with a foreign-key violation.

### 3.2 PostgreSQL Row-Level Security (RLS)
Every tenant-owned table enables and forces Row-Level Security:
```sql
ALTER TABLE settlement_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE settlement_batches FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_settlement_batches
  ON settlement_batches
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
```
- The application runtime connects with a **non-superuser, non-BYPASSRLS** PostgreSQL role (`clearcod_app`).
- Every database transaction executed via `withTenantTransaction(ctx, fn)` sets `SET LOCAL app.current_org_id = '<verified-uuid>';` (`SET LOCAL` automatically resets when the transaction ends, making it safe with PgBouncer transaction pooling on Neon!).
- If `app.current_org_id` is unset, `NULLIF(..., '')` returns `NULL`, and RLS returns **zero rows** (fail-closed by default!).

---

## 4. Query, Input & Export Security

1. **100% Parameterized Queries:** All SQL queries use bound parameters (`$1, $2, ...`) through Drizzle ORM / `pg`. Dynamic string concatenation into SQL is prohibited and blocked by code review.
2. **Strict Input Validation at Server Boundary:**
   - Parse monetary strings strictly to integer poisha (`parseBdtInputToPoisha`)—never accept floating-point numbers for money.
   - Validate ISO calendar dates (`YYYY-MM-DD`), UUID formats, enum values, and string length bounds.
   - Enforce maximum file upload size (e.g., 5 MB per CSV import), MIME/UTF-8 checks, and SHA-256 deduplication (`import_records`).
3. **CSV Formula-Injection Defense:** Retain and reuse `src/lib/reconciliation/csv-export.ts` (`sanitizeCsvCell`) for all server- and client-generated CSV downloads so cells beginning with `=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, or leading whitespace + formula triggers cannot execute formulas in Excel or Google Sheets.
4. **Rate Limiting & Abuse Protection (Step 06+):** Apply rate limiting to auth endpoints, CSV imports, and receipt write endpoints.

---

## 5. Environment Variables & Secrets Management

1. **Never Commit Secrets:** `.env`, `.env.local`, and `.env.*.local` remain listed in `.gitignore`. Only `.env.example` (containing empty/placeholder keys) is committed.
2. **Least-Privilege Database Roles:**
   - `DATABASE_URL` (runtime pooled connection): uses `clearcod_app` role (no DDL privileges, no `BYPASSRLS`, `INSERT/SELECT` only on `audit_logs`).
   - `DATABASE_URL_UNPOOLED` (migration-only direct connection): uses `clearcod_migrator` role, stored only in CI/CD deployment secrets—never loaded in the runtime web process if avoidable.
3. **Server-Only Isolation:** Database URLs and secrets MUST NEVER use the `NEXT_PUBLIC_` prefix. Import `import "server-only"` in `src/server/env.ts` and `src/server/db/client.ts` so Next.js fails the build immediately if any client component accidentally imports server DB modules.
4. **TLS Enforcement:** Require `sslmode=verify-full` (or `sslmode=require` minimum per provider CA guidance) for all non-localhost PostgreSQL connections.

---

## 6. Immutable Audit Logging

Every sensitive state change writes an `audit_logs` entry inside the **same database transaction** as the business mutation:
- **Logged Events:** File imports, settlement batch creation/status updates, receipt creation/reversals, receipt allocations, CSV exports, member invites/role changes, and authorization failures.
- **Captured Fields:** `organization_id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `request_id`, `before_state` (JSONB), `after_state` (JSONB), `created_at`.
- **Immutability:** Revoke `UPDATE` and `DELETE` on `audit_logs` from the runtime DB role. Never store plaintext passwords, session tokens, or full sensitive customer PII inside `audit_logs`.

---

## 7. Database Backup, Recovery & Operational Resilience

1. **Managed Point-in-Time Recovery (PITR):** On Neon Managed PostgreSQL, leverage continuous WAL history / PITR restore windows to recover to any exact second before accidental corruption or bad migrations.
2. **Independent Off-Site Logical Backups:** Schedule automated daily encrypted `pg_dump --format=custom` exports stored in separate cloud object storage with retention lifecycle policies (e.g., 30 daily + 12 monthly snapshots).
3. **Recovery Verification Drills:** Test restoring backups into an isolated scratch branch/instance at least quarterly and verify financial ledger checksums (`SUM(expected)`, `SUM(confirmed)`).
4. **Target Recovery Objectives (Initial SaaS Baseline):**
   - **RPO (Recovery Point Objective):** ≤ 5 minutes (via continuous PITR WAL archiving).
   - **RTO (Recovery Time Objective):** ≤ 30 minutes (restore branch + update connection endpoint).
5. **Pre-Migration Safety:** Take an automatic Neon branch snapshot or backup before applying any production schema migration.
