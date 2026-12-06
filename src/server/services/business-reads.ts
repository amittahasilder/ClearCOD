import "server-only";

import type { PoolClient } from "pg";

import type { OrganizationRole } from "@/lib/organizations/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import {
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
  parseExactBigIntPoishaString,
} from "@/server/db/poisha";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const ZERO = BigInt(0);
const READ_RATE_LIMIT = 180;
const READ_RATE_WINDOW_MS = 60_000;

export interface DashboardOperationalSummary {
  readonly ordersCount: number;
  readonly shipmentsCount: number;
  readonly activeCouriersCount: number;
  readonly shipmentsByStatus: {
    readonly DISPATCHED: number;
    readonly DELIVERED: number;
    readonly PARTIAL_DELIVERED: number;
    readonly RETURNED: number;
    readonly CANCELLED: number;
  };
}

export interface DashboardFinancialSummary {
  readonly settlementBatchesCount: number;
  readonly settlementItemsCount: number;
  readonly nonPositiveSettlementBatchesCount: number;
  readonly recordedReceiptsCount: number;
  readonly activeAllocationsCount: number;
  readonly expectedSettlementPoisha: string | null;
  readonly expectedSettlementBdt: string | null;
  readonly courierReportedSettlementPoisha: string | null;
  readonly courierReportedSettlementBdt: string | null;
  readonly recordedReceiptsPoisha: string | null;
  readonly recordedReceiptsBdt: string | null;
  readonly allocatedToSettlementsPoisha: string | null;
  readonly allocatedToSettlementsBdt: string | null;
  readonly unallocatedReceiptBalancePoisha: string | null;
  readonly unallocatedReceiptBalanceBdt: string | null;
  readonly signedSettlementVariancePoisha: string | null;
  readonly signedSettlementVarianceBdt: string | null;
  readonly awaitingConfirmationPoisha: string | null;
  readonly awaitingConfirmationBdt: string | null;
}

export interface DashboardSummaryData {
  readonly organization: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly currencyCode: string;
    readonly timezone: string;
  };
  readonly role: OrganizationRole;
  readonly financialAccessGranted: boolean;
  readonly operational: DashboardOperationalSummary;
  readonly financial: DashboardFinancialSummary | null;
}

