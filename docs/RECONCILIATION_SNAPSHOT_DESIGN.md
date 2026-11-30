# ClearCOD — Persistent Reconciliation Snapshot Design (Step 09B)

**Milestone:** Step 09B — Secure Discrepancy Detection, Persistent Reconciliation Snapshots & Review Workflow  
**Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL 18.7)  
**Source of Truth:** `drizzle/migrations/0019_reconciliation_snapshots_and_discrepancies.sql`, `drizzle/migrations/0020_reconciliation_write_gateway_security.sql`, `src/server/services/reconciliation-preview.ts`, `src/server/services/reconciliation-preview-token.ts`, `src/server/services/reconciliation-runs.ts`

---

## 1. Architectural Purpose

Step 09A introduced an offline, strictly read-only COD reconciliation preview engine (`SYNTHETIC_FEE_RULES_V1`). Step 09B extends ClearCOD with **persistent, immutable reconciliation calculation snapshots** so authorized finance teams can:

1. Freeze exact calculation inputs, matched shipment/order versions, synthetic fee-rule versions, and courier-reported source figures at a point in time.
2. Automatically open discrepancy review cases for every non-matched row (`POSITIVE_VARIANCE`, `NEGATIVE_VARIANCE`, `EXPECTED_AMOUNT_UNAVAILABLE`, `REPORTED_AMOUNT_UNAVAILABLE`, `REVIEW_REQUIRED`) while skipping `MATCHED_AMOUNT` rows.
3. Preserve complete historical snapshots whenever underlying merchant records or synthetic rule versions change later, marking superseded snapshots `SUPERSEDED` without overwriting historical evidence or double-counting totals.

> **Synthetic-Only Scope Guard:** All snapshots and discrepancy cases created in Step 09B carry `is_synthetic_test = true` and `eligible_for_real_settlement = false`, enforced by PostgreSQL `CHECK (NOT (is_synthetic_test AND eligible_for_real_settlement))`. Synthetic snapshots are blocked in `NODE_ENV=production` and cannot enter real settlement, receipt, or payout workflows.

---

## 2. Database Schema & Tenant Isolation (`0019`)

### 2.1 `public.reconciliation_runs`
Stores snapshot-level metadata, provenance, classification counts, separate complete vs partial monetary totals (`BIGINT` poisha), supersession pointers, and durable actor-bound idempotency state:

- **Tenant Isolation:** `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` (`organization_id = public.app_current_org_id()`), composite tenant foreign keys (`ON DELETE RESTRICT`) to `import_records`, `couriers`, `organization_memberships`, and self-referencing `superseded_by_run_id` (`DEFERRABLE INITIALLY DEFERRED`).
- **Active vs Superseded Lifecycle:** Partial unique index `reconciliation_runs_one_active_per_import_uidx` (`ON (organization_id, import_record_id) WHERE status = 'ACTIVE'`) guarantees at most one `ACTIVE` snapshot per committed import, preventing double-counting across workspace summaries.
- **Complete vs Partial Separation:** `reconciliation_runs_complete_totals_chk` enforces at the database level that `complete_expected_net_poisha`, `complete_reported_net_poisha`, and `complete_signed_variance_poisha` are non-null **if and only if** `is_complete = true`, and strictly `NULL` whenever any row has missing inputs or requires review.

### 2.2 `public.reconciliation_result_rows`
Append-only immutable per-row calculation evidence linked to `reconciliation_runs` and `import_source_rows`:

- Preserves `matched_shipment_id`, `matched_shipment_row_version`, `merchant_order_id`, `merchant_order_row_version`, `merchant_shipment_status`, `merchant_data_source`, `merchant_route_zone`, `courier_reported_status`, `rule_provider_id`, `rule_version`, `rule_code`, `missing_input_reasons` (`jsonb` array), and `provenance_notes` (`jsonb` array).
- Preserves exact nullable `BIGINT` poisha columns for both independent expected components (`expected_cod_poisha`, `expected_delivery_fee_poisha`, `expected_return_fee_poisha`, `expected_other_fee_poisha`, `authorized_adjustment_poisha`, `expected_net_poisha`) and courier-reported components (`courier_reported_gross_cod_poisha`, `courier_reported_delivery_fee_poisha`, `courier_reported_return_fee_poisha`, `courier_reported_other_fee_poisha`, `courier_reported_adjustment_poisha`, `courier_reported_net_settlement_poisha`, `signed_variance_poisha`), strictly distinguishing `NULL` ("unavailable / not applicable") from `0` ("explicitly zero poisha").

