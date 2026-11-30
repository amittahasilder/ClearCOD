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
  readonly inputFingerprint: string;
  readonly previewToken: string;
  readonly previewExpiresAt: string;
  readonly alreadySavedRunId: string | null;
  readonly alreadySavedRunNumber: number | null;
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
      readonly rowVersion: number;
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

// ---------------------------------------------------------------------------
// Step 09B — Persistent Reconciliation Snapshots & Discrepancy Review DTOs
// ---------------------------------------------------------------------------

export interface ReconciliationRunSummaryDto {
  readonly id: string;
  readonly runNumber: number;
  readonly status: "ACTIVE" | "SUPERSEDED";
  readonly supersededByRunId: string | null;
  readonly supersededAt: string | null;
  readonly isSyntheticTest: boolean;
  readonly eligibleForRealSettlement: boolean;
  readonly importRecordId: string;
  readonly importFilename: string;
  readonly courier: {
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
    readonly rowVersion: number;
  };
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly ruleProviderId: string;
  readonly ruleVersion: string;
  readonly inputFingerprint: string;
  readonly currencyCode: string;
  readonly counts: {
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
    readonly discrepancyCaseCount: number;
  };
  readonly isComplete: boolean;
  readonly completeTotals: {
    readonly expectedNetPoisha: string;
    readonly expectedNetBdt: string;
    readonly courierReportedNetPoisha: string;
    readonly courierReportedNetBdt: string;
    readonly signedVariancePoisha: string;
    readonly signedVarianceBdt: string;
  } | null;
  readonly partialSubtotals: {
    readonly isPartial: boolean;
    readonly includedRowsCount: number;
    readonly excludedRowsCount: number;
    readonly expectedNetPoisha: string | null;
    readonly expectedNetBdt: string | null;
    readonly courierReportedNetPoisha: string | null;
    readonly courierReportedNetBdt: string | null;
    readonly signedVariancePoisha: string | null;
    readonly signedVarianceBdt: string | null;
  };
  readonly createdBy: {
    readonly userId: string;
    readonly fullName: string | null;
    readonly email: string | null;
  };
  readonly createdAt: string;
}

export interface SavedReconciliationResultRowDto extends ReconciliationRowDto {
  readonly id: string;
  readonly matchedShipmentRowVersion: number | null;
  readonly merchantOrderRowVersion: number | null;
  readonly merchantDataSource: string | null;
  readonly merchantRouteZone: string | null;
  readonly missingInputReasons: readonly string[];
  readonly discrepancyCaseId: string | null;
  readonly discrepancyReviewStatus: "OPEN" | "IN_REVIEW" | "REVIEWED" | null;
  readonly discrepancyReasonCategory: string | null;
  readonly isSyntheticTest: boolean;
}

export interface SaveReconciliationRunReceiptDto {
  readonly reconciliationRunId: string;
  readonly runNumber: number;
  readonly status: "ACTIVE" | "SUPERSEDED";
  readonly importRecordId: string;
  readonly inputFingerprint: string;
  readonly ruleProviderId: string;
  readonly ruleVersion: string;
  readonly discrepancyCaseCount: number;
  readonly supersededRunId: string | null;
  readonly auditLogId: string;
  readonly createdAt: string;
  readonly idempotentReplay: boolean;
  readonly isSyntheticTest: true;
  readonly eligibleForRealSettlement: false;
  readonly syntheticTestNotice: string;
}

export interface DiscrepancyCaseSummaryDto {
  readonly id: string;
  readonly reconciliationRunId: string;
  readonly reconciliationRunNumber: number;
  readonly reconciliationRunStatus: "ACTIVE" | "SUPERSEDED";
  readonly reconciliationResultRowId: string;
  readonly importRecordId: string;
  readonly importFilename: string;
  readonly importSourceRowId: string;
  readonly courier: {
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
  };
  readonly matchedShipmentId: string | null;
  readonly businessEventKey: string;
  readonly consignmentRef: string;
  readonly statementRef: string;
  readonly classification:
    | "POSITIVE_VARIANCE"
    | "NEGATIVE_VARIANCE"
    | "EXPECTED_AMOUNT_UNAVAILABLE"
    | "REPORTED_AMOUNT_UNAVAILABLE"
    | "REVIEW_REQUIRED";
  readonly detectedReasonCategory: string;
  readonly reasonCategory: string;
  readonly expectedNetPoisha: string | null;
  readonly expectedNetBdt: string | null;
  readonly courierReportedNetPoisha: string | null;
  readonly courierReportedNetBdt: string | null;
  readonly signedVariancePoisha: string | null;
  readonly signedVarianceBdt: string | null;
  readonly reviewStatus: "OPEN" | "IN_REVIEW" | "REVIEWED";
  readonly latestNote: string | null;
  readonly isSuperseded: boolean;
  readonly supersededAt: string | null;
  readonly isSyntheticTest: boolean;
  readonly eligibleForRealSettlement: boolean;
  readonly rowVersion: number;
  readonly reviewedAt: string | null;
  readonly reopenedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DiscrepancyReviewEventDto {
  readonly id: string;
  readonly eventType:
    | "CASE_CREATED"
    | "REVIEW_STARTED"
    | "NOTE_ADDED"
    | "CATEGORY_UPDATED"
    | "MARKED_REVIEWED"
    | "REOPENED"
    | "SUPERSEDED";
  readonly fromStatus: "OPEN" | "IN_REVIEW" | "REVIEWED" | null;
  readonly toStatus: "OPEN" | "IN_REVIEW" | "REVIEWED";
  readonly fromReasonCategory: string | null;
  readonly toReasonCategory: string;
  readonly note: string | null;
  readonly caseRowVersion: number;
  readonly actor: {
    readonly userId: string;
    readonly fullName: string | null;
    readonly email: string | null;
  };
  readonly createdAt: string;
}

export interface DiscrepancyCaseDetailDto extends DiscrepancyCaseSummaryDto {
  readonly syntheticTestNotice: string;
  readonly varianceInterpretationNotice: string;
  readonly paymentDisclaimerNotice: string;
  readonly reviewNonFinancialNotice: string;
  readonly calculationEvidence: SavedReconciliationResultRowDto;
  readonly runProvenance: {
    readonly id: string;
    readonly runNumber: number;
    readonly status: "ACTIVE" | "SUPERSEDED";
    readonly inputFingerprint: string;
    readonly adapterId: string;
    readonly adapterVersion: string;
    readonly ruleProviderId: string;
    readonly ruleVersion: string;
    readonly createdAt: string;
  };
  readonly reviewEvents: readonly DiscrepancyReviewEventDto[];
}
