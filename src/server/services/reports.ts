import "server-only";

import type { PoolClient } from "pg";

import { sanitizeCsvExportCell } from "@/lib/csv/parser";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import {
  ApiValidationError,
  buildPaginationMeta,
  escapeSqlLikePattern,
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
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const ZERO = BigInt(0);
const TEN_THOUSAND = BigInt(10_000);
const HUNDRED = BigInt(100);
const REPORT_READ_RATE_LIMIT = 120;
const REPORT_EXPORT_RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

export const MAX_CSV_EXPORT_ROWS = 5_000;
export const REPORT_TIMEZONE = "Asia/Dhaka";

export const REPORT_PROVENANCE_CLASSES = [
  "LEGACY_UNCLASSIFIED",
  "SYNTHETIC_TEST",
] as const;
export type ReportProvenanceClass = (typeof REPORT_PROVENANCE_CLASSES)[number];

export const TREND_GRANULARITIES = ["daily", "weekly", "monthly"] as const;
export type TrendGranularity = (typeof TREND_GRANULARITIES)[number];

export const EXPORT_REPORT_TYPES = [
  "settlements",
  "couriers",
  "receipts",
  "outstanding",
  "discrepancies",
  "shipments",
] as const;
export type ExportReportType = (typeof EXPORT_REPORT_TYPES)[number];

const SETTLEMENT_STATUSES = [
  "OPEN",
  "PARTIALLY_CONFIRMED",
  "CONFIRMED",
  "DISPUTED",
  "CLOSED",
] as const;

const RECEIPT_STATUSES = ["RECORDED", "REVERSED"] as const;
const PAYMENT_CHANNELS = ["BANK_TRANSFER", "MFS", "CASH", "OTHER"] as const;
const SHIPMENT_STATUSES = [
  "DISPATCHED",
  "DELIVERED",
  "PARTIAL_DELIVERED",
  "RETURNED",
  "CANCELLED",
] as const;

const DISCREPANCY_CLASSIFICATIONS = [
  "POSITIVE_VARIANCE",
  "NEGATIVE_VARIANCE",
  "EXPECTED_UNAVAILABLE",
  "REPORTED_UNAVAILABLE",
  "REVIEW_REQUIRED",
  "MISSING_INPUT",
] as const;

const DISCREPANCY_REVIEW_STATUSES = [
  "OPEN",
  "IN_REVIEW",
  "REVIEWED",
  "REOPENED",
] as const;

export const SYNTHETIC_REPORT_NOTICE =
  "Synthetic Test Financial Data — Not Verified Real Bank/Courier Data. Strictly isolated from legacy/historical totals and restricted to approved development workspaces.";

export const LEGACY_REPORT_NOTICE =
  "Legacy Unclassified Historical Records — Not Verified Real Financial Data. Strictly isolated from SYNTHETIC_TEST records.";

export const CURRENT_BALANCE_SEMANTICS_NOTICE =
  "Allocated receipts and awaiting confirmation reflect CURRENT active allocation balances for the filtered settlement-date cohort (not historical as-of reconstruction).";

export const OPERATIONAL_SHIPMENT_NOTICE =
  "Manually recorded shipment statuses reflect workspace operational entries and are not independently verified courier performance metrics.";

export class ReportServiceError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ReportServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function serializeNullablePoisha(value: bigint | null): {
  readonly poisha: string | null;
  readonly bdt: string | null;
} {
  if (value === null) return { poisha: null, bdt: null };
  return {
    poisha: value.toString(),
    bdt: formatExactBigIntPoishaToDecimal(value),
  };
}

/**
 * Computes an exact 2-decimal percentage string using BigInt arithmetic only
 * (zero floating-point drift). Returns `null` whenever denominator <= 0.
 */
export function computeExactPercentString(
  numerator: bigint,
  denominator: bigint,
): string | null {
  if (denominator <= ZERO) return null;
  const neg = numerator < ZERO;
  const absNum = neg ? -numerator : numerator;
  // Scale to basis points (1/100th of 1%) with half-up rounding
  const scaled = (absNum * TEN_THOUSAND + denominator / BigInt(2)) / denominator;
  const whole = scaled / HUNDRED;
  const frac = (scaled % HUNDRED).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${frac}`;
}

function resolveTrendGranularity(
  explicit: TrendGranularity | null,
  dateFrom: string | null,
  dateTo: string | null,
): TrendGranularity {
  if (explicit) return explicit;
  if (dateFrom && dateTo) {
    const startMs = Date.parse(`${dateFrom}T00:00:00Z`);
    const endMs = Date.parse(`${dateTo}T00:00:00Z`);
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      const days = Math.max(0, Math.round((endMs - startMs) / 86_400_000));
      if (days <= 45) return "daily";
      if (days <= 180) return "weekly";
      return "monthly";
    }
  }
  return "daily";
}

function sqlDateBucketExpr(dateExpr: string, granularity: TrendGranularity): string {
  if (granularity === "monthly") {
    return `to_char(date_trunc('month', ${dateExpr}::timestamp), 'YYYY-MM-DD')`;
  }
  if (granularity === "weekly") {
    return `to_char(date_trunc('week', ${dateExpr}::timestamp), 'YYYY-MM-DD')`;
  }
  return `to_char(${dateExpr}::date, 'YYYY-MM-DD')`;
}

function assertProvenancePolicy(
  organizationId: string,
  provenanceClass: ReportProvenanceClass,
): void {
  if (provenanceClass !== "SYNTHETIC_TEST") return;
  const policy = resolveServerSyntheticImportPolicy(organizationId);
  if (!policy.allowed) {
    throw new ReportServiceError(
      policy.code,
      policy.statusCode,
      policy.message,
    );
  }
}

function parseProvenanceParam(
  searchParams: URLSearchParams,
): ReportProvenanceClass {
  const raw = parseOptionalEnumParam(
    searchParams,
    "provenanceClass",
    REPORT_PROVENANCE_CLASSES,
  );
  return raw ?? "LEGACY_UNCLASSIFIED";
}

function parseLowercaseEnumParam<T extends string>(
  searchParams: URLSearchParams,
  name: string,
  allowed: readonly T[],
): T | null {
  const raw = searchParams.get(name);
  if (raw === null || raw.trim() === "") return null;
  const norm = raw.trim().toLowerCase();
  if ((allowed as readonly string[]).includes(norm)) {
    return norm as T;
  }
  throw new ApiValidationError(
    `Invalid ${name} parameter. Allowed values: ${allowed.join(", ")}.`,
  );
}

function getDhakaTodayIso(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

// ---------------------------------------------------------------------------
// Shared Filter & Metadata Types
// ---------------------------------------------------------------------------
export interface ReportCommonMeta {
  readonly provenanceClass: ReportProvenanceClass;
  readonly isSyntheticTest: boolean;
  readonly provenanceNotice: string;
  readonly timezone: string;
  readonly dateBasis: string;
  readonly balanceSemantics: string;
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
  readonly courierId: string | null;
  readonly granularity?: TrendGranularity;
}

export interface SettlementCohortTotalsDto {
  readonly batchCount: number;
  readonly positiveBatchCount: number;
  readonly zeroBatchCount: number;
  readonly negativeBatchCount: number;
  readonly missingExpectedBatchCount: number;
  readonly isCompleteExpected: boolean;
  readonly completeExpectedSettlementPoisha: string | null;
  readonly completeExpectedSettlementBdt: string | null;
  readonly completeSignedVariancePoisha: string | null;
  readonly completeSignedVarianceBdt: string | null;
  readonly partialExpectedSettlementPoisha: string | null;
  readonly partialExpectedSettlementBdt: string | null;
  readonly partialSignedVariancePoisha: string | null;
  readonly partialSignedVarianceBdt: string | null;
  readonly courierReportedSettlementPoisha: string;
  readonly courierReportedSettlementBdt: string;
  readonly eligiblePositiveReportedPoisha: string;
  readonly eligiblePositiveReportedBdt: string;
  readonly activeAllocatedToPositivePoisha: string;
  readonly activeAllocatedToPositiveBdt: string;
  readonly awaitingConfirmationPoisha: string | null;
  readonly awaitingConfirmationBdt: string | null;
  readonly allocationProgressPercent: string | null;
  readonly allocationProgressDenominator: string;
}

export interface ReceiptCohortTotalsDto {
  readonly recordedReceiptCount: number;
  readonly reversedReceiptCount: number;
  readonly recordedReceiptsPoisha: string;
  readonly recordedReceiptsBdt: string;
  readonly activeAllocatedReceiptsPoisha: string;
  readonly activeAllocatedReceiptsBdt: string;
  readonly unallocatedReceiptBalancePoisha: string;
  readonly unallocatedReceiptBalanceBdt: string;
  readonly receiptAllocationRatePercent: string | null;
  readonly receiptAllocationRateDenominator: string;
}

export interface SettlementTrendPointDto {
  readonly bucketDate: string;
  readonly batchCount: number;
  readonly missingExpectedBatchCount: number;
  readonly expectedSettlementPoisha: string | null;
  readonly expectedSettlementBdt: string | null;
  readonly courierReportedSettlementPoisha: string;
  readonly courierReportedSettlementBdt: string;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly activeAllocatedPoisha: string;
  readonly activeAllocatedBdt: string;
  readonly awaitingConfirmationPoisha: string;
  readonly awaitingConfirmationBdt: string;
}

export interface DiscrepancyOverviewSummaryDto {
  readonly activeCasesCount: number;
  readonly openCasesCount: number;
  readonly inReviewCasesCount: number;
  readonly reviewedCasesCount: number;
  readonly reopenedCasesCount: number;
  readonly totalSignedVariancePoisha: string | null;
  readonly totalSignedVarianceBdt: string | null;
  readonly byClassification: readonly {
    readonly classification: string;
    readonly count: number;
  }[];
}

export interface FinancialOverviewReportDto {
  readonly meta: ReportCommonMeta;
  readonly settlements: SettlementCohortTotalsDto;
  readonly receipts: ReceiptCohortTotalsDto;
  readonly allocationActivityInRange: {
    readonly allocationCount: number;
    readonly allocatedPoisha: string;
    readonly allocatedBdt: string;
    readonly dateBasis: string;
  };
  readonly trend: readonly SettlementTrendPointDto[];
  readonly discrepancyAccessGranted: boolean;
  readonly discrepancies: DiscrepancyOverviewSummaryDto | null;
  readonly couriers: readonly {
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
  }[];
}

// ---------------------------------------------------------------------------
// Internal Helper: Consistent Settlement Cohort Aggregation (zero fan-out)
// ---------------------------------------------------------------------------
async function querySettlementCohortTotals(
  client: PoolClient,
  params: {
    organizationId: string;
    provenanceClass: ReportProvenanceClass;
    dateFrom: string | null;
    dateTo: string | null;
    courierId: string | null;
    status: string | null;
    search: string | null;
  },
): Promise<SettlementCohortTotalsDto> {
  const conds: string[] = [
    "b.organization_id = $1",
    "b.provenance_class = $2",
  ];
  const vals: unknown[] = [params.organizationId, params.provenanceClass];

  if (params.courierId) {
    vals.push(params.courierId);
    conds.push(`b.courier_id = $${vals.length}`);
  }
  if (params.status) {
    vals.push(params.status);
    conds.push(`b.status = $${vals.length}`);
  }
  if (params.dateFrom) {
    vals.push(params.dateFrom);
    conds.push(`b.statement_date >= $${vals.length}::date`);
  }
  if (params.dateTo) {
    vals.push(params.dateTo);
    conds.push(`b.statement_date <= $${vals.length}::date`);
  }
  if (params.search) {
    vals.push(`%${escapeSqlLikePattern(params.search)}%`);
    conds.push(`b.external_batch_ref ILIKE $${vals.length} ESCAPE '\\'`);
  }

  const whereSql = conds.join(" AND ");
  const res = await client.query<{
    batch_count: number;
    positive_count: number;
    zero_count: number;
    negative_count: number;
    missing_expected_count: number;
    reported_sum: string;
    positive_reported_sum: string;
    expected_sum: string | null;
    reported_with_expected_sum: string | null;
    allocated_to_positive_sum: string;
  }>(
    `WITH filtered_batches AS (
       SELECT b.id,
              b.courier_reported_settlement_poisha,
              b.expected_settlement_poisha
         FROM public.settlement_batches AS b
        WHERE ${whereSql}
     ),
     item_sums AS (
       SELECT si.settlement_batch_id,
              count(*)::int AS item_count,
              SUM(
                si.expected_cod_poisha::numeric
                - si.expected_delivery_charge_poisha::numeric
                - si.expected_return_charge_poisha::numeric
                - si.expected_other_charge_poisha::numeric
                + si.expected_adjustment_poisha::numeric
              ) AS expected_net
         FROM public.settlement_items AS si
        WHERE si.organization_id = $1
          AND si.settlement_batch_id IN (SELECT id FROM filtered_batches)
        GROUP BY si.settlement_batch_id
     ),
     alloc_sums AS (
       SELECT ra.settlement_batch_id,
              COALESCE(SUM(ra.allocated_poisha::numeric), 0) AS allocated_net
         FROM public.receipt_allocations AS ra
        WHERE ra.organization_id = $1
          AND ra.provenance_class = $2
          AND ra.status = 'ACTIVE'
          AND ra.settlement_batch_id IN (SELECT id FROM filtered_batches)
        GROUP BY ra.settlement_batch_id
     ),
     per_batch AS (
       SELECT fb.id,
              fb.courier_reported_settlement_poisha::numeric AS reported,
              CASE
                WHEN COALESCE(it.item_count, 0) > 0 THEN it.expected_net
                WHEN fb.expected_settlement_poisha IS NOT NULL THEN fb.expected_settlement_poisha::numeric
                ELSE NULL
              END AS expected,
              COALESCE(al.allocated_net, 0) AS allocated
         FROM filtered_batches AS fb
         LEFT JOIN item_sums AS it ON it.settlement_batch_id = fb.id
         LEFT JOIN alloc_sums AS al ON al.settlement_batch_id = fb.id
     )
     SELECT count(*)::int AS batch_count,
            count(*) FILTER (WHERE reported > 0)::int AS positive_count,
            count(*) FILTER (WHERE reported = 0)::int AS zero_count,
            count(*) FILTER (WHERE reported < 0)::int AS negative_count,
            count(*) FILTER (WHERE expected IS NULL)::int AS missing_expected_count,
            COALESCE(SUM(reported), 0)::text AS reported_sum,
            COALESCE(SUM(CASE WHEN reported > 0 THEN reported ELSE 0 END), 0)::text AS positive_reported_sum,
            SUM(expected)::text AS expected_sum,
            SUM(CASE WHEN expected IS NOT NULL THEN reported ELSE NULL END)::text AS reported_with_expected_sum,
            COALESCE(SUM(CASE WHEN reported > 0 THEN allocated ELSE 0 END), 0)::text AS allocated_to_positive_sum
       FROM per_batch`,
    vals,
  );

  const row = res.rows[0]!;
  const batchCount = row.batch_count ?? 0;
  const positiveCount = row.positive_count ?? 0;
  const zeroCount = row.zero_count ?? 0;
  const negativeCount = row.negative_count ?? 0;
  const missingExpected = row.missing_expected_count ?? 0;

  const reported = parseExactBigIntPoishaString(row.reported_sum ?? "0", "reported_sum");
  const positiveReported = parseExactBigIntPoishaString(
    row.positive_reported_sum ?? "0",
    "positive_reported_sum",
  );
  const allocatedPos = parseExactBigIntPoishaString(
    row.allocated_to_positive_sum ?? "0",
    "allocated_to_positive_sum",
  );

  const hasSomeExpected = row.expected_sum !== null && row.reported_with_expected_sum !== null;
  const partialExpected = hasSomeExpected
    ? parseExactBigIntPoishaString(row.expected_sum!, "expected_sum")
    : null;
  const partialReported = hasSomeExpected
    ? parseExactBigIntPoishaString(
        row.reported_with_expected_sum!,
        "reported_with_expected_sum",
      )
    : null;
  const partialVariance =
    partialExpected !== null && partialReported !== null
      ? partialExpected - partialReported
      : null;

  const isCompleteExpected = batchCount > 0 && missingExpected === 0;
  const completeExpected = isCompleteExpected ? partialExpected : null;
  const completeVariance = isCompleteExpected ? partialVariance : null;

  const awaiting =
    positiveCount > 0 ? positiveReported - allocatedPos : null;

  const compExpSer = serializeNullablePoisha(completeExpected);
  const compVarSer = serializeNullablePoisha(completeVariance);
  const partExpSer = serializeNullablePoisha(partialExpected);
  const partVarSer = serializeNullablePoisha(partialVariance);
  const awaitSer = serializeNullablePoisha(awaiting);

  return {
    batchCount,
    positiveBatchCount: positiveCount,
    zeroBatchCount: zeroCount,
    negativeBatchCount: negativeCount,
    missingExpectedBatchCount: missingExpected,
    isCompleteExpected,
    completeExpectedSettlementPoisha: compExpSer.poisha,
    completeExpectedSettlementBdt: compExpSer.bdt,
    completeSignedVariancePoisha: compVarSer.poisha,
    completeSignedVarianceBdt: compVarSer.bdt,
    partialExpectedSettlementPoisha: partExpSer.poisha,
    partialExpectedSettlementBdt: partExpSer.bdt,
    partialSignedVariancePoisha: partVarSer.poisha,
    partialSignedVarianceBdt: partVarSer.bdt,
    courierReportedSettlementPoisha: reported.toString(),
    courierReportedSettlementBdt: formatExactBigIntPoishaToDecimal(reported),
    eligiblePositiveReportedPoisha: positiveReported.toString(),
    eligiblePositiveReportedBdt: formatExactBigIntPoishaToDecimal(positiveReported),
    activeAllocatedToPositivePoisha: allocatedPos.toString(),
    activeAllocatedToPositiveBdt: formatExactBigIntPoishaToDecimal(allocatedPos),
    awaitingConfirmationPoisha: awaitSer.poisha,
    awaitingConfirmationBdt: awaitSer.bdt,
    allocationProgressPercent: computeExactPercentString(
      allocatedPos,
      positiveReported,
    ),
    allocationProgressDenominator:
      "eligiblePositiveReportedPoisha (sum of positive courier_reported_settlement_poisha > 0 only; zero and negative settlements excluded)",
  };
}

async function queryReceiptCohortTotals(
  client: PoolClient,
  params: {
    organizationId: string;
    provenanceClass: ReportProvenanceClass;
    dateFrom: string | null;
    dateTo: string | null;
    courierId: string | null;
    paymentChannel: string | null;
    status: string | null;
    search: string | null;
  },
): Promise<ReceiptCohortTotalsDto> {
  const conds: string[] = [
    "r.organization_id = $1",
    "r.provenance_class = $2",
  ];
  const vals: unknown[] = [params.organizationId, params.provenanceClass];

  if (params.courierId) {
    vals.push(params.courierId);
    conds.push(`r.courier_id = $${vals.length}`);
  }
  if (params.paymentChannel) {
    vals.push(params.paymentChannel);
    conds.push(`r.payment_channel = $${vals.length}`);
  }
  if (params.status) {
    vals.push(params.status);
    conds.push(`r.status = $${vals.length}`);
  }
  if (params.dateFrom) {
    vals.push(params.dateFrom);
    conds.push(`r.received_date >= $${vals.length}::date`);
  }
  if (params.dateTo) {
    vals.push(params.dateTo);
    conds.push(`r.received_date <= $${vals.length}::date`);
  }
  if (params.search) {
    vals.push(`%${escapeSqlLikePattern(params.search)}%`);
    conds.push(
      `(r.reference ILIKE $${vals.length} ESCAPE '\\' OR COALESCE(r.transaction_ref, '') ILIKE $${vals.length} ESCAPE '\\')`,
    );
  }

  const whereSql = conds.join(" AND ");
  const res = await client.query<{
    recorded_cnt: number;
    reversed_cnt: number;
    recorded_sum: string;
    allocated_sum: string;
  }>(
    `WITH filtered_receipts AS (
       SELECT r.id, r.amount_poisha, r.status
         FROM public.receipts AS r
        WHERE ${whereSql}
     ),
     alloc_sums AS (
       SELECT ra.receipt_id,
              COALESCE(SUM(ra.allocated_poisha::numeric), 0) AS allocated_net
         FROM public.receipt_allocations AS ra
        WHERE ra.organization_id = $1
          AND ra.provenance_class = $2
          AND ra.status = 'ACTIVE'
          AND ra.receipt_id IN (SELECT id FROM filtered_receipts)
        GROUP BY ra.receipt_id
     )
     SELECT count(*) FILTER (WHERE fr.status = 'RECORDED')::int AS recorded_cnt,
            count(*) FILTER (WHERE fr.status = 'REVERSED')::int AS reversed_cnt,
            COALESCE(SUM(CASE WHEN fr.status = 'RECORDED' THEN fr.amount_poisha::numeric ELSE 0 END), 0)::text AS recorded_sum,
            COALESCE(SUM(CASE WHEN fr.status = 'RECORDED' THEN COALESCE(al.allocated_net, 0) ELSE 0 END), 0)::text AS allocated_sum
       FROM filtered_receipts AS fr
       LEFT JOIN alloc_sums AS al ON al.receipt_id = fr.id`,
    vals,
  );

  const row = res.rows[0]!;
  const recorded = parseExactBigIntPoishaString(row.recorded_sum ?? "0", "recorded_sum");
  const allocated = parseExactBigIntPoishaString(row.allocated_sum ?? "0", "allocated_sum");
  const unallocated = recorded - allocated;

  return {
    recordedReceiptCount: row.recorded_cnt ?? 0,
    reversedReceiptCount: row.reversed_cnt ?? 0,
    recordedReceiptsPoisha: recorded.toString(),
    recordedReceiptsBdt: formatExactBigIntPoishaToDecimal(recorded),
    activeAllocatedReceiptsPoisha: allocated.toString(),
    activeAllocatedReceiptsBdt: formatExactBigIntPoishaToDecimal(allocated),
    unallocatedReceiptBalancePoisha: unallocated.toString(),
    unallocatedReceiptBalanceBdt: formatExactBigIntPoishaToDecimal(unallocated),
    receiptAllocationRatePercent: computeExactPercentString(allocated, recorded),
    receiptAllocationRateDenominator:
      "recordedReceiptsPoisha (sum of RECORDED receipts in filtered receipt-date cohort)",
  };
}

// ---------------------------------------------------------------------------
// 1. GET /api/reports/overview
// ---------------------------------------------------------------------------
export async function getFinancialOverviewReport(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<FinancialOverviewReportDto> {
  const provenanceClass = parseProvenanceParam(searchParams);
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const explicitGran = parseLowercaseEnumParam(
    searchParams,
    "granularity",
    TREND_GRANULARITIES,
  );
  const granularity = resolveTrendGranularity(explicitGran, dateFrom, dateTo);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reports:financial:read", readOnlySnapshot: true },
    async ({ client, organization, membership, session }) => {
      await checkApiRateLimit({
        scope: "api:reports:read",
        key: `${session.authUserId}:${organization.id}`,
        limit: REPORT_READ_RATE_LIMIT,
        windowMs: RATE_WINDOW_MS,
      });
      assertProvenancePolicy(organization.id, provenanceClass);

      const canReadDiscrepancies = roleHasPermission(
        membership.role,
        "discrepancies:read",
      );

      // Build settlement trend query
      const tConds: string[] = [
        "b.organization_id = $1",
        "b.provenance_class = $2",
      ];
      const tVals: unknown[] = [organization.id, provenanceClass];
      if (courierId) {
        tVals.push(courierId);
        tConds.push(`b.courier_id = $${tVals.length}`);
      }
      if (dateFrom) {
        tVals.push(dateFrom);
        tConds.push(`b.statement_date >= $${tVals.length}::date`);
      }
      if (dateTo) {
        tVals.push(dateTo);
        tConds.push(`b.statement_date <= $${tVals.length}::date`);
      }
      const bucketExpr = sqlDateBucketExpr("b.statement_date", granularity);

      // Build allocation-date activity query (Asia/Dhaka)
      const aConds: string[] = [
        "ra.organization_id = $1",
        "ra.provenance_class = $2",
        "ra.status = 'ACTIVE'",
      ];
      const aVals: unknown[] = [organization.id, provenanceClass];
      if (courierId) {
        aVals.push(courierId);
        aConds.push(`r.courier_id = $${aVals.length}`);
      }
      if (dateFrom) {
        aVals.push(dateFrom);
        aConds.push(`(ra.created_at AT TIME ZONE '${REPORT_TIMEZONE}')::date >= $${aVals.length}::date`);
      }
      if (dateTo) {
        aVals.push(dateTo);
        aConds.push(`(ra.created_at AT TIME ZONE '${REPORT_TIMEZONE}')::date <= $${aVals.length}::date`);
      }

      const settlements = await querySettlementCohortTotals(client, {
        organizationId: organization.id,
        provenanceClass,
        dateFrom,
        dateTo,
        courierId,
        status: null,
        search: null,
      });
      const receipts = await queryReceiptCohortTotals(client, {
        organizationId: organization.id,
        provenanceClass,
        dateFrom,
        dateTo,
        courierId,
        paymentChannel: null,
        status: null,
        search: null,
      });
      const trendRes = await client.query<{
            bucket_date: string;
            batch_count: number;
            missing_expected_cnt: number;
            expected_sum: string | null;
            reported_sum: string;
            reported_with_expected_sum: string | null;
            allocated_pos_sum: string;
            positive_reported_sum: string;
          }>(
            `WITH filtered_batches AS (
               SELECT b.id,
                      ${bucketExpr} AS bucket_date,
                      b.courier_reported_settlement_poisha,
                      b.expected_settlement_poisha
                 FROM public.settlement_batches AS b
                WHERE ${tConds.join(" AND ")}
             ),
             item_sums AS (
               SELECT si.settlement_batch_id,
                      count(*)::int AS item_count,
                      SUM(
                        si.expected_cod_poisha::numeric
                        - si.expected_delivery_charge_poisha::numeric
                        - si.expected_return_charge_poisha::numeric
                        - si.expected_other_charge_poisha::numeric
                        + si.expected_adjustment_poisha::numeric
                      ) AS expected_net
                 FROM public.settlement_items AS si
                WHERE si.organization_id = $1
                  AND si.settlement_batch_id IN (SELECT id FROM filtered_batches)
                GROUP BY si.settlement_batch_id
             ),
             alloc_sums AS (
               SELECT ra.settlement_batch_id,
                      COALESCE(SUM(ra.allocated_poisha::numeric), 0) AS allocated_net
                 FROM public.receipt_allocations AS ra
                WHERE ra.organization_id = $1
                  AND ra.provenance_class = $2
                  AND ra.status = 'ACTIVE'
                  AND ra.settlement_batch_id IN (SELECT id FROM filtered_batches)
                GROUP BY ra.settlement_batch_id
             ),
             per_batch AS (
               SELECT fb.bucket_date,
                      fb.courier_reported_settlement_poisha::numeric AS reported,
                      CASE
                        WHEN COALESCE(it.item_count, 0) > 0 THEN it.expected_net
                        WHEN fb.expected_settlement_poisha IS NOT NULL THEN fb.expected_settlement_poisha::numeric
                        ELSE NULL
                      END AS expected,
                      COALESCE(al.allocated_net, 0) AS allocated
                 FROM filtered_batches AS fb
                 LEFT JOIN item_sums AS it ON it.settlement_batch_id = fb.id
                 LEFT JOIN alloc_sums AS al ON al.settlement_batch_id = fb.id
             )
             SELECT bucket_date,
                    count(*)::int AS batch_count,
                    count(*) FILTER (WHERE expected IS NULL)::int AS missing_expected_cnt,
                    SUM(expected)::text AS expected_sum,
                    COALESCE(SUM(reported), 0)::text AS reported_sum,
                    SUM(CASE WHEN expected IS NOT NULL THEN reported ELSE NULL END)::text AS reported_with_expected_sum,
                    COALESCE(SUM(CASE WHEN reported > 0 THEN allocated ELSE 0 END), 0)::text AS allocated_pos_sum,
                    COALESCE(SUM(CASE WHEN reported > 0 THEN reported ELSE 0 END), 0)::text AS positive_reported_sum
               FROM per_batch
              GROUP BY bucket_date
              ORDER BY bucket_date ASC
              LIMIT 180`,
            tVals,
          );
      const allocActivityRes = await client.query<{ cnt: number; total_poisha: string }>(
            `SELECT count(*)::int AS cnt,
                    COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS total_poisha
               FROM public.receipt_allocations AS ra
               JOIN public.receipts AS r
                 ON r.organization_id = ra.organization_id
                AND r.id = ra.receipt_id
              WHERE ${aConds.join(" AND ")}`,
            aVals,
          );
      const couriersRes = await client.query<{ id: string; code: string; display_name: string }>(
            `SELECT id, code, display_name
               FROM public.couriers
              WHERE organization_id = $1
              ORDER BY display_name ASC
              LIMIT 100`,
            [organization.id],
          );

      let discrepancies: DiscrepancyOverviewSummaryDto | null = null;
      if (canReadDiscrepancies) {
        const dConds: string[] = [
          "dc.organization_id = $1",
          "dc.is_superseded = false",
          "rr.status = 'ACTIVE'",
          provenanceClass === "SYNTHETIC_TEST"
            ? "dc.is_synthetic_test = true"
            : "dc.is_synthetic_test = false",
        ];
        const dVals: unknown[] = [organization.id];
        if (courierId) {
          dVals.push(courierId);
          dConds.push(`dc.courier_id = $${dVals.length}`);
        }
        if (dateFrom) {
          dVals.push(dateFrom);
          dConds.push(`(dc.created_at AT TIME ZONE '${REPORT_TIMEZONE}')::date >= $${dVals.length}::date`);
        }
        if (dateTo) {
          dVals.push(dateTo);
          dConds.push(`(dc.created_at AT TIME ZONE '${REPORT_TIMEZONE}')::date <= $${dVals.length}::date`);
        }
        const dWhere = dConds.join(" AND ");
        const dSumRes = await client.query<{
            total_cnt: number;
            open_cnt: number;
            in_review_cnt: number;
            reviewed_cnt: number;
            reopened_cnt: number;
            variance_sum: string | null;
          }>(
            `SELECT count(*)::int AS total_cnt,
                    count(*) FILTER (WHERE dc.review_status = 'OPEN')::int AS open_cnt,
                    count(*) FILTER (WHERE dc.review_status = 'IN_REVIEW')::int AS in_review_cnt,
                    count(*) FILTER (WHERE dc.review_status = 'REVIEWED')::int AS reviewed_cnt,
                    count(*) FILTER (WHERE dc.review_status = 'REOPENED')::int AS reopened_cnt,
                    SUM(dc.signed_variance_poisha::numeric)::text AS variance_sum
               FROM public.discrepancy_cases AS dc
               JOIN public.reconciliation_runs AS rr
                 ON rr.organization_id = dc.organization_id
                AND rr.id = dc.reconciliation_run_id
              WHERE ${dWhere}`,
            dVals,
          );
        const dClassRes = await client.query<{ classification: string; cnt: number }>(
            `SELECT dc.classification, count(*)::int AS cnt
               FROM public.discrepancy_cases AS dc
               JOIN public.reconciliation_runs AS rr
                 ON rr.organization_id = dc.organization_id
                AND rr.id = dc.reconciliation_run_id
              WHERE ${dWhere}
              GROUP BY dc.classification
              ORDER BY cnt DESC, dc.classification ASC`,
            dVals,
          );
        const ds = dSumRes.rows[0]!;
        const vBig =
          ds.variance_sum !== null
            ? parseExactBigIntPoishaString(ds.variance_sum, "variance_sum")
            : null;
        const vSer = serializeNullablePoisha(vBig);
        discrepancies = {
          activeCasesCount: ds.total_cnt ?? 0,
          openCasesCount: ds.open_cnt ?? 0,
          inReviewCasesCount: ds.in_review_cnt ?? 0,
          reviewedCasesCount: ds.reviewed_cnt ?? 0,
          reopenedCasesCount: ds.reopened_cnt ?? 0,
          totalSignedVariancePoisha: vSer.poisha,
          totalSignedVarianceBdt: vSer.bdt,
          byClassification: dClassRes.rows.map((r) => ({
            classification: r.classification,
            count: r.cnt,
          })),
        };
      }

      const trend: SettlementTrendPointDto[] = trendRes.rows.map((r) => {
        const rep = parseExactBigIntPoishaString(r.reported_sum, "reported_sum");
        const exp =
          r.expected_sum !== null
            ? parseExactBigIntPoishaString(r.expected_sum, "expected_sum")
            : null;
        const repExp =
          r.reported_with_expected_sum !== null
            ? parseExactBigIntPoishaString(
                r.reported_with_expected_sum,
                "reported_with_expected_sum",
              )
            : null;
        const variance = exp !== null && repExp !== null ? exp - repExp : null;
        const alloc = parseExactBigIntPoishaString(
          r.allocated_pos_sum,
          "allocated_pos_sum",
        );
        const posRep = parseExactBigIntPoishaString(
          r.positive_reported_sum,
          "positive_reported_sum",
        );
        const awaiting = posRep - alloc;
        const expSer = serializeNullablePoisha(exp);
        const varSer = serializeNullablePoisha(variance);
        return {
          bucketDate: r.bucket_date,
          batchCount: r.batch_count,
          missingExpectedBatchCount: r.missing_expected_cnt,
          expectedSettlementPoisha: expSer.poisha,
          expectedSettlementBdt: expSer.bdt,
          courierReportedSettlementPoisha: rep.toString(),
          courierReportedSettlementBdt: formatExactBigIntPoishaToDecimal(rep),
          signedVariancePoisha: varSer.poisha,
          signedVarianceBdt: varSer.bdt,
          activeAllocatedPoisha: alloc.toString(),
          activeAllocatedBdt: formatExactBigIntPoishaToDecimal(alloc),
          awaitingConfirmationPoisha: awaiting.toString(),
          awaitingConfirmationBdt: formatExactBigIntPoishaToDecimal(awaiting),
        };
      });

      const actTotal = parseExactBigIntPoishaString(
        allocActivityRes.rows[0]?.total_poisha ?? "0",
        "total_poisha",
      );

      return {
        meta: {
          provenanceClass,
          isSyntheticTest: provenanceClass === "SYNTHETIC_TEST",
          provenanceNotice:
            provenanceClass === "SYNTHETIC_TEST"
              ? SYNTHETIC_REPORT_NOTICE
              : LEGACY_REPORT_NOTICE,
          timezone: REPORT_TIMEZONE,
          dateBasis:
            "Settlements & trends by settlement_batches.statement_date; Receipts by receipts.received_date; Allocation activity by receipt_allocations.created_at (Asia/Dhaka).",
          balanceSemantics: CURRENT_BALANCE_SEMANTICS_NOTICE,
          dateFrom,
          dateTo,
          courierId,
          granularity,
        },
        settlements,
        receipts,
        allocationActivityInRange: {
          allocationCount: allocActivityRes.rows[0]?.cnt ?? 0,
          allocatedPoisha: actTotal.toString(),
          allocatedBdt: formatExactBigIntPoishaToDecimal(actTotal),
          dateBasis: "receipt_allocations.created_at (Asia/Dhaka)",
        },
        trend,
        discrepancyAccessGranted: canReadDiscrepancies,
        discrepancies,
        couriers: couriersRes.rows.map((c) => ({
          id: c.id,
          code: c.code,
          displayName: c.display_name,
        })),
      };
    },
  );
}

// ---------------------------------------------------------------------------
// 2. GET /api/reports/settlements
// ---------------------------------------------------------------------------
export interface SettlementReportRowDto {
  readonly id: string;
  readonly externalBatchRef: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly statementDate: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: string;
  readonly provenanceClass: ReportProvenanceClass;
  readonly itemCount: number;
  readonly expectedSettlementPoisha: string | null;
  readonly expectedSettlementBdt: string | null;
  readonly courierReportedSettlementPoisha: string;
  readonly courierReportedSettlementBdt: string;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly activeAllocatedPoisha: string;
  readonly activeAllocatedBdt: string;
  readonly awaitingConfirmationPoisha: string | null;
  readonly awaitingConfirmationBdt: string | null;
  readonly allocationProgressPercent: string | null;
}

export async function getSettlementsReport(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly meta: ReportCommonMeta;
  readonly summary: SettlementCohortTotalsDto;
  readonly items: readonly SettlementReportRowDto[];
  readonly pagination: PaginationMeta;
}> {
  const provenanceClass = parseProvenanceParam(searchParams);
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const status = parseOptionalEnumParam(searchParams, "status", SETTLEMENT_STATUSES);
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const pagination = parsePagination(searchParams);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reports:financial:read", readOnlySnapshot: true },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:reports:read",
        key: `${session.authUserId}:${organization.id}`,
        limit: REPORT_READ_RATE_LIMIT,
        windowMs: RATE_WINDOW_MS,
      });
      assertProvenancePolicy(organization.id, provenanceClass);

      const conds: string[] = [
        "b.organization_id = $1",
        "b.provenance_class = $2",
      ];
      const vals: unknown[] = [organization.id, provenanceClass];
      if (courierId) {
        vals.push(courierId);
        conds.push(`b.courier_id = $${vals.length}`);
      }
      if (status) {
        vals.push(status);
        conds.push(`b.status = $${vals.length}`);
      }
      if (dateFrom) {
        vals.push(dateFrom);
        conds.push(`b.statement_date >= $${vals.length}::date`);
      }
      if (dateTo) {
        vals.push(dateTo);
        conds.push(`b.statement_date <= $${vals.length}::date`);
      }
      if (search) {
        vals.push(`%${escapeSqlLikePattern(search)}%`);
        conds.push(`b.external_batch_ref ILIKE $${vals.length} ESCAPE '\\'`);
      }
      const whereSql = conds.join(" AND ");

      const listParams = [...vals, pagination.limit, pagination.offset];
      const summary = await querySettlementCohortTotals(client, {
        organizationId: organization.id,
        provenanceClass,
        dateFrom,
        dateTo,
        courierId,
        status,
        search,
      });
      const rowsRes = await client.query<{
          id: string;
          external_batch_ref: string;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          statement_date: string;
          period_start: string;
          period_end: string;
          status: string;
          provenance_class: ReportProvenanceClass;
          item_count: number;
          expected_net: string | null;
          reported_net: string;
          allocated_net: string;
        }>(
          `WITH paged AS (
             SELECT b.id, b.external_batch_ref, b.courier_id, b.statement_date,
                    b.period_start, b.period_end, b.status, b.provenance_class,
                    b.courier_reported_settlement_poisha, b.expected_settlement_poisha
               FROM public.settlement_batches AS b
              WHERE ${whereSql}
              ORDER BY b.statement_date DESC, b.id DESC
              LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
           ),
           item_sums AS (
             SELECT si.settlement_batch_id,
                    count(*)::int AS item_count,
                    SUM(
                      si.expected_cod_poisha::numeric
                      - si.expected_delivery_charge_poisha::numeric
                      - si.expected_return_charge_poisha::numeric
                      - si.expected_other_charge_poisha::numeric
                      + si.expected_adjustment_poisha::numeric
                    )::text AS expected_net
               FROM public.settlement_items AS si
              WHERE si.organization_id = $1
                AND si.settlement_batch_id IN (SELECT id FROM paged)
              GROUP BY si.settlement_batch_id
           ),
           alloc_sums AS (
             SELECT ra.settlement_batch_id,
                    COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS allocated_net
               FROM public.receipt_allocations AS ra
              WHERE ra.organization_id = $1
                AND ra.provenance_class = $2
                AND ra.status = 'ACTIVE'
                AND ra.settlement_batch_id IN (SELECT id FROM paged)
              GROUP BY ra.settlement_batch_id
           )
           SELECT p.id, p.external_batch_ref, p.courier_id,
                  c.code AS courier_code, c.display_name AS courier_display_name,
                  p.statement_date::text AS statement_date,
                  p.period_start::text AS period_start,
                  p.period_end::text AS period_end,
                  p.status, p.provenance_class,
                  COALESCE(it.item_count, 0)::int AS item_count,
                  COALESCE(it.expected_net, p.expected_settlement_poisha::text) AS expected_net,
                  p.courier_reported_settlement_poisha::text AS reported_net,
                  COALESCE(al.allocated_net, '0') AS allocated_net
             FROM paged AS p
             JOIN public.couriers AS c
               ON c.organization_id = $1 AND c.id = p.courier_id
             LEFT JOIN item_sums AS it ON it.settlement_batch_id = p.id
             LEFT JOIN alloc_sums AS al ON al.settlement_batch_id = p.id
            ORDER BY p.statement_date DESC, p.id DESC`,
          listParams,
        );

      const items: SettlementReportRowDto[] = rowsRes.rows.map((r) => {
        const rep = parseDbBigIntPoisha(r.reported_net, "reported_net");
        const exp =
          r.expected_net !== null
            ? parseExactBigIntPoishaString(r.expected_net, "expected_net")
            : null;
        const alloc = parseExactBigIntPoishaString(r.allocated_net, "allocated_net");
        const awaiting = rep > ZERO ? rep - alloc : null;
        const variance = exp !== null ? exp - rep : null;
        const expSer = serializeNullablePoisha(exp);
        const varSer = serializeNullablePoisha(variance);
        const awaitSer = serializeNullablePoisha(awaiting);
        return {
          id: r.id,
          externalBatchRef: r.external_batch_ref,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          statementDate: r.statement_date,
          periodStart: r.period_start,
          periodEnd: r.period_end,
          status: r.status,
          provenanceClass: r.provenance_class,
          itemCount: r.item_count,
          expectedSettlementPoisha: expSer.poisha,
          expectedSettlementBdt: expSer.bdt,
          courierReportedSettlementPoisha: rep.toString(),
          courierReportedSettlementBdt: formatExactBigIntPoishaToDecimal(rep),
          signedVariancePoisha: varSer.poisha,
          signedVarianceBdt: varSer.bdt,
          activeAllocatedPoisha: alloc.toString(),
          activeAllocatedBdt: formatExactBigIntPoishaToDecimal(alloc),
          awaitingConfirmationPoisha: awaitSer.poisha,
          awaitingConfirmationBdt: awaitSer.bdt,
          allocationProgressPercent:
            rep > ZERO ? computeExactPercentString(alloc, rep) : null,
        };
      });

      return {
        meta: {
          provenanceClass,
          isSyntheticTest: provenanceClass === "SYNTHETIC_TEST",
          provenanceNotice:
            provenanceClass === "SYNTHETIC_TEST"
              ? SYNTHETIC_REPORT_NOTICE
              : LEGACY_REPORT_NOTICE,
          timezone: REPORT_TIMEZONE,
          dateBasis: "settlement_batches.statement_date",
          balanceSemantics: CURRENT_BALANCE_SEMANTICS_NOTICE,
          dateFrom,
          dateTo,
          courierId,
        },
        summary,
        items,
        pagination: buildPaginationMeta(pagination, summary.batchCount),
      };
    },
  );
}

// ---------------------------------------------------------------------------
// 3. GET /api/reports/couriers
// ---------------------------------------------------------------------------
export interface CourierReportRowDto {
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly isActive: boolean;
  readonly batchCount: number;
  readonly positiveBatchCount: number;
  readonly missingExpectedBatchCount: number;
  readonly expectedSettlementPoisha: string | null;
  readonly expectedSettlementBdt: string | null;
  readonly courierReportedSettlementPoisha: string;
  readonly courierReportedSettlementBdt: string;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly eligiblePositiveReportedPoisha: string;
  readonly eligiblePositiveReportedBdt: string;
  readonly activeAllocatedToPositivePoisha: string;
  readonly activeAllocatedToPositiveBdt: string;
  readonly awaitingConfirmationPoisha: string | null;
  readonly awaitingConfirmationBdt: string | null;
  readonly allocationProgressPercent: string | null;
  readonly recordedReceiptsPoisha: string;
  readonly recordedReceiptsBdt: string;
}

export async function getCouriersReport(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly meta: ReportCommonMeta;
  readonly items: readonly CourierReportRowDto[];
}> {
  const provenanceClass = parseProvenanceParam(searchParams);
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reports:financial:read", readOnlySnapshot: true },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:reports:read",
        key: `${session.authUserId}:${organization.id}`,
        limit: REPORT_READ_RATE_LIMIT,
        windowMs: RATE_WINDOW_MS,
      });
      assertProvenancePolicy(organization.id, provenanceClass);

      const bConds: string[] = [
        "b.organization_id = $1",
        "b.provenance_class = $2",
      ];
      const rConds: string[] = [
        "r.organization_id = $1",
        "r.provenance_class = $2",
        "r.status = 'RECORDED'",
      ];
      const cConds: string[] = ["c.organization_id = $1"];
      const vals: unknown[] = [organization.id, provenanceClass];

      if (courierId) {
        vals.push(courierId);
        bConds.push(`b.courier_id = $${vals.length}`);
        rConds.push(`r.courier_id = $${vals.length}`);
        cConds.push(`c.id = $${vals.length}`);
      }
      if (dateFrom) {
        vals.push(dateFrom);
        bConds.push(`b.statement_date >= $${vals.length}::date`);
        rConds.push(`r.received_date >= $${vals.length}::date`);
      }
      if (dateTo) {
        vals.push(dateTo);
        bConds.push(`b.statement_date <= $${vals.length}::date`);
        rConds.push(`r.received_date <= $${vals.length}::date`);
      }

      const res = await client.query<{
        courier_id: string;
        courier_code: string;
        courier_display_name: string;
        is_active: boolean;
        batch_count: number;
        positive_batch_count: number;
        missing_expected_count: number;
        expected_sum: string | null;
        reported_with_expected_sum: string | null;
        reported_sum: string;
        positive_reported_sum: string;
        allocated_pos_sum: string;
        receipts_sum: string;
      }>(
        `WITH filtered_batches AS (
           SELECT b.id, b.courier_id, b.courier_reported_settlement_poisha, b.expected_settlement_poisha
             FROM public.settlement_batches AS b
            WHERE ${bConds.join(" AND ")}
         ),
         item_sums AS (
           SELECT si.settlement_batch_id,
                  count(*)::int AS item_count,
                  SUM(
                    si.expected_cod_poisha::numeric
                    - si.expected_delivery_charge_poisha::numeric
                    - si.expected_return_charge_poisha::numeric
                    - si.expected_other_charge_poisha::numeric
                    + si.expected_adjustment_poisha::numeric
                  ) AS expected_net
             FROM public.settlement_items AS si
            WHERE si.organization_id = $1
              AND si.settlement_batch_id IN (SELECT id FROM filtered_batches)
            GROUP BY si.settlement_batch_id
         ),
         alloc_sums AS (
           SELECT ra.settlement_batch_id,
                  COALESCE(SUM(ra.allocated_poisha::numeric), 0) AS allocated_net
             FROM public.receipt_allocations AS ra
            WHERE ra.organization_id = $1
              AND ra.provenance_class = $2
              AND ra.status = 'ACTIVE'
              AND ra.settlement_batch_id IN (SELECT id FROM filtered_batches)
            GROUP BY ra.settlement_batch_id
         ),
         batch_by_courier AS (
           SELECT fb.courier_id,
                  count(*)::int AS batch_count,
                  count(*) FILTER (WHERE fb.courier_reported_settlement_poisha > 0)::int AS positive_batch_count,
                  count(*) FILTER (WHERE COALESCE(it.item_count, 0) = 0 AND fb.expected_settlement_poisha IS NULL)::int AS missing_expected_count,
                  SUM(
                    CASE
                      WHEN COALESCE(it.item_count, 0) > 0 THEN it.expected_net
                      WHEN fb.expected_settlement_poisha IS NOT NULL THEN fb.expected_settlement_poisha::numeric
                      ELSE NULL
                    END
                  )::text AS expected_sum,
                  SUM(
                    CASE
                      WHEN COALESCE(it.item_count, 0) > 0 OR fb.expected_settlement_poisha IS NOT NULL
                      THEN fb.courier_reported_settlement_poisha::numeric
                      ELSE NULL
                    END
                  )::text AS reported_with_expected_sum,
                  COALESCE(SUM(fb.courier_reported_settlement_poisha::numeric), 0)::text AS reported_sum,
                  COALESCE(SUM(CASE WHEN fb.courier_reported_settlement_poisha > 0 THEN fb.courier_reported_settlement_poisha::numeric ELSE 0 END), 0)::text AS positive_reported_sum,
                  COALESCE(SUM(CASE WHEN fb.courier_reported_settlement_poisha > 0 THEN COALESCE(al.allocated_net, 0) ELSE 0 END), 0)::text AS allocated_pos_sum
             FROM filtered_batches AS fb
             LEFT JOIN item_sums AS it ON it.settlement_batch_id = fb.id
             LEFT JOIN alloc_sums AS al ON al.settlement_batch_id = fb.id
            GROUP BY fb.courier_id
         ),
         receipt_by_courier AS (
           SELECT r.courier_id,
                  COALESCE(SUM(r.amount_poisha::numeric), 0)::text AS receipts_sum
             FROM public.receipts AS r
            WHERE ${rConds.join(" AND ")}
            GROUP BY r.courier_id
         )
         SELECT c.id AS courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                c.is_active,
                COALESCE(bc.batch_count, 0)::int AS batch_count,
                COALESCE(bc.positive_batch_count, 0)::int AS positive_batch_count,
                COALESCE(bc.missing_expected_count, 0)::int AS missing_expected_count,
                bc.expected_sum,
                bc.reported_with_expected_sum,
                COALESCE(bc.reported_sum, '0') AS reported_sum,
                COALESCE(bc.positive_reported_sum, '0') AS positive_reported_sum,
                COALESCE(bc.allocated_pos_sum, '0') AS allocated_pos_sum,
                COALESCE(rc.receipts_sum, '0') AS receipts_sum
           FROM public.couriers AS c
           LEFT JOIN batch_by_courier AS bc ON bc.courier_id = c.id
           LEFT JOIN receipt_by_courier AS rc ON rc.courier_id = c.id
          WHERE ${cConds.join(" AND ")}
          ORDER BY c.display_name ASC
          LIMIT 100`,
        vals,
      );

      const items: CourierReportRowDto[] = res.rows.map((r) => {
        const rep = parseExactBigIntPoishaString(r.reported_sum, "reported_sum");
        const posRep = parseExactBigIntPoishaString(
          r.positive_reported_sum,
          "positive_reported_sum",
        );
        const allocPos = parseExactBigIntPoishaString(
          r.allocated_pos_sum,
          "allocated_pos_sum",
        );
        const recSum = parseExactBigIntPoishaString(r.receipts_sum, "receipts_sum");
        const exp =
          r.expected_sum !== null
            ? parseExactBigIntPoishaString(r.expected_sum, "expected_sum")
            : null;
        const repExp =
          r.reported_with_expected_sum !== null
            ? parseExactBigIntPoishaString(
                r.reported_with_expected_sum,
                "reported_with_expected_sum",
              )
            : null;
        const variance = exp !== null && repExp !== null ? exp - repExp : null;
        const awaiting =
          r.positive_batch_count > 0 ? posRep - allocPos : null;
        const expSer = serializeNullablePoisha(exp);
        const varSer = serializeNullablePoisha(variance);
        const awaitSer = serializeNullablePoisha(awaiting);

        return {
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          isActive: r.is_active,
          batchCount: r.batch_count,
          positiveBatchCount: r.positive_batch_count,
          missingExpectedBatchCount: r.missing_expected_count,
          expectedSettlementPoisha: expSer.poisha,
          expectedSettlementBdt: expSer.bdt,
          courierReportedSettlementPoisha: rep.toString(),
          courierReportedSettlementBdt: formatExactBigIntPoishaToDecimal(rep),
          signedVariancePoisha: varSer.poisha,
          signedVarianceBdt: varSer.bdt,
          eligiblePositiveReportedPoisha: posRep.toString(),
          eligiblePositiveReportedBdt: formatExactBigIntPoishaToDecimal(posRep),
          activeAllocatedToPositivePoisha: allocPos.toString(),
          activeAllocatedToPositiveBdt: formatExactBigIntPoishaToDecimal(allocPos),
          awaitingConfirmationPoisha: awaitSer.poisha,
          awaitingConfirmationBdt: awaitSer.bdt,
          allocationProgressPercent: computeExactPercentString(allocPos, posRep),
          recordedReceiptsPoisha: recSum.toString(),
          recordedReceiptsBdt: formatExactBigIntPoishaToDecimal(recSum),
        };
      });

      return {
        meta: {
          provenanceClass,
          isSyntheticTest: provenanceClass === "SYNTHETIC_TEST",
          provenanceNotice:
            provenanceClass === "SYNTHETIC_TEST"
              ? SYNTHETIC_REPORT_NOTICE
              : LEGACY_REPORT_NOTICE,
          timezone: REPORT_TIMEZONE,
          dateBasis:
            "Courier settlements by settlement_batches.statement_date; courier receipts by receipts.received_date.",
          balanceSemantics: CURRENT_BALANCE_SEMANTICS_NOTICE,
          dateFrom,
          dateTo,
          courierId,
        },
        items,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// 4. GET /api/reports/receipts
// ---------------------------------------------------------------------------
export interface ReceiptReportRowDto {
  readonly id: string;
  readonly reference: string;
  readonly transactionRef: string | null;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly receivedDate: string;
  readonly paymentChannel: string;
  readonly status: string;
  readonly provenanceClass: ReportProvenanceClass;
  readonly amountPoisha: string;
  readonly amountBdt: string;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly unallocatedPoisha: string;
  readonly unallocatedBdt: string;
  readonly activeAllocationCount: number;
}

export async function getReceiptsReport(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly meta: ReportCommonMeta;
  readonly summary: ReceiptCohortTotalsDto;
  readonly byPaymentChannel: readonly {
    readonly paymentChannel: string;
    readonly count: number;
    readonly amountPoisha: string;
    readonly amountBdt: string;
  }[];
  readonly items: readonly ReceiptReportRowDto[];
  readonly pagination: PaginationMeta;
}> {
  const provenanceClass = parseProvenanceParam(searchParams);
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const paymentChannel = parseOptionalEnumParam(
    searchParams,
    "paymentChannel",
    PAYMENT_CHANNELS,
  );
  const status = parseOptionalEnumParam(searchParams, "status", RECEIPT_STATUSES);
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const pagination = parsePagination(searchParams);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reports:financial:read", readOnlySnapshot: true },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:reports:read",
        key: `${session.authUserId}:${organization.id}`,
        limit: REPORT_READ_RATE_LIMIT,
        windowMs: RATE_WINDOW_MS,
      });
      assertProvenancePolicy(organization.id, provenanceClass);

      const conds: string[] = [
        "r.organization_id = $1",
        "r.provenance_class = $2",
      ];
      const vals: unknown[] = [organization.id, provenanceClass];
      if (courierId) {
        vals.push(courierId);
        conds.push(`r.courier_id = $${vals.length}`);
      }
      if (paymentChannel) {
        vals.push(paymentChannel);
        conds.push(`r.payment_channel = $${vals.length}`);
      }
      if (status) {
        vals.push(status);
        conds.push(`r.status = $${vals.length}`);
      }
      if (dateFrom) {
        vals.push(dateFrom);
        conds.push(`r.received_date >= $${vals.length}::date`);
      }
      if (dateTo) {
        vals.push(dateTo);
        conds.push(`r.received_date <= $${vals.length}::date`);
      }
      if (search) {
        vals.push(`%${escapeSqlLikePattern(search)}%`);
        conds.push(
          `(r.reference ILIKE $${vals.length} ESCAPE '\\' OR COALESCE(r.transaction_ref, '') ILIKE $${vals.length} ESCAPE '\\')`,
        );
      }
      const whereSql = conds.join(" AND ");
      const listParams = [...vals, pagination.limit, pagination.offset];

      const summary = await queryReceiptCohortTotals(client, {
        organizationId: organization.id,
        provenanceClass,
        dateFrom,
        dateTo,
        courierId,
        paymentChannel,
        status,
        search,
      });
      const countRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.receipts AS r WHERE ${whereSql}`,
        vals,
      );
      const channelRes = await client.query<{ payment_channel: string; cnt: number; amount_sum: string }>(
        `SELECT r.payment_channel,
                count(*)::int AS cnt,
                COALESCE(SUM(CASE WHEN r.status = 'RECORDED' THEN r.amount_poisha::numeric ELSE 0 END), 0)::text AS amount_sum
           FROM public.receipts AS r
          WHERE ${whereSql}
          GROUP BY r.payment_channel
          ORDER BY r.payment_channel ASC`,
        vals,
      );
      const rowsRes = await client.query<{
          id: string;
          reference: string;
          transaction_ref: string | null;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          received_date: string;
          payment_channel: string;
          status: string;
          provenance_class: ReportProvenanceClass;
          amount_poisha: string;
          allocated_poisha: string;
          alloc_count: number;
        }>(
          `WITH paged AS (
             SELECT r.id, r.reference, r.transaction_ref, r.courier_id,
                    r.received_date, r.payment_channel, r.status,
                    r.provenance_class, r.amount_poisha
               FROM public.receipts AS r
              WHERE ${whereSql}
              ORDER BY r.received_date DESC, r.id DESC
              LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
           ),
           alloc_sums AS (
             SELECT ra.receipt_id,
                    count(*)::int AS alloc_count,
                    COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS allocated_poisha
               FROM public.receipt_allocations AS ra
              WHERE ra.organization_id = $1
                AND ra.provenance_class = $2
                AND ra.status = 'ACTIVE'
                AND ra.receipt_id IN (SELECT id FROM paged)
              GROUP BY ra.receipt_id
           )
           SELECT p.id, p.reference, p.transaction_ref, p.courier_id,
                  c.code AS courier_code, c.display_name AS courier_display_name,
                  p.received_date::text AS received_date,
                  p.payment_channel, p.status, p.provenance_class,
                  p.amount_poisha::text AS amount_poisha,
                  COALESCE(al.allocated_poisha, '0') AS allocated_poisha,
                  COALESCE(al.alloc_count, 0)::int AS alloc_count
             FROM paged AS p
             JOIN public.couriers AS c
               ON c.organization_id = $1 AND c.id = p.courier_id
             LEFT JOIN alloc_sums AS al ON al.receipt_id = p.id
            ORDER BY p.received_date DESC, p.id DESC`,
          listParams,
        );

      const items: ReceiptReportRowDto[] = rowsRes.rows.map((r) => {
        const amt = parseDbBigIntPoisha(r.amount_poisha, "amount_poisha");
        const alloc = parseExactBigIntPoishaString(
          r.allocated_poisha,
          "allocated_poisha",
        );
        const rem = amt - alloc;
        return {
          id: r.id,
          reference: r.reference,
          transactionRef: r.transaction_ref,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          receivedDate: r.received_date,
          paymentChannel: r.payment_channel,
          status: r.status,
          provenanceClass: r.provenance_class,
          amountPoisha: amt.toString(),
          amountBdt: formatExactBigIntPoishaToDecimal(amt),
          allocatedPoisha: alloc.toString(),
          allocatedBdt: formatExactBigIntPoishaToDecimal(alloc),
          unallocatedPoisha: rem.toString(),
          unallocatedBdt: formatExactBigIntPoishaToDecimal(rem),
          activeAllocationCount: r.alloc_count,
        };
      });

      return {
        meta: {
          provenanceClass,
          isSyntheticTest: provenanceClass === "SYNTHETIC_TEST",
          provenanceNotice:
            provenanceClass === "SYNTHETIC_TEST"
              ? SYNTHETIC_REPORT_NOTICE
              : LEGACY_REPORT_NOTICE,
          timezone: REPORT_TIMEZONE,
          dateBasis: "receipts.received_date",
          balanceSemantics: CURRENT_BALANCE_SEMANTICS_NOTICE,
          dateFrom,
          dateTo,
          courierId,
        },
        summary,
        byPaymentChannel: channelRes.rows.map((c) => {
          const amt = parseExactBigIntPoishaString(c.amount_sum, "amount_sum");
          return {
            paymentChannel: c.payment_channel,
            count: c.cnt,
            amountPoisha: amt.toString(),
            amountBdt: formatExactBigIntPoishaToDecimal(amt),
          };
        }),
        items,
        pagination: buildPaginationMeta(pagination, countRes.rows[0]?.cnt ?? 0),
      };
    },
  );
}

