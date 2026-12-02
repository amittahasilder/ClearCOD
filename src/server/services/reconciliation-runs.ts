import "server-only";

import type { PoolClient } from "pg";

import { isValidUuid } from "@/lib/organizations/validation";
import type {
  ReconciliationClassification,
  ReconciliationRunSummaryDto,
  SavedReconciliationResultRowDto,
  SaveReconciliationRunReceiptDto,
} from "@/lib/reconciliation/engine/types";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import {
  ApiValidationError,
  buildPaginationMeta,
  escapeSqlLikePattern,
  parseAllowlistedSort,
  parsePagination,
  type PaginationMeta,
} from "@/server/api/validation";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
} from "@/server/db/poisha";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";
import {
  evaluateLiveReconciliationInTransaction,
  PAYMENT_DISCLAIMER_NOTICE,
  ReconciliationPreviewServiceError,
  REVIEW_NON_FINANCIAL_NOTICE,
  SYNTHETIC_RECONCILIATION_TEST_NOTICE,
  VARIANCE_INTERPRETATION_NOTICE,
} from "@/server/services/reconciliation-preview";
import {
  computeReconciliationIdempotencyPayloadHash,
  resolveReconciliationPreviewSigningKey,
  verifyReconciliationPreviewToken,
} from "@/server/services/reconciliation-preview-token";

const SAVE_RUN_RATE_LIMIT = 20;
const SAVE_RUN_WINDOW_MS = 60_000;
const READ_RUNS_RATE_LIMIT = 120;
const READ_RUNS_WINDOW_MS = 60_000;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const HEX_64_PATTERN = /^[a-f0-9]{64}$/i;

const ALLOWED_SAVE_BODY_KEYS = new Set([
  "importId",
  "previewToken",
  "expectedInputFingerprint",
  "idempotencyKey",
]);

const ALLOWED_RUN_STATUSES = new Set(["ACTIVE", "SUPERSEDED"]);

const ALLOWED_ROW_CLASSIFICATIONS = new Set<ReconciliationClassification>([
  "MATCHED_AMOUNT",
  "POSITIVE_VARIANCE",
  "NEGATIVE_VARIANCE",
  "EXPECTED_AMOUNT_UNAVAILABLE",
  "REPORTED_AMOUNT_UNAVAILABLE",
  "REVIEW_REQUIRED",
]);

const RUN_LIST_SORT_COLUMNS: Readonly<Record<string, string>> = {
  createdAt: "rr.created_at",
  runNumber: "rr.run_number",
  discrepancyCaseCount: "rr.discrepancy_case_count",
  totalSourceRows: "rr.total_source_rows",
};

const RESULT_ROW_SORT_COLUMNS: Readonly<Record<string, string>> = {
  sourceRowNumber: "rrr.source_row_number",
  consignmentRef: "rrr.consignment_ref",
  expectedNetPoisha: "rrr.expected_net_poisha",
  reportedNetPoisha: "rrr.courier_reported_net_settlement_poisha",
  signedVariancePoisha: "rrr.signed_variance_poisha",
  classification: "rrr.classification",
};

export type ReconciliationSnapshotErrorCode =
  | "INVALID_PREVIEW_TOKEN"
  | "PREVIEW_TOKEN_EXPIRED"
  | "PREVIEW_TOKEN_CONTEXT_MISMATCH"
  | "PREVIEW_TOKEN_MISMATCH"
  | "PREVIEW_SIGNING_NOT_CONFIGURED"
  | "STALE_PREVIEW"
  | "DUPLICATE_RECONCILIATION_FINGERPRINT"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "IMPORT_NOT_FOUND"
  | "IMPORT_NOT_COMMITTED"
  | "COURIER_NOT_FOUND"
  | "RECONCILIATION_RUN_NOT_FOUND"
  | "RECONCILIATION_WRITE_FORBIDDEN"
  | "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION"
  | "SYNTHETIC_IMPORT_NOT_ENABLED"
  | "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT"
  | "CONCURRENT_MODIFICATION"
  | "LOCK_TIMEOUT";

export class ReconciliationSnapshotServiceError extends Error {
  readonly code: ReconciliationSnapshotErrorCode;
  readonly statusCode: number;

  constructor(
    code: ReconciliationSnapshotErrorCode,
    statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "ReconciliationSnapshotServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function formatDbNullablePoisha(
  raw: string | null,
  fieldName: string,
): { readonly poisha: string | null; readonly bdt: string | null } {
  if (raw === null) return { poisha: null, bdt: null };
  const big = parseDbBigIntPoisha(raw, fieldName);
  return {
    poisha: big.toString(),
    bdt: formatExactBigIntPoishaToDecimal(big),
  };
}

function parseJsonStringArray(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string");
}

interface ParsedSaveRunBody {
  readonly importId: string;
  readonly previewToken: string;
  readonly expectedInputFingerprint: string | null;
  readonly idempotencyKey: string;
}

function validateSaveReconciliationRunBody(
  rawBody: unknown,
  headerIdempotencyKey?: string | null,
): ParsedSaveRunBody {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_SAVE_BODY_KEYS.has(key)) {
      throw new ApiValidationError(
        `Unexpected or untrusted field "${key}" is not permitted. Reconciliation calculations are performed exclusively on the server.`,
        {
          [key]: "Client-submitted totals, rows, classifications, or identity fields are rejected.",
        },
      );
    }
  }

  const fieldErrors: Record<string, string> = {};

  const importId =
    typeof body.importId === "string" ? body.importId.trim() : "";
  if (!isValidUuid(importId)) {
    fieldErrors.importId = "importId must be a valid UUID.";
  }

  const previewToken =
    typeof body.previewToken === "string" ? body.previewToken.trim() : "";
  if (!previewToken) {
    fieldErrors.previewToken =
      "Signed previewToken from GET /api/reconciliation/preview is required.";
  }

  let expectedInputFingerprint: string | null = null;
  if (
    body.expectedInputFingerprint !== undefined &&
    body.expectedInputFingerprint !== null
  ) {
    if (typeof body.expectedInputFingerprint !== "string") {
      fieldErrors.expectedInputFingerprint =
        "expectedInputFingerprint must be a 64-character hex SHA-256 string.";
    } else {
      const trimmedFp = body.expectedInputFingerprint.trim().toLowerCase();
      if (!HEX_64_PATTERN.test(trimmedFp)) {
        fieldErrors.expectedInputFingerprint =
          "expectedInputFingerprint must be a 64-character hex SHA-256 string.";
      } else {
        expectedInputFingerprint = trimmedFp;
      }
    }
  }

  const bodyKey =
    typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  const headerKey = (headerIdempotencyKey ?? "").trim();

  if (bodyKey && headerKey && bodyKey !== headerKey) {
    fieldErrors.idempotencyKey =
      "Idempotency-Key header and body idempotencyKey must match when both are supplied.";
  }

  const resolvedKey = headerKey || bodyKey;
  if (!resolvedKey) {
    fieldErrors.idempotencyKey =
      "idempotencyKey (or Idempotency-Key header) is required.";
  } else if (!IDEMPOTENCY_KEY_PATTERN.test(resolvedKey)) {
    fieldErrors.idempotencyKey =
      "idempotencyKey must be 8-128 characters using letters, digits, '.', '_', ':', or '-'.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError(
      "Invalid save reconciliation snapshot request payload.",
      fieldErrors,
    );
  }

  return {
    importId,
    previewToken,
    expectedInputFingerprint,
    idempotencyKey: resolvedKey,
  };
}

