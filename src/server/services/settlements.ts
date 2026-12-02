import "server-only";

import type { PoolClient } from "pg";

import { isValidUuid } from "@/lib/organizations/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import { ApiValidationError } from "@/server/api/validation";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
  parseExactBigIntPoishaString,
} from "@/server/db/poisha";
import type { SettlementProvenanceClass } from "@/server/services/business-reads";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const ZERO = BigInt(0);
const CREATE_RATE_LIMIT = 20;
const CREATE_RATE_WINDOW_MS = 60_000;
const DETAIL_RATE_LIMIT = 180;
const DETAIL_RATE_WINDOW_MS = 60_000;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

const ALLOWED_CREATE_BODY_KEYS = new Set(["snapshotId", "idempotencyKey"]);

export const SYNTHETIC_SETTLEMENT_NOTICE =
  "SYNTHETIC TEST SETTLEMENT ONLY — Derived from an immutable synthetic reconciliation snapshot (SYNTHETIC_TEST_V1 / SYNTHETIC_FEE_RULES_V1). Permanently isolated from real financial summaries and unavailable for receipt allocation or payment confirmation in Step 10A.";

export const LEGACY_SETTLEMENT_NOTICE =
  "UNCLASSIFIED LEGACY RECORD — Pre-existing historical record retained for backward compatibility; not relabeled as verified real financial data.";

export type SettlementServiceErrorCode =
  | "SETTLEMENT_NOT_FOUND"
  | "SNAPSHOT_NOT_FOUND"
  | "SNAPSHOT_SUPERSEDED"
  | "SNAPSHOT_STALE"
  | "SNAPSHOT_INCOMPLETE"
  | "SNAPSHOT_CURRENCY_UNSUPPORTED"
  | "SNAPSHOT_INTEGRITY_VIOLATION"
  | "SYNTHETIC_SNAPSHOT_REQUIRED"
  | "UNSUPPORTED_STATEMENT_GROUPING"
  | "SETTLEMENT_ALREADY_EXISTS_FOR_SNAPSHOT"
  | "DUPLICATE_SOURCE_EVENT"
  | "DUPLICATE_STATEMENT_REFERENCE"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "SETTLEMENT_WRITE_FORBIDDEN"
  | "SETTLEMENT_AMOUNT_OVERFLOW"
  | "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION"
  | "SYNTHETIC_IMPORT_NOT_ENABLED"
  | "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT"
  | "CONCURRENT_MODIFICATION"
  | "LOCK_TIMEOUT";

export class SettlementServiceError extends Error {
  readonly code: SettlementServiceErrorCode;
  readonly statusCode: number;

