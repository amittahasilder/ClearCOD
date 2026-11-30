# ClearCOD — Canonical CSV Import Data Model (Step 08A)

**Source of Truth:** `src/lib/csv/canonical-model.ts`, `src/lib/csv/parser.ts`, `src/server/db/poisha.ts`

---

## 1. Five-Layer Financial Separation Principle

ClearCOD's canonical settlement import model enforces strict separation across five distinct domains so discrepancies can never be hidden:

1. **Merchant Order & Shipment Records (`public.orders`, `public.shipments`):** Merchant's authoritative expected customer COD (`orders.expected_cod_poisha`) and manually recorded dispatch/delivery events (`data_source = 'MANUAL'`).
2. **Independent Merchant Expected Settlement (`CanonicalMerchantExpectedAmounts`):** Derived strictly from merchant order COD and an agreed merchant-specific fee schedule (`feeScheduleStatus: "MERCHANT_AGREED"`). When no fee schedule is configured, `merchantExpected` stays `null` — **courier-reported fees are NEVER copied into expected fees**.
3. **Courier-Reported Settlement Figures (`CanonicalCourierReportedAmounts`):** What the courier claims in its statement (`grossCodPoisha`, `deliveryFeePoisha`, `returnFeePoisha`, `otherFeePoisha`, signed `adjustmentPoisha`, signed `netSettlementPoisha`). Negative net settlements (e.g. `-6000n` = `-60.00 BDT` on a returned parcel) are supported natively and are **never** treated as merchant cash receipts.
4. **Merchant-Confirmed Payment Receipts (`public.receipts`, `public.receipt_allocations`):** Actual verified bank/MFS deposits allocated to settlement batches. Importing a CSV with `DELIVERED` rows NEVER creates or confirms a payment receipt.
5. **Source Row & File Provenance (`CanonicalRowProvenance`):** Original filename, raw file `fileSha256`, `adapterId`, `adapterVersion`, 1-based physical `rowNumber`, `statementRef`, `normalizationNotes[]`, and verbatim untrusted `rawFields`.

---

## 2. Canonical Field Reference

| Field | Type | Financial & Normalization Rules |
| --- | --- | --- |
| `consignmentRef` | `string \| null` | Preserved verbatim as string — retains leading zeros (`"00012345"`). Trimmed only; never parsed as number. |
| `merchantAccountRef` | `string \| null` | Optional store/merchant identifier for multi-store scoping verification. |
| `statementRef` | `string \| null` | Courier settlement statement / batch identifier (1–80 chars). |
| `reportedStatus` | `CanonicalShipmentStatus \| null` | Strictly mapped to `DISPATCHED`, `DELIVERED`, `PARTIAL_DELIVERED`, `RETURNED`, `CANCELLED`. Unknown values produce `UNKNOWN_SHIPMENT_STATUS` (`INVALID`). |
| `statusDate` / `settlementDate` / `periodStart` / `periodEnd` | `string \| null` | Strict unambiguous ISO `YYYY-MM-DD`. Ambiguous `DD/MM/YYYY` or `MM/DD/YYYY` rejected (`AMBIGUOUS_DATE`). Impossible dates rejected (`INVALID_DATE`). |
| `currencyCode` | `"BDT"` | Only `BDT` accepted; foreign currencies rejected (`UNSUPPORTED_CURRENCY`). |
| `courierReported.grossCodPoisha` | `bigint \| null` | Non-negative exact integer poisha (`BIGINT`). Supports `> Number.MAX_SAFE_INTEGER`. |
| `courierReported.deliveryFeePoisha` | `bigint \| null` | Non-negative exact integer poisha. Never copied to expected fees. |
| `courierReported.returnFeePoisha` | `bigint \| null` | Non-negative exact integer poisha. Never copied to expected fees. |
| `courierReported.otherFeePoisha` | `bigint \| null` | Optional non-negative exact integer poisha. **Blank -> `null` (missing), `"0.00"` -> `0n` (explicit zero).** |
| `courierReported.adjustmentPoisha` | `bigint \| null` | Optional **signed** exact integer poisha (`+` credit to merchant, `-` deduction). Blank -> `null`. |
| `courierReported.netSettlementPoisha` | `bigint \| null` | Required **signed** exact integer poisha; negative net settlements allowed and preserved verbatim. |
| `merchantExpected` | `CanonicalMerchantExpectedAmounts \| null` | Always `null` during courier CSV normalization so courier fees can never mask expected-vs-reported variances. |
| `businessEventKey` | `string \| null` | Deterministic SHA-256 of `(statementRef \| consignmentRef \| reportedStatus \| settlementDate)` for cross-file business deduplication. |
| `previewFingerprint` | `string` | Deterministic 64-char SHA-256 digest of the entire normalized preview for future commit freshness verification. |

---

## 3. Missing Values vs. Explicit Zero Policy

- Blank or whitespace-only optional monetary cells (`""`, `"   "`) ALWAYS normalize to `null` (`kind: "MISSING"`) with an explicit entry in `provenance.normalizationNotes`.
- Explicit `"0"` or `"0.00"` ALWAYS normalizes to `0n` (`kind: "VALUE"`).
- Required monetary fields left blank fail validation with `MISSING_REQUIRED_AMOUNT` (`INVALID`) — they are never silently replaced with `0n`.
- Arithmetic self-consistency (`grossCod - deliveryFee - returnFee - otherFee + adjustment === netSettlement`) is checked strictly as a discrepancy detector (`COURIER_NET_ARITHMETIC_MISMATCH` -> `CONFLICTING_SOURCE_DATA`), never mutating or overwriting the courier's reported net figure.