function mapSaveGatewayDatabaseError(error: unknown): never {
  if (
    error instanceof ReconciliationSnapshotServiceError ||
    error instanceof ReconciliationPreviewServiceError ||
    error instanceof ApiValidationError
  ) {
    throw error;
  }

  const pgErr = error as {
    code?: string;
    message?: string;
    constraint?: string;
  };
  const msg = pgErr?.message ?? "";

  if (pgErr?.code === "42501" || msg.includes("RECONCILIATION_WRITE_FORBIDDEN")) {
    throw new ReconciliationSnapshotServiceError(
      "RECONCILIATION_WRITE_FORBIDDEN",
      403,
      "Active OWNER, ADMIN, or FINANCE membership is required to save reconciliation snapshots.",
    );
  }
  if (
    msg.includes("IDEMPOTENCY_KEY_CONFLICT") ||
    pgErr?.constraint === "reconciliation_runs_org_idemp_uq"
  ) {
    throw new ReconciliationSnapshotServiceError(
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
      "This idempotency key was already used for a different reconciliation payload or user.",
    );
  }
  if (
    msg.includes("DUPLICATE_RECONCILIATION_FINGERPRINT") ||
    pgErr?.constraint === "reconciliation_runs_org_import_fingerprint_uq"
  ) {
    throw new ReconciliationSnapshotServiceError(
      "DUPLICATE_RECONCILIATION_FINGERPRINT",
      409,
      "An identical reconciliation snapshot for these exact source inputs and rule version has already been saved.",
    );
  }
  if (
    msg.includes("STALE_PREVIEW_COURIER_STATE") ||
    msg.includes("STALE_PREVIEW_SHIPMENT_STATE") ||
    msg.includes("STALE_PREVIEW_ORDER_STATE") ||
    msg.includes("STALE_PREVIEW_SOURCE_ROWS")
  ) {
    throw new ReconciliationSnapshotServiceError(
      "STALE_PREVIEW",
      409,
      "Underlying courier, shipment, or order records changed since your preview was generated. Please recalculate preview before saving.",
    );
  }
  if (msg.includes("IMPORT_NOT_FOUND")) {
    throw new ReconciliationSnapshotServiceError(
      "IMPORT_NOT_FOUND",
      404,
      "Committed import record was not found in your active workspace.",
    );
  }
  if (msg.includes("IMPORT_NOT_COMMITTED")) {
    throw new ReconciliationSnapshotServiceError(
      "IMPORT_NOT_COMMITTED",
      400,
      "Only processed courier settlement imports can be reconciled.",
    );
  }
  if (msg.includes("COURIER_NOT_FOUND")) {
    throw new ReconciliationSnapshotServiceError(
      "COURIER_NOT_FOUND",
      404,
      "Courier profile was not found in your active workspace.",
    );
  }
  if (pgErr?.code === "40001" || pgErr?.code === "40P01") {
    throw new ReconciliationSnapshotServiceError(
      "CONCURRENT_MODIFICATION",
      409,
      "A concurrent reconciliation or shipment update conflicted with this save. Please retry.",
    );
  }
  if (pgErr?.code === "55P03") {
    throw new ReconciliationSnapshotServiceError(
      "LOCK_TIMEOUT",
      503,
      "Database lock timed out while coordinating reconciliation snapshot. Please retry.",
    );
  }

  throw error;
}

export interface DbSavedResultRowRecord {
  id: string;
  source_row_id: string;
  source_row_number: number;
  business_event_key: string;
  statement_ref: string;
  consignment_ref: string;
  matched_shipment_id: string | null;
  merchant_order_id: string | null;
  matched_shipment_row_version: number | null;
  merchant_order_row_version: number | null;
  merchant_shipment_status: string | null;
  merchant_data_source: string | null;
  merchant_route_zone: string | null;
  courier_reported_status: string;
  status_date: string;
  settlement_date: string;
  currency_code: string;
  expected_cod_poisha: string | null;
  expected_delivery_fee_poisha: string | null;
  expected_return_fee_poisha: string | null;
  expected_other_fee_poisha: string | null;
  authorized_adjustment_poisha: string | null;
  expected_net_poisha: string | null;
  courier_reported_gross_cod_poisha: string | null;
  courier_reported_delivery_fee_poisha: string | null;
  courier_reported_return_fee_poisha: string | null;
  courier_reported_other_fee_poisha: string | null;
  courier_reported_adjustment_poisha: string | null;
  courier_reported_net_settlement_poisha: string | null;
  signed_variance_poisha: string | null;
  classification: ReconciliationClassification;
  reason_code: string;
  explanation: string;
  missing_input_reasons: unknown;
  provenance_notes: unknown;
  rule_provider_id: string;
  rule_version: string;
  rule_code: string | null;
  is_synthetic_test: boolean;
  discrepancy_case_id: string | null;
  discrepancy_review_status: "OPEN" | "IN_REVIEW" | "REVIEWED" | null;
  discrepancy_reason_category: string | null;
}

