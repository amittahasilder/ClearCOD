import { resolveCsvAdapter } from "./adapters/registry.ts";
import type {
  CanonicalImportPreview,
  CanonicalSettlementRow,
  ClassifiedImportRow,
  CsvValidationIssue,
  ImportPreviewSummary,
  ImportRowClassification,
} from "./canonical-model.ts";
import {
  computeBufferSha256,
  parseCsvOffline,
  type CsvParserLimits,
} from "./parser.ts";

/**
 * Authorized existing shipment record snapshot used strictly for offline matching.
 * Never includes or matches on customer names, phone numbers, or fuzzy text.
 */
export interface AuthorizedShipmentMatchCandidate {
  readonly shipmentId: string;
  readonly organizationId: string;
  readonly courierId: string;
  readonly courierMerchantAccountRef: string | null;
  readonly orderId: string | null;
  readonly orderExpectedCodPoisha: bigint | null;
  readonly consignmentId: string;
  readonly status: string;
}

/**
 * Previously imported settlement item/event snapshot used to detect cross-file
 * duplicate business events and conflicting/overlapping statements.
 */
export interface ExistingSettledEventSnapshot {
  readonly organizationId: string;
  readonly courierId: string;
  readonly shipmentId: string;
  readonly consignmentId: string;
  readonly settlementBatchRef: string;
  readonly reportedNetPoisha: bigint | null;
  readonly businessEventKey: string | null;
  readonly normalizedPayloadHash?: string | null;
}

export interface OfflineImportPipelineInput {
  readonly organizationId: string;
  readonly courierId: string;
  readonly courierMerchantAccountRef?: string | null;
  readonly sourceFilename: string;
  readonly content: Uint8Array | string;
  readonly requestedAdapterId?: string;
  readonly allowSyntheticTestAdapter?: boolean;
  readonly parserLimits?: Partial<CsvParserLimits>;
  /** Authorized tenant+courier shipments for exact consignment matching */
  readonly existingShipments?: readonly AuthorizedShipmentMatchCandidate[];
  /** Previously settled events to catch cross-file duplicates and conflicting re-statements */
  readonly existingSettledEvents?: readonly ExistingSettledEventSnapshot[];
  /** Previously processed file SHA-256 digests in this organization */
  readonly existingProcessedFileHashes?: readonly string[];
}

function normalizeConsignmentKey(value: string): string {
  return value.trim().toLowerCase();
}

function buildPreviewFingerprint(
  fileSha256: string,
  adapterId: string | null,
  adapterVersion: string | null,
  rows: readonly ClassifiedImportRow[],
  fileIssues: readonly CsvValidationIssue[],
): string {
  const canonicalPayload = JSON.stringify({
    fileSha256,
    adapterId,
    adapterVersion,
    fileIssues: fileIssues.map((i) => `${i.severity}:${i.code}:${i.rowNumber ?? ""}`),
    rows: rows.map((r) => ({
      rowNumber: r.row.rowNumber,
      classification: r.classification,
      consignmentRef: r.row.consignmentRef,
      statementRef: r.row.statementRef,
      reportedStatus: r.row.reportedStatus,
      grossCodPoisha: r.row.courierReported.grossCodPoisha?.toString() ?? null,
      deliveryFeePoisha: r.row.courierReported.deliveryFeePoisha?.toString() ?? null,
      returnFeePoisha: r.row.courierReported.returnFeePoisha?.toString() ?? null,
      otherFeePoisha: r.row.courierReported.otherFeePoisha?.toString() ?? null,
      adjustmentPoisha: r.row.courierReported.adjustmentPoisha?.toString() ?? null,
      netSettlementPoisha: r.row.courierReported.netSettlementPoisha?.toString() ?? null,
      matchedShipmentId: r.matchedShipmentId,
    })),
  });
  return computeBufferSha256(canonicalPayload);
}