export interface OrderRecordDto {
  readonly id: string;
  readonly externalOrderRef: string;
  readonly orderDate: string;
  readonly currencyCode: string;
  readonly expectedCodPoisha: string;
  readonly expectedCodBdt: string;
  readonly orderStatus: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ShipmentRecordDto {
  readonly id: string;
  readonly orderId: string | null;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly consignmentId: string;
  readonly status: string;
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
  readonly note: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type SettlementProvenanceClass = "LEGACY_UNCLASSIFIED" | "SYNTHETIC_TEST";

export interface SettlementBatchDto {
  readonly id: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly importRecordId: string | null;
  readonly sourceReconciliationRunId: string | null;
  readonly provenanceClass: SettlementProvenanceClass;
  readonly isSyntheticTest: boolean;
  readonly eligibleForRealSettlement: boolean;
  readonly externalBatchRef: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly statementDate: string;
  readonly currencyCode: string;
  readonly status: string;
  readonly itemCount: number;
  readonly activeAllocationCount: number;
  readonly expectedSettlementPoisha: string | null;
  readonly expectedSettlementBdt: string | null;
  readonly courierReportedSettlementPoisha: string;
  readonly courierReportedSettlementBdt: string;
  readonly confirmedReceiptsPoisha: string;
  readonly confirmedReceiptsBdt: string;
  readonly awaitingConfirmationPoisha: string | null;
  readonly awaitingConfirmationBdt: string | null;
  readonly signedSettlementVariancePoisha: string | null;
  readonly signedSettlementVarianceBdt: string | null;
  readonly notes: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ReceiptProvenanceClass = "LEGACY_UNCLASSIFIED" | "SYNTHETIC_TEST";

export interface ReceiptRecordDto {
  readonly id: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly recordedByUserId: string;
  readonly provenanceClass: ReceiptProvenanceClass;
  readonly isSyntheticTest: boolean;
  readonly eligibleForRealAllocation: boolean;
  readonly reference: string;
  readonly transactionRef: string | null;
  readonly receivedDate: string;
  readonly currencyCode: string;
  readonly amountPoisha: string;
  readonly amountBdt: string;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly remainingPoisha: string;
  readonly remainingBdt: string;
  readonly paymentChannel: string;
  readonly status: string;
  readonly note: string;
  readonly createdAt: string;
  readonly reversedAt: string | null;
}

export interface ReceiptAllocationRecordDto {
  readonly id: string;
  readonly receiptId: string;
  readonly receiptReference: string;
  readonly settlementBatchId: string;
  readonly externalBatchRef: string;
  readonly courierId: string;
  readonly courierDisplayName: string;
  readonly provenanceClass: ReceiptProvenanceClass;
  readonly isSyntheticTest: boolean;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly status: string;
  readonly createdAt: string;
  readonly reversedAt: string | null;
}

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function toNullableIsoString(val: Date | string | null): string | null {
  if (val === null || val === undefined) return null;
  return toIsoString(val);
}

function serializeNullableExactPoisha(
  value: bigint | null,
): { readonly poisha: string | null; readonly bdt: string | null } {
  if (value === null) {
    return { poisha: null, bdt: null };
  }
  return {
    poisha: value.toString(),
    bdt: formatExactBigIntPoishaToDecimal(value),
  };
}

/**
 * Queries the real database summary inside an already-authorized tenant
 * transaction (`app.current_org_id` already bound to `organizationId`).
 *
 * Financial aggregates are computed in separate, independent queries so
 * `settlement_items` and `receipt_allocations` can NEVER cartesian-join or
 * double-count balances. Financial queries are skipped completely when
 * `canReadFinancials` is false (e.g., OPERATIONS role).
 */
export async function queryDashboardSummaryInTenantTx(
  client: PoolClient,
  organization: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly currencyCode: string;
    readonly timezone: string;
  },
  role: OrganizationRole,
): Promise<DashboardSummaryData> {
  const canReadFinancials = roleHasPermission(role, "reports:financial:read");

  // Operational counts (authorized for all active workspace members).
  // Execute sequentially on the transaction's single PoolClient (pg@9-safe)
  // while combining scalar counts into 1 query to minimize DB round-trips.
  const scalarCountsRes = await client.query<{
    orders_cnt: number;
    active_couriers_cnt: number;
  }>(
    `SELECT (SELECT count(*)::int FROM public.orders WHERE organization_id = $1) AS orders_cnt,
            (SELECT count(*)::int FROM public.couriers WHERE organization_id = $1 AND is_active = true) AS active_couriers_cnt`,
    [organization.id],
  );
  const shipmentsStatusRes = await client.query<{ status: string; cnt: number }>(
    `SELECT status, count(*)::int AS cnt
       FROM public.shipments
      WHERE organization_id = $1
      GROUP BY status`,
    [organization.id],
  );

  const shipmentsByStatus = {
    DISPATCHED: 0,
    DELIVERED: 0,
    PARTIAL_DELIVERED: 0,
    RETURNED: 0,
    CANCELLED: 0,
  };
  let shipmentsCount = 0;
  for (const row of shipmentsStatusRes.rows) {
    shipmentsCount += row.cnt;
    if (row.status in shipmentsByStatus) {
      shipmentsByStatus[row.status as keyof typeof shipmentsByStatus] = row.cnt;
    }
  }

  const operational: DashboardOperationalSummary = {
    ordersCount: scalarCountsRes.rows[0]?.orders_cnt ?? 0,
    shipmentsCount,
    activeCouriersCount: scalarCountsRes.rows[0]?.active_couriers_cnt ?? 0,
    shipmentsByStatus,
  };

  if (!canReadFinancials) {
    return {
      organization,
      role,
      financialAccessGranted: false,
      operational,
      financial: null,
    };
  }

  // Independent, overflow-safe NUMERIC aggregate CTEs executed in a single DB round-trip
  // (each CTE emits strictly 1 aggregate row -> zero join fan-out, pg@9-safe).
  // Synthetic test settlements are strictly isolated and excluded from real/historical dashboard totals.
  const finAggRes = await client.query<{
    item_count: number;
    expected_settlement_poisha: string;
    batch_count: number;
    non_positive_batch_count: number;
    courier_reported_settlement_poisha: string;
    eligible_positive_settlement_poisha: string;
    recorded_receipt_count: number;
    recorded_receipts_poisha: string;
    active_allocation_count: number;
    allocated_to_settlements_poisha: string;
  }>(
    `WITH items_agg AS (
       SELECT count(*)::int AS item_count,
              COALESCE(SUM(
                expected_cod_poisha::numeric
                - expected_delivery_charge_poisha::numeric
                - expected_return_charge_poisha::numeric
                - expected_other_charge_poisha::numeric
                + expected_adjustment_poisha::numeric
              ), 0)::text AS expected_settlement_poisha
         FROM public.settlement_items
        WHERE organization_id = $1
          AND provenance_class <> 'SYNTHETIC_TEST'
     ),
     batches_agg AS (
       SELECT count(*)::int AS batch_count,
              count(*) FILTER (WHERE courier_reported_settlement_poisha <= 0)::int AS non_positive_batch_count,
              COALESCE(SUM(courier_reported_settlement_poisha::numeric), 0)::text AS courier_reported_settlement_poisha,
              COALESCE(SUM(
                CASE
                  WHEN courier_reported_settlement_poisha > 0
                  THEN courier_reported_settlement_poisha::numeric
                  ELSE 0
                END
              ), 0)::text AS eligible_positive_settlement_poisha
         FROM public.settlement_batches
        WHERE organization_id = $1
          AND provenance_class <> 'SYNTHETIC_TEST'
     ),
     receipts_agg AS (
       SELECT count(*)::int AS recorded_receipt_count,
              COALESCE(SUM(amount_poisha::numeric), 0)::text AS recorded_receipts_poisha
         FROM public.receipts
        WHERE organization_id = $1
          AND status = 'RECORDED'
          AND provenance_class <> 'SYNTHETIC_TEST'
     ),
     allocs_agg AS (
       SELECT count(*)::int AS active_allocation_count,
              COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS allocated_to_settlements_poisha
         FROM public.receipt_allocations AS ra
         JOIN public.settlement_batches AS sb
           ON sb.organization_id = ra.organization_id
          AND sb.id = ra.settlement_batch_id
         JOIN public.receipts AS rc
           ON rc.organization_id = ra.organization_id
          AND rc.id = ra.receipt_id
        WHERE ra.organization_id = $1
          AND ra.status = 'ACTIVE'
          AND ra.provenance_class <> 'SYNTHETIC_TEST'
          AND sb.provenance_class <> 'SYNTHETIC_TEST'
          AND rc.provenance_class <> 'SYNTHETIC_TEST'
     )
     SELECT i.item_count,
            i.expected_settlement_poisha,
            b.batch_count,
            b.non_positive_batch_count,
            b.courier_reported_settlement_poisha,
            b.eligible_positive_settlement_poisha,
            r.recorded_receipt_count,
            r.recorded_receipts_poisha,
            a.active_allocation_count,
            a.allocated_to_settlements_poisha
       FROM items_agg AS i
       CROSS JOIN batches_agg AS b
       CROSS JOIN receipts_agg AS r
       CROSS JOIN allocs_agg AS a`,
    [organization.id],
  );

  const fin = finAggRes.rows[0];
  const itemCount = fin?.item_count ?? 0;
  const batchCount = fin?.batch_count ?? 0;
  const nonPositiveBatchCount = fin?.non_positive_batch_count ?? 0;
  const recordedReceiptCount = fin?.recorded_receipt_count ?? 0;
  const activeAllocationCount = fin?.active_allocation_count ?? 0;

  const expectedBigInt =
    itemCount > 0 && fin
      ? parseExactBigIntPoishaString(
          fin.expected_settlement_poisha,
          "expected_settlement_poisha",
        )
      : null;

  const reportedBigInt =
    batchCount > 0 && fin
      ? parseExactBigIntPoishaString(
          fin.courier_reported_settlement_poisha,
          "courier_reported_settlement_poisha",
        )
      : null;

  const eligiblePositiveBigInt =
    batchCount > 0 && fin
      ? parseExactBigIntPoishaString(
          fin.eligible_positive_settlement_poisha,
          "eligible_positive_settlement_poisha",
        )
      : null;

  const recordedReceiptsBigInt =
    recordedReceiptCount > 0 && fin
      ? parseExactBigIntPoishaString(
          fin.recorded_receipts_poisha,
          "recorded_receipts_poisha",
        )
      : null;

  const allocatedRawBigInt = parseExactBigIntPoishaString(
    fin?.allocated_to_settlements_poisha ?? "0",
    "allocated_to_settlements_poisha",
  );

  const allocatedBigInt =
    activeAllocationCount > 0 || recordedReceiptCount > 0 || batchCount > 0
      ? allocatedRawBigInt
      : null;

  const unallocatedReceiptBigInt =
    recordedReceiptsBigInt !== null
      ? recordedReceiptsBigInt - allocatedRawBigInt
      : null;

  const signedVarianceBigInt =
    expectedBigInt !== null && reportedBigInt !== null
      ? expectedBigInt - reportedBigInt
      : null;

  const hasEligiblePositiveBatch = batchCount > nonPositiveBatchCount;
  const awaitingConfirmationBigInt =
    hasEligiblePositiveBatch && eligiblePositiveBigInt !== null
      ? eligiblePositiveBigInt - allocatedRawBigInt
      : null;

  const expectedSer = serializeNullableExactPoisha(expectedBigInt);
  const reportedSer = serializeNullableExactPoisha(reportedBigInt);
  const recordedSer = serializeNullableExactPoisha(recordedReceiptsBigInt);
  const allocatedSer = serializeNullableExactPoisha(allocatedBigInt);
  const unallocatedSer = serializeNullableExactPoisha(unallocatedReceiptBigInt);
  const varianceSer = serializeNullableExactPoisha(signedVarianceBigInt);
  const awaitingSer = serializeNullableExactPoisha(awaitingConfirmationBigInt);

  return {
    organization,
    role,
    financialAccessGranted: true,
    operational,
    financial: {
      settlementBatchesCount: batchCount,
      settlementItemsCount: itemCount,
      nonPositiveSettlementBatchesCount: nonPositiveBatchCount,
      recordedReceiptsCount: recordedReceiptCount,
      activeAllocationsCount: activeAllocationCount,
      expectedSettlementPoisha: expectedSer.poisha,
      expectedSettlementBdt: expectedSer.bdt,
      courierReportedSettlementPoisha: reportedSer.poisha,
      courierReportedSettlementBdt: reportedSer.bdt,
      recordedReceiptsPoisha: recordedSer.poisha,
      recordedReceiptsBdt: recordedSer.bdt,
      allocatedToSettlementsPoisha: allocatedSer.poisha,
      allocatedToSettlementsBdt: allocatedSer.bdt,
      unallocatedReceiptBalancePoisha: unallocatedSer.poisha,
      unallocatedReceiptBalanceBdt: unallocatedSer.bdt,
      signedSettlementVariancePoisha: varianceSer.poisha,
      signedSettlementVarianceBdt: varianceSer.bdt,
      awaitingConfirmationPoisha: awaitingSer.poisha,
      awaitingConfirmationBdt: awaitingSer.bdt,
    },
  };
}

export async function getDashboardSummary(
  requestHeaders: Headers,
): Promise<DashboardSummaryData> {
  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "workspace:read" },
    async ({ client, organization, membership, session }) => {
      await checkApiRateLimit({
        scope: "api:read:dashboard-summary",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_RATE_LIMIT,
        windowMs: READ_RATE_WINDOW_MS,
      });

      return queryDashboardSummaryInTenantTx(
        client,
        {
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          currencyCode: organization.currencyCode,
          timezone: organization.timezone,
        },
        membership.role,
      );
    },
  );
}

