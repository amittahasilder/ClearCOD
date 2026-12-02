# ClearCOD — Database-Level Financial Integrity Architecture

**Milestone:** Step 07A — Database-Level Financial Integrity and Secure Write-Path Hardening  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL `18.7 (3190d2f)`)  
**Migrations:** `0008_receipt_row_version.sql`, `0009_financial_integrity_and_write_gateway.sql`  
**Definer Role Provisioning:** `drizzle/security/financial_role_and_grants.template.sql`, `scripts/db-provision-financial-role.ts`

---

## 1. Financial Domain Semantics & Approved Formulas

All monetary figures in ClearCOD use **integer poisha** (`1 BDT = 100 poisha`) stored in PostgreSQL `BIGINT` and processed in TypeScript `bigint` (`src/server/db/poisha.ts`) with zero floating-point arithmetic.

ClearCOD strictly preserves the separation between expected settlement, courier-reported settlement, and merchant-confirmed cash receipts:

| Domain Concept | Authoritative Source / Formula | Sign / Range |
| --- | --- | --- |
| **Receipt Amount** | `public.receipts.amount_poisha` | Strictly positive (`> 0`) |
| **Active Allocated Receipt Amount** | `COALESCE(SUM(a.allocated_poisha), 0)` over `receipt_allocations` where `status = 'ACTIVE'` for `(organization_id, receipt_id)` | Non-negative (`>= 0`, `<= receipt.amount_poisha`) |
| **Remaining Receipt Amount** | `receipt.amount_poisha - active_allocated_receipt_poisha` | Non-negative (`>= 0`) |
| **Expected Settlement Amount** | `SUM(expected_cod - expected_delivery_charge - expected_return_charge - expected_other_charge + expected_adjustment)` across `settlement_items` for a batch | Signed `BIGINT` (can be negative if returns/charges exceed COD) |
| **Courier-Reported Settlement Amount** | `public.settlement_batches.courier_reported_settlement_poisha` | Signed `BIGINT` directly from courier statement |
| **Merchant-Confirmed Receipt Amount** | `COALESCE(SUM(a.allocated_poisha), 0)` over `receipt_allocations` where `status = 'ACTIVE'` for `(organization_id, settlement_batch_id)` | Non-negative (`>= 0`) |
| **Remaining Allocatable Settlement Balance (Awaiting Confirmation)** | For batches with `courier_reported_settlement_poisha > 0`: `courier_reported_settlement_poisha - merchant_confirmed_receipts_poisha`. Non-positive batches (`<= 0`) have **0** incoming cash allocation capacity. | Non-negative (`>= 0`) |
| **Signed Settlement Variance** | `expected_settlement_poisha - courier_reported_settlement_poisha` | Neutral signed `BIGINT` (never conflated with awaiting cash confirmation) |

### Allocation Lifecycle & Valid Status Transitions
- Allowed states (`CHECK`): `status IN ('ACTIVE', 'REVERSED')`, coupled with `CHECK ((status = 'REVERSED' AND reversed_at IS NOT NULL) OR (status = 'ACTIVE' AND reversed_at IS NULL))`.
- **Creating an allocation (`INSERT`):** Must start in `status = 'ACTIVE'` (`reversed_at IS NULL`). Inserting pre-`REVERSED` rows is rejected (`ALLOCATION_INITIAL_STATUS_INVALID`).
- **Immutability of linkage:** `organization_id`, `receipt_id`, `settlement_batch_id`, and `allocated_by_user_id` are immutable once inserted (`ALLOCATION_IMMUTABLE_LINK`). Allocations cannot be moved between receipts, batches, or organizations.
- **Terminal `REVERSED` state:** Once `REVERSED`, a row is permanently historical and cannot be reactivated (`REVERSED -> ACTIVE`) or edited (`ALLOCATION_REACTIVATION_FORBIDDEN`). Reversing an `ACTIVE` row cannot simultaneously mutate `allocated_poisha` (`ALLOCATION_AMOUNT_IMMUTABLE_ON_REVERSAL`).
- **No destructive deletion:** `DELETE` on `receipt_allocations`, `receipts`, and `settlement_batches` is blocked by `BEFORE DELETE` triggers (`FINANCIAL_DELETE_FORBIDDEN`), preserving full historical auditability.
- **Unreviewed Reversal Workflows Deferred:** Step 07A intentionally does **not** expose a public or gateway reversal API; only the underlying database immutability and concurrency protections are enforced.