function summarizePreview(
  rows: readonly ClassifiedImportRow[],
  fileIssues: readonly CsvValidationIssue[],
): ImportPreviewSummary {
  let validMatchedCount = 0;
  let validUnmatchedCount = 0;
  let ambiguousMatchCount = 0;
  let duplicateInFileCount = 0;
  let duplicateExistingEventCount = 0;
  let conflictingSourceDataCount = 0;
  let invalidCount = 0;
  let unsupportedFormatCount = 0;
  let blockingErrorCount = fileIssues.filter((i) => i.severity === "ERROR").length;
  let warningCount = fileIssues.filter((i) => i.severity === "WARNING").length;

  for (const r of rows) {
    switch (r.classification) {
      case "VALID_MATCHED":
        validMatchedCount += 1;
        break;
      case "VALID_UNMATCHED":
        validUnmatchedCount += 1;
        break;
      case "AMBIGUOUS_MATCH":
        ambiguousMatchCount += 1;
        break;
      case "DUPLICATE_IN_FILE":
        duplicateInFileCount += 1;
        break;
      case "DUPLICATE_EXISTING_EVENT":
        duplicateExistingEventCount += 1;
        break;
      case "CONFLICTING_SOURCE_DATA":
        conflictingSourceDataCount += 1;
        break;
      case "INVALID":
        invalidCount += 1;
        break;
      case "UNSUPPORTED_FORMAT":
        unsupportedFormatCount += 1;
        break;
    }
    for (const issue of r.row.issues) {
      if (issue.severity === "ERROR") blockingErrorCount += 1;
      else warningCount += 1;
    }
  }

  return {
    totalDataRows: rows.length,
    validMatchedCount,
    validUnmatchedCount,
    ambiguousMatchCount,
    duplicateInFileCount,
    duplicateExistingEventCount,
    conflictingSourceDataCount,
    invalidCount,
    unsupportedFormatCount,
    blockingErrorCount,
    warningCount,
  };
}

/**
 * Classifies normalized rows strictly using authorized (organizationId, courierId, exact consignmentRef).
 * Never uses customer names, phone numbers, or fuzzy/approximate string matching.
 */
