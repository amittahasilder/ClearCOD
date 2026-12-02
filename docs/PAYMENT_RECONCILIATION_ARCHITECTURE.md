# ClearCOD — Payment Reconciliation Architecture (Step 10C)

## 1. Purpose and Scope
Step 10C introduces **strictly isolated synthetic receipt allocation and payment reconciliation** (`SYNTHETIC_TEST ↔ SYNTHETIC_TEST`) for ClearCOD on the development branch (`dev-migration-test`). It enables authorized merchant finance teams to allocate synthetic test receipts to eligible positive synthetic test settlement batches, track payment confirmation progress (`OPEN` → `PARTIALLY_CONFIRMED` → `CONFIRMED`), and preserve exact 64-bit `BIGINT` poisha arithmetic and immutable audit trails without ever mixing synthetic data with legacy or real financial records.

## 2. Financial Calculation Rules
All monetary figures are stored and computed in exact signed 64-bit PostgreSQL `BIGINT` poisha (1 BDT = 100 poisha), aggregated via overflow-safe PostgreSQL `NUMERIC`, and formatted to BDT strings without floating-point arithmetic:

1. **Expected Net Settlement**: Derived from immutable reconciliation snapshots (`SUM(expected_cod - expected_delivery_charge - expected_return_charge - expected_other_charge + expected_adjustment)`).
2. **Courier Reported Settlement**: Derived from the courier statement batch (`settlement_batches.courier_reported_settlement_poisha`).
3. **Signed Settlement Variance**: `Expected Net Settlement − Courier Reported Settlement`. **Merchant receipts NEVER alter signed settlement variance.**
4. **Confirmed Receipts (Allocated)**: `SUM(receipt_allocations.allocated_poisha)` where `status = 'ACTIVE'`.
5. **Awaiting Confirmation**:
   - Positive settlements (`courier_reported_settlement_poisha > 0`): `Courier Reported Settlement − Confirmed Receipts`.
   - Zero or negative settlements (`courier_reported_settlement_poisha <= 0`): `null` (never eligible for positive receipt allocation).
6. **Receipt Balances**:
   - `Allocated = SUM(active allocations for receipt)`
   - `Unallocated (Remaining) = receipt.amount_poisha − Allocated`
7. **Batch Status Transitions**:
   - `OPEN`: `Confirmed = 0`
   - `PARTIALLY_CONFIRMED`: `0 < Confirmed < Reported`
   - `CONFIRMED`: `Confirmed = Reported` (`Awaiting Confirmation = 0`)

### Verified Reference Scenario
- Expected Net = `283000` poisha (`৳2830.00`), Courier Reported = `281000` poisha (`৳2810.00`), Signed Variance = `+2000` poisha (`+৳20.00`).
- Initial state: `Confirmed = 0`, `Awaiting Confirmation = 281000`, `status = OPEN`.
- Partial allocation #1 (`180000` poisha from Receipt 1): `Confirmed = 180000`, `Awaiting Confirmation = 101000`, `status = PARTIALLY_CONFIRMED`, Signed Variance remains `+2000`.
- Final allocation #2 (`101000` poisha from Receipt 2): `Confirmed = 281000`, `Awaiting Confirmation = 0`, `status = CONFIRMED`, Signed Variance remains `+2000`.

## 3. Database Schema & Migrations (0025–0027)
- **Migration `0025_synthetic_allocation_provenance_and_isolation.sql`**:
  - Adds `UNIQUE (organization_id, id, provenance_class)` on `public.receipts` (matching `public.settlement_batches` from 0021).
  - Adds `provenance_class text NOT NULL DEFAULT 'LEGACY_UNCLASSIFIED'` on `public.receipt_allocations` with `CHECK (provenance_class IN ('LEGACY_UNCLASSIFIED', 'SYNTHETIC_TEST'))`.
  - Adds two composite tenant provenance foreign keys on `public.receipt_allocations`:
    - `receipt_allocations_org_receipt_provenance_fk`: `(organization_id, receipt_id, provenance_class)` → `public.receipts(organization_id, id, provenance_class)`
    - `receipt_allocations_org_batch_provenance_fk`: `(organization_id, settlement_batch_id, provenance_class)` → `public.settlement_batches(organization_id, id, provenance_class)`
  - Adds `receipt_allocations_provenance_immutability_trg` freezing `SYNTHETIC_TEST` allocations against any `UPDATE` (no reversal or mutation in Step 10C).
  - Upgrades `settlement_batches_provenance_immutability_trg` and `receipts_provenance_immutability_trg` (`_v2`) so `SYNTHETIC_TEST` rows remain frozen except for `status`/`row_version`/`updated_at` transitions performed inside the trusted gateway context (`clearcod.synthetic_alloc_gateway = '1'`).
  - Replaces the Step 10A/10B blanket synthetic allocation blocks with `enforce_synthetic_settlement_allocation_guard()` and `enforce_synthetic_receipt_allocation_guard()`, which reject direct SQL and mixed-provenance allocations while permitting `SYNTHETIC_TEST ↔ SYNTHETIC_TEST` exclusively inside the gateway context.
- **Migration `0026_synthetic_allocation_gateway_security.sql` & `0027_synthetic_allocation_gateway_lock_fix.sql`**:
  - Introduces `public.app_allocate_synthetic_receipt_to_batch(...)` (`SECURITY DEFINER`, owned by `clearcod_financial_definer`, `SET search_path = pg_catalog, pg_temp`).
  - Leaves the legacy `public.app_allocate_receipt_to_batch(...)` completely untouched.
  - Enforces deadlock-free lock ordering:
    1. `pg_advisory_xact_lock('clearcod:fin-alloc-idemp:<org>:<key>')`
    2. `pg_advisory_xact_lock_shared('clearcod:org-team:<org>')` (serializes with concurrent role demotion)
    3. `public.receipts` row `FOR UPDATE`
    4. `public.settlement_batches` row `FOR UPDATE`
  - Atomically inserts into `public.receipt_allocations` (`provenance_class = 'SYNTHETIC_TEST'`), updates `settlement_batches` (`status`, `row_version + 1`, `updated_at`), and appends an immutable `audit_logs` record (`action = 'SYNTHETIC_RECEIPT_ALLOCATED'`).

## 4. Application & Dashboard Layer
- **Service Routing**: `src/server/services/financial-allocation-gateway.ts` inspects tenant-scoped provenance before routing:
  - `SYNTHETIC_TEST` + `SYNTHETIC_TEST` → enforces `resolveServerSyntheticImportPolicy(orgId)` (fail-closed in production and unapproved workspaces) → invokes `allocateSyntheticReceiptViaSecureGateway`.
  - Mixed provenance → rejected immediately (`409`).
  - `LEGACY_UNCLASSIFIED` + `LEGACY_UNCLASSIFIED` → invokes untouched `allocateReceiptViaSecureGateway`.
- **Dashboard Segregation**: `queryDashboardSummaryInTenantTx` strictly excludes `SYNTHETIC_TEST` settlements, receipts, and allocations (`ra.provenance_class <> 'SYNTHETIC_TEST'`).
- **UI**: `/dashboard/payment-reconciliation` displays a prominent `"Synthetic Test Payments — Not Verified Bank Receipts"` banner, segregated synthetic KPIs, courier/currency-matched selectors, an explicit before/after confirmation modal, payment confirmation progress bars, allocation history, and audit trail. Authorized action links appear on `/dashboard/receipts/[id]` and `/dashboard/settlements/[id]` for `OWNER`/`ADMIN`/`FINANCE` only.
