# ClearCOD — Core Business REST API Reference (Steps 07B–07D)

All endpoints require an authenticated, email-verified Better Auth session cookie, a mapped domain profile (`public.users`), an `ACTIVE` organization membership, and (for multi-workspace users) a valid `clearcod_active_org_id` cookie.

---

## 1. Standard Response Contracts & Headers

Every response sets:
- `Cache-Control: private, no-store`
- `Vary: Cookie`
- `X-Request-Id: <uuid-or-safe-client-id>`

### Success Envelope
```json
{
  "ok": true,
  "requestId": "7a0f...",
  "data": { ... },
  "meta": {
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 42,
      "totalPages": 3,
      "hasNextPage": true,
      "hasPreviousPage": false
    }
  }
}
```

### Error Envelope
```json
{
  "ok": false,
  "requestId": "7a0f...",
  "error": {
    "code": "RECEIPT_OVER_ALLOCATION",
    "message": "Allocation exceeds remaining unallocated receipt balance.",
    "details": {}
  }
}
```

### Standard HTTP Status Codes
- `200 OK` — Successful read or idempotent replay (`Idempotency-Replayed: true`)
- `201 Created` — New order or receipt allocation created atomically with audit log
- `400 Bad Request` — Validation error (`INVALID_INPUT`, invalid UUID/date/pagination/sort/amount/idempotency key, or unexpected mass-assignment fields)
- `401 Unauthorized` — Unauthenticated, expired, or revoked session
- `403 Forbidden` — Unverified email, missing profile, suspended membership, insufficient RBAC permission, or cross-origin (`INVALID_ORIGIN`)
- `404 Not Found` — Order, receipt, or settlement batch not found inside active organization
- `405 Method Not Allowed` — Unsupported HTTP verb (includes `Allow` header; permanent `DELETE` is intentionally disallowed)
- `409 Conflict` — `WORKSPACE_SELECTION_REQUIRED`, `IDEMPOTENCY_KEY_CONFLICT`, `DUPLICATE_ORDER_REF`, `STALE_ORDER_VERSION`, `INVALID_ORDER_STATUS_TRANSITION`, `ORDER_CANCELLED_IMMUTABLE`, `ORDER_FULFILLED_FIELDS_LOCKED`, `ORDER_LINKED_TO_SHIPMENT_LOCKED`, `ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS`, `DUPLICATE_COURIER_CODE`, `DUPLICATE_COURIER_NAME`, `STALE_COURIER_VERSION`, `COURIER_INACTIVE`, `ORDER_CANCELLED_NOT_ELIGIBLE`, `ORDER_NOT_OPEN_FOR_SHIPMENT`, `ORDER_ALREADY_HAS_SHIPMENT`, `DUPLICATE_CONSIGNMENT_ID`, `STALE_SHIPMENT_VERSION`, `INVALID_SHIPMENT_STATUS_TRANSITION`, `SHIPMENT_CANCELLED_IMMUTABLE`, `SHIPMENT_FINALIZED_FIELDS_LOCKED`, `SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED`, `DUPLICATE_ACTIVE_ALLOCATION`, `RECEIPT_OVER_ALLOCATION`, `BATCH_OVER_ALLOCATION`, `COURIER_MISMATCH`, `BATCH_NON_POSITIVE_SETTLEMENT`
- `429 Too Many Requests` — `RATE_LIMIT_EXCEEDED` (includes `Retry-After`)
- `500` / `503` — Sanitized server or lock-timeout error

---

## 2. Read Endpoints

### `GET /api/dashboard/summary`
- **Permission:** `workspace:read` (all 5 active roles); `financial` block requires `reports:financial:read` (`OWNER`, `ADMIN`, `FINANCE`, `VIEWER`; `null` for `OPERATIONS`).
- **Response `data`:**
  - `organization`: `{ id, name, slug, currencyCode, timezone }`
  - `role`, `financialAccessGranted` (`boolean`)
  - `operational`: `{ ordersCount, shipmentsCount, activeCouriersCount, shipmentsByStatus }`
  - `financial` (`null` when unauthorized):
    - Counts: `settlementBatchesCount`, `settlementItemsCount`, `nonPositiveSettlementBatchesCount`, `recordedReceiptsCount`, `activeAllocationsCount`
    - Exact decimal strings (`string | null`): `expectedSettlementPoisha`/`Bdt`, `courierReportedSettlementPoisha`/`Bdt`, `recordedReceiptsPoisha`/`Bdt`, `allocatedToSettlementsPoisha`/`Bdt`, `unallocatedReceiptBalancePoisha`/`Bdt`, `signedSettlementVariancePoisha`/`Bdt`, `awaitingConfirmationPoisha`/`Bdt`

### `GET /api/orders`
- **Permission:** `orders:read` (all 5 active roles)
- **Query Params:** `page` (`1..1000`), `limit` (`1..100`), `status` (`OPEN|FULFILLED|CANCELLED`), `dateFrom`/`dateTo` (`YYYY-MM-DD`), `search` (max 100 chars, matches `externalOrderRef`, `customerName`, `customerPhone`), `sortBy` (`orderDate|createdAt|expectedCodPoisha|externalOrderRef`), `sortDir` (`asc|desc`).
- **Response `data`:** `{ items: OrderListItemDto[], summary: { totalCount, openCount, fulfilledCount, cancelledCount } }` plus `meta.pagination`. Each item includes `id`, `externalOrderRef`, `orderDate`, `currencyCode`, `expectedCodPoisha`, `expectedCodBdt`, `orderStatus`, `customerName`, `customerPhone`, `notes`, `rowVersion`, `linkedShipmentsCount`, role-aware `canEditFinancialFields`, role-aware `canCancel`, `createdAt`, `updatedAt`.