// ---------------------------------------------------------------------------
// 5. GET /api/reports/outstanding
// ---------------------------------------------------------------------------
export interface OutstandingSettlementRowDto {
  readonly id: string;
  readonly externalBatchRef: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly statementDate: string;
  readonly status: string;
  readonly daysSinceStatement: number;
  readonly agingBucket: "0_7_DAYS" | "8_15_DAYS" | "16_30_DAYS" | "OVER_30_DAYS";
  readonly courierReportedSettlementPoisha: string;
  readonly courierReportedSettlementBdt: string;
  readonly activeAllocatedPoisha: string;
  readonly activeAllocatedBdt: string;
  readonly awaitingConfirmationPoisha: string;
  readonly awaitingConfirmationBdt: string;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly allocationProgressPercent: string | null;
}

export async function getOutstandingReport(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly meta: ReportCommonMeta;
  readonly summary: {
    readonly outstandingBatchCount: number;
    readonly totalAwaitingConfirmationPoisha: string;
    readonly totalAwaitingConfirmationBdt: string;
    readonly excludedNonPositiveBatchCount: number;
  };
  readonly items: readonly OutstandingSettlementRowDto[];
  readonly pagination: PaginationMeta;
}> {
  const provenanceClass = parseProvenanceParam(searchParams);
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const pagination = parsePagination(searchParams);
  const dhakaToday = getDhakaTodayIso();

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reports:financial:read", readOnlySnapshot: true },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:reports:read",
        key: `${session.authUserId}:${organization.id}`,
        limit: REPORT_READ_RATE_LIMIT,
        windowMs: RATE_WINDOW_MS,
      });
      assertProvenancePolicy(organization.id, provenanceClass);

      const conds: string[] = [
        "b.organization_id = $1",
        "b.provenance_class = $2",
      ];
      const vals: unknown[] = [organization.id, provenanceClass];
      if (courierId) {
        vals.push(courierId);
        conds.push(`b.courier_id = $${vals.length}`);
      }
      if (dateFrom) {
        vals.push(dateFrom);
        conds.push(`b.statement_date >= $${vals.length}::date`);
      }
      if (dateTo) {
        vals.push(dateTo);
        conds.push(`b.statement_date <= $${vals.length}::date`);
      }
      if (search) {
        vals.push(`%${escapeSqlLikePattern(search)}%`);
        conds.push(`b.external_batch_ref ILIKE $${vals.length} ESCAPE '\\'`);
      }
      const whereSql = conds.join(" AND ");

      const aggRes = await client.query<{
          outstanding_cnt: number;
          awaiting_sum: string;
          non_pos_cnt: number;
        }>(
          `WITH filtered AS (
             SELECT b.id, b.courier_reported_settlement_poisha
               FROM public.settlement_batches AS b
              WHERE ${whereSql}
           ),
           alloc_sums AS (
             SELECT ra.settlement_batch_id,
                    COALESCE(SUM(ra.allocated_poisha::numeric), 0) AS allocated_net
               FROM public.receipt_allocations AS ra
              WHERE ra.organization_id = $1
                AND ra.provenance_class = $2
                AND ra.status = 'ACTIVE'
                AND ra.settlement_batch_id IN (SELECT id FROM filtered)
              GROUP BY ra.settlement_batch_id
           ),
           evaluated AS (
             SELECT f.courier_reported_settlement_poisha::numeric AS reported,
                    (f.courier_reported_settlement_poisha::numeric - COALESCE(a.allocated_net, 0)) AS awaiting
               FROM filtered AS f
               LEFT JOIN alloc_sums AS a ON a.settlement_batch_id = f.id
           )
           SELECT count(*) FILTER (WHERE reported > 0 AND awaiting > 0)::int AS outstanding_cnt,
                  COALESCE(SUM(CASE WHEN reported > 0 AND awaiting > 0 THEN awaiting ELSE 0 END), 0)::text AS awaiting_sum,
                  count(*) FILTER (WHERE reported <= 0)::int AS non_pos_cnt
             FROM evaluated`,
          vals,
        );
      const rowsRes = await client.query<{
          id: string;
          external_batch_ref: string;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          statement_date: string;
          status: string;
          days_since: number;
          reported_net: string;
          allocated_net: string;
          awaiting_net: string;
          expected_net: string | null;
        }>(
          `WITH filtered AS (
             SELECT b.id, b.external_batch_ref, b.courier_id, b.statement_date,
                    b.status, b.courier_reported_settlement_poisha, b.expected_settlement_poisha
               FROM public.settlement_batches AS b
              WHERE ${whereSql}
                AND b.courier_reported_settlement_poisha > 0
           ),
           alloc_sums AS (
             SELECT ra.settlement_batch_id,
                    COALESCE(SUM(ra.allocated_poisha::numeric), 0) AS allocated_net
               FROM public.receipt_allocations AS ra
              WHERE ra.organization_id = $1
                AND ra.provenance_class = $2
                AND ra.status = 'ACTIVE'
                AND ra.settlement_batch_id IN (SELECT id FROM filtered)
              GROUP BY ra.settlement_batch_id
           ),
           item_sums AS (
             SELECT si.settlement_batch_id,
                    SUM(
                      si.expected_cod_poisha::numeric
                      - si.expected_delivery_charge_poisha::numeric
                      - si.expected_return_charge_poisha::numeric
                      - si.expected_other_charge_poisha::numeric
                      + si.expected_adjustment_poisha::numeric
                    )::text AS expected_net
               FROM public.settlement_items AS si
              WHERE si.organization_id = $1
                AND si.settlement_batch_id IN (SELECT id FROM filtered)
              GROUP BY si.settlement_batch_id
           )
           SELECT f.id, f.external_batch_ref, f.courier_id,
                  c.code AS courier_code, c.display_name AS courier_display_name,
                  f.statement_date::text AS statement_date,
                  f.status,
                  GREATEST(0, ($${vals.length + 1}::date - f.statement_date))::int AS days_since,
                  f.courier_reported_settlement_poisha::text AS reported_net,
                  COALESCE(al.allocated_net, 0)::text AS allocated_net,
                  (f.courier_reported_settlement_poisha::numeric - COALESCE(al.allocated_net, 0))::text AS awaiting_net,
                  COALESCE(it.expected_net, f.expected_settlement_poisha::text) AS expected_net
             FROM filtered AS f
             JOIN public.couriers AS c
               ON c.organization_id = $1 AND c.id = f.courier_id
             LEFT JOIN alloc_sums AS al ON al.settlement_batch_id = f.id
             LEFT JOIN item_sums AS it ON it.settlement_batch_id = f.id
            WHERE (f.courier_reported_settlement_poisha::numeric - COALESCE(al.allocated_net, 0)) > 0
            ORDER BY f.statement_date ASC, f.id ASC
            LIMIT $${vals.length + 2} OFFSET $${vals.length + 3}`,
          [...vals, dhakaToday, pagination.limit, pagination.offset],
        );

      const agg = aggRes.rows[0]!;
      const totalAwaiting = parseExactBigIntPoishaString(
        agg.awaiting_sum ?? "0",
        "awaiting_sum",
      );

      const items: OutstandingSettlementRowDto[] = rowsRes.rows.map((r) => {
        const rep = parseDbBigIntPoisha(r.reported_net, "reported_net");
        const alloc = parseExactBigIntPoishaString(r.allocated_net, "allocated_net");
        const awaiting = parseExactBigIntPoishaString(r.awaiting_net, "awaiting_net");
        const exp =
          r.expected_net !== null
            ? parseExactBigIntPoishaString(r.expected_net, "expected_net")
            : null;
        const variance = exp !== null ? exp - rep : null;
        const varSer = serializeNullablePoisha(variance);
        const days = r.days_since ?? 0;
        const agingBucket: OutstandingSettlementRowDto["agingBucket"] =
          days <= 7
            ? "0_7_DAYS"
            : days <= 15
              ? "8_15_DAYS"
              : days <= 30
                ? "16_30_DAYS"
                : "OVER_30_DAYS";

        return {
          id: r.id,
          externalBatchRef: r.external_batch_ref,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          statementDate: r.statement_date,
          status: r.status,
          daysSinceStatement: days,
          agingBucket,
          courierReportedSettlementPoisha: rep.toString(),
          courierReportedSettlementBdt: formatExactBigIntPoishaToDecimal(rep),
          activeAllocatedPoisha: alloc.toString(),
          activeAllocatedBdt: formatExactBigIntPoishaToDecimal(alloc),
          awaitingConfirmationPoisha: awaiting.toString(),
          awaitingConfirmationBdt: formatExactBigIntPoishaToDecimal(awaiting),
          signedVariancePoisha: varSer.poisha,
          signedVarianceBdt: varSer.bdt,
          allocationProgressPercent: computeExactPercentString(alloc, rep),
        };
      });

      return {
        meta: {
          provenanceClass,
          isSyntheticTest: provenanceClass === "SYNTHETIC_TEST",
          provenanceNotice:
            provenanceClass === "SYNTHETIC_TEST"
              ? SYNTHETIC_REPORT_NOTICE
              : LEGACY_REPORT_NOTICE,
          timezone: REPORT_TIMEZONE,
          dateBasis:
            "settlement_batches.statement_date (aging computed against Asia/Dhaka business date)",
          balanceSemantics: CURRENT_BALANCE_SEMANTICS_NOTICE,
          dateFrom,
          dateTo,
          courierId,
        },
        summary: {
          outstandingBatchCount: agg.outstanding_cnt ?? 0,
          totalAwaitingConfirmationPoisha: totalAwaiting.toString(),
          totalAwaitingConfirmationBdt:
            formatExactBigIntPoishaToDecimal(totalAwaiting),
          excludedNonPositiveBatchCount: agg.non_pos_cnt ?? 0,
        },
        items,
        pagination: buildPaginationMeta(pagination, agg.outstanding_cnt ?? 0),
      };
    },
  );
}

