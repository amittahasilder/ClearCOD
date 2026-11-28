# ClearCOD — Backend Architecture & Database Technology Evaluation

- **Project:** ClearCOD
- **Stage:** Step 05A — Architecture Blueprint (No database packages installed or live DB connected yet)
- **Verified Workspace Environment (2026-11-28):**
  - Node.js: `v26.13.1` (**Active LTS**, codename Lithium, Active LTS since 2026-10-28, EOL 2029-04-30)
  - npm: `11.20.0` (invoked via `npm.cmd` on Windows PowerShell)
  - Next.js: `16.4.6` (App Router + Turbopack)
  - React: `19.3.0`, TypeScript: `5.9.3`
  - Git: `2.56.1.windows.1` (no `.git` repository initialized yet in workspace)
  - PostgreSQL CLI (`psql`): Not installed locally
  - Docker: Not installed locally

---

## 1. Layered Backend Architecture

ClearCOD keeps business reconciliation rules completely decoupled from Next.js HTTP handlers and PostgreSQL driver details, building directly on the tested pure domain modules already created in `src/lib/reconciliation/`.

```mermaid
flowchart TD
    Client["Browser Client (Next.js App Router UI)"]
    Edge["Next.js Server Layer (Route Handlers, Server Actions, RSC)"]
    Auth["Session & Tenant Context Guard (Resolves userId, orgId, role from DB)"]
    Service["Application Service Layer (Use Cases & Transaction Orchestration)"]
    Domain["Pure Financial Domain Layer (src/lib/reconciliation/* — Integer Poisha)"]
    Repo["PostgreSQL Repository Layer (Parameterized Queries + Row Locks)"]
    DB[("PostgreSQL 16+ (Composite Tenant FKs + RLS + ACID Transactions)")]

    Client --> Edge
    Edge --> Auth
    Auth --> Service
    Service --> Domain
    Service --> Repo
    Repo --> DB
```

### Layer Responsibilities
1. **Next.js Server Layer (`src/app/api/**`, Server Actions, Server Components):** Parses HTTP/form inputs, validates schemas at the boundary, invokes the Auth/Tenant Guard, and maps service results to typed HTTP responses. Contains zero SQL.
2. **Session & Tenant Context Guard (`src/server/auth/`):** Authenticates the session cookie/token (Step 06), queries `organization_memberships` for an `ACTIVE` membership, and produces an immutable `TenantContext { userId, organizationId, role, requestId }`. Never trusts client-supplied `organization_id`.
3. **Application Service Layer (`src/server/services/`):** Enforces RBAC permissions, opens PostgreSQL transactions (`BEGIN ... COMMIT`), delegates calculations to `src/lib/reconciliation/*`, and writes `audit_logs` atomically alongside financial writes.
4. **Pure Financial Domain Layer (`src/lib/reconciliation/`):** Zero DB or HTTP imports. Performs all integer poisha math (`calculations.ts`), validation (`validation.ts`), and formula-safe CSV generation (`csv-export.ts`). Tested directly in milliseconds with `npm.cmd test`.
5. **PostgreSQL Repository Layer (`src/server/db/`):** Executes parameterized queries, sets `SET LOCAL app.current_org_id` for PostgreSQL RLS inside transactions, converts `BIGINT` poisha safely via `parseDbPoisha()`, and acquires `FOR UPDATE` row locks on financial mutations.

---

## 2. Transactional Receipt Allocation Workflow

```mermaid
sequenceDiagram
    participant U as Finance User
    participant API as Next.js Route / Action
    participant Auth as Auth & RBAC Guard
    participant Svc as Reconciliation Service
    participant DB as PostgreSQL (ACID Tx)

    U->>API: Submit receipt allocation (batchId, reference, date, amountBdt)
    API->>Auth: Verify session & derive organizationId + role
    Auth-->>API: TenantContext (role = FINANCE / OWNER / ADMIN)
    API->>Svc: recordAndAllocateReceipt(ctx, payload)
    Svc->>Svc: Validate format & parse integer poisha (no floats)
    Svc->>DB: BEGIN + SET LOCAL app.current_org_id
    Svc->>DB: SELECT settlement_batches ... FOR UPDATE
    DB-->>Svc: Locked batch row (courier_reported_settlement_poisha)
    Svc->>DB: SELECT COALESCE(SUM(allocated_poisha), 0) FROM receipt_allocations
    Svc->>Svc: Check amountPoisha <= remaining awaiting confirmation
    alt Invalid, duplicate, or exceeds remaining balance
        Svc->>DB: ROLLBACK
        Svc-->>API: 400 / 409 Domain Validation Error
    else Valid allocation
        Svc->>DB: INSERT INTO receipts
        Svc->>DB: INSERT INTO receipt_allocations
        Svc->>DB: UPDATE settlement_batches (status, row_version + 1)
        Svc->>DB: INSERT INTO audit_logs
        Svc->>DB: COMMIT
        Svc-->>API: 201 Created + Updated ReconciliationSummary
    end
```