const ORDER_STATUSES = ["OPEN", "FULFILLED", "CANCELLED"] as const;
const ORDER_SORT_COLUMNS = {
  orderDate: "o.order_date",
  createdAt: "o.created_at",
  expectedCodPoisha: "o.expected_cod_poisha",
  externalOrderRef: "o.external_order_ref",
} as const;

export async function listOrders(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly items: readonly OrderRecordDto[];
  readonly pagination: PaginationMeta;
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
        limit: READ_RATE_LIMIT,
        windowMs: READ_RATE_WINDOW_MS,
      });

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
        conditions.push(`o.external_order_ref ILIKE $${params.length} ESCAPE '\\'`);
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
        order_status: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT o.id,
                o.external_order_ref,
                o.order_date::text AS order_date,
                o.currency_code,
                o.expected_cod_poisha::text AS expected_cod_poisha,
                o.order_status,
                o.created_at,
                o.updated_at
           FROM public.orders AS o
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDirectionSql}, o.id DESC
          LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );

      const items: OrderRecordDto[] = rowsRes.rows.map((r) => {
        const cod = parseDbBigIntPoisha(r.expected_cod_poisha, "expected_cod_poisha");
        return {
          id: r.id,
          externalOrderRef: r.external_order_ref,
          orderDate: r.order_date,
          currencyCode: r.currency_code.trim(),
          expectedCodPoisha: cod.toString(),
          expectedCodBdt: formatExactBigIntPoishaToDecimal(cod),
          orderStatus: r.order_status,
          createdAt: toIsoString(r.created_at),
          updatedAt: toIsoString(r.updated_at),
        };
      });

      return { items, pagination: buildPaginationMeta(pagination, total) };
    },
  );
}