export function mapSavedResultRowRecord(
  r: DbSavedResultRowRecord,
): SavedReconciliationResultRowDto {
  const expCod = formatDbNullablePoisha(
    r.expected_cod_poisha,
    "expected_cod_poisha",
  );
  const expDeliv = formatDbNullablePoisha(
    r.expected_delivery_fee_poisha,
    "expected_delivery_fee_poisha",
  );
  const expRet = formatDbNullablePoisha(
    r.expected_return_fee_poisha,
    "expected_return_fee_poisha",
  );
  const expOther = formatDbNullablePoisha(
    r.expected_other_fee_poisha,
    "expected_other_fee_poisha",
  );
  const expAdj = formatDbNullablePoisha(
    r.authorized_adjustment_poisha,
    "authorized_adjustment_poisha",
  );
  const expNet = formatDbNullablePoisha(
    r.expected_net_poisha,
    "expected_net_poisha",
  );

  const repCod = formatDbNullablePoisha(
    r.courier_reported_gross_cod_poisha,
    "courier_reported_gross_cod_poisha",
  );
  const repDeliv = formatDbNullablePoisha(
    r.courier_reported_delivery_fee_poisha,
    "courier_reported_delivery_fee_poisha",
  );
  const repRet = formatDbNullablePoisha(
    r.courier_reported_return_fee_poisha,
    "courier_reported_return_fee_poisha",
  );
  const repOther = formatDbNullablePoisha(
    r.courier_reported_other_fee_poisha,
    "courier_reported_other_fee_poisha",
  );
  const repAdj = formatDbNullablePoisha(
    r.courier_reported_adjustment_poisha,
    "courier_reported_adjustment_poisha",
  );
  const repNet = formatDbNullablePoisha(
    r.courier_reported_net_settlement_poisha,
    "courier_reported_net_settlement_poisha",
  );
  const variance = formatDbNullablePoisha(
    r.signed_variance_poisha,
    "signed_variance_poisha",
  );

  return {
    id: r.id,
    sourceRowId: r.source_row_id,
    sourceRowNumber: r.source_row_number,
    businessEventKey: r.business_event_key.trim(),
    statementRef: r.statement_ref,
    consignmentRef: r.consignment_ref,
    matchedShipmentId: r.matched_shipment_id,
    merchantOrderId: r.merchant_order_id,
    matchedShipmentRowVersion: r.matched_shipment_row_version,
    merchantOrderRowVersion: r.merchant_order_row_version,
    merchantShipmentStatus: r.merchant_shipment_status,
    merchantDataSource: r.merchant_data_source,
    merchantRouteZone: r.merchant_route_zone,
    courierReportedStatus: r.courier_reported_status,
    statusDate: r.status_date,
    settlementDate: r.settlement_date,
    currencyCode: r.currency_code.trim(),
    classification: r.classification,
    reasonCode: r.reason_code,
    explanation: r.explanation,
    ruleProviderId: r.rule_provider_id,
    ruleVersion: r.rule_version,
    ruleCode: r.rule_code,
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
    missingInputReasons: parseJsonStringArray(r.missing_input_reasons),
    provenanceNotes: parseJsonStringArray(r.provenance_notes),
    discrepancyCaseId: r.discrepancy_case_id,
    discrepancyReviewStatus: r.discrepancy_review_status,
    discrepancyReasonCategory: r.discrepancy_reason_category,
    isSyntheticTest: r.is_synthetic_test,
  };
}

interface DbRunSummaryRecord {
  id: string;
  run_number: number;
  status: "ACTIVE" | "SUPERSEDED";
  superseded_by_run_id: string | null;
  superseded_at: Date | null;
  is_synthetic_test: boolean;
  eligible_for_real_settlement: boolean;
  import_record_id: string;
  import_filename: string;
  courier_id: string;
  courier_code: string;
  courier_display_name: string;
  courier_row_version: number;
  adapter_id: string;
  adapter_version: string;
  rule_provider_id: string;
  rule_version: string;
  input_fingerprint: string;
  currency_code: string;
  total_source_rows: number;
  unique_business_event_rows: number;
  duplicate_skipped_count: number;
  matched_amount_count: number;
  positive_variance_count: number;
  negative_variance_count: number;
  expected_unavailable_count: number;
  reported_unavailable_count: number;
  review_required_count: number;
  missing_input_count: number;
  reconciled_rows_count: number;
  discrepancy_case_count: number;
  is_complete: boolean;
  complete_expected_net_poisha: string | null;
  complete_reported_net_poisha: string | null;
  complete_signed_variance_poisha: string | null;
  partial_included_rows_count: number;
  partial_excluded_rows_count: number;
  partial_expected_net_poisha: string | null;
  partial_reported_net_poisha: string | null;
  partial_signed_variance_poisha: string | null;
  created_by_user_id: string;
  creator_role: string | null;
  created_at: Date;
}

