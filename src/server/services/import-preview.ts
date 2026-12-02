import "server-only";

import type { PoolClient } from "pg";

import { resolveCsvAdapter } from "@/lib/csv/adapters/registry";
import {
  computeCanonicalBusinessEventKey,
  computeCommitIdempotencyPayloadHash,
  computeExistingEventsStateDigest,
  computeNormalizedRowPayloadHash,
  computeShipmentsStateDigest,
  type ExistingEventStateTuple,
  type MatchedShipmentStateTuple,
} from "@/lib/csv/event-identity";
import {
  runOfflineCsvImportPipeline,
  type AuthorizedShipmentMatchCandidate,
  type ExistingSettledEventSnapshot,
} from "@/lib/csv/matching";
import {
  DEFAULT_CSV_PARSER_LIMITS,
  parseCsvOffline,
} from "@/lib/csv/parser";
import {
  sanitizeUploadedFilename,
  validateUploadedCsvFile,
  type ImportPreviewResponseDto,
  type PreviewCourierReportedTotalsDto,
  type PreviewMerchantExpectedTotalsDto,
  type PreviewRowDto,
} from "@/lib/csv/preview-types";
import { isValidUuid } from "@/lib/organizations/validation";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import { ApiValidationError } from "@/server/api/validation";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
} from "@/server/db/poisha";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import {
  PREVIEW_CONFIRMATION_TTL_SECONDS,
  resolveImportPreviewSigningKey,
  signImportPreviewToken,
} from "@/server/services/import-preview-token";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const IMPORT_PREVIEW_RATE_LIMIT = 20;
const IMPORT_PREVIEW_WINDOW_MS = 60_000;

export type ImportPreviewErrorCode =
  | "INVALID_INPUT"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_FILE_TYPE"
  | "UNSUPPORTED_BINARY_CONTENT"
  | "UNSUPPORTED_ENCODING"
  | "UNSUPPORTED_DELIMITER"
  | "UNSUPPORTED_SOURCE_FORMAT"
  | "ADAPTER_NOT_VALIDATED"
  | "MALFORMED_CSV"
  | "CSV_RESOURCE_LIMIT_EXCEEDED"
  | "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION"
  | "SYNTHETIC_IMPORT_NOT_ENABLED"
  | "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT"
  | "COURIER_NOT_FOUND"
  | "IMPORT_NOT_FOUND"
  | "INVALID_CONFIRMATION_TOKEN"
  | "PREVIEW_TOKEN_EXPIRED"
  | "PREVIEW_TOKEN_CONTEXT_MISMATCH"
  | "PREVIEW_TOKEN_MISMATCH"
  | "PREVIEW_FILE_MISMATCH"
  | "STALE_PREVIEW"
  | "IMPORT_NOT_ELIGIBLE"
  | "DUPLICATE_FILE_SHA256"
  | "DUPLICATE_BUSINESS_EVENT"
  | "CONFLICTING_SOURCE_DATA"
  | "LEGACY_SETTLEMENT_EVENT_CONFLICT"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "IMPORT_SIGNING_NOT_CONFIGURED";

