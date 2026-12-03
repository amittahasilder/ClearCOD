# ClearCOD Real Courier Integration Architecture & Canonical Model Review (Step 13A)

## 1. Current ClearCOD Canonical Import Architecture (Verified in Codebase)

ClearCOD's existing import and reconciliation pipeline (`src/lib/csv/canonical-model.ts`, `src/lib/csv/adapters/registry.ts`, `src/lib/reconciliation/engine/synthetic-fee-rules.ts`) enforces strict financial & security boundaries:
- **Exact Integer `BIGINT` Poisha Arithmetic:** `1 BDT = 100 poisha`; `null` explicitly distinguishes missing values from `0n` explicit zero.
- **Strict Separation of Truth:**
  1. Merchant-owned `orders` / `shipments` (source of truth for expected COD).
  2. Independent expected settlement calculation (NEVER copied from courier-reported fees).
  3. Courier-reported amounts (`grossCodPoisha`, `deliveryFeePoisha`, `returnFeePoisha`, `otherFeePoisha`, signed `adjustmentPoisha`, signed `netSettlementPoisha`).
  4. Merchant-confirmed bank/MFS `receipts` (never inferred from CSV delivery status).
  5. Raw row provenance (`rawFields`, `fileSha256`, `adapterId`, `adapterVersion`, `businessEventKey`).
- **Fail-Closed Adapter Registry:** `PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, and `PAPERFLY_SETTLEMENT` are explicitly registered in `UNVALIDATED_COURIER_ADAPTERS` and fail closed with `ADAPTER_NOT_VALIDATED`.

---

## 2. Canonical Data Model vs Real Courier Requirements (Gap Analysis)

*No speculative database migrations are created in Step 13A. Gaps below will be formally finalized only after receiving real anonymized merchant evidence.*

| Domain Area | Current ClearCOD Support | Verified / Observed Real-Courier Requirement | Gap & Planned Future Design (Step 13B+) |
| :--- | :--- | :--- | :--- |
| **Consignment & Tracking IDs** | `consignmentRef: string` (preserves leading zeros) + `shipments.consignment_id` | All 4 couriers use alphanumeric or numeric consignment/tracking IDs + merchant invoice ref | **Aligned** — support secondary lookup by merchant `order_number` / `invoice` when consignment ID is absent |
| **Merchant Account / Store Scope** | `merchantAccountRef: string \| null` on `CanonicalSettlementRow` | Pathao (`store_id`) and REDX (`pickup_store_id`) separate multiple pickup stores per merchant | **Minor Gap** — future `courier_accounts` / store-mapping metadata if one org operates multiple stores |
| **Percentage COD Fee & Weight/Zone Slabs** | `CanonicalCourierReportedAmounts` has `deliveryFee`, `returnFee`, `otherFee`, `adjustment`, `net`; synthetic rules use flat zone rates only | Pathao, REDX, and Paperfly charge `%` COD fee (`0%–2%` depending on zone/contract) + weight-based delivery slabs + express vs normal delivery type | **Confirmed Schema Gap** — future versioned `merchant_courier_fee_schedules` (weight slabs in grams, zone codes, COD fee in basis points, return/partial-delivery multipliers, effective dates) + optional `weight_grams` & `delivery_zone` on `shipments` + explicit `codFeePoisha` breakdown |
| **VAT / Tax Components** | Folded into `otherFeePoisha` | `UNVERIFIED` whether couriers itemize VAT separately on settlement CSVs | **Pending Evidence** — confirm from real statement before adding dedicated `taxPoisha` column |
| **Excel (`.xlsx`) Export Support** | `src/lib/csv/parser.ts` strictly enforces UTF-8 `.csv` and rejects binary/archive files | Some Bangladesh courier portals export `.xlsx` alongside or instead of `.csv` | **Potential Gap** — confirm export format from real merchant evidence before adding hardened `.xlsx` parser |
| **Status Mapping** | `DISPATCHED`, `DELIVERED`, `PARTIAL_DELIVERED`, `RETURNED`, `CANCELLED` | Couriers use varied labels (e.g., `Delivered`, `Partial Delivery`, `Return`, `Exchange`, bilingual tracking logs) | **Adapter-Level Mapping** — strict explicit allowlist per courier adapter; unknown statuses fail closed to manual review |
| **Partial Delivery & Return Handling** | Requires independent merchant `MANUAL` partial-delivery COD evidence | Paperfly adds +50% delivery fee on exchange/partial; other couriers `UNVERIFIED` | **Strong Foundation** — preserve merchant-evidence requirement; parameterize partial/return fee formula in contractual fee schedule |
| **Statement Grouping & Duplicate/Overlap Detection** | `statementRef` + deterministic `businessEventKey` + file `fileSha256` | Multi-week/overlapping portal exports are common | **Aligned** — validate exact natural key fields against real statement rows |
| **Date & Currency Semantics** | `currencyCode: "BDT"`, ISO date normalization | Bangladesh courier exports may use `DD/MM/YYYY` or `Asia/Dhaka` local timestamps | **Adapter-Level Normalization** — explicit per-adapter date format parser (never ambiguous `Date.parse`) |

---

## 3. Financial Security Invariants (Non-Negotiable)
1. Real contractual fee calculation MUST ALWAYS remain independent of courier-reported net amounts.
2. All money storage remains exact `BIGINT` poisha with `FORCE RLS`, `SECURITY DEFINER` gateways, and immutable `audit_logs`.
3. `SYNTHETIC_TEST` and `LEGACY_UNCLASSIFIED` records MUST NEVER be relabeled as verified real financial data.
4. Production fail-closed guards (`SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`, `LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION`) remain strictly active until Step 13B/13C validation and sign-off are complete.
