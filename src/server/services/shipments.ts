import "server-only";

import {
  SHIPMENT_STATUSES,
  type ParsedCreateShipmentInput,
  type ParsedTransitionShipmentStatusInput,
  type ParsedUpdateShipmentInput,
  type ShipmentDataSource,
  type ShipmentStatus,
} from "@/lib/logistics/validation";
import { isValidUuid } from "@/lib/organizations/validation";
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
  parseOptionalUuidParam,
  parsePagination,
  type PaginationMeta,
} from "@/server/api/validation";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
} from "@/server/db/poisha";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const SHIPMENT_READ_LIMIT = 180;
const SHIPMENT_WRITE_LIMIT = 60;
const WINDOW_MS = 60_000;

export type ShipmentServiceErrorCode =
  | "INVALID_PARAMETERS"
  | "SHIPMENT_NOT_FOUND"
  | "ORDER_NOT_FOUND"
  | "COURIER_NOT_FOUND"
  | "COURIER_INACTIVE"
  | "ORDER_CANCELLED_NOT_ELIGIBLE"
  | "ORDER_NOT_OPEN_FOR_SHIPMENT"
  | "ORDER_ALREADY_HAS_SHIPMENT"
  | "DUPLICATE_CONSIGNMENT_ID"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "STALE_SHIPMENT_VERSION"
  | "INVALID_SHIPMENT_STATUS_TRANSITION"
  | "SHIPMENT_CANCELLED_IMMUTABLE"
  | "SHIPMENT_FINALIZED_FIELDS_LOCKED"
  | "SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED"
  | "SHIPMENT_COD_OVERRIDE_FORBIDDEN"
  | "SHIPMENT_COD_EXCEEDS_ORDER_EXPECTED"
  | "INVALID_STATUS_DATE"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "MEMBERSHIP_SUSPENDED"
  | "SHIPMENT_SERVICE_ERROR";

export class ShipmentServiceError extends Error {
  readonly code: ShipmentServiceErrorCode;
  readonly statusCode: number;