export class ImportPreviewServiceError extends Error {
  readonly code: ImportPreviewErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ImportPreviewErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ImportPreviewServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface GenerateCsvPreviewInput {
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly courierId: string;
  readonly adapterId: string;
}

export interface CommitReadyNormalizedRow {
  readonly matchedShipmentId: string;
  readonly expectedShipmentRowVersion: number;
  readonly expectedShipmentStatus: string;
  readonly sourceRowNumber: number;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly merchantAccountRef: string | null;
  readonly reportedStatus: string;
  readonly statusDate: string;
  readonly settlementDate: string;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly grossCodPoisha: string;
  readonly deliveryFeePoisha: string;
  readonly returnFeePoisha: string;
  readonly otherFeePoisha: string | null;
  readonly adjustmentPoisha: string | null;
  readonly netSettlementPoisha: string;
  readonly businessEventKey: string;
  readonly normalizedPayloadHash: string;
}

export interface EvaluatedLiveCsvPreview {
  readonly dto: ImportPreviewResponseDto;
  readonly commitEligible: boolean;
  readonly commitBlockedReason: string | null;
  readonly commitBlockedErrorCode: ImportPreviewErrorCode | null;
  readonly courier: {
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
    readonly merchantAccountRef: string | null;
    readonly isActive: boolean;
    readonly rowVersion: number;
  };
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly fileSha256: string;
  readonly byteSize: number;
  readonly previewFingerprint: string;
  readonly shipmentsStateDigest: string;
  readonly existingEventsStateDigest: string;
  readonly idempotencyPayloadHash: string;
  readonly commitReadyRows: readonly CommitReadyNormalizedRow[];
}

function formatNullablePoisha(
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

function sumNullableBigInt(values: readonly (bigint | null)[]): bigint | null {
  let hasAny = false;
  let total = BigInt(0);
  for (const v of values) {
    if (v !== null) {
      hasAny = true;
      total += v;
    }
  }
  return hasAny ? total : null;
}

function mapStructuralParseError(
  issues: readonly {
    readonly code: string;
    readonly message: string;
    readonly rowNumber: number | null;
    readonly field: string | null;
  }[],
): ImportPreviewServiceError {
  const first = issues[0];
  const code = first?.code ?? "MALFORMED_CSV";

  if (code === "FILE_TOO_LARGE") {
    return new ImportPreviewServiceError(
      "PAYLOAD_TOO_LARGE",
      413,
      first?.message ?? "CSV file exceeds the 5 MiB limit.",
      { issues },
    );
  }
  if (
    code === "ROW_LIMIT_EXCEEDED" ||
    code === "COLUMN_LIMIT_EXCEEDED" ||
    code === "FIELD_TOO_LARGE"
  ) {
    return new ImportPreviewServiceError(
      "CSV_RESOURCE_LIMIT_EXCEEDED",
      413,
      first?.message ?? "CSV exceeds configured parser resource limits.",
      { issues },
    );
  }
  if (code === "UNSUPPORTED_BINARY_CONTENT") {
    return new ImportPreviewServiceError(
      "UNSUPPORTED_BINARY_CONTENT",
      400,
      first?.message ?? "Binary content is not permitted.",
      { issues },
    );
  }
  if (code === "UNSUPPORTED_ENCODING") {
    return new ImportPreviewServiceError(
      "UNSUPPORTED_ENCODING",
      400,
      first?.message ?? "Unsupported text encoding; export as UTF-8 CSV.",
      { issues },
    );
  }
  if (code === "UNSUPPORTED_DELIMITER") {
    return new ImportPreviewServiceError(
      "UNSUPPORTED_DELIMITER",
      400,
      first?.message ??
        "Unsupported delimiter; only comma-separated CSV is supported.",
      { issues },
    );
  }
  return new ImportPreviewServiceError(
    "MALFORMED_CSV",
    400,
    first?.message ?? "Uploaded CSV file is malformed or contains invalid headers.",
    { issues },
  );
}

/**
 * Shared server-side parse, policy enforcement, and bounded batched PostgreSQL matching
 * used identically by both `POST /api/imports/preview` and `POST /api/imports/commit`.
 *
 * Strictly READ-ONLY inside the provided transaction.
 */
export async function evaluateLiveCsvPreviewInTransaction(options: {
  readonly client: PoolClient;
  readonly organizationId: string;
  readonly domainUserId: string;
  readonly input: GenerateCsvPreviewInput;
  readonly issueConfirmationToken: boolean;
}): Promise<EvaluatedLiveCsvPreview> {
  const { client, organizationId, domainUserId, input } = options;

  if (!isValidUuid(input.courierId)) {
    throw new ApiValidationError("courierId must be a valid UUID.", {
      courierId: "Select a valid courier profile.",
    });
  }

  const normalizedAdapterId = input.adapterId.trim().toUpperCase();
  if (!normalizedAdapterId) {
    throw new ApiValidationError("adapterId is required.", {
      adapterId: "Select a supported CSV adapter.",
    });
  }

  const sanitizedFilename = sanitizeUploadedFilename(input.filename);

  // 1. Validate adapter against fail-closed registry & server-side synthetic workspace policy
  const preAdapterCheck = resolveCsvAdapter({
    requestedAdapterId: normalizedAdapterId,
    normalizedHeaders: [],
    allowSyntheticTestAdapter: true,
  });

  if (!preAdapterCheck.ok) {
    throw new ImportPreviewServiceError(
      preAdapterCheck.code,
      400,
      preAdapterCheck.message,
    );
  }

  const syntheticPolicy = resolveServerSyntheticImportPolicy(organizationId);
  if (!syntheticPolicy.allowed) {
    throw new ImportPreviewServiceError(
      syntheticPolicy.code,
      syntheticPolicy.statusCode,
      syntheticPolicy.message,
    );
  }

  // 2. Verify selected courier exists inside the authorized tenant (prevents cross-tenant IDOR)
  const courierRes = await client.query<{
    id: string;
    code: string;
    display_name: string;
    merchant_account_ref: string | null;
    is_active: boolean;
    row_version: number;
  }>(
    `SELECT id, code, display_name, merchant_account_ref, is_active, row_version
       FROM public.couriers
      WHERE organization_id = $1
        AND id = $2`,
    [organizationId, input.courierId],
  );

  if (courierRes.rows.length === 0) {
    throw new ImportPreviewServiceError(
      "COURIER_NOT_FOUND",
      404,
      "Selected courier profile was not found in your active workspace.",
    );
  }
  const courier = courierRes.rows[0]!;

  // 3. Validate file extension, MIME type, size, and leading magic bytes
  const fileCheck = validateUploadedCsvFile({
    filename: sanitizedFilename,
    mimeType: input.mimeType,
    bytes: input.bytes,
  });
  if (!fileCheck.ok) {
    const status = fileCheck.code === "FILE_TOO_LARGE" ? 413 : 400;
    const mappedCode: ImportPreviewErrorCode =
      fileCheck.code === "FILE_TOO_LARGE"
        ? "PAYLOAD_TOO_LARGE"
        : fileCheck.code === "UNSUPPORTED_BINARY_CONTENT"
          ? "UNSUPPORTED_BINARY_CONTENT"
          : "UNSUPPORTED_FILE_TYPE";
    throw new ImportPreviewServiceError(mappedCode, status, fileCheck.message);
  }

  // 4. Parse CSV strictly in memory with conservative limits
  const parsedDoc = parseCsvOffline(input.bytes, DEFAULT_CSV_PARSER_LIMITS);
  if (!parsedDoc.ok) {
    throw mapStructuralParseError(parsedDoc.issues);
  }

  // 5. Verify CSV headers match the selected adapter
  const headerCheck = preAdapterCheck.adapter.validateHeaders(
    parsedDoc.normalizedHeaders,
  );
  if (!headerCheck.matched) {
    throw new ImportPreviewServiceError(
      "UNSUPPORTED_SOURCE_FORMAT",
      400,
      `Uploaded CSV headers do not match ${preAdapterCheck.adapter.adapterId}. Missing required columns: ${headerCheck.missingRequiredHeaders.join(", ")}.`,
      {
        missingRequiredHeaders: headerCheck.missingRequiredHeaders,
        issues: headerCheck.issues,
      },
    );
  }

  // 6. Collect unique normalized consignment refs for bounded batched PostgreSQL queries (Zero N+1!)
  const consignmentSet = new Set<string>();
  for (const row of parsedDoc.rows) {
    const ref = (row.byHeader.consignment_ref ?? "").trim().toLowerCase();
    if (ref.length > 0 && ref.length <= 80) {
      consignmentSet.add(ref);
    }
  }
  const uniqueConsignments = Array.from(consignmentSet);

  // 7. Run 4 bounded batched read-only queries under FORCE RLS + SET LOCAL app.current_org_id
  const [shipmentsRes, legacySettledRes, committedSourceRowsRes, fileHashRes] =
    await Promise.all([
      uniqueConsignments.length > 0
        ? client.query<{
            id: string;
            organization_id: string;
            courier_id: string;
            order_id: string | null;
            order_expected_cod_poisha: string | null;
            consignment_id: string;
            status: string;
            row_version: number;
          }>(
            `SELECT s.id,
                    s.organization_id,
                    s.courier_id,
                    s.order_id,
                    o.expected_cod_poisha::text AS order_expected_cod_poisha,
                    s.consignment_id,
                    s.status,
                    s.row_version
               FROM public.shipments AS s
               LEFT JOIN public.orders AS o
                 ON o.organization_id = s.organization_id
                AND o.id = s.order_id
              WHERE s.organization_id = $1
                AND s.courier_id = $2
                AND lower(trim(s.consignment_id)) = ANY($3::text[])`,
            [organizationId, courier.id, uniqueConsignments],
          )
        : Promise.resolve({ rows: [] }),

      uniqueConsignments.length > 0
        ? client.query<{
            organization_id: string;
            courier_id: string;
            shipment_id: string;
            consignment_id: string;
            settlement_batch_ref: string;
            reported_net_poisha: string | null;
          }>(
            `SELECT si.organization_id,
                    sb.courier_id,
                    si.shipment_id,
                    s.consignment_id,
                    sb.external_batch_ref AS settlement_batch_ref,
                    si.courier_reported_net_poisha::text AS reported_net_poisha
               FROM public.settlement_items AS si
               JOIN public.settlement_batches AS sb
                 ON sb.organization_id = si.organization_id
                AND sb.id = si.settlement_batch_id
               JOIN public.shipments AS s
                 ON s.organization_id = si.organization_id
                AND s.id = si.shipment_id
              WHERE si.organization_id = $1
                AND sb.courier_id = $2
                AND lower(trim(s.consignment_id)) = ANY($3::text[])`,
            [organizationId, courier.id, uniqueConsignments],
          )
        : Promise.resolve({ rows: [] }),

      uniqueConsignments.length > 0
        ? client.query<{
            organization_id: string;
            courier_id: string;
            matched_shipment_id: string;
            consignment_ref: string;
            statement_ref: string;
            courier_reported_net_settlement_poisha: string;
            business_event_key: string;
            normalized_payload_hash: string;
          }>(
            `SELECT isr.organization_id,
                    isr.courier_id,
                    isr.matched_shipment_id,
                    isr.consignment_ref,
                    isr.statement_ref,
                    isr.courier_reported_net_settlement_poisha::text AS courier_reported_net_settlement_poisha,
                    isr.business_event_key,
                    isr.normalized_payload_hash
               FROM public.import_source_rows AS isr
              WHERE isr.organization_id = $1
                AND isr.courier_id = $2
                AND lower(trim(isr.consignment_ref)) = ANY($3::text[])`,
            [organizationId, courier.id, uniqueConsignments],
          )
        : Promise.resolve({ rows: [] }),

      client.query<{ file_sha256: string }>(
        `SELECT file_sha256
           FROM public.import_records
          WHERE organization_id = $1
            AND import_type = 'SETTLEMENT_STATEMENT'
            AND status IN ('PENDING', 'PROCESSED')
            AND file_sha256 = $2
          LIMIT 1`,
        [organizationId, parsedDoc.fileSha256],
      ),
    ]);

  const shipmentById = new Map<
    string,
    {
      readonly id: string;
      readonly consignmentId: string;
      readonly status: string;
      readonly rowVersion: number;
      readonly orderId: string | null;
      readonly orderExpectedCodPoisha: bigint | null;
    }
  >();

  const existingShipments: AuthorizedShipmentMatchCandidate[] =
    shipmentsRes.rows.map((r) => {
      const orderCod =
        r.order_expected_cod_poisha !== null
          ? parseDbBigIntPoisha(
              r.order_expected_cod_poisha,
              "order_expected_cod_poisha",
            )
          : null;
      shipmentById.set(r.id, {
        id: r.id,
        consignmentId: r.consignment_id,
        status: r.status,
        rowVersion: r.row_version,
        orderId: r.order_id,
        orderExpectedCodPoisha: orderCod,
      });
      return {
        shipmentId: r.id,
        organizationId: r.organization_id,
        courierId: r.courier_id,
        courierMerchantAccountRef: courier.merchant_account_ref,
        orderId: r.order_id,
        orderExpectedCodPoisha: orderCod,
        consignmentId: r.consignment_id,
        status: r.status,
      };
    });

  // Combine durable committed import_source_rows + legacy settlement_items (fail-closed!)
  const existingEventStateTuples: ExistingEventStateTuple[] = [];
  const existingSettledEvents: ExistingSettledEventSnapshot[] = [];

  for (const r of committedSourceRowsRes.rows) {
    const netPoisha = parseDbBigIntPoisha(
      r.courier_reported_net_settlement_poisha,
      "courier_reported_net_settlement_poisha",
    );
    existingSettledEvents.push({
      organizationId: r.organization_id,
      courierId: r.courier_id,
      shipmentId: r.matched_shipment_id,
      consignmentId: r.consignment_ref,
      settlementBatchRef: r.statement_ref,
      reportedNetPoisha: netPoisha,
      businessEventKey: r.business_event_key.trim().toLowerCase(),
      normalizedPayloadHash: r.normalized_payload_hash.trim().toLowerCase(),
    });
    existingEventStateTuples.push({
      source: "IMPORT_SOURCE_ROW",
      shipmentId: r.matched_shipment_id,
      businessEventKey: r.business_event_key.trim().toLowerCase(),
      payloadHashOrNet: r.normalized_payload_hash.trim().toLowerCase(),
    });
  }

  for (const r of legacySettledRes.rows) {
    const netPoisha =
      r.reported_net_poisha !== null
        ? parseDbBigIntPoisha(r.reported_net_poisha, "reported_net_poisha")
        : null;
    existingSettledEvents.push({
      organizationId: r.organization_id,
      courierId: r.courier_id,
      shipmentId: r.shipment_id,
      consignmentId: r.consignment_id,
      settlementBatchRef: r.settlement_batch_ref,
      reportedNetPoisha: netPoisha,
      businessEventKey: null,
      normalizedPayloadHash: null,
    });
    existingEventStateTuples.push({
      source: "LEGACY_SETTLEMENT_ITEM",
      shipmentId: r.shipment_id,
      businessEventKey: null,
      payloadHashOrNet: r.reported_net_poisha ?? "NULL",
    });
  }

  const existingProcessedFileHashes = fileHashRes.rows.map(
    (r) => r.file_sha256,
  );

  // 8. Run deterministic offline normalization & matching pipeline
  const preview = runOfflineCsvImportPipeline({
    organizationId,
    courierId: courier.id,
    courierMerchantAccountRef: courier.merchant_account_ref,
    sourceFilename: sanitizedFilename,
    content: input.bytes,
    requestedAdapterId: normalizedAdapterId,
    allowSyntheticTestAdapter: true,
    parserLimits: DEFAULT_CSV_PARSER_LIMITS,
    existingShipments,
    existingSettledEvents,
    existingProcessedFileHashes,
  });

  const resolvedAdapterId = preview.adapterId ?? normalizedAdapterId;
  const resolvedAdapterVersion =
    preview.adapterVersion ?? preAdapterCheck.adapter.adapterVersion;

  // 9. Also check fine-grained normalized_payload_hash conflicts against committed import_source_rows
  const committedByKey = new Map(
    committedSourceRowsRes.rows.map((r) => [
      r.business_event_key.trim().toLowerCase(),
      r,
    ]),
  );
  const committedByShipment = new Map(
    committedSourceRowsRes.rows.map((r) => [r.matched_shipment_id, r]),
  );

  const grossVals: (bigint | null)[] = [];
  const deliveryVals: (bigint | null)[] = [];
  const returnVals: (bigint | null)[] = [];
  const otherVals: (bigint | null)[] = [];
  const adjustmentVals: (bigint | null)[] = [];
  const netVals: (bigint | null)[] = [];
  const matchedOrderCodVals: bigint[] = [];
  const seenMatchedOrderIds = new Set<string>();

  const matchedShipmentTuples: MatchedShipmentStateTuple[] = [];
  const commitReadyRows: CommitReadyNormalizedRow[] = [];

  let payloadHashConflictCount = 0;
  let payloadHashDuplicateCount = 0;

  const previewRows: PreviewRowDto[] = preview.rows.map((cr) => {
    const rep = cr.row.courierReported;
    let effectiveClassification = cr.classification;
    const matchNotes = [...cr.matchNotes];
    let conflictingBatchRef = cr.conflictingExistingBatchRef;
    let requiresManualReview = cr.requiresManualReview;

    const effectiveMerchantRef =
      cr.row.merchantAccountRef ?? courier.merchant_account_ref ?? null;

    const canonicalEventKey =
      cr.row.consignmentRef &&
      cr.row.statementRef &&
      cr.row.reportedStatus &&
      cr.row.settlementDate
        ? computeCanonicalBusinessEventKey({
            adapterId: resolvedAdapterId,
            effectiveMerchantAccountRef: effectiveMerchantRef,
            statementRef: cr.row.statementRef,
            consignmentRef: cr.row.consignmentRef,
            reportedStatus: cr.row.reportedStatus,
            settlementDate: cr.row.settlementDate,
          })
        : null;

    const normalizedPayloadHash =
      canonicalEventKey &&
      cr.row.statusDate &&
      rep.grossCodPoisha !== null &&
      rep.deliveryFeePoisha !== null &&
      rep.returnFeePoisha !== null &&
      rep.netSettlementPoisha !== null
        ? computeNormalizedRowPayloadHash({
            adapterId: resolvedAdapterId,
            adapterVersion: resolvedAdapterVersion,
            effectiveMerchantAccountRef: effectiveMerchantRef,
            statementRef: cr.row.statementRef!,
            consignmentRef: cr.row.consignmentRef!,
            reportedStatus: cr.row.reportedStatus!,
            statusDate: cr.row.statusDate,
            settlementDate: cr.row.settlementDate!,
            periodStart: cr.row.periodStart,
            periodEnd: cr.row.periodEnd,
            grossCodPoisha: rep.grossCodPoisha,
            deliveryFeePoisha: rep.deliveryFeePoisha,
            returnFeePoisha: rep.returnFeePoisha,
            otherFeePoisha: rep.otherFeePoisha,
            adjustmentPoisha: rep.adjustmentPoisha,
            netSettlementPoisha: rep.netSettlementPoisha,
          })
        : null;

    // Upgrade detection using canonical payload hash on committed import_source_rows
    if (canonicalEventKey && normalizedPayloadHash) {
      const priorCommitted =
        committedByKey.get(canonicalEventKey) ??
        (cr.matchedShipmentId ? committedByShipment.get(cr.matchedShipmentId) : undefined);

      if (priorCommitted) {
        const samePayload =
          priorCommitted.normalized_payload_hash.trim().toLowerCase() ===
          normalizedPayloadHash;
        const upgraded = samePayload
          ? "DUPLICATE_EXISTING_EVENT"
          : "CONFLICTING_SOURCE_DATA";
        if (effectiveClassification !== upgraded) {
          if (effectiveClassification === "VALID_MATCHED") {
            if (upgraded === "CONFLICTING_SOURCE_DATA") payloadHashConflictCount += 1;
            else payloadHashDuplicateCount += 1;
          } else if (
            effectiveClassification === "DUPLICATE_EXISTING_EVENT" &&
            upgraded === "CONFLICTING_SOURCE_DATA"
          ) {
            payloadHashConflictCount += 1;
            payloadHashDuplicateCount -= 1;
          }
          effectiveClassification = upgraded;
          conflictingBatchRef = priorCommitted.statement_ref;
          requiresManualReview = true;
          matchNotes.push(
            samePayload
              ? `Identical canonical business event was already committed in "${priorCommitted.statement_ref}".`
              : `Conflicting financial payload for previously imported event "${priorCommitted.statement_ref}".`,
          );
        }
      }
    }

    if (
      effectiveClassification !== "INVALID" &&
      effectiveClassification !== "DUPLICATE_IN_FILE"
    ) {
      grossVals.push(rep.grossCodPoisha);
      deliveryVals.push(rep.deliveryFeePoisha);
      returnVals.push(rep.returnFeePoisha);
      otherVals.push(rep.otherFeePoisha);
      adjustmentVals.push(rep.adjustmentPoisha);
      netVals.push(rep.netSettlementPoisha);
    }

    const matchedMeta = cr.matchedShipmentId
      ? shipmentById.get(cr.matchedShipmentId) ?? null
      : null;

    if (effectiveClassification === "VALID_MATCHED" && matchedMeta) {
      matchedShipmentTuples.push({
        shipmentId: matchedMeta.id,
        rowVersion: matchedMeta.rowVersion,
        status: matchedMeta.status,
        consignmentId: matchedMeta.consignmentId,
      });

      if (matchedMeta.orderExpectedCodPoisha !== null) {
        const dedupeKey = matchedMeta.orderId ?? matchedMeta.id;
        if (!seenMatchedOrderIds.has(dedupeKey)) {
          seenMatchedOrderIds.add(dedupeKey);
          matchedOrderCodVals.push(matchedMeta.orderExpectedCodPoisha);
        }
      }

      if (
        canonicalEventKey &&
        normalizedPayloadHash &&
        cr.row.statementRef &&
        cr.row.consignmentRef &&
        cr.row.reportedStatus &&
        cr.row.statusDate &&
        cr.row.settlementDate &&
        rep.grossCodPoisha !== null &&
        rep.deliveryFeePoisha !== null &&
        rep.returnFeePoisha !== null &&
        rep.netSettlementPoisha !== null
      ) {
        commitReadyRows.push({
          matchedShipmentId: matchedMeta.id,
          expectedShipmentRowVersion: matchedMeta.rowVersion,
          expectedShipmentStatus: matchedMeta.status,
          sourceRowNumber: cr.row.rowNumber,
          statementRef: cr.row.statementRef,
          consignmentRef: cr.row.consignmentRef,
          merchantAccountRef: effectiveMerchantRef,
          reportedStatus: cr.row.reportedStatus,
          statusDate: cr.row.statusDate,
          settlementDate: cr.row.settlementDate,
          periodStart: cr.row.periodStart,
          periodEnd: cr.row.periodEnd,
          grossCodPoisha: rep.grossCodPoisha.toString(),
          deliveryFeePoisha: rep.deliveryFeePoisha.toString(),
          returnFeePoisha: rep.returnFeePoisha.toString(),
          otherFeePoisha:
            rep.otherFeePoisha !== null ? rep.otherFeePoisha.toString() : null,
          adjustmentPoisha:
            rep.adjustmentPoisha !== null ? rep.adjustmentPoisha.toString() : null,
          netSettlementPoisha: rep.netSettlementPoisha.toString(),
          businessEventKey: canonicalEventKey,
          normalizedPayloadHash,
        });
      }
    }

    const grossF = formatNullablePoisha(rep.grossCodPoisha);
    const deliveryF = formatNullablePoisha(rep.deliveryFeePoisha);
    const returnF = formatNullablePoisha(rep.returnFeePoisha);
    const otherF = formatNullablePoisha(rep.otherFeePoisha);
    const adjF = formatNullablePoisha(rep.adjustmentPoisha);
    const netF = formatNullablePoisha(rep.netSettlementPoisha);
    const matchedCodF = formatNullablePoisha(
      matchedMeta?.orderExpectedCodPoisha ?? null,
    );

    return {
      rowNumber: cr.row.rowNumber,
      classification: effectiveClassification,
      consignmentRef: cr.row.consignmentRef,
      merchantAccountRef: cr.row.merchantAccountRef,
      statementRef: cr.row.statementRef,
      reportedStatus: cr.row.reportedStatus,
      statusDate: cr.row.statusDate,
      settlementDate: cr.row.settlementDate,
      periodStart: cr.row.periodStart,
      periodEnd: cr.row.periodEnd,
      currencyCode: cr.row.currencyCode,
      courierReported: {
        grossCodPoisha: grossF.poisha,
        grossCodBdt: grossF.bdt,
        deliveryFeePoisha: deliveryF.poisha,
        deliveryFeeBdt: deliveryF.bdt,
        returnFeePoisha: returnF.poisha,
        returnFeeBdt: returnF.bdt,
        otherFeePoisha: otherF.poisha,
        otherFeeBdt: otherF.bdt,
        adjustmentPoisha: adjF.poisha,
        adjustmentBdt: adjF.bdt,
        netSettlementPoisha: netF.poisha,
        netSettlementBdt: netF.bdt,
      },
      matchedShipment: matchedMeta
        ? {
            id: matchedMeta.id,
            consignmentId: matchedMeta.consignmentId,
            status: matchedMeta.status,
            orderId: matchedMeta.orderId,
            orderExpectedCodPoisha: matchedCodF.poisha,
            orderExpectedCodBdt: matchedCodF.bdt,
          }
        : null,
      conflictingExistingBatchRef: conflictingBatchRef,
      requiresManualReview,
      normalizationNotes: cr.row.provenance.normalizationNotes,
      matchNotes,
      issues: cr.row.issues,
    };
  });

  // Recompute summary counts cleanly from final effective row classifications
  const adjustedSummary = {
    ...preview.summary,
    validMatchedCount: previewRows.filter((r) => r.classification === "VALID_MATCHED").length,
    duplicateExistingEventCount: previewRows.filter(
      (r) => r.classification === "DUPLICATE_EXISTING_EVENT",
    ).length,
    conflictingSourceDataCount: previewRows.filter(
      (r) => r.classification === "CONFLICTING_SOURCE_DATA",
    ).length,
  };
  void payloadHashConflictCount;
  void payloadHashDuplicateCount;

  const grossSum = formatNullablePoisha(sumNullableBigInt(grossVals));
  const deliverySum = formatNullablePoisha(sumNullableBigInt(deliveryVals));
  const returnSum = formatNullablePoisha(sumNullableBigInt(returnVals));
  const otherSum = formatNullablePoisha(sumNullableBigInt(otherVals));
  const adjSum = formatNullablePoisha(sumNullableBigInt(adjustmentVals));
  const netSum = formatNullablePoisha(sumNullableBigInt(netVals));

  const courierReportedTotals: PreviewCourierReportedTotalsDto = {
    rowsWithAmountsCount: grossVals.length,
    grossCodPoisha: grossSum.poisha,
    grossCodBdt: grossSum.bdt,
    deliveryFeePoisha: deliverySum.poisha,
    deliveryFeeBdt: deliverySum.bdt,
    returnFeePoisha: returnSum.poisha,
    returnFeeBdt: returnSum.bdt,
    otherFeePoisha: otherSum.poisha,
    otherFeeBdt: otherSum.bdt,
    adjustmentPoisha: adjSum.poisha,
    adjustmentBdt: adjSum.bdt,
    netSettlementPoisha: netSum.poisha,
    netSettlementBdt: netSum.bdt,
  };

  const matchedOrderCodSum = formatNullablePoisha(
    matchedOrderCodVals.length > 0
      ? matchedOrderCodVals.reduce((acc, v) => acc + v, BigInt(0))
      : null,
  );

  const merchantExpectedTotals: PreviewMerchantExpectedTotalsDto = {
    matchedOrdersCount: matchedOrderCodVals.length,
    matchedOrdersExpectedCodPoisha: matchedOrderCodSum.poisha,
    matchedOrdersExpectedCodBdt: matchedOrderCodSum.bdt,
    expectedNetSettlementPoisha: null,
    expectedNetSettlementBdt: null,
    feeScheduleStatus: "NOT_CONFIGURED",
    explanation:
      "Independent expected net settlement is unavailable because no contracted merchant-specific courier fee schedule is configured. Courier-reported fees are never copied as expected fees.",
  };

  // 10. Determine strict all-or-nothing commit eligibility
  const hasDuplicateFileError = preview.fileIssues.some(
    (i) => i.code === "DUPLICATE_FILE_SHA256",
  );
  const hasBlockingFileError = preview.fileIssues.some(
    (i) => i.severity === "ERROR",
  );

  let commitEligible = true;
  let commitBlockedReason: string | null = null;
  let commitBlockedErrorCode: ImportPreviewErrorCode | null = null;

  if (hasDuplicateFileError) {
    commitEligible = false;
    commitBlockedErrorCode = "DUPLICATE_FILE_SHA256";
    commitBlockedReason =
      "An identical CSV file (matching SHA-256 fingerprint) has already been imported in this workspace.";
  } else if (hasBlockingFileError) {
    commitEligible = false;
    commitBlockedErrorCode = "IMPORT_NOT_ELIGIBLE";
    commitBlockedReason =
      "File-level validation errors must be resolved before this CSV can be imported.";
  } else if (adjustedSummary.totalDataRows === 0) {
    commitEligible = false;
    commitBlockedErrorCode = "IMPORT_NOT_ELIGIBLE";
    commitBlockedReason = "CSV file contains zero data rows.";
  } else if (adjustedSummary.conflictingSourceDataCount > 0) {
    commitEligible = false;
    commitBlockedErrorCode = "CONFLICTING_SOURCE_DATA";
    commitBlockedReason = `${adjustedSummary.conflictingSourceDataCount} row(s) conflict with existing imported/settled data or courier arithmetic. All-or-nothing policy blocks import.`;
  } else if (adjustedSummary.duplicateExistingEventCount > 0) {
    commitEligible = false;
    commitBlockedErrorCode = "DUPLICATE_BUSINESS_EVENT";
    commitBlockedReason = `${adjustedSummary.duplicateExistingEventCount} row(s) match previously imported or settled business events. Duplicate imports are blocked.`;
  } else if (
    adjustedSummary.validMatchedCount !== adjustedSummary.totalDataRows ||
    adjustedSummary.blockingErrorCount > 0 ||
    commitReadyRows.length !== adjustedSummary.totalDataRows
  ) {
    commitEligible = false;
    commitBlockedErrorCode = "IMPORT_NOT_ELIGIBLE";
    commitBlockedReason =
      "All rows must be valid and matched to existing courier shipments (no invalid, unmatched, ambiguous, or duplicate rows) before import can be confirmed.";
  }

  const shipmentsStateDigest = computeShipmentsStateDigest(matchedShipmentTuples);
  const existingEventsStateDigest = computeExistingEventsStateDigest(
    existingEventStateTuples,
  );
  const idempotencyPayloadHash = computeCommitIdempotencyPayloadHash({
    courierId: courier.id,
    adapterId: resolvedAdapterId,
    adapterVersion: resolvedAdapterVersion,
    fileSha256: preview.fileSha256,
  });

  // 11. Issue short-lived (15-minute) HMAC-SHA256 confirmation token ONLY for eligible previews
  let confirmationToken: string | null = null;
  let confirmationExpiresAt: string | null = null;

  if (options.issueConfirmationToken && commitEligible) {
    let signingKey: Buffer;
    try {
      signingKey = resolveImportPreviewSigningKey();
    } catch {
      throw new ImportPreviewServiceError(
        "IMPORT_SIGNING_NOT_CONFIGURED",
        503,
        "Import confirmation signing is not configured on this server.",
      );
    }

    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + PREVIEW_CONFIRMATION_TTL_SECONDS;
    confirmationToken = signImportPreviewToken(
      {
        v: 1,
        sub: domainUserId,
        org: organizationId,
        cid: courier.id,
        cv: courier.row_version,
        ca: courier.is_active,
        cmr: courier.merchant_account_ref,
        aid: resolvedAdapterId,
        av: resolvedAdapterVersion,
        fsha: preview.fileSha256,
        pfp: preview.previewFingerprint,
        rc: commitReadyRows.length,
        ss: shipmentsStateDigest,
        es: existingEventsStateDigest,
        iat,
        exp,
      },
      signingKey,
    );
    confirmationExpiresAt = new Date(exp * 1000).toISOString();
  }

  const dto: ImportPreviewResponseDto = {
    previewOnly: true,
    commitSupported: true,
    commitEligible,
    commitBlockedReason,
    confirmationToken,
    confirmationExpiresAt,
    recordsPersistedCount: 0,
    developmentTestFormatNotice: syntheticPolicy.notice,
    commitBlockedNotice: commitEligible
      ? "Preview only — no records have been created yet. Confirm Import will atomically save courier-reported source evidence only (no settlements, receipts, or shipment updates)."
      : (commitBlockedReason ??
        "Preview only — resolve all blocking validation issues before confirming import."),
    businessEventDedupeNotice:
      "Live deduplication checks exact file SHA-256, committed import_source_rows canonical business_event_key & payload hash, and legacy settlement_items (fail-closed).",
    sanitizedFilename,
    fileSha256: preview.fileSha256,
    byteSize: preview.byteSize,
    hadUtf8Bom: preview.hadUtf8Bom,
    adapterId: resolvedAdapterId,
    adapterVersion: resolvedAdapterVersion,
    adapterValidationStatus: "SYNTHETIC_TEST_ONLY",
    previewFingerprint: preview.previewFingerprint,
    courier: {
      id: courier.id,
      code: courier.code,
      displayName: courier.display_name,
      merchantAccountRef: courier.merchant_account_ref,
      isActive: courier.is_active,
      rowVersion: courier.row_version,
    },
    summary: adjustedSummary,
    courierReportedTotals,
    merchantExpectedTotals,
    fileIssues: preview.fileIssues,
    rows: previewRows,
  };

  return {
    dto,
    commitEligible,
    commitBlockedReason,
    commitBlockedErrorCode,
    courier: {
      id: courier.id,
      code: courier.code,
      displayName: courier.display_name,
      merchantAccountRef: courier.merchant_account_ref,
      isActive: courier.is_active,
      rowVersion: courier.row_version,
    },
    adapterId: resolvedAdapterId,
    adapterVersion: resolvedAdapterVersion,
    fileSha256: preview.fileSha256,
    byteSize: preview.byteSize,
    previewFingerprint: preview.previewFingerprint,
    shipmentsStateDigest,
    existingEventsStateDigest,
    idempotencyPayloadHash,
    commitReadyRows,
  };
}

/**
 * Authenticates, authorizes (`imports:preview` — OWNER/ADMIN/FINANCE only),
 * verifies server-side synthetic workspace policy, parses the uploaded CSV in memory,
 * matches rows against authorized PostgreSQL shipments using bounded batched queries,
 * and issues a 15-minute signed confirmation token when 100% of rows are eligible.
 *
 * Strictly READ-ONLY: creates or modifies ZERO database rows.
 */
export async function generateCsvImportPreview(
  requestHeaders: Headers,
  input: GenerateCsvPreviewInput,
): Promise<ImportPreviewResponseDto> {
  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "imports:preview" },
    async ({ client, organization, session, identity }) => {
      await checkApiRateLimit({
        scope: "api:write:import-preview",
        key: `${session.authUserId}:${organization.id}`,
        limit: IMPORT_PREVIEW_RATE_LIMIT,
        windowMs: IMPORT_PREVIEW_WINDOW_MS,
      });

      const evaluated = await evaluateLiveCsvPreviewInTransaction({
        client,
        organizationId: organization.id,
        domainUserId: identity.domainUserId,
        input,
        issueConfirmationToken: true,
      });

      return evaluated.dto;
    },
  );
}
