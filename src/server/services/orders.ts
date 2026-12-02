import "server-only";

import { isValidUuid } from "@/lib/organizations/validation";
import {
  ORDER_STATUSES,
  type OrderStatus,
  type ParsedCancelOrderInput,
  type ParsedCreateOrderInput,
  type ParsedUpdateOrderInput,
} from "@/lib/orders/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import {
  ApiValidationError,
  buildPaginationMeta,
  escapeSqlLikePattern,
  parseAllowlistedSort,
  parseOptionalDateRange,
  parseOptionalEnumParam,
  parseOptionalSearchParam,
  parsePagination,
  type PaginationMeta,
} from "@/server/api/validation";
import { getAppDbPool } from "@/server/db/app-db";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
} from "@/server/db/poisha";
import {
  requireOrganizationPermission,
  withAuthorizedTenantTransaction,
} from "@/server/services/organization-context";

const ORDER_READ_LIMIT = 180;
const ORDER_WRITE_LIMIT = 60;
const WINDOW_MS = 60_000;

export type OrderServiceErrorCode =
  | "INVALID_PARAMETERS"
  | "ORDER_NOT_FOUND"
  | "DUPLICATE_ORDER_REF"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "STALE_ORDER_VERSION"
  | "INVALID_ORDER_STATUS_TRANSITION"
  | "ORDER_CANCELLED_IMMUTABLE"
  | "ORDER_FULFILLED_FIELDS_LOCKED"
  | "ORDER_LINKED_TO_SHIPMENT_LOCKED"
  | "ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "MEMBERSHIP_SUSPENDED"
  | "ORDER_SERVICE_ERROR";

export class OrderServiceError extends Error {
  readonly code: OrderServiceErrorCode;
  readonly statusCode: number;

