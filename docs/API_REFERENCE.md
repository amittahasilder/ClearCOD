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

## 4. Authenticated Read-Only CSV Import Preview Endpoint (Step 08B.1)

### `POST /api/imports/preview`
- **Permission:** `imports:preview` (`OWNER`, `ADMIN`, `FINANCE` ONLY; `403 FORBIDDEN` for `OPERATIONS` and `VIEWER`)
- **Database Write Guarantee:** **Strictly Read-Only.** Creates or modifies **zero** rows in `orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, `receipt_allocations`, or `import_records`. Import commit (`imports:commit`) is **not** available in Step 08B.1.
- **Required Protection:**
  - Same-origin `Origin` header (`403 INVALID_ORIGIN` on mismatch)
  - Pre-body authentication & `imports:preview` RBAC check BEFORE reading upload bytes
  - `Content-Type: multipart/form-data` (`415 UNSUPPORTED_MEDIA_TYPE` otherwise)
  - Hard streaming byte cap (`5 MiB` CSV + `128 KiB` multipart headroom -> `413 PAYLOAD_TOO_LARGE` BEFORE buffering)
  - Strict multipart field allowlist: ONLY `file` (single file part), `courierId` (tenant UUID), and `adapterId` (`400 INVALID_INPUT` on any unexpected field or duplicate file part)
  - Per-user per-workspace rate limit: `20` preview requests per `60` seconds (`429 RATE_LIMIT_EXCEEDED` + `Retry-After`)
  - Unsupported HTTP methods (`GET`, `PUT`, `PATCH`, `DELETE`) return `405 METHOD_NOT_ALLOWED` with `Allow: POST`
- **Adapter & Synthetic Environment Policy (Fail-Closed):**
  - Real courier adapters (`PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, `PAPERFLY_SETTLEMENT`) are explicitly unvalidated and return `400 ADAPTER_NOT_VALIDATED`.
  - `SYNTHETIC_TEST_V1` is **always** rejected when `NODE_ENV=production` (`403 SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION`), requires `CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT=true` (`403 SYNTHETIC_IMPORT_NOT_ENABLED`), and requires the verified session `organization.id` UUID on the server-side allowlist (`403 WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT`).
- **File & Parser Guards:**
  - Rejects forbidden extensions (`.xlsx`, `.xls`, `.zip`, `.exe`, `.pdf`, `.svg`, `.html`, etc. -> `400 UNSUPPORTED_FILE_TYPE`), binary/archive/spreadsheet magic headers (`PK\x03\x04`, OLE2, GZIP, `%PDF`, `MZ`, `ELF`, NUL bytes -> `400 UNSUPPORTED_BINARY_CONTENT`), non-UTF-8 / UTF-16 BOM (`400 UNSUPPORTED_ENCODING`), non-comma delimiters (`400 UNSUPPORTED_DELIMITER`), malformed RFC 4180 CSV (`400 MALFORMED_CSV`), and parser limits (`> 5,000` rows, `> 64` columns, `> 4,096` bytes/cell -> `413 CSV_RESOURCE_LIMIT_EXCEEDED`).
- **Response (`200 OK`, `Cache-Control: private, no-store`, `Vary: Cookie`):**
  - Returns `{ ok: true, requestId, data: { preview } }` containing `previewOnly: true`, `commitSupported: false`, `recordsPersistedCount: 0`, `sanitizedFilename`, `fileSha256`, `previewFingerprint`, `summary`, `courierReportedTotals` (exact integer poisha strings + formatted BDT), `merchantExpectedTotals` (`feeScheduleStatus: "NOT_CONFIGURED"`, `expectedNetSettlementPoisha: null`), `businessEventDedupeNotice`, `fileIssues`, and classified `rows[]`.