  constructor(code: ShipmentServiceErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "ShipmentServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ShipmentSummaryCounts {
  readonly totalCount: number;
  readonly dispatchedCount: number;
  readonly deliveredCount: number;
  readonly partialDeliveredCount: number;
  readonly returnedCount: number;
  readonly cancelledCount: number;
}

export interface ShipmentListItemDto {
  readonly id: string;
  readonly orderId: string | null;
  readonly orderExternalRef: string | null;
  readonly orderExpectedCodPoisha: string | null;
  readonly orderExpectedCodBdt: string | null;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly courierIsActive: boolean;
  readonly consignmentId: string;
  readonly status: ShipmentStatus;
  readonly dispatchDate: string;
  readonly statusDate: string | null;
  readonly routeZone: string | null;
  readonly currencyCode: string;
  readonly codCollectedPoisha: string;
  readonly codCollectedBdt: string;
  readonly deliveryChargePoisha: string;
  readonly deliveryChargeBdt: string;
  readonly returnChargePoisha: string;
  readonly returnChargeBdt: string;
  readonly otherChargePoisha: string;
  readonly otherChargeBdt: string;
  readonly adjustmentPoisha: string;
  readonly adjustmentBdt: string;
  readonly dataSource: ShipmentDataSource;
  readonly note: string;
  readonly rowVersion: number;
  readonly linkedSettlementItemsCount: number;
  readonly canEditShipment: boolean;
  readonly canEditIdentityFields: boolean;
  readonly canTransitionStatus: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ShipmentHistoryEventDto {
  readonly id: string;
  readonly action: string;
  readonly createdAt: string;
  readonly fromStatus: string | null;
  readonly toStatus: string | null;
  readonly statusDate: string | null;
  readonly dataSource: string | null;
  readonly note: string | null;
}

export interface ShipmentDetailDto extends ShipmentListItemDto {
  readonly history: readonly ShipmentHistoryEventDto[];
}

export interface EligibleOrderOptionDto {
  readonly id: string;
  readonly externalOrderRef: string;
  readonly orderDate: string;
  readonly expectedCodPoisha: string;
  readonly expectedCodBdt: string;
  readonly customerName: string | null;
}

export interface CreatedShipmentResult {
  readonly shipment: ShipmentListItemDto;
  readonly auditLogId: string;
  readonly idempotentReplay: boolean;
}

export interface UpdatedShipmentResult {
  readonly shipment: ShipmentListItemDto;
  readonly auditLogId: string;
}

const SHIPMENT_SORT_COLUMNS = {
  dispatchDate: "s.dispatch_date",
  createdAt: "s.created_at",
  consignmentId: "s.consignment_id",
  status: "s.status",
} as const;

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapPgShipmentError(error: unknown): ShipmentServiceError {
  if (error instanceof ShipmentServiceError) return error;
  const pgErr = error as { code?: string; message?: string; constraint?: string } | null;
  const code = pgErr?.code ?? "";
  const msg = pgErr?.message ?? "";

  if (msg.includes("IDEMPOTENCY_KEY_CONFLICT")) {
    return new ShipmentServiceError(
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
      "This idempotency key was already used with a different shipment payload.",
    );
  }
  if (
    pgErr?.constraint === "shipments_org_courier_consignment_lower_uidx" ||
    pgErr?.constraint === "shipments_org_courier_consignment_uq"
  ) {
    return new ShipmentServiceError(
      "DUPLICATE_CONSIGNMENT_ID",
      409,
      "A shipment with this consignment reference already exists for this courier.",
    );
  }
  if (
    msg.includes("ORDER_ALREADY_HAS_SHIPMENT") ||
    pgErr?.constraint === "shipments_org_order_single_uidx"
  ) {
    return new ShipmentServiceError(
      "ORDER_ALREADY_HAS_SHIPMENT",
      409,
      "This order already has a linked shipment. The current MVP supports one shipment per order.",
    );
  }
  if (code === "23505") {
    return new ShipmentServiceError(
      "DUPLICATE_CONSIGNMENT_ID",
      409,
      "A conflicting shipment record already exists.",
    );
  }
  if (msg.includes("STALE_SHIPMENT_VERSION") || code === "40001") {
    return new ShipmentServiceError(
      "STALE_SHIPMENT_VERSION",
      409,
      "This shipment was modified by another session. Reload before saving.",
    );
  }
  if (msg.includes("SHIPMENT_NOT_FOUND")) {
    return new ShipmentServiceError(
      "SHIPMENT_NOT_FOUND",
      404,
      "Shipment not found in your active workspace.",
    );
  }
  if (msg.includes("ORDER_NOT_FOUND")) {
    return new ShipmentServiceError(
      "ORDER_NOT_FOUND",
      404,
      "Target order was not found in your active workspace.",
    );
  }
  if (msg.includes("COURIER_NOT_FOUND")) {
    return new ShipmentServiceError(
      "COURIER_NOT_FOUND",
      404,
      "Target courier was not found in your active workspace.",
    );
  }
  if (msg.includes("COURIER_INACTIVE")) {
    return new ShipmentServiceError(
      "COURIER_INACTIVE",
      409,
      "New shipments cannot be assigned to an inactive courier.",
    );
  }
  if (msg.includes("ORDER_CANCELLED_NOT_ELIGIBLE")) {
    return new ShipmentServiceError(
      "ORDER_CANCELLED_NOT_ELIGIBLE",
      409,
      "Cancelled orders cannot have shipments created.",
    );
  }
  if (msg.includes("ORDER_NOT_OPEN_FOR_SHIPMENT")) {
    return new ShipmentServiceError(
      "ORDER_NOT_OPEN_FOR_SHIPMENT",
      409,
      "Only OPEN orders without an existing shipment are eligible for dispatch.",
    );
  }
  if (msg.includes("SHIPMENT_CANCELLED_IMMUTABLE")) {
    return new ShipmentServiceError(
      "SHIPMENT_CANCELLED_IMMUTABLE",
      409,
      "Cancelled shipments are final historical records and cannot be edited.",
    );
  }
  if (msg.includes("SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED")) {
    return new ShipmentServiceError(
      "SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED",
      409,
      "Shipment identity, status, and financial inputs are locked because settlement records depend on them.",
    );
  }
  if (msg.includes("SHIPMENT_FINALIZED_FIELDS_LOCKED")) {
    return new ShipmentServiceError(
      "SHIPMENT_FINALIZED_FIELDS_LOCKED",
      409,
      "Consignment reference, dates, and COD amounts cannot be edited after delivery or return is recorded.",
    );
  }
  if (msg.includes("INVALID_SHIPMENT_STATUS_TRANSITION")) {
    return new ShipmentServiceError(
      "INVALID_SHIPMENT_STATUS_TRANSITION",
      409,
      "This shipment status transition is not permitted.",
    );
  }
  if (msg.includes("SHIPMENT_COD_OVERRIDE_FORBIDDEN")) {
    return new ShipmentServiceError(
      "SHIPMENT_COD_OVERRIDE_FORBIDDEN",
      400,
      "Full DELIVERED status derives exact COD from the linked order; use PARTIAL_DELIVERED for partial collection.",
    );
  }
  if (msg.includes("SHIPMENT_COD_EXCEEDS_ORDER_EXPECTED")) {
    return new ShipmentServiceError(
      "SHIPMENT_COD_EXCEEDS_ORDER_EXPECTED",
      400,
      "Collected COD amount cannot exceed the linked order's expected COD amount.",
    );
  }
  if (msg.includes("INVALID_STATUS_DATE") || pgErr?.constraint === "shipments_status_date_order_chk") {
    return new ShipmentServiceError(
      "INVALID_STATUS_DATE",
      400,
      "Delivery or return status date cannot be earlier than the dispatch date.",
    );
  }
  if (msg.includes("MEMBERSHIP_SUSPENDED")) {
    return new ShipmentServiceError(
      "MEMBERSHIP_SUSPENDED",
      403,
      "Suspended members cannot manage shipments.",
    );
  }
  if (msg.includes("EMAIL_NOT_VERIFIED") || msg.includes("DOMAIN_IDENTITY_MISSING")) {
    return new ShipmentServiceError(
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
    return new ShipmentServiceError(
      "FORBIDDEN",
      403,
      "You do not have permission to perform this shipment operation.",
    );
  }
  if (code === "22023") {
    return new ShipmentServiceError(
      "INVALID_PARAMETERS",
      400,
      "One or more shipment fields failed validation.",
    );
  }

  return new ShipmentServiceError(
    "SHIPMENT_SERVICE_ERROR",
    500,
    "Unable to complete the shipment operation right now.",
  );
}

function buildCapabilityFlags(
  canWrite: boolean,
  status: ShipmentStatus,
  linkedSettlementItemsCount: number,
) {
  const isDispatched = status === "DISPATCHED";
  const isCancelled = status === "CANCELLED";
  const hasSettlement = linkedSettlementItemsCount > 0;
  return {
    canEditShipment: canWrite && !isCancelled,
    canEditIdentityFields: canWrite && isDispatched && !hasSettlement,
    canTransitionStatus: canWrite && isDispatched && !hasSettlement,
  };
}

export async function listShipmentsWithSummary(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly items: readonly ShipmentListItemDto[];
  readonly summary: ShipmentSummaryCounts;
  readonly pagination: PaginationMeta;
}> {
  const pagination = parsePagination(searchParams);
  const status = parseOptionalEnumParam(searchParams, "status", SHIPMENT_STATUSES);
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const orderId = parseOptionalUuidParam(searchParams, "orderId");
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(SHIPMENT_SORT_COLUMNS) as Array<keyof typeof SHIPMENT_SORT_COLUMNS>,
    "dispatchDate",
    "desc",
  );

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "shipments:read" },
    async ({ client, organization, session, membership }) => {
      await checkApiRateLimit({
        scope: "api:read:shipments",
        key: `${session.authUserId}:${organization.id}`,
        limit: SHIPMENT_READ_LIMIT,
        windowMs: WINDOW_MS,
      });

      const canWrite = roleHasPermission(membership.role, "shipments:write");
      const conditions: string[] = ["s.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (status) {
        params.push(status);
        conditions.push(`s.status = $${params.length}`);
      }
      if (courierId) {
        params.push(courierId);
        conditions.push(`s.courier_id = $${params.length}`);
      }
      if (orderId) {
        params.push(orderId);
        conditions.push(`s.order_id = $${params.length}`);
      }
      if (dateFrom) {
        params.push(dateFrom);
        conditions.push(`s.dispatch_date >= $${params.length}::date`);
      }
      if (dateTo) {
        params.push(dateTo);
        conditions.push(`s.dispatch_date <= $${params.length}::date`);
      }
      if (search) {
        params.push(`%${escapeSqlLikePattern(search)}%`);
        conditions.push(
          `(s.consignment_id ILIKE $${params.length} ESCAPE '\\' OR COALESCE(o.external_order_ref, '') ILIKE $${params.length} ESCAPE '\\' OR c.display_name ILIKE $${params.length} ESCAPE '\\')`,
        );
      }

      const whereSql = conditions.join(" AND ");

      const [summaryRes, countRes] = await Promise.all([
        client.query<{
          total_cnt: number;
          dispatched_cnt: number;
          delivered_cnt: number;
          partial_cnt: number;
          returned_cnt: number;
          cancelled_cnt: number;
        }>(
          `SELECT count(*)::int AS total_cnt,
                  count(*) FILTER (WHERE status = 'DISPATCHED')::int AS dispatched_cnt,
                  count(*) FILTER (WHERE status = 'DELIVERED')::int AS delivered_cnt,
                  count(*) FILTER (WHERE status = 'PARTIAL_DELIVERED')::int AS partial_cnt,
                  count(*) FILTER (WHERE status = 'RETURNED')::int AS returned_cnt,
                  count(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled_cnt
             FROM public.shipments
            WHERE organization_id = $1`,
          [organization.id],
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt
             FROM public.shipments AS s
             JOIN public.couriers AS c
               ON c.organization_id = s.organization_id AND c.id = s.courier_id
             LEFT JOIN public.orders AS o
               ON o.organization_id = s.organization_id AND o.id = s.order_id
            WHERE ${whereSql}`,
          params,
        ),
      ]);

      const total = countRes.rows[0]?.cnt ?? 0;
      const summary: ShipmentSummaryCounts = {
        totalCount: summaryRes.rows[0]?.total_cnt ?? 0,
        dispatchedCount: summaryRes.rows[0]?.dispatched_cnt ?? 0,
        deliveredCount: summaryRes.rows[0]?.delivered_cnt ?? 0,
        partialDeliveredCount: summaryRes.rows[0]?.partial_cnt ?? 0,
        returnedCount: summaryRes.rows[0]?.returned_cnt ?? 0,
        cancelledCount: summaryRes.rows[0]?.cancelled_cnt ?? 0,
      };

      const sortColumn = SHIPMENT_SORT_COLUMNS[sortBy];
      const sortDirectionSql = sortDir === "asc" ? "ASC" : "DESC";
      const listParams = [...params, pagination.limit, pagination.offset];

      const rowsRes = await client.query<{
        id: string;
        order_id: string | null;
        order_external_ref: string | null;
        order_expected_cod_poisha: string | null;
        courier_id: string;
        courier_code: string;
        courier_display_name: string;
        courier_is_active: boolean;
        consignment_id: string;
        status: ShipmentStatus;
        dispatch_date: string;
        status_date: string | null;
        route_zone: string | null;
        currency_code: string;
        cod_collected_poisha: string;
        delivery_charge_poisha: string;
        return_charge_poisha: string;
        other_charge_poisha: string;
        adjustment_poisha: string;
        data_source: ShipmentDataSource;
        note: string;
        row_version: number;
        linked_settlement_items_count: number;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT s.id,
                s.order_id,
                o.external_order_ref AS order_external_ref,
                o.expected_cod_poisha::text AS order_expected_cod_poisha,
                s.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                c.is_active AS courier_is_active,
                s.consignment_id,
                s.status,
                s.dispatch_date::text AS dispatch_date,
                s.status_date::text AS status_date,
                s.route_zone,
                s.currency_code,
                s.cod_collected_poisha::text AS cod_collected_poisha,
                s.delivery_charge_poisha::text AS delivery_charge_poisha,
                s.return_charge_poisha::text AS return_charge_poisha,
                s.other_charge_poisha::text AS other_charge_poisha,
                s.adjustment_poisha::text AS adjustment_poisha,
                s.data_source,
                s.note,
                s.row_version,
                (
                  SELECT count(*)::int
                    FROM public.settlement_items AS si
                   WHERE si.organization_id = s.organization_id
                     AND si.shipment_id = s.id
                ) AS linked_settlement_items_count,
                s.created_at,
                s.updated_at
           FROM public.shipments AS s
           JOIN public.couriers AS c
             ON c.organization_id = s.organization_id AND c.id = s.courier_id
           LEFT JOIN public.orders AS o
             ON o.organization_id = s.organization_id AND o.id = s.order_id
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDirectionSql}, s.id DESC
          LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );

      const items: ShipmentListItemDto[] = rowsRes.rows.map((r) => {
        const orderCod =
          r.order_expected_cod_poisha !== null
            ? parseDbBigIntPoisha(r.order_expected_cod_poisha, "order_expected_cod_poisha")
            : null;
        const cod = parseDbBigIntPoisha(r.cod_collected_poisha, "cod_collected_poisha");
        const delivery = parseDbBigIntPoisha(r.delivery_charge_poisha, "delivery_charge_poisha");
        const ret = parseDbBigIntPoisha(r.return_charge_poisha, "return_charge_poisha");
        const other = parseDbBigIntPoisha(r.other_charge_poisha, "other_charge_poisha");
        const adj = parseDbBigIntPoisha(r.adjustment_poisha, "adjustment_poisha");
        const caps = buildCapabilityFlags(
          canWrite,
          r.status,
          r.linked_settlement_items_count,
        );
        return {
          id: r.id,
          orderId: r.order_id,
          orderExternalRef: r.order_external_ref,
          orderExpectedCodPoisha: orderCod !== null ? orderCod.toString() : null,
          orderExpectedCodBdt:
            orderCod !== null ? formatExactBigIntPoishaToDecimal(orderCod) : null,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          courierIsActive: r.courier_is_active,
          consignmentId: r.consignment_id,
          status: r.status,
          dispatchDate: r.dispatch_date,
          statusDate: r.status_date,
          routeZone: r.route_zone,
          currencyCode: r.currency_code.trim(),
          codCollectedPoisha: cod.toString(),
          codCollectedBdt: formatExactBigIntPoishaToDecimal(cod),
          deliveryChargePoisha: delivery.toString(),
          deliveryChargeBdt: formatExactBigIntPoishaToDecimal(delivery),
          returnChargePoisha: ret.toString(),
          returnChargeBdt: formatExactBigIntPoishaToDecimal(ret),
          otherChargePoisha: other.toString(),
          otherChargeBdt: formatExactBigIntPoishaToDecimal(other),
          adjustmentPoisha: adj.toString(),
          adjustmentBdt: formatExactBigIntPoishaToDecimal(adj),
          dataSource: r.data_source,
          note: r.note,
          rowVersion: r.row_version,
          linkedSettlementItemsCount: r.linked_settlement_items_count,
          ...caps,
          createdAt: toIsoString(r.created_at),
          updatedAt: toIsoString(r.updated_at),
        };
      });

      return {
        items,
        summary,
        pagination: buildPaginationMeta(pagination, total),
      };
    },
  );
}

export async function getShipmentDetailById(
  requestHeaders: Headers,
  shipmentId: string,
): Promise<ShipmentDetailDto> {
  if (!isValidUuid(shipmentId)) {
    throw new ApiValidationError("Invalid shipment identifier.", {
      id: "Must be a valid UUID.",
    });
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "shipments:read" },
    async ({ client, organization, session, membership }) => {
      await checkApiRateLimit({
        scope: "api:read:shipments",
        key: `${session.authUserId}:${organization.id}`,
        limit: SHIPMENT_READ_LIMIT,
        windowMs: WINDOW_MS,
      });

      const canWrite = roleHasPermission(membership.role, "shipments:write");

      const rowRes = await client.query<{
        id: string;
        order_id: string | null;
        order_external_ref: string | null;
        order_expected_cod_poisha: string | null;
        courier_id: string;
        courier_code: string;
        courier_display_name: string;
        courier_is_active: boolean;
        consignment_id: string;
        status: ShipmentStatus;
        dispatch_date: string;
        status_date: string | null;
        route_zone: string | null;
        currency_code: string;
        cod_collected_poisha: string;
        delivery_charge_poisha: string;
        return_charge_poisha: string;
        other_charge_poisha: string;
        adjustment_poisha: string;
        data_source: ShipmentDataSource;
        note: string;
        row_version: number;
        linked_settlement_items_count: number;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT s.id,
                s.order_id,
                o.external_order_ref AS order_external_ref,
                o.expected_cod_poisha::text AS order_expected_cod_poisha,
                s.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                c.is_active AS courier_is_active,
                s.consignment_id,
                s.status,
                s.dispatch_date::text AS dispatch_date,
                s.status_date::text AS status_date,
                s.route_zone,
                s.currency_code,
                s.cod_collected_poisha::text AS cod_collected_poisha,
                s.delivery_charge_poisha::text AS delivery_charge_poisha,
                s.return_charge_poisha::text AS return_charge_poisha,
                s.other_charge_poisha::text AS other_charge_poisha,
                s.adjustment_poisha::text AS adjustment_poisha,
                s.data_source,
                s.note,
                s.row_version,
                (
                  SELECT count(*)::int
                    FROM public.settlement_items AS si
                   WHERE si.organization_id = s.organization_id
                     AND si.shipment_id = s.id
                ) AS linked_settlement_items_count,
                s.created_at,
                s.updated_at
           FROM public.shipments AS s
           JOIN public.couriers AS c
             ON c.organization_id = s.organization_id AND c.id = s.courier_id
           LEFT JOIN public.orders AS o
             ON o.organization_id = s.organization_id AND o.id = s.order_id
          WHERE s.organization_id = $1
            AND s.id = $2`,
        [organization.id, shipmentId],
      );

      if (rowRes.rows.length === 0) {
        throw new ShipmentServiceError(
          "SHIPMENT_NOT_FOUND",
          404,
          "Shipment not found in your active workspace.",
        );
      }

      const r = rowRes.rows[0]!;
      const auditRes = await client.query<{
        id: string;
        action: string;
        after_state: Record<string, unknown> | null;
        created_at: Date | string;
      }>(
        `SELECT id, action, after_state, created_at
           FROM public.audit_logs
          WHERE organization_id = $1
            AND entity_type = 'shipment'
            AND entity_id = $2
          ORDER BY created_at DESC, id DESC
          LIMIT 50`,
        [organization.id, shipmentId],
      );

      const history: ShipmentHistoryEventDto[] = auditRes.rows.map((ev) => {
        const after = ev.after_state ?? {};
        return {
          id: ev.id,
          action: ev.action,
          createdAt: toIsoString(ev.created_at),
          fromStatus:
            typeof after.fromStatus === "string" ? after.fromStatus : null,
          toStatus:
            typeof after.toStatus === "string"
              ? after.toStatus
              : typeof after.status === "string"
                ? after.status
                : null,
          statusDate:
            typeof after.statusDate === "string"
              ? after.statusDate
              : typeof after.dispatchDate === "string"
                ? after.dispatchDate
                : null,
          dataSource:
            typeof after.dataSource === "string" ? after.dataSource : null,
          note: typeof after.note === "string" && after.note.trim() ? after.note : null,
        };
      });

      const orderCod =
        r.order_expected_cod_poisha !== null
          ? parseDbBigIntPoisha(r.order_expected_cod_poisha, "order_expected_cod_poisha")
          : null;
      const cod = parseDbBigIntPoisha(r.cod_collected_poisha, "cod_collected_poisha");
      const delivery = parseDbBigIntPoisha(r.delivery_charge_poisha, "delivery_charge_poisha");
      const ret = parseDbBigIntPoisha(r.return_charge_poisha, "return_charge_poisha");
      const other = parseDbBigIntPoisha(r.other_charge_poisha, "other_charge_poisha");
      const adj = parseDbBigIntPoisha(r.adjustment_poisha, "adjustment_poisha");
      const caps = buildCapabilityFlags(
        canWrite,
        r.status,
        r.linked_settlement_items_count,
      );

      return {
        id: r.id,
        orderId: r.order_id,
        orderExternalRef: r.order_external_ref,
        orderExpectedCodPoisha: orderCod !== null ? orderCod.toString() : null,
        orderExpectedCodBdt:
          orderCod !== null ? formatExactBigIntPoishaToDecimal(orderCod) : null,
        courierId: r.courier_id,
        courierCode: r.courier_code,
        courierDisplayName: r.courier_display_name,
        courierIsActive: r.courier_is_active,
        consignmentId: r.consignment_id,
        status: r.status,
        dispatchDate: r.dispatch_date,
        statusDate: r.status_date,
        routeZone: r.route_zone,
        currencyCode: r.currency_code.trim(),
        codCollectedPoisha: cod.toString(),
        codCollectedBdt: formatExactBigIntPoishaToDecimal(cod),
        deliveryChargePoisha: delivery.toString(),
        deliveryChargeBdt: formatExactBigIntPoishaToDecimal(delivery),
        returnChargePoisha: ret.toString(),
        returnChargeBdt: formatExactBigIntPoishaToDecimal(ret),
        otherChargePoisha: other.toString(),
        otherChargeBdt: formatExactBigIntPoishaToDecimal(other),
        adjustmentPoisha: adj.toString(),
        adjustmentBdt: formatExactBigIntPoishaToDecimal(adj),
        dataSource: r.data_source,
        note: r.note,
        rowVersion: r.row_version,
        linkedSettlementItemsCount: r.linked_settlement_items_count,
        ...caps,
        createdAt: toIsoString(r.created_at),
        updatedAt: toIsoString(r.updated_at),
        history,
      };
    },
  );
}

export async function listEligibleOrdersForShipment(
  requestHeaders: Headers,
): Promise<readonly EligibleOrderOptionDto[]> {
  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "shipments:write" },
    async ({ client, organization }) => {
      const res = await client.query<{
        id: string;
        external_order_ref: string;
        order_date: string;
        expected_cod_poisha: string;
        customer_name: string | null;
      }>(
        `SELECT o.id,
                o.external_order_ref,
                o.order_date::text AS order_date,
                o.expected_cod_poisha::text AS expected_cod_poisha,
                o.customer_name
           FROM public.orders AS o
          WHERE o.organization_id = $1
            AND o.order_status = 'OPEN'
            AND NOT EXISTS (
              SELECT 1
                FROM public.shipments AS s
               WHERE s.organization_id = o.organization_id
                 AND s.order_id = o.id
            )
          ORDER BY o.order_date DESC, o.created_at DESC
          LIMIT 200`,
        [organization.id],
      );

      return res.rows.map((r) => {
        const cod = parseDbBigIntPoisha(r.expected_cod_poisha, "expected_cod_poisha");
        return {
          id: r.id,
          externalOrderRef: r.external_order_ref,
          orderDate: r.order_date,
          expectedCodPoisha: cod.toString(),
          expectedCodBdt: formatExactBigIntPoishaToDecimal(cod),
          customerName: r.customer_name,
        };
      });
    },
  );
}