### `GET /api/orders/[id]`
- **Permission:** `orders:read` (all 5 active roles)
- **Response `data`:** `{ order: OrderDetailDto }` including `canEditOrder`, `canEditFinancialFields`, `canCancel`, and `linkedShipments[]` (`id`, `consignmentId`, `courierDisplayName`, `status`, `dispatchDate`, `statusDate`). Returns `404 ORDER_NOT_FOUND` for missing or cross-tenant IDs.

### `POST /api/orders`
- **Permission:** `orders:write` (`OWNER`, `ADMIN`, `OPERATIONS` ONLY; `403` for `FINANCE` and `VIEWER`)
- **Required Protection:** Same-origin `Origin` header (`403 INVALID_ORIGIN`), strict key allowlist (mass assignment of `organizationId`, `createdByUserId`, `orderStatus`, `rowVersion`, `role` rejected `400`), mandatory `idempotencyKey` (body or `Idempotency-Key` header, 8–128 chars).
- **Request Body:** `{ externalOrderRef, orderDate, expectedCodPoisha, customerName?, customerPhone?, notes?, idempotencyKey? }` (`expectedCodPoisha` is a non-negative integer decimal string in poisha).
- **Responses:** `201 Created` (`{ order, auditLogId, idempotentReplay: false }`), `200 OK` + `Idempotency-Replayed: true` on exact replay, `409 DUPLICATE_ORDER_REF` on case-insensitive tenant duplicate, `409 IDEMPOTENCY_KEY_CONFLICT` on payload mismatch.

### `PATCH /api/orders/[id]`
- **Permission:** `orders:write` (`OWNER`, `ADMIN`, `OPERATIONS` ONLY; `403` for `FINANCE` and `VIEWER`)
- **Required Protection:** Same-origin `Origin` header, strict key allowlist, mandatory positive integer `rowVersion` for optimistic concurrency (`409 STALE_ORDER_VERSION` if stale).
- **Mutable Fields:** `externalOrderRef?`, `orderDate?`, `expectedCodPoisha?` (locked `409` if `FULFILLED` or linked to shipments/settlements), `customerName?`, `customerPhone?`, `notes?`, `orderStatus?` (`OPEN -> FULFILLED` only; `CANCELLED` is terminal immutable `409`).
- **Response:** `200 OK` (`{ order, auditLogId }`) with incremented `rowVersion`.

### `POST /api/orders/[id]/cancel`
- **Permission:** `orders:write` (`OWNER`, `ADMIN`, `OPERATIONS` ONLY; `403` for `FINANCE` and `VIEWER`)
- **Required Protection:** Same-origin `Origin` header, strict key allowlist (`{ rowVersion, reason? }`), optimistic concurrency check (`409 STALE_ORDER_VERSION`).
- **Guards:** Permitted only for `OPEN` orders with zero linked shipments or settlement items (`409 ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS` or `409 INVALID_ORDER_STATUS_TRANSITION`). Permanent `DELETE /api/orders` and `DELETE /api/orders/[id]` return `405 Method Not Allowed`.
- **Response:** `200 OK` (`{ cancellation: { orderId, auditLogId, externalOrderRef, orderStatus: "CANCELLED", rowVersion, updatedAt } }`).

### `GET /api/couriers`
- **Permission:** `couriers:read` (all 5 active roles)
- **Query Params:** `page`, `limit`, `isActive` (`true|false`), `search` (matches `code`, `displayName`, `merchantAccountRef`), `sortBy` (`displayName|code|createdAt|isActive`), `sortDir`.
- **Response `data`:** `{ items: CourierDto[], summary: { totalCount, activeCount, inactiveCount } }` plus `meta.pagination`.

### `POST /api/couriers`
- **Permission:** `couriers:write` (`OWNER`, `ADMIN` ONLY; `403` for `OPERATIONS`, `FINANCE`, `VIEWER`)
- **Required Protection:** Same-origin `Origin` header, strict allowlist (`{ code, displayName, merchantAccountRef? }` — no API keys or rate cards accepted).
- **Responses:** `201 Created` (`{ courier, auditLogId }`), `409 DUPLICATE_COURIER_CODE`, `409 DUPLICATE_COURIER_NAME`.

### `GET /api/couriers/[id]` & `PATCH /api/couriers/[id]`
- **Permissions:** `GET` requires `couriers:read`; `PATCH` requires `couriers:write` (`OWNER`, `ADMIN` ONLY).
- **PATCH Body:** `{ rowVersion, code?, displayName?, merchantAccountRef?, isActive? }` (`409 STALE_COURIER_VERSION` on stale version). Deactivating (`isActive: false`) preserves historical shipments and blocks new shipment assignment (`409 COURIER_INACTIVE`). Permanent `DELETE` returns `405`.

### `GET /api/shipments`
- **Permission:** `shipments:read` (all 5 active roles)
- **Query Params:** `page`, `limit`, `status` (`DISPATCHED|DELIVERED|PARTIAL_DELIVERED|RETURNED|CANCELLED`), `courierId` (UUID), `orderId` (UUID), `dateFrom`/`dateTo`, `search` (consignment ID, order ref, or courier name), `sortBy` (`dispatchDate|createdAt|consignmentId|status`), `sortDir`.
- **Response `data`:** `{ items: ShipmentListItemDto[], summary: { totalCount, dispatchedCount, deliveredCount, partialDeliveredCount, returnedCount, cancelledCount } }` plus `meta.pagination`. Includes trusted `orderExpectedCodPoisha`/`Bdt`, `codCollectedPoisha`/`Bdt`, `dataSource` (`MANUAL|CSV_IMPORT`), `rowVersion`, `linkedSettlementItemsCount`, and role-aware capability flags.

