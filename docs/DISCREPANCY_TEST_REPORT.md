# ClearCOD — Step 09B Discrepancy Detection, Reconciliation Snapshots & Review Workflow Test Report

**Milestone:** Step 09B — Secure Discrepancy Detection, Persistent Reconciliation Snapshots & Review Workflow  
**Date:** 2026-11-30  
**Environment:** Isolated Development Branch (`dev-migration-test`, `ep-young-thunder-bi5ywtn5.c-5.ap-southeast-1.aws.neon.tech`, PostgreSQL 18.7, `TLSv1.3 verify-full`)  
**Production Endpoint Status:** Untouched (`ep-billowing-glade` strictly blocked across all scripts and test suites)

---

## 1. Executive Test Summary (Exact Counts)

| Verification Category | Command / Suite | Passed | Failed | Skipped | Blocked |
| --- | --- | ---: | ---: | ---: | ---: |
| Step 09B Live Integration Suite | `npm.cmd run test:discrepancies` (`DISC-1`–`DISC-9`) | 9 | 0 | 0 | 0 |
| Full Live PostgreSQL & HTTP Regression (13 Suites) | `test:integration`, `test:financial-integrity`, `test:auth`, `test:identity`, `test:organization`, `test:rbac`, `test:api`, `test:orders`, `test:shipments`, `test:import-preview`, `test:import-commit`, `test:reconciliation-api`, `test:discrepancies` | 122 | 0 | 0 | 0 |
| Full Offline Unit Test Suite | `npm.cmd test` (includes `test:csv` `9/9` & `test:reconciliation` `8/8`) | 48 | 0 | 0 | 0 |
| Database Schema, TLS & Least-Privilege Role Audits | `db:check`, `db-verify-schema.ts`, `db:verify-role` (`14/14` negative SQL blocks) | 3 | 0 | 0 | 0 |
| Code Quality & Production Build | `eslint`, `tsc --noEmit`, `next build` (`52/52` routes) | 3 | 0 | 0 | 0 |
| Independent Headless Browser QA | Isolated Chromium CDP (`1440x900` desktop & `390x844` mobile, personal Chrome untouched) | 5 | 0 | 0 | 0 |

---

## 2. Step 09B Live Security, Concurrency & Integrity Matrix (`DISC-1`–`DISC-9`)

| Test ID | Scenario Verified | Result |
| --- | --- | --- |
| `DISC-1` | `GET` preview/runs/discrepancies write `0` DB rows; unauthenticated (`401`), unverified (`401/403`), `OPERATIONS`/`VIEWER`/`SUSPENDED` (`403`) blocked; `405` methods; CSRF origin checks (`403 INVALID_ORIGIN`); client-submitted `totals`/`rows`/`classifications`/org spoofing rejected (`400`) | **PASS** |
| `DISC-2` | Explicit `POST /api/reconciliation/runs` persists Run #1 (`283000` vs `281000`, `+2000` poisha), marks `isSyntheticTest = true` & `eligibleForRealSettlement = false`, creates `1` discrepancy case (`DELIVERY_FEE_DIFFERENCE`) while `2` `MATCHED_AMOUNT` rows create `0` cases | **PASS** |
| `DISC-3` | Actor-bound durable idempotency replay returns `200 OK` + `Idempotency-Replayed: true`; changed payload or different actor returns `409 IDEMPOTENCY_KEY_CONFLICT`; duplicate canonical `inputFingerprint` returns `409 DUPLICATE_RECONCILIATION_FINGERPRINT` | **PASS** |
| `DISC-4` | Preserves `> Number.MAX_SAFE_INTEGER` (`900719925474099905`), explicit `"0"` vs `null`, incomplete runs (`completeTotals = null` + `partialSubtotals`), and keeps `activeCompleteRunsTotals` strictly separate from `activeIncompleteRunsPartialSubtotals` | **PASS** |
| `DISC-5` | Rejects stale previews after shipment status change (`409 STALE_PREVIEW`), expired tokens (`409 PREVIEW_TOKEN_EXPIRED`), tampered tokens (`400 INVALID_PREVIEW_TOKEN`), and serializes concurrent snapshot saves so at most `1` snapshot commits | **PASS** |
| `DISC-6` | Superseding snapshot (`Run #2`) marks `Run #1` `SUPERSEDED` and freezes `Run #1`'s cases (`SUPERSEDED` review event) while preserving historical calculation evidence and preventing double-counting | **PASS** |
| `DISC-7` | Full review state machine (`OPEN -> START_REVIEW -> ADD_NOTE -> UPDATE_CATEGORY -> MARK_REVIEWED -> REOPEN -> OPEN`), invalid transition rejections (`400`/`409`), concurrent review race (`200` winner vs `409 STALE_ROW_VERSION` loser), gap-free `caseRowVersion` (`1..6`), and zero financial balance changes | **PASS** |
| `DISC-8` | Live role demotion (`FINANCE -> OPERATIONS`) immediately revokes save/review/read access (`403`); cross-tenant run/case IDs return `404`; cross-tenant preview token returns `403`; pooled `clearcod_app` connections leak `0` rows across all 4 new tables; `NODE_ENV=production` blocks synthetic mode | **PASS** |
| `DISC-9` | Direct SQL DML by `clearcod_app` blocked (`42501`); DB immutability & delete-protection triggers block tampering even by `clearcod_owner`; atomic `audit_logs` verified; `0` temporary PostgreSQL roles exist; `0` changes to `settlement_batches`, `settlement_items`, `receipts`, or `receipt_allocations` | **PASS** |

