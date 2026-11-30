/**
 * Courier-Independent Canonical CSV Import Data Model (Step 08A)
 *
 * Strictly separates:
 *  1. Merchant order/shipment records (source of truth for expected COD)
 *  2. Independently calculated expected settlement (never copied from courier fees)
 *  3. Courier-reported COD, fees, adjustments, and net settlement
 *  4. Merchant-confirmed bank/MFS receipts (never inferred from CSV delivery status)
 *  5. Raw source row & file provenance
 *
 * All monetary amounts use exact PostgreSQL-compatible bigint poisha (1 BDT = 100 poisha),
 * with `null` explicitly representing a MISSING value (distinct from `0n` explicit zero).
 */

export const CANONICAL_SHIPMENT_STATUSES = [
  "DISPATCHED",
  "DELIVERED",
  "PARTIAL_DELIVERED",
  "RETURNED",
  "CANCELLED",
] as const;

export type CanonicalShipmentStatus =
  (typeof CANONICAL_SHIPMENT_STATUSES)[number];

export type CsvIssueSeverity = "ERROR" | "WARNING";

export interface CsvValidationIssue {
  readonly severity: CsvIssueSeverity;
  readonly code: string;
  readonly field: string | null;
  readonly rowNumber: number | null;
  readonly message: string;
}

export type ImportRowClassification =
  | "VALID_MATCHED"
  | "VALID_UNMATCHED"
  | "AMBIGUOUS_MATCH"
  | "DUPLICATE_IN_FILE"
  | "DUPLICATE_EXISTING_EVENT"
  | "CONFLICTING_SOURCE_DATA"
  | "INVALID"
  | "UNSUPPORTED_FORMAT";

/**
 * Courier-reported financial values from the uploaded statement.
 * `null` means the value was NOT provided in the source file;
 * `0n` means the source explicitly reported zero (0.00 BDT).
 */
export interface CanonicalCourierReportedAmounts {
  readonly grossCodPoisha: bigint | null;
  readonly deliveryFeePoisha: bigint | null;
  readonly returnFeePoisha: bigint | null;
  readonly otherFeePoisha: bigint | null;
  /** Signed: positive credit to merchant, negative deduction/fee */
  readonly adjustmentPoisha: bigint | null;
  /** Signed: may be negative when return/other fees exceed gross COD */
  readonly netSettlementPoisha: bigint | null;
}

/**
 * Independent expected settlement values derived strictly from merchant order data
 * and an agreed merchant-specific fee schedule (never populated by copying courier fees).
 */
export interface CanonicalMerchantExpectedAmounts {
  readonly orderExpectedCodPoisha: bigint;
  readonly expectedDeliveryFeePoisha: bigint | null;
  readonly expectedReturnFeePoisha: bigint | null;
  readonly expectedOtherFeePoisha: bigint | null;
  readonly expectedAdjustmentPoisha: bigint | null;
  readonly expectedNetSettlementPoisha: bigint | null;
  readonly feeScheduleStatus: "NOT_CONFIGURED" | "MERCHANT_AGREED";
}

export interface CanonicalRowProvenance {
  readonly sourceFilename: string;
  readonly fileSha256: string;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly rowNumber: number;
  readonly statementRef: string | null;
  readonly normalizationNotes: readonly string[];
  /** Untrusted verbatim source cell values preserved for audit inspection only */
  readonly rawFields: Readonly<Record<string, string>>;
}

export interface CanonicalSettlementRow {
  readonly rowNumber: number;
  /** Preserved verbatim as string (retains leading zeros such as "00012345") */
  readonly consignmentRef: string | null;
  readonly merchantAccountRef: string | null;
  readonly statementRef: string | null;
  readonly reportedStatus: CanonicalShipmentStatus | null;
  readonly statusDate: string | null;
  readonly settlementDate: string | null;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly currencyCode: "BDT";
  readonly courierReported: CanonicalCourierReportedAmounts;
  readonly merchantExpected: CanonicalMerchantExpectedAmounts | null;
  readonly provenance: CanonicalRowProvenance;
  /** Deterministic business-event identity key independent of file hash */
  readonly businessEventKey: string | null;
  readonly issues: readonly CsvValidationIssue[];
}

export interface ClassifiedImportRow {
  readonly row: CanonicalSettlementRow;
  readonly classification: ImportRowClassification;
  readonly matchedShipmentId: string | null;
  readonly matchedOrderId: string | null;
  readonly matchedOrderExpectedCodPoisha: bigint | null;
  readonly conflictingExistingBatchRef: string | null;
  readonly requiresManualReview: boolean;
  readonly matchNotes: readonly string[];
}

export interface ImportPreviewSummary {
  readonly totalDataRows: number;
  readonly validMatchedCount: number;
  readonly validUnmatchedCount: number;
  readonly ambiguousMatchCount: number;
  readonly duplicateInFileCount: number;
  readonly duplicateExistingEventCount: number;
  readonly conflictingSourceDataCount: number;
  readonly invalidCount: number;
  readonly unsupportedFormatCount: number;
  readonly blockingErrorCount: number;
  readonly warningCount: number;
}

export interface CanonicalImportPreview {
  readonly sourceFilename: string;
  readonly fileSha256: string;
  readonly byteSize: number;
  readonly hadUtf8Bom: boolean;
  readonly adapterId: string | null;
  readonly adapterVersion: string | null;
  readonly adapterValidationStatus: "SYNTHETIC_TEST_ONLY" | "NOT_VALIDATED" | "UNSUPPORTED";
  readonly organizationId: string;
  readonly courierId: string;
  readonly rows: readonly ClassifiedImportRow[];
  readonly fileIssues: readonly CsvValidationIssue[];
  readonly summary: ImportPreviewSummary;
  /** Deterministic SHA-256 fingerprint of normalized preview output for commit freshness checks */
  readonly previewFingerprint: string;
}