---

## 3. Canonical Input Fingerprint & Server-Side Recalculation

Browser-submitted totals, rows, and classifications are **never trusted** (and unexpected fields in `POST /api/reconciliation/runs` are rejected with `400 INVALID_INPUT`):

1. **Read-Only Preview (`GET /api/reconciliation/preview`):** Evaluates the import rows against live merchant `shipments` and `orders`, computes a deterministic 64-hex SHA-256 `inputFingerprint` (`computeReconciliationInputFingerprint`) over all source rows, shipment/order row versions & statuses, courier `row_version`, adapter version, and synthetic rule version, and signs a 15-minute purpose-separated HMAC-SHA256 `previewToken` bound to `(domainUserId, organizationId, importRecordId, courierId, courierRowVersion, inputFingerprint)`.
2. **Explicit Authorized Save (`POST /api/reconciliation/runs`):**
   - Verifies same-origin CSRF headers (`Origin` / `Sec-Fetch-Site`), `Content-Type: application/json`, live session + `reconciliation:write` permission, and synthetic workspace allowlist.
   - Verifies `previewToken` HMAC signature, user/workspace/import binding, and 15-minute TTL.
   - Re-evaluates all rows from PostgreSQL inside the authorized tenant transaction (`evaluateLiveReconciliationInTransaction`). If `courier.rowVersion` or `inputFingerprint` changed since preview, rejects with `409 STALE_PREVIEW`.
   - Invokes `public.app_save_reconciliation_run(...)` (`SECURITY DEFINER`, owned by `clearcod_reconciliation_definer`).

---

## 4. Concurrency, Lock Ordering & Immutability (`0020`)

Inside `public.app_save_reconciliation_run(...)`, locks are acquired in a deterministic deadlock-free order:

```mermaid
flowchart TD
    L1["1. Exclusive Advisory Lock: clearcod:recon-idemp:<org>:<key>"] --> L2["2. Shared Advisory Lock: clearcod:org-team:<org>"]
    L2 --> Auth["3. Live DB Re-Verification (verified email, active user, active org, OWNER/ADMIN/FINANCE)"]
    Auth --> Idemp{"4. Existing (org, idempotency_key)?"}
    Idemp -->|"Same Actor + Same Payload Hash"| Replay["Return Committed Snapshot (idempotent_replay = true)"]
    Idemp -->|"Different Actor or Payload"| Conflict409["Raise IDEMPOTENCY_KEY_CONFLICT (409)"]
    Idemp -->|"New Key"| L3["5. Exclusive Advisory Lock: clearcod:recon-import:<org>:<importId>"]
    L3 --> L4["6. Lock public.couriers Row FOR SHARE + Verify row_version"]
    L4 --> L5["7. Lock Matched public.shipments ORDER BY id FOR SHARE + Verify row_version/status/zone/source"]
    L5 --> L6["8. Lock Matched public.orders ORDER BY id FOR SHARE + Verify row_version"]
    L6 --> DupFp{"9. Duplicate (org, import, input_fingerprint)?"}
    DupFp -->|"Exists"| Dup409["Raise DUPLICATE_RECONCILIATION_FINGERPRINT (409)"]
    DupFp -->|"Unique"| Supersede["10. Mark Prior ACTIVE Run & Cases SUPERSEDED (Preserving History)"]
    Supersede --> Persist["11. Insert reconciliation_runs + reconciliation_result_rows + discrepancy_cases + CASE_CREATED events + audit_logs"]
```

### Database-Level Immutability Guarantees
- `clearcod_app` has `SELECT`-only privileges on `reconciliation_runs` and `reconciliation_result_rows` (`INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` revoked).
- `reconciliation_runs_no_delete_trg` and `reconciliation_result_rows_no_delete_trg` block `DELETE` even by table owners (`prevent_financial_record_deletion()`).
- `reconciliation_result_rows_no_update_trg` blocks all `UPDATE` operations unconditionally.
- `reconciliation_runs_immutability_trg` blocks every `UPDATE` except the one-way `ACTIVE -> SUPERSEDED` transition setting `superseded_by_run_id` and `superseded_at` while keeping all calculation figures, counts, and provenance columns frozen.