---

## 2. Database-Enforced Financial Invariants (Direct SQL + Service Writes)

Migration `0009` closes the prior direct-SQL over-allocation gap by enforcing every invariant directly inside PostgreSQL triggers owned by `clearcod_financial_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`):

| Trigger | Table & Timing | Enforced Protections |
| --- | --- | --- |
| `receipt_allocations_integrity_trg` | `receipt_allocations` (`BEFORE INSERT OR UPDATE`) | Fail-closed `app.current_org_id = NEW.organization_id`, positive `allocated_poisha > 0`, `ACTIVE` initial status, immutable linkage columns, terminal `REVERSED` immutability, no amount change during reversal, `RECORDED` receipt, same courier, positive batch |
| `receipt_allocations_balance_guard_trg` | `receipt_allocations` (`AFTER INSERT OR UPDATE`) | Deterministic parent lock + physical version bump (`receipts.row_version` FIRST, `settlement_batches.row_version` SECOND), post-lock re-validation of receipt status/courier/positive batch, overflow-safe `NUMERIC` aggregate `SUM` enforcement for both single-row and multi-row `INSERT`/`UPDATE` |
| `receipts_financial_integrity_trg` | `receipts` (`AFTER UPDATE`) | Immutable `organization_id`, terminal `REVERSED` receipt immutability, rejects reducing `amount_poisha` below active allocated sum, rejects changing `courier_id` or `status` while active allocations exist |
| `settlement_batches_financial_integrity_trg` | `settlement_batches` (`AFTER UPDATE`) | Immutable `organization_id`, rejects reducing `courier_reported_settlement_poisha` below active allocated sum or to `<= 0` while active allocations exist, rejects changing `courier_id` while active allocations exist |
| `receipts_no_delete_trg` / `settlement_batches_no_delete_trg` / `receipt_allocations_no_delete_trg` | `receipts`, `settlement_batches`, `receipt_allocations` (`BEFORE DELETE`) | Rejects destructive deletion of historical financial ledger rows (`FINANCIAL_DELETE_FORBIDDEN`) |

### Overflow-Safe Aggregate Checks & Multi-Row Safety
- PostgreSQL `SUM(bigint)` returns arbitrary-precision `NUMERIC`, preventing 64-bit integer overflow during cumulative balance checks before comparing against `amount_poisha::numeric` and `courier_reported_settlement_poisha::numeric`.
- Running aggregate `SUM` validation in `AFTER INSERT OR UPDATE` triggers guarantees that **all rows** of a multi-row `INSERT` or multi-row `UPDATE` are already visible inside the transaction when cumulative totals are verified — atomically rolling back the entire statement on any aggregate violation.

---

## 3. Locking Strategy, MVCC Visibility & Supported Isolation Levels

### 3.1 Deterministic Global Lock Order (Deadlock Prevention)
Every financial allocation path — both `public.app_allocate_receipt_to_batch(...)` and the `AFTER INSERT OR UPDATE` trigger `enforce_receipt_allocation_balances()` — locks parents in the exact same order:
1. **`public.receipts` FIRST** (`UPDATE ... SET row_version = row_version + 1 ... RETURNING ...`)
2. **`public.settlement_batches` SECOND** (`UPDATE ... SET row_version = row_version + 1 ... RETURNING ...`)