---

## 3. Database Technology Evaluation

### 3.1 Local PostgreSQL vs. Neon Managed PostgreSQL

| Criterion | Local PostgreSQL (Native Windows or Docker) | Neon Managed PostgreSQL |
| --- | --- | --- |
| **Current Machine Readiness** | Neither `psql` nor `Docker` is installed on this Windows machine; requires installing PostgreSQL 16+ or Docker Desktop locally. | Requires zero local database binaries or Docker; connects over TLS using standard PostgreSQL connection strings. |
| **Connection Pooling for Next.js** | Persistent local TCP connections work fine for `next dev`, but serverless production deployments require adding PgBouncer or an external pooler to avoid `max_connections` exhaustion. | Built-in PgBouncer transaction pooling (`-pooler` endpoint) for runtime traffic plus a dedicated direct/unpooled endpoint (`DATABASE_URL_UNPOOLED`) for schema migrations. |
| **Database Branching & Previews** | Requires manual `pg_dump`/`pg_restore` or separate Docker volumes. | Built-in copy-on-write branching allows isolated dev/staging/PR preview databases without duplicating storage. |
| **Offline Development** | Works completely offline once installed locally. | Requires internet connectivity. |
| **Migration & Portability** | Standard PostgreSQL SQL. | Standard PostgreSQL SQL (100% portable to/from local PostgreSQL, AWS RDS, or self-hosted Postgres). |