const SHIPMENT_STATUSES = [
  "DISPATCHED",
  "DELIVERED",
  "PARTIAL_DELIVERED",
  "RETURNED",
  "CANCELLED",
] as const;
const SHIPMENT_SORT_COLUMNS = {
  dispatchDate: "s.dispatch_date",
  createdAt: "s.created_at",
  consignmentId: "s.consignment_id",
  status: "s.status",
} as const;

export async function listShipments(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly items: readonly ShipmentRecordDto[];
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
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:shipments",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_RATE_LIMIT,
        windowMs: READ_RATE_WINDOW_MS,
      });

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
        conditions.push(`s.consignment_id ILIKE $${params.length} ESCAPE '\\'`);
      }

      const whereSql = conditions.join(" AND ");
      const countRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.shipments AS s WHERE ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.cnt ?? 0;

      const sortColumn = SHIPMENT_SORT_COLUMNS[sortBy];
      const sortDirectionSql = sortDir === "asc" ? "ASC" : "DESC";

      const listParams = [...params, pagination.limit, pagination.offset];
      const rowsRes = await client.query<{
        id: string;
        order_id: string | null;
        courier_id: string;
        courier_code: string;
        courier_display_name: string;
        consignment_id: string;
        status: string;
        dispatch_date: string;
        status_date: string | null;
        route_zone: string | null;
        currency_code: string;
        cod_collected_poisha: string;
        delivery_charge_poisha: string;
        return_charge_poisha: string;
        other_charge_poisha: string;
        adjustment_poisha: string;
        note: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT s.id,
                s.order_id,
                s.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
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
                s.note,
                s.created_at,
                s.updated_at
           FROM public.shipments AS s
           JOIN public.couriers AS c
             ON c.organization_id = s.organization_id
            AND c.id = s.courier_id
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDirectionSql}, s.id DESC
          LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );

      const items: ShipmentRecordDto[] = rowsRes.rows.map((r) => {
        const cod = parseDbBigIntPoisha(r.cod_collected_poisha, "cod_collected_poisha");
        const delivery = parseDbBigIntPoisha(r.delivery_charge_poisha, "delivery_charge_poisha");
        const ret = parseDbBigIntPoisha(r.return_charge_poisha, "return_charge_poisha");
        const other = parseDbBigIntPoisha(r.other_charge_poisha, "other_charge_poisha");
        const adj = parseDbBigIntPoisha(r.adjustment_poisha, "adjustment_poisha");
        return {
          id: r.id,
          orderId: r.order_id,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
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
          note: r.note,
          createdAt: toIsoString(r.created_at),
          updatedAt: toIsoString(r.updated_at),
        };
      });

      return { items, pagination: buildPaginationMeta(pagination, total) };
    },
  );
}

