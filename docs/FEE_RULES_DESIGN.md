# ClearCOD — Fee Rules Provider Design & Synthetic Test Rules (`SYNTHETIC_FEE_RULES_V1`)

**Milestone:** Step 09A — Independent COD Reconciliation Engine  
**Source Module:** `src/lib/reconciliation/engine/synthetic-fee-rules.ts`  
**Status:** Development / Synthetic Test Provider Only — **No Verified Real Courier Tariff Configured**

---

## 1. Pluggable Fee Rule Provider Interface

The reconciliation engine decouples financial arithmetic (`calculator.ts`) from fee lookup via a pure, deterministic `FeeRuleProvider` interface (`src/lib/reconciliation/engine/types.ts`):

- `providerId`: Stable identifier (e.g., `"SYNTHETIC_FEE_RULES_V1"`)
- `ruleSetVersion`: Explicit semantic version string (`"1.0.0"`)
- `isSynthetic`: Boolean (`true` for synthetic development rules; surfaced in every API response and UI banner)
- `resolveRowRule(input)`: Pure synchronous lookup taking courier code/name, merchant shipment status, courier-reported status, route zone, order expected COD, and merchant-recorded partial delivery evidence (`codCollectedPoisha` + `merchantDataSource`). Returns either a structured `AVAILABLE` rule breakdown (with `ruleId`, `ruleDescription`, exact `bigint` components, and provenance notes) or an explicit `UNAVAILABLE` / `REVIEW_REQUIRED` outcome with machine-readable reason codes.

Future milestones can introduce merchant-contracted database tariff schedules implementing the exact same `FeeRuleProvider` contract without changing the core `BigInt` reconciliation engine.

---

## 2. Hard Safety Guards Against Real Courier Misrepresentation

1. **Production Environment Kill-Switch:** `createSyntheticFeeRuleProvider()` and `generateReconciliationPreview()` refuse execution when `NODE_ENV === "production"` (`SYNTHETIC_RULES_DISABLED_IN_PRODUCTION` / `403 SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`).
2. **Server-Side Workspace Allowlist:** Live API and SSR dashboard access reuse ClearCOD's fail-closed `resolveServerSyntheticImportPolicy(organizationId)` — only explicitly server-allowlisted test workspaces may run synthetic reconciliation previews.
3. **Real Courier Prefix Block:** Any courier whose `courierCode` or `courierName` matches unvalidated real Bangladesh courier prefixes (`PATHAO`, `STEADFAST`, `REDX`, `PAPERFLY`) is **explicitly rejected** by `SYNTHETIC_FEE_RULES_V1` with `UNVALIDATED_REAL_COURIER_BLOCKED` (`EXPECTED_AMOUNT_UNAVAILABLE`). ClearCOD **never** guesses or invents real courier tariffs.
4. **Never Copy Courier-Reported Fees:** The rule provider never receives or inspects courier-reported `delivery_fee_poisha`, `return_fee_poisha`, `other_fee_poisha`, or `net_settlement_poisha` to derive expected values.

---

## 3. `SYNTHETIC_FEE_RULES_V1` (v1.0.0) Deterministic Tariff Schedule

Every tariff value below is explicitly synthetic and exists solely for deterministic testing and demonstrating ClearCOD's independent reconciliation mechanics:

