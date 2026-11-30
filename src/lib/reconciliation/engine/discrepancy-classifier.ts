/**
 * ClearCOD Step 09B — Evidence-Backed Discrepancy Classification & Review Workflow Rules.
 *
 * Pure deterministic TypeScript module with zero database or framework coupling.
 * Strict rules:
 * - MATCHED_AMOUNT rows NEVER create discrepancy cases.
 * - Specific component difference categories are ONLY assigned when BOTH
 *   independent expected and courier-reported evidence exist and confirm it.
 * - Never invents explanations or describes variances as stolen, lost, or recovered money.
 */

import type { ReconciliationRowResult } from "./types.ts";

export const DISCREPANCY_CLASSIFICATIONS = [
  "POSITIVE_VARIANCE",
  "NEGATIVE_VARIANCE",
  "EXPECTED_AMOUNT_UNAVAILABLE",
  "REPORTED_AMOUNT_UNAVAILABLE",
  "REVIEW_REQUIRED",
] as const;

export type DiscrepancyClassification =
  (typeof DISCREPANCY_CLASSIFICATIONS)[number];

export const DISCREPANCY_REASON_CATEGORIES = [
  "COD_DIFFERENCE",
  "DELIVERY_FEE_DIFFERENCE",
  "RETURN_FEE_DIFFERENCE",
  "OTHER_FEE_DIFFERENCE",
  "ADJUSTMENT_DIFFERENCE",
  "MULTIPLE_COMPONENT_DIFFERENCES",
  "MISSING_EVIDENCE",
  "STATUS_MISMATCH",
  "UNEXPLAINED_VARIANCE",
  "OTHER_REVIEW_REASON",
] as const;

export type DiscrepancyReasonCategory =
  (typeof DISCREPANCY_REASON_CATEGORIES)[number];

export const DISCREPANCY_REASON_LABELS: Readonly<
  Record<DiscrepancyReasonCategory, string>
> = {
  COD_DIFFERENCE: "COD Amount Difference",
  DELIVERY_FEE_DIFFERENCE: "Delivery Fee Difference",
  RETURN_FEE_DIFFERENCE: "Return Fee Difference",
  OTHER_FEE_DIFFERENCE: "Other Fee Difference",
  ADJUSTMENT_DIFFERENCE: "Adjustment Difference",
  MULTIPLE_COMPONENT_DIFFERENCES: "Multiple Component Differences",
  MISSING_EVIDENCE: "Missing Independent or Reported Evidence",
  STATUS_MISMATCH: "Merchant vs Courier Status Mismatch",
  UNEXPLAINED_VARIANCE: "Unexplained Variance (Requires Evidence Review)",
  OTHER_REVIEW_REASON: "Other Documented Review Reason",
};

export const DISCREPANCY_REVIEW_STATUSES = [
  "OPEN",
  "IN_REVIEW",
  "REVIEWED",
] as const;

export type DiscrepancyReviewStatus =
  (typeof DISCREPANCY_REVIEW_STATUSES)[number];

export const DISCREPANCY_REVIEW_ACTIONS = [
  "START_REVIEW",
  "ADD_NOTE",
  "UPDATE_CATEGORY",
  "MARK_REVIEWED",
  "REOPEN",
] as const;

export type DiscrepancyReviewAction =
  (typeof DISCREPANCY_REVIEW_ACTIONS)[number];

export const DISCREPANCY_REVIEW_EVENT_TYPES = [
  "CASE_CREATED",
  "REVIEW_STARTED",
  "NOTE_ADDED",
  "CATEGORY_UPDATED",
  "MARKED_REVIEWED",
  "REOPENED",
  "SUPERSEDED",
] as const;

export type DiscrepancyReviewEventType =
  (typeof DISCREPANCY_REVIEW_EVENT_TYPES)[number];

const REASON_CATEGORY_SET = new Set<string>(DISCREPANCY_REASON_CATEGORIES);
const REVIEW_STATUS_SET = new Set<string>(DISCREPANCY_REVIEW_STATUSES);
const REVIEW_ACTION_SET = new Set<string>(DISCREPANCY_REVIEW_ACTIONS);

