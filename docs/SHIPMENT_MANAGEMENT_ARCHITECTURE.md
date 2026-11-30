# ClearCOD — Shipment Management Architecture (Step 07D)

**Milestone:** Step 07D — Secure Courier & Shipment Management System  
**Target Database Branch:** `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Neon PostgreSQL 18.7, `TLSv1.3 verify-full`)  
**Migrations Applied:** `0015_courier_and_shipment_management_fields.sql`, `0016_logistics_write_gateway_security.sql` (17 total applied migrations `0000`–`0016`)  
**Primary Files:**
- Schema & Migrations: `src/server/db/schema.ts`, `drizzle/migrations/0015_courier_and_shipment_management_fields.sql`, `drizzle/migrations/0016_logistics_write_gateway_security.sql`
- Role & Grants: `drizzle/security/logistics_role_and_grants.template.sql`, `scripts/db-provision-logistics-role.ts`
- Validation & Service: `src/lib/logistics/validation.ts`, `src/server/services/shipments.ts`
- REST APIs: `src/app/api/shipments/route.ts`, `src/app/api/shipments/[id]/route.ts`, `src/app/api/shipments/[id]/status/route.ts`
- Protected UI: `src/app/dashboard/shipments/page.tsx`, `new/page.tsx`, `[id]/page.tsx`, `[id]/edit/page.tsx`

---

## 1. Domain Model & MVP Single-Shipment Constraint (`0015`)

`public.shipments` reuses all existing financial and tracking columns (`order_id`, `courier_id`, `consignment_id`, `status`, `dispatch_date`, `status_date`, `route_zone`, `currency_code`, `cod_collected_poisha`, `delivery_charge_poisha`, `return_charge_poisha`, `other_charge_poisha`, `adjustment_poisha`, `note`) and adds minimal reviewed columns in `0015`:

| Column | Type | Constraint | Purpose |
| --- | --- | --- | --- |
| `data_source` | `text` | `NOT NULL DEFAULT 'MANUAL' CHECK (IN ('MANUAL', 'CSV_IMPORT'))` | Explicit data provenance (immutable once recorded) |
| `row_version` | `integer` | `NOT NULL DEFAULT 1 CHECK (>= 1)` | Optimistic concurrency version |
| `idempotency_key` | `text` | `8..128` safe chars | Durable per-org shipment creation idempotency key |
| `idempotency_payload_hash` | `text` | Paired 64-char SHA-256 hex | Conflict detection (`409 IDEMPOTENCY_KEY_CONFLICT`) |
| `idempotency_response` | `jsonb` | Snapshot of original creation | Verbatim replay payload |

### Single-Shipment MVP Rule (Preventing Duplicate COD Expectations)
Because multi-attempt reshipment/retry semantics and split-COD attribution are not yet defined in the financial reconciliation model, Step 07D restricts the MVP to **at most one shipment per order**:
- Enforced at the database level via partial unique index `shipments_org_order_single_uidx` on `(organization_id, order_id) WHERE order_id IS NOT NULL` AND in `app_create_shipment` (`409 ORDER_ALREADY_HAS_SHIPMENT`).
- Case/trim-insensitive consignment uniqueness per courier per org is enforced via `shipments_org_courier_consignment_lower_uidx` (`409 DUPLICATE_CONSIGNMENT_ID`).

---

## 2. Data Provenance & Three-Layer Financial Separation

ClearCOD strictly separates three independent facts—never conflating one with another:
1. **Manually Recorded Delivery Status (`public.shipments`, `data_source = 'MANUAL'`):** Operational event logged by merchant staff. **A manually recorded `DELIVERED` status is NEVER proof that the merchant received money.**
2. **Courier-Reported Settlement Statement (`public.settlement_batches` & `public.settlement_items`):** What the courier claims it owes after deducting delivery/return/other charges.
3. **Merchant-Confirmed Payment Receipt (`public.receipts` & `public.receipt_allocations`):** Verified bank or MFS cash deposits allocated to settlement batches.

---

## 3. Confirmed Order & Shipment Lifecycle Matrix

### 3.1 Confirmed Step 07C Order Lifecycle Resolution
Inspection of `0014_orders_write_gateway_security.sql` (`orders_integrity_trg`), `src/server/services/orders.ts`, and `ORD-5` confirms:
- Creating a shipment links the order (locking the order's `externalOrderRef`, `orderDate`, `expectedCodPoisha`, and blocking `CANCELLED`).
- An `OPEN` order linked to a shipment **is permitted** to transition `OPEN -> FULFILLED` (operational closure); once `FULFILLED`, it cannot revert to `OPEN` or `CANCELLED`.
- Manual shipment creation (`app_create_shipment`) accepts **only `OPEN` orders with 0 existing shipments** (`CANCELLED` -> `409 ORDER_CANCELLED_NOT_ELIGIBLE`; `FULFILLED` -> `409 ORDER_NOT_OPEN_FOR_SHIPMENT`; already shipped -> `409 ORDER_ALREADY_HAS_SHIPMENT`).

### 3.2 Shipment State Transition Matrix

```mermaid
stateDiagram-v2
    [*] --> DISPATCHED : POST /api/shipments (data_source = MANUAL, cod_collected = 0)
    DISPATCHED --> DELIVERED : POST /status (cod_collected = order.expected_cod_poisha)
    DISPATCHED --> PARTIAL_DELIVERED : POST /status (0 <= cod_collected <= order.expected_cod_poisha)
    DISPATCHED --> RETURNED : POST /status (cod_collected = 0)
    DISPATCHED --> CANCELLED : POST /status (0 settlement_items, cod_collected = 0)
    DELIVERED --> [*] : Terminal (note/routeZone editable only)
    PARTIAL_DELIVERED --> [*] : Terminal (note/routeZone editable only)
    RETURNED --> [*] : Terminal (note/routeZone editable only)
    CANCELLED --> [*] : Terminal fully immutable