  constructor(code: OrderServiceErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "OrderServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface OrderSummaryCounts {
  readonly totalCount: number;
  readonly openCount: number;
  readonly fulfilledCount: number;
  readonly cancelledCount: number;
}

export interface OrderListItemDto {
  readonly id: string;
  readonly externalOrderRef: string;
  readonly orderDate: string;
  readonly currencyCode: string;
  readonly expectedCodPoisha: string;
  readonly expectedCodBdt: string;
  readonly orderStatus: OrderStatus;
  readonly customerName: string | null;
  readonly customerPhone: string | null;
  readonly notes: string;
  readonly rowVersion: number;
  readonly linkedShipmentsCount: number;
  readonly canEditFinancialFields: boolean;
  readonly canCancel: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LinkedShipmentSummaryDto {
  readonly id: string;
  readonly consignmentId: string;
  readonly courierDisplayName: string;
  readonly status: string;
  readonly dispatchDate: string;
  readonly statusDate: string | null;
}

export interface OrderDetailDto extends OrderListItemDto {
  readonly canEditOrder: boolean;
  readonly linkedShipments: readonly LinkedShipmentSummaryDto[];
}

export interface CreatedOrderResult {
  readonly order: OrderListItemDto;
  readonly auditLogId: string;
  readonly idempotentReplay: boolean;
}

export interface UpdatedOrderResult {
  readonly order: OrderListItemDto;
  readonly auditLogId: string;
}

export interface CancelledOrderResult {
  readonly orderId: string;
  readonly auditLogId: string;
  readonly externalOrderRef: string;
  readonly orderStatus: "CANCELLED";
  readonly rowVersion: number;
  readonly updatedAt: string;
}

const ORDER_SORT_COLUMNS = {
  orderDate: "o.order_date",
  createdAt: "o.created_at",
  expectedCodPoisha: "o.expected_cod_poisha",
  externalOrderRef: "o.external_order_ref",
} as const;

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapPgOrderError(error: unknown): OrderServiceError {
  if (error instanceof OrderServiceError) {
    return error;
  }
  const pgErr = error as { code?: string; message?: string; constraint?: string } | null;
  const code = pgErr?.code ?? "";
  const msg = pgErr?.message ?? "";

  if (msg.includes("IDEMPOTENCY_KEY_CONFLICT")) {
    return new OrderServiceError(
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
      "This idempotency key was already used with a different order payload.",
    );
  }
  if (
    msg.includes("DUPLICATE_ORDER_REF") ||
    pgErr?.constraint === "orders_org_external_ref_lower_uidx" ||
    pgErr?.constraint === "orders_org_external_ref_uq"
  ) {
    return new OrderServiceError(
      "DUPLICATE_ORDER_REF",
      409,
      "An order with this reference already exists in your workspace.",
    );
  }
  if (code === "23505") {
    return new OrderServiceError(
      "DUPLICATE_ORDER_REF",
      409,
      "A conflicting order record already exists.",
    );
  }
  if (msg.includes("STALE_ORDER_VERSION") || code === "40001") {
    return new OrderServiceError(
      "STALE_ORDER_VERSION",
      409,
      "This order was modified by another session. Reload the latest version before saving.",
    );
  }
  if (msg.includes("ORDER_NOT_FOUND")) {
    return new OrderServiceError(
      "ORDER_NOT_FOUND",
      404,
      "Order not found in your active workspace.",
    );
  }
  if (msg.includes("ORDER_CANCELLED_IMMUTABLE")) {
    return new OrderServiceError(
      "ORDER_CANCELLED_IMMUTABLE",
      409,
      "Cancelled orders are final historical records and cannot be edited.",
    );
  }
  if (msg.includes("ORDER_FULFILLED_FIELDS_LOCKED")) {
    return new OrderServiceError(
      "ORDER_FULFILLED_FIELDS_LOCKED",
      409,
      "Order reference, date, and COD amount cannot be edited after fulfillment.",
    );
  }
  if (msg.includes("ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS")) {
    return new OrderServiceError(
      "ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS",
      409,
      "Orders linked to courier shipments or settlement records cannot be cancelled.",
    );
  }
  if (msg.includes("ORDER_LINKED_TO_SHIPMENT_LOCKED")) {
    return new OrderServiceError(
      "ORDER_LINKED_TO_SHIPMENT_LOCKED",
      409,
      "Order reference, date, and expected COD amount are locked once linked to a shipment.",
    );
  }
  if (msg.includes("INVALID_ORDER_STATUS_TRANSITION")) {
    return new OrderServiceError(
      "INVALID_ORDER_STATUS_TRANSITION",
      409,
      "This order status transition is not permitted.",
    );
  }
  if (msg.includes("MEMBERSHIP_SUSPENDED")) {
    return new OrderServiceError(
      "MEMBERSHIP_SUSPENDED",
      403,
      "Suspended members cannot manage orders.",
    );
  }
  if (msg.includes("EMAIL_NOT_VERIFIED") || msg.includes("DOMAIN_IDENTITY_MISSING")) {
    return new OrderServiceError(
      "UNAUTHORIZED",
      401,
      "Verified authentication and mapped profile are required.",
    );
  }
  if (
    msg.includes("INSUFFICIENT_PERMISSION") ||
    msg.includes("FORBIDDEN_ORGANIZATION") ||
    msg.includes("TENANT_CONTEXT_") ||
    code === "42501"
  ) {
    return new OrderServiceError(
      "FORBIDDEN",
      403,
      "You do not have permission to perform this order operation.",
    );
  }
  if (code === "22023") {
    return new OrderServiceError(
      "INVALID_PARAMETERS",
      400,
      "One or more order fields failed validation.",
    );
  }

  return new OrderServiceError(
    "ORDER_SERVICE_ERROR",
    500,
    "Unable to complete the order operation right now.",
  );
}

export async function listOrdersWithSummary(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly items: readonly OrderListItemDto[];
  readonly pagination: PaginationMeta;
  readonly summary: OrderSummaryCounts;
}> {
  const pagination = parsePagination(searchParams);
  const status = parseOptionalEnumParam(searchParams, "status", ORDER_STATUSES);
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(ORDER_SORT_COLUMNS) as Array<keyof typeof ORDER_SORT_COLUMNS>,
    "orderDate",
    "desc",
  );

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "orders:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:orders",
        key: `${session.authUserId}:${organization.id}`,
        limit: ORDER_READ_LIMIT,
        windowMs: WINDOW_MS,
      });

      // Workspace-wide order status summary (real counts for summary cards)
      const summaryRes = await client.query<{
        total_cnt: number;
        open_cnt: number;
        fulfilled_cnt: number;
        cancelled_cnt: number;
      }>(
        `SELECT count(*)::int AS total_cnt,
                count(*) FILTER (WHERE order_status = 'OPEN')::int AS open_cnt,
                count(*) FILTER (WHERE order_status = 'FULFILLED')::int AS fulfilled_cnt,
                count(*) FILTER (WHERE order_status = 'CANCELLED')::int AS cancelled_cnt
           FROM public.orders
          WHERE organization_id = $1`,
        [organization.id],
      );

      const summary: OrderSummaryCounts = {
        totalCount: summaryRes.rows[0]?.total_cnt ?? 0,
        openCount: summaryRes.rows[0]?.open_cnt ?? 0,
        fulfilledCount: summaryRes.rows[0]?.fulfilled_cnt ?? 0,
        cancelledCount: summaryRes.rows[0]?.cancelled_cnt ?? 0,
      };

      const conditions: string[] = ["o.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (status) {
        params.push(status);
        conditions.push(`o.order_status = $${params.length}`);
      }
      if (dateFrom) {
        params.push(dateFrom);
        conditions.push(`o.order_date >= $${params.length}::date`);
      }
      if (dateTo) {
        params.push(dateTo);
        conditions.push(`o.order_date <= $${params.length}::date`);
      }
      if (search) {
        params.push(`%${escapeSqlLikePattern(search)}%`);
        conditions.push(
          `(o.external_order_ref ILIKE $${params.length} ESCAPE '\\' OR COALESCE(o.customer_name, '') ILIKE $${params.length} ESCAPE '\\')`,
        );
      }

      const whereSql = conditions.join(" AND ");
      const countRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.orders AS o WHERE ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.cnt ?? 0;

      const sortColumn = ORDER_SORT_COLUMNS[sortBy];
      const sortDirectionSql = sortDir === "asc" ? "ASC" : "DESC";
      const listParams = [...params, pagination.limit, pagination.offset];

      const rowsRes = await client.query<{
        id: string;
        external_order_ref: string;
        order_date: string;
        currency_code: string;
        expected_cod_poisha: string;
        order_status: OrderStatus;
        customer_name: string | null;
        customer_phone: string | null;
        notes: string;
        row_version: number;
        linked_shipments_count: number;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `WITH paged_orders AS (
           SELECT o.id,
                  o.organization_id,
                  o.external_order_ref,
                  o.order_date,
                  o.currency_code,
                  o.expected_cod_poisha,
                  o.order_status,
                  o.customer_name,
                  o.customer_phone,
                  o.notes,
                  o.row_version,
                  o.created_at,
                  o.updated_at
             FROM public.orders AS o
            WHERE ${whereSql}
            ORDER BY ${sortColumn} ${sortDirectionSql}, o.id DESC
            LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
         ),
         ship_counts AS (
           SELECT s.order_id, count(*)::int AS cnt
             FROM public.shipments AS s
            WHERE s.organization_id = $1
              AND s.order_id IN (SELECT id FROM paged_orders)
            GROUP BY s.order_id
         )
         SELECT o.id,
                o.external_order_ref,
                o.order_date::text AS order_date,
                o.currency_code,
                o.expected_cod_poisha::text AS expected_cod_poisha,
                o.order_status,
                o.customer_name,
                o.customer_phone,
                o.notes,
                o.row_version,
                COALESCE(sc.cnt, 0)::int AS linked_shipments_count,
                o.created_at,
                o.updated_at
           FROM paged_orders AS o
           LEFT JOIN ship_counts AS sc
             ON sc.order_id = o.id
          ORDER BY ${sortColumn} ${sortDirectionSql}, o.id DESC`,
        listParams,
      );

      const items: OrderListItemDto[] = rowsRes.rows.map((r) => {
        const cod = parseDbBigIntPoisha(r.expected_cod_poisha, "expected_cod_poisha");
        const isOpen = r.order_status === "OPEN";
        const hasShipments = r.linked_shipments_count > 0;
        return {
          id: r.id,
          externalOrderRef: r.external_order_ref,
          orderDate: r.order_date,
          currencyCode: r.currency_code.trim(),
          expectedCodPoisha: cod.toString(),
          expectedCodBdt: formatExactBigIntPoishaToDecimal(cod),
          orderStatus: r.order_status,
          customerName: r.customer_name,
          customerPhone: r.customer_phone,
          notes: r.notes,
          rowVersion: r.row_version,
          linkedShipmentsCount: r.linked_shipments_count,
          canEditFinancialFields: isOpen && !hasShipments,
          canCancel: isOpen && !hasShipments,
          createdAt: toIsoString(r.created_at),
          updatedAt: toIsoString(r.updated_at),
        };
      });

      return {
        items,
        pagination: buildPaginationMeta(pagination, total),
        summary,
      };
    },
  );
}

