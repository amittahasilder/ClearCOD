# ClearCOD — Financial Transaction & Concurrency Design

- **Modules:** `src/server/services/receipt-allocation.ts`, `src/server/services/financial-allocation-gateway.ts`
- **Database Migrations:** `0008_receipt_row_version.sql`, `0009_financial_integrity_and_write_gateway.sql`
- **Monetary Precision:** PostgreSQL `BIGINT` (`1 BDT = 100 poisha`) ↔ TypeScript `bigint` via `src/server/db/poisha.ts` (zero floating-point arithmetic; `NUMERIC` aggregate sums in PostgreSQL triggers to prevent 64-bit summation overflow)
- **Status:** Hardened at both PostgreSQL database layer and server-side write-gateway layer on isolated `dev-migration-test` branch (not exposed via public HTTP API yet — reserved for Step 07B)

---

## 1. Transaction, Locking & MVCC Isolation Strategy

All receipt allocations run inside a single PostgreSQL ACID transaction (`BEGIN ... COMMIT`):

1. **Transaction-Local Configuration (PgBouncer-Safe):**
   Executes parameterized `set_config(..., true)` for:
   - `app.current_org_id` — binds RLS policies and gateway tenant verification to the server-verified tenant for this transaction only (automatically cleared on `COMMIT`/`ROLLBACK`).
   - `lock_timeout` (default `5000ms`) — prevents indefinite queueing on contended rows.
   - `statement_timeout` (default `10000ms`) — prevents runaway queries from holding financial locks.
2. **Strict Deterministic Global Lock Order (Deadlock Prevention):**
   Both `public.app_allocate_receipt_to_batch(...)` and the database trigger `receipt_allocations_balance_guard_trg` lock parents in the exact same order:
   - **First:** `public.receipts` (`FOR UPDATE` + physical `row_version = row_version + 1`)
   - **Second:** `public.settlement_batches` (`FOR UPDATE` + physical `row_version = row_version + 1`)
   Parent mutation triggers (`receipts_financial_integrity_trg`, `settlement_batches_financial_integrity_trg`) run while PostgreSQL holds only that parent's row lock, preventing circular lock waits.
3. **Snapshot-Safe Balance Verification (Eliminates Stale MVCC Snapshots):**
   - Under `READ COMMITTED`, post-lock `RETURNING` and `COALESCE(SUM(allocated_poisha), 0)::numeric` read fresh committed rows after waiting on parent locks.
   - Under `REPEATABLE READ` and `SERIALIZABLE`, physically incrementing `receipts.row_version` and `settlement_batches.row_version` inside `enforce_receipt_allocation_balances()` guarantees that any stale snapshot immediately aborts with `SQLSTATE 40001` (`could not serialize access due to concurrent update`), even in mixed `READ COMMITTED` + snapshot-isolated workloads.
4. **Bounded Retry Policy (`withFinancialConcurrencyRetry`):**
   Retries up to 3 times with jittered backoff strictly for transient concurrency SQLSTATEs (`40001` serialization failure, `40P01` deadlock, `55P03` lock timeout). Business, over-allocation, duplicate, and authorization errors are never retried.
5. **Atomic Multi-Table Commit & Rollback:**
   Within the same transaction:
   - Inserts into `public.receipt_allocations` (guarded by `BEFORE` and `AFTER` triggers)
   - Updates `public.settlement_batches` (`status` → `'PARTIALLY_CONFIRMED'` or `'CONFIRMED'`)
   - Appends an immutable `RECEIPT_ALLOCATED` record to `public.audit_logs`
   Any validation failure, constraint violation, timeout, or pre-commit exception triggers `ROLLBACK`, leaving zero partial allocations, zero batch status/version drift, and zero orphan audit records.

---

## 2. Database-Enforced vs. Service-Level Guarantees (Updated for Step 07A)

| Invariant | Enforced in PostgreSQL Schema/Triggers? | Enforced in Service / Gateway Layer? | Residual Risk |
| --- | :---: | :---: | --- |
| Tenant isolation (reads & writes) | **Yes** (`ENABLE + FORCE RLS`, composite tenant FKs, fail-closed `app_current_org_id()`) | **Yes** (`requireOrganizationPermission` + `app_allocate_receipt_to_batch` re-check) | DB owner / superuser only |
| Same-courier receipt-to-batch matching | **Yes** (`receipt_allocations_integrity_trg` + `receipt_allocations_balance_guard_trg` + parent courier-change guards) | **Yes** | None for `NOBYPASSRLS` roles |
| Positive allocation (`> 0`) & `RECORDED` receipt | **Yes** (`CHECK` + triggers) | **Yes** | None for `NOBYPASSRLS` roles |
| Positive settlement batch requirement | **Yes** (allocation & batch mutation triggers) | **Yes** | None for `NOBYPASSRLS` roles |
| No duplicate active `(receipt_id, settlement_batch_id)` | **Yes** (`receipt_allocations_active_pair_uidx`) | **Yes** | None |
| **No over-allocation across single-row, multi-row, or concurrent direct SQL INSERT/UPDATE** | **Yes** (`receipt_allocations_balance_guard_trg` with deterministic `row_version` locks & `NUMERIC` `SUM`) | **Yes** (`app_allocate_receipt_to_batch`) | **Direct-Write Over-Allocation Closed** for all non-owner roles (DB owner/superuser DDL bypass remains operational risk) |
| **No parent amount reduction below active allocations** | **Yes** (`receipts_financial_integrity_trg` & `settlement_batches_financial_integrity_trg`) | **Yes** | DB owner / superuser only |
| **Allocation link immutability & no reactivation of `REVERSED` rows** | **Yes** (`receipt_allocations_integrity_trg`) | **Yes** | DB owner / superuser only |
| **No destructive financial deletion** | **Yes** (`*_no_delete_trg` on `receipts`, `settlement_batches`, `receipt_allocations`) | **Yes** | DB owner / superuser only |
| Append-only `audit_logs` (no `UPDATE`/`DELETE`) | **Yes** (revoked grants + `audit_logs_immutable_trg`) | **Yes** | DB owner / superuser DDL only |

---

## 3. Prerequisites Completed & Next Step (Step 07B — Core Business Backend APIs)

Completed through Step 07A:
- Better Auth authentication, verified email enforcement, immutable domain user mapping, organization onboarding, team management, centralized 5-role RBAC, database-level over-allocation triggers, and the `public.app_allocate_receipt_to_batch(...)` `SECURITY DEFINER` gateway owned by `clearcod_financial_definer`.

Required in Step 07B before exposing authenticated financial HTTP endpoints:
1. Explicitly grant `EXECUTE` on reviewed financial gateway functions (never direct table DML) to `clearcod_app` or a dedicated least-privilege financial runtime role.
2. Expose authenticated, same-origin CSRF-protected, rate-limited API routes wired through `executeAuthenticatedReceiptAllocation(...)` and companion order/shipment/settlement/receipt gateways.
3. Enforce strict server-side payload validation (decimal BDT string -> `bigint` poisha) and re-run live HTTP + concurrency integration suites through the activated runtime role.
