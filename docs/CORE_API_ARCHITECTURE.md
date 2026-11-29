# ClearCOD — Core Business REST API Architecture

**Milestone:** Step 07B — Core Business Backend APIs & Authenticated Financial Write Gateway  
**Runtime Stack:** Next.js 16.4.6 App Router Route Handlers, TypeScript, PostgreSQL 18.7 (`pg` pooled via `clearcod_app`), Better Auth  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, `ep-young-thunder-bi5ywtn5`, TLSv1.3 `verify-full`)

---

## 1. Layered Request Security Pipeline

Every core business REST endpoint follows a single unified server-side security pipeline (`src/server/api/` + `src/server/services/`):

```mermaid
flowchart TD
    Req["HTTP Request (Cookie + Origin + Query/JSON)"] --> ReqId["Assign/Sanitize X-Request-Id"]
    ReqId --> CSRF["Same-Origin CSRF Guard (POST Mutations Only)"]
    CSRF --> Val["Boundary Input Validation (UUIDs, Dates, Pagination, Allowlisted Sort, BigInt String, Idempotency Key)"]
    Val --> Auth["Live Better Auth Session (cookieCache: false) + Verified Email"]
    Auth --> IdMap["Immutable Domain User Identity (public.users)"]
    IdMap --> WS["Active Membership + Explicit Multi-Workspace Selection"]
    WS --> RBAC["Centralized Deny-by-Default RBAC Permission Check"]
    RBAC --> RL["Sliding-Window API Rate Limiter"]
    RL --> Tx["Single PostgreSQL Transaction: SET LOCAL app.current_org_id + Parameterized SQL / Gateway"]
    Tx --> Resp["Typed JSON Envelope + Cache-Control: private, no-store + Vary: Cookie"]
```

### Key Non-Negotiable Security Properties
1. **Zero Client Trust:** `organizationId`, `userId`, and `role` are NEVER accepted as authoritative from headers, query parameters, or JSON request bodies.
2. **Transaction-Local Tenant Isolation:** Every read runs inside `withAuthorizedTenantTransaction(...)` on one pooled `pg.PoolClient` with parameterized `set_config('app.current_org_id', $1, true)`, guaranteeing PgBouncer transaction-pooling safety and `ENABLE + FORCE RLS` enforcement.
3. **Trusted Server Mechanism Boundary:** The shared `clearcod_app` PostgreSQL role and transaction-local `app.current_org_id` are trusted **server-side** isolation mechanisms, NOT independent proof of end-user authentication. End-user authentication always happens first via live Better Auth session verification.
4. **Sanitized Errors & No-Store Caching:** All authenticated responses set `Cache-Control: private, no-store`, `Vary: Cookie`, and `X-Request-Id`. PostgreSQL errors, stack traces, SQL queries, and connection details are never exposed to clients.

---

## 2. Active Step 07B RBAC Permission Matrix

Managed centrally in `src/lib/rbac/permissions.ts`:

| Endpoint / Capability | Permission | OWNER | ADMIN | FINANCE | OPERATIONS | VIEWER |
| --- | --- | :---: | :---: | :---: | :---: | :---: |
| `GET /api/dashboard/summary` (Operational counts) | `workspace:read` | Allow | Allow | Allow | Allow | Allow |
| `GET /api/dashboard/summary` (`financial` object) | `reports:financial:read` | Allow | Allow | Allow | **Omitted (`null`)** | Allow |
| `GET /api/orders` | `orders:read` | Allow | Allow | Allow | Allow | Allow |
| `GET /api/shipments` | `shipments:read` | Allow | Allow | Allow | Allow | Allow |
| `GET /api/settlements` | `settlements:read` | Allow | Allow | Allow | **403 Deny** | Allow |
| `GET /api/receipts` | `receipts:read` | Allow | Allow | Allow | **403 Deny** | Allow |
| `GET /api/receipt-allocations` | `receipts:read` | Allow | Allow | Allow | **403 Deny** | Allow |
| `POST /api/receipt-allocations` | `receipts:allocate` | Allow | Allow | Allow | **403 Deny** | **403 Deny** |

