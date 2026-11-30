# ClearCOD — Courier CSV Import Architecture (Step 08A)

**Milestone:** Step 08A — Courier CSV Import Architecture, Source Validation & Offline Parser Foundation  
**Scope Status:** Architecture, canonical model, offline RFC 4180 parser, `SYNTHETIC_TEST_V1` test adapter, and deterministic matching engine implemented **offline only**. Zero public upload endpoints, zero financial import commits, zero remote schema migrations, and zero new database write grants in Step 08A.

---

## 1. End-to-End Future Import Workflow (Step 08B+ Design)

```mermaid
flowchart LR
    A["1. Authenticated Upload\n(RBAC + CSRF + Byte Limit)"] --> B["2. Offline Parse\n(UTF-8/BOM + Strict RFC 4180)"]
    B --> C["3. Adapter Validation\n(Allowlisted Validated Adapter)"]
    C --> D["4. Authorized Matching\n(Org + Courier + Exact Consignment)"]
    D --> E["5. Preview & Classification\n(previewFingerprint + Manual Review Flags)"]
    E --> F["6. Explicit User Confirmation\n(Re-verify RBAC + Fingerprint + Freshness)"]
    F --> G["7. Atomic DB Import Commit\n(Dedicated SECURITY DEFINER Gateway)"]
```

### Mandatory Commit-Time Invariants (Step 08B+ Implementation Contract)
When the commit workflow is built in Step 08B+, the server commit handler and its dedicated PostgreSQL `SECURITY DEFINER` gateway MUST enforce:
1. **Re-verify Live Authorization:** Re-check live session, verified email, domain identity, active membership, and `settlements:write` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `OPERATIONS` and `VIEWER` denied `403`) inside the transaction under `pg_advisory_xact_lock_shared(hashtext('clearcod:org-team:' || org_id))`.
2. **Re-verify Source & Preview Freshness:** Require both `fileSha256` and `previewFingerprint` on confirmation. Re-run validation/matching inside the transaction; reject stale or modified previews (`409 STALE_IMPORT_PREVIEW`) if underlying shipments, orders, or settlement batches changed since preview.
3. **Prevent Concurrent Duplicate Imports:** Acquire transaction-scoped advisory locks on `clearcod:import-file:<org>:<file_sha256>` AND `clearcod:import-batch:<org>:<courier_id>:<statement_ref>` BEFORE writing to `import_records`, `settlement_batches`, or `settlement_items`.
4. **Atomic Rollback on Blocking Errors:** Any `INVALID`, `UNSUPPORTED_FORMAT`, `DUPLICATE_IN_FILE`, `DUPLICATE_EXISTING_EVENT`, `AMBIGUOUS_MATCH`, or unresolved `CONFLICTING_SOURCE_DATA` row MUST block commit (or require explicit exclusion/resolution workflow — never silently skip or overwrite!). If any database invariant fails, the entire transaction rolls back with zero partial `import_records`, `settlement_batches`, `settlement_items`, or `audit_logs`.
5. **Preserve Tenant Isolation & Provenance:** Enforce `SET LOCAL app.current_org_id`, preserve `import_records.file_sha256`, `adapter_id`, `adapter_version`, and row-level provenance, and emit immutable `IMPORT_COMMITTED` / `SETTLEMENT_BATCH_IMPORTED` audit logs in the same transaction.

---

## 2. Adapter Architecture & Versioning (`src/lib/csv/adapters/`)

Every courier format implements `CourierCsvAdapter` (`src/lib/csv/adapters/types.ts`):
- `adapterId` (e.g. `SYNTHETIC_TEST_V1`) & `adapterVersion` (SemVer string, e.g. `1.0.0`)
- `validationStatus`: `"SYNTHETIC_TEST_ONLY"` or `"NOT_VALIDATED"` (future real adapters may only move to `"VALIDATED"` after completing `docs/COURIER_SOURCE_VALIDATION.md`)
- `requiredHeaders` & `optionalHeaders` (case-insensitive normalized header allowlists)
- `columnMapping` (explicit source-to-canonical mapping with documented financial semantics)
- `validateHeaders(normalizedHeaders)` (fails closed on missing required headers; warns on unmapped columns)
- `normalizeRow(ctx)` (produces `CanonicalSettlementRow` with exact `bigint` poisha, strict ISO dates, leading-zero consignment preservation, and raw provenance)

