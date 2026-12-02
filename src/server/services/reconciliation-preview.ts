import "server-only";

import type { PoolClient } from "pg";

import { isValidUuid } from "@/lib/organizations/validation";
import { reconcileImportRows } from "@/lib/reconciliation/engine/calculator";
import { detectDiscrepancyEvidence } from "@/lib/reconciliation/engine/discrepancy-classifier";
import type {
  ReconciliationAggregateTotals,
  ReconciliationClassification,
  ReconciliationEngineResult,
  ReconciliationPreviewResponseDto,
  ReconciliationRowDto,
  ReconciliationRowInput,
  ReconciliationRowResult,
  ReconciliationTotalsDto,
} from "@/lib/reconciliation/engine/types";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import {
  ApiValidationError,
  parseAllowlistedSort,
  parsePagination,
} from "@/server/api/validation";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
} from "@/server/db/poisha";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";
import {
  computeReconciliationInputFingerprint,
  RECONCILIATION_PREVIEW_TTL_SECONDS,
  resolveReconciliationPreviewSigningKey,
  signReconciliationPreviewToken,
  type CanonicalReconciliationFingerprintRow,
} from "@/server/services/reconciliation-preview-token";

const RECONCILIATION_PREVIEW_RATE_LIMIT = 60;
const RECONCILIATION_PREVIEW_WINDOW_MS = 60_000;

export const SYNTHETIC_RECONCILIATION_TEST_NOTICE =
  "Synthetic Test Reconciliation — Not Verified Financial Results. Calculated using deterministic SYNTHETIC_FEE_RULES_V1 test rules only (not contracted Pathao, Steadfast, RedX, or Paperfly rates).";

export const VARIANCE_INTERPRETATION_NOTICE =
  "Positive variance means independent expected net exceeds courier-reported net — it indicates a review item, not proven lost money.";

export const PAYMENT_DISCLAIMER_NOTICE =
  "Delivery status and reconciliation calculations are never confirmation of bank or MFS payment receipt.";

export const REVIEW_NON_FINANCIAL_NOTICE =
  "Discrepancy review statuses and notes record operational investigation only — they never modify expected amounts, courier-reported amounts, receipts, shipment statuses, or financial balances.";

const ALLOWED_CLASSIFICATIONS = new Set<ReconciliationClassification>([
  "MATCHED_AMOUNT",
  "POSITIVE_VARIANCE",
  "NEGATIVE_VARIANCE",
  "EXPECTED_AMOUNT_UNAVAILABLE",
  "REPORTED_AMOUNT_UNAVAILABLE",
  "REVIEW_REQUIRED",
]);

const ALLOWED_SORT_FIELDS = [
  "sourceRowNumber",
  "consignmentRef",
  "expectedNetPoisha",
  "reportedNetPoisha",
  "signedVariancePoisha",
  "classification",
] as const;

export type ReconciliationPreviewErrorCode =
  | "IMPORT_NOT_FOUND"
  | "IMPORT_NOT_COMMITTED"
  | "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION"
  | "SYNTHETIC_IMPORT_NOT_ENABLED"
  | "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT"
  | "PREVIEW_SIGNING_NOT_CONFIGURED";

export class ReconciliationPreviewServiceError extends Error {
  readonly code: ReconciliationPreviewErrorCode;
  readonly statusCode: number;