```

- **Trusted Monetary Derivation:** Expected COD always comes from the locked `public.orders.expected_cod_poisha` (`BIGINT` exact poisha, supporting `> Number.MAX_SAFE_INTEGER`). Client overrides on create are rejected (`400`); full `DELIVERED` derives exact order COD automatically (`400 SHIPMENT_COD_OVERRIDE_FORBIDDEN` if client passes a different value); `PARTIAL_DELIVERED` is capped at `<= order.expected_cod_poisha` (`400 SHIPMENT_COD_EXCEEDS_ORDER_EXPECTED`).
- **Settlement-Linked Protection:** Once any `public.settlement_items` references a shipment, `shipments_integrity_trg` blocks ALL changes to `consignment_id`, `dispatch_date`, `status`, `status_date`, `cod_collected_poisha`, and charge columns (`409 SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED`)—even against direct SQL updates.
- **No Permanent Deletion:** `DELETE` endpoints return `405`; `shipments_no_delete_trg` blocks `DELETE` even as `clearcod_owner`.

---

## 4. Deterministic Deadlock-Free Concurrency & Locking Order

Across all team, order, courier, and shipment mutations, PostgreSQL locks are always acquired in one strict hierarchy:
1. **Idempotency Advisory Lock (Create only):** `pg_advisory_xact_lock(hashtext('clearcod:shipment-idemp:' || org_id || ':' || key))`
2. **Team Permission Advisory Lock:** `pg_advisory_xact_lock_shared(hashtext('clearcod:org-team:' || org_id))` (serializes with `OWNER` role demotions/suspensions)
3. **Parent Order Row Lock:** `SELECT ... FROM public.orders WHERE organization_id = $1 AND id = $2 FOR UPDATE` (**blocks concurrent `app_cancel_order` and `app_update_order` COD/ref/date edits!**)
4. **Parent Courier Row Lock:** `SELECT ... FROM public.couriers WHERE organization_id = $1 AND id = $2 FOR UPDATE` (**blocks concurrent `app_set_courier_active_status` deactivation!**)
5. **Target Shipment Row Lock (Update/Transition):** `SELECT ... FROM public.shipments WHERE organization_id = $1 AND id = $2 FOR UPDATE`

### Least-Privilege Ownership (`clearcod_logistics_definer`)
- `clearcod_logistics_definer` is `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`.
- Holds minimum column privileges (including `SELECT` + `UPDATE (updated_at)` on `public.orders` strictly to enable PostgreSQL `SELECT ... FOR UPDATE` row locking without ever executing an `UPDATE` on `orders`).
- `clearcod_app` retains zero direct DML on `couriers`, `shipments`, `orders`, or `audit_logs`, and holds `EXECUTE` ONLY on the 6 approved gateway functions (zero access to trigger functions; `PUBLIC` and `clearcod_auth` revoked from all 8 functions).

---

## 5. Prerequisites for Step 08A (Courier CSV Import Architecture & Source Validation)

1. **Provenance Ready:** `public.shipments.data_source` already distinguishes `'MANUAL'` vs `'CSV_IMPORT'`, and `public.import_records` already enforces per-org SHA-256 file deduplication (`import_records_dedupe_uidx`).
2. **Locking Ready:** Step 08A CSV import ingestion MUST follow the exact same lock order (`org-team -> orders FOR UPDATE -> couriers FOR UPDATE -> shipments FOR UPDATE`) and enforce strict CSV formula-injection sanitization, exact poisha parsing, row-level validation previews, and explicit conflict handling when a CSV row matches an existing manual shipment.
3. **Reshipment Semantics Deferred:** If courier CSVs contain multiple consignment attempts per order, explicit multi-attempt reconciliation rules must be designed before relaxing `shipments_org_order_single_uidx`.
