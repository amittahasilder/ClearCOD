# ClearCOD — Settlement Management Architecture (Step 10A)

**Milestone:** Step 10A — Secure Settlement Management System  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL 18.7)  
**Migrations:** `0021_settlement_provenance_and_integrity.sql`, `0022_settlement_write_gateway_security.sql`  
**Role Provisioning:** `scripts/db-provision-settlement-role.ts` (`clearcod_settlement_definer`)  
**Services & Routes:** `src/server/services/settlements.ts`, `src/server/services/business-reads.ts`, `src/app/api/settlements/route.ts`, `src/app/api/settlements/[id]/route.ts`, `src/app/dashboard/settlements/page.tsx`, `src/app/dashboard/settlements/[id]/page.tsx`

---

## 1. Domain Model & Table Reuse

Step 10A reuses `public.settlement_batches` and `public.settlement_items` (zero new public tables; total remains 18 public tables + 5 auth tables) by extending them with forward-only provenance, immutable evidence, and durable idempotency columns:

- **`public.settlement_batches`**
  - `provenance_class`: `'LEGACY_UNCLASSIFIED'` (default for pre-existing records) or `'SYNTHETIC_TEST'` (assigned exclusively by the Step 10A gateway).
  - `eligible_for_real_settlement`: `boolean NOT NULL DEFAULT false` with CHECK constraints ensuring neither `SYNTHETIC_TEST` nor `LEGACY_UNCLASSIFIED` rows can ever be marked eligible for real settlement.
  - `source_reconciliation_run_id`: composite tenant FK to `public.reconciliation_runs (organization_id, id) ON DELETE RESTRICT`, with partial unique index `settlement_batches_org_source_run_uidx` (at most one settlement batch per snapshot).
  - `created_by_user_id`, `item_count`, `expected_settlement_poisha` (`BIGINT`), `signed_variance_poisha` (`BIGINT`), `idempotency_key`, `idempotency_actor_user_id`, `idempotency_payload_hash` (64-hex SHA-256), `idempotency_response` (`jsonb`).
- **`public.settlement_items`**
  - `provenance_class` with composite FK `(organization_id, settlement_batch_id, provenance_class)` referencing `settlement_batches` so batch and item provenance can never diverge.
  - `courier_id`, `business_event_key`, `reconciliation_result_row_id`, `import_source_row_id`, `expected_net_poisha` (`BIGINT`), `signed_variance_poisha` (`BIGINT`).
  - Partial unique index `settlement_items_org_courier_event_uidx` on `(organization_id, courier_id, business_event_key)` enforcing cross-batch canonical business-event uniqueness inside PostgreSQL.

## 2. Exact Monetary Arithmetic (BIGINT Poisha)

Every monetary figure is stored in exact signed 64-bit `BIGINT` poisha (`1 BDT = 100 poisha`) and aggregated in `NUMERIC` before range-checking against `[-9223372036854775808, 9223372036854775807]`:

- `expected_net_poisha = expected_cod_poisha - expected_delivery_charge_poisha - expected_return_charge_poisha - expected_other_charge_poisha + expected_adjustment_poisha`
- `signed_variance_poisha = expected_net_poisha - courier_reported_net_poisha`
- Supports positive, zero, and negative settlements as well as amounts exceeding `Number.MAX_SAFE_INTEGER` (serialized as decimal strings in JSON).

## 3. Zero Client Trust Settlement Creation Pipeline

`POST /api/settlements` accepts **only** `{ snapshotId, idempotencyKey }` (plus optional `Idempotency-Key` header). Any additional key (`items`, amounts, totals, `organizationId`, `actorUserId`, provenance flags) is rejected with `400 INVALID_INPUT`.

```mermaid
flowchart TD
    Req["POST /api/settlements ({ snapshotId, idempotencyKey })"] --> CSRF["Same-Origin CSRF + JSON Content-Type + 16KB Limit"]
    CSRF --> Auth["withAuthorizedTenantTransaction (settlements:write)"]
    Auth --> Policy["Server Synthetic Policy (Blocks production & unapproved orgs)"]
    Policy --> GW["public.app_create_synthetic_settlement(...)"]
    GW --> Locks["Deadlock-Free Lock Order: idemp -> org-team(S) -> recon-import -> settle-events -> courier/shipments/orders(FOR SHARE)"]
    Locks --> Reval["Re-verify email_verified, active user, active org, ACTIVE OWNER/ADMIN/FINANCE"]
    Reval --> Idemp["Actor-Bound Idempotency Check (Replay 200 / Conflict 409)"]
    Idemp --> Valid["Verify ACTIVE, Synthetic, Complete, Single Statement Ref/Date, Freshness, No Duplicate Source Events"]
    Valid --> Commit["Atomic INSERT: settlement_batches + settlement_items + audit_logs"]
```

## 4. Database Security & Concurrency

- **Dedicated Definer Role:** `clearcod_settlement_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, `NOREPLICATION`, `NOBYPASSRLS`).
- **Gateway Function:** `public.app_create_synthetic_settlement(text, uuid, uuid, text, text)` — `SECURITY DEFINER`, `SET search_path = pg_catalog, pg_temp`, fully qualified objects, zero dynamic SQL, `EXECUTE` granted only to `clearcod_app` (`PUBLIC` and `clearcod_auth` revoked).
- **Direct DML Remains Blocked:** `clearcod_app` retains `SELECT`-only access on `settlement_batches` and `settlement_items` under `FORCE RLS`.
- **Deadlock-Free Lock Order:** Compatible with `app_save_reconciliation_run` and `app_manage_organization_member`:
  1. `clearcod:settle-idemp:<org>:<key>` (exclusive)
  2. `clearcod:org-team:<org>` (shared — coordinates with exclusive role demotion)
  3. `clearcod:recon-import:<org>:<importId>` (exclusive — prevents mid-creation snapshot supersession)
  4. `clearcod:settle-events:<org>:<courierId>` (exclusive — serializes overlapping snapshots)
  5. `public.couriers` (`FOR SHARE`) -> `public.shipments` (`ORDER BY id FOR SHARE`) -> `public.orders` (`ORDER BY id FOR SHARE`)