### `POST /api/shipments`
- **Permission:** `shipments:write` (`OWNER`, `ADMIN`, `OPERATIONS` ONLY; `403` for `FINANCE`, `VIEWER`)
- **Required Protection:** Same-origin `Origin` header, strict allowlist (`{ orderId, courierId, consignmentId, dispatchDate, routeZone?, note?, idempotencyKey? }` — client COD/status/dataSource overrides rejected `400`), mandatory `idempotencyKey` (body or `Idempotency-Key` header).
- **Guards:** Locks parent `orders FOR UPDATE` and `couriers FOR UPDATE`. Requires `OPEN` order with 0 existing shipments (`409 ORDER_CANCELLED_NOT_ELIGIBLE`, `409 ORDER_NOT_OPEN_FOR_SHIPMENT`, `409 ORDER_ALREADY_HAS_SHIPMENT`) and active courier (`409 COURIER_INACTIVE`). Records `status = 'DISPATCHED'`, `dataSource = 'MANUAL'`, `codCollectedPoisha = "0"`.
- **Responses:** `201 Created` (`{ shipment, auditLogId, idempotentReplay: false }`), `200 OK` + `Idempotency-Replayed: true` on replay, `409 IDEMPOTENCY_KEY_CONFLICT`, `409 DUPLICATE_CONSIGNMENT_ID`.

### `GET /api/shipments/[id]` & `PATCH /api/shipments/[id]`
- **Permissions:** `GET` requires `shipments:read` (returns `ShipmentDetailDto` including audit-derived `history[]`); `PATCH` requires `shipments:write` (`OWNER`, `ADMIN`, `OPERATIONS`).
- **PATCH Body:** `{ rowVersion, consignmentId?, dispatchDate?, routeZone?, note? }`. `consignmentId` and `dispatchDate` are locked once finalized or settlement-linked (`409 SHIPMENT_FINALIZED_FIELDS_LOCKED` / `409 SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED`); `CANCELLED` shipments are completely immutable (`409 SHIPMENT_CANCELLED_IMMUTABLE`). Permanent `DELETE` returns `405`.

### `POST /api/shipments/[id]/status`
- **Permission:** `shipments:write` (`OWNER`, `ADMIN`, `OPERATIONS` ONLY)
- **Body:** `{ rowVersion, status: "DELIVERED"|"PARTIAL_DELIVERED"|"RETURNED"|"CANCELLED", statusDate, codCollectedPoisha?, note? }`.
- **Rules:** Valid ONLY from `DISPATCHED` with 0 linked `settlement_items` and `statusDate >= dispatchDate`. `DELIVERED` derives exact COD from the linked order (`400 SHIPMENT_COD_OVERRIDE_FORBIDDEN` on mismatch); `PARTIAL_DELIVERED` requires `0 <= codCollectedPoisha <= order.expectedCodPoisha`; `RETURNED`/`CANCELLED` record `"0"`. Manual `DELIVERED` is never proof of merchant payment receipt.

### `GET /api/settlements`
- **Permission:** `settlements:read` (`OWNER`, `ADMIN`, `FINANCE`, `VIEWER`; `403` for `OPERATIONS`)
- **Query Params:** `page`, `limit`, `status` (`OPEN|PARTIALLY_CONFIRMED|CONFIRMED|DISPUTED|CLOSED`), `courierId` (UUID), `dateFrom`/`dateTo`, `search` (batch ref), `sortBy` (`statementDate|periodEnd|createdAt|courierReportedSettlementPoisha|externalBatchRef`), `sortDir`.
- **Key Per-Batch Fields:** `expectedSettlementPoisha`/`Bdt` (`null` if 0 items), `courierReportedSettlementPoisha`/`Bdt`, `confirmedReceiptsPoisha`/`Bdt`, `awaitingConfirmationPoisha`/`Bdt` (`null` for non-positive batches), `signedSettlementVariancePoisha`/`Bdt` (`null` if expected unavailable).

### `GET /api/receipts`
- **Permission:** `receipts:read` (`OWNER`, `ADMIN`, `FINANCE`, `VIEWER`; `403` for `OPERATIONS`)
- **Query Params:** `page`, `limit`, `status` (`RECORDED|REVERSED`), `paymentChannel` (`BANK_TRANSFER|MFS|CASH|OTHER`), `courierId` (UUID), `dateFrom`/`dateTo`, `search` (reference), `sortBy` (`receivedDate|createdAt|amountPoisha|reference`), `sortDir`.
- **Key Per-Receipt Fields:** `amountPoisha`/`Bdt`, `allocatedPoisha`/`Bdt`, `remainingPoisha`/`Bdt`.

### `GET /api/receipt-allocations`
- **Permission:** `receipts:read` (`OWNER`, `ADMIN`, `FINANCE`, `VIEWER`; `403` for `OPERATIONS`)
- **Query Params:** `page`, `limit`, `status` (`ACTIVE|REVERSED`), `receiptId` (UUID), `settlementBatchId` (UUID), `sortBy` (`createdAt|allocatedPoisha`), `sortDir`.

---

## 3. Authenticated Financial Mutation Endpoint

### `POST /api/receipt-allocations`
- **Permission:** `receipts:allocate` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `403` for `OPERATIONS` and `VIEWER`)
- **Required Protection:** Same-origin `Origin` header (CSRF), `Content-Type: application/json`, mandatory `idempotencyKey` (body or `Idempotency-Key` header, 8–128 chars matching `[A-Za-z0-9._:-]`).
- **Request Body:**
  ```json
  {
    "receiptId": "11111111-1111-4111-8111-111111111111",
    "settlementBatchId": "22222222-2222-4222-8222-222222222222",
    "allocatedPoisha": "40000",
    "idempotencyKey": "alloc-2026-11-29-001"
  }
  ```
  - `allocatedPoisha` MUST be a strictly positive integer decimal string in poisha (no numbers/floats, no signs, within PostgreSQL `BIGINT` max).
  - Client-supplied `organizationId`, `userId`, or `role` fields are ignored; identity and workspace are derived strictly server-side.
