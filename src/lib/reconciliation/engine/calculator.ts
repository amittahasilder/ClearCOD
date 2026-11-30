import {
  PG_BIGINT_MAX,
  PG_BIGINT_MIN,
} from "../../../server/db/poisha.ts";
import {
  resolveSyntheticFeeRule,
  SYNTHETIC_FEE_RULE_PROVIDER_ID,
  SYNTHETIC_FEE_RULE_VERSION,
} from "./synthetic-fee-rules.ts";
import type {
  IndependentExpectedComponents,
  ReconciliationAggregateTotals,
  ReconciliationClassification,
  ReconciliationEngineResult,
  ReconciliationRowInput,
  ReconciliationRowResult,
} from "./types.ts";

const ZERO = BigInt(0);

function isWithinPgBigInt(value: bigint): boolean {
  return value >= PG_BIGINT_MIN && value <= PG_BIGINT_MAX;
}

export type ExpectedNetCalculationResult =
  | {
      readonly ok: true;
      readonly expectedNetPoisha: bigint;
    }
  | {
      readonly ok: false;
      readonly reasonCode: "INVALID_NEGATIVE_CHARGE" | "INTEGER_OVERFLOW";
      readonly message: string;
    };

/**
 * Pure exact-BigInt expected settlement net calculation.
 *
 * Formula:
 *   expectedNet = expectedCod - deliveryFee - returnFee - otherFees + signedAdjustment
 *
 * Rejects negative COD/charges and detects 64-bit PostgreSQL BIGINT overflow.
 */
export function calculateIndependentExpectedNetPoisha(input: {
  readonly expectedCodPoisha: bigint;
  readonly expectedDeliveryFeePoisha: bigint;
  readonly expectedReturnFeePoisha: bigint;
  readonly expectedOtherFeePoisha: bigint | null;
  readonly authorizedAdjustmentPoisha: bigint | null;
}): ExpectedNetCalculationResult {
  if (
    input.expectedCodPoisha < ZERO ||
    input.expectedDeliveryFeePoisha < ZERO ||
    input.expectedReturnFeePoisha < ZERO ||
    (input.expectedOtherFeePoisha !== null && input.expectedOtherFeePoisha < ZERO)
  ) {
    return {
      ok: false,
      reasonCode: "INVALID_NEGATIVE_CHARGE",
      message:
        "Expected COD, delivery fee, return fee, and other charges must be non-negative.",
    };
  }

  const allInputs = [
    input.expectedCodPoisha,
    input.expectedDeliveryFeePoisha,
    input.expectedReturnFeePoisha,
    input.expectedOtherFeePoisha ?? ZERO,
    input.authorizedAdjustmentPoisha ?? ZERO,
  ];
  if (allInputs.some((v) => !isWithinPgBigInt(v))) {
    return {
      ok: false,
      reasonCode: "INTEGER_OVERFLOW",
      message: "One or more calculation inputs exceed PostgreSQL 64-bit BIGINT bounds.",
    };
  }

  const expectedNet =
    input.expectedCodPoisha -
    input.expectedDeliveryFeePoisha -
    input.expectedReturnFeePoisha -
    (input.expectedOtherFeePoisha ?? ZERO) +
    (input.authorizedAdjustmentPoisha ?? ZERO);

  if (!isWithinPgBigInt(expectedNet)) {
    return {
      ok: false,
      reasonCode: "INTEGER_OVERFLOW",
      message: "Calculated expected net settlement exceeds PostgreSQL 64-bit BIGINT bounds.",
    };
  }

  return { ok: true, expectedNetPoisha: expectedNet };
}

export type SignedVarianceResult =
  | {
      readonly ok: true;
      readonly signedVariancePoisha: bigint;
      readonly classification:
        | "MATCHED_AMOUNT"
        | "POSITIVE_VARIANCE"
        | "NEGATIVE_VARIANCE";
    }
  | {
      readonly ok: false;
      readonly reasonCode: "INTEGER_OVERFLOW";
      readonly message: string;
    };

/**
 * Computes signed settlement variance:
 *   signedVariance = expectedNet - courierReportedNet
 *
 * - 0 -> MATCHED_AMOUNT
 * - > 0 -> POSITIVE_VARIANCE (expected exceeds courier-reported; NOT proven lost money)
 * - < 0 -> NEGATIVE_VARIANCE (courier-reported exceeds independent expected)
 */