export async function createShipmentForOrganization(
  requestHeaders: Headers,
  input: ParsedCreateShipmentInput,
  requestId: string,
): Promise<CreatedShipmentResult> {
  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "shipments:write" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:write:shipments",
        key: `${session.authUserId}:${organization.id}`,
        limit: SHIPMENT_WRITE_LIMIT,
        windowMs: WINDOW_MS,
      });

      try {
        const res = await client.query<{
          shipment_id: string;
          audit_log_id: string;
          order_id: string;
          order_external_ref: string;
          order_expected_cod_poisha: string;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          consignment_id: string;
          status: ShipmentStatus;
          dispatch_date: string;
          status_date: string | null;
          route_zone: string | null;
          currency_code: string;
          cod_collected_poisha: string;
          data_source: ShipmentDataSource;
          note: string;
          row_version: number;
          created_at: Date | string;
          updated_at: Date | string;
          idempotent_replay: boolean;
        }>(
          `SELECT shipment_id, audit_log_id, order_id, order_external_ref,
                  order_expected_cod_poisha::text AS order_expected_cod_poisha,
                  courier_id, courier_code, courier_display_name, consignment_id,
                  status, dispatch_date::text AS dispatch_date, status_date::text AS status_date,
                  route_zone, currency_code, cod_collected_poisha::text AS cod_collected_poisha,
                  data_source, note, row_version, created_at, updated_at, idempotent_replay
             FROM public.app_create_shipment($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10)`,
          [
            session.authUserId,
            organization.id,
            input.orderId,
            input.courierId,
            input.consignmentId,
            input.dispatchDate,
            input.routeZone,
            input.note,
            requestId,
            input.idempotencyKey,
          ],
        );

        const r = res.rows[0]!;
        const orderCod = parseDbBigIntPoisha(
          r.order_expected_cod_poisha,
          "order_expected_cod_poisha",
        );
        const cod = parseDbBigIntPoisha(r.cod_collected_poisha, "cod_collected_poisha");
        const caps = buildCapabilityFlags(true, r.status, 0);

        return {
          shipment: {
            id: r.shipment_id,
            orderId: r.order_id,
            orderExternalRef: r.order_external_ref,
            orderExpectedCodPoisha: orderCod.toString(),
            orderExpectedCodBdt: formatExactBigIntPoishaToDecimal(orderCod),
            courierId: r.courier_id,
            courierCode: r.courier_code,
            courierDisplayName: r.courier_display_name,
            courierIsActive: true,
            consignmentId: r.consignment_id,
            status: r.status,
            dispatchDate: r.dispatch_date,
            statusDate: r.status_date,
            routeZone: r.route_zone,
            currencyCode: r.currency_code.trim(),
            codCollectedPoisha: cod.toString(),
            codCollectedBdt: formatExactBigIntPoishaToDecimal(cod),
            deliveryChargePoisha: "0",
            deliveryChargeBdt: "0.00",
            returnChargePoisha: "0",
            returnChargeBdt: "0.00",
            otherChargePoisha: "0",
            otherChargeBdt: "0.00",
            adjustmentPoisha: "0",
            adjustmentBdt: "0.00",
            dataSource: r.data_source,
            note: r.note,
            rowVersion: r.row_version,
            linkedSettlementItemsCount: 0,
            ...caps,
            createdAt: toIsoString(r.created_at),
            updatedAt: toIsoString(r.updated_at),
          },
          auditLogId: r.audit_log_id,
          idempotentReplay: r.idempotent_replay,
        };
      } catch (err) {
        throw mapPgShipmentError(err);
      }
    },
  );
}