export function classifyAndMatchNormalizedRows(options: {
  readonly organizationId: string;
  readonly courierId: string;
  readonly courierMerchantAccountRef?: string | null;
  readonly normalizedRows: readonly CanonicalSettlementRow[];
  readonly existingShipments: readonly AuthorizedShipmentMatchCandidate[];
  readonly existingSettledEvents: readonly ExistingSettledEventSnapshot[];
}): readonly ClassifiedImportRow[] {
  // Scope candidate pool strictly to authorized (organizationId, courierId)
  const shipmentsByConsignment = new Map<
    string,
    AuthorizedShipmentMatchCandidate[]
  >();
  for (const cand of options.existingShipments) {
    if (
      cand.organizationId !== options.organizationId ||
      cand.courierId !== options.courierId
    ) {
      continue;
    }
    const key = normalizeConsignmentKey(cand.consignmentId);
    const list = shipmentsByConsignment.get(key) ?? [];
    list.push(cand);
    shipmentsByConsignment.set(key, list);
  }

  const settledByConsignment = new Map<
    string,
    ExistingSettledEventSnapshot[]
  >();
  const settledByEventKey = new Map<string, ExistingSettledEventSnapshot>();
  for (const ev of options.existingSettledEvents) {
    if (
      ev.organizationId !== options.organizationId ||
      ev.courierId !== options.courierId
    ) {
      continue;
    }
    const key = normalizeConsignmentKey(ev.consignmentId);
    const list = settledByConsignment.get(key) ?? [];
    list.push(ev);
    settledByConsignment.set(key, list);
    if (ev.businessEventKey) {
      settledByEventKey.set(ev.businessEventKey, ev);
    }
  }

  const seenInFileByConsignment = new Map<string, CanonicalSettlementRow>();
  const results: ClassifiedImportRow[] = [];

  for (const row of options.normalizedRows) {
    const matchNotes: string[] = [];
    const hasBlockingError = row.issues.some((i) => i.severity === "ERROR");

    if (hasBlockingError || !row.consignmentRef) {
      results.push({
        row,
        classification: "INVALID",
        matchedShipmentId: null,
        matchedOrderId: null,
        matchedOrderExpectedCodPoisha: null,
        conflictingExistingBatchRef: null,
        requiresManualReview: true,
        matchNotes: ["Row failed structural or financial validation."],
      });
      continue;
    }

    const consignmentKey = normalizeConsignmentKey(row.consignmentRef);

    // 1. Detect duplicate consignment within the same CSV file
    const priorInFile = seenInFileByConsignment.get(consignmentKey);
    if (priorInFile) {
      const sameNet =
        priorInFile.courierReported.netSettlementPoisha ===
        row.courierReported.netSettlementPoisha;
      const sameStatus = priorInFile.reportedStatus === row.reportedStatus;
      const classification: ImportRowClassification =
        sameNet && sameStatus ? "DUPLICATE_IN_FILE" : "CONFLICTING_SOURCE_DATA";
      matchNotes.push(
        sameNet && sameStatus
          ? `Duplicate consignment "${row.consignmentRef}" already appeared on row ${priorInFile.rowNumber}.`
          : `Conflicting duplicate consignment "${row.consignmentRef}" differs from row ${priorInFile.rowNumber}.`,
      );
      results.push({
        row,
        classification,
        matchedShipmentId: null,
        matchedOrderId: null,
        matchedOrderExpectedCodPoisha: null,
        conflictingExistingBatchRef: null,
        requiresManualReview: true,
        matchNotes,
      });
      continue;
    }
    seenInFileByConsignment.set(consignmentKey, row);

    // 2. Merchant account identity verification when both courier profile & CSV specify one
    if (
      options.courierMerchantAccountRef &&
      row.merchantAccountRef &&
      options.courierMerchantAccountRef.trim().toLowerCase() !==
        row.merchantAccountRef.trim().toLowerCase()
    ) {
      results.push({
        row,
        classification: "AMBIGUOUS_MATCH",
        matchedShipmentId: null,
        matchedOrderId: null,
        matchedOrderExpectedCodPoisha: null,
        conflictingExistingBatchRef: null,
        requiresManualReview: true,
        matchNotes: [
          `Row merchant_account_ref "${row.merchantAccountRef}" does not match configured courier merchant ref "${options.courierMerchantAccountRef}".`,
        ],
      });
      continue;
    }

    // 3. Detect cross-file duplicate business events OR conflicting re-statements
    if (row.businessEventKey && settledByEventKey.has(row.businessEventKey)) {
      const priorEvent = settledByEventKey.get(row.businessEventKey)!;
      const sameNet =
        priorEvent.reportedNetPoisha !== null &&
        priorEvent.reportedNetPoisha === row.courierReported.netSettlementPoisha;
      results.push({
        row,
        classification: sameNet
          ? "DUPLICATE_EXISTING_EVENT"
          : "CONFLICTING_SOURCE_DATA",
        matchedShipmentId: priorEvent.shipmentId,
        matchedOrderId: null,
        matchedOrderExpectedCodPoisha: null,
        conflictingExistingBatchRef: priorEvent.settlementBatchRef,
        requiresManualReview: true,
        matchNotes: [
          sameNet
            ? `Business event already imported/settled in "${priorEvent.settlementBatchRef}".`
            : `Business event already imported/settled in "${priorEvent.settlementBatchRef}" with DIFFERENT financial values; conflicting source data blocked.`,
        ],
      });
      continue;
    }

    const priorSettledForConsignment =
      settledByConsignment.get(consignmentKey) ?? [];
    if (priorSettledForConsignment.length > 0) {
      const prior = priorSettledForConsignment[0]!;
      const sameNet =
        prior.reportedNetPoisha !== null &&
        prior.reportedNetPoisha === row.courierReported.netSettlementPoisha;
      results.push({
        row,
        classification: sameNet
          ? "DUPLICATE_EXISTING_EVENT"
          : "CONFLICTING_SOURCE_DATA",
        matchedShipmentId: prior.shipmentId,
        matchedOrderId: null,
        matchedOrderExpectedCodPoisha: null,
        conflictingExistingBatchRef: prior.settlementBatchRef,
        requiresManualReview: true,
        matchNotes: [
          sameNet
            ? `Consignment "${row.consignmentRef}" was already settled in batch "${prior.settlementBatchRef}" with identical net amount.`
            : `Consignment "${row.consignmentRef}" was already settled in batch "${prior.settlementBatchRef}" with a DIFFERENT net amount; manual review required (no silent overwrite).`,
        ],
      });
      continue;
    }

    // 4. Exact authorized shipment lookup on (organizationId, courierId, exact consignmentRef)
    const candidates = shipmentsByConsignment.get(consignmentKey) ?? [];
    if (candidates.length === 0) {
      results.push({
        row,
        classification: "VALID_UNMATCHED",
        matchedShipmentId: null,
        matchedOrderId: null,
        matchedOrderExpectedCodPoisha: null,
        conflictingExistingBatchRef: null,
        requiresManualReview: true,
        matchNotes: [
          `No existing shipment found for courier with exact consignment "${row.consignmentRef}".`,
        ],
      });
      continue;
    }

    if (candidates.length > 1) {
      results.push({
        row,
        classification: "AMBIGUOUS_MATCH",
        matchedShipmentId: null,
        matchedOrderId: null,
        matchedOrderExpectedCodPoisha: null,
        conflictingExistingBatchRef: null,
        requiresManualReview: true,
        matchNotes: [
          `Multiple shipment candidates (${candidates.length}) matched consignment "${row.consignmentRef}"; automatic matching refused.`,
        ],
      });
      continue;
    }

    const matched = candidates[0]!;

    // 5. Check arithmetic self-consistency conflict inside courier's own reported row
    const hasNetArithmeticConflict = row.issues.some(
      (i) => i.code === "COURIER_NET_ARITHMETIC_MISMATCH",
    );
    if (hasNetArithmeticConflict) {
      results.push({
        row,
        classification: "CONFLICTING_SOURCE_DATA",
        matchedShipmentId: matched.shipmentId,
        matchedOrderId: matched.orderId,
        matchedOrderExpectedCodPoisha: matched.orderExpectedCodPoisha,
        conflictingExistingBatchRef: null,
        requiresManualReview: true,
        matchNotes: [
          "Matched shipment, but courier-reported net does not equal reported COD minus fees plus adjustments.",
        ],
      });
      continue;
    }

    results.push({
      row,
      classification: "VALID_MATCHED",
      matchedShipmentId: matched.shipmentId,
      matchedOrderId: matched.orderId,
      matchedOrderExpectedCodPoisha: matched.orderExpectedCodPoisha,
      conflictingExistingBatchRef: null,
      requiresManualReview: false,
      matchNotes: [
        `Matched shipment ${matched.shipmentId} by exact consignment "${row.consignmentRef}".`,
      ],
    });
  }

  return results;
}