  constructor(
    code: SettlementServiceErrorCode,
    statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "SettlementServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface CreateSyntheticSettlementReceiptDto {
  readonly settlementBatchId: string;
  readonly snapshotId: string;
  readonly itemCount: number;
  readonly expectedSettlementPoisha: string;
  readonly expectedSettlementBdt: string;
  readonly courierReportedSettlementPoisha: string;
  readonly courierReportedSettlementBdt: string;
  readonly signedVariancePoisha: string;
  readonly signedVarianceBdt: string;
  readonly provenanceClass: "SYNTHETIC_TEST";
  readonly isSyntheticTest: true;
  readonly eligibleForRealSettlement: false;
  readonly auditLogId: string;
  readonly createdAt: string;
  readonly idempotentReplay: boolean;
  readonly syntheticTestNotice: string;
}

export interface SettlementItemDetailDto {
  readonly id: string;
  readonly shipmentId: string;
  readonly consignmentId: string;
  readonly shipmentStatus: string;
  readonly provenanceClass: SettlementProvenanceClass;
  readonly businessEventKey: string | null;
  readonly reconciliationResultRowId: string | null;
  readonly importSourceRowId: string | null;
  readonly sourceRowNumber: number | null;
  readonly classification: string | null;
  readonly expectedCodPoisha: string;
  readonly expectedCodBdt: string;
  readonly expectedDeliveryChargePoisha: string;
  readonly expectedDeliveryChargeBdt: string;
  readonly expectedReturnChargePoisha: string;
  readonly expectedReturnChargeBdt: string;
  readonly expectedOtherChargePoisha: string;
  readonly expectedOtherChargeBdt: string;
  readonly expectedAdjustmentPoisha: string;
  readonly expectedAdjustmentBdt: string;
  readonly expectedNetPoisha: string;
  readonly expectedNetBdt: string;
  readonly courierReportedNetPoisha: string | null;
  readonly courierReportedNetBdt: string | null;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly createdAt: string;
}

export interface SettlementAllocationSummaryDto {
  readonly id: string;
  readonly receiptId: string;
  readonly receiptReference: string;
  readonly receivedDate: string;
  readonly paymentChannel: string;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly status: string;
  readonly createdAt: string;
}

export interface SettlementAuditEntryDto {
  readonly id: string;
  readonly action: string;
  readonly actorUserId: string | null;
  readonly requestId: string | null;
  readonly createdAt: string;
}

export interface SettlementBatchDetailDto {
  readonly id: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly importRecordId: string | null;
  readonly importFileName: string | null;
  readonly sourceReconciliationRunId: string | null;
  readonly sourceReconciliationRunNumber: number | null;
  readonly sourceReconciliationRunStatus: string | null;
  readonly sourceRuleProviderId: string | null;
  readonly sourceRuleVersion: string | null;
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
  readonly provenanceNotice: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly items: readonly SettlementItemDetailDto[];
  readonly allocations: readonly SettlementAllocationSummaryDto[];
  readonly auditLogs: readonly SettlementAuditEntryDto[];
}

export interface SettlementProvenanceBucketSummary {
  readonly batchCount: number;
  readonly itemCount: number;
  readonly expectedSettlementPoisha: string | null;
  readonly expectedSettlementBdt: string | null;
  readonly courierReportedSettlementPoisha: string | null;
  readonly courierReportedSettlementBdt: string | null;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly allocatedReceiptsPoisha: string;
  readonly allocatedReceiptsBdt: string;
  readonly awaitingConfirmationPoisha: string | null;
  readonly awaitingConfirmationBdt: string | null;
}

export interface EligibleSnapshotOptionDto {
  readonly id: string;
  readonly runNumber: number;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly importRecordId: string;
  readonly statementRef: string;
  readonly settlementDate: string;
  readonly totalSourceRows: number;
  readonly expectedNetPoisha: string;
  readonly expectedNetBdt: string;
  readonly reportedNetPoisha: string;
  readonly reportedNetBdt: string;
  readonly signedVariancePoisha: string;
  readonly signedVarianceBdt: string;
  readonly createdAt: string;
}

export interface SettlementsWorkspaceOverviewDto {
  readonly syntheticSummary: SettlementProvenanceBucketSummary;
  readonly legacySummary: SettlementProvenanceBucketSummary;
  readonly couriers: ReadonlyArray<{
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
  }>;
  readonly eligibleSnapshots: readonly EligibleSnapshotOptionDto[];
}

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function serializeNullableExactPoisha(
  value: bigint | null,
): { readonly poisha: string | null; readonly bdt: string | null } {
  if (value === null) return { poisha: null, bdt: null };
  return {
    poisha: value.toString(),
    bdt: formatExactBigIntPoishaToDecimal(value),
  };
}

interface ParsedCreateSettlementBody {
  readonly snapshotId: string;
  readonly idempotencyKey: string;
}

export function validateCreateSettlementBody(
  rawBody: unknown,
  headerIdempotencyKey?: string | null,
): ParsedCreateSettlementBody {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_CREATE_BODY_KEYS.has(key)) {
      throw new ApiValidationError(
        `Unexpected or untrusted field "${key}" is not permitted. Only snapshotId and idempotencyKey are accepted; all settlement items, amounts, and actor identities are derived exclusively on the server.`,
        {
          [key]:
            "Client-supplied settlement items, amounts, totals, provenance flags, or identity fields are strictly rejected.",
        },
      );
    }
  }

  const fieldErrors: Record<string, string> = {};

  const snapshotId =
    typeof body.snapshotId === "string" ? body.snapshotId.trim() : "";
  if (!isValidUuid(snapshotId)) {
    fieldErrors.snapshotId = "snapshotId must be a valid UUID.";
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
      "Invalid create settlement request payload.",
      fieldErrors,
    );
  }

  return {
    snapshotId,
    idempotencyKey: resolvedKey,
  };
}