### Registered Adapters in Step 08A
- **`SYNTHETIC_TEST_V1` (`1.0.0`, `SYNTHETIC_TEST_ONLY`):** Enabled ONLY when `allowSyntheticTestAdapter: true` in development/automated tests. Rejected automatically if `allowSyntheticTestAdapter` is false.
- **`PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, `PAPERFLY_SETTLEMENT`:** Explicitly registered in `UNVALIDATED_COURIER_ADAPTERS` with `validationStatus: "NOT_VALIDATED"`. Selecting any of them fails closed with `ADAPTER_NOT_VALIDATED`.

---

## 3. Matching & Duplicate Prevention Architecture (`src/lib/csv/matching.ts`)

### Authorized Exact Matching Contract
Matching uses **ONLY** deterministic authorized identifiers:
1. `organizationId` (strict tenant isolation — Org B shipments are invisible to Org A imports)
2. `courierId` (strict courier profile boundary)
3. `courierMerchantAccountRef` (when both the courier profile and CSV specify a merchant account reference, mismatches are flagged as `AMBIGUOUS_MATCH`)
4. Exact trimmed case-insensitive `consignmentRef` (preserving leading zeros verbatim)
5. `statementRef` and deterministic `businessEventKey` (`sha256(statementRef|consignmentRef|status|settlementDate)`)

**Strictly Prohibited:** Automatic matching by customer name, customer phone number, order amount similarity, or fuzzy/approximate text matching.

### Row Classification Matrix
| Classification | Meaning | Blocks Commit? |
| --- | --- | :---: |
| `VALID_MATCHED` | Valid row, unique exact shipment match, no conflicts/duplicates | No |
| `VALID_UNMATCHED` | Valid row, 0 matching shipments in this tenant+courier | Yes (review/create shipment first) |
| `AMBIGUOUS_MATCH` | >1 matching shipment candidates OR merchant account ref mismatch | Yes |
| `DUPLICATE_IN_FILE` | Same consignment repeats identically within the uploaded CSV | Yes |
| `DUPLICATE_EXISTING_EVENT` | Business event already settled in an earlier file/batch | Yes |
| `CONFLICTING_SOURCE_DATA` | Same consignment re-stated with different net/status, OR reported net disagrees with reported components | Yes (explicit review required) |
| `INVALID` | Structural, date, status, currency, or monetary validation error | Yes |
| `UNSUPPORTED_FORMAT` | Header layout does not match any permitted validated adapter | Yes (file rejected) |

### Why File SHA-256 Alone Is Insufficient
`public.import_records` already has `import_records_dedupe_uidx` on `(organization_id, import_type, file_sha256)` for `PENDING`/`PROCESSED` files. However, a courier can re-export the same settled consignment inside a **different** CSV file (different whitespace, added rows, overlapping date period, or corrected statement) producing a completely different SHA-256 hash. ClearCOD therefore enforces **three independent layers** of duplicate protection:
1. **Exact-File Layer:** `fileSha256` deduplication (`DUPLICATE_FILE_SHA256`)
2. **In-File Row Layer:** Per-file `consignmentRef` uniqueness (`DUPLICATE_IN_FILE` / `CONFLICTING_SOURCE_DATA`)
3. **Cross-File Business-Event Layer:** Checking existing `settlement_items` & `businessEventKey` across prior batches (`DUPLICATE_EXISTING_EVENT` / `CONFLICTING_SOURCE_DATA`) — never silently overwriting historical shipment or settlement records!

---

## 4. Schema Audit & Documented Future Migrations (NOT Applied in Step 08A)

Inspection of the current 13-table schema (`0000`–`0016`) confirms:
- **Single-Shipment Constraint (`shipments_org_order_single_uidx`):** Preserved intact; Step 08A does not introduce multi-attempt reshipment or duplicate COD expectations.
- **Current `settlement_items` Uniqueness Gap:** `settlement_items_org_batch_shipment_uq` enforces `(organization_id, settlement_batch_id, shipment_id)` within a single batch, but does **not** yet prevent the same `shipment_id` from being inserted into two separate `settlement_batches`.
- **Current `settlement_items` Courier-Reported Columns Gap:** `settlement_items` currently stores `expected_*_poisha` and nullable `courier_reported_net_poisha`, but lacks separate columns for itemized courier-reported COD/fees/adjustments and row provenance (`source_row_number`, `adapter_id`, `adapter_version`, `business_event_key`).

### Future Step 08B+ Migration & Gateway Plan (Documented Only)
1. **Future Migration `0017` (Schema):** Add itemized `courier_reported_*_poisha` columns + `source_row_number`, `business_event_key` to `settlement_items`, add `adapter_id` & `adapter_version` to `import_records`, add preview staging / confirmation token or active-shipment-settlement uniqueness guard (for non-superseded batches), and explicit statement-correction superseding status semantics.
2. **Future Migration `0018` + `clearcod_import_definer` Role:** Create dedicated `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS` role owning narrowly scoped `app_commit_settlement_import(...)` (`OWNER`/`ADMIN`/`FINANCE` only), preserving zero direct table writes for `clearcod_app`.

---

## 5. Exact Prerequisites for Step 08B

- **Generic Import Engine Development (Ready to Proceed After Step 08A):** Can build authenticated preview/upload endpoints, preview UI, `import_records` + `settlement_batches` + `settlement_items` atomic commit gateway, and `SYNTHETIC_TEST_V1` end-to-end integration tests.
- **Real Courier Production Adapter Activation (BLOCKED Pending Owner Evidence):** Requires at least one real anonymized courier CSV + fee schedule verified against `docs/COURIER_SOURCE_VALIDATION.md`.
