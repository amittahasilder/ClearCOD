import "server-only";

import type { PoolClient } from "pg";

import { isValidUuid } from "@/lib/organizations/validation";
import {
  DISCREPANCY_CLASSIFICATIONS,
  DISCREPANCY_REASON_CATEGORIES,
  DISCREPANCY_REVIEW_ACTIONS,
  DISCREPANCY_REVIEW_STATUSES,
  isValidDiscrepancyReasonCategory,
  isValidDiscrepancyReviewAction,
  isValidDiscrepancyReviewStatus,
  type DiscrepancyClassification,
  type DiscrepancyReasonCategory,
  type DiscrepancyReviewAction,
  type DiscrepancyReviewStatus,
} from "@/lib/reconciliation/engine/discrepancy-classifier";
import type {
  DiscrepancyCaseDetailDto,
  DiscrepancyCaseSummaryDto,
  DiscrepancyReviewEventDto,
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
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";
import {
  PAYMENT_DISCLAIMER_NOTICE,
  REVIEW_NON_FINANCIAL_NOTICE,
  SYNTHETIC_RECONCILIATION_TEST_NOTICE,
  VARIANCE_INTERPRETATION_NOTICE,
} from "@/server/services/reconciliation-preview";
import {
  formatDbNullablePoisha,
  mapSavedResultRowRecord,
  type DbSavedResultRowRecord,
} from "@/server/services/reconciliation-runs";

const READ_DISCREPANCIES_RATE_LIMIT = 120;
const READ_DISCREPANCIES_WINDOW_MS = 60_000;
const REVIEW_DISCREPANCY_RATE_LIMIT = 40;
const REVIEW_DISCREPANCY_WINDOW_MS = 60_000;

const ALLOWED_REVIEW_BODY_KEYS = new Set([
  "action",
  "rowVersion",
  "reasonCategory",
  "note",
]);

const ALLOWED_CLASSIFICATION_SET = new Set<string>(DISCREPANCY_CLASSIFICATIONS);

const DISCREPANCY_SORT_COLUMNS: Readonly<Record<string, string>> = {
  createdAt: "dc.created_at",
  updatedAt: "dc.updated_at",
  consignmentRef: "dc.consignment_ref",
  signedVariancePoisha: "dc.signed_variance_poisha",
  reviewStatus: "dc.review_status",
  classification: "dc.classification",
};

export type DiscrepancyServiceErrorCode =
  | "DISCREPANCY_CASE_NOT_FOUND"
  | "DISCREPANCY_CASE_SUPERSEDED"
  | "STALE_ROW_VERSION"
  | "INVALID_REVIEW_TRANSITION"
  | "DISCREPANCY_REVIEW_FORBIDDEN"
  | "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION"
  | "SYNTHETIC_IMPORT_NOT_ENABLED"
  | "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT"
  | "CONCURRENT_MODIFICATION"
  | "LOCK_TIMEOUT";

export class DiscrepancyServiceError extends Error {
  readonly code: DiscrepancyServiceErrorCode;
  readonly statusCode: number;

  constructor(
    code: DiscrepancyServiceErrorCode,
    statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "DiscrepancyServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function sanitizeReviewNote(raw: string): string {
  // Strip ASCII control characters except \n and \t and collapse excessive whitespace
  return raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "").trim();
}

interface ParsedReviewActionBody {
  readonly action: DiscrepancyReviewAction;
  readonly rowVersion: number;
  readonly reasonCategory: DiscrepancyReasonCategory | null;
  readonly note: string | null;
}

function validateDiscrepancyReviewBody(rawBody: unknown): ParsedReviewActionBody {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_REVIEW_BODY_KEYS.has(key)) {
      throw new ApiValidationError(
        `Unexpected or untrusted field "${key}" is not permitted. Discrepancy review cannot modify financial amounts, receipts, or shipment state.`,
        {
          [key]: "Only action, rowVersion, reasonCategory, and note are accepted.",
        },
      );
    }
  }

  const fieldErrors: Record<string, string> = {};

  const actionRaw =
    typeof body.action === "string" ? body.action.trim().toUpperCase() : "";
  if (!isValidDiscrepancyReviewAction(actionRaw)) {
    fieldErrors.action = `action must be one of: ${DISCREPANCY_REVIEW_ACTIONS.join(", ")}.`;
  }

  let rowVersion = 0;
  if (
    typeof body.rowVersion !== "number" ||
    !Number.isSafeInteger(body.rowVersion) ||
    body.rowVersion < 1
  ) {
    fieldErrors.rowVersion = "rowVersion must be a positive integer (>= 1).";
  } else {
    rowVersion = body.rowVersion;
  }

  let reasonCategory: DiscrepancyReasonCategory | null = null;
  if (body.reasonCategory !== undefined && body.reasonCategory !== null) {
    if (typeof body.reasonCategory !== "string") {
      fieldErrors.reasonCategory = "reasonCategory must be a string.";
    } else {
      const catNorm = body.reasonCategory.trim().toUpperCase();
      if (catNorm.length > 0) {
        if (!isValidDiscrepancyReasonCategory(catNorm)) {
          fieldErrors.reasonCategory = `reasonCategory must be one of: ${DISCREPANCY_REASON_CATEGORIES.join(", ")}.`;
        } else {
          reasonCategory = catNorm;
        }
      }
    }
  }

  let note: string | null = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") {
      fieldErrors.note = "note must be a string.";
    } else {
      const cleaned = sanitizeReviewNote(body.note);
      if (cleaned.length > 1000) {
        fieldErrors.note = "Review note must be 1000 characters or fewer.";
      } else if (cleaned.length > 0) {
        note = cleaned;
      }
    }
  }

  if (actionRaw === "UPDATE_CATEGORY" && !reasonCategory) {
    fieldErrors.reasonCategory =
      "A valid reasonCategory is required when action is UPDATE_CATEGORY.";
  }

  if (
    actionRaw === "ADD_NOTE" &&
    (!note || note.length < 3) &&
    !fieldErrors.note
  ) {
    fieldErrors.note =
      "A meaningful review note of at least 3 characters is required.";
  }

  if (
    (actionRaw === "MARK_REVIEWED" || actionRaw === "REOPEN") &&
    (!note || note.length < 5) &&
    !fieldErrors.note
  ) {
    fieldErrors.note =
      actionRaw === "MARK_REVIEWED"
        ? "A meaningful review completion note of at least 5 characters is required."
        : "A meaningful reopen reason of at least 5 characters is required.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError(
      "Invalid discrepancy review request payload.",
      fieldErrors,
      "REVIEW_VALIDATION_FAILED",
      400,
    );
  }

  return {
    action: actionRaw as DiscrepancyReviewAction,
    rowVersion,
    reasonCategory,
    note,
  };
}