function mapSettlementGatewayError(error: unknown): never {
  if (
    error instanceof SettlementServiceError ||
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

  if (
    pgErr?.code === "42501" ||
    msg.includes("SETTLEMENT_WRITE_FORBIDDEN") ||
    msg.includes("TENANT_CONTEXT_MISMATCH")
  ) {
    throw new SettlementServiceError(
      "SETTLEMENT_WRITE_FORBIDDEN",
      403,
      "Active OWNER, ADMIN, or FINANCE membership is required to create synthetic settlements.",
    );
  }
  if (
    msg.includes("IDEMPOTENCY_KEY_CONFLICT") ||
    pgErr?.constraint === "settlement_batches_org_idemp_uidx"
  ) {
    throw new SettlementServiceError(
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
      "This idempotency key was already used for a different settlement request or user.",
    );
  }
  if (msg.includes("SNAPSHOT_NOT_FOUND")) {
    throw new SettlementServiceError(
      "SNAPSHOT_NOT_FOUND",
      404,
      "Reconciliation snapshot was not found in your active workspace.",
    );
  }
  if (msg.includes("SNAPSHOT_SUPERSEDED")) {
    throw new SettlementServiceError(
      "SNAPSHOT_SUPERSEDED",
      409,
      "Superseded reconciliation snapshots cannot be settled. Select the active snapshot instead.",
    );
  }
  if (msg.includes("SNAPSHOT_STALE")) {
    throw new SettlementServiceError(
      "SNAPSHOT_STALE",
      409,
      "Underlying courier, shipment, order, or import records changed since this snapshot was saved. Save a fresh reconciliation snapshot first.",
    );
  }
  if (msg.includes("SNAPSHOT_INCOMPLETE")) {
    throw new SettlementServiceError(
      "SNAPSHOT_INCOMPLETE",
      422,
      "Only complete reconciliation snapshots with all rows matched and calculated (and zero duplicates) can create a settlement.",
    );
  }
  if (msg.includes("SNAPSHOT_CURRENCY_UNSUPPORTED")) {
    throw new SettlementServiceError(
      "SNAPSHOT_CURRENCY_UNSUPPORTED",
      422,
      "Only BDT reconciliation snapshots are supported.",
    );
  }
  if (msg.includes("SYNTHETIC_SNAPSHOT_REQUIRED")) {
    throw new SettlementServiceError(
      "SYNTHETIC_SNAPSHOT_REQUIRED",
      422,
      "Only synthetic test reconciliation snapshots are permitted in Step 10A.",
    );
  }
  if (msg.includes("UNSUPPORTED_STATEMENT_GROUPING")) {
    throw new SettlementServiceError(
      "UNSUPPORTED_STATEMENT_GROUPING",
      422,
      "A settlement requires a single consistent courier statement reference and settlement date.",
    );
  }
  if (msg.includes("SNAPSHOT_INTEGRITY_VIOLATION")) {
    throw new SettlementServiceError(
      "SNAPSHOT_INTEGRITY_VIOLATION",
      422,
      "Snapshot rows failed exact BIGINT arithmetic integrity verification.",
    );
  }
  if (
    msg.includes("SETTLEMENT_ALREADY_EXISTS_FOR_SNAPSHOT") ||
    pgErr?.constraint === "settlement_batches_org_source_run_uidx"
  ) {
    throw new SettlementServiceError(
      "SETTLEMENT_ALREADY_EXISTS_FOR_SNAPSHOT",
      409,
      "A synthetic settlement batch has already been created from this reconciliation snapshot.",
    );
  }
  if (
    msg.includes("DUPLICATE_SOURCE_EVENT") ||
    pgErr?.constraint === "settlement_items_org_courier_event_uidx"
  ) {
    throw new SettlementServiceError(
      "DUPLICATE_SOURCE_EVENT",
      409,
      "One or more canonical business events in this snapshot have already been posted to another settlement batch.",
    );
  }
  if (
    msg.includes("DUPLICATE_STATEMENT_REFERENCE") ||
    pgErr?.constraint === "settlement_batches_org_courier_ref_uq"
  ) {
    throw new SettlementServiceError(
      "DUPLICATE_STATEMENT_REFERENCE",
      409,
      "A settlement batch with this courier statement reference already exists in this workspace.",
    );
  }
  if (msg.includes("SETTLEMENT_AMOUNT_OVERFLOW") || pgErr?.code === "22003") {
    throw new SettlementServiceError(
      "SETTLEMENT_AMOUNT_OVERFLOW",
      422,
      "Settlement totals exceed 64-bit BIGINT poisha bounds.",
    );
  }
  if (pgErr?.code === "40001" || pgErr?.code === "40P01") {
    throw new SettlementServiceError(
      "CONCURRENT_MODIFICATION",
      409,
      "A concurrent update conflicted with this settlement creation. Please retry.",
    );
  }
  if (pgErr?.code === "55P03") {
    throw new SettlementServiceError(
      "LOCK_TIMEOUT",
      503,
      "Database lock timed out while coordinating settlement creation. Please retry.",
    );
  }

  throw error;
}

export async function createSyntheticSettlementFromSnapshot(
  requestHeaders: Headers,
  rawBody: unknown,
  headerIdempotencyKey: string | null,
  requestId: string,
): Promise<CreateSyntheticSettlementReceiptDto> {
  const parsed = validateCreateSettlementBody(rawBody, headerIdempotencyKey);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "settlements:write" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:write:settlements",
        key: `${session.authUserId}:${organization.id}`,
        limit: CREATE_RATE_LIMIT,
        windowMs: CREATE_RATE_WINDOW_MS,
      });

      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );
      if (!syntheticPolicy.allowed) {
        throw new SettlementServiceError(
          syntheticPolicy.code,
          syntheticPolicy.statusCode,
          syntheticPolicy.message,
        );
      }

      try {
        const res = await client.query<{
          r_settlement_batch_id: string;
          r_item_count: number;
          r_expected_poisha: string;
          r_reported_poisha: string;
          r_variance_poisha: string;
          r_audit_log_id: string;
          r_created_at: Date;
          r_idempotent_replay: boolean;
        }>(
          `SELECT *
             FROM public.app_create_synthetic_settlement(
               $1::text,
               $2::uuid,
               $3::uuid,
               $4::text,
               $5::text
             )`,
          [
            session.authUserId,
            organization.id,
            parsed.snapshotId,
            parsed.idempotencyKey,
            requestId,
          ],
        );

        const row = res.rows[0]!;
        const expected = parseDbBigIntPoisha(
          row.r_expected_poisha,
          "r_expected_poisha",
        );
        const reported = parseDbBigIntPoisha(
          row.r_reported_poisha,
          "r_reported_poisha",
        );
        const variance = parseDbBigIntPoisha(
          row.r_variance_poisha,
          "r_variance_poisha",
        );

        return {
          settlementBatchId: row.r_settlement_batch_id,
          snapshotId: parsed.snapshotId,
          itemCount: row.r_item_count,
          expectedSettlementPoisha: expected.toString(),
          expectedSettlementBdt: formatExactBigIntPoishaToDecimal(expected),
          courierReportedSettlementPoisha: reported.toString(),
          courierReportedSettlementBdt:
            formatExactBigIntPoishaToDecimal(reported),
          signedVariancePoisha: variance.toString(),
          signedVarianceBdt: formatExactBigIntPoishaToDecimal(variance),
          provenanceClass: "SYNTHETIC_TEST",
          isSyntheticTest: true,
          eligibleForRealSettlement: false,
          auditLogId: row.r_audit_log_id,
          createdAt: toIsoString(row.r_created_at),
          idempotentReplay: row.r_idempotent_replay,
          syntheticTestNotice: SYNTHETIC_SETTLEMENT_NOTICE,
        };
      } catch (error: unknown) {
        mapSettlementGatewayError(error);
      }
    },
  );
}

