# ClearCOD — Reporting Metric Definitions & Date Semantics (Step 11)

## 1. Core Financial Metrics (Always Kept Separate)
| Metric | Formula / Source | Notes |
| --- | --- | --- |
| **Expected Settlement** | `SUM(expected_cod - expected_delivery_charge - expected_return_charge - expected_other_charge + expected_adjustment)` per batch (or batch `expected_settlement_poisha` snapshot) | Shown as **Complete Total** only when `missingExpectedBatchCount === 0`; otherwise `completeExpectedSettlement = null` and `partialExpectedSettlement` is shown separately. |
| **Courier Reported Settlement** | `SUM(settlement_batches.courier_reported_settlement_poisha)` | Includes positive, zero, and negative batches in cohort total. |
| **Eligible Positive Reported Settlement** | `SUM(courier_reported_settlement_poisha)` where `> 0` | Excludes zero and negative batches; used as the sole denominator for positive allocation progress. |
| **Signed Settlement Variance** | `Expected Settlement − Courier Reported Settlement` | Computed only on batches where expected is available. **Merchant receipts NEVER alter signed variance.** Never labeled as stolen, lost, or recovered money. |
| **Recorded Merchant Receipts** | `SUM(receipts.amount_poisha)` where `status = 'RECORDED'` | Cohort filtered by `receipts.received_date`. |
| **Active Allocated Receipts** | `SUM(receipt_allocations.allocated_poisha)` where `status = 'ACTIVE'` | Reflects **current** active allocation balances (not historical as-of reconstruction). |
| **Unallocated Receipt Balance** | `Recorded Receipts − Active Allocated Receipts` | Current remaining allocatable balance for the filtered receipt-date cohort. |
| **Awaiting Settlement Confirmation** | `Eligible Positive Reported − Active Allocated to Positive Batches` | Strictly for positive batches (`> 0`). Zero and negative settlements are excluded (`null`). |

## 2. Percentage Denominators (Exact BigInt Scaling, 0 Float Arithmetic)
- **Positive Settlement Allocation Progress (%)**:
  - Formula: `(activeAllocatedToPositivePoisha / eligiblePositiveReportedPoisha) × 100`
  - Returns `null` when `eligiblePositiveReportedPoisha <= 0`.
  - Verified scenario: `180000 / 281000 = 64.06%`; after full allocation: `281000 / 281000 = 100.00%`.
- **Receipt Allocation Rate (%)**:
  - Formula: `(activeAllocatedReceiptsPoisha / recordedReceiptsPoisha) × 100`
  - Returns `null` when `recordedReceiptsPoisha <= 0`.
- **Operational Shipment Status Share (%)**:
  - Formula: `(statusCount / totalShipments) × 100`
  - Denominator: total shipments in the filtered `dispatch_date` cohort.

## 3. Date Fields, Timezone & Granularity (`Asia/Dhaka`)
- **Settlements / Couriers / Outstanding / Trends**: `settlement_batches.statement_date`. Aging (`0_7_DAYS`, `8_15_DAYS`, `16_30_DAYS`, `OVER_30_DAYS`) is computed against the current `Asia/Dhaka` business date.
- **Receipts**: `receipts.received_date` (cash receipt cohort).
- **Allocation Activity**: `receipt_allocations.created_at AT TIME ZONE 'Asia/Dhaka'`.
- **Discrepancies**: `discrepancy_cases.created_at AT TIME ZONE 'Asia/Dhaka'` (`is_superseded = false`, `reconciliation_runs.status = 'ACTIVE'`).
- **Operational Shipments**: `shipments.dispatch_date`. Manually recorded shipment statuses are explicitly labeled as workspace operational entries, not independently verified courier performance.
- **Trend Granularity**: Explicit `daily`, `weekly`, or `monthly`, or auto-selected (`<= 45d` daily, `<= 180d` weekly, `> 180d` monthly).
