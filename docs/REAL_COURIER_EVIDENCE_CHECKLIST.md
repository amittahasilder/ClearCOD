# ClearCOD Authorized Merchant Source Evidence Checklist (Step 13A)

Before ClearCOD validates **any** real Bangladesh courier adapter or enables real financial reconciliation, the project owner must supply an **authorized, anonymized merchant evidence pack** for the target courier.

---

## 1. Mandatory Evidence Pack Items (Per Courier)

- [ ] **1. Raw Shipment Export (`.csv` or `.xlsx`):** Verbatim header row + at least 10 representative rows exported directly from the courier's Merchant Panel (preserving original column order, date format, number format, and status strings).
- [ ] **2. Raw COD Settlement / Payout Statement (`.csv` or `.xlsx`):** Verbatim header row + line-item rows from an actual settled payout batch, showing gross COD collected, delivery charge, COD fee, return charge, any other fees/VAT, adjustments, and courier-reported net payout.
- [ ] **3. Representative Edge-Case Rows (Anonymized):**
  - [ ] At least 2 `DELIVERED` rows (inside Dhaka + outside Dhaka, different weights if applicable).
  - [ ] At least 1 `RETURNED` row (showing return charge and `0` COD collected / negative net).
  - [ ] At least 1 `PARTIAL_DELIVERED` or `EXCHANGE` row (showing partial COD collected + any partial/return surcharge).
  - [ ] At least 1 adjustment / deduction / penalty / credit row (if applicable).
- [ ] **4. Applicable Merchant-Specific Contractual Fee Schedule:** Written rate card or screenshot/table of the merchant's agreed delivery slabs (by zone & weight), COD percentage, return fee rule, partial-delivery surcharge, and VAT/tax treatment (required so ClearCOD calculates expected net **independently** of courier-reported fees).
- [ ] **5. Payout / Bank / MFS Reference Format Sample:** Anonymized example of how the courier's settlement batch ID / invoice reference links to the merchant's bank/bKash/Nagad payout reference (e.g., `INV-2026-XXXX`, bank narration format).

---

## 2. Mandatory Anonymization Rules (BEFORE Sharing or Importing)

**NEVER** paste, upload, or share real customer PII or credentials in chat, Git, or development fixtures:

| Field Category | Required Action Before Sharing |
| :--- | :--- |
| Customer full name | Replace with synthetic placeholder (`Customer A`, `Customer B`) |
| Customer phone / mobile number | Replace with synthetic invalid number (`01700000001`) |
| Customer street address | Replace with zone/city only (`Dhaka Metro`, `Chattogram`) — strip house/road/flat |
| Merchant login password, OTP, API keys, OAuth secrets | **NEVER SHARE** — strictly prohibited |
| Bank account number, routing number, bKash/Nagad wallet number | **NEVER SHARE** — replace with masked placeholder (`BANK-XXXX`) |
| Real order/consignment IDs (optional) | May keep format while scrambling digits (e.g., `CN-00012345` -> preserve leading zeros and prefix length!) |

**What MUST be preserved verbatim:** Exact column headers, exact status strings, exact date/time formats, exact decimal/currency formatting, exact fee breakdown columns, and exact signed-value conventions (e.g., `-60` vs `60` in fee/net columns).
