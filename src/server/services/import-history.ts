import "server-only";

import type {
  ImportHistoryItemDto,
  ImportSourceRowDto,
} from "@/lib/csv/preview-types";
import { isValidUuid } from "@/lib/organizations/validation";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import {
  ApiValidationError,
  escapeSqlLikePattern,
  parseAllowlistedSort,
  parseOptionalDateRange,
  parsePagination,
} from "@/server/api/validation";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
} from "@/server/db/poisha";
import { ImportPreviewServiceError } from "@/server/services/import-preview";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const IMPORT_HISTORY_READ_RATE_LIMIT = 120;
const IMPORT_HISTORY_READ_WINDOW_MS = 60_000;

const ALLOWED_IMPORT_STATUSES = new Set([
  "PENDING",
  "PROCESSED",
  "FAILED",
  "SUPERSEDED",
]);

const ALLOWED_ROW_STATUSES = new Set([
  "DISPATCHED",
  "DELIVERED",
  "PARTIAL_DELIVERED",
  "RETURNED",
  "CANCELLED",
]);

const IMPORT_LIST_SORT_COLUMNS: Readonly<Record<string, string>> = {
  createdAt: "ir.created_at",
  processedAt: "ir.processed_at",
  rowCount: "ir.row_count",
  filename: "ir.original_filename",
};

const IMPORT_ROW_SORT_COLUMNS: Readonly<Record<string, string>> = {
  sourceRowNumber: "isr.source_row_number",
  consignmentRef: "isr.consignment_ref",
  settlementDate: "isr.settlement_date",
  netSettlementPoisha: "isr.courier_reported_net_settlement_poisha",
};

function formatNullableBigInt(raw: string | null): {
  readonly poisha: string | null;
  readonly bdt: string | null;
} {
  if (raw === null) return { poisha: null, bdt: null };
  const big = parseDbBigIntPoisha(raw, "poisha_value");
  return {
    poisha: big.toString(),
    bdt: formatExactBigIntPoishaToDecimal(big),
  };
}

function mapImportHistoryRow(r: {
  id: string;
  import_type: string;
  status: string;
  original_filename: string;
  file_sha256: string;
  byte_size: number | null;
  adapter_id: string | null;
  adapter_version: string | null;
  preview_fingerprint: string | null;
  row_count: number;
  courier_id: string | null;
  courier_code: string | null;
  courier_display_name: string | null;
  uploaded_by_user_id: string;
  total_gross_poisha: string | null;
  total_net_poisha: string | null;
  created_at: Date;
  processed_at: Date | null;
}): ImportHistoryItemDto {
  const gross = formatNullableBigInt(r.total_gross_poisha);
  const net = formatNullableBigInt(r.total_net_poisha);
  return {
    id: r.id,
    importType: r.import_type,
    status: r.status,
    sanitizedFilename: r.original_filename,
    fileSha256: r.file_sha256.trim(),
    byteSize: r.byte_size,
    adapterId: r.adapter_id,
    adapterVersion: r.adapter_version,
    previewFingerprint: r.preview_fingerprint?.trim() ?? null,
    rowCount: r.row_count,
    courier:
      r.courier_id && r.courier_code && r.courier_display_name
        ? {
            id: r.courier_id,
            code: r.courier_code,
            displayName: r.courier_display_name,
          }
        : null,
    uploadedByUserId: r.uploaded_by_user_id,
    totalReportedGrossCodPoisha: gross.poisha,
    totalReportedGrossCodBdt: gross.bdt,
    totalReportedNetSettlementPoisha: net.poisha,
    totalReportedNetSettlementBdt: net.bdt,
    createdAt: r.created_at.toISOString(),
    processedAt: r.processed_at ? r.processed_at.toISOString() : null,
  };
}

export interface ListImportHistoryResult {
  readonly imports: readonly ImportHistoryItemDto[];
  readonly pagination: {
    readonly page: number;
    readonly limit: number;
    readonly total: number;
    readonly totalPages: number;
  };
}