> **Inactive Future Permissions:** `orders:write`, `shipments:write`, `settlements:write`, and `receipts:write` remain reserved and inactive until their respective write/import milestones (Step 07C+).

---

## 3. Financial Aggregation & Exact Serialization Design

- **Zero Double-Counting:**
  - `/api/dashboard/summary` computes `settlement_items`, `settlement_batches`, `receipts`, and `receipt_allocations` in **four independent queries** — eliminating cartesian join fan-out completely.
  - `/api/settlements` and `/api/receipts` pre-aggregate child totals in CTEs grouped by `settlement_batch_id` / `receipt_id` before joining to paged parent rows.
- **Zero Floating-Point Arithmetic:**
  - PostgreSQL sums use `::numeric` (arbitrary precision) so totals exceeding 64-bit `BIGINT` never overflow.
  - TypeScript parses sums using `BigInt` (`parseExactBigIntPoishaString`) and serializes every monetary value as exact integer poisha strings (`*_poisha`) and exact decimal BDT strings (`*_bdt`) via `formatExactBigIntPoishaToDecimal`.
- **Honest Unavailable States:**
  - When required calculation inputs do not exist (e.g., `0` settlement items or `0` settlement batches, or non-positive settlement batches for awaiting confirmation), fields return explicit `null` rather than misleading `"0"`.
- **Strict Balance Separation:** Expected settlement, courier-reported settlement, recorded merchant receipts, allocated receipts, unallocated receipt balance, signed settlement variance (neutral wording), and awaiting confirmation for eligible positive batches are never conflated.

---

## 4. Durable Idempotency, Permission Synchronization & Least-Privilege DB Access

### 4.1 Idempotency & Concurrency (`0010`, `0011`, `0012`)
- `public.receipt_allocations` stores optional `idempotency_key` (8–128 chars, unique per `organization_id`), `idempotency_payload_hash` (64-char SHA-256 via built-in `pg_catalog.sha256`), and `idempotency_response` (JSONB snapshot) — all guarded as immutable by `enforce_receipt_allocation_integrity()`.
- Inside `public.app_allocate_receipt_to_batch(...)`:
  1. Acquires transaction-scoped advisory lock `clearcod:fin-idemp:<org_id>:<key>` to serialize concurrent identical retries.
  2. Acquires **SHARED** advisory lock `clearcod:org-team:<org_id>` before re-verifying live `auth."user"`, `public.users`, `public.organizations`, and `public.organization_memberships` (`OWNER`/`ADMIN`/`FINANCE`, `ACTIVE`). Because `manage_organization_member` holds the **EXCLUSIVE** `clearcod:org-team:<org_id>` lock, concurrent role demotions and suspensions serialize deterministically with receipt allocations while keeping `organization_memberships` strictly `SELECT`-only for `clearcod_financial_definer`.
  3. Evaluates idempotency AFTER authorization: identical payload replays cleanly (`200 OK`, `Idempotency-Replayed: true`, zero duplicate writes); mismatched payload raises `23505 IDEMPOTENCY_KEY_CONFLICT` (`409 Conflict`).
  4. Locks `public.receipts` FIRST and `public.settlement_batches` SECOND, inserts allocation + updates batch status + appends immutable `RECEIPT_ALLOCATED` audit log atomically.
- Bounded concurrency retry (`withFinancialConcurrencyRetry`) runs ONLY when PostgreSQL explicitly aborts a transaction with `40001`, `40P01`, or `55P03` — never blindly retrying uncertain commit outcomes.

### 4.2 Least-Privilege Database Role Activation (Step 07B)
- `clearcod_app` is granted `EXECUTE` **strictly** on `public.app_allocate_receipt_to_batch(text, uuid, uuid, uuid, bigint, text, text)`.
- `clearcod_app` retains **ZERO** direct `INSERT`, `UPDATE`, `DELETE`, or `TRUNCATE` privileges on any financial table or `audit_logs`, and **ZERO** `EXECUTE` on any of the 5 financial trigger/deletion functions.
- `PUBLIC` and `clearcod_auth` remain explicitly **REVOKED** from all 6 financial functions.
