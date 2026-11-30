import type {
  CanonicalShipmentStatus,
  CsvValidationIssue,
  ImportPreviewSummary,
  ImportRowClassification,
} from "./canonical-model.ts";

export const MAX_CSV_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_MULTIPART_OVERHEAD_BYTES = 128 * 1024; // 128 KiB form-data boundary headroom
export const MAX_MULTIPART_REQUEST_BYTES =
  MAX_CSV_UPLOAD_BYTES + MAX_MULTIPART_OVERHEAD_BYTES;

const FORBIDDEN_FILE_EXTENSIONS = new Set([
  ".zip",
  ".gz",
  ".tgz",
  ".tar",
  ".rar",
  ".7z",
  ".exe",
  ".dll",
  ".bat",
  ".cmd",
  ".ps1",
  ".sh",
  ".msi",
  ".js",
  ".mjs",
  ".cjs",
  ".html",
  ".htm",
  ".svg",
  ".xls",
  ".xlsx",
  ".xlsm",
  ".pdf",
]);

const ALLOWED_CSV_MIME_TYPES = new Set([
  "",
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.ms-excel",
  "application/octet-stream",
]);

export const SYNTHETIC_TEST_V1_SAMPLE_CSV = [
  "statement_ref,consignment_ref,merchant_account_ref,reported_status,status_date,settlement_date,period_start,period_end,gross_cod_bdt,delivery_fee_bdt,return_fee_bdt,other_fee_bdt,adjustment_bdt,net_settlement_bdt,currency,courier_note",
  'SYNTH-STMT-2026-11A,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,2026-11-20,2026-11-27,1500.00,80.00,0.00,0.00,,1420.00,BDT,"Delivered to reception, signed ""OK"""',
  'SYNTH-STMT-2026-11A,00012346,SYNTH-M01,PARTIAL_DELIVERED,2026-11-25,2026-11-28,2026-11-20,2026-11-27,950.50,80.00,0.00,10.00,-15.50,845.00,BDT,"Partial delivery, 1 item returned"',
  'SYNTH-STMT-2026-11A,00012347,SYNTH-M01,RETURNED,2026-11-26,2026-11-28,2026-11-20,2026-11-27,0.00,0.00,60.00,,,-60.00,BDT,"Customer unavailable, parcel returned"',
].join("\n");

/**
 * Sanitizes an untrusted uploaded filename for safe display & metadata reporting.
 * Strips directory paths, control characters, and traversal sequences.
 */
