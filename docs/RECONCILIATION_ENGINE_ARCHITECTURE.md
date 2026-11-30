# ClearCOD — Independent COD Reconciliation Engine Architecture

**Milestone:** Step 09A — Independent COD Reconciliation Engine (Strictly Read-Only)  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL 18.7)  
**Source Modules:**
- `src/lib/reconciliation/engine/types.ts`
- `src/lib/reconciliation/engine/synthetic-fee-rules.ts`
- `src/lib/reconciliation/engine/calculator.ts`
- `src/server/services/reconciliation-preview.ts`
- `src/app/api/reconciliation/preview/route.ts`
- `src/components/reconciliation/reconciliation-preview-panel.tsx`
- `src/app/dashboard/reconciliation/page.tsx`

---

## 1. Core Architectural Principle: Strictly Independent Calculation

ClearCOD's COD reconciliation engine exists to independently verify courier settlement claims using **merchant-owned records + explicit versioned fee rules**, rather than blindly copying courier-reported numbers.

### Strict Value Separation
Every reconciled row preserves two completely separate monetary structures:
1. **`independentExpected` (`IndependentExpectedComponents`):**
   - `expectedCodPoisha` — derived strictly from merchant records (`orders.expected_cod_poisha` for `DELIVERED`, explicit `0n` for `RETURNED`, or merchant-verified `shipments.cod_collected_poisha` with `merchantDataSource === "MANUAL"` for `PARTIAL_DELIVERED`).
   - `deliveryFeePoisha`, `returnFeePoisha`, `otherFeesPoisha`, `adjustmentPoisha` — resolved strictly by the deterministic rule provider (`SYNTHETIC_FEE_RULES_V1` in Step 09A).
   - `expectedNetPoisha` — computed strictly via integer `BigInt` arithmetic.
2. **`courierReported` (`CourierReportedComponents`):**
   - Exact verbatim values preserved from immutable `public.import_source_rows` (`gross_cod_poisha`, `delivery_fee_poisha`, `return_fee_poisha`, `other_fee_poisha`, `adjustment_poisha`, `net_settlement_poisha`).
   - **NEVER** copied into `independentExpected` fees or expected COD.

---

## 2. Exact Integer `BigInt` Formulas

All monetary arithmetic runs exclusively in **integer poisha (`1 BDT = 100 poisha`)** using JavaScript `bigint` with strict signed 64-bit PostgreSQL `BIGINT` bounds checking (`[-9223372036854775808n, 9223372036854775807n]`). No IEEE-754 floating-point arithmetic is permitted anywhere in the calculation pipeline.

### Expected Net Formula
$$\text{expected\_net\_poisha} = \text{expected\_cod\_poisha} - \text{delivery\_fee\_poisha} - \text{return\_fee\_poisha} - \text{other\_fees\_poisha} + \text{adjustment\_poisha}$$

- Charges (`deliveryFeePoisha`, `returnFeePoisha`, `otherFeesPoisha`) MUST be non-negative (`>= 0n`); negative charge inputs are rejected with explicit `REVIEW_REQUIRED` errors.
- `adjustmentPoisha` is **signed** (`> 0n` merchant credit, `< 0n` merchant debit, `0n` explicit zero). When absent (`null`), it contributes `0n` while preserving its `null` provenance.
- `expectedNetPoisha` MAY be negative (e.g., returned shipments where `expectedCodPoisha = 0n` and `returnFeePoisha = 3000n` yields `-3000n` / `-30.00 BDT`).
- **Missing vs Explicit Zero:** `null` means missing/unknown and is **never** coerced to `0n` for required fees (`deliveryFeePoisha` on `DELIVERED`/`PARTIAL_DELIVERED`, `returnFeePoisha` on `RETURNED`). Missing required fees classify the row as `EXPECTED_AMOUNT_UNAVAILABLE`.

### Signed Variance Formula
$$\text{signed\_variance\_poisha} = \text{expected\_net\_poisha} - \text{courier\_reported\_net\_poisha}$$

| Variance Sign | Classification | Honest Accounting Meaning |
| --- | --- | --- |
| `= 0n` | `MATCHED_AMOUNT` | Independent expected net equals courier-reported net. |
| `> 0n` | `POSITIVE_VARIANCE` | Independent expected net exceeds courier-reported net (potential courier overcharge/shortfall requiring review — **not proven lost money**). |
| `< 0n` | `NEGATIVE_VARIANCE` | Courier-reported net exceeds independent expected net (potential undercharge, credit, or mismatched merchant fee rule requiring review). |

