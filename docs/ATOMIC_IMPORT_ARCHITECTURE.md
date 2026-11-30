# ClearCOD — Secure Atomic CSV Import Architecture (Step 08B.2)

**Milestone:** Step 08B.2 — Secure Atomic CSV Import, Durable Source Records & Import History  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL `18.7`)  
**Migrations Applied:** `0017_durable_import_source_records.sql`, `0018_import_write_gateway_security.sql` (Total: 19 applied migrations `0000`–`0018`)  
**Database Footprint:** 14 `public.*` tables (13 with `ENABLE` + `FORCE RLS`), 5 `auth.*` tables, 27 public triggers, 10 permanent roles (`0` temporary roles)

---

## 1. End-to-End Atomic Commit Pipeline

```mermaid
flowchart TD
    Prev["POST /api/imports/preview (Read-Only)"] -->|"100% VALID_MATCHED + 0 conflicts"| Sign["Sign 15-Min HMAC-SHA256 Token (HKDF Subkey)"]
    Sign --> UI["/dashboard/import -> Confirm Import Dialog"]
    UI -->|"Re-upload Original CSV + confirmationToken + idempotencyKey"| Commit["POST /api/imports/commit"]
    Commit --> Guards["CSRF + Pre-Body imports:commit RBAC + Streaming 5 MiB Cap + Allowlist + Rate Limit (10/min)"]
    Guards --> TokVerify["Constant-Time HMAC Verify + Actor/Org/Courier/Adapter Binding"]
    TokVerify --> Reparse["Server-Side Re-Parse & 4 Batched RLS Matching Queries"]
    Reparse --> IdempCheck{"Durable Actor-Bound Idempotency Check"}
    IdempCheck -->|"Same Actor + Same Payload Hash"| Replay["200 OK (Idempotency-Replayed: true)"]
    IdempCheck -->|"Different Payload / Actor"| C409["409 IDEMPOTENCY_KEY_CONFLICT"]
    IdempCheck -->|"New Key"| Fresh["Check Expiry, File SHA-256, Preview Digest, Shipments & Existing Events Digests"]
    Fresh -->|"Stale / Modified / Expired"| Reject["400 / 409 Fail-Closed"]
    Fresh -->|"Fresh & 100% Eligible"| GW["public.app_commit_csv_import(...) [clearcod_import_definer]"]
    GW --> Locks["1. import-idemp -> 2. org-team (SHARED) -> 3. import-courier -> 4. couriers (FOR SHARE) -> 5. shipments (ORDER BY id FOR SHARE)"]
    Locks --> Reverify["Re-verify Auth, Idempotency, File SHA-256, Row Versions, Legacy Settlements & Event Uniqueness"]
    Reverify --> Atomic["Atomic INSERT: import_records + import_source_rows + audit_logs (CSV_IMPORT_COMMITTED)"]
    Atomic --> Done["201 Created Receipt (Zero Mutations to Orders/Shipments/Settlements/Receipts)"]
```

---

## 2. Durable Source-Record Data Model (`0017`)

### 2.1 `public.import_records` Extensions
Retains existing metadata (`id`, `organization_id`, `uploaded_by_user_id`, `courier_id`, `import_type`, `original_filename`, `file_sha256`, `row_count`, `status`, `created_at`, `processed_at`) and adds:
- `adapter_id`, `adapter_version`, `preview_fingerprint`, `byte_size`
- Actor-bound durable idempotency: `idempotency_key`, `idempotency_actor_user_id` (composite FK to `organization_memberships`), `idempotency_payload_hash`, `idempotency_response`
- Unique partial index `import_records_org_type_idemp_uidx` on `(organization_id, import_type, idempotency_key)`
- Existing `import_records_dedupe_uidx` enforces database-level exact-file SHA-256 uniqueness across active/processed imports.

### 2.2 `public.import_source_rows` (Immutable Courier-Reported Evidence)
Stores strictly normalized, tenant-scoped courier-reported evidence with **zero raw CSV files** and **zero customer PII**:
- **Composite Tenant Foreign Keys (`ON DELETE RESTRICT`):** `(organization_id, import_record_id)`, `(organization_id, courier_id)`, `(organization_id, matched_shipment_id)`, `(organization_id, imported_by_user_id)`.
- **Exact Monetary Precision (`BIGINT` Poisha):** `courier_reported_gross_cod_poisha` (`NOT NULL >= 0`), `courier_reported_delivery_fee_poisha` (`NOT NULL >= 0`), `courier_reported_return_fee_poisha` (`NOT NULL >= 0`), `courier_reported_other_fee_poisha` (`NULLABLE >= 0` — preserves `null` vs `0`), `courier_reported_adjustment_poisha` (`NULLABLE` signed — preserves `null` vs `0`), `courier_reported_net_settlement_poisha` (`NOT NULL` signed — preserves negative net payouts).
- **Uniqueness Constraints:**
  - `import_source_rows_org_import_rownum_uq`: `(organization_id, import_record_id, source_row_number)`
  - `import_source_rows_org_import_shipment_uq`: `(organization_id, import_record_id, matched_shipment_id)`
  - `import_source_rows_org_courier_event_uq`: `(organization_id, courier_id, business_event_key)`
- **Security:** `ENABLE` + `FORCE ROW LEVEL SECURITY` (`tenant_isolation_import_source_rows`), append-only immutability triggers (`import_source_rows_no_update_trg`, `import_source_rows_no_delete_trg`, `import_records_immutability_trg`, `import_records_no_delete_trg`).

---

## 3. Tamper-Proof Preview Confirmation Tokens