function mapRunSummaryRecord(
  r: DbRunSummaryRecord,
  currentIdentity: {
    readonly domainUserId: string;
    readonly fullName: string | null;
    readonly email: string;
  },
): ReconciliationRunSummaryDto {
  const cExp = formatDbNullablePoisha(
    r.complete_expected_net_poisha,
    "complete_expected_net_poisha",
  );
  const cRep = formatDbNullablePoisha(
    r.complete_reported_net_poisha,
    "complete_reported_net_poisha",
  );
  const cVar = formatDbNullablePoisha(
    r.complete_signed_variance_poisha,
    "complete_signed_variance_poisha",
  );

  const pExp = formatDbNullablePoisha(
    r.partial_expected_net_poisha,
    "partial_expected_net_poisha",
  );
  const pRep = formatDbNullablePoisha(
    r.partial_reported_net_poisha,
    "partial_reported_net_poisha",
  );
  const pVar = formatDbNullablePoisha(
    r.partial_signed_variance_poisha,
    "partial_signed_variance_poisha",
  );

  const isSelf = r.created_by_user_id === currentIdentity.domainUserId;

  return {
    id: r.id,
    runNumber: r.run_number,
    status: r.status,
    supersededByRunId: r.superseded_by_run_id,
    supersededAt: r.superseded_at ? r.superseded_at.toISOString() : null,
    isSyntheticTest: r.is_synthetic_test,
    eligibleForRealSettlement: r.eligible_for_real_settlement,
    importRecordId: r.import_record_id,
    importFilename: r.import_filename,
    courier: {
      id: r.courier_id,
      code: r.courier_code,
      displayName: r.courier_display_name,
      rowVersion: r.courier_row_version,
    },
    adapterId: r.adapter_id,
    adapterVersion: r.adapter_version,
    ruleProviderId: r.rule_provider_id,
    ruleVersion: r.rule_version,
    inputFingerprint: r.input_fingerprint.trim(),
    currencyCode: r.currency_code.trim(),
    counts: {
      totalSourceRows: r.total_source_rows,
      uniqueBusinessEventRows: r.unique_business_event_rows,
      duplicateSkippedCount: r.duplicate_skipped_count,
      matchedAmountCount: r.matched_amount_count,
      positiveVarianceCount: r.positive_variance_count,
      negativeVarianceCount: r.negative_variance_count,
      expectedUnavailableCount: r.expected_unavailable_count,
      reportedUnavailableCount: r.reported_unavailable_count,
      reviewRequiredCount: r.review_required_count,
      missingInputCount: r.missing_input_count,
      reconciledRowsCount: r.reconciled_rows_count,
      discrepancyCaseCount: r.discrepancy_case_count,
    },
    isComplete: r.is_complete,
    completeTotals:
      r.is_complete &&
      cExp.poisha !== null &&
      cExp.bdt !== null &&
      cRep.poisha !== null &&
      cRep.bdt !== null &&
      cVar.poisha !== null &&
      cVar.bdt !== null
        ? {
            expectedNetPoisha: cExp.poisha,
            expectedNetBdt: cExp.bdt,
            courierReportedNetPoisha: cRep.poisha,
            courierReportedNetBdt: cRep.bdt,
            signedVariancePoisha: cVar.poisha,
            signedVarianceBdt: cVar.bdt,
          }
        : null,
    partialSubtotals: {
      isPartial: !r.is_complete,
      includedRowsCount: r.partial_included_rows_count,
      excludedRowsCount: r.partial_excluded_rows_count,
      expectedNetPoisha: pExp.poisha,
      expectedNetBdt: pExp.bdt,
      courierReportedNetPoisha: pRep.poisha,
      courierReportedNetBdt: pRep.bdt,
      signedVariancePoisha: pVar.poisha,
      signedVarianceBdt: pVar.bdt,
    },
    createdBy: {
      userId: r.created_by_user_id,
      fullName: isSelf
        ? currentIdentity.fullName
        : r.creator_role
          ? `${r.creator_role} Member`
          : null,
      email: isSelf ? currentIdentity.email : null,
    },
    createdAt: r.created_at.toISOString(),
  };
}

/**
 * Atomically recalculates and persists an immutable reconciliation snapshot,
 * result rows, discrepancy cases (excluding MATCHED_AMOUNT), and audit log via
 * `public.app_save_reconciliation_run(...)`.
 */
export async function saveReconciliationRun(
  requestHeaders: Headers,
  rawBody: unknown,
  headerIdempotencyKey: string | null | undefined,
  requestId: string,
): Promise<SaveReconciliationRunReceiptDto> {
  const parsed = validateSaveReconciliationRunBody(
    rawBody,
    headerIdempotencyKey,
  );

  let signingKey: Buffer;
  try {
    signingKey = resolveReconciliationPreviewSigningKey();
  } catch {
    throw new ReconciliationSnapshotServiceError(
      "PREVIEW_SIGNING_NOT_CONFIGURED",
      503,
      "Reconciliation preview signing is not configured on this server.",
    );
  }

  const sigCheck = verifyReconciliationPreviewToken(
    parsed.previewToken,
    signingKey,
    { checkExpiration: false },
  );
  if (!sigCheck.ok) {
    throw new ReconciliationSnapshotServiceError(
      sigCheck.code,
      400,
      sigCheck.message,
    );
  }
  const tokenClaims = sigCheck.claims;

  if (
    parsed.expectedInputFingerprint !== null &&
    parsed.expectedInputFingerprint !== tokenClaims.ifp
  ) {
    throw new ReconciliationSnapshotServiceError(
      "PREVIEW_TOKEN_MISMATCH",
      400,
      "expectedInputFingerprint does not match the signed previewToken.",
    );
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reconciliation:write" },
    async ({ client, organization, session, identity }) => {
      await checkApiRateLimit({
        scope: "api:write:reconciliation-runs",
        key: `${session.authUserId}:${organization.id}`,
        limit: SAVE_RUN_RATE_LIMIT,
        windowMs: SAVE_RUN_WINDOW_MS,
      });

      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );
      if (!syntheticPolicy.allowed) {
        throw new ReconciliationSnapshotServiceError(
          syntheticPolicy.code,
          syntheticPolicy.statusCode,
          syntheticPolicy.message,
        );
      }

      if (
        tokenClaims.sub !== identity.domainUserId ||
        tokenClaims.org !== organization.id
      ) {
        throw new ReconciliationSnapshotServiceError(
          "PREVIEW_TOKEN_CONTEXT_MISMATCH",
          403,
          "Reconciliation preview token does not belong to the active user or workspace.",
        );
      }

      if (tokenClaims.imp !== parsed.importId) {
        throw new ReconciliationSnapshotServiceError(
          "PREVIEW_TOKEN_MISMATCH",
          400,
          "Reconciliation preview token does not match the requested importId.",
        );
      }

      const idempotencyPayloadHash = computeReconciliationIdempotencyPayloadHash(
        {
          organizationId: organization.id,
          importRecordId: parsed.importId,
          inputFingerprint: tokenClaims.ifp,
        },
      );

      // Read-only check if this idempotency key already exists so durable replays
      // still pass through live DB gateway RBAC + actor/payload verification even if
      // shipments later moved or the 15-min preview TTL elapsed after commit.
      const existingIdempRes = await client.query<{ id: string }>(
        `SELECT rr.id
           FROM public.reconciliation_runs AS rr
          WHERE rr.organization_id = $1
            AND rr.idempotency_key = $2
          LIMIT 1`,
        [organization.id, parsed.idempotencyKey],
      );
      const hasExistingIdempRecord = existingIdempRes.rows.length > 0;

      if (!hasExistingIdempRecord) {
        const nowEpoch = Math.floor(Date.now() / 1000);
        if (nowEpoch >= tokenClaims.exp) {
          throw new ReconciliationSnapshotServiceError(
            "PREVIEW_TOKEN_EXPIRED",
            409,
            "This reconciliation preview has expired (15-minute limit). Please recalculate preview before saving.",
          );
        }
      }

      // Always recalculate live on the server from authoritative DB rows
      const evaluated = await evaluateLiveReconciliationInTransaction({
        client,
        organizationId: organization.id,
        importId: parsed.importId,
      });

      if (!hasExistingIdempRecord) {
        if (
          evaluated.importRecord.courier.rowVersion !== tokenClaims.cv ||
          evaluated.inputFingerprint !== tokenClaims.ifp
        ) {
          throw new ReconciliationSnapshotServiceError(
            "STALE_PREVIEW",
            409,
            "Underlying courier, shipment, or order state changed since your preview was generated. Please recalculate preview before saving.",
          );
        }
      }

      try {
        const gwRes = await client.query<{
          reconciliation_run_id: string;
          run_number: number;
          status: "ACTIVE" | "SUPERSEDED";
          discrepancy_case_count: number;
          superseded_run_id: string | null;
          audit_log_id: string;
          created_at: Date;
          idempotent_replay: boolean;
        }>(
          `SELECT *
             FROM public.app_save_reconciliation_run(
               $1::text,
               $2::uuid,
               $3::uuid,
               $4::uuid,
               $5::integer,
               $6::text,
               $7::text,
               $8::text,
               $9::text,
               $10::text,
               $11::text,
               $12::text,
               $13::text,
               $14::jsonb,
               $15::jsonb
             )`,
          [
            session.authUserId,
            organization.id,
            parsed.importId,
            tokenClaims.cid,
            tokenClaims.cv,
            tokenClaims.aid,
            tokenClaims.av,
            tokenClaims.rpid,
            tokenClaims.rv,
            tokenClaims.ifp,
            parsed.idempotencyKey,
            idempotencyPayloadHash,
            requestId,
            JSON.stringify(evaluated.gatewaySummary),
            JSON.stringify(evaluated.gatewayRows),
          ],
        );

        const row = gwRes.rows[0]!;
        return {
          reconciliationRunId: row.reconciliation_run_id,
          runNumber: row.run_number,
          status: row.status,
          importRecordId: parsed.importId,
          inputFingerprint: tokenClaims.ifp,
          ruleProviderId: tokenClaims.rpid,
          ruleVersion: tokenClaims.rv,
          discrepancyCaseCount: row.discrepancy_case_count,
          supersededRunId: row.superseded_run_id,
          auditLogId: row.audit_log_id,
          createdAt: row.created_at.toISOString(),
          idempotentReplay: row.idempotent_replay,
          isSyntheticTest: true,
          eligibleForRealSettlement: false,
          syntheticTestNotice: SYNTHETIC_RECONCILIATION_TEST_NOTICE,
        };
      } catch (error: unknown) {
        mapSaveGatewayDatabaseError(error);
      }
    },
  );
}

