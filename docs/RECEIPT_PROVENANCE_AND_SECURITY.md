# ClearCOD — Receipt Provenance & Security Isolation (Step 10B)

**Milestone:** Step 10B  
**Migrations:** `0023_receipt_provenance_and_integrity.sql`, `0024_receipt_write_gateway_security.sql`

---

## 1. Provenance Classification

| `provenance_class` | Origin | `eligible_for_real_allocation` | Editable / Reversible? | Allocation Allowed? | Included in `/api/dashboard/summary`? |
| --- | --- | :---: | :---: | :---: | :---: |
| `SYNTHETIC_TEST` | Created exclusively by `app_create_synthetic_receipt` in approved synthetic workspaces | `false` (enforced by CHECK) | **No** (frozen by trigger; delete blocked) | **Blocked** (DB trigger + service) | **Excluded** (`provenance_class <> 'SYNTHETIC_TEST'`) |
| `LEGACY_UNCLASSIFIED` | Pre-existing historical records | `false` (never relabeled real) | Provenance frozen; existing financial integrity triggers apply | Preserved for legacy batches only | Included in legacy/historical bucket |

## 2. Defense-in-Depth Isolation Controls

1. **Production & Workspace Allowlist Fail-Closed Gate:** `resolveServerSyntheticImportPolicy(organizationId)` unconditionally blocks synthetic receipt creation in `NODE_ENV === "production"` and in any workspace not on the server-side synthetic allowlist (`403`).
2. **Database Immutability Trigger:** `receipts_provenance_immutability_trg` (`enforce_receipt_provenance_immutability`) freezes every `SYNTHETIC_TEST` receipt against `UPDATE` (blocking arbitrary amount edits or status reversals even by privileged roles) and freezes provenance/idempotency columns on all receipts. `receipts_no_delete_trg` permanently blocks `DELETE`.
3. **Database & Service Allocation Isolation:**
   - `receipt_allocations_synthetic_receipt_block_trg` (`enforce_synthetic_receipt_not_allocatable`) blocks inserting any `receipt_allocations` row referencing a `SYNTHETIC_TEST` receipt (`SYNTHETIC_RECEIPT_NOT_ALLOCATABLE`).
   - Step 10A's `receipt_allocations_synthetic_block_trg` remains active, blocking any allocation targeting a `SYNTHETIC_TEST` settlement batch (`SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE`).
   - `src/server/services/receipt-allocation.ts` enforces both checks before insert and maps both to HTTP `409 Conflict`.
4. **Dashboard Summary & UI Segregation:**
   - `queryDashboardSummaryInTenantTx` excludes `provenance_class = 'SYNTHETIC_TEST'` from `receipts` and `receipt_allocations` aggregates.
   - `/dashboard/receipts` separates Synthetic Test Receipts and Legacy Unclassified Receipts into independent summary cards with prominent attested-record & non-bank-proof notices.
   - Zero allocation controls exist on Receipt UI pages in Step 10B.
5. **Least-Privilege Runtime:** `clearcod_app` has `SELECT`-only access on `public.receipts` under `FORCE RLS` (zero direct `INSERT`/`UPDATE`/`DELETE`).