export async function listImportHistory(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<ListImportHistoryResult> {
  const { page, limit, offset } = parsePagination(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(IMPORT_LIST_SORT_COLUMNS),
    "createdAt",
    "desc",
  );
  const sortColumn = IMPORT_LIST_SORT_COLUMNS[sortBy] ?? "ir.created_at";
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);

  const courierIdRaw = (searchParams.get("courierId") ?? "").trim();
  let courierId: string | null = null;
  if (courierIdRaw) {
    if (!isValidUuid(courierIdRaw)) {
      throw new ApiValidationError("courierId must be a valid UUID.", {
        courierId: "Invalid courier filter.",
      });
    }
    courierId = courierIdRaw;
  }

  const statusRaw = (searchParams.get("status") ?? "").trim().toUpperCase();
  let status: string | null = null;
  if (statusRaw && statusRaw !== "ALL") {
    if (!ALLOWED_IMPORT_STATUSES.has(statusRaw)) {
      throw new ApiValidationError("Invalid import status filter.", {
        status: "Status must be PENDING, PROCESSED, FAILED, or SUPERSEDED.",
      });
    }
    status = statusRaw;
  }

  const searchRaw = (searchParams.get("search") ?? "").trim().slice(0, 120);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "imports:history:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:imports-history",
        key: `${session.authUserId}:${organization.id}`,
        limit: IMPORT_HISTORY_READ_RATE_LIMIT,
        windowMs: IMPORT_HISTORY_READ_WINDOW_MS,
      });

      const conditions: string[] = ["ir.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (courierId) {
        params.push(courierId);
        conditions.push(`ir.courier_id = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conditions.push(`ir.status = $${params.length}`);
      }
      if (dateFrom) {
        params.push(dateFrom);
        conditions.push(`(ir.created_at AT TIME ZONE 'Asia/Dhaka')::date >= $${params.length}::date`);
      }
      if (dateTo) {
        params.push(dateTo);
        conditions.push(`(ir.created_at AT TIME ZONE 'Asia/Dhaka')::date <= $${params.length}::date`);
      }
      if (searchRaw) {
        params.push(`%${escapeSqlLikePattern(searchRaw.toLowerCase())}%`);
        const idx = params.length;
        conditions.push(
          `(lower(ir.original_filename) LIKE $${idx} ESCAPE '\\' OR lower(COALESCE(ir.adapter_id, '')) LIKE $${idx} ESCAPE '\\' OR lower(ir.file_sha256) LIKE $${idx} ESCAPE '\\')`,
        );
      }

      const whereSql = conditions.join(" AND ");

      const countRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
           FROM public.import_records AS ir
          WHERE ${whereSql}`,
        params,
      );
      const total = Number(countRes.rows[0]?.cnt ?? "0");
      const totalPages = Math.max(1, Math.ceil(total / limit));

      const dataParams = [...params, limit, offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;

      const listRes = await client.query<{
        id: string;
        import_type: string;
        status: string;
        original_filename: string;
        file_sha256: string;
        byte_size: number | null;
        adapter_id: string | null;
        adapter_version: string | null;
        preview_fingerprint: string | null;
        row_count: number;
        courier_id: string | null;
        courier_code: string | null;
        courier_display_name: string | null;
        uploaded_by_user_id: string;
        total_gross_poisha: string | null;
        total_net_poisha: string | null;
        created_at: Date;
        processed_at: Date | null;
      }>(
        `SELECT ir.id,
                ir.import_type,
                ir.status,
                ir.original_filename,
                ir.file_sha256,
                ir.byte_size,
                ir.adapter_id,
                ir.adapter_version,
                ir.preview_fingerprint,
                ir.row_count,
                ir.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                ir.uploaded_by_user_id,
                agg.total_gross_poisha,
                agg.total_net_poisha,
                ir.created_at,
                ir.processed_at
           FROM public.import_records AS ir
           LEFT JOIN public.couriers AS c
             ON c.organization_id = ir.organization_id
            AND c.id = ir.courier_id
           LEFT JOIN LATERAL (
             SELECT sum(isr.courier_reported_gross_cod_poisha)::text AS total_gross_poisha,
                    sum(isr.courier_reported_net_settlement_poisha)::text AS total_net_poisha
               FROM public.import_source_rows AS isr
              WHERE isr.organization_id = ir.organization_id
                AND isr.import_record_id = ir.id
           ) AS agg ON true
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDir.toUpperCase()} NULLS LAST, ir.id DESC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        dataParams,
      );

      return {
        imports: listRes.rows.map(mapImportHistoryRow),
        pagination: {
          page,
          limit,
          total,
          totalPages,
        },
      };
    },
  );
}

export async function getImportHistoryDetail(
  requestHeaders: Headers,
  importId: string,
): Promise<ImportHistoryItemDto> {
  if (!isValidUuid(importId)) {
    throw new ImportPreviewServiceError(
      "IMPORT_NOT_FOUND",
      404,
      "Import record was not found in your active workspace.",
    );
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "imports:history:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:imports-history",
        key: `${session.authUserId}:${organization.id}`,
        limit: IMPORT_HISTORY_READ_RATE_LIMIT,
        windowMs: IMPORT_HISTORY_READ_WINDOW_MS,
      });

      const res = await client.query<{
        id: string;
        import_type: string;
        status: string;
        original_filename: string;
        file_sha256: string;
        byte_size: number | null;
        adapter_id: string | null;
        adapter_version: string | null;
        preview_fingerprint: string | null;
        row_count: number;
        courier_id: string | null;
        courier_code: string | null;
        courier_display_name: string | null;
        uploaded_by_user_id: string;
        total_gross_poisha: string | null;
        total_net_poisha: string | null;
        created_at: Date;
        processed_at: Date | null;
      }>(
        `SELECT ir.id,
                ir.import_type,
                ir.status,
                ir.original_filename,
                ir.file_sha256,
                ir.byte_size,
                ir.adapter_id,
                ir.adapter_version,
                ir.preview_fingerprint,
                ir.row_count,
                ir.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                ir.uploaded_by_user_id,
                agg.total_gross_poisha,
                agg.total_net_poisha,
                ir.created_at,
                ir.processed_at
           FROM public.import_records AS ir
           LEFT JOIN public.couriers AS c
             ON c.organization_id = ir.organization_id
            AND c.id = ir.courier_id
           LEFT JOIN LATERAL (
             SELECT sum(isr.courier_reported_gross_cod_poisha)::text AS total_gross_poisha,
                    sum(isr.courier_reported_net_settlement_poisha)::text AS total_net_poisha
               FROM public.import_source_rows AS isr
              WHERE isr.organization_id = ir.organization_id
                AND isr.import_record_id = ir.id
           ) AS agg ON true
          WHERE ir.organization_id = $1
            AND ir.id = $2`,
        [organization.id, importId],
      );

      if (res.rows.length === 0) {
        throw new ImportPreviewServiceError(
          "IMPORT_NOT_FOUND",
          404,
          "Import record was not found in your active workspace.",
        );
      }

      return mapImportHistoryRow(res.rows[0]!);
    },
  );
}

export interface ListImportHistoryRowsResult {
  readonly importRecordId: string;
  readonly rows: readonly ImportSourceRowDto[];
  readonly pagination: {
    readonly page: number;
    readonly limit: number;
    readonly total: number;
    readonly totalPages: number;
  };
}

export async function listImportHistoryRows(
  requestHeaders: Headers,
  importId: string,
  searchParams: URLSearchParams,
): Promise<ListImportHistoryRowsResult> {
  if (!isValidUuid(importId)) {
    throw new ImportPreviewServiceError(
      "IMPORT_NOT_FOUND",
      404,
      "Import record was not found in your active workspace.",
    );
  }

  const { page, limit, offset } = parsePagination(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(IMPORT_ROW_SORT_COLUMNS),
    "sourceRowNumber",
    "asc",
  );
  const sortColumn = IMPORT_ROW_SORT_COLUMNS[sortBy] ?? "isr.source_row_number";

  const statusRaw = (searchParams.get("status") ?? "").trim().toUpperCase();
  let status: string | null = null;
  if (statusRaw && statusRaw !== "ALL") {
    if (!ALLOWED_ROW_STATUSES.has(statusRaw)) {
      throw new ApiValidationError("Invalid reportedStatus filter.", {
        status: "Invalid shipment status filter.",
      });
    }
    status = statusRaw;
  }

  const searchRaw = (searchParams.get("search") ?? "").trim().slice(0, 80);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "imports:history:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:imports-history",
        key: `${session.authUserId}:${organization.id}`,
        limit: IMPORT_HISTORY_READ_RATE_LIMIT,
        windowMs: IMPORT_HISTORY_READ_WINDOW_MS,
      });

      // Confirm import record exists inside authorized tenant (blocks cross-tenant enumeration)
      const existsRes = await client.query<{ id: string }>(
        `SELECT id
           FROM public.import_records
          WHERE organization_id = $1
            AND id = $2`,
        [organization.id, importId],
      );
      if (existsRes.rows.length === 0) {
        throw new ImportPreviewServiceError(
          "IMPORT_NOT_FOUND",
          404,
          "Import record was not found in your active workspace.",
        );
      }

      const conditions: string[] = [
        "isr.organization_id = $1",
        "isr.import_record_id = $2",
      ];
      const params: unknown[] = [organization.id, importId];

      if (status) {
        params.push(status);
        conditions.push(`isr.reported_status = $${params.length}`);
      }
      if (searchRaw) {
        params.push(`%${escapeSqlLikePattern(searchRaw.toLowerCase())}%`);
        const idx = params.length;
        conditions.push(
          `(lower(isr.consignment_ref) LIKE $${idx} ESCAPE '\\' OR lower(isr.statement_ref) LIKE $${idx} ESCAPE '\\')`,
        );
      }

      const whereSql = conditions.join(" AND ");

      const countRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
           FROM public.import_source_rows AS isr
          WHERE ${whereSql}`,
        params,
      );
      const total = Number(countRes.rows[0]?.cnt ?? "0");
      const totalPages = Math.max(1, Math.ceil(total / limit));

      const dataParams = [...params, limit, offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;

      const rowsRes = await client.query<{
        id: string;
        import_record_id: string;
        source_row_number: number;
        statement_ref: string;
        consignment_ref: string;
        merchant_account_ref: string | null;
        reported_status: string;
        status_date: string;
        settlement_date: string;
        period_start: string | null;
        period_end: string | null;
        currency_code: string;
        courier_reported_gross_cod_poisha: string;
        courier_reported_delivery_fee_poisha: string;
        courier_reported_return_fee_poisha: string;
        courier_reported_other_fee_poisha: string | null;
        courier_reported_adjustment_poisha: string | null;
        courier_reported_net_settlement_poisha: string;
        matched_shipment_id: string;
        matched_shipment_status: string | null;
        matched_order_id: string | null;
        matched_order_expected_cod_poisha: string | null;
        adapter_id: string;
        adapter_version: string;
        business_event_key: string;
        normalized_payload_hash: string;
        created_at: Date;
      }>(
        `SELECT isr.id,
                isr.import_record_id,
                isr.source_row_number,
                isr.statement_ref,
                isr.consignment_ref,
                isr.merchant_account_ref,
                isr.reported_status,
                isr.status_date::text AS status_date,
                isr.settlement_date::text AS settlement_date,
                isr.period_start::text AS period_start,
                isr.period_end::text AS period_end,
                isr.currency_code,
                isr.courier_reported_gross_cod_poisha::text AS courier_reported_gross_cod_poisha,
                isr.courier_reported_delivery_fee_poisha::text AS courier_reported_delivery_fee_poisha,
                isr.courier_reported_return_fee_poisha::text AS courier_reported_return_fee_poisha,
                isr.courier_reported_other_fee_poisha::text AS courier_reported_other_fee_poisha,
                isr.courier_reported_adjustment_poisha::text AS courier_reported_adjustment_poisha,
                isr.courier_reported_net_settlement_poisha::text AS courier_reported_net_settlement_poisha,
                isr.matched_shipment_id,
                s.status AS matched_shipment_status,
                s.order_id AS matched_order_id,
                o.expected_cod_poisha::text AS matched_order_expected_cod_poisha,
                isr.adapter_id,
                isr.adapter_version,
                isr.business_event_key,
                isr.normalized_payload_hash,
                isr.created_at
           FROM public.import_source_rows AS isr
           LEFT JOIN public.shipments AS s
             ON s.organization_id = isr.organization_id
            AND s.id = isr.matched_shipment_id
           LEFT JOIN public.orders AS o
             ON o.organization_id = s.organization_id
            AND o.id = s.order_id
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDir.toUpperCase()}, isr.id ASC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        dataParams,
      );

      const rows: ImportSourceRowDto[] = rowsRes.rows.map((r) => {
        const gross = formatNullableBigInt(r.courier_reported_gross_cod_poisha);
        const delivery = formatNullableBigInt(r.courier_reported_delivery_fee_poisha);
        const ret = formatNullableBigInt(r.courier_reported_return_fee_poisha);
        const other = formatNullableBigInt(r.courier_reported_other_fee_poisha);
        const adj = formatNullableBigInt(r.courier_reported_adjustment_poisha);
        const net = formatNullableBigInt(r.courier_reported_net_settlement_poisha);
        const expectedCod = formatNullableBigInt(r.matched_order_expected_cod_poisha);

        return {
          id: r.id,
          importRecordId: r.import_record_id,
          sourceRowNumber: r.source_row_number,
          statementRef: r.statement_ref,
          consignmentRef: r.consignment_ref,
          merchantAccountRef: r.merchant_account_ref,
          reportedStatus: r.reported_status,
          statusDate: r.status_date,
          settlementDate: r.settlement_date,
          periodStart: r.period_start,
          periodEnd: r.period_end,
          currencyCode: r.currency_code.trim(),
          courierReported: {
            grossCodPoisha: gross.poisha,
            grossCodBdt: gross.bdt,
            deliveryFeePoisha: delivery.poisha,
            deliveryFeeBdt: delivery.bdt,
            returnFeePoisha: ret.poisha,
            returnFeeBdt: ret.bdt,
            otherFeePoisha: other.poisha,
            otherFeeBdt: other.bdt,
            adjustmentPoisha: adj.poisha,
            adjustmentBdt: adj.bdt,
            netSettlementPoisha: net.poisha,
            netSettlementBdt: net.bdt,
          },
          matchedShipmentId: r.matched_shipment_id,
          matchedShipmentStatus: r.matched_shipment_status,
          matchedOrderId: r.matched_order_id,
          matchedOrderExpectedCodPoisha: expectedCod.poisha,
          matchedOrderExpectedCodBdt: expectedCod.bdt,
          adapterId: r.adapter_id,
          adapterVersion: r.adapter_version,
          businessEventKey: r.business_event_key.trim(),
          normalizedPayloadHash: r.normalized_payload_hash.trim(),
          createdAt: r.created_at.toISOString(),
        };
      });

      return {
        importRecordId: importId,
        rows,
        pagination: {
          page,
          limit,
          total,
          totalPages,
        },
      };
    },
  );
}
