# ClearCOD — Courier Source Validation & Sample Collection Guide (Step 08A)

**Status:** **NO REAL COURIER ADAPTER IS VALIDATED YET.**  
As of Step 08A, ClearCOD has **zero verified real courier settlement CSVs** and **zero verified merchant-specific fee schedules**. No compatibility is claimed with Pathao, Steadfast, RedX, Paperfly, or any other courier.

---

## 1. Confirmed Facts vs. Unverified Assumptions

| Topic | Confirmed Fact (Verified in Repo/DB) | Unverified / Requires Real Courier Evidence |
| --- | --- | --- |
| **Currency & Precision** | BDT (`1 BDT = 100 poisha`), PostgreSQL `BIGINT` (`0000`–`0016`) | Whether real courier CSVs round sub-poisha percentages, include thousand separators, or embed currency symbols |
| **ClearCOD Schema** | 13 `public.*` tables (`import_records`, `couriers`, `orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, `receipt_allocations`) | Exact CSV column headers, status vocabulary, and statement batch ID format of each courier |
| **Single-Shipment MVP** | `shipments_org_order_single_uidx` enforces 1 shipment per order | Whether real couriers emit retry/reshipment rows under the same or different consignment IDs |
| **Fee Schedules** | Zero hardcoded courier fees or rate cards in codebase | Contractual per-merchant delivery, weight, COD %, and return fee schedules |
| **Payment Separation** | `DELIVERED` status != settlement statement != bank receipt | Whether courier CSV represents a point-in-time snapshot, cumulative ledger, or immutable payout batch |

---

## 2. Real Courier Adapter Validation Registry

| Courier | Adapter ID | Validation Status | Blocker |
| --- | --- | :---: | --- |
| **Pathao Courier** | `PATHAO_SETTLEMENT` | **NOT VALIDATED** | No authorized anonymized CSV sample or fee schedule supplied |
| **Steadfast Courier** | `STEADFAST_SETTLEMENT` | **NOT VALIDATED** | No authorized anonymized CSV sample or fee schedule supplied |
| **RedX** | `REDX_SETTLEMENT` | **NOT VALIDATED** | No authorized anonymized CSV sample or fee schedule supplied |
| **Paperfly** | `PAPERFLY_SETTLEMENT` | **NOT VALIDATED** | No authorized anonymized CSV sample or fee schedule supplied |
| **Synthetic Test Fixture** | `SYNTHETIC_TEST_V1` | `SYNTHETIC_TEST_ONLY` | Development & automated test harness ONLY — forbidden in production |

---

## 3. Mandatory 14-Point Evidence Checklist (Required Before Building ANY Real Courier Adapter)

An adapter for any real courier may ONLY be implemented after the project owner supplies documented, authorized evidence for all 14 items below:

1. **Exact CSV Headers & Anonymized Representative Rows:** Unmodified header row plus representative rows covering delivered, partial-delivered, returned, and adjusted parcels (with real customer PII scrubbed).
2. **Courier & Merchant-Account Identifier Semantics:** How the courier identifies the merchant store/account inside the export (or in the filename/header metadata) when a business runs multiple stores.
3. **Consignment Reference Format:** Exact character set, length, prefixes, and whether leading zeros exist (e.g. `00012345`) or Excel stripping has ever occurred.
4. **Settlement Statement / Batch Identifier:** Whether each file carries an explicit invoice/batch ID column, or only a payout date/reference.
5. **Delivery, Return & Partial-Delivery Status Meanings:** Complete exhaustive list of status strings exported by the courier and their exact financial effect on COD and charges.
6. **Gross COD Amount:** Exact column name, sign convention, and whether zero COD on returned items is exported as `0`, `0.00`, or blank.
7. **Delivery & Return Fees:** Separate columns vs combined charge column, sign convention (positive fee vs negative deduction), and COD percentage fee treatment.
8. **Other Fees & Adjustments:** Weight surcharge, packaging fee, damage credit, penalty, or manual adjustment columns and their sign conventions.
9. **Net Settlement Amount:** Whether an itemized line-level net payout column exists, a batch-level footer total exists, or both — and whether net can be negative.
10. **Settlement Dates & Reporting Period:** Exact date format (e.g. `YYYY-MM-DD`, `DD/MM/YYYY`, timestamps with timezone `Asia/Dhaka`) and meaning of dispatch date vs delivery date vs settlement date.
11. **Currency & Rounding Rules:** Confirmation of BDT-only values, decimal places (`0` vs `2` vs `>2`), thousand separators, and rounding policy for percentage COD fees.
12. **Agreed Merchant-Specific Fee Schedule:** Written/documented merchant rate card (e.g. inside-Dhaka delivery, outside-Dhaka, return fee, COD % fee) so ClearCOD can compute **independent** expected net settlement without copying courier-claimed fees.
13. **Statement Semantics (Snapshot vs Cumulative vs Event):** Whether re-downloading a date range emits cumulative totals, mutable status snapshots, or immutable per-payout financial events.
14. **Corrections, Duplicates, Overlaps & Partial Settlements:** Exact example of how the courier represents a corrected invoice, a parcel spanning two overlapping date-range exports, a duplicate row, or a partial payout holdback.

---

## 4. Anonymized Courier Sample Collection Guide (For the Project Owner)

To safely collect a real courier CSV sample for ClearCOD without exposing customer PII or business secrets:

1. **Export Directly from the Courier Portal (Do NOT Open & Re-Save in Excel First!):**
   - Opening a CSV in Excel and saving it corrupts leading zeros (`00012345` -> `12345`), rewrites dates into locale-ambiguous formats (`01/02/2026`), and alters UTF-8 encoding.
   - Keep the raw downloaded `.csv` copy and edit ONLY a copy using a plain-text editor (VS Code / Notepad++).
2. **Scrub All Customer Personal Data Before Sharing:**
   - Replace customer names with `Customer A`, `Customer B`, etc.
   - Replace phone numbers with `+8801700000001`, `+8801700000002`, etc.
   - Replace street addresses with `Dhaka Zone 1`, `Chattogram Zone 2`, etc.
   - Replace bank account numbers or merchant secrets with `MERCHANT-REF-DEMO-1`.
3. **Preserve All Structural & Financial Signals Untouched:**
   - Keep the **exact original header row** character-for-character (including spaces, capitalization, and punctuation).
   - Keep at least **5–10 representative rows** showing: (a) full delivery, (b) partial delivery, (c) return with return charge / negative net, (d) an adjustment or extra fee if present, and (e) any footer/summary row if the courier exports one.
   - Keep real-shaped consignment IDs (anonymizing only the last 4 digits while keeping exact prefix/length/leading zeros) and real-shaped date & monetary formats.
4. **Record Context Notes Alongside the Sample:**
   - Note which courier portal menu generated the file, what date range was selected, and your merchant's contracted delivery/return/COD % fee terms.
5. **Never Commit Raw Merchant Samples with Real Data to Git:**
   - Store verified anonymized fixtures strictly as synthetic/scrubbed test fixtures with zero real customer PII.
