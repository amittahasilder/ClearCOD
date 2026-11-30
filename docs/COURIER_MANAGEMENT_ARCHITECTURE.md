# ClearCOD — Courier Management Architecture (Step 07D)

**Milestone:** Step 07D — Secure Courier & Shipment Management System  
**Target Database Branch:** `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Neon PostgreSQL 18.7, `TLSv1.3 verify-full`)  
**Migrations:** `0015_courier_and_shipment_management_fields.sql`, `0016_logistics_write_gateway_security.sql`  
**Primary Files:** `src/server/db/schema.ts`, `src/lib/logistics/validation.ts`, `src/server/services/couriers.ts`, `src/app/api/couriers/route.ts`, `src/app/api/couriers/[id]/route.ts`, `src/app/dashboard/couriers/page.tsx`, `src/components/couriers/couriers-panel.tsx`

---

## 1. Domain Model (`public.couriers`)

ClearCOD reuses the existing tenant-scoped `public.couriers` table (`ENABLE` + `FORCE` Row-Level Security) with two minimal non-destructive additions in migration `0015`:

| Column | Type | Constraint | Purpose |
| --- | --- | --- | --- |
| `id` | `uuid` | PK | Tenant-scoped courier identifier |
| `organization_id` | `uuid` | FK (`RESTRICT`) | Multi-tenant isolation boundary |
| `code` | `text` | `2..40` chars (`^[A-Z0-9][A-Z0-9_-]*$`) | Tenant-unique short courier identifier (e.g. `STEADFAST`, `PATHAO`, `REDX`) |
| `display_name` | `text` | `2..80` chars | Human-readable courier partner name |
| `merchant_account_ref` | `text` | Optional, `1..80` chars | Optional merchant account/store reference (NEVER API keys/credentials) |
| `is_active` | `boolean` | Default `true` | Controls eligibility for new shipments |
| `row_version` | `integer` | `>= 1` | Optimistic concurrency lock counter |
| `created_at` / `updated_at` | `timestamptz` | Auto-maintained | Audit timestamps |

### Uniqueness & Integrity Rules
- `couriers_org_code_trimmed_lower_uidx`: `UNIQUE (organization_id, lower(trim(code)))` — prevents duplicate courier codes within one tenant regardless of case/padding (`409 DUPLICATE_COURIER_CODE`).
- `couriers_org_display_name_lower_uidx`: `UNIQUE (organization_id, lower(trim(display_name)))` — prevents duplicate courier names within one tenant (`409 DUPLICATE_COURIER_NAME`).
- **Zero Permanent Deletion:** `DELETE /api/couriers` and `DELETE /api/couriers/[id]` return `405 Method Not Allowed`; `couriers_no_delete_trg` raises `FINANCIAL_DELETE_FORBIDDEN` even for `clearcod_owner`.
- **Safe Deactivation:** Deactivating a courier (`is_active = false`) preserves all historical shipments, settlement batches, and receipts untouched, while blocking any new shipment assignment (`409 COURIER_INACTIVE`) at both gateway and `shipments_integrity_trg` layers.
- **Strict Scope Boundaries:** No courier API credentials, webhook secrets, live tracking polling, or invented courier fee/rate cards are collected or stored.

---

## 2. Authorization & Database Write Gateways

| Permission | OWNER | ADMIN | FINANCE | OPERATIONS | VIEWER |
| --- | :---: | :---: | :---: | :---: | :---: |
| `couriers:read` | Allow | Allow | Allow | Allow | Allow |
| `couriers:write` | Allow | Allow | Deny (`403`) | Deny (`403`) | Deny (`403`) |

- `clearcod_app` holds `SELECT`-only access on `public.couriers` (zero direct `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`).
- All mutations run through `SECURITY DEFINER` gateways owned by `clearcod_logistics_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `SET search_path = pg_catalog, pg_temp`, zero dynamic SQL):
  1. `public.app_create_courier(...)` — writes `COURIER_CREATED` audit log atomically
  2. `public.app_update_courier(...)` — locks `couriers FOR UPDATE`, checks `row_version`, writes `COURIER_UPDATED` audit log atomically
  3. `public.app_set_courier_active_status(...)` — locks `couriers FOR UPDATE` (serializing directly against concurrent `app_create_shipment`), writes `COURIER_ACTIVATED` or `COURIER_DEACTIVATED` audit log atomically
- Every gateway acquires `pg_advisory_xact_lock_shared(hashtext('clearcod:org-team:' || org_id))` and re-verifies verified email, domain identity, active membership, and `OWNER`/`ADMIN` role inside the database transaction.
