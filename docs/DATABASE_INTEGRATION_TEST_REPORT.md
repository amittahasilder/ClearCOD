# ClearCOD — Live Database Integration Test Report (Step 05B.4B)

- **Project:** ClearCOD (`clearcod-dev` on Neon PostgreSQL 18)
- **Target Development Branch:** `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Singapore `ap-southeast-1.aws.neon.tech`)
- **Production Parent Branch (`ep-billowing-glade`):** Untouched (explicitly rejected by endpoint guard)
- **Database:** `clearcod` (PostgreSQL `18.7 (3190d2f)`)
- **Test Suite:** `tests/integration/db-security-concurrency.integration.test.ts` (`npm.cmd run test:integration`)
- **Date:** 2026-11-28
- **Security Note:** Zero passwords, secrets, or complete connection strings are recorded in this report.

---

## 1. Test Scenarios & Actual Results

**Execution Summary (`npm.cmd run test:integration`):**
- **Total:** `13` | **Passed:** **`13`** | **Failed:** **`0`** | **Skipped:** **`0`** | **Pending (`todo`):** **`0`** | **Duration:** `15.1s`

### Group 1 — Functional RLS Isolation (Actual `clearcod_app` Pooled Login)
| ID | Scenario | Result | Verification Detail |
| --- | --- | :---: | --- |
| `RLS-1` | Missing tenant context (`app.current_org_id` unset) | **PASS** | Returned `0` rows across `organizations`, `orders`, `shipments`, `settlement_batches`, `receipts`, and `audit_logs` despite seeded records for both organizations |
| `RLS-2` | Invalid/empty/SQLi tenant context (`'not-a-uuid'`, `''`, `'   '`, `"' OR 1=1 --"`) | **PASS** | Failed closed (`0` rows returned, no unhandled exception bypass) |
| `RLS-3` | Org A reads its own records; blocked from Org B records (including direct UUID probes) | **PASS** | Returned `1` row for each known Org A record; `0` rows for Org B order, batch, and receipt IDs |
| `RLS-4` | Org B reads its own records; blocked from Org A records (including direct UUID probes) | **PASS** | Returned `1` row for each known Org B record; `0` rows for Org A order, batch, and audit log IDs |
| `RLS-5` | Global `public.users` table remains inaccessible to `clearcod_app` | **PASS** | Rejected with PostgreSQL `42501` (`permission denied for table users`) even with active tenant context |
| `RLS-6` | Transaction-local `set_config(..., true)` across `COMMIT`, `ROLLBACK`, and pooled connection reuse | **PASS** | Using a single-slot `pg.Pool` (`max: 1`) over Neon `-pooler`, tenant context reset cleanly after `COMMIT` and `ROLLBACK`; subsequent queries returned `0` rows |

### Group 2 — Controlled Write & Constraint Security (Temporary Non-Owner `NOBYPASSRLS` Role)
| ID | Scenario | Result | Verification Detail |
| --- | --- | :---: | --- |
| `WRITE-1` | Positive control: valid same-tenant `INSERT` & `UPDATE` on `orders` | **PASS** | Succeeded (`1` row inserted, `1` row updated), proving negative results are genuine RLS/constraint blocks rather than blanket permission errors |
| `WRITE-2` | Cross-tenant `INSERT` & `UPDATE` (Org A context targeting Org B) | **PASS** | Cross-tenant `INSERT` rejected by RLS (`42501`); cross-tenant `UPDATE` by Org B UUID affected `0` rows |
| `WRITE-3` | Composite FK, cross-courier allocation, duplicates, and financial `CHECK`s | **PASS** | Direct cross-tenant composite FK rejected (`23503`, `receipts_org_courier_fk`); cross-tenant & cross-courier allocations rejected (`P0001`, `receipt_allocations_integrity_trg`); duplicate receipt ref & duplicate active allocation rejected (`23505`); `amount_poisha = 0` & `expected_cod_poisha = -100` rejected (`23514`) |

### Group 3 — Financial Concurrency & Transaction Rollback (`allocateReceiptToBatch`)
| ID | Scenario | Result | Verification Detail |
| --- | --- | :---: | --- |
| `CONC-A` | One `BDT 1,000` receipt; 2 simultaneous `BDT 700` allocations over 2 separate connections | **PASS** | Exactly `1` succeeded, `1` rejected (`RECEIPT_OVER_ALLOCATION`); DB total confirmed `70,000` poisha (`BDT 700 <= BDT 1,000`), `1` active row |
| `CONC-B` | One `BDT 1,000` batch; 2 independent receipts simultaneously allocating `BDT 700` each over 2 connections | **PASS** | Exactly `1` succeeded, `1` rejected (`BATCH_OVER_ALLOCATION`); DB total confirmed `70,000` poisha (`BDT 700 <= BDT 1,000`), `1` active row |
| `CONC-C` | Intentional failure immediately before `COMMIT` | **PASS** | Entire transaction rolled back: `0` allocations, `settlement_batches.status = 'OPEN'`, `row_version = 1`, `0` partial `audit_logs` |

### Group 4 — Audit Log Security
| ID | Scenario | Result | Verification Detail |
| --- | --- | :---: | --- |
| `AUDIT-1` | Runtime role `UPDATE`/`DELETE` + owner mutation trigger test (rollback-protected) | **PASS** | `clearcod_app` blocked by privilege (`42501`); `clearcod_owner` blocked by `audit_logs_immutable_trg` (`P0001: append-only`) inside rollback-protected transaction; zero audit records removed |

---

## 2. Fixture Isolation, Cleanup & Retained Synthetic Data

1. **No RLS Bypass During Seeding:** All fixtures for `TEST Organization A (<runId>)` and `TEST Organization B (<runId>)` were created via `set_config('app.current_org_id', ..., true)` inside transactions; RLS was never disabled.
2. **Repeatability:** Every run generates a unique `runId` (`it-<timestamp>-<hex>`) for organization slugs, synthetic emails (`@synthetic.clearcod.invalid`), order refs, consignment IDs, batch refs, and receipt refs—so repeated runs never collide or contaminate prior assertions.
3. **Temporary Writer Role Cleanup:** The temporary non-owner `NOBYPASSRLS` role (`clearcod_it_writer_<hex>`) was revoked from all tables, functions, schemas, and database and dropped in the `after()` hook, with an explicit assertion that `pg_roles` contains `0` matching rows.
4. **Retained Synthetic Records (Intentional):** To strictly preserve `ON DELETE RESTRICT` and append-only `audit_logs` without truncating tables or deleting audit history, synthetic `TEST Organization A/B` records created during integration runs remain on the isolated `dev-migration-test` branch only. Zero real customer data exists anywhere in the branch.

---

## 3. Remaining Security Limitations & Authentication Prerequisites

1. **`clearcod_app` Remains Read-Only:** The permanent runtime role `clearcod_app` was NOT granted broad write privileges. Write & concurrency tests used a temporary, narrowly scoped, non-owner `NOBYPASSRLS` test role that was removed immediately after tests completed. Therefore, **the final authenticated application write path must be integration-tested again** once Step 06 introduces authenticated services and narrowly scoped write permissions (or dedicated writer role / `SECURITY DEFINER` stored procedures).
2. **Tenant Context Is Not Authentication:** `SET LOCAL app.current_org_id` is a PostgreSQL defense-in-depth boundary—never a substitute for authentication. Step 06 must authenticate user sessions server-side and derive `(userId, organizationId, role)` exclusively from active `organization_memberships`.
3. **Direct-Write Over-Allocation Bypass:** As documented in [FINANCIAL_TRANSACTION_DESIGN.md](./FINANCIAL_TRANSACTION_DESIGN.md), sum-of-allocations limits are currently enforced by `allocateReceiptToBatch` (`SELECT ... FOR UPDATE`), not by a PostgreSQL exclusion/trigger check against arbitrary direct SQL writes. Before production, all receipt allocations must flow exclusively through the audited service or a locked database function/trigger.
4. **Production Branch Untouched:** `production` (`ep-billowing-glade`) remains unmodified until Step 06 authentication, RBAC, and final write-path integration tests pass.