- **Recommendation:** Use **Neon Managed PostgreSQL** as the primary development, staging, and production database for ClearCOD (since `psql` and `Docker` are not installed locally, and Neon's pooled + unpooled endpoints fit Next.js serverless deployments cleanly). Because ClearCOD uses standard PostgreSQL SQL with `pg`, any developer can optionally run **Local PostgreSQL** offline simply by pointing `.env.local` to `localhost:5432`. *(Note: Exact hosting plan tiers and pricing should be checked directly on official provider pages at provisioning time rather than assumed.)*

### 3.2 ORM / Data Access Layer Evaluation: Prisma ORM vs. Drizzle ORM + `pg` vs. Raw `pg`

| Criterion | Prisma ORM (`prisma.config.ts` + `@prisma/adapter-pg`) | Drizzle ORM + `pg` (`node-postgres`) + `drizzle-kit` | Raw `pg` (`node-postgres`) + Custom SQL Migrations |
| --- | --- | --- | --- |
| **Node.js 26 LTS & Next.js 16 Compatibility** | Official Prisma docs list Node.js 22.18+, 24.11+, and 26+ as supported, with full Next.js App Router support using `@prisma/adapter-pg` + `pg` and a global singleton client. | Lightweight TypeScript library running directly on standard `pg` (`node-postgres`) or `@neondatabase/serverless`; zero native query-engine binaries; works seamlessly with Node.js 26 LTS and Next.js 16 App Router. | Direct `pg` driver works on all Node.js LTS versions with minimal dependency surface. |
| **Multi-Tenant Composite FKs, `CHECK` Constraints & RLS** | Prisma schema supports composite relations, but PostgreSQL `CHECK` constraints, partial unique indexes, and Row-Level Security policies must be added by hand-editing generated SQL migrations. | First-class TypeScript definitions for composite FKs, `CHECK` constraints, partial unique indexes, and RLS policies, emitting clean inspectable SQL migrations via `drizzle-kit`. | 100% SQL control, but requires hand-writing all row mappers and TypeScript query types. |
| **Row-Level Locking (`FOR UPDATE`)** | Requires dropping down to `$queryRaw` inside interactive transactions for `SELECT ... FOR UPDATE`. | Native `.for('update')` inside typed `db.transaction(async (tx) => ...)` blocks. | Native SQL `SELECT ... FOR UPDATE`. |
| **Integer Poisha (`BIGINT`) Safety** | Maps PostgreSQL `BIGINT` to JavaScript `bigint` cleanly, requiring explicit conversion when serializing JSON. | Maps `bigint({ mode: 'number' })` or `bigint({ mode: 'bigint' })` cleanly with custom safe-integer verification. | Returns `string` by default; mapped via `parseDbPoisha()`. |
| **Migration Workflow** | Mature `prisma migrate dev` / `prisma migrate deploy` via `prisma.config.ts`. | Clean SQL-first `drizzle-kit generate` + `drizzle-kit migrate` using direct unpooled URL. | Requires choosing a separate migration runner (e.g., `node-pg-migrate`). |

- **Primary Recommendation:** **Drizzle ORM + `pg` (`node-postgres`) + `drizzle-kit`**
  - **Why for ClearCOD:** ClearCOD is a **financial ledger** that relies heavily on PostgreSQL-native integrity features: composite tenant foreign keys `(organization_id, id)`, `CHECK` constraints, partial unique indexes, PostgreSQL Row-Level Security (RLS), and `SELECT ... FOR UPDATE` row-level locks. Drizzle exposes these natively in TypeScript while emitting plain, auditable PostgreSQL SQL migrations and adding no heavy binary query engine.
  - **Viable Alternative:** If the team strongly prefers Prisma's schema-first DSL and Prisma Studio GUI, **Prisma ORM (`prisma.config.ts` + `@prisma/adapter-pg` + `pg`)** is also officially supported on Node.js 26 LTS and Next.js 16—just plan to add custom SQL migration steps for `CHECK` constraints, partial unique indexes, RLS policies, and `$queryRaw` for `FOR UPDATE` locking.

### 3.3 Node.js LTS & Runtime Compatibility Findings
Based on the official Node.js release schedule (as of November 2026):
- **Node.js 26 ("Lithium")** is **Active LTS** (`2026-10-28` to `2029-04-30`) — the currently installed **`v26.13.1`** is already a recommended production LTS release!
- **Node.js 24 ("Krypton")** is Maintenance LTS (EOL `2028-04-30`).
- **Node.js 22 ("Jod")** is Maintenance LTS (EOL `2027-04-30`).
- **Node.js 20 ("Iron")** reached End-of-Life on `2026-04-30`.
- **Action Item for Step 05B:** Update `"@types/node": "^20"` in `package.json` to match the active Node.js 26 LTS runtime (`@types/node` v26 or v24+ compatible) and pin `"engines": { "node": ">=26.0.0 <27.0.0" }` so local and production environments stay aligned.

---

## 4. Migration Management Strategy

1. **Dual Connection Strings:**
   - `DATABASE_URL`: Pooled Neon endpoint (`-pooler`) used by Next.js server runtime (`pg.Pool` singleton attached to `globalThis` in development to prevent HMR pool exhaustion).
   - `DATABASE_URL_UNPOOLED`: Direct unpooled endpoint used exclusively by migration commands (`npx.cmd drizzle-kit migrate` or `npx.cmd prisma migrate deploy`) so DDL locks and schema migrations never conflict with PgBouncer transaction pooling.
2. **Version-Controlled SQL Migrations Only:** Every schema change produces a committed, peer-reviewed `.sql` migration file under `drizzle/migrations/` (never use destructive schema push commands in staging or production).
3. **Forward-Only Production Migrations:** Never drop or overwrite historical financial columns without a staged expand-and-contract migration plan.
4. **Migration Execution Order in CI/CD:** Run `npm.cmd test` -> apply migrations against staging/branch DB -> run integration tests -> deploy application -> run migrations in production before serving new traffic.

---

## 5. Planned Backend Directory Structure (Step 05B+)

```text
src/
  lib/
    reconciliation/        # Existing pure domain logic (preserved unchanged)
  server/
    env.ts                 # Strict server-only env validation (never imported in client components)
    db/
      client.ts            # Singleton pg Pool + Drizzle instance
      schema.ts            # PostgreSQL table definitions, composite FKs, CHECKs, indexes
      poisha.ts            # Safe BIGINT <-> integer Poisha serializer
      tenant-tx.ts         # Transaction helper setting app.current_org_id for RLS
    auth/                  # Step 06: Session & OrganizationMembership RBAC guard
    services/              # Step 05B/06: Transactional use-cases + audit logging
drizzle/
  migrations/              # Versioned SQL migrations + RLS policy SQL
```