Implemented in `src/server/services/import-preview-token.ts`:
- **Signing Key:** Uses dedicated `CLEARCOD_IMPORT_PREVIEW_SECRET` (>= 32 bytes) or derives a purpose-separated 32-byte key via `HKDF-SHA256` from `BETTER_AUTH_SECRET` (`salt = "clearcod-import-preview-derived-v1"`, `info = "hmac-sha256-confirmation-token"`). Fails closed (`503`) if neither >= 32 bytes.
- **Format & Verification:** `v1.<base64url(claims)>.<base64url(HMAC-SHA256)>` verified via `crypto.timingSafeEqual`.
- **Lifetime:** 15 minutes (`900` seconds).
- **Bound Claims:** `sub` (`domainUserId`), `org` (`organizationId`), `cid` (`courierId`), `cv` (`courier.row_version`), `ca` (`courier.is_active`), `cmr` (`courier.merchant_account_ref`), `aid` (`adapterId`), `av` (`adapterVersion`), `fsha` (`fileSha256`), `pfp` (`previewFingerprint`), `rc` (`rowCount`), `ss` (`shipmentsStateDigest` of sorted `(shipmentId, rowVersion, status, consignmentId)`), `es` (`existingEventsStateDigest`), `iat`, `exp`.
- **Zero Client Trust:** `POST /api/imports/commit` requires re-uploading the original CSV file and strictly rejects client-submitted normalized rows or monetary totals.

---

## 4. Three Independent Duplicate Protections & Durable Idempotency

1. **Exact-File SHA-256 Duplicate Prevention:** Enforced at preview, commit, and PostgreSQL unique index `import_records_dedupe_uidx`.
2. **In-File Duplicate Prevention:** Enforced in parser/matching (`DUPLICATE_IN_FILE`) and PostgreSQL constraints `import_source_rows_org_import_shipment_uq` & `import_source_rows_org_import_rownum_uq`.
3. **Cross-File Canonical Business-Event Uniqueness:**
   - `business_event_key = SHA-256("v1|" + adapterId + "|" + effectiveMerchantAccountRef + "|" + statementRef + "|" + consignmentRef + "|" + reportedStatus + "|" + settlementDate)` — strictly independent of filename, row order, whitespace, BOM, or CRLF/LF.
   - `normalized_payload_hash` hashes all normalized financial/status/date columns (preserving `null` vs `0`) so identical re-uploads classify as `DUPLICATE_EXISTING_EVENT` while changed financial amounts classify as `CONFLICTING_SOURCE_DATA`.
   - **Legacy Fail-Closed:** If any matched shipment already has a legacy `public.settlement_items` row without a canonical `business_event_key`, commit fails closed (`409 LEGACY_SETTLEMENT_EVENT_CONFLICT`).
4. **Actor-Bound Durable Idempotency:**
   - Scoped to `(organization_id, 'SETTLEMENT_STATEMENT', idempotency_key)` with `idempotency_actor_user_id` and `idempotency_payload_hash = SHA-256(courierId, adapterId, adapterVersion, fileSha256)`.
   - Replay ALWAYS requires live `imports:commit` authorization first.
   - Same actor + same payload returns `200 OK` (`Idempotency-Replayed: true`); different payload or actor returns `409 IDEMPOTENCY_KEY_CONFLICT`.
   - An expired confirmation token can NEVER authorize a new import (`400 PREVIEW_TOKEN_EXPIRED`).

---

## 5. Deadlock-Free Locking Protocol & Database Role (`clearcod_import_definer`)

### Lock Acquisition Order (Coordinated with `0007`, `0011`, `0014`, `0016`)
1. `pg_advisory_xact_lock('clearcod:import-idemp:<org>:<key>')` — serializes concurrent identical idempotency key races.
2. `pg_advisory_xact_lock_shared('clearcod:org-team:<org>')` — coordinates with exclusive team role edits (`app_manage_organization_member`).
3. `pg_advisory_xact_lock('clearcod:import-courier:<org>:<courier>')` — serializes overlapping imports on the same courier.
4. `SELECT ... FROM public.couriers ... FOR SHARE` — serializes with concurrent courier updates/deactivation.
5. `SELECT ... FROM public.shipments ... ORDER BY id FOR SHARE` — deterministic ID-ordered row locks serializing with concurrent shipment mutations.

### `clearcod_import_definer` Privilege Boundaries
- `NOLOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, `NOREPLICATION`, `NOBYPASSRLS`.
- Owns `app_commit_csv_import`, `enforce_import_record_immutability`, `prevent_import_source_row_mutation` (`SECURITY DEFINER`, `SET search_path = pg_catalog, pg_temp`, zero dynamic SQL).
- `PUBLIC` and `clearcod_auth` have ZERO execute privileges; `clearcod_app` has `EXECUTE` on `app_commit_csv_import` only and `SELECT`-only on `import_records` & `import_source_rows`.
- **Zero mutations** to `orders`, `shipments`, `couriers`, `settlement_batches`, `settlement_items`, `receipts`, or `receipt_allocations`.

---

## 6. Remaining Financial Limitations (Pre-Step 09A)

- Only `SYNTHETIC_TEST_V1` is enabled in explicitly server-allowlisted dev/test workspaces (`NODE_ENV=production` is strictly blocked). Real courier CSV formats (`PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, `PAPERFLY_SETTLEMENT`) remain `NOT_VALIDATED`.
- No merchant-specific contractual fee schedule is configured yet; independent expected net settlement calculation and variance classification belong to **Step 09A (Independent COD Reconciliation Engine)**.
- Imported source evidence is strictly courier-reported and is NOT proof of settled funds or confirmed bank/MFS receipt.
- Correction/reversal workflows for committed imports are intentionally deferred.
