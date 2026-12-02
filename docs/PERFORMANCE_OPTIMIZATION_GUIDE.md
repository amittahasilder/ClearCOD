# ClearCOD Performance Optimization Guide (Step 12C.1)

## 1. Core Principles
- **Measure before optimizing:** Never add speculative indexes or weaken security/RLS/transaction isolation.
- **Preserve financial exactness:** All money calculations remain exact integer `BIGINT` poisha; never approximate or cache unverified financial totals across tenants.
- **Bounded queries everywhere:** Every list/report/export endpoint enforces explicit pagination/row caps (`LIMIT`), composite tenant predicates (`organization_id = $1`), and `15_000 ms` PostgreSQL `statement_timeout` / `query_timeout`.

## 2. Verified Architectural Strengths & Applied Optimizations
1. **Concurrent Readiness Probing (`src/server/observability/health.ts`):** Parallelized Neon `SELECT 1` and Upstash `PING` via `Promise.all` (verified -29.7% median, -41.5% P95 latency on `/api/health/ready`).
2. **Bounded Pool Timeouts & Idle Error Isolation (`src/server/db/app-db.ts`, `src/server/auth/auth-db.ts`):** Added `query_timeout: 15_000`, `statement_timeout: 15_000`, sanitized `pool.on("error")` handlers (preventing unhandled EventEmitter crashes), and `closeAppDbPool()` / `closeAuthDbPool()` graceful shutdown helpers.
3. **103 Existing Composite Tenant Indexes:** All 18 public tables already carry tenant-scoped composite indexes (`orders`, `shipments`, `settlement_batches`, `receipts`, `reconciliation_runs`, `discrepancy_cases`, `import_source_rows`), yielding `0.03–0.05 ms` warm execution times on tenant-scoped `LIMIT 25` queries.
4. **Frontend Architecture:** Next.js 16 App Router with Server Components for data-fetching layouts/pages, `cacheComponents: true`, `partialPrefetching: true`, zero unoptimized external heavy chart libraries (lightweight native SVG charts on `/dashboard/reports`), and responsive desktop/tablet/mobile layouts verified with 0 horizontal overflow and 0 console/page errors.

## 3. Future Scale Triggers (When to Re-Evaluate)
- When any tenant exceeds **100,000 orders/shipments**: consider keyset (cursor) pagination for deep pages and materialized/rollup tables for multi-year analytics.
- When deploying across multiple replicas: monitor Neon pooler saturation and adjust `max` pool size per replica.