export interface ActiveWorkspaceReconciliationOverview {
  /** Only ACTIVE snapshots (SUPERSEDED snapshots are excluded so figures are never double-counted) */
  readonly activeRunCount: number;
  readonly supersededRunCount: number;
  readonly activeCompleteRunsCount: number;
  readonly activeIncompleteRunsCount: number;
  readonly activeDiscrepancyCasesCount: number;
  /** Sum across ACTIVE complete runs ONLY (kept strictly separate from partial subtotals) */
  readonly activeCompleteRunsTotals: {
    readonly expectedNetPoisha: string;
    readonly expectedNetBdt: string;
    readonly courierReportedNetPoisha: string;
    readonly courierReportedNetBdt: string;
    readonly signedVariancePoisha: string;
    readonly signedVarianceBdt: string;
  } | null;
  /** Sum across ACTIVE incomplete runs' calculated subtotals ONLY (never mixed into complete totals) */
  readonly activeIncompleteRunsPartialSubtotals: {
    readonly includedRowsCount: number;
    readonly excludedRowsCount: number;
    readonly expectedNetPoisha: string | null;
    readonly expectedNetBdt: string | null;
    readonly courierReportedNetPoisha: string | null;
    readonly courierReportedNetBdt: string | null;
    readonly signedVariancePoisha: string | null;
    readonly signedVarianceBdt: string | null;
  } | null;
}

export interface ListReconciliationRunsResult {
  readonly syntheticTestNotice: string;
  readonly varianceInterpretationNotice: string;
  readonly paymentDisclaimerNotice: string;
  readonly activeOverview: ActiveWorkspaceReconciliationOverview;
  readonly runs: readonly ReconciliationRunSummaryDto[];
  readonly pagination: PaginationMeta;
}

