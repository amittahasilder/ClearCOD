# ClearCOD — Orders Management Architecture (Step 07C)

**Milestone:** Step 07C — Secure Orders Management System  
**Target Database Branch:** `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Neon PostgreSQL 18.7, `TLSv1.3 verify-full`)  
**Migrations Applied:** `0013_orders_management_fields.sql`, `0014_orders_write_gateway_security.sql` (15 total applied migrations `0000`–`0014`)  
**Primary Files:**
- Schema & Migrations: `src/server/db/schema.ts`, `drizzle/migrations/0013_orders_management_fields.sql`, `drizzle/migrations/0014_orders_write_gateway_security.sql`
- Role & Grants: `drizzle/security/order_role_and_grants.template.sql`, `scripts/db-provision-order-role.ts`
- Validation & Service: `src/lib/orders/validation.ts`, `src/server/services/orders.ts`
- REST APIs: `src/app/api/orders/route.ts`, `src/app/api/orders/[id]/route.ts`, `src/app/api/orders/[id]/cancel/route.ts`
- Protected UI: `src/app/dashboard/orders/page.tsx`, `src/app/dashboard/orders/new/page.tsx`, `src/app/dashboard/orders/[id]/page.tsx`, `src/app/dashboard/orders/[id]/edit/page.tsx`

---

## 1. Domain Model & Schema Extensions (`0013`)

`public.orders` preserves all existing columns (`id`, `organization_id`, `external_order_ref`, `order_date`, `currency_code`, `expected_cod_poisha` `BIGINT`, `order_status`, `import_record_id`, `created_at`, `updated_at`) and adds minimal, non-destructive columns in migration `0013`:

| Column | Type | Default / Constraint | Purpose |
| --- | --- | --- | --- |
| `customer_name` | `text` | `NULL`, `CHECK (NULL OR length(trim) 1..120)` | Optional customer name |
| `customer_phone` | `text` | `NULL`, `CHECK (NULL OR length(trim) 6..32)` | Optional customer phone |
| `notes` | `text` | `'' NOT NULL`, `CHECK (length <= 500)` | Operational notes |
| `row_version` | `integer` | `1 NOT NULL`, `CHECK (row_version >= 1)` | Optimistic concurrency counter incremented on every mutation |
| `idempotency_key` | `text` | `NULL`, `CHECK (NULL OR length(trim) 8..128)` | Durable per-org order creation idempotency key |
| `idempotency_payload_hash` | `text` | `NULL`, `CHECK` paired 64-char SHA-256 hex | Payload fingerprint for conflict detection (`409 IDEMPOTENCY_KEY_CONFLICT`) |
| `idempotency_response` | `jsonb` | `NULL` | Persisted creation snapshot returned verbatim on idempotent replay |

### Indexes & Uniqueness
- `orders_org_external_ref_lower_uidx`: `UNIQUE (organization_id, lower(trim(external_order_ref)))` — tenant-scoped, case-insensitive, whitespace-trimmed uniqueness. Two distinct organizations may use the same order reference; one organization cannot create duplicates differing only in case or padding.
- `orders_org_idemp_uidx`: `UNIQUE (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL` — durable database-backed idempotency per organization.
- `orders_org_status_date_idx`: `(organization_id, order_status, order_date)` — supports filtered workspace list queries and status summaries.

---

## 2. Order Lifecycle & Editability Matrix

ClearCOD enforces a strict three-state lifecycle (`OPEN`, `FULFILLED`, `CANCELLED`) with **zero permanent order deletion**.

```mermaid
stateDiagram-v2
    [*] --> OPEN : POST /api/orders
    OPEN --> FULFILLED : PATCH /api/orders/[id]
    OPEN --> CANCELLED : POST /api/orders/[id]/cancel (0 linked shipments/settlements)
    FULFILLED --> FULFILLED : Operational notes/customer edits only
    CANCELLED --> [*] : Terminal immutable record
```

### Field-Level Editability Rules (Enforced at Both API & DB Trigger Layers)

| Order State & Linkage | `externalOrderRef` / `orderDate` / `expectedCodPoisha` | `customerName` / `customerPhone` / `notes` | `orderStatus` Transition | Cancellation (`POST /cancel`) | Permanent `DELETE` |
| --- | :---: | :---: | --- | :---: | :---: |
| **`OPEN` (0 linked shipments)** | Editable | Editable | `OPEN -> FULFILLED` | Allowed (`OPEN -> CANCELLED`) | **Blocked** (`405` + `orders_no_delete_trg`) |
| **`OPEN` (>=1 linked shipment or settlement)** | **Locked** (`409 ORDER_LINKED_TO_SHIPMENT_LOCKED`) | Editable | `OPEN -> FULFILLED` | **Blocked** (`409 ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS`) | **Blocked** |
| **`FULFILLED` (any linkage)** | **Locked** (`409 ORDER_FULFILLED_FIELDS_LOCKED`) | Editable | **Locked** (`409 INVALID_ORDER_STATUS_TRANSITION`) | **Blocked** (`409 INVALID_ORDER_STATUS_TRANSITION`) | **Blocked** |
| **`CANCELLED` (terminal)** | **Immutable** (`409 ORDER_CANCELLED_IMMUTABLE`) | **Immutable** (`409 ORDER_CANCELLED_IMMUTABLE`) | **Immutable** (`409 ORDER_CANCELLED_IMMUTABLE`) | **Blocked** (`409`) | **Blocked** |

---

## 3. Database Security, Triggers & Write-Gateway Architecture (`0014`)

### 3.1 Least-Privilege Role Boundary (`clearcod_order_definer`)
- `clearcod_app` retains **zero direct `INSERT`, `UPDATE`, `DELETE`, or `TRUNCATE` privileges** on `public.orders` (verified by `db:verify-role` and `ORD-8`).
- Dedicated `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS` role `clearcod_order_definer` owns:
  1. `public.enforce_order_mutation_integrity()` (trigger function — `EXECUTE` revoked from `PUBLIC`, `clearcod_auth`, and `clearcod_app`)
  2. `public.app_create_order(...)` (`SECURITY DEFINER`, `SET search_path = pg_catalog, pg_temp`)
  3. `public.app_update_order(...)` (`SECURITY DEFINER`, `SET search_path = pg_catalog, pg_temp`)
  4. `public.app_cancel_order(...)` (`SECURITY DEFINER`, `SET search_path = pg_catalog, pg_temp`)
- `clearcod_app` is granted `EXECUTE` **only** on the three gateway functions. `PUBLIC` and `clearcod_auth` have `EXECUTE` revoked on all four functions.

### 3.2 Database-Level Triggers (Direct SQL Bypass Protection)
1. **`orders_no_delete_trg` (`BEFORE DELETE ON public.orders`):** Reuses `public.prevent_financial_row_delete()` to raise `FINANCIAL_DELETE_FORBIDDEN`, blocking permanent row deletion even for `clearcod_owner`.
2. **`orders_integrity_trg` (`BEFORE UPDATE ON public.orders`):** Runs on every `UPDATE` regardless of caller role:
   - Enforces fail-closed `public.app_current_org_id() = NEW.organization_id`
   - Protects `organization_id`, `idempotency_key`, `idempotency_payload_hash`, and `idempotency_response` as immutable
   - Enforces status transition rules (`CANCELLED` terminal; `FULFILLED` cannot revert or cancel)
   - Checks `EXISTS (SELECT 1 FROM public.shipments ...)` and `settlement_items` to block financial field edits or cancellation on linked orders — even if an attacker or script attempts direct SQL `UPDATE`.

### 3.3 Concurrency, Idempotency & Future Step 07D Locking Protocol
Every order write gateway enforces a deterministic lock order inside a single ACID transaction:
1. Verify transaction-local `app.current_org_id = p_organization_id` (fail closed on missing or mismatched context).
2. For `app_create_order`: acquire transaction-scoped exclusive advisory lock `pg_advisory_xact_lock(hashtext('clearcod:order-idemp:' || p_organization_id::text || ':' || v_idemp_key))` to serialize concurrent duplicate-key retries cleanly without race errors.
3. Acquire **shared** team-permission advisory lock `pg_advisory_xact_lock_shared(hashtext('clearcod:org-team:' || p_organization_id::text))`, then re-verify caller's verified email, immutable `public.users` mapping, `ACTIVE` organization membership, and allowed role (`OWNER`, `ADMIN`, or `OPERATIONS`). This serializes cleanly against `OWNER` role changes or suspensions (which hold the exclusive `clearcod:org-team:<org>` lock).
4. For `app_update_order` and `app_cancel_order`: lock target `public.orders` row `FOR UPDATE`, verify `row_version = p_expected_row_version` (`409 STALE_ORDER_VERSION` on mismatch), check linked shipments/settlements, increment `row_version = row_version + 1`, and insert an immutable `public.audit_logs` record (`ORDER_CREATED`, `ORDER_UPDATED`, `ORDER_CANCELLED`) in the same transaction.
5. **Implemented Step 07D Locking Contract (Shipments):** As of Step 07D (`0016_logistics_write_gateway_security.sql`), `app_create_shipment` acquires `SELECT ... FROM public.orders WHERE organization_id = $1 AND id = $2 FOR UPDATE` BEFORE checking eligibility (`order_status = 'OPEN'` and 0 existing shipments) or inserting into `public.shipments`. Because `FOR UPDATE` strictly conflicts with `app_update_order` and `app_cancel_order`, concurrent order cancellation or COD mutation can never race with shipment creation. Confirmed Step 07C behavior preserved: linked `OPEN` orders still permit operational `OPEN -> FULFILLED` transition while locking financial fields and blocking cancellation.

---

## 4. Monetary Precision & Mass-Assignment Defense

- **Exact Integer Poisha (`BIGINT`):** `expectedCodPoisha` is accepted strictly as a non-negative integer decimal string (e.g. `"150000"`, or `> Number.MAX_SAFE_INTEGER` like `"900719925474099905"`). Numeric JSON numbers/floats, negative signs, decimals, and `BIGINT` overflows are rejected with `400 INVALID_INPUT`. UI forms convert decimal BDT strings to exact poisha strings using string arithmetic (`parseBdtFormInputToPoishaString`) with zero IEEE-754 float math.
- **Strict Allowlist Anti-Mass-Assignment:** `validateCreateOrderRequest`, `validateUpdateOrderRequest`, and `validateCancelOrderRequest` reject any unexpected/protected key (`organizationId`, `createdByUserId`, `orderStatus` on create, `rowVersion` on create, `role`, etc.) with `400 INVALID_INPUT`.
- **CSRF & Cache Protection:** All write routes verify same-origin `Origin` headers (`403 INVALID_ORIGIN`) and set `Cache-Control: private, no-store`, `Vary: Cookie`, and `X-Request-Id`.