/**
 * End-to-end 100% offline CSV import parse -> validate -> normalize -> match preview pipeline.
 * Performs ZERO database writes and ZERO network calls.
 */
export function runOfflineCsvImportPipeline(
  input: OfflineImportPipelineInput,
): CanonicalImportPreview {
  const parsed = parseCsvOffline(input.content, input.parserLimits);
  const fileIssues: CsvValidationIssue[] = [...parsed.issues];

  // Check exact-file SHA-256 duplicate (necessary first layer, but NOT complete business dedupe!)
  if (
    input.existingProcessedFileHashes &&
    input.existingProcessedFileHashes.includes(parsed.fileSha256)
  ) {
    fileIssues.push({
      severity: "ERROR",
      code: "DUPLICATE_FILE_SHA256",
      field: null,
      rowNumber: null,
      message:
        "An identical CSV file (matching SHA-256 fingerprint) has already been processed in this workspace.",
    });
  }

  if (!parsed.ok) {
    const emptyRows: ClassifiedImportRow[] = [];
    const summary = summarizePreview(emptyRows, fileIssues);
    return {
      sourceFilename: input.sourceFilename,
      fileSha256: parsed.fileSha256,
      byteSize: parsed.byteSize,
      hadUtf8Bom: parsed.hadUtf8Bom,
      adapterId: null,
      adapterVersion: null,
      adapterValidationStatus: "UNSUPPORTED",
      organizationId: input.organizationId,
      courierId: input.courierId,
      rows: emptyRows,
      fileIssues,
      summary,
      previewFingerprint: buildPreviewFingerprint(
        parsed.fileSha256,
        null,
        null,
        emptyRows,
        fileIssues,
      ),
    };
  }

  const adapterRes = resolveCsvAdapter({
    requestedAdapterId: input.requestedAdapterId,
    normalizedHeaders: parsed.normalizedHeaders,
    allowSyntheticTestAdapter: input.allowSyntheticTestAdapter,
  });

  if (!adapterRes.ok) {
    fileIssues.push({
      severity: "ERROR",
      code: adapterRes.code,
      field: null,
      rowNumber: 1,
      message: adapterRes.message,
    });
    const unsupportedRows: ClassifiedImportRow[] = parsed.rows.map((r) => ({
      row: {
        rowNumber: r.rowNumber,
        consignmentRef: null,
        merchantAccountRef: null,
        statementRef: null,
        reportedStatus: null,
        statusDate: null,
        settlementDate: null,
        periodStart: null,
        periodEnd: null,
        currencyCode: "BDT",
        courierReported: {
          grossCodPoisha: null,
          deliveryFeePoisha: null,
          returnFeePoisha: null,
          otherFeePoisha: null,
          adjustmentPoisha: null,
          netSettlementPoisha: null,
        },
        merchantExpected: null,
        provenance: {
          sourceFilename: input.sourceFilename,
          fileSha256: parsed.fileSha256,
          adapterId: input.requestedAdapterId ?? "UNSUPPORTED",
          adapterVersion: "0.0.0",
          rowNumber: r.rowNumber,
          statementRef: null,
          normalizationNotes: [],
          rawFields: { ...r.byHeader },
        },
        businessEventKey: null,
        issues: [],
      },
      classification: "UNSUPPORTED_FORMAT",
      matchedShipmentId: null,
      matchedOrderId: null,
      matchedOrderExpectedCodPoisha: null,
      conflictingExistingBatchRef: null,
      requiresManualReview: true,
      matchNotes: [adapterRes.message],
    }));

    const summary = summarizePreview(unsupportedRows, fileIssues);
    return {
      sourceFilename: input.sourceFilename,
      fileSha256: parsed.fileSha256,
      byteSize: parsed.byteSize,
      hadUtf8Bom: parsed.hadUtf8Bom,
      adapterId: null,
      adapterVersion: null,
      adapterValidationStatus:
        adapterRes.code === "ADAPTER_NOT_VALIDATED"
          ? "NOT_VALIDATED"
          : "UNSUPPORTED",
      organizationId: input.organizationId,
      courierId: input.courierId,
      rows: unsupportedRows,
      fileIssues,
      summary,
      previewFingerprint: buildPreviewFingerprint(
        parsed.fileSha256,
        null,
        null,
        unsupportedRows,
        fileIssues,
      ),
    };
  }

  const { adapter } = adapterRes;
  const headerCheck = adapter.validateHeaders(parsed.normalizedHeaders);
  fileIssues.push(...headerCheck.issues);

  if (!headerCheck.matched) {
    const emptyRows: ClassifiedImportRow[] = [];
    const summary = summarizePreview(emptyRows, fileIssues);
    return {
      sourceFilename: input.sourceFilename,
      fileSha256: parsed.fileSha256,
      byteSize: parsed.byteSize,
      hadUtf8Bom: parsed.hadUtf8Bom,
      adapterId: adapter.adapterId,
      adapterVersion: adapter.adapterVersion,
      adapterValidationStatus: adapter.validationStatus,
      organizationId: input.organizationId,
      courierId: input.courierId,
      rows: emptyRows,
      fileIssues,
      summary,
      previewFingerprint: buildPreviewFingerprint(
        parsed.fileSha256,
        adapter.adapterId,
        adapter.adapterVersion,
        emptyRows,
        fileIssues,
      ),
    };
  }

  const normalizedRows = parsed.rows.map((parsedRow) =>
    adapter.normalizeRow({
      sourceFilename: input.sourceFilename,
      fileSha256: parsed.fileSha256,
      parsedRow,
    }),
  );

  const classifiedRows = classifyAndMatchNormalizedRows({
    organizationId: input.organizationId,
    courierId: input.courierId,
    courierMerchantAccountRef: input.courierMerchantAccountRef,
    normalizedRows,
    existingShipments: input.existingShipments ?? [],
    existingSettledEvents: input.existingSettledEvents ?? [],
  });

  const summary = summarizePreview(classifiedRows, fileIssues);
  return {
    sourceFilename: input.sourceFilename,
    fileSha256: parsed.fileSha256,
    byteSize: parsed.byteSize,
    hadUtf8Bom: parsed.hadUtf8Bom,
    adapterId: adapter.adapterId,
    adapterVersion: adapter.adapterVersion,
    adapterValidationStatus: adapter.validationStatus,
    organizationId: input.organizationId,
    courierId: input.courierId,
    rows: classifiedRows,
    fileIssues,
    summary,
    previewFingerprint: buildPreviewFingerprint(
      parsed.fileSha256,
      adapter.adapterId,
      adapter.adapterVersion,
      classifiedRows,
      fileIssues,
    ),
  };
}
