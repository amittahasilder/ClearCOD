# ClearCOD — Settlement Provenance & Synthetic Financial Isolation (Step 10A)

**Milestone:** Step 10A  
**Migrations:** `0021_settlement_provenance_and_integrity.sql`, `0022_settlement_write_gateway_security.sql`

---

## 1. Provenance Classification

Every row in `public.settlement_batches` and `public.settlement_items` carries an immutable `provenance_class`:

| `provenance_class` | Origin | `eligible_for_real_settlement` | Editable? | Receipt Allocation? | Included in `/api/dashboard/summary`? |
| --- | --- | :---: | :---: | :---: | :---: |
| `SYNTHETIC_TEST` | Created exclusively via `app_create_synthetic_settlement` from an immutable `SYNTHETIC_TEST_V1` / `SYNTHETIC_FEE_RULES_V1` snapshot | `false` (enforced by CHECK) | **No** (frozen by trigger) | **Blocked** (DB trigger + service) | **Excluded** (`provenance_class <> 'SYNTHETIC_TEST'`) |
| `LEGACY_UNCLASSIFIED` | Pre-existing historical records created before Step 10A | `false` (never relabeled as verified real data) | Existing financial integrity guards apply; provenance columns frozen | Preserved for backward compatibility | Included in legacy/historical bucket |

## 2. Multi-Layer Isolation Controls

1. **Production & Allowlist Fail-Closed Gate:** `resolveServerSyntheticImportPolicy(organizationId)` unconditionally rejects synthetic settlement creation when `NODE_ENV === "production"`, when `CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT !== "true"`, or when the verified organization UUID is not on the server-side allowlist.
2. **Database CHECK Constraints:**
   - `settlement_batches_synthetic_not_real_chk`: `NOT (provenance_class = 'SYNTHETIC_TEST' AND eligible_for_real_settlement)`
   - `settlement_batches_legacy_not_verified_chk`: `provenance_class <> 'LEGACY_UNCLASSIFIED' OR eligible_for_real_settlement = false`
   - `settlement_items_org_batch_provenance_fk`: guarantees every item's `provenance_class` matches its parent batch.
3. **Database Immutability Triggers (owned by `clearcod_settlement_definer`):**
   - `settlement_batches_provenance_immutability_trg` (`enforce_settlement_batch_provenance_immutability`): blocks all `UPDATE`s on `SYNTHETIC_TEST` batches and blocks altering provenance/evidence columns on any batch.
   - `settlement_items_provenance_immutability_trg` (`enforce_settlement_item_provenance_immutability`): blocks all `UPDATE`/`DELETE` on `SYNTHETIC_TEST` items and blocks altering provenance/evidence columns on any item.
4. **Database & Service Receipt-Allocation Isolation:**
   - `receipt_allocations_synthetic_block_trg` (`BEFORE INSERT ON public.receipt_allocations` executing `enforce_synthetic_settlement_not_allocatable`): raises `SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE` (`P0001`) for any attempt to allocate a receipt to a `SYNTHETIC_TEST` batch — even if attempted by a privileged DB role.
   - `src/server/services/receipt-allocation.ts` enforces the same check before insert and maps the error to HTTP `409 SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE`.
   - `awaitingConfirmationPoisha` is returned as `null` for `SYNTHETIC_TEST` batches so they are never presented as awaiting real bank confirmation.
5. **Dashboard Summary & UI Segregation:**
   - `queryDashboardSummaryInTenantTx` excludes `provenance_class = 'SYNTHETIC_TEST'` from `settlement_batches`, `settlement_items`, and `receipt_allocations` aggregates.
   - `/dashboard/settlements` displays Synthetic Test Settlements and Legacy Unclassified Records in separate summary cards with prominent non-payment disclaimers.
   - Zero automatic receipts are created and zero receipt-creation or allocation controls exist on Settlement UI pages in Step 10A.