async function queryActiveWorkspaceOverview(
  client: PoolClient,
  organizationId: string,
): Promise<ActiveWorkspaceReconciliationOverview> {
  const res = await client.query<{
    active_run_count: string;
    superseded_run_count: string;
    active_complete_count: string;
    active_incomplete_count: string;
    active_disc_count: string;
    comp_exp_poisha: string | null;
    comp_rep_poisha: string | null;
    comp_var_poisha: string | null;
    part_inc_rows: string;
    part_exc_rows: string;
    part_exp_poisha: string | null;
    part_rep_poisha: string | null;
    part_var_poisha: string | null;
  }>(
    `SELECT
       count(*) FILTER (WHERE rr.status = 'ACTIVE')::text AS active_run_count,
       count(*) FILTER (WHERE rr.status = 'SUPERSEDED')::text AS superseded_run_count,
       count(*) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = true)::text AS active_complete_count,
       count(*) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = false)::text AS active_incomplete_count,
       COALESCE(sum(rr.discrepancy_case_count) FILTER (WHERE rr.status = 'ACTIVE'), 0)::text AS active_disc_count,
       (sum(rr.complete_expected_net_poisha) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = true))::text AS comp_exp_poisha,
       (sum(rr.complete_reported_net_poisha) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = true))::text AS comp_rep_poisha,
       (sum(rr.complete_signed_variance_poisha) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = true))::text AS comp_var_poisha,
       COALESCE(sum(rr.partial_included_rows_count) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = false), 0)::text AS part_inc_rows,
       COALESCE(sum(rr.partial_excluded_rows_count) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = false), 0)::text AS part_exc_rows,
       (sum(rr.partial_expected_net_poisha) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = false))::text AS part_exp_poisha,
       (sum(rr.partial_reported_net_poisha) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = false))::text AS part_rep_poisha,
       (sum(rr.partial_signed_variance_poisha) FILTER (WHERE rr.status = 'ACTIVE' AND rr.is_complete = false))::text AS part_var_poisha
     FROM public.reconciliation_runs AS rr
    WHERE rr.organization_id = $1`,
    [organizationId],
  );

  const row = res.rows[0]!;
  const activeCompleteCount = Number(row.active_complete_count);
  const activeIncompleteCount = Number(row.active_incomplete_count);

  const cExp = formatDbNullablePoisha(row.comp_exp_poisha, "comp_exp_poisha");
  const cRep = formatDbNullablePoisha(row.comp_rep_poisha, "comp_rep_poisha");
  const cVar = formatDbNullablePoisha(row.comp_var_poisha, "comp_var_poisha");

  const pExp = formatDbNullablePoisha(row.part_exp_poisha, "part_exp_poisha");
  const pRep = formatDbNullablePoisha(row.part_rep_poisha, "part_rep_poisha");
  const pVar = formatDbNullablePoisha(row.part_var_poisha, "part_var_poisha");

  return {
    activeRunCount: Number(row.active_run_count),
    supersededRunCount: Number(row.superseded_run_count),
    activeCompleteRunsCount: activeCompleteCount,
    activeIncompleteRunsCount: activeIncompleteCount,
    activeDiscrepancyCasesCount: Number(row.active_disc_count),
    activeCompleteRunsTotals:
      activeCompleteCount > 0 &&
      cExp.poisha !== null &&
      cExp.bdt !== null &&
      cRep.poisha !== null &&
      cRep.bdt !== null &&
      cVar.poisha !== null &&
      cVar.bdt !== null
        ? {
            expectedNetPoisha: cExp.poisha,
            expectedNetBdt: cExp.bdt,
            courierReportedNetPoisha: cRep.poisha,
            courierReportedNetBdt: cRep.bdt,
            signedVariancePoisha: cVar.poisha,
            signedVarianceBdt: cVar.bdt,
          }
        : null,
    activeIncompleteRunsPartialSubtotals:
      activeIncompleteCount > 0
        ? {
            includedRowsCount: Number(row.part_inc_rows),
            excludedRowsCount: Number(row.part_exc_rows),
            expectedNetPoisha: pExp.poisha,
            expectedNetBdt: pExp.bdt,
            courierReportedNetPoisha: pRep.poisha,
            courierReportedNetBdt: pRep.bdt,
            signedVariancePoisha: pVar.poisha,
            signedVarianceBdt: pVar.bdt,
          }
        : null,
  };
}

export async function listReconciliationRuns(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<ListReconciliationRunsResult> {
  const pagination = parsePagination(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(RUN_LIST_SORT_COLUMNS),
    "createdAt",
    "desc",
  );
  const sortColumn = RUN_LIST_SORT_COLUMNS[sortBy] ?? "rr.created_at";

  const importIdRaw = (searchParams.get("importId") ?? "").trim();
  let importId: string | null = null;
  if (importIdRaw) {
    if (!isValidUuid(importIdRaw)) {
      throw new ApiValidationError("importId must be a valid UUID.", {
        importId: "Provide a valid importId UUID.",
      });
    }
    importId = importIdRaw;
  }

  const statusRaw = (searchParams.get("status") ?? "").trim().toUpperCase();
  let statusFilter: "ACTIVE" | "SUPERSEDED" | null = null;
  if (statusRaw && statusRaw !== "ALL") {
    if (!ALLOWED_RUN_STATUSES.has(statusRaw)) {
      throw new ApiValidationError("Invalid status filter.", {
        status: "Allowed values: ALL, ACTIVE, SUPERSEDED.",
      });
    }
    statusFilter = statusRaw as "ACTIVE" | "SUPERSEDED";
  }

  const searchRaw = (searchParams.get("search") ?? "").trim().slice(0, 100);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reconciliation:read" },
    async ({ client, organization, session, identity }) => {
      await checkApiRateLimit({
        scope: "api:read:reconciliation-runs",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_RUNS_RATE_LIMIT,
        windowMs: READ_RUNS_WINDOW_MS,
      });

      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );
      if (!syntheticPolicy.allowed) {
        throw new ReconciliationSnapshotServiceError(
          syntheticPolicy.code,
          syntheticPolicy.statusCode,
          syntheticPolicy.message,
        );
      }

      const conditions: string[] = ["rr.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (importId) {
        params.push(importId);
        conditions.push(`rr.import_record_id = $${params.length}`);
      }
      if (statusFilter) {
        params.push(statusFilter);
        conditions.push(`rr.status = $${params.length}`);
      }
      if (searchRaw) {
        params.push(`%${escapeSqlLikePattern(searchRaw.toLowerCase())}%`);
        const idx = params.length;
        conditions.push(
          `(lower(ir.original_filename) LIKE $${idx} ESCAPE '\\' OR lower(c.display_name) LIKE $${idx} ESCAPE '\\' OR lower(rr.input_fingerprint) LIKE $${idx} ESCAPE '\\')`,
        );
      }

      const whereSql = conditions.join(" AND ");

      const countRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
           FROM public.reconciliation_runs AS rr
           JOIN public.import_records AS ir
             ON ir.organization_id = rr.organization_id
            AND ir.id = rr.import_record_id
           JOIN public.couriers AS c
             ON c.organization_id = rr.organization_id
            AND c.id = rr.courier_id
          WHERE ${whereSql}`,
        params,
      );
      const total = Number(countRes.rows[0]?.cnt ?? "0");

      const dataParams = [...params, pagination.limit, pagination.offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;

      const listRes = await client.query<DbRunSummaryRecord>(
        `SELECT rr.id,
                rr.run_number,
                rr.status,
                rr.superseded_by_run_id,
                rr.superseded_at,
                rr.is_synthetic_test,
                rr.eligible_for_real_settlement,
                rr.import_record_id,
                ir.original_filename AS import_filename,
                rr.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                rr.courier_row_version,
                rr.adapter_id,
                rr.adapter_version,
                rr.rule_provider_id,
                rr.rule_version,
                rr.input_fingerprint,
                rr.currency_code,
                rr.total_source_rows,
                rr.unique_business_event_rows,
                rr.duplicate_skipped_count,
                rr.matched_amount_count,
                rr.positive_variance_count,
                rr.negative_variance_count,
                rr.expected_unavailable_count,
                rr.reported_unavailable_count,
                rr.review_required_count,
                rr.missing_input_count,
                rr.reconciled_rows_count,
                rr.discrepancy_case_count,
                rr.is_complete,
                rr.complete_expected_net_poisha::text AS complete_expected_net_poisha,
                rr.complete_reported_net_poisha::text AS complete_reported_net_poisha,
                rr.complete_signed_variance_poisha::text AS complete_signed_variance_poisha,
                rr.partial_included_rows_count,
                rr.partial_excluded_rows_count,
                rr.partial_expected_net_poisha::text AS partial_expected_net_poisha,
                rr.partial_reported_net_poisha::text AS partial_reported_net_poisha,
                rr.partial_signed_variance_poisha::text AS partial_signed_variance_poisha,
                rr.created_by_user_id,
                om.role AS creator_role,
                rr.created_at
           FROM public.reconciliation_runs AS rr
           JOIN public.import_records AS ir
             ON ir.organization_id = rr.organization_id
            AND ir.id = rr.import_record_id
           JOIN public.couriers AS c
             ON c.organization_id = rr.organization_id
            AND c.id = rr.courier_id
           LEFT JOIN public.organization_memberships AS om
             ON om.organization_id = rr.organization_id
            AND om.user_id = rr.created_by_user_id
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDir === "asc" ? "ASC" : "DESC"}, rr.run_number DESC, rr.id DESC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        dataParams,
      );

      const activeOverview = await queryActiveWorkspaceOverview(
        client,
        organization.id,
      );

      return {
        syntheticTestNotice: SYNTHETIC_RECONCILIATION_TEST_NOTICE,
        varianceInterpretationNotice: VARIANCE_INTERPRETATION_NOTICE,
        paymentDisclaimerNotice: PAYMENT_DISCLAIMER_NOTICE,
        activeOverview,
        runs: listRes.rows.map((r) => mapRunSummaryRecord(r, identity)),
        pagination: buildPaginationMeta(pagination, total),
      };
    },
  );
}

