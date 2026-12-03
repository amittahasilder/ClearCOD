# ClearCOD Bangladesh Courier API & Portal Research (Step 13A)

- **Research Access Date:** 2026-12-03
- **Scope:** Pathao Courier, Steadfast Courier, REDX, and Paperfly (Bangladesh COD logistics providers).
- **Discipline Rule:** Only facts corroborated by official courier domains or publicly verifiable developer documentation are marked `VERIFIED` or `PARTIALLY VERIFIED (Public Summary)`. Exact CSV column headers, merchant-specific contractual fee slabs, payout statement schemas, and undocumented status codes are strictly marked **`UNVERIFIED`** until authorized, anonymized merchant evidence is provided.

---

## 1. Pathao Courier
- **Official Portal:** `https://merchant.pathao.com/` (Developer API docs gated behind authenticated Merchant Panel login).
- **Sandbox Base URL (Reported):** `https://courier-api-sandbox.pathao.com`.
- **Authentication:** OAuth2 password-grant token exchange (`POST /aladdin/api/v1/issue-token` using `client_id`, `client_secret`, `username`, `password`, returning Bearer `access_token`).
- **Known Operational Endpoints:**
  - Location lookup: `/aladdin/api/v1/cities`, `/zones`, `/area-list`.
  - Price calculation: `POST /aladdin/api/v1/price-calculation` (`store_id`, `delivery_type`, `item_type`, `weight`, `recipient_city`, `recipient_zone`, `amount_to_collect`).
  - Order creation & tracking: `POST /aladdin/api/v1/orders`, `GET /aladdin/api/v1/orders/{consignment_id}`, plus configurable Merchant Panel Webhooks.
- **Publicly Cited Fee Context (Non-Contractual):** Commonly cited 1% COD fee + weight/zone delivery slabs; **exact merchant-specific contractual rates, return fees, partial delivery fees, and VAT rules are `UNVERIFIED`**.
- **COD Settlement Statement / CSV Export Schema:** **`UNVERIFIED`** (requires authenticated Merchant Panel export sample).

---

## 2. Steadfast Courier
- **Official Merchant Portal:** `https://portal.packzy.com` / `portal.steadfast.com.bd` (`steadfast.com.bd`).
- **API Base URL (V1):** `https://portal.packzy.com/api/v1`.
- **Authentication:** Header-based `Api-Key` and `Secret-Key` (issued inside authenticated Merchant Portal).
- **Known Operational Endpoints:**
  - Order creation: `POST /create_order`, `POST /create_bulk_order` (up to 500 orders).
  - Status lookup: `GET /status_by_cid/{cid}`, `GET /status_by_invoice/{invoice}`.
  - Real-time balance: `GET /get_balance`.
- **Portal Reporting & Settlement Workflow:** Merchant Portal provides downloadable spreadsheet/CSV month-end reports covering deliveries, returns, and COD payouts, plus dashboard payout requests settled to Bank or MFS (bKash/Nagad).
- **Unverified Details:** Exact CSV/Excel column names, exact status enum strings in exports, exact delivery/COD/return/partial-delivery fee slabs, and payout reference format are **`UNVERIFIED`**.

---

## 3. REDX
- **Official Environments:**
  - Sandbox: `https://sandbox.redx.com.bd/v1.0.0-beta`
  - Production: `https://openapi.redx.com.bd/v1.0.0-beta`
- **Authentication:** Header `API-ACCESS-TOKEN: Bearer <jwt_token>` from Merchant Dashboard -> Developer API.
- **Known Operational Endpoints:**
  - Parcel tracking: `GET /v1.0.0-beta/parcel/track/{tracking_id}` (returns bilingual `message_en` / `message_bn` + UTC timestamps).
  - Parcel creation & stores: `POST /v1.0.0-beta/parcel`, `GET /v1.0.0-beta/pickup-stores` (requires `pickup_store_id`, distinct from primary shop ID).
- **Settlement & Fee Context:** OpenAPI focuses on parcel booking/tracking; detailed COD settlement statements are downloaded from the **REDX Merchant Dashboard**. Publicly cited 1%–2% COD fee and zone/weight delivery & return charges vary by merchant tier.
- **Unverified Details:** Exact downloadable statement CSV/Excel headers, exact financial ledger API availability, partial delivery fee rules, and contractual rate tables are **`UNVERIFIED`**.

---

## 4. Paperfly
- **Official System:** Paperfly WINGS Merchant Panel (`paperfly.com.bd`).
- **Authentication:** HTTP Basic Auth (Merchant Panel username + password) plus custom header `paperflykey: Paperfly_...` (official PDF API docs gated inside Merchant Panel -> Developer Guide -> API Docs).
- **Known Operational Actions:** Order creation (`merOrderRef`, `packagePrice`, `max_weight`), tracking, and cancellation.
- **Publicly Cited Fee & Settlement Context (`paperfly.com.bd`):**
  - COD fee: typically `0%–0.5%` inside metro (contract-dependent) and `1%` suburbs/other districts.
  - Return charges: standard forward delivery charge typically applies after return/refusal; exchange & partial deliveries commonly add `+50%` of normal delivery charge.
  - Payout cycle: frequent payout cycles (e.g., 5-day weekly / 24–48h post-delivery); formula `Net Payout = COD Collected - (Delivery + COD Commission + Return/Other Fees)`.
- **Unverified Details:** Exact Billing/Statement export file format & column headers, exact API endpoint URLs/response schemas (gated PDF), and merchant-specific contractual slabs are **`UNVERIFIED`**.

---

## 5. Key Cross-Courier Finding
Across **all four** Bangladesh couriers, public/sandbox APIs cover **parcel booking and tracking**, whereas **line-by-line COD settlement statements and contractual fee schedules** live behind authenticated Merchant Dashboards and vary per merchant contract. Therefore, **no courier adapter can be validated from public web docs alone**.