Parent mutation triggers (`receipts_financial_integrity_trg`, `settlement_batches_financial_integrity_trg`) execute while PostgreSQL already holds the row lock on that single parent table and never acquire cross-parent locks, eliminating circular wait cycles between allocation writes and parent balance updates.

### 3.2 Solving the MVCC Stale-Snapshot Hazard Across Isolation Levels
A subtle PostgreSQL pitfall exists when an allocation trigger only runs `SELECT ... FOR UPDATE` on a parent row without modifying it: under `REPEATABLE READ` or mixed `READ COMMITTED` + `SERIALIZABLE` workloads, `SELECT ... FOR UPDATE` does not raise a write conflict when a peer committed a child insert without updating the parent tuple, leaving the snapshot-isolated transaction with a stale `SUM`!

ClearCOD eliminates this hazard completely by **physically incrementing `row_version`** on both `public.receipts` and `public.settlement_batches` inside `enforce_receipt_allocation_balances()`:

| Transaction Isolation Level | Behavior Under Concurrent Allocation or Parent Edit | Stale Snapshot Over-Allocation Possible? |
| --- | --- | :---: |
| **`READ COMMITTED`** (Default / Recommended) | Waits on parent `row_version` lock; post-lock `RETURNING` and `SUM` read fresh committed state; excess allocation fails deterministically with `RECEIPT_OVER_ALLOCATION` or `BATCH_OVER_ALLOCATION`. | **No** |
| **`REPEATABLE READ`** (Supported with Retry) | If any concurrent transaction (even `READ COMMITTED`) committed an allocation or parent edit after the snapshot began, PostgreSQL immediately aborts the stale transaction with `SQLSTATE 40001` (`SERIALIZATION_FAILURE`). | **No** |
| **`SERIALIZABLE`** (Supported with Retry) | Protected both by PostgreSQL SSI and by the physical parent `row_version` write conflict (`SQLSTATE 40001`), preventing mixed `READ COMMITTED` + `SERIALIZABLE` anomalies. | **No** |

### 3.3 Retry Policy & Transaction Boundaries
- **Lock & Statement Timeouts:** Every gateway transaction sets transaction-local `lock_timeout` (`5000ms` default) and `statement_timeout` (`10000ms` default) via parameterized `set_config(..., true)`.
- **Bounded Retry (`withFinancialConcurrencyRetry`):** Automatically retries up to 3 times with jittered backoff **strictly** for transient PostgreSQL concurrency SQLSTATEs (`40001` serialization failure, `40P01` deadlock detected, `55P03` lock timeout). Business errors (`RECEIPT_OVER_ALLOCATION`, `BATCH_OVER_ALLOCATION`, `DUPLICATE_ACTIVE_ALLOCATION`, `FORBIDDEN`, `MEMBERSHIP_SUSPENDED`) are **never retried**.


## Step 10C — Synthetic Allocation Provenance & Immutability Integrity
- `public.receipt_allocations` now enforces `provenance_class` via two composite tenant foreign keys (`receipt_allocations_org_receipt_provenance_fk` and `receipt_allocations_org_batch_provenance_fk`), making mixed-provenance rows structurally impossible in PostgreSQL.
- `enforce_synthetic_settlement_allocation_guard()` and `enforce_synthetic_receipt_allocation_guard()` block direct SQL inserts and mixed-provenance links unless executed inside `public.app_allocate_synthetic_receipt_to_batch(...)` (`clearcod.synthetic_alloc_gateway = '1'`).
- `enforce_receipt_allocation_provenance_immutability()` freezes `SYNTHETIC_TEST` allocations against `UPDATE` (`SYNTHETIC_ALLOCATION_IMMUTABLE`).
- `queryDashboardSummaryInTenantTx` strictly excludes `SYNTHETIC_TEST` settlements, receipts, and allocations (`ra.provenance_class <> 'SYNTHETIC_TEST'`).
