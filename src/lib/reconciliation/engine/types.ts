/**
 * ClearCOD Step 09A — Independent COD Reconciliation Engine Types.
 *
 * Pure TypeScript domain contracts with zero database or framework coupling.
 * All monetary fields inside the engine use exact bigint integer poisha (1 BDT = 100 poisha),
 * and serialized DTOs use exact integer poisha strings + formatted decimal BDT strings.
 */

export type ReconciliationClassification =
  | "MATCHED_AMOUNT"
  | "POSITIVE_VARIANCE"
  | "NEGATIVE_VARIANCE"
  | "EXPECTED_AMOUNT_UNAVAILABLE"
  | "REPORTED_AMOUNT_UNAVAILABLE"
  | "REVIEW_REQUIRED";

export interface IndependentExpectedComponents {
  readonly expectedCodPoisha: bigint | null;
  readonly expectedDeliveryFeePoisha: bigint | null;
  readonly expectedReturnFeePoisha: bigint | null;
  readonly expectedOtherFeePoisha: bigint | null;
  readonly authorizedAdjustmentPoisha: bigint | null;
  readonly expectedNetPoisha: bigint | null;
}

export interface CourierReportedComponents {
  readonly grossCodPoisha: bigint | null;
  readonly deliveryFeePoisha: bigint | null;
  readonly returnFeePoisha: bigint | null;
  readonly otherFeePoisha: bigint | null;
  readonly adjustmentPoisha: bigint | null;
  readonly netSettlementPoisha: bigint | null;
}

/**
 * Optional deterministic synthetic fee-rule override for unit testing specific
 * synthetic rate schedules (e.g. demo example BDT 2,830 vs BDT 2,810).
 * Never accepted from untrusted browser input.
 */
export interface SyntheticTestRuleOverride {
  readonly ruleCode: string;
  readonly ruleVersion?: string;
  readonly deliveryFeePoisha: bigint | null;
  readonly returnFeePoisha: bigint | null;
  readonly otherFeePoisha: bigint | null;
  readonly requireExplicitOtherFee?: boolean;
}

export interface SyntheticFeeRuleInput {
  readonly adapterId: string;
  readonly currencyCode: string;
  readonly courierCode: string;
  readonly merchantShipmentStatus: string | null;
  readonly courierReportedStatus: string;
  readonly merchantDataSource: string | null;
  readonly merchantRouteZone: string | null;
  readonly orderExpectedCodPoisha: bigint | null;
  readonly merchantRecordedCodCollectedPoisha: bigint | null;
  readonly merchantAuthorizedAdjustmentPoisha: bigint | null;
  readonly ruleOverride?: SyntheticTestRuleOverride;
}

export type SyntheticFeeRuleResolution =
  | {
      readonly ok: true;
      readonly ruleProviderId: "SYNTHETIC_FEE_RULES_V1";
      readonly ruleVersion: string;
      readonly ruleCode: string;
      readonly ruleDescription: string;
      readonly expectedCodPoisha: bigint;
      readonly expectedDeliveryFeePoisha: bigint;
      readonly expectedReturnFeePoisha: bigint;
      readonly expectedOtherFeePoisha: bigint | null;
      readonly authorizedAdjustmentPoisha: bigint | null;
      readonly requireExplicitOtherFee: boolean;
      readonly provenanceNotes: readonly string[];
    }
  | {
      readonly ok: false;
      readonly ruleProviderId: "SYNTHETIC_FEE_RULES_V1";
      readonly ruleVersion: string;
      readonly ruleCode: string | null;
      readonly classification: "EXPECTED_AMOUNT_UNAVAILABLE" | "REVIEW_REQUIRED";
      readonly reasonCode: string;
      readonly reasonMessage: string;
    };

export interface ReconciliationRowInput {
  readonly sourceRowId: string;
  readonly sourceRowNumber: number;
  readonly businessEventKey: string;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly statusDate: string;
  readonly settlementDate: string;
  readonly currencyCode: string;
  readonly matchedShipmentId: string | null;
  readonly merchantOrderId: string | null;
  readonly courierCode: string;
  readonly merchantShipmentStatus: string | null;
  readonly merchantDataSource: string | null;
  readonly merchantRouteZone: string | null;
  readonly orderExpectedCodPoisha: bigint | null;
  readonly merchantRecordedCodCollectedPoisha: bigint | null;
  readonly merchantAuthorizedAdjustmentPoisha: bigint | null;
  readonly courierReportedStatus: string;
  readonly courierReported: CourierReportedComponents;
  readonly ruleOverride?: SyntheticTestRuleOverride;
}

export interface ReconciliationRowResult {
  readonly sourceRowId: string;
  readonly sourceRowNumber: number;
  readonly businessEventKey: string;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly matchedShipmentId: string | null;
  readonly merchantOrderId: string | null;
  readonly merchantShipmentStatus: string | null;
  readonly courierReportedStatus: string;
  readonly statusDate: string;
  readonly settlementDate: string;
  readonly currencyCode: string;
  readonly classification: ReconciliationClassification;
  readonly reasonCode: string;
  readonly explanation: string;
  readonly ruleProviderId: string;
  readonly ruleVersion: string;
  readonly ruleCode: string | null;
  readonly independentExpected: IndependentExpectedComponents;
  readonly courierReported: CourierReportedComponents;
  readonly signedVariancePoisha: bigint | null;
  readonly provenanceNotes: readonly string[];
}