- **Success Response (`201 Created`, or `200 OK` with `Idempotency-Replayed: true` on exact replay):**
  ```json
  {
    "ok": true,
    "requestId": "...",
    "data": {
      "allocation": {
        "allocationId": "...",
        "auditLogId": "...",
        "allocatedPoisha": "40000",
        "allocatedBdt": "400.00",
        "receiptTotalAllocatedPoisha": "40000",
        "receiptTotalAllocatedBdt": "400.00",
        "receiptRemainingPoisha": "60000",
        "receiptRemainingBdt": "600.00",
        "batchTotalAllocatedPoisha": "40000",
        "batchTotalAllocatedBdt": "400.00",
        "batchAwaitingConfirmationPoisha": "95000",
        "batchAwaitingConfirmationBdt": "950.00",
        "batchStatus": "PARTIALLY_CONFIRMED",
        "idempotentReplay": false
      }
    }
  }
  ```

---

## 4. Authenticated CSV Import Preview, Atomic Commit & History Endpoints (Steps 08B.1–08B.2)

### `POST /api/imports/preview`
- **Permission:** `imports:preview` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `403 FORBIDDEN` for `OPERATIONS` and `VIEWER`)
- **Database Write Guarantee:** **Strictly Read-Only.** Creates or modifies **zero** rows in any table.
- **Required Protection:**
  - Same-origin `Origin` header (`403 INVALID_ORIGIN` on mismatch)
  - Pre-body authentication & `imports:preview` RBAC check BEFORE reading upload bytes
  - `Content-Type: multipart/form-data` (`415 UNSUPPORTED_MEDIA_TYPE` otherwise)
  - Hard streaming byte cap (`5 MiB` CSV + `128 KiB` multipart headroom -> `413 PAYLOAD_TOO_LARGE` BEFORE buffering)
  - Strict multipart field allowlist: ONLY `file` (single file part), `courierId` (tenant UUID), and `adapterId` (`400 INVALID_INPUT` on any unexpected field or duplicate file part)
  - Per-user per-workspace rate limit: `20` preview requests per `60` seconds (`429 RATE_LIMIT_EXCEEDED` + `Retry-After`)
  - Unsupported HTTP methods (`GET`, `PUT`, `PATCH`, `DELETE`) return `405 METHOD_NOT_ALLOWED` with `Allow: POST`
- **Adapter & Synthetic Environment Policy (Fail-Closed):**
  - Real courier adapters (`PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, `PAPERFLY_SETTLEMENT`) return `400 ADAPTER_NOT_VALIDATED`.
  - `SYNTHETIC_TEST_V1` is **always** rejected when `NODE_ENV=production` (`403 SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`), requires `CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT=true` (`403 SYNTHETIC_IMPORT_NOT_ENABLED`), and requires the verified session `organization.id` UUID on the server-side allowlist (`403 WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT`).
- **Response (`200 OK`, `Cache-Control: private, no-store`, `Vary: Cookie`):**
  - Returns `{ ok: true, requestId, data: { preview } }` containing `previewOnly: true`, `commitSupported: true`, `commitEligible`, `commitBlockedReason`, `confirmationToken` (15-minute HMAC-SHA256 signed token issued ONLY when `commitEligible === true`), `confirmationExpiresAt`, `recordsPersistedCount: 0`, `sanitizedFilename`, `fileSha256`, `previewFingerprint`, `summary`, `courierReportedTotals`, `merchantExpectedTotals` (`feeScheduleStatus: "NOT_CONFIGURED"`, `expectedNetSettlementPoisha: null`), `fileIssues`, and classified `rows[]`.

### `POST /api/imports/commit`
- **Permission:** `imports:commit` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `403 FORBIDDEN` for `OPERATIONS` and `VIEWER`)
- **Required Protection:**
  - Same-origin `Origin` header (`403 INVALID_ORIGIN`), pre-body `imports:commit` RBAC check, `multipart/form-data` (`415`), streaming `5 MiB + 128 KiB` cap (`413`), rate limit (`10` commits / `60`s -> `429`), unsupported methods -> `405`.
  - Strict multipart allowlist: ONLY `file` (re-uploaded original CSV), `courierId`, `adapterId`, `confirmationToken`, and `idempotencyKey` (or `Idempotency-Key` header, 8–128 safe chars). Client-submitted normalized rows/totals are strictly rejected (`400`).
- **Verification & Atomic Persistence:**
  - Constant-time HMAC-SHA256 signature verification + strict `domainUserId`/`organizationId`/`courierId`/`adapterId` binding (`400 INVALID_CONFIRMATION_TOKEN`, `403 PREVIEW_TOKEN_CONTEXT_MISMATCH`).
  - Re-parses and re-validates original CSV bytes on the server; enforces exact file SHA-256 match (`400 PREVIEW_FILE_MISMATCH`), non-expired token for new commits (`400 PREVIEW_TOKEN_EXPIRED`), courier/shipment/event freshness (`409 STALE_PREVIEW`), all-or-nothing eligibility, and invokes `public.app_commit_csv_import(...)` (`clearcod_import_definer`).
  - Atomically writes `import_records`, `import_source_rows`, and `audit_logs` (`CSV_IMPORT_COMMITTED`) with **zero mutations** to `orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, or `receipt_allocations`.
- **Responses (`Cache-Control: private, no-store`, `Vary: Cookie`):**
  - `201 Created`: `{ ok: true, requestId, data: { receipt } }` (`idempotentReplay: false`).
  - `200 OK` + `Idempotency-Replayed: true`: exact actor + payload replay of previously committed `idempotencyKey`.
  - `409 Conflict`: `IDEMPOTENCY_KEY_CONFLICT`, `DUPLICATE_FILE_SHA256`, `DUPLICATE_BUSINESS_EVENT`, `CONFLICTING_SOURCE_DATA`, `LEGACY_SETTLEMENT_EVENT_CONFLICT`, or `STALE_PREVIEW`.

### `GET /api/imports`
- **Permission:** `imports:history:read` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `403` for `OPERATIONS` and `VIEWER`)
- **Query Params:** `page`, `limit` (`<= 100`, default `20`), `courierId` (UUID), `status` (`PENDING|PROCESSED|FAILED|SUPERSEDED`), `dateFrom`/`dateTo`, `search` (filename, adapter ID, SHA-256 prefix), `sortBy` (`createdAt|processedAt|rowCount|filename`), `sortDir`.
- **Response (`200 OK`, `Cache-Control: private, no-store`):** `{ ok: true, requestId, data: { imports, pagination } }`.