// ---------------------------------------------------------------------------
// 6. GET /api/reports/discrepancies (requires BOTH reports:financial:read & discrepancies:read)
// ---------------------------------------------------------------------------
export interface DiscrepancyReportRowDto {
  readonly id: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly classification: string;
  readonly reasonCategory: string;
  readonly reviewStatus: string;
  readonly expectedNetPoisha: string | null;
  readonly expectedNetBdt: string | null;
  readonly courierReportedNetPoisha: string | null;
  readonly courierReportedNetBdt: string | null;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly createdAt: string;
}

export async function getDiscrepanciesReport(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly meta: ReportCommonMeta;
  readonly summary: DiscrepancyOverviewSummaryDto;
  readonly items: readonly DiscrepancyReportRowDto[];
  readonly pagination: PaginationMeta;
}> {
  const provenanceClass = parseProvenanceParam(searchParams);
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const classification = parseOptionalEnumParam(
    searchParams,
    "classification",
    DISCREPANCY_CLASSIFICATIONS,
  );
  const reviewStatus = parseOptionalEnumParam(
    searchParams,
    "reviewStatus",
    DISCREPANCY_REVIEW_STATUSES,
  );
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const pagination = parsePagination(searchParams);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "discrepancies:read", readOnlySnapshot: true },
    async ({ client, organization, membership, session }) => {
      if (!roleHasPermission(membership.role, "reports:financial:read")) {
        throw new ReportServiceError(
          "FORBIDDEN",
          403,
          "Financial reporting permission is required.",
        );
      }
      await checkApiRateLimit({
        scope: "api:reports:read",
        key: `${session.authUserId}:${organization.id}`,
        limit: REPORT_READ_RATE_LIMIT,
        windowMs: RATE_WINDOW_MS,
      });
      assertProvenancePolicy(organization.id, provenanceClass);

      const conds: string[] = [
        "dc.organization_id = $1",
        "dc.is_superseded = false",
        "rr.status = 'ACTIVE'",
        provenanceClass === "SYNTHETIC_TEST"
          ? "dc.is_synthetic_test = true"
          : "dc.is_synthetic_test = false",
      ];
      const vals: unknown[] = [organization.id];
      if (courierId) {
        vals.push(courierId);
        conds.push(`dc.courier_id = $${vals.length}`);
      }
      if (classification) {
        vals.push(classification);
        conds.push(`dc.classification = $${vals.length}`);
      }
      if (reviewStatus) {
        vals.push(reviewStatus);
        conds.push(`dc.review_status = $${vals.length}`);
      }
      if (dateFrom) {
        vals.push(dateFrom);
        conds.push(`(dc.created_at AT TIME ZONE '${REPORT_TIMEZONE}')::date >= $${vals.length}::date`);
      }
      if (dateTo) {
        vals.push(dateTo);
        conds.push(`(dc.created_at AT TIME ZONE '${REPORT_TIMEZONE}')::date <= $${vals.length}::date`);
      }
      if (search) {
        vals.push(`%${escapeSqlLikePattern(search)}%`);
        conds.push(
          `(dc.consignment_ref ILIKE $${vals.length} ESCAPE '\\' OR dc.statement_ref ILIKE $${vals.length} ESCAPE '\\')`,
        );
      }
      const whereSql = conds.join(" AND ");
      const listParams = [...vals, pagination.limit, pagination.offset];

      const sumRes = await client.query<{
          total_cnt: number;
          open_cnt: number;
          in_review_cnt: number;
          reviewed_cnt: number;
          reopened_cnt: number;
          variance_sum: string | null;
        }>(
          `SELECT count(*)::int AS total_cnt,
                  count(*) FILTER (WHERE dc.review_status = 'OPEN')::int AS open_cnt,
                  count(*) FILTER (WHERE dc.review_status = 'IN_REVIEW')::int AS in_review_cnt,
                  count(*) FILTER (WHERE dc.review_status = 'REVIEWED')::int AS reviewed_cnt,
                  count(*) FILTER (WHERE dc.review_status = 'REOPENED')::int AS reopened_cnt,
                  SUM(dc.signed_variance_poisha::numeric)::text AS variance_sum
             FROM public.discrepancy_cases AS dc
             JOIN public.reconciliation_runs AS rr
               ON rr.organization_id = dc.organization_id
              AND rr.id = dc.reconciliation_run_id
            WHERE ${whereSql}`,
          vals,
        );
      const classRes = await client.query<{ classification: string; cnt: number }>(
          `SELECT dc.classification, count(*)::int AS cnt
             FROM public.discrepancy_cases AS dc
             JOIN public.reconciliation_runs AS rr
               ON rr.organization_id = dc.organization_id
              AND rr.id = dc.reconciliation_run_id
            WHERE ${whereSql}
            GROUP BY dc.classification
            ORDER BY cnt DESC, dc.classification ASC`,
          vals,
        );
      const rowsRes = await client.query<{
          id: string;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          statement_ref: string;
          consignment_ref: string;
          classification: string;
          reason_category: string;
          review_status: string;
          expected_net_poisha: string | null;
          courier_reported_net_poisha: string | null;
          signed_variance_poisha: string | null;
          created_at: Date | string;
        }>(
          `SELECT dc.id, dc.courier_id,
                  c.code AS courier_code, c.display_name AS courier_display_name,
                  dc.statement_ref, dc.consignment_ref,
                  dc.classification, dc.reason_category, dc.review_status,
                  dc.expected_net_poisha::text AS expected_net_poisha,
                  dc.courier_reported_net_poisha::text AS courier_reported_net_poisha,
                  dc.signed_variance_poisha::text AS signed_variance_poisha,
                  dc.created_at
             FROM public.discrepancy_cases AS dc
             JOIN public.reconciliation_runs AS rr
               ON rr.organization_id = dc.organization_id
              AND rr.id = dc.reconciliation_run_id
             JOIN public.couriers AS c
               ON c.organization_id = dc.organization_id
              AND c.id = dc.courier_id
            WHERE ${whereSql}
            ORDER BY dc.created_at DESC, dc.id DESC
            LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
          listParams,
        );

      const ds = sumRes.rows[0]!;
      const vBig =
        ds.variance_sum !== null
          ? parseExactBigIntPoishaString(ds.variance_sum, "variance_sum")
          : null;
      const vSer = serializeNullablePoisha(vBig);

      const items: DiscrepancyReportRowDto[] = rowsRes.rows.map((r) => {
        const exp =
          r.expected_net_poisha !== null
            ? parseDbBigIntPoisha(r.expected_net_poisha, "expected_net_poisha")
            : null;
        const rep =
          r.courier_reported_net_poisha !== null
            ? parseDbBigIntPoisha(
                r.courier_reported_net_poisha,
                "courier_reported_net_poisha",
              )
            : null;
        const vari =
          r.signed_variance_poisha !== null
            ? parseDbBigIntPoisha(r.signed_variance_poisha, "signed_variance_poisha")
            : null;
        const expSer = serializeNullablePoisha(exp);
        const repSer = serializeNullablePoisha(rep);
        const varSer = serializeNullablePoisha(vari);
        return {
          id: r.id,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          statementRef: r.statement_ref,
          consignmentRef: r.consignment_ref,
          classification: r.classification,
          reasonCategory: r.reason_category,
          reviewStatus: r.review_status,
          expectedNetPoisha: expSer.poisha,
          expectedNetBdt: expSer.bdt,
          courierReportedNetPoisha: repSer.poisha,
          courierReportedNetBdt: repSer.bdt,
          signedVariancePoisha: varSer.poisha,
          signedVarianceBdt: varSer.bdt,
          createdAt: toIso(r.created_at),
        };
      });

      return {
        meta: {
          provenanceClass,
          isSyntheticTest: provenanceClass === "SYNTHETIC_TEST",
          provenanceNotice:
            provenanceClass === "SYNTHETIC_TEST"
              ? SYNTHETIC_REPORT_NOTICE
              : LEGACY_REPORT_NOTICE,
          timezone: REPORT_TIMEZONE,
          dateBasis:
            "discrepancy_cases.created_at (Asia/Dhaka); active non-superseded cases from ACTIVE reconciliation runs only.",
          balanceSemantics:
            "Signed variance is Expected − Reported from immutable reconciliation snapshots; variance is never classified as stolen, lost, or recovered money.",
          dateFrom,
          dateTo,
          courierId,
        },
        summary: {
          activeCasesCount: ds.total_cnt ?? 0,
          openCasesCount: ds.open_cnt ?? 0,
          inReviewCasesCount: ds.in_review_cnt ?? 0,
          reviewedCasesCount: ds.reviewed_cnt ?? 0,
          reopenedCasesCount: ds.reopened_cnt ?? 0,
          totalSignedVariancePoisha: vSer.poisha,
          totalSignedVarianceBdt: vSer.bdt,
          byClassification: classRes.rows.map((c) => ({
            classification: c.classification,
            count: c.cnt,
          })),
        },
        items,
        pagination: buildPaginationMeta(pagination, ds.total_cnt ?? 0),
      };
    },
  );
}

// ---------------------------------------------------------------------------
// 7. GET /api/reports/shipments (Operational Report — ZERO financial fields!)
// ---------------------------------------------------------------------------
export interface OperationalShipmentReportRowDto {
  readonly id: string;
  readonly consignmentId: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly status: string;
  readonly dispatchDate: string;
  readonly statusDate: string | null;
  readonly routeZone: string | null;
}

export async function getShipmentsReport(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly meta: {
    readonly timezone: string;
    readonly dateBasis: string;
    readonly operationalNotice: string;
    readonly dateFrom: string | null;
    readonly dateTo: string | null;
    readonly courierId: string | null;
    readonly status: string | null;
    readonly granularity: TrendGranularity;
  };
  readonly summary: {
    readonly totalShipments: number;
    readonly byStatus: readonly {
      readonly status: string;
      readonly count: number;
      readonly sharePercent: string | null;
    }[];
    readonly shareDenominator: string;
    readonly byCourier: readonly {
      readonly courierId: string;
      readonly courierDisplayName: string;
      readonly totalCount: number;
      readonly deliveredCount: number;
      readonly returnedCount: number;
    }[];
  };
  readonly trend: readonly {
    readonly bucketDate: string;
    readonly totalCount: number;
    readonly deliveredCount: number;
    readonly returnedCount: number;
  }[];
  readonly items: readonly OperationalShipmentReportRowDto[];
  readonly pagination: PaginationMeta;
}> {
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const status = parseOptionalEnumParam(searchParams, "status", SHIPMENT_STATUSES);
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const explicitGran = parseLowercaseEnumParam(
    searchParams,
    "granularity",
    TREND_GRANULARITIES,
  );
  const granularity = resolveTrendGranularity(explicitGran, dateFrom, dateTo);
  const pagination = parsePagination(searchParams);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reports:operational:read", readOnlySnapshot: true },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:reports:read",
        key: `${session.authUserId}:${organization.id}`,
        limit: REPORT_READ_RATE_LIMIT,
        windowMs: RATE_WINDOW_MS,
      });

      const conds: string[] = ["s.organization_id = $1"];
      const vals: unknown[] = [organization.id];
      if (courierId) {
        vals.push(courierId);
        conds.push(`s.courier_id = $${vals.length}`);
      }
      if (status) {
        vals.push(status);
        conds.push(`s.status = $${vals.length}`);
      }
      if (dateFrom) {
        vals.push(dateFrom);
        conds.push(`s.dispatch_date >= $${vals.length}::date`);
      }
      if (dateTo) {
        vals.push(dateTo);
        conds.push(`s.dispatch_date <= $${vals.length}::date`);
      }
      if (search) {
        vals.push(`%${escapeSqlLikePattern(search)}%`);
        conds.push(`s.consignment_id ILIKE $${vals.length} ESCAPE '\\'`);
      }
      const whereSql = conds.join(" AND ");
      const bucketExpr = sqlDateBucketExpr("s.dispatch_date", granularity);
      const listParams = [...vals, pagination.limit, pagination.offset];

      const statusRes = await client.query<{ status: string; cnt: number }>(
          `SELECT s.status, count(*)::int AS cnt
             FROM public.shipments AS s
            WHERE ${whereSql}
            GROUP BY s.status
            ORDER BY s.status ASC`,
          vals,
        );
      const courierRes = await client.query<{
          courier_id: string;
          courier_display_name: string;
          total_cnt: number;
          delivered_cnt: number;
          returned_cnt: number;
        }>(
          `SELECT s.courier_id,
                  c.display_name AS courier_display_name,
                  count(*)::int AS total_cnt,
                  count(*) FILTER (WHERE s.status = 'DELIVERED')::int AS delivered_cnt,
                  count(*) FILTER (WHERE s.status = 'RETURNED')::int AS returned_cnt
             FROM public.shipments AS s
             JOIN public.couriers AS c
               ON c.organization_id = s.organization_id AND c.id = s.courier_id
            WHERE ${whereSql}
            GROUP BY s.courier_id, c.display_name
            ORDER BY total_cnt DESC, c.display_name ASC
            LIMIT 100`,
          vals,
        );
      const trendRes = await client.query<{
          bucket_date: string;
          total_cnt: number;
          delivered_cnt: number;
          returned_cnt: number;
        }>(
          `SELECT ${bucketExpr} AS bucket_date,
                  count(*)::int AS total_cnt,
                  count(*) FILTER (WHERE s.status = 'DELIVERED')::int AS delivered_cnt,
                  count(*) FILTER (WHERE s.status = 'RETURNED')::int AS returned_cnt
             FROM public.shipments AS s
            WHERE ${whereSql}
            GROUP BY bucket_date
            ORDER BY bucket_date ASC
            LIMIT 180`,
          vals,
        );
      const rowsRes = await client.query<{
          id: string;
          consignment_id: string;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          status: string;
          dispatch_date: string;
          status_date: string | null;
          route_zone: string | null;
        }>(
          `SELECT s.id, s.consignment_id, s.courier_id,
                  c.code AS courier_code, c.display_name AS courier_display_name,
                  s.status, s.dispatch_date::text AS dispatch_date,
                  s.status_date::text AS status_date, s.route_zone
             FROM public.shipments AS s
             JOIN public.couriers AS c
               ON c.organization_id = s.organization_id AND c.id = s.courier_id
            WHERE ${whereSql}
            ORDER BY s.dispatch_date DESC, s.id DESC
            LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
          listParams,
        );

      const totalShipments = statusRes.rows.reduce((acc, r) => acc + r.cnt, 0);
      const totalBig = BigInt(totalShipments);

      return {
        meta: {
          timezone: REPORT_TIMEZONE,
          dateBasis: "shipments.dispatch_date",
          operationalNotice: OPERATIONAL_SHIPMENT_NOTICE,
          dateFrom,
          dateTo,
          courierId,
          status,
          granularity,
        },
        summary: {
          totalShipments,
          byStatus: statusRes.rows.map((r) => ({
            status: r.status,
            count: r.cnt,
            sharePercent: computeExactPercentString(BigInt(r.cnt), totalBig),
          })),
          shareDenominator: "totalShipments (filtered dispatch_date cohort)",
          byCourier: courierRes.rows.map((r) => ({
            courierId: r.courier_id,
            courierDisplayName: r.courier_display_name,
            totalCount: r.total_cnt,
            deliveredCount: r.delivered_cnt,
            returnedCount: r.returned_cnt,
          })),
        },
        trend: trendRes.rows.map((t) => ({
          bucketDate: t.bucket_date,
          totalCount: t.total_cnt,
          deliveredCount: t.delivered_cnt,
          returnedCount: t.returned_cnt,
        })),
        items: rowsRes.rows.map((r) => ({
          id: r.id,
          consignmentId: r.consignment_id,
          courierId: r.courier_id,
          courierCode: r.courier_code,
          courierDisplayName: r.courier_display_name,
          status: r.status,
          dispatchDate: r.dispatch_date,
          statusDate: r.status_date,
          routeZone: r.route_zone,
        })),
        pagination: buildPaginationMeta(pagination, totalShipments),
      };
    },
  );
}