export function sanitizeUploadedFilename(rawName: string): string {
  const withoutDirs = rawName.replace(/^.*[/\\]/, "");
  const cleaned = withoutDirs
    .replace(/[\u0000-\u001F\u007F<>:"|?*]/g, "_")
    .replace(/\.{2,}/g, ".")
    .trim();
  if (!cleaned || cleaned === ".") {
    return "uploaded.csv";
  }
  return cleaned.slice(0, 120);
}

/**
 * Validates file extension, MIME type, and leading magic bytes to reject archives,
 * spreadsheets (.xlsx/.xls), PDFs, and executables before parsing.
 */
export function validateUploadedCsvFile(options: {
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}): { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string } {
  const lowerName = options.filename.trim().toLowerCase();
  const dotIdx = lowerName.lastIndexOf(".");
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : "";

  if (FORBIDDEN_FILE_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      code: "UNSUPPORTED_FILE_TYPE",
      message: `File type "${ext}" is not permitted. Upload a plain UTF-8 .csv file only.`,
    };
  }

  if (ext !== ".csv") {
    return {
      ok: false,
      code: "UNSUPPORTED_FILE_TYPE",
      message: "Only .csv files are accepted for CSV import preview.",
    };
  }

  const normalizedMime = options.mimeType.trim().toLowerCase().split(";")[0]!.trim();
  if (!ALLOWED_CSV_MIME_TYPES.has(normalizedMime)) {
    return {
      ok: false,
      code: "UNSUPPORTED_FILE_TYPE",
      message: `Unsupported MIME type "${normalizedMime}". Upload a plain UTF-8 CSV file.`,
    };
  }

  const b = options.bytes;
  if (b.byteLength === 0) {
    return {
      ok: false,
      code: "EMPTY_FILE",
      message: "Uploaded CSV file is empty.",
    };
  }

  if (b.byteLength > MAX_CSV_UPLOAD_BYTES) {
    return {
      ok: false,
      code: "FILE_TOO_LARGE",
      message: `File exceeds the maximum allowed size of ${MAX_CSV_UPLOAD_BYTES} bytes (5 MiB).`,
    };
  }

  // Reject ZIP/XLSX/DOCX (PK\x03\x04), OLE2 XLS (D0 CF 11 E0), GZIP (1F 8B), PDF (%PDF), PE/ELF binaries
  if (
    (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) ||
    (b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) ||
    (b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b) ||
    (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) ||
    (b.length >= 2 && b[0] === 0x4d && b[1] === 0x5a) ||
    (b.length >= 4 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46)
  ) {
    return {
      ok: false,
      code: "UNSUPPORTED_BINARY_CONTENT",
      message:
        "Binary, archive, executable, or spreadsheet workbook content is not permitted. Upload a plain UTF-8 .csv file.",
    };
  }

  return { ok: true };
}

export interface PreviewCourierReportedAmountsDto {
  readonly grossCodPoisha: string | null;
  readonly grossCodBdt: string | null;
  readonly deliveryFeePoisha: string | null;
  readonly deliveryFeeBdt: string | null;
  readonly returnFeePoisha: string | null;
  readonly returnFeeBdt: string | null;
  readonly otherFeePoisha: string | null;
  readonly otherFeeBdt: string | null;
  readonly adjustmentPoisha: string | null;
  readonly adjustmentBdt: string | null;
  readonly netSettlementPoisha: string | null;
  readonly netSettlementBdt: string | null;
}

export interface PreviewMatchedShipmentDto {
  readonly id: string;
  readonly consignmentId: string;
  readonly status: string;
  readonly orderId: string | null;
  readonly orderExpectedCodPoisha: string | null;
  readonly orderExpectedCodBdt: string | null;
}

export interface PreviewRowDto {
  readonly rowNumber: number;
  readonly classification: ImportRowClassification;
  readonly consignmentRef: string | null;
  readonly merchantAccountRef: string | null;
  readonly statementRef: string | null;
  readonly reportedStatus: CanonicalShipmentStatus | null;
  readonly statusDate: string | null;
  readonly settlementDate: string | null;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly currencyCode: "BDT";
  readonly courierReported: PreviewCourierReportedAmountsDto;
  readonly matchedShipment: PreviewMatchedShipmentDto | null;
  readonly conflictingExistingBatchRef: string | null;
  readonly requiresManualReview: boolean;
  readonly normalizationNotes: readonly string[];
  readonly matchNotes: readonly string[];
  readonly issues: readonly CsvValidationIssue[];
}

export interface PreviewCourierReportedTotalsDto {
  readonly rowsWithAmountsCount: number;
  readonly grossCodPoisha: string | null;
  readonly grossCodBdt: string | null;
  readonly deliveryFeePoisha: string | null;
  readonly deliveryFeeBdt: string | null;
  readonly returnFeePoisha: string | null;
  readonly returnFeeBdt: string | null;
  readonly otherFeePoisha: string | null;
  readonly otherFeeBdt: string | null;
  readonly adjustmentPoisha: string | null;
  readonly adjustmentBdt: string | null;
  readonly netSettlementPoisha: string | null;
  readonly netSettlementBdt: string | null;
}

export interface PreviewMerchantExpectedTotalsDto {
  readonly matchedOrdersCount: number;
  readonly matchedOrdersExpectedCodPoisha: string | null;
  readonly matchedOrdersExpectedCodBdt: string | null;
  readonly expectedNetSettlementPoisha: null;
  readonly expectedNetSettlementBdt: null;
  readonly feeScheduleStatus: "NOT_CONFIGURED";
  readonly explanation: string;
}

export const IMPORT_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export function isValidImportIdempotencyKey(value: string): boolean {
  return IMPORT_IDEMPOTENCY_KEY_PATTERN.test(value.trim());
}

export interface ImportPreviewResponseDto {
  readonly previewOnly: true;
  readonly commitSupported: true;
  readonly commitEligible: boolean;
  readonly commitBlockedReason: string | null;
  readonly confirmationToken: string | null;
  readonly confirmationExpiresAt: string | null;
  readonly recordsPersistedCount: 0;
  readonly developmentTestFormatNotice: string;
  readonly commitBlockedNotice: string;
  readonly businessEventDedupeNotice: string;
  readonly sanitizedFilename: string;
  readonly fileSha256: string;
  readonly byteSize: number;
  readonly hadUtf8Bom: boolean;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly adapterValidationStatus: "SYNTHETIC_TEST_ONLY";
  readonly previewFingerprint: string;
  readonly courier: {
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
    readonly merchantAccountRef: string | null;
    readonly isActive: boolean;
    readonly rowVersion: number;
  };
  readonly summary: ImportPreviewSummary;
  readonly courierReportedTotals: PreviewCourierReportedTotalsDto;
  readonly merchantExpectedTotals: PreviewMerchantExpectedTotalsDto;
  readonly fileIssues: readonly CsvValidationIssue[];
  readonly rows: readonly PreviewRowDto[];
}

export interface ImportCommitReceiptDto {
  readonly importRecordId: string;
  readonly auditLogId: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly sanitizedFilename: string;
  readonly fileSha256: string;
  readonly previewFingerprint: string;
  readonly rowCount: number;
  readonly totalReportedGrossCodPoisha: string;
  readonly totalReportedGrossCodBdt: string;
  readonly totalReportedNetSettlementPoisha: string;
  readonly totalReportedNetSettlementBdt: string;
  readonly processedAt: string;
  readonly idempotentReplay: boolean;
  readonly sourceEvidenceNotice: string;
}

export interface ImportHistoryItemDto {
  readonly id: string;
  readonly importType: string;
  readonly status: string;
  readonly sanitizedFilename: string;
  readonly fileSha256: string;
  readonly byteSize: number | null;
  readonly adapterId: string | null;
  readonly adapterVersion: string | null;
  readonly previewFingerprint: string | null;
  readonly rowCount: number;
  readonly courier: {
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
  } | null;
  readonly uploadedByUserId: string;
  readonly totalReportedGrossCodPoisha: string | null;
  readonly totalReportedGrossCodBdt: string | null;
  readonly totalReportedNetSettlementPoisha: string | null;
  readonly totalReportedNetSettlementBdt: string | null;
  readonly createdAt: string;
  readonly processedAt: string | null;
}

export interface ImportSourceRowDto {
  readonly id: string;
  readonly importRecordId: string;
  readonly sourceRowNumber: number;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly merchantAccountRef: string | null;
  readonly reportedStatus: string;
  readonly statusDate: string;
  readonly settlementDate: string;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly currencyCode: string;
  readonly courierReported: PreviewCourierReportedAmountsDto;
  readonly matchedShipmentId: string;
  readonly matchedShipmentStatus: string | null;
  readonly matchedOrderId: string | null;
  readonly matchedOrderExpectedCodPoisha: string | null;
  readonly matchedOrderExpectedCodBdt: string | null;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly businessEventKey: string;
  readonly normalizedPayloadHash: string;
  readonly createdAt: string;
}