---

## 3. Six Explicit Row Classifications

| Classification | Condition | Included in `completeTotals`? |
| --- | --- | :---: |
| `MATCHED_AMOUNT` | Both independent expected net and courier-reported net are valid and equal (`variance = 0n`). | Yes |
| `POSITIVE_VARIANCE` | Both values are valid and `expectedNet > reportedNet` (`variance > 0n`). | Yes |
| `NEGATIVE_VARIANCE` | Both values are valid and `expectedNet < reportedNet` (`variance < 0n`). | Yes |
| `EXPECTED_AMOUNT_UNAVAILABLE` | Unmatched shipment, missing required fee rule, or missing independent merchant `MANUAL` partial-delivery collected COD evidence. | No (blocks complete total) |
| `REPORTED_AMOUNT_UNAVAILABLE` | Independent expected net is available, but courier CSV omitted `net_settlement_poisha` (`null`). | No (blocks complete total) |
| `REVIEW_REQUIRED` | Merchant shipment status conflicts with courier-reported status, duplicate `businessEventKey` / `matchedShipmentId` in the same reconciliation run, negative charge input, or 64-bit `BIGINT` overflow. | No (blocks complete total) |

---

## 4. Honest Complete vs Partial Aggregates

The engine never presents incomplete totals as authoritative full-import totals:

- **`completeTotals`:** Populated **only** when `isComplete === true` (every row in the import has a valid `expectedNetPoisha`, a valid `courierReported.netSettlementPoisha`, and zero `EXPECTED_AMOUNT_UNAVAILABLE` / `REPORTED_AMOUNT_UNAVAILABLE` / `REVIEW_REQUIRED` rows). Otherwise **`completeTotals` is strictly `null`**.
- **`partialSubtotals`:** Always computed explicitly with row coverage counts (`reconciledRowsCount`, `excludedRowsCount`, `rowsWithExpectedNetCount`, `rowsWithReportedNetCount`), so finance reviewers can see partial sums of fully reconciled rows separately from excluded rows without misleading totals.
- **Duplicate Protection:** Within a single reconciliation pass, duplicate `businessEventKey` or duplicate `matchedShipmentId` rows are flagged as `REVIEW_REQUIRED` and excluded from totals to prevent double-counting.
- **Full-Import Summary Before Pagination:** `generateReconciliationPreview()` reconciles all source rows of the selected import first so summary KPIs reflect the entire committed import before search, classification filter, sort, and pagination are applied to the visible row table.

---

## 5. Strictly Read-Only Data Flow & Security Boundaries

```mermaid
flowchart LR
    UI["/dashboard/reconciliation (SSR + Client Panel)"] --> API["GET /api/reconciliation/preview"]
    API --> Auth["withAuthorizedTenantTransaction (reconciliation:read: OWNER/ADMIN/FINANCE)"]
    Auth --> Policy["Server Synthetic Policy (Blocked in NODE_ENV=production + Allowlisted Org Only)"]
    Policy --> RLS["1 Parameterized Read-Only SELECT under FORCE RLS (clearcod_app)"]
    RLS --> Join["import_source_rows LEFT JOIN shipments LEFT JOIN orders"]
    Join --> Engine["Pure TypeScript Engine (SYNTHETIC_FEE_RULES_V1 + BigInt Calculator)"]
    Engine --> Resp["200 OK (readOnlyPreview: true, recordsPersistedCount: 0, private no-store)"]
```

### Step 09A Non-Mutation Guarantee
- **Zero new migrations** (schema remains at 19 migrations `0000`–`0018`, 14 `public.*` tables, 13 `FORCE RLS`, 5 `auth.*` tables, 27 triggers, 10 permanent roles).
- **Zero new database write grants** (`clearcod_app` remains strictly `SELECT`-only on the 13 RLS tables).
- **Zero financial/reconciliation writes:** No `settlement_batches`, `settlement_items`, `receipts`, `receipt_allocations`, or persistent reconciliation tables are created or modified.
- **Confirmed Bank/MFS Receipts Remain Strictly Separate:** Reconciliation preview calculates expected vs courier-reported settlement variance only; it never treats courier-reported net as paid or confirmed bank/MFS money.