// ---------------------------------------------------------------------------
// 8. GET /api/reports/export — Secure Bounded CSV Export
// ---------------------------------------------------------------------------
function encodeCsvRow(cells: readonly (string | number | null | undefined)[]): string {
  return cells
    .map((c) => sanitizeCsvExportCell(c === null || c === undefined ? "" : String(c)))
    .join(",");
}

export interface CsvExportResult {
  readonly filename: string;
  readonly csvContent: string;
  readonly rowCount: number;
}

export async function exportReportCsv(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
  options?: { readonly maxExportRows?: number },
): Promise<CsvExportResult> {
  const reportType = parseLowercaseEnumParam(
    searchParams,
    "report",
    EXPORT_REPORT_TYPES,
  );
  if (!reportType) {
    throw new ApiValidationError(
      `Invalid or missing report type. Allowed: ${EXPORT_REPORT_TYPES.join(", ")}.`,
    );
  }

  const maxRowsParam = searchParams.get("maxRows");
  let maxRows = options?.maxExportRows ?? MAX_CSV_EXPORT_ROWS;
  if (maxRowsParam !== null) {
    if (!/^\d+$/.test(maxRowsParam.trim())) {
      throw new ApiValidationError("maxRows must be a positive integer.");
    }
    const parsedMax = Number.parseInt(maxRowsParam.trim(), 10);
    if (parsedMax < 1 || parsedMax > MAX_CSV_EXPORT_ROWS) {
      throw new ApiValidationError(
        `maxRows must be between 1 and ${MAX_CSV_EXPORT_ROWS}.`,
      );
    }
    maxRows = parsedMax;
  }

  const provenanceClass = parseProvenanceParam(searchParams);
  const courierId = parseOptionalUuidParam(searchParams, "courierId");
  const { dateFrom, dateTo } = parseOptionalDateRange(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const dhakaToday = getDhakaTodayIso();

  // RBAC: shipments operational export requires reports:operational:read;
  // discrepancies requires reports:financial:read + discrepancies:read + reports:export;
  // all other financial exports require reports:financial:read + reports:export.
  const requiredPermission =
    reportType === "shipments"
      ? "reports:operational:read"
      : reportType === "discrepancies"
        ? "discrepancies:read"
        : "reports:financial:read";

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission, readOnlySnapshot: true },
    async ({ client, organization, membership, session }) => {
      if (reportType !== "shipments") {
        if (
          !roleHasPermission(membership.role, "reports:financial:read") ||
          !roleHasPermission(membership.role, "reports:export")
        ) {
          throw new ReportServiceError(
            "FORBIDDEN",
            403,
            "You do not have permission to export financial reports.",
          );
        }
        assertProvenancePolicy(organization.id, provenanceClass);
      }

      await checkApiRateLimit({
        scope: "api:reports:export",
        key: `${session.authUserId}:${organization.id}`,
        limit: REPORT_EXPORT_RATE_LIMIT,
        windowMs: RATE_WINDOW_MS,
      });

      const lines: string[] = [];
      let rowCount = 0;

      if (reportType === "settlements" || reportType === "outstanding") {
        const status =
          reportType === "settlements"
            ? parseOptionalEnumParam(searchParams, "status", SETTLEMENT_STATUSES)
            : null;
        const conds: string[] = [
          "b.organization_id = $1",
          "b.provenance_class = $2",
        ];
        const vals: unknown[] = [organization.id, provenanceClass];
        if (reportType === "outstanding") {
          conds.push("b.courier_reported_settlement_poisha > 0");
        }
        if (courierId) {
          vals.push(courierId);
          conds.push(`b.courier_id = $${vals.length}`);
        }
        if (status) {
          vals.push(status);
          conds.push(`b.status = $${vals.length}`);
        }
        if (dateFrom) {
          vals.push(dateFrom);
          conds.push(`b.statement_date >= $${vals.length}::date`);
        }
        if (dateTo) {
          vals.push(dateTo);
          conds.push(`b.statement_date <= $${vals.length}::date`);
        }
        if (search) {
          vals.push(`%${escapeSqlLikePattern(search)}%`);
          conds.push(`b.external_batch_ref ILIKE $${vals.length} ESCAPE '\\'`);
        }
        const whereSql = conds.join(" AND ");
        const res = await client.query<{
          external_batch_ref: string;
          courier_code: string;
          courier_display_name: string;
          statement_date: string;
          status: string;
          provenance_class: string;
          expected_net: string | null;
          reported_net: string;
          allocated_net: string;
        }>(
          `WITH filtered AS (
             SELECT b.id, b.external_batch_ref, b.courier_id, b.statement_date,
                    b.status, b.provenance_class,
                    b.courier_reported_settlement_poisha, b.expected_settlement_poisha
               FROM public.settlement_batches AS b
              WHERE ${whereSql}
           ),
           item_sums AS (
             SELECT si.settlement_batch_id,
                    SUM(
                      si.expected_cod_poisha::numeric
                      - si.expected_delivery_charge_poisha::numeric
                      - si.expected_return_charge_poisha::numeric
                      - si.expected_other_charge_poisha::numeric
                      + si.expected_adjustment_poisha::numeric
                    )::text AS expected_net
               FROM public.settlement_items AS si
              WHERE si.organization_id = $1
                AND si.settlement_batch_id IN (SELECT id FROM filtered)
              GROUP BY si.settlement_batch_id
           ),
           alloc_sums AS (
             SELECT ra.settlement_batch_id,
                    COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS allocated_net
               FROM public.receipt_allocations AS ra
              WHERE ra.organization_id = $1
                AND ra.provenance_class = $2
                AND ra.status = 'ACTIVE'
                AND ra.settlement_batch_id IN (SELECT id FROM filtered)
              GROUP BY ra.settlement_batch_id
           )
           SELECT f.external_batch_ref, c.code AS courier_code, c.display_name AS courier_display_name,
                  f.statement_date::text AS statement_date, f.status, f.provenance_class,
                  COALESCE(it.expected_net, f.expected_settlement_poisha::text) AS expected_net,
                  f.courier_reported_settlement_poisha::text AS reported_net,
                  COALESCE(al.allocated_net, '0') AS allocated_net
             FROM filtered AS f
             JOIN public.couriers AS c ON c.organization_id = $1 AND c.id = f.courier_id
             LEFT JOIN item_sums AS it ON it.settlement_batch_id = f.id
             LEFT JOIN alloc_sums AS al ON al.settlement_batch_id = f.id
            ${reportType === "outstanding" ? "WHERE (f.courier_reported_settlement_poisha::numeric - COALESCE(al.allocated_net::numeric, 0)) > 0" : ""}
            ORDER BY f.statement_date DESC, f.id DESC
            LIMIT $${vals.length + 1}`,
          [...vals, maxRows + 1],
        );

        if (res.rows.length > maxRows) {
          throw new ReportServiceError(
            "EXPORT_LIMIT_EXCEEDED",
            422,
            `Export exceeds the maximum limit of ${maxRows} rows. Narrow your date range or courier filters and retry.`,
            { maxExportRows: maxRows },
          );
        }

        lines.push(
          encodeCsvRow([
            "Provenance",
            "Date Basis",
            "Balance Semantics",
            "Batch Ref",
            "Courier Code",
            "Courier Name",
            "Statement Date",
            "Status",
            "Expected Settlement (BDT)",
            "Courier Reported (BDT)",
            "Signed Variance (BDT)",
            "Current Active Allocated (BDT)",
            "Current Awaiting Confirmation (BDT)",
            "Allocation Progress (%)",
          ]),
        );
        for (const r of res.rows) {
          const rep = parseDbBigIntPoisha(r.reported_net, "reported_net");
          const exp =
            r.expected_net !== null
              ? parseExactBigIntPoishaString(r.expected_net, "expected_net")
              : null;
          const alloc = parseExactBigIntPoishaString(r.allocated_net, "allocated_net");
          const awaiting = rep > ZERO ? rep - alloc : null;
          const variance = exp !== null ? exp - rep : null;
          lines.push(
            encodeCsvRow([
              r.provenance_class,
              "statement_date",
              "CURRENT_BALANCE",
              r.external_batch_ref,
              r.courier_code,
              r.courier_display_name,
              r.statement_date,
              r.status,
              exp !== null ? formatExactBigIntPoishaToDecimal(exp) : "",
              formatExactBigIntPoishaToDecimal(rep),
              variance !== null ? formatExactBigIntPoishaToDecimal(variance) : "",
              formatExactBigIntPoishaToDecimal(alloc),
              awaiting !== null ? formatExactBigIntPoishaToDecimal(awaiting) : "",
              rep > ZERO ? (computeExactPercentString(alloc, rep) ?? "") : "",
            ]),
          );
        }
        rowCount = res.rows.length;
      } else if (reportType === "receipts") {
        const paymentChannel = parseOptionalEnumParam(
          searchParams,
          "paymentChannel",
          PAYMENT_CHANNELS,
        );
        const status = parseOptionalEnumParam(searchParams, "status", RECEIPT_STATUSES);
        const conds: string[] = [
          "r.organization_id = $1",
          "r.provenance_class = $2",
        ];
        const vals: unknown[] = [organization.id, provenanceClass];
        if (courierId) {
          vals.push(courierId);
          conds.push(`r.courier_id = $${vals.length}`);
        }
        if (paymentChannel) {
          vals.push(paymentChannel);
          conds.push(`r.payment_channel = $${vals.length}`);
        }
        if (status) {
          vals.push(status);
          conds.push(`r.status = $${vals.length}`);
        }
        if (dateFrom) {
          vals.push(dateFrom);
          conds.push(`r.received_date >= $${vals.length}::date`);
        }
        if (dateTo) {
          vals.push(dateTo);
          conds.push(`r.received_date <= $${vals.length}::date`);
        }
        if (search) {
          vals.push(`%${escapeSqlLikePattern(search)}%`);
          conds.push(
            `(r.reference ILIKE $${vals.length} ESCAPE '\\' OR COALESCE(r.transaction_ref, '') ILIKE $${vals.length} ESCAPE '\\')`,
          );
        }
        const res = await client.query<{
          reference: string;
          transaction_ref: string | null;
          courier_code: string;
          courier_display_name: string;
          received_date: string;
          payment_channel: string;
          status: string;
          provenance_class: string;
          amount_poisha: string;
          allocated_poisha: string;
        }>(
          `WITH filtered AS (
             SELECT r.id, r.reference, r.transaction_ref, r.courier_id, r.received_date,
                    r.payment_channel, r.status, r.provenance_class, r.amount_poisha
               FROM public.receipts AS r
              WHERE ${conds.join(" AND ")}
              ORDER BY r.received_date DESC, r.id DESC
              LIMIT $${vals.length + 1}
           ),
           alloc_sums AS (
             SELECT ra.receipt_id,
                    COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS allocated_poisha
               FROM public.receipt_allocations AS ra
              WHERE ra.organization_id = $1
                AND ra.provenance_class = $2
                AND ra.status = 'ACTIVE'
                AND ra.receipt_id IN (SELECT id FROM filtered)
              GROUP BY ra.receipt_id
           )
           SELECT f.reference, f.transaction_ref, c.code AS courier_code, c.display_name AS courier_display_name,
                  f.received_date::text AS received_date, f.payment_channel, f.status, f.provenance_class,
                  f.amount_poisha::text AS amount_poisha,
                  COALESCE(al.allocated_poisha, '0') AS allocated_poisha
             FROM filtered AS f
             JOIN public.couriers AS c ON c.organization_id = $1 AND c.id = f.courier_id
             LEFT JOIN alloc_sums AS al ON al.receipt_id = f.id
            ORDER BY f.received_date DESC, f.id DESC`,
          [...vals, maxRows + 1],
        );

        if (res.rows.length > maxRows) {
          throw new ReportServiceError(
            "EXPORT_LIMIT_EXCEEDED",
            422,
            `Export exceeds the maximum limit of ${maxRows} rows. Narrow your date range or courier filters and retry.`,
            { maxExportRows: maxRows },
          );
        }

        lines.push(
          encodeCsvRow([
            "Provenance",
            "Date Basis",
            "Receipt Ref",
            "Transaction Ref",
            "Courier Code",
            "Courier Name",
            "Received Date",
            "Payment Channel",
            "Status",
            "Recorded Amount (BDT)",
            "Current Active Allocated (BDT)",
            "Current Unallocated Balance (BDT)",
          ]),
        );
        for (const r of res.rows) {
          const amt = parseDbBigIntPoisha(r.amount_poisha, "amount_poisha");
          const alloc = parseExactBigIntPoishaString(r.allocated_poisha, "allocated_poisha");
          const rem = amt - alloc;
          lines.push(
            encodeCsvRow([
              r.provenance_class,
              "received_date",
              r.reference,
              r.transaction_ref ?? "",
              r.courier_code,
              r.courier_display_name,
              r.received_date,
              r.payment_channel,
              r.status,
              formatExactBigIntPoishaToDecimal(amt),
              formatExactBigIntPoishaToDecimal(alloc),
              formatExactBigIntPoishaToDecimal(rem),
            ]),
          );
        }
        rowCount = res.rows.length;
      } else if (reportType === "couriers") {
        // Delegate inside same snapshot using getCouriersReport logic
        const data = await getCouriersReport(requestHeaders, searchParams);
        if (data.items.length > maxRows) {
          throw new ReportServiceError(
            "EXPORT_LIMIT_EXCEEDED",
            422,
            `Export exceeds the maximum limit of ${maxRows} rows.`,
            { maxExportRows: maxRows },
          );
        }
        lines.push(
          encodeCsvRow([
            "Provenance",
            "Date Basis",
            "Courier Code",
            "Courier Name",
            "Batch Count",
            "Expected Settlement (BDT)",
            "Courier Reported (BDT)",
            "Signed Variance (BDT)",
            "Eligible Positive Reported (BDT)",
            "Current Active Allocated (BDT)",
            "Current Awaiting Confirmation (BDT)",
            "Allocation Progress (%)",
            "Recorded Receipts (BDT)",
          ]),
        );
        for (const c of data.items) {
          lines.push(
            encodeCsvRow([
              provenanceClass,
              "statement_date/received_date",
              c.courierCode,
              c.courierDisplayName,
              c.batchCount,
              c.expectedSettlementBdt ?? "",
              c.courierReportedSettlementBdt,
              c.signedVarianceBdt ?? "",
              c.eligiblePositiveReportedBdt,
              c.activeAllocatedToPositiveBdt,
              c.awaitingConfirmationBdt ?? "",
              c.allocationProgressPercent ?? "",
              c.recordedReceiptsBdt,
            ]),
          );
        }
        rowCount = data.items.length;
      } else if (reportType === "discrepancies") {
        const classification = parseOptionalEnumParam(
          searchParams,
          "classification",
          DISCREPANCY_CLASSIFICATIONS,
        );
        const reviewStatus = parseOptionalEnumParam(
          searchParams,
          "reviewStatus",
          DISCREPANCY_REVIEW_STATUSES,
        );
        const conds: string[] = [
          "dc.organization_id = $1",
          "dc.is_superseded = false",
          "rr.status = 'ACTIVE'",
          provenanceClass === "SYNTHETIC_TEST"
            ? "dc.is_synthetic_test = true"
            : "dc.is_synthetic_test = false",
        ];
        const vals: unknown[] = [organization.id];
        if (courierId) {
          vals.push(courierId);
          conds.push(`dc.courier_id = $${vals.length}`);
        }
        if (classification) {
          vals.push(classification);
          conds.push(`dc.classification = $${vals.length}`);
        }
        if (reviewStatus) {
          vals.push(reviewStatus);
          conds.push(`dc.review_status = $${vals.length}`);
        }
        if (dateFrom) {
          vals.push(dateFrom);
          conds.push(`(dc.created_at AT TIME ZONE '${REPORT_TIMEZONE}')::date >= $${vals.length}::date`);
        }
        if (dateTo) {
          vals.push(dateTo);
          conds.push(`(dc.created_at AT TIME ZONE '${REPORT_TIMEZONE}')::date <= $${vals.length}::date`);
        }
        if (search) {
          vals.push(`%${escapeSqlLikePattern(search)}%`);
          conds.push(
            `(dc.consignment_ref ILIKE $${vals.length} ESCAPE '\\' OR dc.statement_ref ILIKE $${vals.length} ESCAPE '\\')`,
          );
        }
        const res = await client.query<{
          courier_code: string;
          courier_display_name: string;
          statement_ref: string;
          consignment_ref: string;
          classification: string;
          reason_category: string;
          review_status: string;
          expected_net_poisha: string | null;
          courier_reported_net_poisha: string | null;
          signed_variance_poisha: string | null;
          created_at: Date | string;
        }>(
          `SELECT c.code AS courier_code, c.display_name AS courier_display_name,
                  dc.statement_ref, dc.consignment_ref,
                  dc.classification, dc.reason_category, dc.review_status,
                  dc.expected_net_poisha::text AS expected_net_poisha,
                  dc.courier_reported_net_poisha::text AS courier_reported_net_poisha,
                  dc.signed_variance_poisha::text AS signed_variance_poisha,
                  dc.created_at
             FROM public.discrepancy_cases AS dc
             JOIN public.reconciliation_runs AS rr
               ON rr.organization_id = dc.organization_id AND rr.id = dc.reconciliation_run_id
             JOIN public.couriers AS c
               ON c.organization_id = dc.organization_id AND c.id = dc.courier_id
            WHERE ${conds.join(" AND ")}
            ORDER BY dc.created_at DESC, dc.id DESC
            LIMIT $${vals.length + 1}`,
          [...vals, maxRows + 1],
        );

        if (res.rows.length > maxRows) {
          throw new ReportServiceError(
            "EXPORT_LIMIT_EXCEEDED",
            422,
            `Export exceeds the maximum limit of ${maxRows} rows. Narrow your filters and retry.`,
            { maxExportRows: maxRows },
          );
        }

        lines.push(
          encodeCsvRow([
            "Provenance",
            "Date Basis",
            "Courier Code",
            "Courier Name",
            "Statement Ref",
            "Consignment Ref",
            "Classification",
            "Reason Category",
            "Review Status",
            "Expected Net (BDT)",
            "Courier Reported Net (BDT)",
            "Signed Variance (BDT)",
            "Created At",
          ]),
        );
        for (const r of res.rows) {
          const exp =
            r.expected_net_poisha !== null
              ? formatExactBigIntPoishaToDecimal(
                  parseDbBigIntPoisha(r.expected_net_poisha, "expected_net_poisha"),
                )
              : "";
          const rep =
            r.courier_reported_net_poisha !== null
              ? formatExactBigIntPoishaToDecimal(
                  parseDbBigIntPoisha(
                    r.courier_reported_net_poisha,
                    "courier_reported_net_poisha",
                  ),
                )
              : "";
          const vari =
            r.signed_variance_poisha !== null
              ? formatExactBigIntPoishaToDecimal(
                  parseDbBigIntPoisha(
                    r.signed_variance_poisha,
                    "signed_variance_poisha",
                  ),
                )
              : "";
          lines.push(
            encodeCsvRow([
              provenanceClass,
              "discrepancy_created_at_asia_dhaka",
              r.courier_code,
              r.courier_display_name,
              r.statement_ref,
              r.consignment_ref,
              r.classification,
              r.reason_category,
              r.review_status,
              exp,
              rep,
              vari,
              toIso(r.created_at),
            ]),
          );
        }
        rowCount = res.rows.length;
      } else {
        // Operational shipments export — ZERO financial fields, ZERO customer PII!
        const status = parseOptionalEnumParam(searchParams, "status", SHIPMENT_STATUSES);
        const conds: string[] = ["s.organization_id = $1"];
        const vals: unknown[] = [organization.id];
        if (courierId) {
          vals.push(courierId);
          conds.push(`s.courier_id = $${vals.length}`);
        }
        if (status) {
          vals.push(status);
          conds.push(`s.status = $${vals.length}`);
        }
        if (dateFrom) {
          vals.push(dateFrom);
          conds.push(`s.dispatch_date >= $${vals.length}::date`);
        }
        if (dateTo) {
          vals.push(dateTo);
          conds.push(`s.dispatch_date <= $${vals.length}::date`);
        }
        if (search) {
          vals.push(`%${escapeSqlLikePattern(search)}%`);
          conds.push(`s.consignment_id ILIKE $${vals.length} ESCAPE '\\'`);
        }
        const res = await client.query<{
          consignment_id: string;
          courier_code: string;
          courier_display_name: string;
          status: string;
          dispatch_date: string;
          status_date: string | null;
          route_zone: string | null;
        }>(
          `SELECT s.consignment_id, c.code AS courier_code, c.display_name AS courier_display_name,
                  s.status, s.dispatch_date::text AS dispatch_date,
                  s.status_date::text AS status_date, s.route_zone
             FROM public.shipments AS s
             JOIN public.couriers AS c
               ON c.organization_id = s.organization_id AND c.id = s.courier_id
            WHERE ${conds.join(" AND ")}
            ORDER BY s.dispatch_date DESC, s.id DESC
            LIMIT $${vals.length + 1}`,
          [...vals, maxRows + 1],
        );

        if (res.rows.length > maxRows) {
          throw new ReportServiceError(
            "EXPORT_LIMIT_EXCEEDED",
            422,
            `Export exceeds the maximum limit of ${maxRows} rows. Narrow your date range or filters and retry.`,
            { maxExportRows: maxRows },
          );
        }

        lines.push(
          encodeCsvRow([
            "Date Basis",
            "Consignment ID",
            "Courier Code",
            "Courier Name",
            "Status",
            "Dispatch Date",
            "Status Date",
            "Route Zone",
          ]),
        );
        for (const r of res.rows) {
          lines.push(
            encodeCsvRow([
              "dispatch_date",
              r.consignment_id,
              r.courier_code,
              r.courier_display_name,
              r.status,
              r.dispatch_date,
              r.status_date ?? "",
              r.route_zone ?? "",
            ]),
          );
        }
        rowCount = res.rows.length;
      }

      const safeProv =
        reportType === "shipments"
          ? "operational"
          : provenanceClass.toLowerCase().replace(/[^a-z0-9_]/g, "");
      const filename = `clearcod-report-${reportType}-${safeProv}-${dhakaToday}.csv`;

      return {
        filename,
        csvContent: `${lines.join("\r\n")}\r\n`,
        rowCount,
      };
    },
  );
}