| Normalized Route Zone (`shipments.route_zone`) | Rule ID | `DELIVERED` / `PARTIAL_DELIVERED` Delivery Fee | `RETURNED` Return Fee | Other Fees | Behavior Notes |
| --- | --- | ---: | ---: | ---: | --- |
| `DHAKA_METRO` / `INSIDE_DHAKA` | `SYNTH_V1_DHAKA_METRO` | `6000` poisha (`60.00 BDT`) | `3000` poisha (`30.00 BDT`) | `0` poisha (`0.00 BDT`) | Standard synthetic metro rate |
| `DHAKA_SUBURB` | `SYNTH_V1_DHAKA_SUBURB` | `8000` poisha (`80.00 BDT`) | `4000` poisha (`40.00 BDT`) | `0` poisha (`0.00 BDT`) | Standard synthetic suburb rate |
| `OUTSIDE_DHAKA` | `SYNTH_V1_OUTSIDE_DHAKA` | `12000` poisha (`120.00 BDT`) | `6000` poisha (`60.00 BDT`) | `0` poisha (`0.00 BDT`) | Standard synthetic outside-Dhaka rate |
| `SYNTHETIC_ZERO_FEE` | `SYNTH_V1_EXPLICIT_ZERO` | `0` poisha (`0.00 BDT`) | `0` poisha (`0.00 BDT`) | `0` poisha (`0.00 BDT`) | Tests explicit `0` fee distinct from `null` |
| `SYNTHETIC_MISSING_RULE` | `SYNTH_V1_MISSING_RULE` | `null` (Unavailable) | `null` (Unavailable) | `null` | Intentionally triggers `EXPECTED_AMOUNT_UNAVAILABLE` |
| Unspecified / Default Flat | `SYNTH_V1_DEFAULT_FLAT` | `8000` poisha (`80.00 BDT`) | `6000` poisha (`60.00 BDT`) | `null` | Explicit fallback when `route_zone` is blank; `otherFees = null` (not coerced) |

---

## 4. Shipment Lifecycle & Evidence Rules

1. **Merchant vs Courier Status Verification:**
   - If the matched merchant shipment's status (`shipments.status`) differs from the courier-reported status (`import_source_rows.reported_status`), the provider returns `REVIEW_REQUIRED` (`MERCHANT_COURIER_STATUS_MISMATCH`) instead of silently calculating an expected payout.
2. **`DELIVERED`:**
   - Expected COD = `orders.expected_cod_poisha` (from merchant order record).
   - Expected Delivery Fee = zone delivery fee; Expected Return Fee = `0n`.
3. **`PARTIAL_DELIVERED`:**
   - Strictly requires independent merchant-recorded evidence: `merchantDataSource === "MANUAL"` **and** non-null `shipments.cod_collected_poisha >= 0n`.
   - If missing or sourced from an unverified/courier source, returns `EXPECTED_AMOUNT_UNAVAILABLE` (`MISSING_INDEPENDENT_PARTIAL_COD_EVIDENCE`). Courier CSV `gross_cod_poisha` is **never** substituted.
4. **`RETURNED`:**
   - Expected COD = `0n`.
   - Expected Delivery Fee = `0n`; Expected Return Fee = zone return fee (producing an expected negative net, e.g., `-3000` poisha / `-30.00 BDT`).
5. **`DISPATCHED` / `CANCELLED` / Unmatched:**
   - Unmatched rows (`matchedShipmentId === null`) return `EXPECTED_AMOUNT_UNAVAILABLE` (`UNMATCHED_SHIPMENT`).
   - Non-settleable statuses return `REVIEW_REQUIRED` (`NON_SETTLEABLE_STATUS`).

---

## 5. Reproduction of Existing ClearCOD Synthetic Demo Example

Using `SYNTHETIC_FEE_RULES_V1` v1.0.0:
- Shipment 1 (`DELIVERED`, `DHAKA_SUBURB`, Order COD `180000` poisha): expected `180000 - 8000 = 172000`; courier reported `170000` (`100.00 BDT` fee) -> variance **`+2000` poisha (`+20.00 BDT`)** (`POSITIVE_VARIANCE`).
- Shipment 2 (`DELIVERED`, `DHAKA_METRO`, Order COD `120000` poisha): expected `120000 - 6000 = 114000`; courier reported `114000` -> variance **`0` poisha** (`MATCHED_AMOUNT`).
- Shipment 3 (`RETURNED`, `DHAKA_METRO`, Order COD `90000` poisha): expected `0 - 3000 = -3000`; courier reported `-3000` -> variance **`0` poisha** (`MATCHED_AMOUNT`).
- **Complete Import Totals:** Expected Net = **`283000` poisha (`2830.00 BDT`)**, Courier Reported Net = **`281000` poisha (`2810.00 BDT`)**, Signed Variance = **`+2000` poisha (`+20.00 BDT`)**.