export async function getOrderDetailById(
  requestHeaders: Headers,
  orderId: string,
): Promise<OrderDetailDto> {
  if (!isValidUuid(orderId)) {
    throw new ApiValidationError("Invalid order ID.", {
      id: "Order ID must be a valid UUID.",
    });
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "orders:read" },
    async ({ client, organization, membership, session }) => {
      await checkApiRateLimit({
        scope: "api:read:order-detail",
        key: `${session.authUserId}:${organization.id}`,
        limit: ORDER_READ_LIMIT,
        windowMs: WINDOW_MS,
      });

      const orderRes = await client.query<{
        id: string;
        external_order_ref: string;
        order_date: string;
        currency_code: string;
        expected_cod_poisha: string;
        order_status: OrderStatus;
        customer_name: string | null;
        customer_phone: string | null;
        notes: string;
        row_version: number;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT o.id,
                o.external_order_ref,
                o.order_date::text AS order_date,
                o.currency_code,
                o.expected_cod_poisha::text AS expected_cod_poisha,
                o.order_status,
                o.customer_name,
                o.customer_phone,
                o.notes,
                o.row_version,
                o.created_at,
                o.updated_at
           FROM public.orders AS o
          WHERE o.organization_id = $1
            AND o.id = $2
          LIMIT 1`,
        [organization.id, orderId],
      );

      const row = orderRes.rows[0];
      if (!row) {
        throw new OrderServiceError(
          "ORDER_NOT_FOUND",
          404,
          "Order not found in your active workspace.",
        );
      }

      // Operational shipment links only — never leaks unrelated settlement/receipt financials
      const shipsRes = await client.query<{
        id: string;
        consignment_id: string;
        courier_display_name: string;
        status: string;
        dispatch_date: string;
        status_date: string | null;
      }>(
        `SELECT s.id,
                s.consignment_id,
                c.display_name AS courier_display_name,
                s.status,
                s.dispatch_date::text AS dispatch_date,
                s.status_date::text AS status_date
           FROM public.shipments AS s
           JOIN public.couriers AS c
             ON c.organization_id = s.organization_id
            AND c.id = s.courier_id
          WHERE s.organization_id = $1
            AND s.order_id = $2
          ORDER BY s.dispatch_date DESC, s.id DESC
          LIMIT 50`,
        [organization.id, orderId],
      );

      const linkedShipments: LinkedShipmentSummaryDto[] = shipsRes.rows.map(
        (s) => ({
          id: s.id,
          consignmentId: s.consignment_id,
          courierDisplayName: s.courier_display_name,
          status: s.status,
          dispatchDate: s.dispatch_date,
          statusDate: s.status_date,
        }),
      );

      const cod = parseDbBigIntPoisha(
        row.expected_cod_poisha,
        "expected_cod_poisha",
      );
      const canWrite = roleHasPermission(membership.role, "orders:write");
      const isOpen = row.order_status === "OPEN";
      const hasShipments = linkedShipments.length > 0;

      return {
        id: row.id,
        externalOrderRef: row.external_order_ref,
        orderDate: row.order_date,
        currencyCode: row.currency_code.trim(),
        expectedCodPoisha: cod.toString(),
        expectedCodBdt: formatExactBigIntPoishaToDecimal(cod),
        orderStatus: row.order_status,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        notes: row.notes,
        rowVersion: row.row_version,
        linkedShipmentsCount: linkedShipments.length,
        canEditOrder: canWrite && row.order_status !== "CANCELLED",
        canEditFinancialFields: canWrite && isOpen && !hasShipments,
        canCancel: canWrite && isOpen && !hasShipments,
        linkedShipments,
        createdAt: toIsoString(row.created_at),
        updatedAt: toIsoString(row.updated_at),
      };
    },
  );
}

export async function createOrderForOrganization(
  requestHeaders: Headers,
  input: ParsedCreateOrderInput,
  requestId: string,
): Promise<CreatedOrderResult> {
  const ctx = await requireOrganizationPermission(requestHeaders, "orders:write");

  await checkApiRateLimit({
    scope: "api:write:orders-create",
    key: `${ctx.session.authUserId}:${ctx.organization.id}`,
    limit: ORDER_WRITE_LIMIT,
    windowMs: WINDOW_MS,
  });

  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_org_id', $1, true),
              set_config('lock_timeout', '5000ms', true),
              set_config('statement_timeout', '10000ms', true)`,
      [ctx.organization.id],
    );

    const res = await client.query<{
      order_id: string;
      audit_log_id: string;
      external_order_ref: string;
      order_date: string;
      currency_code: string;
      expected_cod_poisha: string;
      order_status: OrderStatus;
      customer_name: string | null;
      customer_phone: string | null;
      notes: string;
      row_version: number;
      created_at: Date | string;
      updated_at: Date | string;
      idempotent_replay: boolean;
    }>(
      `SELECT order_id,
              audit_log_id,
              external_order_ref,
              order_date::text AS order_date,
              currency_code,
              expected_cod_poisha::text AS expected_cod_poisha,
              order_status,
              customer_name,
              customer_phone,
              notes,
              row_version,
              created_at,
              updated_at,
              idempotent_replay
         FROM public.app_create_order($1, $2, $3, $4::date, $5::bigint, $6, $7, $8, $9, $10)`,
      [
        ctx.session.authUserId,
        ctx.organization.id,
        input.externalOrderRef,
        input.orderDate,
        input.expectedCodPoisha.toString(),
        input.customerName,
        input.customerPhone,
        input.notes,
        requestId,
        input.idempotencyKey,
      ],
    );

    await client.query("COMMIT");

    const row = res.rows[0];
    if (!row) {
      throw new OrderServiceError(
        "ORDER_SERVICE_ERROR",
        500,
        "Order creation gateway returned no record.",
      );
    }

    const cod = parseDbBigIntPoisha(
      row.expected_cod_poisha,
      "expected_cod_poisha",
    );

    return {
      order: {
        id: row.order_id,
        externalOrderRef: row.external_order_ref,
        orderDate: row.order_date,
        currencyCode: row.currency_code.trim(),
        expectedCodPoisha: cod.toString(),
        expectedCodBdt: formatExactBigIntPoishaToDecimal(cod),
        orderStatus: row.order_status,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        notes: row.notes,
        rowVersion: row.row_version,
        linkedShipmentsCount: 0,
        canEditFinancialFields: row.order_status === "OPEN",
        canCancel: row.order_status === "OPEN",
        createdAt: toIsoString(row.created_at),
        updatedAt: toIsoString(row.updated_at),
      },
      auditLogId: row.audit_log_id,
      idempotentReplay: Boolean(row.idempotent_replay),
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    throw mapPgOrderError(error);
  } finally {
    client.release();
  }
}

export async function updateOrderForOrganization(
  requestHeaders: Headers,
  orderId: string,
  input: ParsedUpdateOrderInput,
  requestId: string,
): Promise<UpdatedOrderResult> {
  if (!isValidUuid(orderId)) {
    throw new ApiValidationError("Invalid order ID.", {
      id: "Order ID must be a valid UUID.",
    });
  }

  const ctx = await requireOrganizationPermission(requestHeaders, "orders:write");

  await checkApiRateLimit({
    scope: "api:write:orders-update",
    key: `${ctx.session.authUserId}:${ctx.organization.id}`,
    limit: ORDER_WRITE_LIMIT,
    windowMs: WINDOW_MS,
  });

  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_org_id', $1, true),
              set_config('lock_timeout', '5000ms', true),
              set_config('statement_timeout', '10000ms', true)`,
      [ctx.organization.id],
    );

    const res = await client.query<{
      order_id: string;
      audit_log_id: string;
      external_order_ref: string;
      order_date: string;
      currency_code: string;
      expected_cod_poisha: string;
      order_status: OrderStatus;
      customer_name: string | null;
      customer_phone: string | null;
      notes: string;
      row_version: number;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `SELECT order_id,
              audit_log_id,
              external_order_ref,
              order_date::text AS order_date,
              currency_code,
              expected_cod_poisha::text AS expected_cod_poisha,
              order_status,
              customer_name,
              customer_phone,
              notes,
              row_version,
              created_at,
              updated_at
         FROM public.app_update_order($1, $2, $3, $4, $5, $6::date, $7::bigint, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        ctx.session.authUserId,
        ctx.organization.id,
        orderId,
        input.rowVersion,
        input.externalOrderRef ?? null,
        input.orderDate ?? null,
        input.expectedCodPoisha !== undefined
          ? input.expectedCodPoisha.toString()
          : null,
        input.customerNameSet,
        input.customerName,
        input.customerPhoneSet,
        input.customerPhone,
        input.notesSet,
        input.notes,
        input.orderStatus ?? null,
        requestId,
      ],
    );

    const shipCountRes = await client.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
         FROM public.shipments
        WHERE organization_id = $1 AND order_id = $2`,
      [ctx.organization.id, orderId],
    );

    await client.query("COMMIT");

    const row = res.rows[0];
    if (!row) {
      throw new OrderServiceError(
        "ORDER_SERVICE_ERROR",
        500,
        "Order update gateway returned no record.",
      );
    }

    const cod = parseDbBigIntPoisha(
      row.expected_cod_poisha,
      "expected_cod_poisha",
    );
    const linkedCount = shipCountRes.rows[0]?.cnt ?? 0;

    return {
      order: {
        id: row.order_id,
        externalOrderRef: row.external_order_ref,
        orderDate: row.order_date,
        currencyCode: row.currency_code.trim(),
        expectedCodPoisha: cod.toString(),
        expectedCodBdt: formatExactBigIntPoishaToDecimal(cod),
        orderStatus: row.order_status,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        notes: row.notes,
        rowVersion: row.row_version,
        linkedShipmentsCount: linkedCount,
        canEditFinancialFields: row.order_status === "OPEN" && linkedCount === 0,
        canCancel: row.order_status === "OPEN" && linkedCount === 0,
        createdAt: toIsoString(row.created_at),
        updatedAt: toIsoString(row.updated_at),
      },
      auditLogId: row.audit_log_id,
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    throw mapPgOrderError(error);
  } finally {
    client.release();
  }
}

export async function cancelOrderForOrganization(
  requestHeaders: Headers,
  orderId: string,
  input: ParsedCancelOrderInput,
  requestId: string,
): Promise<CancelledOrderResult> {
  if (!isValidUuid(orderId)) {
    throw new ApiValidationError("Invalid order ID.", {
      id: "Order ID must be a valid UUID.",
    });
  }

  const ctx = await requireOrganizationPermission(requestHeaders, "orders:write");

  await checkApiRateLimit({
    scope: "api:write:orders-cancel",
    key: `${ctx.session.authUserId}:${ctx.organization.id}`,
    limit: ORDER_WRITE_LIMIT,
    windowMs: WINDOW_MS,
  });

  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_org_id', $1, true),
              set_config('lock_timeout', '5000ms', true),
              set_config('statement_timeout', '10000ms', true)`,
      [ctx.organization.id],
    );

    const res = await client.query<{
      order_id: string;
      audit_log_id: string;
      external_order_ref: string;
      order_status: "CANCELLED";
      row_version: number;
      updated_at: Date | string;
    }>(
      `SELECT order_id,
              audit_log_id,
              external_order_ref,
              order_status,
              row_version,
              updated_at
         FROM public.app_cancel_order($1, $2, $3, $4, $5, $6)`,
      [
        ctx.session.authUserId,
        ctx.organization.id,
        orderId,
        input.rowVersion,
        input.reason,
        requestId,
      ],
    );

    await client.query("COMMIT");

    const row = res.rows[0];
    if (!row) {
      throw new OrderServiceError(
        "ORDER_SERVICE_ERROR",
        500,
        "Order cancellation gateway returned no record.",
      );
    }

    return {
      orderId: row.order_id,
      auditLogId: row.audit_log_id,
      externalOrderRef: row.external_order_ref,
      orderStatus: row.order_status,
      rowVersion: row.row_version,
      updatedAt: toIsoString(row.updated_at),
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    throw mapPgOrderError(error);
  } finally {
    client.release();
  }
}
