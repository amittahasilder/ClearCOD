# ClearCOD — Core Business REST API Reference (Steps 07B–07C)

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
- `409 Conflict` — `WORKSPACE_SELECTION_REQUIRED`, `IDEMPOTENCY_KEY_CONFLICT`, `DUPLICATE_ORDER_REF`, `STALE_ORDER_VERSION`, `INVALID_ORDER_STATUS_TRANSITION`, `ORDER_CANCELLED_IMMUTABLE`, `ORDER_FULFILLED_FIELDS_LOCKED`, `ORDER_LINKED_TO_SHIPMENT_LOCKED`, `ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS`, `DUPLICATE_ACTIVE_ALLOCATION`, `RECEIPT_OVER_ALLOCATION`, `BATCH_OVER_ALLOCATION`, `COURIER_MISMATCH`, `BATCH_NON_POSITIVE_SETTLEMENT`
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

### `GET /api/shipments`
- **Permission:** `shipments:read` (all 5 active roles)
- **Query Params:** `page`, `limit`, `status` (`DISPATCHED|DELIVERED|PARTIAL_DELIVERED|RETURNED|CANCELLED`), `courierId` (UUID), `orderId` (UUID), `dateFrom`/`dateTo`, `search` (consignment ID), `sortBy` (`dispatchDate|createdAt|consignmentId|status`), `sortDir`.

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
