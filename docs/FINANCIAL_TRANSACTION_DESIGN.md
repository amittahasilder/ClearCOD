# ClearCOD — Financial Transaction & Concurrency Design

- **Module:** `src/server/services/receipt-allocation.ts`
- **Monetary Precision:** PostgreSQL `BIGINT` (`1 BDT = 100 poisha`) ↔ TypeScript `bigint` via `src/server/db/poisha.ts` (zero floating-point arithmetic)
- **Status:** Server-side transactional module verified on isolated `dev-migration-test` branch (not exposed via public API yet)

---

## 1. Transaction & Row-Level Locking Strategy

All receipt allocations run inside a single PostgreSQL ACID transaction (`BEGIN ... COMMIT`) in `allocateReceiptToBatch()`:

1. **Transaction-Local Configuration (PgBouncer-Safe):**
   Executes parameterized `set_config(..., true)` for:
   - `app.current_org_id` — binds RLS policies to the server-verified tenant for this transaction only (automatically cleared on `COMMIT`/`ROLLBACK`, preventing cross-tenant leakage on pooled connection reuse).
   - `lock_timeout` (default `5000ms`) — prevents indefinite queueing on contended rows.
   - `statement_timeout` (default `10000ms`) — prevents runaway queries from holding financial locks.
2. **Strict Deterministic Lock Acquisition Order (Deadlock Prevention):**
   Every allocation transaction locks parent rows in the exact same order:
   - **First:** `SELECT ... FROM public.receipts WHERE organization_id = $1 AND id = $2 FOR UPDATE`
   - **Second:** `SELECT ... FROM public.settlement_batches WHERE organization_id = $1 AND id = $2 FOR UPDATE`
   Because all concurrent transactions lock `receipts` before `settlement_batches`, circular lock waits (deadlocks) between receipt and batch locks cannot occur.
3. **Post-Lock Balance Recalculation (No Stale Reads):**
   After both parent locks are held, the service recomputes:
   - Active allocated sum for `receipt_id` (`COALESCE(SUM(allocated_poisha), 0)` where `status = 'ACTIVE'`)
   - Active allocated sum for `settlement_batch_id` (`COALESCE(SUM(allocated_poisha), 0)` where `status = 'ACTIVE'`)
   - Duplicate active `(receipt_id, settlement_batch_id)` pair check
   Only if `allocatedPoisha <= receiptRemaining` AND `allocatedPoisha <= batchAwaiting` does the transaction proceed.
4. **Atomic Multi-Table Commit & Rollback:**
   Within the same transaction:
   - Inserts into `public.receipt_allocations`
   - Updates `public.settlement_batches` (`status` → `'PARTIALLY_CONFIRMED'` or `'CONFIRMED'`, increments `row_version`)
   - Appends an immutable `RECEIPT_ALLOCATED` record to `public.audit_logs`
   Any validation failure, constraint error, timeout, or runtime exception triggers `ROLLBACK`, leaving zero partial allocations, zero batch status drift, and zero orphan audit records.

---

## 2. Database-Enforced vs. Service-Level Guarantees

ClearCOD explicitly separates what PostgreSQL guarantees unconditionally from what the application service layer currently enforces:

| Invariant | Enforced in PostgreSQL Schema/Triggers? | Enforced in Service Layer? | Residual Direct-Write Bypass Risk |
| --- | :---: | :---: | --- |
| Tenant isolation (reads & writes) | **Yes** (`ENABLE` + `FORCE` RLS + composite tenant FKs) | **Yes** (parameterized `WHERE organization_id = $1` + `set_config`) | None for `NOBYPASSRLS` roles; requires server-verified `organizationId` from Step 06 auth |
| Same-courier receipt-to-batch matching | **Yes** (`receipt_allocations_integrity_trg`) | **Yes** (`COURIER_MISMATCH` check) | None |
| Positive allocation (`> 0`) & `RECORDED` receipt status | **Yes** (`CHECK` + `receipt_allocations_integrity_trg`) | **Yes** | None |
| Positive settlement batch requirement for incoming cash allocation | **Yes** (`receipt_allocations_integrity_trg`) | **Yes** | None |
| No duplicate active `(receipt_id, settlement_batch_id)` pair | **Yes** (`receipt_allocations_active_pair_uidx`) | **Yes** | None |
| Append-only `audit_logs` (no `UPDATE`/`DELETE`) | **Yes** (revoked grants + `audit_logs_immutable_trg`) | **Yes** | None |
| **No over-allocation across multiple allocations (`SUM <= receipt.amount_poisha` and `SUM <= batch.reported_poisha`)** | **Not yet enforced against raw direct SQL writes** | **Yes** (`SELECT ... FOR UPDATE` + post-lock `SUM` check) | **Direct-Write Bypass Exists:** Any DB role granted direct `INSERT` on `receipt_allocations` that bypasses `allocateReceiptToBatch()` could insert rows whose cumulative sum exceeds the parent receipt or batch balance |

### Hardening Plan Before Production
To eliminate the direct-write over-allocation bypass before production launch:
1. Keep `clearcod_app` restricted (never give unvalidated clients direct SQL access).
2. Add a reviewed PostgreSQL migration strengthening `enforce_receipt_allocation_integrity()` (or a locked `SECURITY DEFINER` stored procedure `allocate_receipt_poisha(...)`) that acquires `FOR UPDATE` locks on `receipts` and `settlement_batches` and validates the cumulative `SUM(allocated_poisha)` inside PostgreSQL itself—so even a buggy service query cannot over-allocate.
3. Require all writes to originate from authenticated, RBAC-authorized Step 06 service endpoints (`OWNER`, `ADMIN`, or `FINANCE` roles only).

---

## 3. Prerequisites for Step 06A (Authentication & Authorization)

Before exposing `allocateReceiptToBatch()` behind any Next.js Route Handler or Server Action:
1. Implement server-side session authentication (HTTP-only `Secure` cookies, password hashing with Argon2id/scrypt).
2. Add a narrowly scoped `SECURITY DEFINER` membership lookup function for login/workspace switching so `clearcod_app` continues to have **zero** direct access to `public.users`.
3. Derive `TenantContext { userId, organizationId, role, requestId }` strictly on the server from `organization_memberships` (`status = 'ACTIVE'`).
4. Enforce RBAC (`OWNER`, `ADMIN`, `FINANCE`) before invoking financial mutation services.
5. Re-run full integration and concurrency tests through the final authenticated application write role/path.