export function calculateSignedSettlementVariancePoisha(
  expectedNetPoisha: bigint,
  courierReportedNetPoisha: bigint,
): SignedVarianceResult {
  if (!isWithinPgBigInt(expectedNetPoisha) || !isWithinPgBigInt(courierReportedNetPoisha)) {
    return {
      ok: false,
      reasonCode: "INTEGER_OVERFLOW",
      message: "Expected or reported net settlement exceeds PostgreSQL 64-bit BIGINT bounds.",
    };
  }

  const variance = expectedNetPoisha - courierReportedNetPoisha;
  if (!isWithinPgBigInt(variance)) {
    return {
      ok: false,
      reasonCode: "INTEGER_OVERFLOW",
      message: "Signed settlement variance exceeds PostgreSQL 64-bit BIGINT bounds.",
    };
  }

  if (variance === ZERO) {
    return { ok: true, signedVariancePoisha: ZERO, classification: "MATCHED_AMOUNT" };
  }
  if (variance > ZERO) {
    return { ok: true, signedVariancePoisha: variance, classification: "POSITIVE_VARIANCE" };
  }
  return { ok: true, signedVariancePoisha: variance, classification: "NEGATIVE_VARIANCE" };
}

const EMPTY_EXPECTED: IndependentExpectedComponents = {
  expectedCodPoisha: null,
  expectedDeliveryFeePoisha: null,
  expectedReturnFeePoisha: null,
  expectedOtherFeePoisha: null,
  authorizedAdjustmentPoisha: null,
  expectedNetPoisha: null,
};

function sumOptionalBigInt(values: readonly (bigint | null)[]): bigint | null {
  let hasValue = false;
  let total = ZERO;
  for (const v of values) {
    if (v !== null) {
      hasValue = true;
      total += v;
    }
  }
  return hasValue ? total : null;
}

/**
 * Reconciles an ordered list of committed `import_source_rows` joined with independent
 * merchant `orders` and `shipments` records.
 *
 * Financial & Integrity Guarantees:
 * - Pure & deterministic: performs ZERO database mutations or side effects.
 * - Prevents duplicate counting across rows using `businessEventKey` and `matchedShipmentId`.
 * - Distinguishes consignment matching from monetary amount matching.
 * - Never reuses courier-reported fees or COD as independent merchant expectations.
 * - Reports incomplete calculations honestly with separate `completeTotals` (null when incomplete)
 *   and clearly labeled `partialSubtotals`.
 */