export interface ReconciliationRunDetailResult {
  readonly syntheticTestNotice: string;
  readonly varianceInterpretationNotice: string;
  readonly paymentDisclaimerNotice: string;
  readonly reviewNonFinancialNotice: string;
  readonly run: ReconciliationRunSummaryDto;
  readonly rows: readonly SavedReconciliationResultRowDto[];
  readonly pagination: PaginationMeta;
}

export async function getReconciliationRunDetail(
  requestHeaders: Headers,
  runId: string,
  searchParams: URLSearchParams,
): Promise<ReconciliationRunDetailResult> {
  const trimmedRunId = runId.trim();
  if (!isValidUuid(trimmedRunId)) {
    throw new ApiValidationError("Reconciliation run id must be a valid UUID.", {
      id: "Provide a valid reconciliation run UUID.",
    });
  }

  const pagination = parsePagination(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(RESULT_ROW_SORT_COLUMNS),
    "sourceRowNumber",
    "asc",
  );
  const sortColumn =
    RESULT_ROW_SORT_COLUMNS[sortBy] ?? "rrr.source_row_number";

  const classificationRaw = (searchParams.get("classification") ?? "")
    .trim()
    .toUpperCase();
  let classificationFilter: ReconciliationClassification | null = null;
  if (classificationRaw && classificationRaw !== "ALL") {
    if (
      !ALLOWED_ROW_CLASSIFICATIONS.has(
        classificationRaw as ReconciliationClassification,
      )
    ) {
      throw new ApiValidationError("Invalid classification filter.", {
        classification:
          "Allowed values: ALL, MATCHED_AMOUNT, POSITIVE_VARIANCE, NEGATIVE_VARIANCE, EXPECTED_AMOUNT_UNAVAILABLE, REPORTED_AMOUNT_UNAVAILABLE, REVIEW_REQUIRED.",
      });
    }
    classificationFilter = classificationRaw as ReconciliationClassification;
  }

  const searchRaw = (searchParams.get("search") ?? "").trim().slice(0, 100);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "reconciliation:read" },
    async ({ client, organization, session, identity }) => {
      await checkApiRateLimit({
        scope: "api:read:reconciliation-run-detail",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_RUNS_RATE_LIMIT,
        windowMs: READ_RUNS_WINDOW_MS,
      });

      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );
      if (!syntheticPolicy.allowed) {
        throw new ReconciliationSnapshotServiceError(
          syntheticPolicy.code,
          syntheticPolicy.statusCode,
          syntheticPolicy.message,
        );
      }

      const runRes = await client.query<DbRunSummaryRecord>(
        `SELECT rr.id,
                rr.run_number,
                rr.status,
                rr.superseded_by_run_id,
                rr.superseded_at,
                rr.is_synthetic_test,
                rr.eligible_for_real_settlement,
                rr.import_record_id,
                ir.original_filename AS import_filename,
                rr.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                rr.courier_row_version,
                rr.adapter_id,
                rr.adapter_version,
                rr.rule_provider_id,
                rr.rule_version,
                rr.input_fingerprint,
                rr.currency_code,
                rr.total_source_rows,
                rr.unique_business_event_rows,
                rr.duplicate_skipped_count,
                rr.matched_amount_count,
                rr.positive_variance_count,
                rr.negative_variance_count,
                rr.expected_unavailable_count,
                rr.reported_unavailable_count,
                rr.review_required_count,
                rr.missing_input_count,
                rr.reconciled_rows_count,
                rr.discrepancy_case_count,
                rr.is_complete,
                rr.complete_expected_net_poisha::text AS complete_expected_net_poisha,
                rr.complete_reported_net_poisha::text AS complete_reported_net_poisha,
                rr.complete_signed_variance_poisha::text AS complete_signed_variance_poisha,
                rr.partial_included_rows_count,
                rr.partial_excluded_rows_count,
                rr.partial_expected_net_poisha::text AS partial_expected_net_poisha,
                rr.partial_reported_net_poisha::text AS partial_reported_net_poisha,
                rr.partial_signed_variance_poisha::text AS partial_signed_variance_poisha,
                rr.created_by_user_id,
                om.role AS creator_role,
                rr.created_at
           FROM public.reconciliation_runs AS rr
           JOIN public.import_records AS ir
             ON ir.organization_id = rr.organization_id
            AND ir.id = rr.import_record_id
           JOIN public.couriers AS c
             ON c.organization_id = rr.organization_id
            AND c.id = rr.courier_id
           LEFT JOIN public.organization_memberships AS om
             ON om.organization_id = rr.organization_id
            AND om.user_id = rr.created_by_user_id
          WHERE rr.organization_id = $1
            AND rr.id = $2`,
        [organization.id, trimmedRunId],
      );

      if (runRes.rows.length === 0) {
        throw new ReconciliationSnapshotServiceError(
          "RECONCILIATION_RUN_NOT_FOUND",
          404,
          "Saved reconciliation snapshot was not found in your active workspace.",
        );
      }

      const rowConditions: string[] = [
        "rrr.organization_id = $1",
        "rrr.reconciliation_run_id = $2",
      ];
      const rowParams: unknown[] = [organization.id, trimmedRunId];

      if (classificationFilter) {
        rowParams.push(classificationFilter);
        rowConditions.push(`rrr.classification = $${rowParams.length}`);
      }
      if (searchRaw) {
        rowParams.push(`%${escapeSqlLikePattern(searchRaw.toLowerCase())}%`);
        const idx = rowParams.length;
        rowConditions.push(
          `(lower(rrr.consignment_ref) LIKE $${idx} ESCAPE '\\' OR lower(rrr.statement_ref) LIKE $${idx} ESCAPE '\\' OR lower(rrr.reason_code) LIKE $${idx} ESCAPE '\\' OR lower(COALESCE(rrr.rule_code, '')) LIKE $${idx} ESCAPE '\\')`,
        );
      }

      const rowWhereSql = rowConditions.join(" AND ");

      const countRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
           FROM public.reconciliation_result_rows AS rrr
          WHERE ${rowWhereSql}`,
        rowParams,
      );
      const totalRows = Number(countRes.rows[0]?.cnt ?? "0");

      const dataParams = [
        ...rowParams,
        pagination.limit,
        pagination.offset,
      ];
      const limitIdx = rowParams.length + 1;
      const offsetIdx = rowParams.length + 2;

      const rowsRes = await client.query<DbSavedResultRowRecord>(
        `SELECT rrr.id,
                rrr.import_source_row_id AS source_row_id,
                rrr.source_row_number,
                rrr.business_event_key,
                rrr.statement_ref,
                rrr.consignment_ref,
                rrr.matched_shipment_id,
                rrr.merchant_order_id,
                rrr.matched_shipment_row_version,
                rrr.merchant_order_row_version,
                rrr.merchant_shipment_status,
                rrr.merchant_data_source,
                rrr.merchant_route_zone,
                rrr.courier_reported_status,
                rrr.status_date::text AS status_date,
                rrr.settlement_date::text AS settlement_date,
                rrr.currency_code,
                rrr.expected_cod_poisha::text AS expected_cod_poisha,
                rrr.expected_delivery_fee_poisha::text AS expected_delivery_fee_poisha,
                rrr.expected_return_fee_poisha::text AS expected_return_fee_poisha,
                rrr.expected_other_fee_poisha::text AS expected_other_fee_poisha,
                rrr.authorized_adjustment_poisha::text AS authorized_adjustment_poisha,
                rrr.expected_net_poisha::text AS expected_net_poisha,
                rrr.courier_reported_gross_cod_poisha::text AS courier_reported_gross_cod_poisha,
                rrr.courier_reported_delivery_fee_poisha::text AS courier_reported_delivery_fee_poisha,
                rrr.courier_reported_return_fee_poisha::text AS courier_reported_return_fee_poisha,
                rrr.courier_reported_other_fee_poisha::text AS courier_reported_other_fee_poisha,
                rrr.courier_reported_adjustment_poisha::text AS courier_reported_adjustment_poisha,
                rrr.courier_reported_net_settlement_poisha::text AS courier_reported_net_settlement_poisha,
                rrr.signed_variance_poisha::text AS signed_variance_poisha,
                rrr.classification,
                rrr.reason_code,
                rrr.explanation,
                rrr.missing_input_reasons,
                rrr.provenance_notes,
                rrr.rule_provider_id,
                rrr.rule_version,
                rrr.rule_code,
                rrr.is_synthetic_test,
                dc.id AS discrepancy_case_id,
                dc.review_status AS discrepancy_review_status,
                dc.reason_category AS discrepancy_reason_category
           FROM public.reconciliation_result_rows AS rrr
           LEFT JOIN public.discrepancy_cases AS dc
             ON dc.organization_id = rrr.organization_id
            AND dc.reconciliation_run_id = rrr.reconciliation_run_id
            AND dc.reconciliation_result_row_id = rrr.id
          WHERE ${rowWhereSql}
          ORDER BY ${sortColumn} ${sortDir === "asc" ? "ASC" : "DESC"} NULLS LAST, rrr.source_row_number ASC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        dataParams,
      );

      return {
        syntheticTestNotice: SYNTHETIC_RECONCILIATION_TEST_NOTICE,
        varianceInterpretationNotice: VARIANCE_INTERPRETATION_NOTICE,
        paymentDisclaimerNotice: PAYMENT_DISCLAIMER_NOTICE,
        reviewNonFinancialNotice: REVIEW_NON_FINANCIAL_NOTICE,
        run: mapRunSummaryRecord(runRes.rows[0]!, identity),
        rows: rowsRes.rows.map(mapSavedResultRowRecord),
        pagination: buildPaginationMeta(pagination, totalRows),
      };
    },
  );
}