const SETTLEMENT_STATUSES = [
  "OPEN",
  "PARTIALLY_CONFIRMED",
  "CONFIRMED",
  "DISPUTED",
  "CLOSED",
] as const;
const SETTLEMENT_PROVENANCE_CLASSES = [
  "LEGACY_UNCLASSIFIED",
  "SYNTHETIC_TEST",
] as const;
const SETTLEMENT_SORT_COLUMNS = {
  statementDate: "b.statement_date",
  periodEnd: "b.period_end",
  createdAt: "b.created_at",
  courierReportedSettlementPoisha: "b.courier_reported_settlement_poisha",
  externalBatchRef: "b.external_batch_ref",
} as const;

export async function listSettlements(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly items: readonly SettlementBatchDto[];
  readonly pagination: PaginationMeta;
}> {
  const pagination = parsePagination(searchParams);
  const status = parseOptionalEnumParam(searchParams, "status", SETTLEMENT_STATUSES);
  const provenanceClass = parseOptionalEnumParam(
    searchParams,
    "provenanceClass",
    SETTLEMENT_PROVENANCE_CLASSES,
  );
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(SETTLEMENT_SORT_COLUMNS) as Array<keyof typeof SETTLEMENT_SORT_COLUMNS>,
    "statementDate",
    "desc",
  );

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "settlements:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:settlements",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_RATE_LIMIT,
        windowMs: READ_RATE_WINDOW_MS,
      });

      const conditions: string[] = ["b.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (status) {
        params.push(status);
        conditions.push(`b.status = $${params.length}`);
      }
      if (provenanceClass) {
        params.push(provenanceClass);
        conditions.push(`b.provenance_class = $${params.length}`);
      }
      if (courierId) {
        params.push(courierId);
        conditions.push(`b.courier_id = $${params.length}`);
      }
      if (dateFrom) {
        params.push(dateFrom);
        conditions.push(`b.statement_date >= $${params.length}::date`);
      }
      if (dateTo) {
        params.push(dateTo);
        conditions.push(`b.statement_date <= $${params.length}::date`);
      }
      if (search) {
        params.push(`%${escapeSqlLikePattern(search)}%`);
        conditions.push(`b.external_batch_ref ILIKE $${params.length} ESCAPE '\\'`);
      }

      const whereSql = conditions.join(" AND ");
      const countRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.settlement_batches AS b WHERE ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.cnt ?? 0;

      const sortColumn = SETTLEMENT_SORT_COLUMNS[sortBy];
      const sortDirectionSql = sortDir === "asc" ? "ASC" : "DESC";

      const listParams = [...params, pagination.limit, pagination.offset];
      // Pre-aggregated subqueries per settlement_batch_id guarantee zero join fan-out
      const rowsRes = await client.query<{
        id: string;
        courier_id: string;
        courier_code: string;
        courier_display_name: string;
        import_record_id: string | null;
        source_reconciliation_run_id: string | null;
        provenance_class: SettlementProvenanceClass;
        eligible_for_real_settlement: boolean;
        external_batch_ref: string;
        period_start: string;
        period_end: string;
        statement_date: string;
        currency_code: string;
        courier_reported_settlement_poisha: string;
        status: string;
        notes: string;
        item_count: number;
        expected_settlement_poisha: string | null;
        active_allocation_count: number;
        confirmed_receipts_poisha: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `WITH paged_batches AS (
           SELECT b.id,
                  b.organization_id,
                  b.courier_id,
                  b.import_record_id,
                  b.source_reconciliation_run_id,
                  b.provenance_class,
                  b.eligible_for_real_settlement,
                  b.external_batch_ref,
                  b.period_start,
                  b.period_end,
                  b.statement_date,
                  b.currency_code,
                  b.courier_reported_settlement_poisha,
                  b.status,
                  b.notes,
                  b.created_at,
                  b.updated_at
             FROM public.settlement_batches AS b
            WHERE ${whereSql}
            ORDER BY ${sortColumn} ${sortDirectionSql}, b.id DESC
            LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
         ),
         item_totals AS (
           SELECT si.settlement_batch_id,
                  count(*)::int AS item_count,
                  SUM(
                    si.expected_cod_poisha::numeric
                    - si.expected_delivery_charge_poisha::numeric
                    - si.expected_return_charge_poisha::numeric
                    - si.expected_other_charge_poisha::numeric
                    + si.expected_adjustment_poisha::numeric
                  )::text AS expected_settlement_poisha
             FROM public.settlement_items AS si
            WHERE si.organization_id = $1
              AND si.settlement_batch_id IN (SELECT id FROM paged_batches)
            GROUP BY si.settlement_batch_id
         ),
         alloc_totals AS (
           SELECT ra.settlement_batch_id,
                  count(*)::int AS active_allocation_count,
                  COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS confirmed_receipts_poisha
             FROM public.receipt_allocations AS ra
            WHERE ra.organization_id = $1
              AND ra.status = 'ACTIVE'
              AND ra.settlement_batch_id IN (SELECT id FROM paged_batches)
            GROUP BY ra.settlement_batch_id
         )
         SELECT b.id,
                b.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                b.import_record_id,
                b.source_reconciliation_run_id,
                b.provenance_class,
                b.eligible_for_real_settlement,
                b.external_batch_ref,
                b.period_start::text AS period_start,
                b.period_end::text AS period_end,
                b.statement_date::text AS statement_date,
                b.currency_code,
                b.courier_reported_settlement_poisha::text AS courier_reported_settlement_poisha,
                b.status,
                b.notes,
                COALESCE(it.item_count, 0)::int AS item_count,
                it.expected_settlement_poisha,
                COALESCE(at.active_allocation_count, 0)::int AS active_allocation_count,
                COALESCE(at.confirmed_receipts_poisha, '0') AS confirmed_receipts_poisha,
                b.created_at,
                b.updated_at
           FROM paged_batches AS b
           JOIN public.couriers AS c
             ON c.organization_id = b.organization_id
            AND c.id = b.courier_id
           LEFT JOIN item_totals AS it
             ON it.settlement_batch_id = b.id
           LEFT JOIN alloc_totals AS at
             ON at.settlement_batch_id = b.id
          ORDER BY ${sortColumn} ${sortDirectionSql}, b.id DESC`,
        listParams,
      );

      const items: SettlementBatchDto[] = rowsRes.rows.map((r) => {
        const reported = parseDbBigIntPoisha(
          r.courier_reported_settlement_poisha,
          "courier_reported_settlement_poisha",
        );
        const confirmed = parseExactBigIntPoishaString(
          r.confirmed_receipts_poisha,
          "confirmed_receipts_poisha",
        );
        const expected =
          r.item_count > 0 && r.expected_settlement_poisha !== null
            ? parseExactBigIntPoishaString(
                r.expected_settlement_poisha,
                "expected_settlement_poisha",
              )
            : null;
        const isSyntheticTest = r.provenance_class === "SYNTHETIC_TEST";
        // Eligible positive settlements (legacy or isolated synthetic test) track awaiting confirmation;
        // zero or negative settlements never accept positive receipt allocations (awaiting = null).
        const awaiting = reported > ZERO ? reported - confirmed : null;
        const variance = expected !== null ? expected - reported : null;

        const expectedSer = serializeNullableExactPoisha(expected);
        const awaitingSer = serializeNullableExactPoisha(awaiting);
        const varianceSer = serializeNullableExactPoisha(variance);

        return {
          id: r.id,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          importRecordId: r.import_record_id,
          sourceReconciliationRunId: r.source_reconciliation_run_id,
          provenanceClass: r.provenance_class,
          isSyntheticTest,
          eligibleForRealSettlement: r.eligible_for_real_settlement,
          externalBatchRef: r.external_batch_ref,
          periodStart: r.period_start,
          periodEnd: r.period_end,
          statementDate: r.statement_date,
          currencyCode: r.currency_code.trim(),
          status: r.status,
          itemCount: r.item_count,
          activeAllocationCount: r.active_allocation_count,
          expectedSettlementPoisha: expectedSer.poisha,
          expectedSettlementBdt: expectedSer.bdt,
          courierReportedSettlementPoisha: reported.toString(),
          courierReportedSettlementBdt: formatExactBigIntPoishaToDecimal(reported),
          confirmedReceiptsPoisha: confirmed.toString(),
          confirmedReceiptsBdt: formatExactBigIntPoishaToDecimal(confirmed),
          awaitingConfirmationPoisha: awaitingSer.poisha,
          awaitingConfirmationBdt: awaitingSer.bdt,
          signedSettlementVariancePoisha: varianceSer.poisha,
          signedSettlementVarianceBdt: varianceSer.bdt,
          notes: r.notes,
          createdAt: toIsoString(r.created_at),
          updatedAt: toIsoString(r.updated_at),
        };
      });

      return { items, pagination: buildPaginationMeta(pagination, total) };
    },
  );
}