export function reconcileImportRows(
  inputs: readonly ReconciliationRowInput[],
): ReconciliationEngineResult {
  const seenEventKeys = new Set<string>();
  const seenShipmentIds = new Set<string>();

  let duplicateSkippedCount = 0;
  let matchedAmountCount = 0;
  let positiveVarianceCount = 0;
  let negativeVarianceCount = 0;
  let expectedUnavailableCount = 0;
  let reportedUnavailableCount = 0;
  let reviewRequiredCount = 0;

  // Accumulators ONLY over fully reconciled rows (never double-counted!)
  let sumExpectedCod = ZERO;
  let sumExpectedDelivery = ZERO;
  let sumExpectedReturn = ZERO;
  const expectedOtherList: (bigint | null)[] = [];
  const authAdjList: (bigint | null)[] = [];
  let sumExpectedNet = ZERO;
  let sumReportedNet = ZERO;
  let sumSignedVariance = ZERO;
  let reconciledRowsCount = 0;

  const results: ReconciliationRowResult[] = [];

  for (const row of inputs) {
    const normalizedEventKey = row.businessEventKey.trim().toLowerCase();

    // 1. Prevent duplicate event or duplicate shipment double-counting
    const isDuplicateEvent =
      normalizedEventKey.length > 0 && seenEventKeys.has(normalizedEventKey);
    const isDuplicateShipment =
      row.matchedShipmentId !== null && seenShipmentIds.has(row.matchedShipmentId);

    if (isDuplicateEvent || isDuplicateShipment) {
      duplicateSkippedCount += 1;
      reviewRequiredCount += 1;
      results.push({
        sourceRowId: row.sourceRowId,
        sourceRowNumber: row.sourceRowNumber,
        businessEventKey: row.businessEventKey,
        statementRef: row.statementRef,
        consignmentRef: row.consignmentRef,
        matchedShipmentId: row.matchedShipmentId,
        merchantOrderId: row.merchantOrderId,
        merchantShipmentStatus: row.merchantShipmentStatus,
        courierReportedStatus: row.courierReportedStatus,
        statusDate: row.statusDate,
        settlementDate: row.settlementDate,
        currencyCode: row.currencyCode,
        classification: "REVIEW_REQUIRED",
        reasonCode: "DUPLICATE_BUSINESS_EVENT_IN_RECONCILIATION",
        explanation:
          "Duplicate business event or shipment detected in reconciliation input; excluded from aggregate totals to prevent double-counting.",
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
        ruleCode: null,
        independentExpected: EMPTY_EXPECTED,
        courierReported: row.courierReported,
        signedVariancePoisha: null,
        provenanceNotes: [
          "Excluded from financial totals due to duplicate business event / shipment reference.",
        ],
      });
      continue;
    }

    if (normalizedEventKey.length > 0) {
      seenEventKeys.add(normalizedEventKey);
    }
    if (row.matchedShipmentId !== null) {
      seenShipmentIds.add(row.matchedShipmentId);
    }

    // 2. Check courier-reported net availability first (never treat null as 0!)
    const reportedNet = row.courierReported.netSettlementPoisha;
    if (reportedNet === null) {
      reportedUnavailableCount += 1;
      results.push({
        sourceRowId: row.sourceRowId,
        sourceRowNumber: row.sourceRowNumber,
        businessEventKey: row.businessEventKey,
        statementRef: row.statementRef,
        consignmentRef: row.consignmentRef,
        matchedShipmentId: row.matchedShipmentId,
        merchantOrderId: row.merchantOrderId,
        merchantShipmentStatus: row.merchantShipmentStatus,
        courierReportedStatus: row.courierReportedStatus,
        statusDate: row.statusDate,
        settlementDate: row.settlementDate,
        currencyCode: row.currencyCode,
        classification: "REPORTED_AMOUNT_UNAVAILABLE",
        reasonCode: "MISSING_COURIER_REPORTED_NET",
        explanation:
          "Courier-reported net settlement amount is missing for this row (not coerced to zero).",
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
        ruleCode: null,
        independentExpected: EMPTY_EXPECTED,
        courierReported: row.courierReported,
        signedVariancePoisha: null,
        provenanceNotes: [
          "Cannot compute signed variance because courier-reported net settlement is unavailable.",
        ],
      });
      continue;
    }

    // 3. Resolve independent merchant expectations & synthetic fee rule
    const ruleRes = resolveSyntheticFeeRule({
      adapterId: row.adapterId,
      currencyCode: row.currencyCode,
      courierCode: row.courierCode,
      merchantShipmentStatus: row.merchantShipmentStatus,
      courierReportedStatus: row.courierReportedStatus,
      merchantDataSource: row.merchantDataSource,
      merchantRouteZone: row.merchantRouteZone,
      orderExpectedCodPoisha: row.orderExpectedCodPoisha,
      merchantRecordedCodCollectedPoisha: row.merchantRecordedCodCollectedPoisha,
      merchantAuthorizedAdjustmentPoisha: row.merchantAuthorizedAdjustmentPoisha,
      ruleOverride: row.ruleOverride,
    });

    if (!ruleRes.ok) {
      if (ruleRes.classification === "EXPECTED_AMOUNT_UNAVAILABLE") {
        expectedUnavailableCount += 1;
      } else {
        reviewRequiredCount += 1;
      }

      results.push({
        sourceRowId: row.sourceRowId,
        sourceRowNumber: row.sourceRowNumber,
        businessEventKey: row.businessEventKey,
        statementRef: row.statementRef,
        consignmentRef: row.consignmentRef,
        matchedShipmentId: row.matchedShipmentId,
        merchantOrderId: row.merchantOrderId,
        merchantShipmentStatus: row.merchantShipmentStatus,
        courierReportedStatus: row.courierReportedStatus,
        statusDate: row.statusDate,
        settlementDate: row.settlementDate,
        currencyCode: row.currencyCode,
        classification: ruleRes.classification,
        reasonCode: ruleRes.reasonCode,
        explanation: ruleRes.reasonMessage,
        ruleProviderId: ruleRes.ruleProviderId,
        ruleVersion: ruleRes.ruleVersion,
        ruleCode: ruleRes.ruleCode,
        independentExpected: EMPTY_EXPECTED,
        courierReported: row.courierReported,
        signedVariancePoisha: null,
        provenanceNotes: [ruleRes.reasonMessage],
      });
      continue;
    }

    // 4. Calculate independent expected net in exact bigint poisha
    const expectedCalc = calculateIndependentExpectedNetPoisha({
      expectedCodPoisha: ruleRes.expectedCodPoisha,
      expectedDeliveryFeePoisha: ruleRes.expectedDeliveryFeePoisha,
      expectedReturnFeePoisha: ruleRes.expectedReturnFeePoisha,
      expectedOtherFeePoisha: ruleRes.expectedOtherFeePoisha,
      authorizedAdjustmentPoisha: ruleRes.authorizedAdjustmentPoisha,
    });

    if (!expectedCalc.ok) {
      reviewRequiredCount += 1;
      results.push({
        sourceRowId: row.sourceRowId,
        sourceRowNumber: row.sourceRowNumber,
        businessEventKey: row.businessEventKey,
        statementRef: row.statementRef,
        consignmentRef: row.consignmentRef,
        matchedShipmentId: row.matchedShipmentId,
        merchantOrderId: row.merchantOrderId,
        merchantShipmentStatus: row.merchantShipmentStatus,
        courierReportedStatus: row.courierReportedStatus,
        statusDate: row.statusDate,
        settlementDate: row.settlementDate,
        currencyCode: row.currencyCode,
        classification: "REVIEW_REQUIRED",
        reasonCode: expectedCalc.reasonCode,
        explanation: expectedCalc.message,
        ruleProviderId: ruleRes.ruleProviderId,
        ruleVersion: ruleRes.ruleVersion,
        ruleCode: ruleRes.ruleCode,
        independentExpected: {
          expectedCodPoisha: ruleRes.expectedCodPoisha,
          expectedDeliveryFeePoisha: ruleRes.expectedDeliveryFeePoisha,
          expectedReturnFeePoisha: ruleRes.expectedReturnFeePoisha,
          expectedOtherFeePoisha: ruleRes.expectedOtherFeePoisha,
          authorizedAdjustmentPoisha: ruleRes.authorizedAdjustmentPoisha,
          expectedNetPoisha: null,
        },
        courierReported: row.courierReported,
        signedVariancePoisha: null,
        provenanceNotes: [...ruleRes.provenanceNotes, expectedCalc.message],
      });
      continue;
    }

    // 5. Calculate signed variance = expectedNet - courierReportedNet
    const varCalc = calculateSignedSettlementVariancePoisha(
      expectedCalc.expectedNetPoisha,
      reportedNet,
    );

    if (!varCalc.ok) {
      reviewRequiredCount += 1;
      results.push({
        sourceRowId: row.sourceRowId,
        sourceRowNumber: row.sourceRowNumber,
        businessEventKey: row.businessEventKey,
        statementRef: row.statementRef,
        consignmentRef: row.consignmentRef,
        matchedShipmentId: row.matchedShipmentId,
        merchantOrderId: row.merchantOrderId,
        merchantShipmentStatus: row.merchantShipmentStatus,
        courierReportedStatus: row.courierReportedStatus,
        statusDate: row.statusDate,
        settlementDate: row.settlementDate,
        currencyCode: row.currencyCode,
        classification: "REVIEW_REQUIRED",
        reasonCode: varCalc.reasonCode,
        explanation: varCalc.message,
        ruleProviderId: ruleRes.ruleProviderId,
        ruleVersion: ruleRes.ruleVersion,
        ruleCode: ruleRes.ruleCode,
        independentExpected: {
          expectedCodPoisha: ruleRes.expectedCodPoisha,
          expectedDeliveryFeePoisha: ruleRes.expectedDeliveryFeePoisha,
          expectedReturnFeePoisha: ruleRes.expectedReturnFeePoisha,
          expectedOtherFeePoisha: ruleRes.expectedOtherFeePoisha,
          authorizedAdjustmentPoisha: ruleRes.authorizedAdjustmentPoisha,
          expectedNetPoisha: expectedCalc.expectedNetPoisha,
        },
        courierReported: row.courierReported,
        signedVariancePoisha: null,
        provenanceNotes: [...ruleRes.provenanceNotes, varCalc.message],
      });
      continue;
    }

    const classification: ReconciliationClassification = varCalc.classification;
    let reasonCode = "EXACT_AMOUNT_MATCH";
    let explanation =
      "Independent expected net settlement matches courier-reported net settlement exactly (not confirmation of bank receipt).";

    if (classification === "MATCHED_AMOUNT") {
      matchedAmountCount += 1;
    } else if (classification === "POSITIVE_VARIANCE") {
      positiveVarianceCount += 1;
      reasonCode = "EXPECTED_EXCEEDS_REPORTED";
      explanation =
        "Positive variance: independent expected net exceeds courier-reported net. Requires review (not proven lost money).";
    } else {
      negativeVarianceCount += 1;
      reasonCode = "REPORTED_EXCEEDS_EXPECTED";
      explanation =
        "Negative variance: courier-reported net exceeds independent expected net. Review fee rule or courier credit.";
    }

    // Include ONLY fully reconciled unique rows in aggregate totals
    reconciledRowsCount += 1;
    sumExpectedCod += ruleRes.expectedCodPoisha;
    sumExpectedDelivery += ruleRes.expectedDeliveryFeePoisha;
    sumExpectedReturn += ruleRes.expectedReturnFeePoisha;
    expectedOtherList.push(ruleRes.expectedOtherFeePoisha);
    authAdjList.push(ruleRes.authorizedAdjustmentPoisha);
    sumExpectedNet += expectedCalc.expectedNetPoisha;
    sumReportedNet += reportedNet;
    sumSignedVariance += varCalc.signedVariancePoisha;

    results.push({
      sourceRowId: row.sourceRowId,
      sourceRowNumber: row.sourceRowNumber,
      businessEventKey: row.businessEventKey,
      statementRef: row.statementRef,
      consignmentRef: row.consignmentRef,
      matchedShipmentId: row.matchedShipmentId,
      merchantOrderId: row.merchantOrderId,
      merchantShipmentStatus: row.merchantShipmentStatus,
      courierReportedStatus: row.courierReportedStatus,
      statusDate: row.statusDate,
      settlementDate: row.settlementDate,
      currencyCode: row.currencyCode,
      classification,
      reasonCode,
      explanation,
      ruleProviderId: ruleRes.ruleProviderId,
      ruleVersion: ruleRes.ruleVersion,
      ruleCode: ruleRes.ruleCode,
      independentExpected: {
        expectedCodPoisha: ruleRes.expectedCodPoisha,
        expectedDeliveryFeePoisha: ruleRes.expectedDeliveryFeePoisha,
        expectedReturnFeePoisha: ruleRes.expectedReturnFeePoisha,
        expectedOtherFeePoisha: ruleRes.expectedOtherFeePoisha,
        authorizedAdjustmentPoisha: ruleRes.authorizedAdjustmentPoisha,
        expectedNetPoisha: expectedCalc.expectedNetPoisha,
      },
      courierReported: row.courierReported,
      signedVariancePoisha: varCalc.signedVariancePoisha,
      provenanceNotes: ruleRes.provenanceNotes,
    });
  }

  const totalSourceRows = inputs.length;
  const uniqueBusinessEventRows = totalSourceRows - duplicateSkippedCount;
  const missingInputCount =
    expectedUnavailableCount + reportedUnavailableCount + reviewRequiredCount;
  const isComplete =
    uniqueBusinessEventRows > 0 &&
    reconciledRowsCount === uniqueBusinessEventRows &&
    missingInputCount === 0 &&
    duplicateSkippedCount === 0;

  const aggregatedTotals: ReconciliationAggregateTotals | null =
    reconciledRowsCount > 0
      ? {
          expectedCodPoisha: sumExpectedCod,
          expectedDeliveryFeePoisha: sumExpectedDelivery,
          expectedReturnFeePoisha: sumExpectedReturn,
          expectedOtherFeePoisha: sumOptionalBigInt(expectedOtherList),
          authorizedAdjustmentPoisha: sumOptionalBigInt(authAdjList),
          expectedNetPoisha: sumExpectedNet,
          courierReportedNetPoisha: sumReportedNet,
          signedVariancePoisha: sumSignedVariance,
        }
      : null;

  return {
    ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
    ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
    rows: results,
    summary: {
      totalSourceRows,
      uniqueBusinessEventRows,
      duplicateSkippedCount,
      matchedAmountCount,
      positiveVarianceCount,
      negativeVarianceCount,
      expectedUnavailableCount,
      reportedUnavailableCount,
      reviewRequiredCount,
      missingInputCount,
      reconciledRowsCount,
      isComplete,
      completeTotals: isComplete ? aggregatedTotals : null,
      partialSubtotals: {
        isPartial: !isComplete,
        includedRowsCount: reconciledRowsCount,
        excludedRowsCount: missingInputCount,
        totals: aggregatedTotals,
      },
    },
  };
}