export async function getSettlementBatchDetail(
  requestHeaders: Headers,
  settlementBatchId: string,
): Promise<SettlementBatchDetailDto> {
  const cleanId = settlementBatchId.trim();
  if (!isValidUuid(cleanId)) {
    throw new ApiValidationError("Settlement batch ID must be a valid UUID.");
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "settlements:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:settlement-detail",
        key: `${session.authUserId}:${organization.id}`,
        limit: DETAIL_RATE_LIMIT,
        windowMs: DETAIL_RATE_WINDOW_MS,
      });

      const batchRes = await client.query<{
        id: string;
        courier_id: string;
        courier_code: string;
        courier_display_name: string;
        import_record_id: string | null;
        import_file_name: string | null;
        source_reconciliation_run_id: string | null;
        source_run_number: number | null;
        source_run_status: string | null;
        source_rule_provider_id: string | null;
        source_rule_version: string | null;
        provenance_class: SettlementProvenanceClass;
        eligible_for_real_settlement: boolean;
        external_batch_ref: string;
        period_start: string;
        period_end: string;
        statement_date: string;
        currency_code: string;
        courier_reported_settlement_poisha: string;
        expected_settlement_poisha: string | null;
        signed_variance_poisha: string | null;
        status: string;
        notes: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT b.id,
                b.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                b.import_record_id,
                ir.original_filename AS import_file_name,
                b.source_reconciliation_run_id,
                rr.run_number AS source_run_number,
                rr.status AS source_run_status,
                rr.rule_provider_id AS source_rule_provider_id,
                rr.rule_version AS source_rule_version,
                b.provenance_class,
                b.eligible_for_real_settlement,
                b.external_batch_ref,
                b.period_start::text AS period_start,
                b.period_end::text AS period_end,
                b.statement_date::text AS statement_date,
                b.currency_code,
                b.courier_reported_settlement_poisha::text AS courier_reported_settlement_poisha,
                b.expected_settlement_poisha::text AS expected_settlement_poisha,
                b.signed_variance_poisha::text AS signed_variance_poisha,
                b.status,
                b.notes,
                b.created_at,
                b.updated_at
           FROM public.settlement_batches AS b
           JOIN public.couriers AS c
             ON c.organization_id = b.organization_id
            AND c.id = b.courier_id
           LEFT JOIN public.import_records AS ir
             ON ir.organization_id = b.organization_id
            AND ir.id = b.import_record_id
           LEFT JOIN public.reconciliation_runs AS rr
             ON rr.organization_id = b.organization_id
            AND rr.id = b.source_reconciliation_run_id
          WHERE b.organization_id = $1
            AND b.id = $2`,
        [organization.id, cleanId],
      );

      const batch = batchRes.rows[0];
      if (!batch) {
        throw new SettlementServiceError(
          "SETTLEMENT_NOT_FOUND",
          404,
          "Settlement batch was not found in your active workspace.",
        );
      }

      const [itemsRes, allocsRes, auditsRes] = await Promise.all([
        client.query<{
          id: string;
          shipment_id: string;
          consignment_id: string;
          shipment_status: string;
          provenance_class: SettlementProvenanceClass;
          business_event_key: string | null;
          reconciliation_result_row_id: string | null;
          import_source_row_id: string | null;
          source_row_number: number | null;
          classification: string | null;
          expected_cod_poisha: string;
          expected_delivery_charge_poisha: string;
          expected_return_charge_poisha: string;
          expected_other_charge_poisha: string;
          expected_adjustment_poisha: string;
          expected_net_poisha: string | null;
          courier_reported_net_poisha: string | null;
          signed_variance_poisha: string | null;
          created_at: Date | string;
        }>(
          `SELECT si.id,
                  si.shipment_id,
                  s.consignment_id,
                  s.status AS shipment_status,
                  si.provenance_class,
                  si.business_event_key,
                  si.reconciliation_result_row_id,
                  si.import_source_row_id,
                  rrr.source_row_number,
                  rrr.classification,
                  si.expected_cod_poisha::text AS expected_cod_poisha,
                  si.expected_delivery_charge_poisha::text AS expected_delivery_charge_poisha,
                  si.expected_return_charge_poisha::text AS expected_return_charge_poisha,
                  si.expected_other_charge_poisha::text AS expected_other_charge_poisha,
                  si.expected_adjustment_poisha::text AS expected_adjustment_poisha,
                  si.expected_net_poisha::text AS expected_net_poisha,
                  si.courier_reported_net_poisha::text AS courier_reported_net_poisha,
                  si.signed_variance_poisha::text AS signed_variance_poisha,
                  si.created_at
             FROM public.settlement_items AS si
             JOIN public.shipments AS s
               ON s.organization_id = si.organization_id
              AND s.id = si.shipment_id
             LEFT JOIN public.reconciliation_result_rows AS rrr
               ON rrr.organization_id = si.organization_id
              AND rrr.id = si.reconciliation_result_row_id
            WHERE si.organization_id = $1
              AND si.settlement_batch_id = $2
            ORDER BY COALESCE(rrr.source_row_number, 0) ASC, si.created_at ASC, si.id ASC`,
          [organization.id, cleanId],
        ),
        client.query<{
          id: string;
          receipt_id: string;
          receipt_reference: string;
          received_date: string;
          payment_channel: string;
          allocated_poisha: string;
          status: string;
          created_at: Date | string;
        }>(
          `SELECT ra.id,
                  ra.receipt_id,
                  r.reference AS receipt_reference,
                  r.received_date::text AS received_date,
                  r.payment_channel,
                  ra.allocated_poisha::text AS allocated_poisha,
                  ra.status,
                  ra.created_at
             FROM public.receipt_allocations AS ra
             JOIN public.receipts AS r
               ON r.organization_id = ra.organization_id
              AND r.id = ra.receipt_id
            WHERE ra.organization_id = $1
              AND ra.settlement_batch_id = $2
            ORDER BY ra.created_at DESC, ra.id DESC`,
          [organization.id, cleanId],
        ),
        client.query<{
          id: string;
          action: string;
          actor_user_id: string | null;
          request_id: string | null;
          created_at: Date | string;
        }>(
          `SELECT id, action, actor_user_id, request_id, created_at
             FROM public.audit_logs
            WHERE organization_id = $1
              AND (
                (entity_type = 'settlement_batch' AND entity_id = $2)
                OR (entity_type = 'receipt_allocation' AND after_state->>'settlementBatchId' = $2::text)
              )
            ORDER BY created_at DESC
            LIMIT 25`,
          [organization.id, cleanId],
        ),
      ]);

      let sumExpected = ZERO;
      const items: SettlementItemDetailDto[] = itemsRes.rows.map((r) => {
        const cod = parseDbBigIntPoisha(r.expected_cod_poisha, "expected_cod_poisha");
        const del = parseDbBigIntPoisha(
          r.expected_delivery_charge_poisha,
          "expected_delivery_charge_poisha",
        );
        const ret = parseDbBigIntPoisha(
          r.expected_return_charge_poisha,
          "expected_return_charge_poisha",
        );
        const oth = parseDbBigIntPoisha(
          r.expected_other_charge_poisha,
          "expected_other_charge_poisha",
        );
        const adj = parseDbBigIntPoisha(
          r.expected_adjustment_poisha,
          "expected_adjustment_poisha",
        );
        const expectedNet =
          r.expected_net_poisha !== null
            ? parseDbBigIntPoisha(r.expected_net_poisha, "expected_net_poisha")
            : cod - del - ret - oth + adj;
        sumExpected += expectedNet;

        const reportedNet =
          r.courier_reported_net_poisha !== null
            ? parseDbBigIntPoisha(
                r.courier_reported_net_poisha,
                "courier_reported_net_poisha",
              )
            : null;
        const variance =
          r.signed_variance_poisha !== null
            ? parseDbBigIntPoisha(
                r.signed_variance_poisha,
                "signed_variance_poisha",
              )
            : reportedNet !== null
              ? expectedNet - reportedNet
              : null;

        const repSer = serializeNullableExactPoisha(reportedNet);
        const varSer = serializeNullableExactPoisha(variance);

        return {
          id: r.id,
          shipmentId: r.shipment_id,
          consignmentId: r.consignment_id,
          shipmentStatus: r.shipment_status,
          provenanceClass: r.provenance_class,
          businessEventKey: r.business_event_key,
          reconciliationResultRowId: r.reconciliation_result_row_id,
          importSourceRowId: r.import_source_row_id,
          sourceRowNumber: r.source_row_number,
          classification: r.classification,
          expectedCodPoisha: cod.toString(),
          expectedCodBdt: formatExactBigIntPoishaToDecimal(cod),
          expectedDeliveryChargePoisha: del.toString(),
          expectedDeliveryChargeBdt: formatExactBigIntPoishaToDecimal(del),
          expectedReturnChargePoisha: ret.toString(),
          expectedReturnChargeBdt: formatExactBigIntPoishaToDecimal(ret),
          expectedOtherChargePoisha: oth.toString(),
          expectedOtherChargeBdt: formatExactBigIntPoishaToDecimal(oth),
          expectedAdjustmentPoisha: adj.toString(),
          expectedAdjustmentBdt: formatExactBigIntPoishaToDecimal(adj),
          expectedNetPoisha: expectedNet.toString(),
          expectedNetBdt: formatExactBigIntPoishaToDecimal(expectedNet),
          courierReportedNetPoisha: repSer.poisha,
          courierReportedNetBdt: repSer.bdt,
          signedVariancePoisha: varSer.poisha,
          signedVarianceBdt: varSer.bdt,
          createdAt: toIsoString(r.created_at),
        };
      });

      let activeAllocated = ZERO;
      let activeAllocationCount = 0;
      const allocations: SettlementAllocationSummaryDto[] = allocsRes.rows.map(
        (a) => {
          const amt = parseDbBigIntPoisha(a.allocated_poisha, "allocated_poisha");
          if (a.status === "ACTIVE") {
            activeAllocated += amt;
            activeAllocationCount += 1;
          }
          return {
            id: a.id,
            receiptId: a.receipt_id,
            receiptReference: a.receipt_reference,
            receivedDate: a.received_date,
            paymentChannel: a.payment_channel,
            allocatedPoisha: amt.toString(),
            allocatedBdt: formatExactBigIntPoishaToDecimal(amt),
            status: a.status,
            createdAt: toIsoString(a.created_at),
          };
        },
      );

      const reported = parseDbBigIntPoisha(
        batch.courier_reported_settlement_poisha,
        "courier_reported_settlement_poisha",
      );
      const expected =
        items.length > 0
          ? sumExpected
          : batch.expected_settlement_poisha !== null
            ? parseDbBigIntPoisha(
                batch.expected_settlement_poisha,
                "expected_settlement_poisha",
              )
            : null;
      const isSyntheticTest = batch.provenance_class === "SYNTHETIC_TEST";
      const awaiting = reported > ZERO ? reported - activeAllocated : null;
      const variance =
        expected !== null
          ? expected - reported
          : batch.signed_variance_poisha !== null
            ? parseDbBigIntPoisha(
                batch.signed_variance_poisha,
                "signed_variance_poisha",
              )
            : null;

      const expSer = serializeNullableExactPoisha(expected);
      const awaitSer = serializeNullableExactPoisha(awaiting);
      const varSer = serializeNullableExactPoisha(variance);

      return {
        id: batch.id,
        courierId: batch.courier_id,
        courierCode: batch.courier_code,
        courierDisplayName: batch.courier_display_name,
        importRecordId: batch.import_record_id,
        importFileName: batch.import_file_name,
        sourceReconciliationRunId: batch.source_reconciliation_run_id,
        sourceReconciliationRunNumber: batch.source_run_number,
        sourceReconciliationRunStatus: batch.source_run_status,
        sourceRuleProviderId: batch.source_rule_provider_id,
        sourceRuleVersion: batch.source_rule_version,
        provenanceClass: batch.provenance_class,
        isSyntheticTest,
        eligibleForRealSettlement: batch.eligible_for_real_settlement,
        externalBatchRef: batch.external_batch_ref,
        periodStart: batch.period_start,
        periodEnd: batch.period_end,
        statementDate: batch.statement_date,
        currencyCode: batch.currency_code.trim(),
        status: batch.status,
        itemCount: items.length,
        activeAllocationCount,
        expectedSettlementPoisha: expSer.poisha,
        expectedSettlementBdt: expSer.bdt,
        courierReportedSettlementPoisha: reported.toString(),
        courierReportedSettlementBdt: formatExactBigIntPoishaToDecimal(reported),
        confirmedReceiptsPoisha: activeAllocated.toString(),
        confirmedReceiptsBdt: formatExactBigIntPoishaToDecimal(activeAllocated),
        awaitingConfirmationPoisha: awaitSer.poisha,
        awaitingConfirmationBdt: awaitSer.bdt,
        signedSettlementVariancePoisha: varSer.poisha,
        signedSettlementVarianceBdt: varSer.bdt,
        notes: batch.notes,
        provenanceNotice: isSyntheticTest
          ? SYNTHETIC_SETTLEMENT_NOTICE
          : LEGACY_SETTLEMENT_NOTICE,
        createdAt: toIsoString(batch.created_at),
        updatedAt: toIsoString(batch.updated_at),
        items,
        allocations,
        auditLogs: auditsRes.rows.map((a) => ({
          id: a.id,
          action: a.action,
          actorUserId: a.actor_user_id,
          requestId: a.request_id,
          createdAt: toIsoString(a.created_at),
        })),
      };
    },
  );
}

async function queryProvenanceBucket(
  client: PoolClient,
  organizationId: string,
  provenanceClass: SettlementProvenanceClass,
): Promise<SettlementProvenanceBucketSummary> {
  const [batchRes, itemRes, allocRes] = await Promise.all([
    client.query<{
      batch_count: number;
      reported_poisha: string;
      eligible_positive_poisha: string;
      positive_count: number;
    }>(
      `SELECT count(*)::int AS batch_count,
              COALESCE(SUM(courier_reported_settlement_poisha::numeric), 0)::text AS reported_poisha,
              COALESCE(SUM(CASE WHEN courier_reported_settlement_poisha > 0 THEN courier_reported_settlement_poisha::numeric ELSE 0 END), 0)::text AS eligible_positive_poisha,
              count(*) FILTER (WHERE courier_reported_settlement_poisha > 0)::int AS positive_count
         FROM public.settlement_batches
        WHERE organization_id = $1
          AND provenance_class = $2`,
      [organizationId, provenanceClass],
    ),
    client.query<{ item_count: number; expected_poisha: string }>(
      `SELECT count(*)::int AS item_count,
              COALESCE(SUM(
                expected_cod_poisha::numeric
                - expected_delivery_charge_poisha::numeric
                - expected_return_charge_poisha::numeric
                - expected_other_charge_poisha::numeric
                + expected_adjustment_poisha::numeric
              ), 0)::text AS expected_poisha
         FROM public.settlement_items
        WHERE organization_id = $1
          AND provenance_class = $2`,
      [organizationId, provenanceClass],
    ),
    client.query<{ allocated_poisha: string }>(
      `SELECT COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS allocated_poisha
         FROM public.receipt_allocations AS ra
         JOIN public.settlement_batches AS b
           ON b.organization_id = ra.organization_id
          AND b.id = ra.settlement_batch_id
        WHERE ra.organization_id = $1
          AND ra.status = 'ACTIVE'
          AND b.provenance_class = $2`,
      [organizationId, provenanceClass],
    ),
  ]);

  const batchCount = batchRes.rows[0]?.batch_count ?? 0;
  const itemCount = itemRes.rows[0]?.item_count ?? 0;
  const positiveCount = batchRes.rows[0]?.positive_count ?? 0;

  const expected =
    itemCount > 0
      ? parseExactBigIntPoishaString(
          itemRes.rows[0]!.expected_poisha,
          "expected_poisha",
        )
      : null;
  const reported =
    batchCount > 0
      ? parseExactBigIntPoishaString(
          batchRes.rows[0]!.reported_poisha,
          "reported_poisha",
        )
      : null;
  const allocated = parseExactBigIntPoishaString(
    allocRes.rows[0]?.allocated_poisha ?? "0",
    "allocated_poisha",
  );
  const eligiblePositive =
    positiveCount > 0
      ? parseExactBigIntPoishaString(
          batchRes.rows[0]!.eligible_positive_poisha,
          "eligible_positive_poisha",
        )
      : null;

  const variance =
    expected !== null && reported !== null ? expected - reported : null;
  const awaiting =
    eligiblePositive !== null ? eligiblePositive - allocated : null;

  const expSer = serializeNullableExactPoisha(expected);
  const repSer = serializeNullableExactPoisha(reported);
  const varSer = serializeNullableExactPoisha(variance);
  const awaitSer = serializeNullableExactPoisha(awaiting);

  return {
    batchCount,
    itemCount,
    expectedSettlementPoisha: expSer.poisha,
    expectedSettlementBdt: expSer.bdt,
    courierReportedSettlementPoisha: repSer.poisha,
    courierReportedSettlementBdt: repSer.bdt,
    signedVariancePoisha: varSer.poisha,
    signedVarianceBdt: varSer.bdt,
    allocatedReceiptsPoisha: allocated.toString(),
    allocatedReceiptsBdt: formatExactBigIntPoishaToDecimal(allocated),
    awaitingConfirmationPoisha: awaitSer.poisha,
    awaitingConfirmationBdt: awaitSer.bdt,
  };
}

export async function getSettlementsWorkspaceOverview(
  requestHeaders: Headers,
): Promise<SettlementsWorkspaceOverviewDto> {
  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "settlements:read" },
    async ({ client, organization, membership }) => {
      const canWrite = roleHasPermission(membership.role, "settlements:write");
      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );

      const [syntheticSummary, legacySummary, couriersRes] = await Promise.all([
        queryProvenanceBucket(client, organization.id, "SYNTHETIC_TEST"),
        queryProvenanceBucket(client, organization.id, "LEGACY_UNCLASSIFIED"),
        client.query<{ id: string; code: string; display_name: string }>(
          `SELECT id, code, display_name
             FROM public.couriers
            WHERE organization_id = $1
            ORDER BY display_name ASC`,
          [organization.id],
        ),
      ]);

      let eligibleSnapshots: EligibleSnapshotOptionDto[] = [];
      if (canWrite && syntheticPolicy.allowed) {
        const snapRes = await client.query<{
          id: string;
          run_number: number;
          courier_id: string;
          courier_code: string;
          courier_display_name: string;
          import_record_id: string;
          statement_ref: string;
          settlement_date: string;
          total_source_rows: number;
          complete_expected_net_poisha: string;
          complete_reported_net_poisha: string;
          complete_signed_variance_poisha: string;
          created_at: Date | string;
        }>(
          `SELECT rr.id,
                  rr.run_number,
                  rr.courier_id,
                  c.code AS courier_code,
                  c.display_name AS courier_display_name,
                  rr.import_record_id,
                  grp.statement_ref,
                  grp.settlement_date::text AS settlement_date,
                  rr.total_source_rows,
                  rr.complete_expected_net_poisha::text AS complete_expected_net_poisha,
                  rr.complete_reported_net_poisha::text AS complete_reported_net_poisha,
                  rr.complete_signed_variance_poisha::text AS complete_signed_variance_poisha,
                  rr.created_at
             FROM public.reconciliation_runs AS rr
             JOIN public.couriers AS c
               ON c.organization_id = rr.organization_id
              AND c.id = rr.courier_id
             JOIN LATERAL (
               SELECT count(DISTINCT rrr.statement_ref)::int AS stmt_cnt,
                      count(DISTINCT rrr.settlement_date)::int AS date_cnt,
                      min(rrr.statement_ref) AS statement_ref,
                      min(rrr.settlement_date) AS settlement_date
                 FROM public.reconciliation_result_rows AS rrr
                WHERE rrr.organization_id = rr.organization_id
                  AND rrr.reconciliation_run_id = rr.id
             ) AS grp ON grp.stmt_cnt = 1 AND grp.date_cnt = 1
            WHERE rr.organization_id = $1
              AND rr.status = 'ACTIVE'
              AND rr.is_synthetic_test = true
              AND rr.eligible_for_real_settlement = false
              AND rr.is_complete = true
              AND rr.duplicate_skipped_count = 0
              AND NOT EXISTS (
                SELECT 1
                  FROM public.settlement_batches AS b
                 WHERE b.organization_id = rr.organization_id
                   AND b.source_reconciliation_run_id = rr.id
              )
            ORDER BY rr.created_at DESC
            LIMIT 25`,
          [organization.id],
        );

        eligibleSnapshots = snapRes.rows.map((r) => {
          const exp = parseDbBigIntPoisha(
            r.complete_expected_net_poisha,
            "complete_expected_net_poisha",
          );
          const rep = parseDbBigIntPoisha(
            r.complete_reported_net_poisha,
            "complete_reported_net_poisha",
          );
          const vari = parseDbBigIntPoisha(
            r.complete_signed_variance_poisha,
            "complete_signed_variance_poisha",
          );
          return {
            id: r.id,
            runNumber: r.run_number,
            courierId: r.courier_id,
            courierCode: r.courier_code,
            courierDisplayName: r.courier_display_name,
            importRecordId: r.import_record_id,
            statementRef: r.statement_ref,
            settlementDate: r.settlement_date,
            totalSourceRows: r.total_source_rows,
            expectedNetPoisha: exp.toString(),
            expectedNetBdt: formatExactBigIntPoishaToDecimal(exp),
            reportedNetPoisha: rep.toString(),
            reportedNetBdt: formatExactBigIntPoishaToDecimal(rep),
            signedVariancePoisha: vari.toString(),
            signedVarianceBdt: formatExactBigIntPoishaToDecimal(vari),
            createdAt: toIsoString(r.created_at),
          };
        });
      }

      return {
        syntheticSummary,
        legacySummary,
        couriers: couriersRes.rows.map((c) => ({
          id: c.id,
          code: c.code,
          displayName: c.display_name,
        })),
        eligibleSnapshots,
      };
    },
  );
}