---

## 3. Database Security & Migration Verification

- **Applied Migrations:** `21` (`0000` through `0020`, forward-only, applied exclusively to `dev-migration-test`).
- **Schema Totals:** `18` `public` tables (`17` tenant tables with `ENABLE + FORCE RLS`, plus restricted global `public.users`), `5` `auth` tables, `20` RLS policies, `44` composite tenant foreign keys, `0` `ON DELETE CASCADE` foreign keys, `35` triggers, `43` `BIGINT` monetary columns.
- **Role Separation (`11` Permanent Application Roles, `0` Temporary Roles):**
  - `clearcod_reconciliation_definer`: `rolcanlogin = false`, `rolsuper = false`, `rolbypassrls = false`, owns `app_save_reconciliation_run`, `app_transition_discrepancy_case`, and the `4` immutability trigger functions (`SET search_path = pg_catalog, pg_temp`, `PUBLIC` and `clearcod_auth` `EXECUTE` revoked).
  - `clearcod_app`: `SELECT`-only across all `17` tenant tables (`14/14` negative privilege checks blocked with `42501`).

---

## 4. Independent Headless Browser QA Results (`5/5` Passed)

Executed via an independent headless Chromium instance with an isolated temporary `--user-data-dir` (personal Chrome profile and settings completely untouched):

1. `BQA-1` (**PASS**): Unauthenticated requests to `/dashboard/reconciliation` and `/dashboard/discrepancies` redirect to `/login`.
2. `BQA-2` (**PASS**): `FINANCE` desktop (`1440x900`) renders prominent **Synthetic Test Results** banner, loads read-only preview (`0` saved runs initially), and explicitly clicking **Save Reconciliation** saves Snapshot `#1` and refreshes the historical runs table.
3. `BQA-3` (**PASS**): `FINANCE` desktop discrepancy queue shows only the non-matched consignment (`00088001`, skipping matched `00088002`), opens `/dashboard/discrepancies/[id]`, and executes `Start Review` -> `Mark as Reviewed` -> `Reopen Case` (`rowVersion v1 -> v4`).
4. `BQA-4` (**PASS**): Mobile viewport (`390x844`) renders responsive discrepancy cards with `scrollWidth = 390` (`0px` horizontal overflow).
5. `BQA-5` (**PASS**): `OPERATIONS` and `VIEWER` accounts see `Restricted` navigation badges and `Access Restricted` screens on both `/dashboard/reconciliation` and `/dashboard/discrepancies` (`0` uncaught JS exceptions, `0` console errors).

---

## 5. Remaining Intentional Milestone Limitations

- Synthetic data (`SYNTHETIC_TEST_V1`) and synthetic fee rules (`SYNTHETIC_FEE_RULES_V1`) only; real courier CSVs and merchant contracts (Pathao, Steadfast, RedX, Paperfly) remain intentionally blocked.
- Discrepancy review is strictly operational triage and never posts settlements, write-offs, adjustments, or receipt confirmations.