  constructor(
    code: ReconciliationPreviewErrorCode,
    statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "ReconciliationPreviewServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function formatNullablePoisha(
  value: bigint | null,
): { readonly poisha: string | null; readonly bdt: string | null } {
  if (value === null) return { poisha: null, bdt: null };
  return {
    poisha: value.toString(),
    bdt: formatExactBigIntPoishaToDecimal(value),
  };
}

export function serializeTotals(
  totals: ReconciliationAggregateTotals | null,
): ReconciliationTotalsDto | null {
  if (!totals) return null;
  const other = formatNullablePoisha(totals.expectedOtherFeePoisha);
  const adj = formatNullablePoisha(totals.authorizedAdjustmentPoisha);

  return {
    expectedCodPoisha: totals.expectedCodPoisha.toString(),
    expectedCodBdt: formatExactBigIntPoishaToDecimal(totals.expectedCodPoisha),
    expectedDeliveryFeePoisha: totals.expectedDeliveryFeePoisha.toString(),
    expectedDeliveryFeeBdt: formatExactBigIntPoishaToDecimal(
      totals.expectedDeliveryFeePoisha,
    ),
    expectedReturnFeePoisha: totals.expectedReturnFeePoisha.toString(),
    expectedReturnFeeBdt: formatExactBigIntPoishaToDecimal(
      totals.expectedReturnFeePoisha,
    ),
    expectedOtherFeePoisha: other.poisha,
    expectedOtherFeeBdt: other.bdt,
    authorizedAdjustmentPoisha: adj.poisha,
    authorizedAdjustmentBdt: adj.bdt,
    expectedNetPoisha: totals.expectedNetPoisha.toString(),
    expectedNetBdt: formatExactBigIntPoishaToDecimal(totals.expectedNetPoisha),
    courierReportedNetPoisha: totals.courierReportedNetPoisha.toString(),
    courierReportedNetBdt: formatExactBigIntPoishaToDecimal(
      totals.courierReportedNetPoisha,
    ),
    signedVariancePoisha: totals.signedVariancePoisha.toString(),
    signedVarianceBdt: formatExactBigIntPoishaToDecimal(
      totals.signedVariancePoisha,
    ),
  };
}

export function serializeRow(r: ReconciliationRowResult): ReconciliationRowDto {
  const expCod = formatNullablePoisha(r.independentExpected.expectedCodPoisha);
  const expDeliv = formatNullablePoisha(
    r.independentExpected.expectedDeliveryFeePoisha,
  );
  const expRet = formatNullablePoisha(
    r.independentExpected.expectedReturnFeePoisha,
  );
  const expOther = formatNullablePoisha(
    r.independentExpected.expectedOtherFeePoisha,
  );
  const expAdj = formatNullablePoisha(
    r.independentExpected.authorizedAdjustmentPoisha,
  );
  const expNet = formatNullablePoisha(r.independentExpected.expectedNetPoisha);

  const repCod = formatNullablePoisha(r.courierReported.grossCodPoisha);
  const repDeliv = formatNullablePoisha(r.courierReported.deliveryFeePoisha);
  const repRet = formatNullablePoisha(r.courierReported.returnFeePoisha);
  const repOther = formatNullablePoisha(r.courierReported.otherFeePoisha);
  const repAdj = formatNullablePoisha(r.courierReported.adjustmentPoisha);
  const repNet = formatNullablePoisha(r.courierReported.netSettlementPoisha);

  const variance = formatNullablePoisha(r.signedVariancePoisha);

  return {
    sourceRowId: r.sourceRowId,
    sourceRowNumber: r.sourceRowNumber,
    businessEventKey: r.businessEventKey,
    statementRef: r.statementRef,
    consignmentRef: r.consignmentRef,
    matchedShipmentId: r.matchedShipmentId,
    merchantOrderId: r.merchantOrderId,
    merchantShipmentStatus: r.merchantShipmentStatus,
    courierReportedStatus: r.courierReportedStatus,
    statusDate: r.statusDate,
    settlementDate: r.settlementDate,
    currencyCode: r.currencyCode,
    classification: r.classification,
    reasonCode: r.reasonCode,
    explanation: r.explanation,
    ruleProviderId: r.ruleProviderId,
    ruleVersion: r.ruleVersion,
    ruleCode: r.ruleCode,
    independentExpected: {
      expectedCodPoisha: expCod.poisha,
      expectedCodBdt: expCod.bdt,
      expectedDeliveryFeePoisha: expDeliv.poisha,
      expectedDeliveryFeeBdt: expDeliv.bdt,
      expectedReturnFeePoisha: expRet.poisha,
      expectedReturnFeeBdt: expRet.bdt,
      expectedOtherFeePoisha: expOther.poisha,
      expectedOtherFeeBdt: expOther.bdt,
      authorizedAdjustmentPoisha: expAdj.poisha,
      authorizedAdjustmentBdt: expAdj.bdt,
      expectedNetPoisha: expNet.poisha,
      expectedNetBdt: expNet.bdt,
    },
    courierReported: {
      grossCodPoisha: repCod.poisha,
      grossCodBdt: repCod.bdt,
      deliveryFeePoisha: repDeliv.poisha,
      deliveryFeeBdt: repDeliv.bdt,
      returnFeePoisha: repRet.poisha,
      returnFeeBdt: repRet.bdt,
      otherFeePoisha: repOther.poisha,
      otherFeeBdt: repOther.bdt,
      adjustmentPoisha: repAdj.poisha,
      adjustmentBdt: repAdj.bdt,
      netSettlementPoisha: repNet.poisha,
      netSettlementBdt: repNet.bdt,
    },
    signedVariancePoisha: variance.poisha,
    signedVarianceBdt: variance.bdt,
    provenanceNotes: r.provenanceNotes,
  };
}

function compareNullableBigInt(a: bigint | null, b: bigint | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface GatewaySaveRowPayload {
  readonly sourceRowId: string;
  readonly matchedShipmentId: string | null;
  readonly merchantOrderId: string | null;
  readonly matchedShipmentRowVersion: number | null;
  readonly merchantOrderRowVersion: number | null;
  readonly sourceRowNumber: number;
  readonly businessEventKey: string;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly merchantShipmentStatus: string | null;
  readonly merchantDataSource: string | null;
  readonly merchantRouteZone: string | null;
  readonly courierReportedStatus: string;
  readonly statusDate: string;
  readonly settlementDate: string;
  readonly expectedCodPoisha: string | null;
  readonly expectedDeliveryFeePoisha: string | null;
  readonly expectedReturnFeePoisha: string | null;
  readonly expectedOtherFeePoisha: string | null;
  readonly authorizedAdjustmentPoisha: string | null;
  readonly expectedNetPoisha: string | null;
  readonly courierReportedGrossCodPoisha: string | null;
  readonly courierReportedDeliveryFeePoisha: string | null;
  readonly courierReportedReturnFeePoisha: string | null;
  readonly courierReportedOtherFeePoisha: string | null;
  readonly courierReportedAdjustmentPoisha: string | null;
  readonly courierReportedNetSettlementPoisha: string | null;
  readonly signedVariancePoisha: string | null;
  readonly classification: ReconciliationClassification;
  readonly reasonCode: string;
  readonly explanation: string;
  readonly missingInputReasons: readonly string[];
  readonly provenanceNotes: readonly string[];
  readonly ruleCode: string | null;
  readonly detectedReasonCategory: string | null;
}

export interface GatewaySaveSummaryPayload {
  readonly totalSourceRows: number;
  readonly uniqueBusinessEventRows: number;
  readonly duplicateSkippedCount: number;
  readonly matchedAmountCount: number;
  readonly positiveVarianceCount: number;
  readonly negativeVarianceCount: number;
  readonly expectedUnavailableCount: number;
  readonly reportedUnavailableCount: number;
  readonly reviewRequiredCount: number;
  readonly missingInputCount: number;
  readonly reconciledRowsCount: number;
  readonly isComplete: boolean;
  readonly completeExpectedNetPoisha: string | null;
  readonly completeReportedNetPoisha: string | null;
  readonly completeSignedVariancePoisha: string | null;
  readonly partialIncludedRowsCount: number;
  readonly partialExcludedRowsCount: number;
  readonly partialExpectedNetPoisha: string | null;
  readonly partialReportedNetPoisha: string | null;
  readonly partialSignedVariancePoisha: string | null;
}

export interface LiveEvaluatedReconciliation {
  readonly importRecord: {
    readonly id: string;
    readonly sanitizedFilename: string;
    readonly fileSha256: string;
    readonly adapterId: string;
    readonly adapterVersion: string;
    readonly rowCount: number;
    readonly processedAt: string | null;
    readonly courier: {
      readonly id: string;
      readonly code: string;
      readonly displayName: string;
      readonly rowVersion: number;
    };
  };
  readonly engineResult: ReconciliationEngineResult;
  readonly inputFingerprint: string;
  readonly alreadySavedRunId: string | null;
  readonly alreadySavedRunNumber: number | null;
  readonly gatewaySummary: GatewaySaveSummaryPayload;
  readonly gatewayRows: readonly GatewaySaveRowPayload[];
}

/**
 * Shared read-only server evaluator used by BOTH `GET /api/reconciliation/preview`
 * and `POST /api/reconciliation/runs` so snapshot persistence ALWAYS recalculates
 * from authoritative database records inside the authorized tenant transaction.
 */
export async function evaluateLiveReconciliationInTransaction(options: {
  readonly client: PoolClient;
  readonly organizationId: string;
  readonly importId: string;
}): Promise<LiveEvaluatedReconciliation> {
  const { client, organizationId, importId } = options;

  // Enforce fail-closed server-side synthetic workspace policy (NEVER enabled in production!)
  const syntheticPolicy = resolveServerSyntheticImportPolicy(organizationId);
  if (!syntheticPolicy.allowed) {
    throw new ReconciliationPreviewServiceError(
      syntheticPolicy.code,
      syntheticPolicy.statusCode,
      syntheticPolicy.message,
    );
  }

  // 1. Load target import record & courier inside authorized tenant (blocks cross-tenant access -> 404)
  const importRes = await client.query<{
    id: string;
    status: string;
    original_filename: string;
    file_sha256: string;
    adapter_id: string | null;
    adapter_version: string | null;
    row_count: number;
    processed_at: Date | null;
    courier_id: string | null;
    courier_code: string | null;
    courier_display_name: string | null;
    courier_row_version: number | null;
  }>(
    `SELECT ir.id,
            ir.status,
            ir.original_filename,
            ir.file_sha256,
            ir.adapter_id,
            ir.adapter_version,
            ir.row_count,
            ir.processed_at,
            ir.courier_id,
            c.code AS courier_code,
            c.display_name AS courier_display_name,
            c.row_version AS courier_row_version
       FROM public.import_records AS ir
       LEFT JOIN public.couriers AS c
         ON c.organization_id = ir.organization_id
        AND c.id = ir.courier_id
      WHERE ir.organization_id = $1
        AND ir.id = $2`,
    [organizationId, importId],
  );

  if (importRes.rows.length === 0) {
    throw new ReconciliationPreviewServiceError(
      "IMPORT_NOT_FOUND",
      404,
      "Committed import record was not found in your active workspace.",
    );
  }

  const imp = importRes.rows[0]!;
  if (
    imp.status !== "PROCESSED" ||
    !imp.courier_id ||
    !imp.courier_code ||
    !imp.courier_display_name ||
    imp.courier_row_version === null
  ) {
    throw new ReconciliationPreviewServiceError(
      "IMPORT_NOT_COMMITTED",
      400,
      "Only processed courier settlement imports can be reconciled.",
    );
  }

  const adapterId = (imp.adapter_id ?? "SYNTHETIC_TEST_V1").trim().toUpperCase();
  const adapterVersion = (imp.adapter_version ?? "1.0.0").trim();

  // 2. Single bounded parameterized read query joining immutable import_source_rows
  //    with independently owned merchant shipments & orders under FORCE RLS
  const rowsRes = await client.query<{
    id: string;
    source_row_number: number;
    business_event_key: string;
    statement_ref: string;
    consignment_ref: string;
    adapter_id: string;
    adapter_version: string;
    status_date: string;
    settlement_date: string;
    currency_code: string;
    reported_status: string;
    courier_reported_gross_cod_poisha: string;
    courier_reported_delivery_fee_poisha: string;
    courier_reported_return_fee_poisha: string;
    courier_reported_other_fee_poisha: string | null;
    courier_reported_adjustment_poisha: string | null;
    courier_reported_net_settlement_poisha: string;
    matched_shipment_id: string;
    shipment_row_version: number | null;
    shipment_status: string | null;
    shipment_data_source: string | null;
    shipment_route_zone: string | null;
    shipment_cod_collected_poisha: string | null;
    shipment_adjustment_poisha: string | null;
    order_id: string | null;
    order_row_version: number | null;
    order_expected_cod_poisha: string | null;
  }>(
    `SELECT isr.id,
            isr.source_row_number,
            isr.business_event_key,
            isr.statement_ref,
            isr.consignment_ref,
            isr.adapter_id,
            isr.adapter_version,
            isr.status_date::text AS status_date,
            isr.settlement_date::text AS settlement_date,
            isr.currency_code,
            isr.reported_status,
            isr.courier_reported_gross_cod_poisha::text AS courier_reported_gross_cod_poisha,
            isr.courier_reported_delivery_fee_poisha::text AS courier_reported_delivery_fee_poisha,
            isr.courier_reported_return_fee_poisha::text AS courier_reported_return_fee_poisha,
            isr.courier_reported_other_fee_poisha::text AS courier_reported_other_fee_poisha,
            isr.courier_reported_adjustment_poisha::text AS courier_reported_adjustment_poisha,
            isr.courier_reported_net_settlement_poisha::text AS courier_reported_net_settlement_poisha,
            isr.matched_shipment_id,
            s.row_version AS shipment_row_version,
            s.status AS shipment_status,
            s.data_source AS shipment_data_source,
            s.route_zone AS shipment_route_zone,
            s.cod_collected_poisha::text AS shipment_cod_collected_poisha,
            s.adjustment_poisha::text AS shipment_adjustment_poisha,
            o.id AS order_id,
            o.row_version AS order_row_version,
            o.expected_cod_poisha::text AS order_expected_cod_poisha
       FROM public.import_source_rows AS isr
       LEFT JOIN public.shipments AS s
         ON s.organization_id = isr.organization_id
        AND s.id = isr.matched_shipment_id
       LEFT JOIN public.orders AS o
         ON o.organization_id = s.organization_id
        AND o.id = s.order_id
      WHERE isr.organization_id = $1
        AND isr.import_record_id = $2
      ORDER BY isr.source_row_number ASC, isr.id ASC`,
    [organizationId, imp.id],
  );

  const rowMetaById = new Map<
    string,
    {
      readonly shipmentRowVersion: number | null;
      readonly orderRowVersion: number | null;
      readonly merchantDataSource: string | null;
      readonly merchantRouteZone: string | null;
    }
  >();

  const fpRows: CanonicalReconciliationFingerprintRow[] = [];

  const engineInputs: ReconciliationRowInput[] = rowsRes.rows.map((r) => {
    const merchantAdjRaw =
      r.shipment_adjustment_poisha !== null
        ? parseDbBigIntPoisha(
            r.shipment_adjustment_poisha,
            "shipment_adjustment_poisha",
          )
        : null;
    // Preserve untouched default 0n on shipments as null ("no adjustment") while honoring non-zero authorized adjustments
    const merchantAuthorizedAdjustmentPoisha =
      merchantAdjRaw !== null && merchantAdjRaw !== BigInt(0)
        ? merchantAdjRaw
        : null;

    rowMetaById.set(r.id, {
      shipmentRowVersion: r.shipment_row_version,
      orderRowVersion: r.order_row_version,
      merchantDataSource: r.shipment_data_source,
      merchantRouteZone: r.shipment_route_zone,
    });

    fpRows.push({
      sourceRowId: r.id,
      sourceRowNumber: r.source_row_number,
      businessEventKey: r.business_event_key.trim(),
      statementRef: r.statement_ref,
      consignmentRef: r.consignment_ref,
      statusDate: r.status_date,
      settlementDate: r.settlement_date,
      currencyCode: r.currency_code.trim(),
      courierReportedStatus: r.reported_status,
      courierReportedGrossCodPoisha: r.courier_reported_gross_cod_poisha,
      courierReportedDeliveryFeePoisha: r.courier_reported_delivery_fee_poisha,
      courierReportedReturnFeePoisha: r.courier_reported_return_fee_poisha,
      courierReportedOtherFeePoisha: r.courier_reported_other_fee_poisha,
      courierReportedAdjustmentPoisha: r.courier_reported_adjustment_poisha,
      courierReportedNetSettlementPoisha:
        r.courier_reported_net_settlement_poisha,
      matchedShipmentId: r.matched_shipment_id,
      matchedShipmentRowVersion: r.shipment_row_version,
      merchantShipmentStatus: r.shipment_status,
      merchantDataSource: r.shipment_data_source,
      merchantRouteZone: r.shipment_route_zone,
      shipmentCodCollectedPoisha: r.shipment_cod_collected_poisha,
      shipmentAdjustmentPoisha: r.shipment_adjustment_poisha,
      merchantOrderId: r.order_id,
      merchantOrderRowVersion: r.order_row_version,
      orderExpectedCodPoisha: r.order_expected_cod_poisha,
    });

    return {
      sourceRowId: r.id,
      sourceRowNumber: r.source_row_number,
      businessEventKey: r.business_event_key.trim(),
      statementRef: r.statement_ref,
      consignmentRef: r.consignment_ref,
      adapterId: r.adapter_id,
      adapterVersion: r.adapter_version,
      statusDate: r.status_date,
      settlementDate: r.settlement_date,
      currencyCode: r.currency_code.trim(),
      matchedShipmentId: r.matched_shipment_id,
      merchantOrderId: r.order_id,
      courierCode: imp.courier_code!,
      merchantShipmentStatus: r.shipment_status,
      merchantDataSource: r.shipment_data_source,
      merchantRouteZone: r.shipment_route_zone,
      orderExpectedCodPoisha:
        r.order_expected_cod_poisha !== null
          ? parseDbBigIntPoisha(
              r.order_expected_cod_poisha,
              "order_expected_cod_poisha",
            )
          : null,
      merchantRecordedCodCollectedPoisha:
        r.shipment_cod_collected_poisha !== null
          ? parseDbBigIntPoisha(
              r.shipment_cod_collected_poisha,
              "shipment_cod_collected_poisha",
            )
          : null,
      merchantAuthorizedAdjustmentPoisha,
      courierReportedStatus: r.reported_status,
      courierReported: {
        grossCodPoisha: parseDbBigIntPoisha(
          r.courier_reported_gross_cod_poisha,
          "courier_reported_gross_cod_poisha",
        ),
        deliveryFeePoisha: parseDbBigIntPoisha(
          r.courier_reported_delivery_fee_poisha,
          "courier_reported_delivery_fee_poisha",
        ),
        returnFeePoisha: parseDbBigIntPoisha(
          r.courier_reported_return_fee_poisha,
          "courier_reported_return_fee_poisha",
        ),
        otherFeePoisha:
          r.courier_reported_other_fee_poisha !== null
            ? parseDbBigIntPoisha(
                r.courier_reported_other_fee_poisha,
                "courier_reported_other_fee_poisha",
              )
            : null,
        adjustmentPoisha:
          r.courier_reported_adjustment_poisha !== null
            ? parseDbBigIntPoisha(
                r.courier_reported_adjustment_poisha,
                "courier_reported_adjustment_poisha",
              )
            : null,
        netSettlementPoisha: parseDbBigIntPoisha(
          r.courier_reported_net_settlement_poisha,
          "courier_reported_net_settlement_poisha",
        ),
      },
    };
  });

  // 3. Execute pure deterministic reconciliation engine across all rows of the import
  const engineResult = reconcileImportRows(engineInputs);

  // 4. Compute canonical input fingerprint
  const inputFingerprint = computeReconciliationInputFingerprint({
    organizationId,
    importRecordId: imp.id,
    fileSha256: imp.file_sha256.trim(),
    courierId: imp.courier_id,
    courierCode: imp.courier_code,
    courierRowVersion: imp.courier_row_version,
    adapterId,
    adapterVersion,
    ruleProviderId: engineResult.ruleProviderId,
    ruleVersion: engineResult.ruleVersion,
    rows: fpRows,
  });

  // 5. Read-only check if an identical fingerprint snapshot was already saved
  const existingRunRes = await client.query<{
    id: string;
    run_number: number;
  }>(
    `SELECT rr.id, rr.run_number
       FROM public.reconciliation_runs AS rr
      WHERE rr.organization_id = $1
        AND rr.import_record_id = $2
        AND rr.input_fingerprint = $3
      LIMIT 1`,
    [organizationId, imp.id, inputFingerprint],
  );
  const existingRun = existingRunRes.rows[0] ?? null;

  // 6. Build canonical gateway summary & row payloads (preserving null vs zero)
  const partialTotals = engineResult.summary.partialSubtotals.totals;
  const completeTotals = engineResult.summary.completeTotals;

  const gatewaySummary: GatewaySaveSummaryPayload = {
    totalSourceRows: engineResult.summary.totalSourceRows,
    uniqueBusinessEventRows: engineResult.summary.uniqueBusinessEventRows,
    duplicateSkippedCount: engineResult.summary.duplicateSkippedCount,
    matchedAmountCount: engineResult.summary.matchedAmountCount,
    positiveVarianceCount: engineResult.summary.positiveVarianceCount,
    negativeVarianceCount: engineResult.summary.negativeVarianceCount,
    expectedUnavailableCount: engineResult.summary.expectedUnavailableCount,
    reportedUnavailableCount: engineResult.summary.reportedUnavailableCount,
    reviewRequiredCount: engineResult.summary.reviewRequiredCount,
    missingInputCount: engineResult.summary.missingInputCount,
    reconciledRowsCount: engineResult.summary.reconciledRowsCount,
    isComplete: engineResult.summary.isComplete,
    completeExpectedNetPoisha: completeTotals
      ? completeTotals.expectedNetPoisha.toString()
      : null,
    completeReportedNetPoisha: completeTotals
      ? completeTotals.courierReportedNetPoisha.toString()
      : null,
    completeSignedVariancePoisha: completeTotals
      ? completeTotals.signedVariancePoisha.toString()
      : null,
    partialIncludedRowsCount:
      engineResult.summary.partialSubtotals.includedRowsCount,
    partialExcludedRowsCount:
      engineResult.summary.partialSubtotals.excludedRowsCount,
    partialExpectedNetPoisha: partialTotals
      ? partialTotals.expectedNetPoisha.toString()
      : null,
    partialReportedNetPoisha: partialTotals
      ? partialTotals.courierReportedNetPoisha.toString()
      : null,
    partialSignedVariancePoisha: partialTotals
      ? partialTotals.signedVariancePoisha.toString()
      : null,
  };

  const gatewayRows: GatewaySaveRowPayload[] = engineResult.rows.map((r) => {
    const meta = rowMetaById.get(r.sourceRowId);
    const disc = detectDiscrepancyEvidence(r);

    return {
      sourceRowId: r.sourceRowId,
      matchedShipmentId: r.matchedShipmentId,
      merchantOrderId: r.merchantOrderId,
      matchedShipmentRowVersion: meta?.shipmentRowVersion ?? null,
      merchantOrderRowVersion: meta?.orderRowVersion ?? null,
      sourceRowNumber: r.sourceRowNumber,
      businessEventKey: r.businessEventKey,
      statementRef: r.statementRef,
      consignmentRef: r.consignmentRef,
      merchantShipmentStatus: r.merchantShipmentStatus,
      merchantDataSource: meta?.merchantDataSource ?? null,
      merchantRouteZone: meta?.merchantRouteZone ?? null,
      courierReportedStatus: r.courierReportedStatus,
      statusDate: r.statusDate,
      settlementDate: r.settlementDate,
      expectedCodPoisha:
        r.independentExpected.expectedCodPoisha !== null
          ? r.independentExpected.expectedCodPoisha.toString()
          : null,
      expectedDeliveryFeePoisha:
        r.independentExpected.expectedDeliveryFeePoisha !== null
          ? r.independentExpected.expectedDeliveryFeePoisha.toString()
          : null,
      expectedReturnFeePoisha:
        r.independentExpected.expectedReturnFeePoisha !== null
          ? r.independentExpected.expectedReturnFeePoisha.toString()
          : null,
      expectedOtherFeePoisha:
        r.independentExpected.expectedOtherFeePoisha !== null
          ? r.independentExpected.expectedOtherFeePoisha.toString()
          : null,
      authorizedAdjustmentPoisha:
        r.independentExpected.authorizedAdjustmentPoisha !== null
          ? r.independentExpected.authorizedAdjustmentPoisha.toString()
          : null,
      expectedNetPoisha:
        r.independentExpected.expectedNetPoisha !== null
          ? r.independentExpected.expectedNetPoisha.toString()
          : null,
      courierReportedGrossCodPoisha:
        r.courierReported.grossCodPoisha !== null
          ? r.courierReported.grossCodPoisha.toString()
          : null,
      courierReportedDeliveryFeePoisha:
        r.courierReported.deliveryFeePoisha !== null
          ? r.courierReported.deliveryFeePoisha.toString()
          : null,
      courierReportedReturnFeePoisha:
        r.courierReported.returnFeePoisha !== null
          ? r.courierReported.returnFeePoisha.toString()
          : null,
      courierReportedOtherFeePoisha:
        r.courierReported.otherFeePoisha !== null
          ? r.courierReported.otherFeePoisha.toString()
          : null,
      courierReportedAdjustmentPoisha:
        r.courierReported.adjustmentPoisha !== null
          ? r.courierReported.adjustmentPoisha.toString()
          : null,
      courierReportedNetSettlementPoisha:
        r.courierReported.netSettlementPoisha !== null
          ? r.courierReported.netSettlementPoisha.toString()
          : null,
      signedVariancePoisha:
        r.signedVariancePoisha !== null
          ? r.signedVariancePoisha.toString()
          : null,
      classification: r.classification,
      reasonCode: r.reasonCode,
      explanation: r.explanation,
      missingInputReasons: disc.missingInputReasons,
      provenanceNotes: r.provenanceNotes,
      ruleCode: r.ruleCode,
      detectedReasonCategory: disc.detectedReasonCategory,
    };
  });

  return {
    importRecord: {
      id: imp.id,
      sanitizedFilename: imp.original_filename,
      fileSha256: imp.file_sha256.trim(),
      adapterId,
      adapterVersion,
      rowCount: imp.row_count,
      processedAt: imp.processed_at ? imp.processed_at.toISOString() : null,
      courier: {
        id: imp.courier_id,
        code: imp.courier_code,
        displayName: imp.courier_display_name,
        rowVersion: imp.courier_row_version,
      },
    },
    engineResult,
    inputFingerprint,
    alreadySavedRunId: existingRun ? existingRun.id : null,
    alreadySavedRunNumber: existingRun ? existingRun.run_number : null,
    gatewaySummary,
    gatewayRows,
  };
}

/**
 * Generates a strictly READ-ONLY independent COD reconciliation preview for a
 * committed import record (`public.import_source_rows` joined with merchant
 * `public.shipments` & `public.orders`) using deterministic synthetic fee rules.
 *
 * Security & Integrity Guarantees:
 * - Enforces live session, verified email, domain identity, active membership,
 *   authorized workspace, and `reconciliation:read` (`OWNER`, `ADMIN`, `FINANCE` only).
 * - Blocks synthetic reconciliation in `NODE_ENV=production` and non-allowlisted workspaces.
 * - Creates or modifies ZERO database rows.
 */
export async function generateReconciliationPreview(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<ReconciliationPreviewResponseDto> {
  const importId = (searchParams.get("importId") ?? "").trim();
  if (!importId || !isValidUuid(importId)) {
    throw new ApiValidationError("importId query parameter must be a valid UUID.", {
      importId: "Provide a valid committed importId UUID.",
    });
  }

  const { page, limit, offset } = parsePagination(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    ALLOWED_SORT_FIELDS,
    "sourceRowNumber",
    "asc",
  );

  const classificationRaw = (searchParams.get("classification") ?? "")
    .trim()
    .toUpperCase();
  let classificationFilter: ReconciliationClassification | null = null;
  if (classificationRaw && classificationRaw !== "ALL") {
    if (
      !ALLOWED_CLASSIFICATIONS.has(
        classificationRaw as ReconciliationClassification,
      )
    ) {
      throw new ApiValidationError("Invalid classification filter.", {
        classification:
          "Must be ALL, MATCHED_AMOUNT, POSITIVE_VARIANCE, NEGATIVE_VARIANCE, EXPECTED_AMOUNT_UNAVAILABLE, REPORTED_AMOUNT_UNAVAILABLE, or REVIEW_REQUIRED.",
      });
    }
    classificationFilter = classificationRaw as ReconciliationClassification;
  }

  const searchQuery = (searchParams.get("search") ?? "")
    .trim()
    .toLowerCase()
    .slice(0, 80);

  let signingKey: Buffer;
  try {
    signingKey = resolveReconciliationPreviewSigningKey();
  } catch {
    throw new ReconciliationPreviewServiceError(
      "PREVIEW_SIGNING_NOT_CONFIGURED",
      503,
      "Reconciliation preview signing is not configured on this server.",
    );
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reconciliation:read" },
    async ({ client, organization, session, identity }) => {
      await checkApiRateLimit({
        scope: "api:read:reconciliation-preview",
        key: `${session.authUserId}:${organization.id}`,
        limit: RECONCILIATION_PREVIEW_RATE_LIMIT,
        windowMs: RECONCILIATION_PREVIEW_WINDOW_MS,
      });

      const evaluated = await evaluateLiveReconciliationInTransaction({
        client,
        organizationId: organization.id,
        importId,
      });

      const { engineResult, importRecord, inputFingerprint } = evaluated;

      const nowEpoch = Math.floor(Date.now() / 1000);
      const expEpoch = nowEpoch + RECONCILIATION_PREVIEW_TTL_SECONDS;
      const previewToken = signReconciliationPreviewToken(
        {
          v: 1,
          sub: identity.domainUserId,
          org: organization.id,
          imp: importRecord.id,
          cid: importRecord.courier.id,
          cv: importRecord.courier.rowVersion,
          aid: importRecord.adapterId,
          av: importRecord.adapterVersion,
          rpid: engineResult.ruleProviderId,
          rv: engineResult.ruleVersion,
          ifp: inputFingerprint,
          iat: nowEpoch,
          exp: expEpoch,
        },
        signingKey,
      );

      // Filter, sort, and paginate row view without distorting import-wide summary totals
      let filtered = [...engineResult.rows];
      if (classificationFilter) {
        filtered = filtered.filter(
          (r) => r.classification === classificationFilter,
        );
      }
      if (searchQuery) {
        filtered = filtered.filter(
          (r) =>
            r.consignmentRef.toLowerCase().includes(searchQuery) ||
            r.statementRef.toLowerCase().includes(searchQuery) ||
            r.reasonCode.toLowerCase().includes(searchQuery) ||
            (r.ruleCode ?? "").toLowerCase().includes(searchQuery),
        );
      }

      const dirMult = sortDir === "desc" ? -1 : 1;
      filtered.sort((a, b) => {
        let cmp = 0;
        switch (sortBy) {
          case "consignmentRef":
            cmp = a.consignmentRef.localeCompare(b.consignmentRef);
            break;
          case "expectedNetPoisha":
            cmp = compareNullableBigInt(
              a.independentExpected.expectedNetPoisha,
              b.independentExpected.expectedNetPoisha,
            );
            break;
          case "reportedNetPoisha":
            cmp = compareNullableBigInt(
              a.courierReported.netSettlementPoisha,
              b.courierReported.netSettlementPoisha,
            );
            break;
          case "signedVariancePoisha":
            cmp = compareNullableBigInt(
              a.signedVariancePoisha,
              b.signedVariancePoisha,
            );
            break;
          case "classification":
            cmp = a.classification.localeCompare(b.classification);
            break;
          case "sourceRowNumber":
          default:
            cmp = a.sourceRowNumber - b.sourceRowNumber;
            break;
        }
        return cmp !== 0 ? cmp * dirMult : a.sourceRowNumber - b.sourceRowNumber;
      });

      const totalFiltered = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalFiltered / limit));
      const pagedRows = filtered.slice(offset, offset + limit).map(serializeRow);

      return {
        readOnlyPreview: true,
        recordsPersistedCount: 0,
        syntheticTestNotice: SYNTHETIC_RECONCILIATION_TEST_NOTICE,
        varianceInterpretationNotice: VARIANCE_INTERPRETATION_NOTICE,
        paymentDisclaimerNotice: PAYMENT_DISCLAIMER_NOTICE,
        ruleProviderId: engineResult.ruleProviderId,
        ruleVersion: engineResult.ruleVersion,
        inputFingerprint,
        previewToken,
        previewExpiresAt: new Date(expEpoch * 1000).toISOString(),
        alreadySavedRunId: evaluated.alreadySavedRunId,
        alreadySavedRunNumber: evaluated.alreadySavedRunNumber,
        importRecord,
        summary: {
          totalSourceRows: engineResult.summary.totalSourceRows,
          uniqueBusinessEventRows: engineResult.summary.uniqueBusinessEventRows,
          duplicateSkippedCount: engineResult.summary.duplicateSkippedCount,
          matchedAmountCount: engineResult.summary.matchedAmountCount,
          positiveVarianceCount: engineResult.summary.positiveVarianceCount,
          negativeVarianceCount: engineResult.summary.negativeVarianceCount,
          expectedUnavailableCount: engineResult.summary.expectedUnavailableCount,
          reportedUnavailableCount: engineResult.summary.reportedUnavailableCount,
          reviewRequiredCount: engineResult.summary.reviewRequiredCount,
          missingInputCount: engineResult.summary.missingInputCount,
          reconciledRowsCount: engineResult.summary.reconciledRowsCount,
          isComplete: engineResult.summary.isComplete,
          completeTotals: serializeTotals(engineResult.summary.completeTotals),
          partialSubtotals: {
            isPartial: engineResult.summary.partialSubtotals.isPartial,
            includedRowsCount:
              engineResult.summary.partialSubtotals.includedRowsCount,
            excludedRowsCount:
              engineResult.summary.partialSubtotals.excludedRowsCount,
            totals: serializeTotals(
              engineResult.summary.partialSubtotals.totals,
            ),
          },
        },
        pagination: {
          page,
          limit,
          total: totalFiltered,
          totalPages,
        },
        rows: pagedRows,
      };
    },
  );
}