export interface ReconciliationAggregateTotals {
  readonly expectedCodPoisha: bigint;
  readonly expectedDeliveryFeePoisha: bigint;
  readonly expectedReturnFeePoisha: bigint;
  readonly expectedOtherFeePoisha: bigint | null;
  readonly authorizedAdjustmentPoisha: bigint | null;
  readonly expectedNetPoisha: bigint;
  readonly courierReportedNetPoisha: bigint;
  readonly signedVariancePoisha: bigint;
}

export interface ReconciliationSummaryResult {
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
  /** Non-null ONLY when 100% of rows reconciled cleanly with zero missing inputs or duplicates */
  readonly completeTotals: ReconciliationAggregateTotals | null;
  /** Explicit partial subtotals over reconciledRowsCount rows (never presented as complete totals when !isComplete) */
  readonly partialSubtotals: {
    readonly isPartial: boolean;
    readonly includedRowsCount: number;
    readonly excludedRowsCount: number;
    readonly totals: ReconciliationAggregateTotals | null;
  };
}

export interface ReconciliationEngineResult {
  readonly ruleProviderId: "SYNTHETIC_FEE_RULES_V1";
  readonly ruleVersion: string;
  readonly rows: readonly ReconciliationRowResult[];
  readonly summary: ReconciliationSummaryResult;
}

// ---------------------------------------------------------------------------
// Serialized JSON API DTOs (Exact Decimal-String Serialization)
// ---------------------------------------------------------------------------

export interface NullableMoneyDto {
  readonly poisha: string | null;
  readonly bdt: string | null;
}

export interface ReconciliationExpectedAmountsDto {
  readonly expectedCodPoisha: string | null;
  readonly expectedCodBdt: string | null;
  readonly expectedDeliveryFeePoisha: string | null;
  readonly expectedDeliveryFeeBdt: string | null;
  readonly expectedReturnFeePoisha: string | null;
  readonly expectedReturnFeeBdt: string | null;
  readonly expectedOtherFeePoisha: string | null;
  readonly expectedOtherFeeBdt: string | null;
  readonly authorizedAdjustmentPoisha: string | null;
  readonly authorizedAdjustmentBdt: string | null;
  readonly expectedNetPoisha: string | null;
  readonly expectedNetBdt: string | null;
}

export interface ReconciliationReportedAmountsDto {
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

export interface ReconciliationRowDto {
  readonly sourceRowId: string;
  readonly sourceRowNumber: number;
  readonly businessEventKey: string;
  readonly statementRef: string;
  readonly consignmentRef: string;
  readonly matchedShipmentId: string | null;
  readonly merchantOrderId: string | null;
  readonly merchantShipmentStatus: string | null;
  readonly courierReportedStatus: string;
  readonly statusDate: string;
  readonly settlementDate: string;
  readonly currencyCode: string;
  readonly classification: ReconciliationClassification;
  readonly reasonCode: string;
  readonly explanation: string;
  readonly ruleProviderId: string;
  readonly ruleVersion: string;
  readonly ruleCode: string | null;
  readonly independentExpected: ReconciliationExpectedAmountsDto;
  readonly courierReported: ReconciliationReportedAmountsDto;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly provenanceNotes: readonly string[];
}

export interface ReconciliationTotalsDto {
  readonly expectedCodPoisha: string;
  readonly expectedCodBdt: string;
  readonly expectedDeliveryFeePoisha: string;
  readonly expectedDeliveryFeeBdt: string;
  readonly expectedReturnFeePoisha: string;
  readonly expectedReturnFeeBdt: string;
  readonly expectedOtherFeePoisha: string | null;
  readonly expectedOtherFeeBdt: string | null;
  readonly authorizedAdjustmentPoisha: string | null;
  readonly authorizedAdjustmentBdt: string | null;
  readonly expectedNetPoisha: string;
  readonly expectedNetBdt: string;
  readonly courierReportedNetPoisha: string;
  readonly courierReportedNetBdt: string;
  readonly signedVariancePoisha: string;
  readonly signedVarianceBdt: string;
}

export interface ReconciliationPreviewResponseDto {
  readonly readOnlyPreview: true;
  readonly recordsPersistedCount: 0;
  readonly syntheticTestNotice: string;
  readonly varianceInterpretationNotice: string;
  readonly paymentDisclaimerNotice: string;
  readonly ruleProviderId: "SYNTHETIC_FEE_RULES_V1";
  readonly ruleVersion: string;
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
    };
  };
  readonly summary: {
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
    readonly completeTotals: ReconciliationTotalsDto | null;
    readonly partialSubtotals: {
      readonly isPartial: boolean;
      readonly includedRowsCount: number;
      readonly excludedRowsCount: number;
      readonly totals: ReconciliationTotalsDto | null;
    };
  };
  readonly pagination: {
    readonly page: number;
    readonly limit: number;
    readonly total: number;
    readonly totalPages: number;
  };
  readonly rows: readonly ReconciliationRowDto[];
}
