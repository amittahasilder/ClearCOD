# ClearCOD Courier Source Validation Matrix (Step 13A)

- **Access Date:** 2026-12-03
- **Legend:**
  - `VERIFIED (Public Docs)` — Directly corroborated in official/public developer docs.
  - `PARTIAL (Portal-Gated)` — Feature confirmed on official site, but exact schema/spec requires authenticated merchant account.
  - `UNVERIFIED` — Exact format, headers, or contractual rules NOT publicly verifiable; requires authorized anonymized merchant evidence.

| Capability / Source Dimension | Pathao Courier | Steadfast Courier | REDX | Paperfly |
| :--- | :--- | :--- | :--- | :--- |
| **Merchant API Available** | `VERIFIED` (OAuth2 `/aladdin/api/v1/*`) | `VERIFIED` (V1 REST `portal.packzy.com/api/v1`) | `VERIFIED` (OpenAPI `v1.0.0-beta`) | `PARTIAL (Portal-Gated)` (WINGS Basic Auth + `paperflykey`) |
| **Sandbox Environment** | `VERIFIED` (`courier-api-sandbox.pathao.com`) | `UNVERIFIED` | `VERIFIED` (`sandbox.redx.com.bd/v1.0.0-beta`) | `UNVERIFIED` |
| **Shipment Tracking API / Webhooks** | `VERIFIED` (REST + Webhooks) | `VERIFIED` (`/status_by_cid`, `/status_by_invoice`) | `VERIFIED` (`/parcel/track/{tracking_id}`) | `PARTIAL (Portal-Gated)` |
| **Balance / Settlement API Endpoint** | `UNVERIFIED` | `PARTIAL` (`GET /get_balance` only; no line-item ledger API verified) | `UNVERIFIED` | `UNVERIFIED` |
| **COD Settlement Statement CSV/Excel Export** | `PARTIAL (Portal-Gated)` — exact columns **`UNVERIFIED`** | `PARTIAL (Portal-Gated)` — exact columns **`UNVERIFIED`** | `PARTIAL (Portal-Gated)` — exact columns **`UNVERIFIED`** | `PARTIAL (Portal-Gated)` — exact columns **`UNVERIFIED`** |
| **Delivery & Return Status Enum Definitions** | `PARTIAL` — exact export strings **`UNVERIFIED`** | `UNVERIFIED` | `PARTIAL` (tracking messages bilingual; export enums **`UNVERIFIED`**) | `UNVERIFIED` |
| **Partial Delivery Rules & Surcharges** | `UNVERIFIED` | `UNVERIFIED` | `UNVERIFIED` | `PARTIAL` (+50% delivery charge cited publicly; contract rules **`UNVERIFIED`**) |
| **Delivery / Weight / Zone Fee Schedule** | `PARTIAL` (`/price-calculation` exists; contractual slabs **`UNVERIFIED`**) | `UNVERIFIED` | `UNVERIFIED` | `PARTIAL` (zone/weight slabs cited; exact rates **`UNVERIFIED`**) |
| **COD Collection Fee (%)** | `PARTIAL` (~1% cited; contract rate **`UNVERIFIED`**) | `UNVERIFIED` | `PARTIAL` (1%–2% cited; contract rate **`UNVERIFIED`**) | `PARTIAL` (0–0.5% metro, 1% outside cited; contract rate **`UNVERIFIED`**) |
| **Settlement Cycle & Payout Reference Format** | `UNVERIFIED` | `PARTIAL` (on-demand payout request to Bank/MFS; ref format **`UNVERIFIED`**) | `PARTIAL` (weekly/bi-weekly cited; ref format **`UNVERIFIED`**) | `PARTIAL` (24–48h / 5-day cycle cited; ref format **`UNVERIFIED`**) |
| **Merchant Account / Store Identifier** | `VERIFIED` (`store_id`) | `UNVERIFIED` | `VERIFIED` (`pickup_store_id`) | `UNVERIFIED` |
| **ClearCOD Adapter Validation Status** | **`NOT_VALIDATED`** (`PATHAO_SETTLEMENT`) | **`NOT_VALIDATED`** (`STEADFAST_SETTLEMENT`) | **`NOT_VALIDATED`** (`REDX_SETTLEMENT`) | **`NOT_VALIDATED`** (`PAPERFLY_SETTLEMENT`) |