const RECEIPT_STATUSES = ["RECORDED", "REVERSED"] as const;
const RECEIPT_PROVENANCE_CLASSES = [
  "LEGACY_UNCLASSIFIED",
  "SYNTHETIC_TEST",
] as const;
const PAYMENT_CHANNELS = ["BANK_TRANSFER", "MFS", "CASH", "OTHER"] as const;
const RECEIPT_SORT_COLUMNS = {
  receivedDate: "r.received_date",
  createdAt: "r.created_at",
  amountPoisha: "r.amount_poisha",
  reference: "r.reference",
} as const;

export async function listReceipts(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly items: readonly ReceiptRecordDto[];
  readonly pagination: PaginationMeta;
}> {
  const pagination = parsePagination(searchParams);
  const status = parseOptionalEnumParam(searchParams, "status", RECEIPT_STATUSES);
  const provenanceClass = parseOptionalEnumParam(
    searchParams,
    "provenanceClass",
    RECEIPT_PROVENANCE_CLASSES,
  );
  const paymentChannel = parseOptionalEnumParam(
    searchParams,
    "paymentChannel",
    PAYMENT_CHANNELS,
  );
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(RECEIPT_SORT_COLUMNS) as Array<keyof typeof RECEIPT_SORT_COLUMNS>,
    "receivedDate",
    "desc",
  );

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "receipts:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:receipts",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_RATE_LIMIT,
        windowMs: READ_RATE_WINDOW_MS,
      });

      const conditions: string[] = ["r.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (status) {
        params.push(status);
        conditions.push(`r.status = $${params.length}`);
      }
      if (provenanceClass) {
        params.push(provenanceClass);
        conditions.push(`r.provenance_class = $${params.length}`);
      }
      if (paymentChannel) {
        params.push(paymentChannel);
        conditions.push(`r.payment_channel = $${params.length}`);
      }
      if (courierId) {
        params.push(courierId);
        conditions.push(`r.courier_id = $${params.length}`);
      }
      if (dateFrom) {
        params.push(dateFrom);
        conditions.push(`r.received_date >= $${params.length}::date`);
      }
      if (dateTo) {
        params.push(dateTo);
        conditions.push(`r.received_date <= $${params.length}::date`);
      }
      if (search) {
        params.push(`%${escapeSqlLikePattern(search)}%`);
        conditions.push(
          `(r.reference ILIKE $${params.length} ESCAPE '\\' OR COALESCE(r.transaction_ref, '') ILIKE $${params.length} ESCAPE '\\')`,
        );
      }

      const whereSql = conditions.join(" AND ");
      const countRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.receipts AS r WHERE ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.cnt ?? 0;

      const sortColumn = RECEIPT_SORT_COLUMNS[sortBy];
      const sortDirectionSql = sortDir === "asc" ? "ASC" : "DESC";

      const listParams = [...params, pagination.limit, pagination.offset];
      const rowsRes = await client.query<{
        id: string;
        courier_id: string;
        courier_code: string;
        courier_display_name: string;
        recorded_by_user_id: string;
        provenance_class: ReceiptProvenanceClass;
        eligible_for_real_allocation: boolean;
        reference: string;
        transaction_ref: string | null;
        received_date: string;
        currency_code: string;
        amount_poisha: string;
        allocated_poisha: string;
        payment_channel: string;
        status: string;
        note: string;
        created_at: Date | string;
        reversed_at: Date | string | null;
      }>(
        `WITH paged_receipts AS (
           SELECT r.id,
                  r.organization_id,
                  r.courier_id,
                  r.recorded_by_user_id,
                  r.provenance_class,
                  r.eligible_for_real_allocation,
                  r.reference,
                  r.transaction_ref,
                  r.received_date,
                  r.currency_code,
                  r.amount_poisha,
                  r.payment_channel,
                  r.status,
                  r.note,
                  r.created_at,
                  r.reversed_at
             FROM public.receipts AS r
            WHERE ${whereSql}
            ORDER BY ${sortColumn} ${sortDirectionSql}, r.id DESC
            LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
         ),
         alloc_totals AS (
           SELECT ra.receipt_id,
                  COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS allocated_poisha
             FROM public.receipt_allocations AS ra
            WHERE ra.organization_id = $1
              AND ra.status = 'ACTIVE'
              AND ra.receipt_id IN (SELECT id FROM paged_receipts)
            GROUP BY ra.receipt_id
         )
         SELECT r.id,
                r.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                r.recorded_by_user_id,
                r.provenance_class,
                r.eligible_for_real_allocation,
                r.reference,
                r.transaction_ref,
                r.received_date::text AS received_date,
                r.currency_code,
                r.amount_poisha::text AS amount_poisha,
                COALESCE(at.allocated_poisha, '0') AS allocated_poisha,
                r.payment_channel,
                r.status,
                r.note,
                r.created_at,
                r.reversed_at
           FROM paged_receipts AS r
           JOIN public.couriers AS c
             ON c.organization_id = r.organization_id
            AND c.id = r.courier_id
           LEFT JOIN alloc_totals AS at
             ON at.receipt_id = r.id
          ORDER BY ${sortColumn} ${sortDirectionSql}, r.id DESC`,
        listParams,
      );

      const items: ReceiptRecordDto[] = rowsRes.rows.map((r) => {
        const amount = parseDbBigIntPoisha(r.amount_poisha, "amount_poisha");
        const allocated = parseExactBigIntPoishaString(
          r.allocated_poisha,
          "allocated_poisha",
        );
        const remaining = amount - allocated;
        const isSyntheticTest = r.provenance_class === "SYNTHETIC_TEST";
        return {
          id: r.id,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          recordedByUserId: r.recorded_by_user_id,
          provenanceClass: r.provenance_class,
          isSyntheticTest,
          eligibleForRealAllocation: r.eligible_for_real_allocation,
          reference: r.reference,
          transactionRef: r.transaction_ref,
          receivedDate: r.received_date,
          currencyCode: r.currency_code.trim(),
          amountPoisha: amount.toString(),
          amountBdt: formatExactBigIntPoishaToDecimal(amount),
          allocatedPoisha: allocated.toString(),
          allocatedBdt: formatExactBigIntPoishaToDecimal(allocated),
          remainingPoisha: remaining.toString(),
          remainingBdt: formatExactBigIntPoishaToDecimal(remaining),
          paymentChannel: r.payment_channel,
          status: r.status,
          note: r.note,
          createdAt: toIsoString(r.created_at),
          reversedAt: toNullableIsoString(r.reversed_at),
        };
      });

      return { items, pagination: buildPaginationMeta(pagination, total) };
    },
  );
}