export function isValidDiscrepancyReasonCategory(
  value: string,
): value is DiscrepancyReasonCategory {
  return REASON_CATEGORY_SET.has(value);
}

export function isValidDiscrepancyReviewStatus(
  value: string,
): value is DiscrepancyReviewStatus {
  return REVIEW_STATUS_SET.has(value);
}

export function isValidDiscrepancyReviewAction(
  value: string,
): value is DiscrepancyReviewAction {
  return REVIEW_ACTION_SET.has(value);
}

export function requiresDiscrepancyCase(
  row: Pick<ReconciliationRowResult, "classification">,
): boolean {
  return row.classification !== "MATCHED_AMOUNT";
}

export interface DetectedDiscrepancyMetadata {
  readonly shouldCreateCase: boolean;
  readonly detectedReasonCategory: DiscrepancyReasonCategory | null;
  readonly missingInputReasons: readonly string[];
}

/**
 * Deterministically inspects independent expected vs courier-reported evidence
 * to derive a non-speculative initial discrepancy reason category and explicit
 * missing-input reasons.
 */
export function detectDiscrepancyEvidence(
  row: ReconciliationRowResult,
): DetectedDiscrepancyMetadata {
  const missingInputReasons: string[] = [];

  if (row.classification === "MATCHED_AMOUNT") {
    return {
      shouldCreateCase: false,
      detectedReasonCategory: null,
      missingInputReasons,
    };
  }

  if (row.classification === "EXPECTED_AMOUNT_UNAVAILABLE") {
    missingInputReasons.push(`${row.reasonCode}: ${row.explanation}`);
    return {
      shouldCreateCase: true,
      detectedReasonCategory: "MISSING_EVIDENCE",
      missingInputReasons,
    };
  }

  if (row.classification === "REPORTED_AMOUNT_UNAVAILABLE") {
    missingInputReasons.push(`${row.reasonCode}: ${row.explanation}`);
    return {
      shouldCreateCase: true,
      detectedReasonCategory: "MISSING_EVIDENCE",
      missingInputReasons,
    };
  }

  if (row.classification === "REVIEW_REQUIRED") {
    if (row.reasonCode.includes("STATUS_MISMATCH")) {
      missingInputReasons.push(`${row.reasonCode}: ${row.explanation}`);
      return {
        shouldCreateCase: true,
        detectedReasonCategory: "STATUS_MISMATCH",
        missingInputReasons,
      };
    }
    if (row.reasonCode.includes("MISSING")) {
      missingInputReasons.push(`${row.reasonCode}: ${row.explanation}`);
      return {
        shouldCreateCase: true,
        detectedReasonCategory: "MISSING_EVIDENCE",
        missingInputReasons,
      };
    }
    return {
      shouldCreateCase: true,
      detectedReasonCategory: "OTHER_REVIEW_REASON",
      missingInputReasons,
    };
  }

  // POSITIVE_VARIANCE or NEGATIVE_VARIANCE:
  // Only classify a specific component difference when independent and reported evidence
  // both exist and cleanly prove that component difference.
  const exp = row.independentExpected;
  const rep = row.courierReported;
  const variance = row.signedVariancePoisha;

  if (variance === null) {
    missingInputReasons.push("VARIANCE_UNAVAILABLE: Signed variance could not be calculated.");
    return {
      shouldCreateCase: true,
      detectedReasonCategory: "MISSING_EVIDENCE",
      missingInputReasons,
    };
  }

  const differingComponents: Array<{
    readonly category: DiscrepancyReasonCategory;
    readonly signedContribution: bigint;
  }> = [];
  let hasAmbiguousNullComponent = false;

  // 1. Gross COD (higher expected COD increases variance)
  if (exp.expectedCodPoisha !== null && rep.grossCodPoisha !== null) {
    const delta = exp.expectedCodPoisha - rep.grossCodPoisha;
    if (delta !== BigInt(0)) {
      differingComponents.push({
        category: "COD_DIFFERENCE",
        signedContribution: delta,
      });
    }
  } else {
    hasAmbiguousNullComponent = true;
  }

  // 2. Delivery Fee (higher courier fee reduces reported net, increasing variance: repFee - expFee)
  if (
    exp.expectedDeliveryFeePoisha !== null &&
    rep.deliveryFeePoisha !== null
  ) {
    const delta = rep.deliveryFeePoisha - exp.expectedDeliveryFeePoisha;
    if (delta !== BigInt(0)) {
      differingComponents.push({
        category: "DELIVERY_FEE_DIFFERENCE",
        signedContribution: delta,
      });
    }
  } else {
    hasAmbiguousNullComponent = true;
  }

  // 3. Return Fee (higher courier return fee increases variance: repReturn - expReturn)
  if (exp.expectedReturnFeePoisha !== null && rep.returnFeePoisha !== null) {
    const delta = rep.returnFeePoisha - exp.expectedReturnFeePoisha;
    if (delta !== BigInt(0)) {
      differingComponents.push({
        category: "RETURN_FEE_DIFFERENCE",
        signedContribution: delta,
      });
    }
  } else {
    hasAmbiguousNullComponent = true;
  }

  // 4. Other Fee (preserve null vs zero: only treat as evidence-backed difference when both present or one is non-zero)
  if (exp.expectedOtherFeePoisha !== null && rep.otherFeePoisha !== null) {
    const delta = rep.otherFeePoisha - exp.expectedOtherFeePoisha;
    if (delta !== BigInt(0)) {
      differingComponents.push({
        category: "OTHER_FEE_DIFFERENCE",
        signedContribution: delta,
      });
    }
  } else if (
    (exp.expectedOtherFeePoisha !== null &&
      exp.expectedOtherFeePoisha !== BigInt(0)) ||
    (rep.otherFeePoisha !== null && rep.otherFeePoisha !== BigInt(0))
  ) {
    hasAmbiguousNullComponent = true;
  }

  // 5. Signed Adjustment (higher expected adjustment increases variance: expAdj - repAdj)
  if (exp.authorizedAdjustmentPoisha !== null && rep.adjustmentPoisha !== null) {
    const delta = exp.authorizedAdjustmentPoisha - rep.adjustmentPoisha;
    if (delta !== BigInt(0)) {
      differingComponents.push({
        category: "ADJUSTMENT_DIFFERENCE",
        signedContribution: delta,
      });
    }
  } else if (
    (exp.authorizedAdjustmentPoisha !== null &&
      exp.authorizedAdjustmentPoisha !== BigInt(0)) ||
    (rep.adjustmentPoisha !== null && rep.adjustmentPoisha !== BigInt(0))
  ) {
    hasAmbiguousNullComponent = true;
  }

  if (hasAmbiguousNullComponent) {
    // Do not guess component cause when nullable evidence is incomplete
    return {
      shouldCreateCase: true,
      detectedReasonCategory: "UNEXPLAINED_VARIANCE",
      missingInputReasons,
    };
  }

  if (
    differingComponents.length === 1 &&
    differingComponents[0]!.signedContribution === variance
  ) {
    return {
      shouldCreateCase: true,
      detectedReasonCategory: differingComponents[0]!.category,
      missingInputReasons,
    };
  }

  if (differingComponents.length > 1) {
    const sumDeltas = differingComponents.reduce(
      (acc, c) => acc + c.signedContribution,
      BigInt(0),
    );
    if (sumDeltas === variance) {
      return {
        shouldCreateCase: true,
        detectedReasonCategory: "MULTIPLE_COMPONENT_DIFFERENCES",
        missingInputReasons,
      };
    }
  }

  return {
    shouldCreateCase: true,
    detectedReasonCategory: "UNEXPLAINED_VARIANCE",
    missingInputReasons,
  };
}
