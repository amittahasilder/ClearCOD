# ClearCOD Courier Integration Readiness Report & Prioritization (Step 13A)

- **Date:** 2026-12-03
- **Git Baseline:** `2b79559` (18 public tables, 5 auth tables, 28 migrations, 13 permanent DB roles, 57 unit tests, 165 live integration tests, live Upstash & Resend dev verified, 13/13 isolated Neon PITR recovery drill PASS).
- **Readiness Verdict:** **ARCHITECTURE READY — REAL COURIER ADAPTER VALIDATION BLOCKED ON AUTHORIZED ANONYMIZED MERCHANT EVIDENCE**

---

## 1. Recommended First Courier Integration

### Primary Recommendation (CSV-First Reconciliation MVP): **Steadfast Courier**
- **Evidence Supporting Steadfast First:**
  1. **Simplest Operational Integration Path:** Publicly documented V1 REST API (`https://portal.packzy.com/api/v1`) with straightforward `Api-Key` + `Secret-Key` headers, consignment/invoice status lookup (`/status_by_cid`, `/status_by_invoice`), and real-time balance check (`/get_balance`).
  2. **Direct Portal CSV Exports:** Merchant Portal (`portal.packzy.com`) explicitly provides downloadable spreadsheet/CSV month-end COD & delivery reports designed for merchant reconciliation, matching ClearCOD's CSV-first reconciliation architecture.
  3. **High SME Merchant Adoption in Bangladesh:** Widely used by small-to-medium Bangladesh e-commerce/f-commerce merchants where COD settlement discrepancies are most acute.

### Strong Second Priority (API + Sandbox Maturity): **Pathao Courier**
- **Evidence Supporting Pathao Second:**
  1. **Official Sandbox & Webhooks:** Provides a dedicated sandbox (`https://courier-api-sandbox.pathao.com`), OAuth2 token flow, programmatic `/aladdin/api/v1/price-calculation`, and push webhooks for status transitions.
  2. **Higher Integration Overhead:** Requires OAuth2 token lifecycle management, `cities -> zones -> areas` location mapping, and `store_id` management.

### Third & Fourth Priorities: **REDX** (#3, OpenAPI sandbox + tracking, dashboard-only statements) and **Paperfly** (#4, portal-gated PDF API docs + Basic Auth + `paperflykey`).

> **Important Condition:** If the project owner already has authorized, anonymized merchant settlement statements and a contractual fee schedule for **Pathao** (or **REDX** / **Paperfly**) before **Steadfast**, prioritize whichever courier has **complete, real, anonymized merchant evidence available first**. Never build a speculative adapter without real evidence.

---

## 2. Exact Missing Documents Required From Project Owner to Start Step 13B

Before implementing the first real courier adapter (Step 13B), please provide (anonymized per [`docs/REAL_COURIER_EVIDENCE_CHECKLIST.md`](./REAL_COURIER_EVIDENCE_CHECKLIST.md)):
1. One verbatim-header anonymized **COD settlement statement export** (`.csv` or `.xlsx`) from the chosen first courier.
2. One verbatim-header anonymized **shipment export** matching those consignments.
3. The merchant's **agreed contractual fee schedule** (zone/weight delivery rates, COD %, return fee rule, partial-delivery rule, VAT/tax rule).
4. Sample anonymized rows covering `DELIVERED`, `RETURNED`, `PARTIAL_DELIVERED`, and any `ADJUSTMENT` / deduction.
5. Sample anonymized **payout / bank / MFS reference** format linking a courier statement to a merchant receipt.