export async function updateShipmentForOrganization(
  requestHeaders: Headers,
  shipmentId: string,
  input: ParsedUpdateShipmentInput,
  requestId: string,
): Promise<UpdatedShipmentResult> {
  if (!isValidUuid(shipmentId)) {
    throw new ApiValidationError("Invalid shipment identifier.", {
      id: "Must be a valid UUID.",
    });
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "shipments:write" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:write:shipments",
        key: `${session.authUserId}:${organization.id}`,
        limit: SHIPMENT_WRITE_LIMIT,
        windowMs: WINDOW_MS,
      });

      try {
        const res = await client.query<{
          shipment_id: string;
          audit_log_id: string;
          order_id: string | null;
          order_external_ref: string | null;
          order_expected_cod_poisha: string | null;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          consignment_id: string;
          status: ShipmentStatus;
          dispatch_date: string;
          status_date: string | null;
          route_zone: string | null;
          currency_code: string;
          cod_collected_poisha: string;
          data_source: ShipmentDataSource;
          note: string;
          row_version: number;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT shipment_id, audit_log_id, order_id, order_external_ref,
                  order_expected_cod_poisha::text AS order_expected_cod_poisha,
                  courier_id, courier_code, courier_display_name, consignment_id,
                  status, dispatch_date::text AS dispatch_date, status_date::text AS status_date,
                  route_zone, currency_code, cod_collected_poisha::text AS cod_collected_poisha,
                  data_source, note, row_version, created_at, updated_at
             FROM public.app_update_shipment($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11)`,
          [
            session.authUserId,
            organization.id,
            shipmentId,
            input.rowVersion,
            input.consignmentId ?? null,
            input.dispatchDate ?? null,
            input.routeZoneSet,
            input.routeZone,
            input.noteSet,
            input.note,
            requestId,
          ],
        );

        const r = res.rows[0]!;
        const extra = await client.query<{
          courier_is_active: boolean;
          settlement_cnt: number;
          delivery_charge_poisha: string;
          return_charge_poisha: string;
          other_charge_poisha: string;
          adjustment_poisha: string;
        }>(
          `SELECT c.is_active AS courier_is_active,
                  (SELECT count(*)::int FROM public.settlement_items si WHERE si.organization_id = s.organization_id AND si.shipment_id = s.id) AS settlement_cnt,
                  s.delivery_charge_poisha::text,
                  s.return_charge_poisha::text,
                  s.other_charge_poisha::text,
                  s.adjustment_poisha::text
             FROM public.shipments s
             JOIN public.couriers c ON c.organization_id = s.organization_id AND c.id = s.courier_id
            WHERE s.organization_id = $1 AND s.id = $2`,
          [organization.id, shipmentId],
        );
        const ex = extra.rows[0]!;
        const orderCod =
          r.order_expected_cod_poisha !== null
            ? parseDbBigIntPoisha(r.order_expected_cod_poisha, "order_expected_cod_poisha")
            : null;
        const cod = parseDbBigIntPoisha(r.cod_collected_poisha, "cod_collected_poisha");
        const delivery = parseDbBigIntPoisha(ex.delivery_charge_poisha, "delivery_charge_poisha");
        const ret = parseDbBigIntPoisha(ex.return_charge_poisha, "return_charge_poisha");
        const other = parseDbBigIntPoisha(ex.other_charge_poisha, "other_charge_poisha");
        const adj = parseDbBigIntPoisha(ex.adjustment_poisha, "adjustment_poisha");
        const caps = buildCapabilityFlags(true, r.status, ex.settlement_cnt);

        return {
          shipment: {
            id: r.shipment_id,
            orderId: r.order_id,
            orderExternalRef: r.order_external_ref,
            orderExpectedCodPoisha: orderCod !== null ? orderCod.toString() : null,
            orderExpectedCodBdt:
              orderCod !== null ? formatExactBigIntPoishaToDecimal(orderCod) : null,
            courierId: r.courier_id,
            courierCode: r.courier_code,
            courierDisplayName: r.courier_display_name,
            courierIsActive: ex.courier_is_active,
            consignmentId: r.consignment_id,
            status: r.status,
            dispatchDate: r.dispatch_date,
            statusDate: r.status_date,
            routeZone: r.route_zone,
            currencyCode: r.currency_code.trim(),
            codCollectedPoisha: cod.toString(),
            codCollectedBdt: formatExactBigIntPoishaToDecimal(cod),
            deliveryChargePoisha: delivery.toString(),
            deliveryChargeBdt: formatExactBigIntPoishaToDecimal(delivery),
            returnChargePoisha: ret.toString(),
            returnChargeBdt: formatExactBigIntPoishaToDecimal(ret),
            otherChargePoisha: other.toString(),
            otherChargeBdt: formatExactBigIntPoishaToDecimal(other),
            adjustmentPoisha: adj.toString(),
            adjustmentBdt: formatExactBigIntPoishaToDecimal(adj),
            dataSource: r.data_source,
            note: r.note,
            rowVersion: r.row_version,
            linkedSettlementItemsCount: ex.settlement_cnt,
            ...caps,
            createdAt: toIsoString(r.created_at),
            updatedAt: toIsoString(r.updated_at),
          },
          auditLogId: r.audit_log_id,
        };
      } catch (err) {
        throw mapPgShipmentError(err);
      }
    },
  );
}

export async function transitionShipmentStatusForOrganization(
  requestHeaders: Headers,
  shipmentId: string,
  input: ParsedTransitionShipmentStatusInput,
  requestId: string,
): Promise<UpdatedShipmentResult> {
  if (!isValidUuid(shipmentId)) {
    throw new ApiValidationError("Invalid shipment identifier.", {
      id: "Must be a valid UUID.",
    });
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "shipments:write" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:write:shipments",
        key: `${session.authUserId}:${organization.id}`,
        limit: SHIPMENT_WRITE_LIMIT,
        windowMs: WINDOW_MS,
      });

      try {
        const res = await client.query<{
          shipment_id: string;
          audit_log_id: string;
          order_id: string | null;
          order_external_ref: string | null;
          order_expected_cod_poisha: string | null;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          consignment_id: string;
          status: ShipmentStatus;
          dispatch_date: string;
          status_date: string | null;
          route_zone: string | null;
          currency_code: string;
          cod_collected_poisha: string;
          data_source: ShipmentDataSource;
          note: string;
          row_version: number;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT shipment_id, audit_log_id, order_id, order_external_ref,
                  order_expected_cod_poisha::text AS order_expected_cod_poisha,
                  courier_id, courier_code, courier_display_name, consignment_id,
                  status, dispatch_date::text AS dispatch_date, status_date::text AS status_date,
                  route_zone, currency_code, cod_collected_poisha::text AS cod_collected_poisha,
                  data_source, note, row_version, created_at, updated_at
             FROM public.app_transition_shipment_status($1, $2, $3, $4, $5, $6::date, $7::bigint, $8, $9)`,
          [
            session.authUserId,
            organization.id,
            shipmentId,
            input.rowVersion,
            input.status,
            input.statusDate,
            input.codCollectedPoisha !== null ? input.codCollectedPoisha.toString() : null,
            input.note,
            requestId,
          ],
        );

        const r = res.rows[0]!;
        const extra = await client.query<{
          courier_is_active: boolean;
          settlement_cnt: number;
        }>(
          `SELECT c.is_active AS courier_is_active,
                  (SELECT count(*)::int FROM public.settlement_items si WHERE si.organization_id = s.organization_id AND si.shipment_id = s.id) AS settlement_cnt
             FROM public.shipments s
             JOIN public.couriers c ON c.organization_id = s.organization_id AND c.id = s.courier_id
            WHERE s.organization_id = $1 AND s.id = $2`,
          [organization.id, shipmentId],
        );
        const ex = extra.rows[0]!;
        const orderCod =
          r.order_expected_cod_poisha !== null
            ? parseDbBigIntPoisha(r.order_expected_cod_poisha, "order_expected_cod_poisha")
            : null;
        const cod = parseDbBigIntPoisha(r.cod_collected_poisha, "cod_collected_poisha");
        const caps = buildCapabilityFlags(true, r.status, ex.settlement_cnt);

        return {
          shipment: {
            id: r.shipment_id,
            orderId: r.order_id,
            orderExternalRef: r.order_external_ref,
            orderExpectedCodPoisha: orderCod !== null ? orderCod.toString() : null,
            orderExpectedCodBdt:
              orderCod !== null ? formatExactBigIntPoishaToDecimal(orderCod) : null,
            courierId: r.courier_id,
            courierCode: r.courier_code,
            courierDisplayName: r.courier_display_name,
            courierIsActive: ex.courier_is_active,
            consignmentId: r.consignment_id,
            status: r.status,
            dispatchDate: r.dispatch_date,
            statusDate: r.status_date,
            routeZone: r.route_zone,
            currencyCode: r.currency_code.trim(),
            codCollectedPoisha: cod.toString(),
            codCollectedBdt: formatExactBigIntPoishaToDecimal(cod),
            deliveryChargePoisha: "0",
            deliveryChargeBdt: "0.00",
            returnChargePoisha: "0",
            returnChargeBdt: "0.00",
            otherChargePoisha: "0",
            otherChargeBdt: "0.00",
            adjustmentPoisha: "0",
            adjustmentBdt: "0.00",
            dataSource: r.data_source,
            note: r.note,
            rowVersion: r.row_version,
            linkedSettlementItemsCount: ex.settlement_cnt,
            ...caps,
            createdAt: toIsoString(r.created_at),
            updatedAt: toIsoString(r.updated_at),
          },
          auditLogId: r.audit_log_id,
        };
      } catch (err) {
        throw mapPgShipmentError(err);
      }
    },
  );
}