function mapReviewGatewayError(error: unknown): never {
  if (
    error instanceof DiscrepancyServiceError ||
    error instanceof ApiValidationError
  ) {
    throw error;
  }

  const pgErr = error as { code?: string; message?: string };
  const msg = pgErr?.message ?? "";

  if (pgErr?.code === "42501" || msg.includes("DISCREPANCY_REVIEW_FORBIDDEN")) {
    throw new DiscrepancyServiceError(
      "DISCREPANCY_REVIEW_FORBIDDEN",
      403,
      "Active OWNER, ADMIN, or FINANCE membership is required to review discrepancies.",
    );
  }
  if (msg.includes("DISCREPANCY_CASE_NOT_FOUND")) {
    throw new DiscrepancyServiceError(
      "DISCREPANCY_CASE_NOT_FOUND",
      404,
      "Discrepancy case was not found in your active workspace.",
    );
  }
  if (
    msg.includes("DISCREPANCY_CASE_SUPERSEDED") ||
    msg.includes("DISCREPANCY_CASE_SUPERSEDED_IMMUTABLE")
  ) {
    throw new DiscrepancyServiceError(
      "DISCREPANCY_CASE_SUPERSEDED",
      409,
      "This discrepancy case belongs to a superseded reconciliation snapshot and can no longer be modified.",
    );
  }
  if (msg.includes("STALE_ROW_VERSION")) {
    throw new DiscrepancyServiceError(
      "STALE_ROW_VERSION",
      409,
      "This discrepancy case was updated concurrently by another user. Reload the latest version before submitting your review.",
    );
  }
  if (msg.includes("INVALID_REVIEW_TRANSITION")) {
    throw new DiscrepancyServiceError(
      "INVALID_REVIEW_TRANSITION",
      409,
      msg.split(": ").slice(1).join(": ") ||
        "Requested discrepancy status transition is not valid from its current state.",
    );
  }
  if (
    msg.includes("REVIEW_NOTE_REQUIRED") ||
    msg.includes("INVALID_REVIEW_NOTE") ||
    msg.includes("INVALID_REASON_CATEGORY") ||
    msg.includes("INVALID_REVIEW_ACTION")
  ) {
    throw new ApiValidationError(
      msg.split(": ").slice(1).join(": ") || "Invalid discrepancy review input.",
      undefined,
      "REVIEW_VALIDATION_FAILED",
      400,
    );
  }
  if (pgErr?.code === "40001" || pgErr?.code === "40P01") {
    throw new DiscrepancyServiceError(
      "CONCURRENT_MODIFICATION",
      409,
      "Concurrent update detected on discrepancy case. Please reload and retry.",
    );
  }
  if (pgErr?.code === "55P03") {
    throw new DiscrepancyServiceError(
      "LOCK_TIMEOUT",
      503,
      "Database lock timed out while updating discrepancy review. Please retry.",
    );
  }

  throw error;
}