const ALLOCATION_STATUSES = ["ACTIVE", "REVERSED"] as const;
const ALLOCATION_SORT_COLUMNS = {
  createdAt: "a.created_at",
  allocatedPoisha: "a.allocated_poisha",
} as const;

export async function listReceiptAllocations(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly items: readonly ReceiptAllocationRecordDto[];
  readonly pagination: PaginationMeta;
}> {
  const pagination = parsePagination(searchParams);
  const status = parseOptionalEnumParam(
    searchParams,
    "status",
    ALLOCATION_STATUSES,
  );
  const provenanceClass = parseOptionalEnumParam(
    searchParams,
    "provenanceClass",
    RECEIPT_PROVENANCE_CLASSES,
  );
  const receiptId = parseOptionalUuidParam(searchParams, "receiptId");
  const settlementBatchId = parseOptionalUuidParam(
    searchParams,
    "settlementBatchId",
  );
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(ALLOCATION_SORT_COLUMNS) as Array<
      keyof typeof ALLOCATION_SORT_COLUMNS
    >,
    "createdAt",
    "desc",
  );

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "receipts:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:receipt-allocations",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_RATE_LIMIT,
        windowMs: READ_RATE_WINDOW_MS,
      });

      const conditions: string[] = ["a.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (status) {
        params.push(status);
        conditions.push(`a.status = $${params.length}`);
      }
      if (provenanceClass) {
        params.push(provenanceClass);
        conditions.push(`a.provenance_class = $${params.length}`);
      }
      if (receiptId) {
        params.push(receiptId);
        conditions.push(`a.receipt_id = $${params.length}`);
      }
      if (settlementBatchId) {
        params.push(settlementBatchId);
        conditions.push(`a.settlement_batch_id = $${params.length}`);
      }

      const whereSql = conditions.join(" AND ");
      const countRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.receipt_allocations AS a WHERE ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.cnt ?? 0;

      const sortColumn = ALLOCATION_SORT_COLUMNS[sortBy];
      const sortDirectionSql = sortDir === "asc" ? "ASC" : "DESC";

      const listParams = [...params, pagination.limit, pagination.offset];
      const rowsRes = await client.query<{
        id: string;
        receipt_id: string;
        receipt_reference: string;
        settlement_batch_id: string;
        external_batch_ref: string;
        courier_id: string;
        courier_display_name: string;
        provenance_class: ReceiptProvenanceClass;
        allocated_poisha: string;
        status: string;
        created_at: Date | string;
        reversed_at: Date | string | null;
      }>(
        `SELECT a.id,
                a.receipt_id,
                r.reference AS receipt_reference,
                a.settlement_batch_id,
                b.external_batch_ref,
                r.courier_id,
                c.display_name AS courier_display_name,
                a.provenance_class,
                a.allocated_poisha::text AS allocated_poisha,
                a.status,
                a.created_at,
                a.reversed_at
           FROM public.receipt_allocations AS a
           JOIN public.receipts AS r
             ON r.organization_id = a.organization_id
            AND r.id = a.receipt_id
           JOIN public.settlement_batches AS b
             ON b.organization_id = a.organization_id
            AND b.id = a.settlement_batch_id
           JOIN public.couriers AS c
             ON c.organization_id = r.organization_id
            AND c.id = r.courier_id
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDirectionSql}, a.id DESC
          LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );

      const items: ReceiptAllocationRecordDto[] = rowsRes.rows.map((r) => {
        const allocated = parseDbBigIntPoisha(
          r.allocated_poisha,
          "allocated_poisha",
        );
        return {
          id: r.id,
          receiptId: r.receipt_id,
          receiptReference: r.receipt_reference,
          settlementBatchId: r.settlement_batch_id,
          externalBatchRef: r.external_batch_ref,
          courierId: r.courier_id,
          courierDisplayName: r.courier_display_name,
          provenanceClass: r.provenance_class,
          isSyntheticTest: r.provenance_class === "SYNTHETIC_TEST",
          allocatedPoisha: allocated.toString(),
          allocatedBdt: formatExactBigIntPoishaToDecimal(allocated),
          status: r.status,
          createdAt: toIsoString(r.created_at),
          reversedAt: toNullableIsoString(r.reversed_at),
        };
      });

      return { items, pagination: buildPaginationMeta(pagination, total) };
    },
  );
}