### `GET /api/imports/[id]`
- **Permission:** `imports:history:read` (`OWNER`, `ADMIN`, `FINANCE` ONLY)
- **Response:** `200 OK` `{ ok: true, requestId, data: { importRecord } }` for records inside the active tenant, or `404 IMPORT_NOT_FOUND` for unknown/cross-tenant IDs.

### `GET /api/imports/[id]/rows`
- **Permission:** `imports:history:read` (`OWNER`, `ADMIN`, `FINANCE` ONLY)
- **Query Params:** `page`, `limit`, `status` (`DISPATCHED|DELIVERED|PARTIAL_DELIVERED|RETURNED|CANCELLED`), `search` (consignment ref or statement ref), `sortBy` (`sourceRowNumber|consignmentRef|settlementDate|netSettlementPoisha`), `sortDir`.
- **Response:** `200 OK` `{ ok: true, requestId, data: { importRecordId, rows, pagination } }` with exact integer poisha strings + formatted BDT (preserving `null` vs `"0"` and negative nets), or `404 IMPORT_NOT_FOUND` for cross-tenant IDs.

---

## 5. Independent COD Reconciliation Preview Endpoint (Step 09A)

### `GET /api/reconciliation/preview`
- **Permission:** `reconciliation:read` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `403 FORBIDDEN` for `OPERATIONS` and `VIEWER`)
- **Database Write Guarantee:** **Strictly Read-Only.** Executes a single parameterized `SELECT` under `FORCE RLS` (`clearcod_app`). Creates or modifies **zero** rows in any table (`recordsPersistedCount: 0`, `readOnlyPreview: true`).
- **Required Protection:**
  - Authenticated verified session + active tenant membership + `reconciliation:read` RBAC check
  - Synthetic rule provider policy (fail-closed): always blocked when `NODE_ENV=production` (`403 SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`), requires `CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT=true` (`403 SYNTHETIC_IMPORT_NOT_ENABLED`), and requires the active tenant UUID on the server-side allowlist (`403 WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT`)
  - Per-user per-workspace rate limit: `60` preview requests per `60` seconds (`429 RATE_LIMIT_EXCEEDED` + `Retry-After`)
  - Unsupported HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`) return `405 METHOD_NOT_ALLOWED` with `Allow: GET`
  - Response headers: `Cache-Control: private, no-store`, `Vary: Cookie`, `X-Request-Id`
- **Query Params:**
  - `importId` (required UUID of a committed `PROCESSED` import in the active tenant; unknown or cross-tenant UUID returns `404 IMPORT_NOT_FOUND`)
  - `classification` (optional: `MATCHED_AMOUNT | POSITIVE_VARIANCE | NEGATIVE_VARIANCE | EXPECTED_AMOUNT_UNAVAILABLE | REPORTED_AMOUNT_UNAVAILABLE | REVIEW_REQUIRED`)
  - `search` (optional substring match on consignment ref, statement ref, or order ref)
  - `sortBy` (`sourceRowNumber | consignmentRef | expectedNetPoisha | reportedNetPoisha | signedVariancePoisha | classification`, default `sourceRowNumber`)
  - `sortDir` (`asc | desc`, default `asc`)
  - `page`, `limit` (`<= 100`, default `25`)
- **Response (`200 OK`):**
  - Returns `{ ok: true, requestId, data: { preview } }` including:
    - `readOnlyPreview: true`, `recordsPersistedCount: 0`, `syntheticTestNotice`, `varianceInterpretationNotice`, `paymentSeparationNotice`
    - `ruleProvider`: `{ providerId: "SYNTHETIC_FEE_RULES_V1", ruleSetVersion: "1.0.0", isSynthetic: true, formulaExpression }`
    - `importRecord` metadata & `summary`: `totalRows`, `classificationCounts`, `isComplete`, `completeTotals` (strictly `null` whenever any row is incomplete or requires review), and labeled `partialSubtotals`
    - `rows[]`: separate `independentExpected` and `courierReported` integer-poisha + formatted-BDT structures, exact `signedVariancePoisha`/`signedVarianceBdt`, `ruleProvenance`, `issues[]`, and `pagination`.
    - Step 09B additions on preview DTO: `inputFingerprint` (64-hex SHA-256), `previewToken` (15-minute HMAC-SHA256 token bound to actor, workspace, import, courier `rowVersion`, and `inputFingerprint`), `previewExpiresAt`, `alreadySavedRunId`, and `alreadySavedRunNumber`.

---

## 6. Persistent Reconciliation Snapshots & Discrepancy Review Endpoints (Step 09B)

All endpoints below enforce live verified session authentication, active workspace selection, synthetic workspace allowlisting (`403 SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION` in production; `403 WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT` for non-allowlisted workspaces), `Cache-Control: private, no-store`, `Vary: Cookie`, and `X-Request-Id`. `OPERATIONS`, `VIEWER`, and `SUSPENDED` memberships receive `403 FORBIDDEN`.

### `POST /api/reconciliation/runs`
- **Permission:** `reconciliation:write` (`OWNER`, `ADMIN`, `FINANCE` ONLY)
- **Required Protection:** Same-origin CSRF check (`Origin` / `Sec-Fetch-Site` -> `403 INVALID_ORIGIN`), `Content-Type: application/json` (`415`), `64 KiB` body cap (`413`), rate limit (`20` saves / `60`s -> `429`), strict JSON field allowlist (`importId`, `previewToken`, optional `expectedInputFingerprint`, `idempotencyKey` or `Idempotency-Key` header). Any client-submitted `rows`, `totals`, `classifications`, or identity fields return `400 INVALID_INPUT`.
- **Execution Semantics:** Recalculates all import rows on the server inside the authorized tenant transaction, rejects expired tokens (`409 PREVIEW_TOKEN_EXPIRED`) and stale previews (`409 STALE_PREVIEW`), acquires `FOR SHARE` locks on `couriers`, `shipments`, and `orders` inside `public.app_save_reconciliation_run(...)`, supersedes any prior `ACTIVE` run for that import while preserving history, creates discrepancy cases ONLY for non-matched rows, and writes an atomic `RECONCILIATION_RUN_SAVED` audit log.
- **Responses:**
  - `201 Created`: `{ ok: true, requestId, data: { receipt } }` (`idempotentReplay: false`, `isSyntheticTest: true`, `eligibleForRealSettlement: false`).
  - `200 OK` + `Idempotency-Replayed: true`: exact actor + payload replay.
  - `409 Conflict`: `IDEMPOTENCY_KEY_CONFLICT`, `DUPLICATE_RECONCILIATION_FINGERPRINT`, or `STALE_PREVIEW`.

### `GET /api/reconciliation/runs`
- **Permission:** `reconciliation:read` (`OWNER`, `ADMIN`, `FINANCE` ONLY)
- **Query Params:** `page`, `limit`, `importId` (UUID), `status` (`ALL | ACTIVE | SUPERSEDED`), `search` (filename, courier name, fingerprint), `sortBy` (`createdAt | runNumber | discrepancyCaseCount | totalSourceRows`), `sortDir`.
- **Response (`200 OK`):** `{ ok: true, requestId, data: { runs, activeOverview, syntheticTestNotice, varianceInterpretationNotice, paymentDisclaimerNotice }, meta: { pagination } }`. `activeOverview` excludes `SUPERSEDED` snapshots and keeps `activeCompleteRunsTotals` strictly separate from `activeIncompleteRunsPartialSubtotals`.

### `GET /api/reconciliation/runs/[id]`
- **Permission:** `reconciliation:read` (`OWNER`, `ADMIN`, `FINANCE` ONLY)
- **Query Params:** `page`, `limit`, `classification`, `search`, `sortBy`, `sortDir`.
- **Response:** `200 OK` `{ ok: true, requestId, data: { run, rows, ...notices }, meta: { pagination } }`, or `404 RECONCILIATION_RUN_NOT_FOUND` for unknown/cross-tenant IDs.

### `GET /api/discrepancies`
- **Permission:** `discrepancies:read` (`OWNER`, `ADMIN`, `FINANCE` ONLY)
- **Query Params:** `page`, `limit`, `reviewStatus` (`ALL | OPEN | IN_REVIEW | REVIEWED`), `classification` (`ALL | POSITIVE_VARIANCE | NEGATIVE_VARIANCE | EXPECTED_AMOUNT_UNAVAILABLE | REPORTED_AMOUNT_UNAVAILABLE | REVIEW_REQUIRED`), `reasonCategory`, `reconciliationRunId` (UUID), `importId` (UUID), `includeSuperseded` (`true | false`, default `false`), `search` (consignment ref, statement ref, latest note), `sortBy`, `sortDir`.
- **Response (`200 OK`):** `{ ok: true, requestId, data: { cases, statusCounts, ...notices }, meta: { pagination } }`.

### `GET /api/discrepancies/[id]`
- **Permission:** `discrepancies:read` (`OWNER`, `ADMIN`, `FINANCE` ONLY)
- **Response:** `200 OK` `{ ok: true, requestId, data: { discrepancy } }` containing frozen `calculationEvidence`, `runProvenance`, and chronological append-only `reviewEvents[]`, or `404 DISCREPANCY_CASE_NOT_FOUND`.

### `POST /api/discrepancies/[id]/review`
- **Permission:** `discrepancies:review` (`OWNER`, `ADMIN`, `FINANCE` ONLY)
- **Required Protection:** Same-origin CSRF check (`403 INVALID_ORIGIN`), `Content-Type: application/json` (`415`), `32 KiB` body cap (`413`), rate limit (`40` transitions / `60`s -> `429`), strict JSON allowlist (`action`, `rowVersion`, `reasonCategory`, `note`).
- **Supported Actions:** `START_REVIEW`, `ADD_NOTE` (note `>= 3` chars), `UPDATE_CATEGORY` (`reasonCategory` required), `MARK_REVIEWED` (note `>= 5` chars required), `REOPEN` (note `>= 5` chars required; transitions `REVIEWED -> OPEN`).
- **Responses:**
  - `200 OK`: `{ ok: true, requestId, data: { discrepancy, reviewEventId, auditLogId } }`.
  - `409 Conflict`: `STALE_ROW_VERSION`, `INVALID_REVIEW_TRANSITION`, or `DISCREPANCY_CASE_SUPERSEDED`.
  - Never modifies expected amounts, courier-reported amounts, receipts, shipments, settlements, or financial balances.

---

## 7. Secure Settlement Management Endpoints (Step 10A)

All endpoints enforce live verified session authentication, active workspace selection, `Cache-Control: private, no-store`, `Vary: Cookie`, and `X-Request-Id`. `OPERATIONS` and `SUSPENDED` memberships receive `403 FORBIDDEN`.

### `GET /api/settlements`
- **Permission:** `settlements:read` (`OWNER`, `ADMIN`, `FINANCE`, `VIEWER`; `403` for `OPERATIONS`)
- **Query Params:** `page`, `limit`, `status` (`OPEN | PARTIALLY_CONFIRMED | CONFIRMED | DISPUTED | CLOSED`), `provenanceClass` (`LEGACY_UNCLASSIFIED | SYNTHETIC_TEST`), `courierId` (UUID), `dateFrom`/`dateTo` (`YYYY-MM-DD`), `search` (`externalBatchRef`), `sortBy` (`statementDate | periodEnd | createdAt | courierReportedSettlementPoisha | externalBatchRef`), `sortDir` (`asc | desc`).
- **Response (`200 OK`):** `{ ok: true, requestId, data: { items: SettlementBatchDto[], syntheticTestNotice }, meta: { pagination } }`. Each item includes `provenanceClass`, `isSyntheticTest`, `eligibleForRealSettlement`, `sourceReconciliationRunId`, `importRecordId`, exact BIGINT poisha/BDT strings, and `awaitingConfirmationPoisha: null` for `SYNTHETIC_TEST` batches.

### `POST /api/settlements`
- **Permission:** `settlements:write` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `403` for `VIEWER` and `OPERATIONS`)
- **Required Protection:** Same-origin CSRF check (`403 INVALID_ORIGIN`), `Content-Type: application/json` (`415`), `16 KiB` body cap (`413`), rate limit (`20` creates / `60`s -> `429`), server synthetic allowlist & production fail-closed guard (`403 SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION` / `WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT`), strict JSON allowlist accepting **ONLY** `{ snapshotId, idempotencyKey }` (plus optional `Idempotency-Key` header). Any client-supplied items, amounts, totals, provenance flags, or identity fields return `400 INVALID_INPUT`.
- **Execution Semantics:** Calls `public.app_create_synthetic_settlement(...)` (`clearcod_settlement_definer`). Derives all items and exact BIGINT poisha totals exclusively from the immutable `ACTIVE` complete synthetic reconciliation snapshot, verifies single statement reference + settlement date grouping, verifies courier/shipment/order freshness under `FOR SHARE` locks, enforces cross-batch canonical business-event uniqueness, and atomically inserts `settlement_batches` (`provenance_class = 'SYNTHETIC_TEST'`, `eligible_for_real_settlement = false`), `settlement_items`, and `audit_logs` (`SETTLEMENT_SYNTHETIC_CREATED`).
- **Responses:**
  - `201 Created`: `{ ok: true, requestId, data: { receipt } }` (`idempotentReplay: false`, `provenanceClass: "SYNTHETIC_TEST"`, `isSyntheticTest: true`, `eligibleForRealSettlement: false`).
  - `200 OK` + `Idempotency-Replayed: true`: exact actor + payload replay.
  - `404 Not Found`: `SNAPSHOT_NOT_FOUND` (missing or cross-tenant snapshot).
  - `409 Conflict`: `IDEMPOTENCY_KEY_CONFLICT`, `SNAPSHOT_SUPERSEDED`, `SNAPSHOT_STALE`, `SETTLEMENT_ALREADY_EXISTS_FOR_SNAPSHOT`, `DUPLICATE_SOURCE_EVENT`, or `DUPLICATE_STATEMENT_REFERENCE`.
  - `422 Unprocessable Entity`: `SNAPSHOT_INCOMPLETE`, `UNSUPPORTED_STATEMENT_GROUPING`, `SNAPSHOT_CURRENCY_UNSUPPORTED`, `SYNTHETIC_SNAPSHOT_REQUIRED`, `SNAPSHOT_INTEGRITY_VIOLATION`, or `SETTLEMENT_AMOUNT_OVERFLOW`.

### `GET /api/settlements/[id]`
- **Permission:** `settlements:read` (`OWNER`, `ADMIN`, `FINANCE`, `VIEWER`; `403` for `OPERATIONS`)
- **Response (`200 OK`):** `{ ok: true, requestId, data: { settlement: SettlementBatchDetailDto } }` including courier metadata, reconciliation snapshot & import provenance, itemized `items[]` with exact BIGINT poisha breakdown and `businessEventKey`, read-only `allocations[]` (always empty for `SYNTHETIC_TEST`), and `auditLogs[]`. Returns `404 SETTLEMENT_NOT_FOUND` for unknown or cross-tenant IDs. Unsupported methods (`POST`, `PUT`, `PATCH`, `DELETE`) return `405 Method Not Allowed`.

---

## 8. Secure Merchant Receipt Management Endpoints (Step 10B)

All endpoints enforce live verified session authentication, active workspace selection, `Cache-Control: private, no-store`, `Vary: Cookie`, and `X-Request-Id`. `OPERATIONS` and `SUSPENDED` memberships receive `403 FORBIDDEN`.

### `GET /api/receipts`
- **Permission:** `receipts:read` (`OWNER`, `ADMIN`, `FINANCE`, `VIEWER`; `403` for `OPERATIONS`)
- **Query Params:** `page`, `limit`, `status` (`RECORDED | REVERSED`), `provenanceClass` (`LEGACY_UNCLASSIFIED | SYNTHETIC_TEST`), `paymentChannel` (`BANK_TRANSFER | MFS | CASH | OTHER`), `courierId` (UUID), `dateFrom`/`dateTo` (`YYYY-MM-DD`), `search` (`reference` or `transactionRef`), `sortBy` (`receivedDate | createdAt | amountPoisha | reference`), `sortDir` (`asc | desc`).
- **Response (`200 OK`):** `{ ok: true, requestId, data: { items: ReceiptRecordDto[], syntheticTestNotice }, meta: { pagination } }` including `provenanceClass`, `isSyntheticTest`, `eligibleForRealAllocation`, `transactionRef`, and exact BIGINT `amountPoisha`/`allocatedPoisha`/`remainingPoisha` strings.

### `POST /api/receipts`
- **Permission:** `receipts:write` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `403` for `VIEWER` and `OPERATIONS`)
- **Required Protection:** Same-origin CSRF check (`403 INVALID_ORIGIN`), `Content-Type: application/json` (`415`), `16 KiB` body cap (`413`), rate limit (`20` creates / `60`s -> `429`), server synthetic allowlist & production fail-closed guard (`403`), strict JSON allowlist (`courierId`, `reference`, `receivedDate`, `amountBdt` and/or `amountPoisha`, `paymentChannel`, optional `transactionRef`, optional `note`, `idempotencyKey` or `Idempotency-Key` header). Any client-supplied identity, status, allocated balance, or provenance fields return `400 INVALID_INPUT`.
- **Execution Semantics:** Parses monetary strings with pure `BigInt` arithmetic (zero floats), calls `public.app_create_synthetic_receipt(...)` (`clearcod_receipt_definer`), enforces active courier membership, case-insensitive active reference uniqueness, actor-bound idempotency, and atomically writes `public.receipts` (`provenance_class = 'SYNTHETIC_TEST'`, `eligible_for_real_allocation = false`) + `public.audit_logs` (`RECEIPT_SYNTHETIC_CREATED`).
- **Responses:**
  - `201 Created`: `{ ok: true, requestId, data: { receipt } }`.
  - `200 OK` + `Idempotency-Replayed: true`: exact actor + payload replay.
  - `404 Not Found`: `COURIER_NOT_FOUND`.
  - `409 Conflict`: `IDEMPOTENCY_KEY_CONFLICT`, `DUPLICATE_RECEIPT_REFERENCE`, or `COURIER_INACTIVE`.

### `GET /api/receipts/[id]`
- **Permission:** `receipts:read` (`OWNER`, `ADMIN`, `FINANCE`, `VIEWER`; `403` for `OPERATIONS`)
- **Response (`200 OK`):** `{ ok: true, requestId, data: { receipt: ReceiptDetailDto } }` including courier metadata, provenance notice, exact recorded/allocated/unallocated balances, read-only `allocations[]` (always empty for `SYNTHETIC_TEST`), and immutable `auditLogs[]`, or `404 RECEIPT_NOT_FOUND`. Unsupported methods (`POST`, `PUT`, `PATCH`, `DELETE`) return `405 Method Not Allowed`.


## Step 10C — Isolated Synthetic Receipt Allocation & Payment Reconciliation
- `GET /api/receipt-allocations`:
  - Supports optional `provenanceClass` (`LEGACY_UNCLASSIFIED` | `SYNTHETIC_TEST`), `status`, `receiptId`, `settlementBatchId`.
  - Returns `provenanceClass` and `isSyntheticTest` on every allocation row.
- `POST /api/receipt-allocations`:
  - Routes `SYNTHETIC_TEST ↔ SYNTHETIC_TEST` pairs through `public.app_allocate_synthetic_receipt_to_batch(...)` under `resolveServerSyntheticImportPolicy` (fail-closed `403` in production and unapproved workspaces).
  - Permanently rejects mixed-provenance pairs (`409 SYNTHETIC_RECEIPT_NOT_ALLOCATABLE` / `SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE`), zero/negative settlements (`409 BATCH_NON_POSITIVE_SETTLEMENT`), courier/currency mismatches (`409`), and over-allocations (`409`).
  - Returns `provenanceClass`, `isSyntheticTest`, and `syntheticTestNotice` (when synthetic).
  - Preserves untouched legacy `LEGACY_UNCLASSIFIED ↔ LEGACY_UNCLASSIFIED` allocations.
- `GET /api/settlements/[id]` & `GET /api/settlements`:
  - Eligible positive `SYNTHETIC_TEST` batches now report exact `awaitingConfirmationPoisha = reported − confirmed` (zero/negative remain `null`).
  - Signed settlement variance (`expected − reported`) is never altered by receipt allocations.


## Step 11 — Secure Financial Reports, Operational Analytics & CSV Export
All reporting endpoints are strictly read-only (`GET` only; `405` on mutations), run inside `REPEATABLE READ READ ONLY` tenant-scoped transactions, and return `Cache-Control: private, no-store`:
- `GET /api/reports/overview` (`reports:financial:read`): Financial KPIs, settlement trend, receipt summary, allocation activity, and discrepancy summary (only if caller also holds `discrepancies:read`).
- `GET /api/reports/settlements` (`reports:financial:read`): Paginated settlement cohort analysis by `statement_date` with separate expected/reported/variance/allocated/awaiting totals.
- `GET /api/reports/couriers` (`reports:financial:read`): Courier-wise financial comparison within selected provenance.
- `GET /api/reports/receipts` (`reports:financial:read`): Receipt-date cash records, payment channel breakdown, and current allocation balances.
- `GET /api/reports/outstanding` (`reports:financial:read`): Positive settlements with `awaitingConfirmation > 0` and `Asia/Dhaka` aging buckets (excludes zero/negative batches).
- `GET /api/reports/discrepancies` (`reports:financial:read` + `discrepancies:read`): Active non-superseded discrepancy cases from `ACTIVE` reconciliation snapshots (`OWNER`/`ADMIN`/`FINANCE` only).
- `GET /api/reports/shipments` (`reports:operational:read`): Operational shipment status breakdown, courier counts, dispatch-date trend, and paginated operational rows with **zero financial fields** (accessible to all 5 roles including `OPERATIONS`).
- `GET /api/reports/export` (`reports:export` + report-specific permission): Bounded UTF-8 CSV export (`max 5,000 rows`, `422 EXPORT_LIMIT_EXCEEDED` when exceeded) with CWE-1236 formula-injection neutralization via `sanitizeCsvExportCell`.