interface DbDiscrepancySummaryRecord {
  id: string;
  reconciliation_run_id: string;
  reconciliation_run_number: number;
  reconciliation_run_status: "ACTIVE" | "SUPERSEDED";
  reconciliation_result_row_id: string;
  import_record_id: string;
  import_filename: string;
  import_source_row_id: string;
  courier_id: string;
  courier_code: string;
  courier_display_name: string;
  matched_shipment_id: string | null;
  business_event_key: string;
  consignment_ref: string;
  statement_ref: string;
  classification: DiscrepancyClassification;
  detected_reason_category: string;
  reason_category: string;
  expected_net_poisha: string | null;
  courier_reported_net_poisha: string | null;
  signed_variance_poisha: string | null;
  review_status: DiscrepancyReviewStatus;
  latest_note: string | null;
  is_superseded: boolean;
  superseded_at: Date | null;
  is_synthetic_test: boolean;
  eligible_for_real_settlement: boolean;
  row_version: number;
  reviewed_at: Date | null;
  reopened_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapDiscrepancySummaryRecord(
  r: DbDiscrepancySummaryRecord,
): DiscrepancyCaseSummaryDto {
  const expNet = formatDbNullablePoisha(
    r.expected_net_poisha,
    "expected_net_poisha",
  );
  const repNet = formatDbNullablePoisha(
    r.courier_reported_net_poisha,
    "courier_reported_net_poisha",
  );
  const variance = formatDbNullablePoisha(
    r.signed_variance_poisha,
    "signed_variance_poisha",
  );

  return {
    id: r.id,
    reconciliationRunId: r.reconciliation_run_id,
    reconciliationRunNumber: r.reconciliation_run_number,
    reconciliationRunStatus: r.reconciliation_run_status,
    reconciliationResultRowId: r.reconciliation_result_row_id,
    importRecordId: r.import_record_id,
    importFilename: r.import_filename,
    importSourceRowId: r.import_source_row_id,
    courier: {
      id: r.courier_id,
      code: r.courier_code,
      displayName: r.courier_display_name,
    },
    matchedShipmentId: r.matched_shipment_id,
    businessEventKey: r.business_event_key.trim(),
    consignmentRef: r.consignment_ref,
    statementRef: r.statement_ref,
    classification: r.classification,
    detectedReasonCategory: r.detected_reason_category,
    reasonCategory: r.reason_category,
    expectedNetPoisha: expNet.poisha,
    expectedNetBdt: expNet.bdt,
    courierReportedNetPoisha: repNet.poisha,
    courierReportedNetBdt: repNet.bdt,
    signedVariancePoisha: variance.poisha,
    signedVarianceBdt: variance.bdt,
    reviewStatus: r.review_status,
    latestNote: r.latest_note,
    isSuperseded: r.is_superseded,
    supersededAt: r.superseded_at ? r.superseded_at.toISOString() : null,
    isSyntheticTest: r.is_synthetic_test,
    eligibleForRealSettlement: r.eligible_for_real_settlement,
    rowVersion: r.row_version,
    reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
    reopenedAt: r.reopened_at ? r.reopened_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export interface DiscrepancyQueueStatusCounts {
  /** Counts over active (non-superseded) cases ONLY so superseded snapshots never double-count */
  readonly openCount: number;
  readonly inReviewCount: number;
  readonly reviewedCount: number;
  readonly totalActiveCount: number;
  readonly supersededCount: number;
}

export interface ListDiscrepancyCasesResult {
  readonly syntheticTestNotice: string;
  readonly varianceInterpretationNotice: string;
  readonly paymentDisclaimerNotice: string;
  readonly reviewNonFinancialNotice: string;
  readonly statusCounts: DiscrepancyQueueStatusCounts;
  readonly cases: readonly DiscrepancyCaseSummaryDto[];
  readonly pagination: PaginationMeta;
}

export async function listDiscrepancyCases(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<ListDiscrepancyCasesResult> {
  const pagination = parsePagination(searchParams);
  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(DISCREPANCY_SORT_COLUMNS),
    "createdAt",
    "desc",
  );
  const sortColumn = DISCREPANCY_SORT_COLUMNS[sortBy] ?? "dc.created_at";

  const statusRaw = (searchParams.get("reviewStatus") ?? searchParams.get("status") ?? "")
    .trim()
    .toUpperCase();
  let reviewStatusFilter: DiscrepancyReviewStatus | null = null;
  if (statusRaw && statusRaw !== "ALL") {
    if (!isValidDiscrepancyReviewStatus(statusRaw)) {
      throw new ApiValidationError("Invalid reviewStatus filter.", {
        reviewStatus: `Allowed values: ALL, ${DISCREPANCY_REVIEW_STATUSES.join(", ")}.`,
      });
    }
    reviewStatusFilter = statusRaw;
  }

  const clsRaw = (searchParams.get("classification") ?? "")
    .trim()
    .toUpperCase();
  let classificationFilter: DiscrepancyClassification | null = null;
  if (clsRaw && clsRaw !== "ALL") {
    if (!ALLOWED_CLASSIFICATION_SET.has(clsRaw)) {
      throw new ApiValidationError("Invalid discrepancy classification filter.", {
        classification: `Allowed values: ALL, ${DISCREPANCY_CLASSIFICATIONS.join(", ")}.`,
      });
    }
    classificationFilter = clsRaw as DiscrepancyClassification;
  }

  const catRaw = (searchParams.get("reasonCategory") ?? "")
    .trim()
    .toUpperCase();
  let reasonCategoryFilter: DiscrepancyReasonCategory | null = null;
  if (catRaw && catRaw !== "ALL") {
    if (!isValidDiscrepancyReasonCategory(catRaw)) {
      throw new ApiValidationError("Invalid reasonCategory filter.", {
        reasonCategory: `Allowed values: ALL, ${DISCREPANCY_REASON_CATEGORIES.join(", ")}.`,
      });
    }
    reasonCategoryFilter = catRaw;
  }

  const runIdRaw = (searchParams.get("reconciliationRunId") ?? "").trim();
  let reconciliationRunId: string | null = null;
  if (runIdRaw) {
    if (!isValidUuid(runIdRaw)) {
      throw new ApiValidationError("reconciliationRunId must be a valid UUID.", {
        reconciliationRunId: "Provide a valid reconciliationRunId UUID.",
      });
    }
    reconciliationRunId = runIdRaw;
  }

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

  const includeSupersededRaw = (searchParams.get("includeSuperseded") ?? "")
    .trim()
    .toLowerCase();
  const includeSuperseded =
    includeSupersededRaw === "true" || includeSupersededRaw === "1";

  const searchRaw = (searchParams.get("search") ?? "").trim().slice(0, 100);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "discrepancies:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:discrepancies",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_DISCREPANCIES_RATE_LIMIT,
        windowMs: READ_DISCREPANCIES_WINDOW_MS,
      });

      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );
      if (!syntheticPolicy.allowed) {
        throw new DiscrepancyServiceError(
          syntheticPolicy.code,
          syntheticPolicy.statusCode,
          syntheticPolicy.message,
        );
      }

