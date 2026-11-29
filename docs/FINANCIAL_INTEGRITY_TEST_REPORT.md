# ClearCOD — Step 07A Financial Integrity & Write-Path Hardening Test Report

**Milestone:** Step 07A — Database-Level Financial Integrity and Secure Write-Path Hardening  
**Target Database:** Neon PostgreSQL `18.7 (3190d2f)`, isolated development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Singapore `ap-southeast-1`, database `clearcod`, TLSv1.3 `verify-full`)  
**Production Branch (`ep-billowing-glade`):** Untouched  
**Pre-Migration Data Audit:** `48` synthetic receipts, `56` settlement batches, `16` active allocations — **0 existing invariant violations**

---

## 1. Complete Verification & Regression Matrix (Exact Counts)

| Verification Command | Passed | Failed | Skipped | Pending (`todo`) | Status |
| --- | :---: | :---: | :---: | :---: | :---: |
| `npm.cmd run db:check` | 2 / 2 endpoints | 0 | 0 | 0 | **PASS** |
| `npm.cmd run db:verify-role` | 10 / 10 negative checks | 0 | 0 | 0 | **PASS** |
| `node scripts/db-verify-schema.ts` | 13 tables, 12 `FORCE RLS`, 17 triggers, 10 migrations | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:integration` | 13 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:auth` | 18 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:identity` | 10 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:organization` | 9 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:rbac` | 8 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:financial-integrity` | 11 | 0 | 0 | 0 | **PASS** |
| `npm.cmd test` (Offline Unit & Static Security) | 26 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run lint` (ESLint) | 0 errors, 0 warnings | 0 | 0 | 0 | **PASS** |
| `npx.cmd tsc --noEmit` (TypeScript) | 0 errors | 0 | 0 | 0 | **PASS** |
| `npm.cmd run build` (Next.js 16.4.6 Offline Build) | 23 / 23 routes | 0 | 0 | 0 | **PASS** |

---

## 2. Step 07A Live Financial Integrity Test Coverage (`npm.cmd run test:financial-integrity`)

All **11/11** live tests executed against Neon PostgreSQL `dev-migration-test` over TLSv1.3 (`verify-full`) using synthetic fixtures (`@synthetic.clearcod.invalid`) and separate PostgreSQL connections:

### Group A — Valid Financial Operations (Controlled Gateway Role)
- **`FIN-A1`:** Partial allocation (`BDT 400` of `BDT 1,000` receipt → `BDT 1,000` batch → `PARTIALLY_CONFIRMED`, `60,000` poisha remaining), explicit duplicate active allocation rejection (`DUPLICATE_ACTIVE_ALLOCATION`), full batch completion (`CONFIRMED`, `0` awaiting), and full receipt allocation (`0` remaining).

### Group B — Database-Level Integrity Against Direct SQL Mutations
- **`FIN-B1`:** Positive control (valid direct-SQL `INSERT` & `UPDATE` within limit succeed); direct-SQL over-allocation `INSERT` (receipt & batch) rejected; direct-SQL over-allocation `UPDATE` rejected; multi-row `INSERT` and multi-row `UPDATE` over-allocations rolled back atomically; zero/negative allocations rejected (`23514`/`22023`); non-positive batches (`0` and `-5,000` poisha) rejected (`BATCH_NON_POSITIVE_SETTLEMENT`).
- **`FIN-B2`:** Positive control (reducing receipt to exact allocated balance succeeds); reducing `receipts.amount_poisha` below allocated sum rejected (`RECEIPT_AMOUNT_BELOW_ALLOCATED`); reducing `settlement_batches.courier_reported_settlement_poisha` below allocated sum or to `<= 0` rejected; changing receipt/batch `courier_id` or reversing a receipt while active allocations exist rejected.
- **`FIN-B3`:** Pre-`REVERSED` allocation insert rejected; moving allocation across receipts or batches rejected (`ALLOCATION_IMMUTABLE_LINK`); reactivating a `REVERSED` allocation rejected (`ALLOCATION_REACTIVATION_FORBIDDEN`); cross-tenant and cross-courier allocations rejected; direct-SQL `DELETE` on `receipt_allocations`, `receipts`, and `settlement_batches` rejected (`FINANCIAL_DELETE_FORBIDDEN`).

### Group C — Real Concurrency Across Separate Connections
- **`FIN-C1`:** Two simultaneous direct-SQL `BDT 700` allocations against one `BDT 1,000` receipt → exactly `1` succeeded, `1` rejected (`RECEIPT_OVER_ALLOCATION`), persisted active sum verified `= 70,000 <= 100,000`.
- **`FIN-C2`:** Two independent direct-SQL `BDT 700` allocations into one `BDT 1,000` settlement batch → exactly `1` succeeded, `1` rejected (`BATCH_OVER_ALLOCATION`).
- **`FIN-C3`:** Concurrent `BDT 700` allocation racing `UPDATE public.receipts SET amount_poisha = 50000` → strictly 1 succeeded, persisted `allocated <= receipt.amount_poisha` invariant preserved.
- **`FIN-C4`:** Stale-snapshot `REPEATABLE READ` and `SERIALIZABLE` transactions racing a `READ COMMITTED` writer aborted cleanly with PostgreSQL `SQLSTATE 40001` (zero stale-snapshot over-allocation); concurrent `ACTIVE -> REVERSED` status change vs new allocation preserved final active sum `<= 100,000`.

### Group D — Authorization & Least-Privilege Role Boundaries
- **`FIN-D1`:** Controlled gateway test role (`EXECUTE` only, zero direct table privileges): `OWNER`, `ADMIN`, and `FINANCE` succeeded; `OPERATIONS` and `VIEWER` rejected both via service and when bypassing TypeScript directly into `public.app_allocate_receipt_to_batch(...)`; `SUSPENDED` member rejected (`MEMBERSHIP_SUSPENDED`); unverified user rejected (`UNAUTHORIZED`); cross-organization access rejected (`FORBIDDEN`); missing, invalid, and mismatched `app.current_org_id` rejected (`TENANT_CONTEXT_REQUIRED` / `TENANT_CONTEXT_MISMATCH`).
- **`FIN-D2`:** `clearcod_financial_definer` verified `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`; `PUBLIC`, `clearcod_auth`, and `clearcod_app` all verified `has_function_privilege(..., 'EXECUTE') = false` on all 6 financial functions; live `clearcod_app` direct DML and gateway calls rejected with `42501`; live `clearcod_auth` gateway call rejected with `42501`.

### Group E — Transaction Rollback, Audit Immutability & Pooled Context Isolation
- **`FIN-E1`:** Successful gateway allocation created immutable `RECEIPT_ALLOCATED` audit log; intentional pre-commit failure rolled back allocation, batch status (`OPEN`), `row_version` (`1`), and audit log atomically; `audit_logs` `UPDATE` blocked (`42501`); single-connection `pg.Pool` reuse without `app.current_org_id` returned `0` rows (zero tenant context leak).

---

## 3. Temporary Test Role Cleanup Verification

- Both temporary non-owner test roles created during `test:financial-integrity` (`clearcod_fin_sql_<hex>` and `clearcod_fin_gw_<hex>`) were revoked from all functions, tables, schemas, and database and dropped in the `after()` hook.
- Post-run `pg_roles` verification confirmed **0 leftover temporary test roles** (`clearcod_fin_*`, `clearcod_it_*`).
- No public financial HTTP endpoints were added (`23/23` routes unchanged from Step 06D), and `clearcod_app` remains strictly read-only on all financial tables.
