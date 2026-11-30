import "server-only";

import { resolveCsvAdapter } from "@/lib/csv/adapters/registry";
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
  | "COURIER_NOT_FOUND";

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
  issues: readonly { readonly code: string; readonly message: string; readonly rowNumber: number | null; readonly field: string | null }[],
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
      first?.message ?? "Unsupported delimiter; only comma-separated CSV is supported.",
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
 * Authenticates, authorizes (`imports:preview` — OWNER/ADMIN/FINANCE only),
 * verifies server-side synthetic workspace policy, parses the uploaded CSV in memory,
 * and matches rows against authorized PostgreSQL shipments using bounded batched queries.
 *
 * Strictly READ-ONLY: creates or modifies ZERO database rows.
 */
export async function generateCsvImportPreview(
  requestHeaders: Headers,
  input: GenerateCsvPreviewInput,
): Promise<ImportPreviewResponseDto> {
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

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "imports:preview" },
    async ({ client, organization, session }) => {
      checkApiRateLimit({
        scope: "api:write:import-preview",
        key: `${session.authUserId}:${organization.id}`,
        limit: IMPORT_PREVIEW_RATE_LIMIT,
        windowMs: IMPORT_PREVIEW_WINDOW_MS,
      });

      // 1. Validate adapter against fail-closed registry & server-side synthetic workspace policy
      //    First check if requested adapter is a known NOT_VALIDATED real courier or unknown format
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

      // Enforce strict server-side synthetic mode policy (never trusts browser flags/names)
      const syntheticPolicy = resolveServerSyntheticImportPolicy(organization.id);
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
      }>(
        `SELECT id, code, display_name, merchant_account_ref, is_active
           FROM public.couriers
          WHERE organization_id = $1
            AND id = $2`,
        [organization.id, input.courierId],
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
        throw new ImportPreviewServiceError(
          mappedCode,
          status,
          fileCheck.message,
        );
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

      // 6. Collect unique normalized consignment refs for bounded batched PostgreSQL queries (no N+1!)
      const consignmentSet = new Set<string>();
      for (const row of parsedDoc.rows) {
        const ref = (row.byHeader.consignment_ref ?? "").trim().toLowerCase();
        if (ref.length > 0 && ref.length <= 80) {
          consignmentSet.add(ref);
        }
      }
      const uniqueConsignments = Array.from(consignmentSet);

      // 7. Run bounded batched read-only queries under FORCE RLS + SET LOCAL app.current_org_id
      const [shipmentsRes, settledRes, fileHashRes] = await Promise.all([
        uniqueConsignments.length > 0
          ? client.query<{
              id: string;
              organization_id: string;
              courier_id: string;
              order_id: string | null;
              order_expected_cod_poisha: string | null;
              consignment_id: string;
              status: string;
            }>(
              `SELECT s.id,
                      s.organization_id,
                      s.courier_id,
                      s.order_id,
                      o.expected_cod_poisha::text AS order_expected_cod_poisha,
                      s.consignment_id,
                      s.status
                 FROM public.shipments AS s
                 LEFT JOIN public.orders AS o
                   ON o.organization_id = s.organization_id
                  AND o.id = s.order_id
                WHERE s.organization_id = $1
                  AND s.courier_id = $2
                  AND lower(trim(s.consignment_id)) = ANY($3::text[])`,
              [organization.id, courier.id, uniqueConsignments],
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
              [organization.id, courier.id, uniqueConsignments],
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
          [organization.id, parsedDoc.fileSha256],
        ),
      ]);

      const shipmentById = new Map<
        string,
        {
          readonly id: string;
          readonly consignmentId: string;
          readonly status: string;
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

      const existingSettledEvents: ExistingSettledEventSnapshot[] =
        settledRes.rows.map((r) => ({
          organizationId: r.organization_id,
          courierId: r.courier_id,
          shipmentId: r.shipment_id,
          consignmentId: r.consignment_id,
          settlementBatchRef: r.settlement_batch_ref,
          reportedNetPoisha:
            r.reported_net_poisha !== null
              ? parseDbBigIntPoisha(r.reported_net_poisha, "reported_net_poisha")
              : null,
          // Full persisted business_event_key column is deferred to Step 08B.2 migration
          businessEventKey: null,
        }));

      const existingProcessedFileHashes = fileHashRes.rows.map(
        (r) => r.file_sha256,
      );

      // 8. Run deterministic offline normalization & matching pipeline
      const preview = runOfflineCsvImportPipeline({
        organizationId: organization.id,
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

      // 9. Aggregate exact bigint monetary totals without conflating missing vs zero or copying courier fees
      const grossVals: (bigint | null)[] = [];
      const deliveryVals: (bigint | null)[] = [];
      const returnVals: (bigint | null)[] = [];
      const otherVals: (bigint | null)[] = [];
      const adjustmentVals: (bigint | null)[] = [];
      const netVals: (bigint | null)[] = [];
      const matchedOrderCodVals: bigint[] = [];
      const seenMatchedOrderIds = new Set<string>();

      const previewRows: PreviewRowDto[] = preview.rows.map((cr) => {
        const rep = cr.row.courierReported;
        if (cr.classification !== "INVALID" && cr.classification !== "DUPLICATE_IN_FILE") {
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

        if (
          cr.classification === "VALID_MATCHED" &&
          matchedMeta &&
          matchedMeta.orderExpectedCodPoisha !== null
        ) {
          const dedupeKey = matchedMeta.orderId ?? matchedMeta.id;
          if (!seenMatchedOrderIds.has(dedupeKey)) {
            seenMatchedOrderIds.add(dedupeKey);
            matchedOrderCodVals.push(matchedMeta.orderExpectedCodPoisha);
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
          classification: cr.classification,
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
          conflictingExistingBatchRef: cr.conflictingExistingBatchRef,
          requiresManualReview: cr.requiresManualReview,
          normalizationNotes: cr.row.provenance.normalizationNotes,
          matchNotes: cr.matchNotes,
          issues: cr.row.issues,
        };
      });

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

      return {
        previewOnly: true,
        commitSupported: false,
        recordsPersistedCount: 0,
        developmentTestFormatNotice: syntheticPolicy.notice,
        commitBlockedNotice:
          "Preview only — no financial records have been created. Import confirmation will be available in Step 08B.2.",
        businessEventDedupeNotice:
          "Consignment-level settlement linkage and file SHA-256 checks ran live; full persisted cross-file business_event_key deduplication requires further validation in Step 08B.2 schema migration.",
        sanitizedFilename,
        fileSha256: preview.fileSha256,
        byteSize: preview.byteSize,
        hadUtf8Bom: preview.hadUtf8Bom,
        adapterId: preview.adapterId ?? normalizedAdapterId,
        adapterVersion: preview.adapterVersion ?? preAdapterCheck.adapter.adapterVersion,
        adapterValidationStatus: "SYNTHETIC_TEST_ONLY",
        previewFingerprint: preview.previewFingerprint,
        courier: {
          id: courier.id,
          code: courier.code,
          displayName: courier.display_name,
          merchantAccountRef: courier.merchant_account_ref,
          isActive: courier.is_active,
        },
        summary: preview.summary,
        courierReportedTotals,
        merchantExpectedTotals,
        fileIssues: preview.fileIssues,
        rows: previewRows,
      };
    },
  );
}