      const conditions: string[] = ["dc.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (!includeSuperseded && !reconciliationRunId) {
        conditions.push("dc.is_superseded = false");
      }
      if (reviewStatusFilter) {
        params.push(reviewStatusFilter);
        conditions.push(`dc.review_status = $${params.length}`);
      }
      if (classificationFilter) {
        params.push(classificationFilter);
        conditions.push(`dc.classification = $${params.length}`);
      }
      if (reasonCategoryFilter) {
        params.push(reasonCategoryFilter);
        conditions.push(`dc.reason_category = $${params.length}`);
      }
      if (reconciliationRunId) {
        params.push(reconciliationRunId);
        conditions.push(`dc.reconciliation_run_id = $${params.length}`);
      }
      if (importId) {
        params.push(importId);
        conditions.push(`dc.import_record_id = $${params.length}`);
      }
      if (searchRaw) {
        params.push(`%${escapeSqlLikePattern(searchRaw.toLowerCase())}%`);
        const idx = params.length;
        conditions.push(
          `(lower(dc.consignment_ref) LIKE $${idx} ESCAPE '\\' OR lower(dc.statement_ref) LIKE $${idx} ESCAPE '\\' OR lower(COALESCE(dc.latest_note, '')) LIKE $${idx} ESCAPE '\\')`,
        );
      }

