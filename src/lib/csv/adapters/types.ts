import type {
  CanonicalSettlementRow,
  CsvValidationIssue,
} from "../canonical-model.ts";
import type { ParsedCsvRow } from "../parser.ts";

export type AdapterValidationStatus = "SYNTHETIC_TEST_ONLY" | "NOT_VALIDATED";

export interface AdapterColumnMappingEntry {
  readonly sourceHeader: string;
  readonly canonicalField: string;
  readonly required: boolean;
  readonly financialSemantics: string;
}

export interface AdapterNormalizationContext {
  readonly sourceFilename: string;
  readonly fileSha256: string;
  readonly parsedRow: ParsedCsvRow;
}

export interface CourierCsvAdapter {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly validationStatus: AdapterValidationStatus;
  readonly supportedFormatLabel: string;
  readonly description: string;
  readonly requiredHeaders: readonly string[];
  readonly optionalHeaders: readonly string[];
  readonly columnMapping: readonly AdapterColumnMappingEntry[];
  /**
   * Checks whether the normalized lowercase CSV header set matches this adapter's required columns.
   */
  validateHeaders(
    normalizedHeaders: readonly string[],
  ): {
    readonly matched: boolean;
    readonly missingRequiredHeaders: readonly string[];
    readonly unknownHeaders: readonly string[];
    readonly issues: readonly CsvValidationIssue[];
  };
  /**
   * Normalizes one parsed CSV row into a courier-independent CanonicalSettlementRow.
   */
  normalizeRow(ctx: AdapterNormalizationContext): CanonicalSettlementRow;
}

export interface UnvalidatedCourierPlaceholder {
  readonly courierName: string;
  readonly adapterId: string;
  readonly validationStatus: "NOT_VALIDATED";
  readonly blockingReason: string;
}