      const whereSql = conditions.join(" AND ");

      const countsRes = await client.query<{
        open_count: string;
        in_review_count: string;
        reviewed_count: string;
        active_total: string;
        superseded_count: string;
      }>(
        `SELECT
           count(*) FILTER (WHERE dc.is_superseded = false AND dc.review_status = 'OPEN')::text AS open_count,
           count(*) FILTER (WHERE dc.is_superseded = false AND dc.review_status = 'IN_REVIEW')::text AS in_review_count,
           count(*) FILTER (WHERE dc.is_superseded = false AND dc.review_status = 'REVIEWED')::text AS reviewed_count,
           count(*) FILTER (WHERE dc.is_superseded = false)::text AS active_total,
           count(*) FILTER (WHERE dc.is_superseded = true)::text AS superseded_count
         FROM public.discrepancy_cases AS dc
        WHERE dc.organization_id = $1`,
        [organization.id],
      );

      const countRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
           FROM public.discrepancy_cases AS dc
          WHERE ${whereSql}`,
        params,
      );
      const total = Number(countRes.rows[0]?.cnt ?? "0");

      const dataParams = [...params, pagination.limit, pagination.offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;

      const listRes = await client.query<DbDiscrepancySummaryRecord>(
        `SELECT dc.id,
                dc.reconciliation_run_id,
                rr.run_number AS reconciliation_run_number,
                rr.status AS reconciliation_run_status,
                dc.reconciliation_result_row_id,
                dc.import_record_id,
                ir.original_filename AS import_filename,
                dc.import_source_row_id,
                dc.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                dc.matched_shipment_id,
                dc.business_event_key,
                dc.consignment_ref,
                dc.statement_ref,
                dc.classification,
                dc.detected_reason_category,
                dc.reason_category,
                dc.expected_net_poisha::text AS expected_net_poisha,
                dc.courier_reported_net_poisha::text AS courier_reported_net_poisha,
                dc.signed_variance_poisha::text AS signed_variance_poisha,
                dc.review_status,
                dc.latest_note,
                dc.is_superseded,
                dc.superseded_at,
                dc.is_synthetic_test,
                dc.eligible_for_real_settlement,
                dc.row_version,
                dc.reviewed_at,
                dc.reopened_at,
                dc.created_at,
                dc.updated_at
           FROM public.discrepancy_cases AS dc
           JOIN public.reconciliation_runs AS rr
             ON rr.organization_id = dc.organization_id
            AND rr.id = dc.reconciliation_run_id
           JOIN public.import_records AS ir
             ON ir.organization_id = dc.organization_id
            AND ir.id = dc.import_record_id
           JOIN public.couriers AS c
             ON c.organization_id = dc.organization_id
            AND c.id = dc.courier_id
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDir === "asc" ? "ASC" : "DESC"} NULLS LAST, dc.created_at DESC, dc.id DESC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        dataParams,
      );

      const sc = countsRes.rows[0]!;

      return {
        syntheticTestNotice: SYNTHETIC_RECONCILIATION_TEST_NOTICE,
        varianceInterpretationNotice: VARIANCE_INTERPRETATION_NOTICE,
        paymentDisclaimerNotice: PAYMENT_DISCLAIMER_NOTICE,
        reviewNonFinancialNotice: REVIEW_NON_FINANCIAL_NOTICE,
        statusCounts: {
          openCount: Number(sc.open_count),
          inReviewCount: Number(sc.in_review_count),
          reviewedCount: Number(sc.reviewed_count),
          totalActiveCount: Number(sc.active_total),
          supersededCount: Number(sc.superseded_count),
        },
        cases: listRes.rows.map(mapDiscrepancySummaryRecord),
        pagination: buildPaginationMeta(pagination, total),
      };
    },
  );
}

async function fetchCaseDetailInTransaction(
  client: PoolClient,
  organizationId: string,
  caseId: string,
  currentIdentity: {
    readonly domainUserId: string;
    readonly fullName: string | null;
    readonly email: string;
  },
): Promise<DiscrepancyCaseDetailDto> {
  const caseRes = await client.query<
    DbDiscrepancySummaryRecord & {
      run_fingerprint: string;
      run_adapter_id: string;
      run_adapter_version: string;
      run_rule_provider_id: string;
      run_rule_version: string;
      run_created_at: Date;
    }
  >(
    `SELECT dc.id,
            dc.reconciliation_run_id,
            rr.run_number AS reconciliation_run_number,
            rr.status AS reconciliation_run_status,
            dc.reconciliation_result_row_id,
            dc.import_record_id,
            ir.original_filename AS import_filename,
            dc.import_source_row_id,
            dc.courier_id,
            c.code AS courier_code,
            c.display_name AS courier_display_name,
            dc.matched_shipment_id,
            dc.business_event_key,
            dc.consignment_ref,
            dc.statement_ref,
            dc.classification,
            dc.detected_reason_category,
            dc.reason_category,
            dc.expected_net_poisha::text AS expected_net_poisha,
            dc.courier_reported_net_poisha::text AS courier_reported_net_poisha,
            dc.signed_variance_poisha::text AS signed_variance_poisha,
            dc.review_status,
            dc.latest_note,
            dc.is_superseded,
            dc.superseded_at,
            dc.is_synthetic_test,
            dc.eligible_for_real_settlement,
            dc.row_version,
            dc.reviewed_at,
            dc.reopened_at,
            dc.created_at,
            dc.updated_at,
            rr.input_fingerprint AS run_fingerprint,
            rr.adapter_id AS run_adapter_id,
            rr.adapter_version AS run_adapter_version,
            rr.rule_provider_id AS run_rule_provider_id,
            rr.rule_version AS run_rule_version,
            rr.created_at AS run_created_at
       FROM public.discrepancy_cases AS dc
       JOIN public.reconciliation_runs AS rr
         ON rr.organization_id = dc.organization_id
        AND rr.id = dc.reconciliation_run_id
       JOIN public.import_records AS ir
         ON ir.organization_id = dc.organization_id
        AND ir.id = dc.import_record_id
       JOIN public.couriers AS c
         ON c.organization_id = dc.organization_id
        AND c.id = dc.courier_id
      WHERE dc.organization_id = $1
        AND dc.id = $2`,
    [organizationId, caseId],
  );

  if (caseRes.rows.length === 0) {
    throw new DiscrepancyServiceError(
      "DISCREPANCY_CASE_NOT_FOUND",
      404,
      "Discrepancy case was not found in your active workspace.",
    );
  }

  const caseRow = caseRes.rows[0]!;
  const summary = mapDiscrepancySummaryRecord(caseRow);

  const evidenceRes = await client.query<DbSavedResultRowRecord>(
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
            $3::uuid AS discrepancy_case_id,
            $4::text AS discrepancy_review_status,
            $5::text AS discrepancy_reason_category
       FROM public.reconciliation_result_rows AS rrr
      WHERE rrr.organization_id = $1
        AND rrr.id = $2`,
    [
      organizationId,
      caseRow.reconciliation_result_row_id,
      caseRow.id,
      caseRow.review_status,
      caseRow.reason_category,
    ],
  );

  const eventsRes = await client.query<{
    id: string;
    event_type: DiscrepancyReviewEventDto["eventType"];
    from_status: "OPEN" | "IN_REVIEW" | "REVIEWED" | null;
    to_status: "OPEN" | "IN_REVIEW" | "REVIEWED";
    from_reason_category: string | null;
    to_reason_category: string;
    note: string | null;
    case_row_version: number;
    actor_user_id: string;
    actor_role: string | null;
    created_at: Date;
  }>(
    `SELECT dre.id,
            dre.event_type,
            dre.from_status,
            dre.to_status,
            dre.from_reason_category,
            dre.to_reason_category,
            dre.note,
            dre.case_row_version,
            dre.actor_user_id,
            om.role AS actor_role,
            dre.created_at
       FROM public.discrepancy_review_events AS dre
       LEFT JOIN public.organization_memberships AS om
         ON om.organization_id = dre.organization_id
        AND om.user_id = dre.actor_user_id
      WHERE dre.organization_id = $1
        AND dre.discrepancy_case_id = $2
      ORDER BY dre.created_at ASC, dre.case_row_version ASC, dre.id ASC`,
    [organizationId, caseRow.id],
  );

  const reviewEvents: DiscrepancyReviewEventDto[] = eventsRes.rows.map((ev) => {
    const isSelf = ev.actor_user_id === currentIdentity.domainUserId;
    return {
      id: ev.id,
      eventType: ev.event_type,
      fromStatus: ev.from_status,
      toStatus: ev.to_status,
      fromReasonCategory: ev.from_reason_category,
      toReasonCategory: ev.to_reason_category,
      note: ev.note,
      caseRowVersion: ev.case_row_version,
      actor: {
        userId: ev.actor_user_id,
        fullName: isSelf
          ? currentIdentity.fullName
          : ev.actor_role
            ? `${ev.actor_role} Member`
            : null,
        email: isSelf ? currentIdentity.email : null,
      },
      createdAt: ev.created_at.toISOString(),
    };
  });

  return {
    ...summary,
    syntheticTestNotice: SYNTHETIC_RECONCILIATION_TEST_NOTICE,
    varianceInterpretationNotice: VARIANCE_INTERPRETATION_NOTICE,
    paymentDisclaimerNotice: PAYMENT_DISCLAIMER_NOTICE,
    reviewNonFinancialNotice: REVIEW_NON_FINANCIAL_NOTICE,
    calculationEvidence: mapSavedResultRowRecord(evidenceRes.rows[0]!),
    runProvenance: {
      id: caseRow.reconciliation_run_id,
      runNumber: caseRow.reconciliation_run_number,
      status: caseRow.reconciliation_run_status,
      inputFingerprint: caseRow.run_fingerprint.trim(),
      adapterId: caseRow.run_adapter_id,
      adapterVersion: caseRow.run_adapter_version,
      ruleProviderId: caseRow.run_rule_provider_id,
      ruleVersion: caseRow.run_rule_version,
      createdAt: caseRow.run_created_at.toISOString(),
    },
    reviewEvents,
  };
}

export async function getDiscrepancyCaseDetail(
  requestHeaders: Headers,
  caseId: string,
): Promise<DiscrepancyCaseDetailDto> {
  const trimmedCaseId = caseId.trim();
  if (!isValidUuid(trimmedCaseId)) {
    throw new ApiValidationError("Discrepancy case id must be a valid UUID.", {
      id: "Provide a valid discrepancy case UUID.",
    });
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "discrepancies:read" },
    async ({ client, organization, session, identity }) => {
      await checkApiRateLimit({
        scope: "api:read:discrepancy-detail",
        key: `${session.authUserId}:${organization.id}`,
        limit: READ_DISCREPANCIES_RATE_LIMIT,
        windowMs: READ_DISCREPANCIES_WINDOW_MS,
      });

      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );
      if (!syntheticPolicy.allowed) {
        throw new DiscrepancyServiceError(
          syntheticPolicy.code,
          syntheticPolicy.statusCode,
          syntheticPolicy.message,
        );
      }

      return fetchCaseDetailInTransaction(
        client,
        organization.id,
        trimmedCaseId,
        identity,
      );
    },
  );
}

export interface TransitionDiscrepancyCaseResult {
  readonly discrepancy: DiscrepancyCaseDetailDto;
  readonly reviewEventId: string;
  readonly auditLogId: string;
}

export async function transitionDiscrepancyCase(
  requestHeaders: Headers,
  caseId: string,
  rawBody: unknown,
  requestId: string,
): Promise<TransitionDiscrepancyCaseResult> {
  const trimmedCaseId = caseId.trim();
  if (!isValidUuid(trimmedCaseId)) {
    throw new ApiValidationError("Discrepancy case id must be a valid UUID.", {
      id: "Provide a valid discrepancy case UUID.",
    });
  }

  const parsed = validateDiscrepancyReviewBody(rawBody);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "discrepancies:review" },
    async ({ client, organization, session, identity }) => {
      await checkApiRateLimit({
        scope: "api:write:discrepancy-review",
        key: `${session.authUserId}:${organization.id}`,
        limit: REVIEW_DISCREPANCY_RATE_LIMIT,
        windowMs: REVIEW_DISCREPANCY_WINDOW_MS,
      });

      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );
      if (!syntheticPolicy.allowed) {
        throw new DiscrepancyServiceError(
          syntheticPolicy.code,
          syntheticPolicy.statusCode,
          syntheticPolicy.message,
        );
      }

      try {
        const gwRes = await client.query<{
          discrepancy_case_id: string;
          review_event_id: string;
          audit_log_id: string;
        }>(
          `SELECT discrepancy_case_id, review_event_id, audit_log_id
             FROM public.app_transition_discrepancy_case(
               $1::text,
               $2::uuid,
               $3::uuid,
               $4::integer,
               $5::text,
               $6::text,
               $7::text,
               $8::text
             )`,
          [
            session.authUserId,
            organization.id,
            trimmedCaseId,
            parsed.rowVersion,
            parsed.action,
            parsed.reasonCategory,
            parsed.note,
            requestId,
          ],
        );

        const gwRow = gwRes.rows[0]!;
        const discrepancy = await fetchCaseDetailInTransaction(
          client,
          organization.id,
          trimmedCaseId,
          identity,
        );

        return {
          discrepancy,
          reviewEventId: gwRow.review_event_id,
          auditLogId: gwRow.audit_log_id,
        };
      } catch (error: unknown) {
        mapReviewGatewayError(error);
      }
    },
  );
}
