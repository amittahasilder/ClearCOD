import assert from "node:assert/strict";
import test from "node:test";

import {
  ENFORCED_PERMISSIONS,
  roleHasPermission,
} from "../src/lib/rbac/permissions.ts";
import {
  calculateIndependentExpectedNetPoisha,
  calculateSignedSettlementVariancePoisha,
  reconcileImportRows,
} from "../src/lib/reconciliation/engine/calculator.ts";
import {
  resolveSyntheticFeeRule,
  SYNTHETIC_FEE_RULE_PROVIDER_ID,
  SYNTHETIC_FEE_RULE_VERSION,
} from "../src/lib/reconciliation/engine/synthetic-fee-rules.ts";
import type { ReconciliationRowInput } from "../src/lib/reconciliation/engine/types.ts";
import {
  formatExactBigIntPoishaToDecimal,
  PG_BIGINT_MAX,
  PG_BIGINT_MIN,
} from "../src/server/db/poisha.ts";
import { evaluateSyntheticImportPolicy } from "../src/server/services/import-preview-policy.ts";

function makeRow(
  overrides: Partial<ReconciliationRowInput> = {},
): ReconciliationRowInput {
  return {
    sourceRowId: "row-1",
    sourceRowNumber: 2,
    businessEventKey: "a".repeat(64),
    statementRef: "SYNTH-STMT-01",
    consignmentRef: "00012345",
    adapterId: "SYNTHETIC_TEST_V1",
    adapterVersion: "1.0.0",
    statusDate: "2026-11-24",
    settlementDate: "2026-11-28",
    currencyCode: "BDT",
    matchedShipmentId: "11111111-1111-4111-8111-111111111111",
    merchantOrderId: "22222222-2222-4222-8222-222222222222",
    courierCode: "SYNTH_EXP",
    merchantShipmentStatus: "DELIVERED",
    merchantDataSource: "MANUAL",
    merchantRouteZone: "DHAKA_SUBURB",
    orderExpectedCodPoisha: BigInt(180_000),
    merchantRecordedCodCollectedPoisha: BigInt(180_000),
    merchantAuthorizedAdjustmentPoisha: null,
    courierReportedStatus: "DELIVERED",
    courierReported: {
      grossCodPoisha: BigInt(180_000),
      deliveryFeePoisha: BigInt(8_000),
      returnFeePoisha: BigInt(0),
      otherFeePoisha: BigInt(0),
      adjustmentPoisha: null,
      netSettlementPoisha: BigInt(172_000),
    },
    ...overrides,
  };
}

test("REC-1: reproduces existing ClearCOD synthetic example (expected net 283000, reported net 281000, signed variance +2000 poisha)", () => {
  const rows: ReconciliationRowInput[] = [
    // Shipment 1: DELIVERED, COD 180000, synthetic DHAKA_SUBURB delivery 8000 -> expected net 172000, reported 170000 (variance +2000)
    makeRow({
      sourceRowId: "demo-1",
      sourceRowNumber: 2,
      businessEventKey: "1".repeat(64),
      consignmentRef: "DEMO-S001",
      matchedShipmentId: "aaaa1111-1111-4111-8111-111111111111",
      merchantRouteZone: "DHAKA_SUBURB",
      orderExpectedCodPoisha: BigInt(180_000),
      merchantRecordedCodCollectedPoisha: BigInt(180_000),
      courierReported: {
        grossCodPoisha: BigInt(180_000),
        deliveryFeePoisha: BigInt(10_000), // courier overcharged 2000 poisha!
        returnFeePoisha: BigInt(0),
        otherFeePoisha: BigInt(0),
        adjustmentPoisha: null,
        netSettlementPoisha: BigInt(170_000),
      },
    }),
    // Shipment 2: DELIVERED, COD 120000, synthetic DHAKA_METRO delivery 6000 -> expected net 114000, reported 114000 (variance 0)
    makeRow({
      sourceRowId: "demo-2",
      sourceRowNumber: 3,
      businessEventKey: "2".repeat(64),
      consignmentRef: "DEMO-S002",
      matchedShipmentId: "aaaa2222-2222-4222-8222-222222222222",
      merchantRouteZone: "DHAKA_METRO",
      orderExpectedCodPoisha: BigInt(120_000),
      merchantRecordedCodCollectedPoisha: BigInt(120_000),
      courierReported: {
        grossCodPoisha: BigInt(120_000),
        deliveryFeePoisha: BigInt(6_000),
        returnFeePoisha: BigInt(0),
        otherFeePoisha: BigInt(0),
        adjustmentPoisha: null,
        netSettlementPoisha: BigInt(114_000),
      },
    }),
    // Shipment 3: RETURNED, COD 0, synthetic DHAKA_METRO return 3000 -> expected net -3000, reported -3000 (variance 0)
    makeRow({
      sourceRowId: "demo-3",
      sourceRowNumber: 4,
      businessEventKey: "3".repeat(64),
      consignmentRef: "DEMO-S003",
      matchedShipmentId: "aaaa3333-3333-4333-8333-333333333333",
      merchantShipmentStatus: "RETURNED",
      courierReportedStatus: "RETURNED",
      merchantRouteZone: "DHAKA_METRO",
      orderExpectedCodPoisha: BigInt(90_000),
      merchantRecordedCodCollectedPoisha: BigInt(0),
      courierReported: {
        grossCodPoisha: BigInt(0),
        deliveryFeePoisha: BigInt(0),
        returnFeePoisha: BigInt(3_000),
        otherFeePoisha: BigInt(0),
        adjustmentPoisha: null,
        netSettlementPoisha: BigInt(-3_000),
      },
    }),
  ];

  const res = reconcileImportRows(rows);
  assert.equal(res.ruleProviderId, SYNTHETIC_FEE_RULE_PROVIDER_ID);
  assert.equal(res.ruleVersion, SYNTHETIC_FEE_RULE_VERSION);
  assert.equal(res.summary.isComplete, true);
  assert.equal(res.summary.missingInputCount, 0);
  assert.equal(res.summary.matchedAmountCount, 2);
  assert.equal(res.summary.positiveVarianceCount, 1);
  assert.equal(res.summary.negativeVarianceCount, 0);

  const totals = res.summary.completeTotals;
  assert.ok(totals);
  assert.equal(totals.expectedCodPoisha, BigInt(300_000));
  assert.equal(totals.expectedDeliveryFeePoisha, BigInt(14_000));
  assert.equal(totals.expectedReturnFeePoisha, BigInt(3_000));
  assert.equal(totals.expectedNetPoisha, BigInt(283_000));
  assert.equal(totals.courierReportedNetPoisha, BigInt(281_000));
  assert.equal(totals.signedVariancePoisha, BigInt(2_000));
  assert.equal(formatExactBigIntPoishaToDecimal(totals.expectedNetPoisha), "2830.00");
  assert.equal(formatExactBigIntPoishaToDecimal(totals.courierReportedNetPoisha), "2810.00");
  assert.equal(formatExactBigIntPoishaToDecimal(totals.signedVariancePoisha), "20.00");
});

test("REC-2: handles DELIVERED, PARTIAL_DELIVERED, RETURNED, signed adjustments, negative nets, and missing fees vs explicit zero", () => {
  const rows: ReconciliationRowInput[] = [
    // Explicit zero fee rule (SYNTHETIC_ZERO_FEE) + signed positive adjustment (+500 poisha)
    makeRow({
      sourceRowId: "zero-fee",
      sourceRowNumber: 2,
      businessEventKey: "a1".repeat(32),
      matchedShipmentId: "11111111-1111-4111-8111-111111111101",
      merchantRouteZone: "SYNTHETIC_ZERO_FEE",
      orderExpectedCodPoisha: BigInt(100_000),
      merchantAuthorizedAdjustmentPoisha: BigInt(500),
      courierReported: {
        grossCodPoisha: BigInt(100_000),
        deliveryFeePoisha: BigInt(0),
        returnFeePoisha: BigInt(0),
        otherFeePoisha: BigInt(0),
        adjustmentPoisha: BigInt(500),
        netSettlementPoisha: BigInt(100_500),
      },
    }),
    // PARTIAL_DELIVERED with independent MANUAL merchant COD 95050, signed negative adjustment -1550, OUTSIDE_DHAKA delivery 12000 -> expected net 81500
    makeRow({
      sourceRowId: "partial-ok",
      sourceRowNumber: 3,
      businessEventKey: "a2".repeat(32),
      matchedShipmentId: "11111111-1111-4111-8111-111111111102",
      merchantShipmentStatus: "PARTIAL_DELIVERED",
      courierReportedStatus: "PARTIAL_DELIVERED",
      merchantDataSource: "MANUAL",
      merchantRouteZone: "OUTSIDE_DHAKA",
      orderExpectedCodPoisha: BigInt(120_000),
      merchantRecordedCodCollectedPoisha: BigInt(95_050),
      merchantAuthorizedAdjustmentPoisha: BigInt(-1_550),
      courierReported: {
        grossCodPoisha: BigInt(95_050),
        deliveryFeePoisha: BigInt(12_000),
        returnFeePoisha: BigInt(0),
        otherFeePoisha: BigInt(0),
        adjustmentPoisha: BigInt(-1_550),
        netSettlementPoisha: BigInt(81_500),
      },
    }),
    // RETURNED with negative net (-6000) vs reported (-4000) -> NEGATIVE_VARIANCE (-2000)
    makeRow({
      sourceRowId: "return-neg-var",
      sourceRowNumber: 4,
      businessEventKey: "a3".repeat(32),
      matchedShipmentId: "11111111-1111-4111-8111-111111111103",
      merchantShipmentStatus: "RETURNED",
      courierReportedStatus: "RETURNED",
      merchantRouteZone: "OUTSIDE_DHAKA",
      orderExpectedCodPoisha: BigInt(80_000),
      merchantRecordedCodCollectedPoisha: BigInt(0),
      courierReported: {
        grossCodPoisha: BigInt(0),
        deliveryFeePoisha: BigInt(0),
        returnFeePoisha: BigInt(4_000),
        otherFeePoisha: BigInt(0),
        adjustmentPoisha: null,
        netSettlementPoisha: BigInt(-4_000),
      },
    }),
  ];

  const res = reconcileImportRows(rows);
  assert.equal(res.summary.isComplete, true);
  assert.equal(res.rows[0]!.classification, "MATCHED_AMOUNT");
  assert.equal(res.rows[0]!.independentExpected.expectedDeliveryFeePoisha, BigInt(0));
  assert.equal(res.rows[0]!.independentExpected.expectedNetPoisha, BigInt(100_500));

  assert.equal(res.rows[1]!.classification, "MATCHED_AMOUNT");
  assert.equal(res.rows[1]!.independentExpected.expectedCodPoisha, BigInt(95_050));
  assert.equal(res.rows[1]!.independentExpected.expectedNetPoisha, BigInt(81_500));

  assert.equal(res.rows[2]!.classification, "NEGATIVE_VARIANCE");
  assert.equal(res.rows[2]!.independentExpected.expectedNetPoisha, BigInt(-6_000));
  assert.equal(res.rows[2]!.signedVariancePoisha, BigInt(-2_000));

  // Missing required fees MUST return EXPECTED_AMOUNT_UNAVAILABLE (never 0!)
  const missingDelivery = resolveSyntheticFeeRule({
    adapterId: "SYNTHETIC_TEST_V1",
    currencyCode: "BDT",
    courierCode: "SYNTH",
    merchantShipmentStatus: "DELIVERED",
    courierReportedStatus: "DELIVERED",
    merchantDataSource: "MANUAL",
    merchantRouteZone: null,
    orderExpectedCodPoisha: BigInt(100_000),
    merchantRecordedCodCollectedPoisha: BigInt(100_000),
    merchantAuthorizedAdjustmentPoisha: null,
    ruleOverride: {
      ruleCode: "MISSING_DELIV",
      deliveryFeePoisha: null,
      returnFeePoisha: BigInt(0),
      otherFeePoisha: BigInt(0),
    },
  });
  assert.equal(missingDelivery.ok, false);
  if (!missingDelivery.ok) {
    assert.equal(missingDelivery.classification, "EXPECTED_AMOUNT_UNAVAILABLE");
    assert.equal(missingDelivery.reasonCode, "MISSING_DELIVERY_FEE_RULE");
  }

  const missingZoneRule = resolveSyntheticFeeRule({
    adapterId: "SYNTHETIC_TEST_V1",
    currencyCode: "BDT",
    courierCode: "SYNTH",
    merchantShipmentStatus: "DELIVERED",
    courierReportedStatus: "DELIVERED",
    merchantDataSource: "MANUAL",
    merchantRouteZone: "SYNTHETIC_MISSING_RULE",
    orderExpectedCodPoisha: BigInt(100_000),
    merchantRecordedCodCollectedPoisha: BigInt(100_000),
    merchantAuthorizedAdjustmentPoisha: null,
  });
  assert.equal(missingZoneRule.ok, false);
  if (!missingZoneRule.ok) {
    assert.equal(missingZoneRule.classification, "EXPECTED_AMOUNT_UNAVAILABLE");
  }
});

test("REC-3: never copies courier-reported fees as expected fees and blocks unvalidated real couriers", () => {
  const row = makeRow({
    merchantRouteZone: "DHAKA_SUBURB", // independent rule = 8000 poisha
    orderExpectedCodPoisha: BigInt(150_000),
    courierReported: {
      grossCodPoisha: BigInt(150_000),
      deliveryFeePoisha: BigInt(50_000), // outrageous courier fee must NEVER be reused!
      returnFeePoisha: BigInt(0),
      otherFeePoisha: BigInt(10_000),
      adjustmentPoisha: null,
      netSettlementPoisha: BigInt(90_000),
    },
  });
  const res = reconcileImportRows([row]);
  const r = res.rows[0]!;
  assert.equal(r.independentExpected.expectedDeliveryFeePoisha, BigInt(8_000));
  assert.equal(r.independentExpected.expectedOtherFeePoisha, BigInt(0));
  assert.equal(r.independentExpected.expectedNetPoisha, BigInt(142_000));
  assert.equal(r.signedVariancePoisha, BigInt(52_000));
  assert.equal(r.classification, "POSITIVE_VARIANCE");

  // Real courier adapters must fail closed with REAL_COURIER_FEE_SCHEDULE_UNVERIFIED
  for (const adapterId of [
    "PATHAO_SETTLEMENT",
    "STEADFAST_SETTLEMENT",
    "REDX_SETTLEMENT",
    "PAPERFLY_SETTLEMENT",
  ]) {
    const rReal = resolveSyntheticFeeRule({
      adapterId,
      currencyCode: "BDT",
      courierCode: "REAL",
      merchantShipmentStatus: "DELIVERED",
      courierReportedStatus: "DELIVERED",
      merchantDataSource: "MANUAL",
      merchantRouteZone: "DHAKA_METRO",
      orderExpectedCodPoisha: BigInt(100_000),
      merchantRecordedCodCollectedPoisha: BigInt(100_000),
      merchantAuthorizedAdjustmentPoisha: null,
    });
    assert.equal(rReal.ok, false);
    if (!rReal.ok) {
      assert.equal(rReal.reasonCode, "REAL_COURIER_FEE_SCHEDULE_UNVERIFIED");
      assert.equal(rReal.classification, "EXPECTED_AMOUNT_UNAVAILABLE");
    }
  }
});

test("REC-4: preserves precision above Number.MAX_SAFE_INTEGER and rejects negative charges & 64-bit BIGINT overflow", () => {
  const bigCod = BigInt("900719925474099905");
  const bigRow = makeRow({
    merchantRouteZone: "DHAKA_SUBURB", // delivery 8000
    orderExpectedCodPoisha: bigCod,
    merchantRecordedCodCollectedPoisha: bigCod,
    courierReported: {
      grossCodPoisha: bigCod,
      deliveryFeePoisha: BigInt(8_005),
      returnFeePoisha: BigInt(0),
      otherFeePoisha: BigInt(0),
      adjustmentPoisha: null,
      netSettlementPoisha: bigCod - BigInt(8_005),
    },
  });
  const res = reconcileImportRows([bigRow]);
  assert.equal(res.rows[0]!.independentExpected.expectedNetPoisha, bigCod - BigInt(8_000));
  assert.equal(res.rows[0]!.signedVariancePoisha, BigInt(5));
  assert.equal(res.rows[0]!.classification, "POSITIVE_VARIANCE");

  // Negative charge rejected
  const negCharge = calculateIndependentExpectedNetPoisha({
    expectedCodPoisha: BigInt(10_000),
    expectedDeliveryFeePoisha: BigInt(-100),
    expectedReturnFeePoisha: BigInt(0),
    expectedOtherFeePoisha: null,
    authorizedAdjustmentPoisha: null,
  });
  assert.equal(negCharge.ok, false);
  if (!negCharge.ok) assert.equal(negCharge.reasonCode, "INVALID_NEGATIVE_CHARGE");

  // 64-bit BIGINT overflow rejected cleanly
  const overflowNet = calculateIndependentExpectedNetPoisha({
    expectedCodPoisha: PG_BIGINT_MAX,
    expectedDeliveryFeePoisha: BigInt(0),
    expectedReturnFeePoisha: BigInt(0),
    expectedOtherFeePoisha: null,
    authorizedAdjustmentPoisha: BigInt(10),
  });
  assert.equal(overflowNet.ok, false);
  if (!overflowNet.ok) assert.equal(overflowNet.reasonCode, "INTEGER_OVERFLOW");

  const overflowVar = calculateSignedSettlementVariancePoisha(
    PG_BIGINT_MAX,
    PG_BIGINT_MIN,
  );
  assert.equal(overflowVar.ok, false);
  if (!overflowVar.ok) assert.equal(overflowVar.reasonCode, "INTEGER_OVERFLOW");
});

test("REC-5: protects against duplicate events, missing partial-delivery evidence, status mismatch, missing reported net, and presents incomplete aggregates honestly", () => {
  const rows: ReconciliationRowInput[] = [
    // Valid matched row (expected 172000, reported 172000)
    makeRow({
      sourceRowId: "ok-1",
      sourceRowNumber: 2,
      businessEventKey: "b1".repeat(32),
      matchedShipmentId: "22222222-2222-4222-8222-222222222201",
    }),
    // Duplicate of ok-1 (same businessEventKey) -> MUST NOT double-count!
    makeRow({
      sourceRowId: "dup-1",
      sourceRowNumber: 3,
      businessEventKey: "b1".repeat(32),
      matchedShipmentId: "22222222-2222-4222-8222-222222222201",
    }),
    // PARTIAL_DELIVERED missing independent MANUAL evidence (data_source = CSV_IMPORT) -> EXPECTED_AMOUNT_UNAVAILABLE
    makeRow({
      sourceRowId: "partial-missing",
      sourceRowNumber: 4,
      businessEventKey: "b2".repeat(32),
      matchedShipmentId: "22222222-2222-4222-8222-222222222202",
      merchantShipmentStatus: "PARTIAL_DELIVERED",
      courierReportedStatus: "PARTIAL_DELIVERED",
      merchantDataSource: "CSV_IMPORT",
      merchantRecordedCodCollectedPoisha: BigInt(50_000),
    }),
    // Merchant status mismatch (DISPATCHED vs courier DELIVERED) -> REVIEW_REQUIRED
    makeRow({
      sourceRowId: "status-mismatch",
      sourceRowNumber: 5,
      businessEventKey: "b3".repeat(32),
      matchedShipmentId: "22222222-2222-4222-8222-222222222203",
      merchantShipmentStatus: "DISPATCHED",
      courierReportedStatus: "DELIVERED",
    }),
    // Missing courier-reported net -> REPORTED_AMOUNT_UNAVAILABLE
    makeRow({
      sourceRowId: "missing-reported",
      sourceRowNumber: 6,
      businessEventKey: "b4".repeat(32),
      matchedShipmentId: "22222222-2222-4222-8222-222222222204",
      courierReported: {
        grossCodPoisha: BigInt(100_000),
        deliveryFeePoisha: BigInt(8_000),
        returnFeePoisha: BigInt(0),
        otherFeePoisha: null,
        adjustmentPoisha: null,
        netSettlementPoisha: null,
      },
    }),
  ];

  const res = reconcileImportRows(rows);
  assert.equal(res.summary.totalSourceRows, 5);
  assert.equal(res.summary.uniqueBusinessEventRows, 4);
  assert.equal(res.summary.duplicateSkippedCount, 1);
  assert.equal(res.summary.matchedAmountCount, 1);
  assert.equal(res.summary.expectedUnavailableCount, 1);
  assert.equal(res.summary.reportedUnavailableCount, 1);
  assert.equal(res.summary.reviewRequiredCount, 2); // duplicate + status mismatch
  assert.equal(res.summary.missingInputCount, 4);
  assert.equal(res.summary.isComplete, false);
  assert.equal(res.summary.completeTotals, null, "Incomplete reconciliation must never report completeTotals");

  assert.equal(res.summary.partialSubtotals.isPartial, true);
  assert.equal(res.summary.partialSubtotals.includedRowsCount, 1);
  assert.equal(res.summary.partialSubtotals.excludedRowsCount, 4);
  assert.equal(res.summary.partialSubtotals.totals?.expectedNetPoisha, BigInt(172_000));
  assert.equal(res.summary.partialSubtotals.totals?.courierReportedNetPoisha, BigInt(172_000));
});

test("REC-6: enforces Step 09A reconciliation:read RBAC (OWNER/ADMIN/FINANCE only) and blocks synthetic rules in production", () => {
  assert.ok(ENFORCED_PERMISSIONS.includes("reconciliation:read"));
  assert.equal(roleHasPermission("OWNER", "reconciliation:read"), true);
  assert.equal(roleHasPermission("ADMIN", "reconciliation:read"), true);
  assert.equal(roleHasPermission("FINANCE", "reconciliation:read"), true);
  assert.equal(roleHasPermission("OPERATIONS", "reconciliation:read"), false);
  assert.equal(roleHasPermission("VIEWER", "reconciliation:read"), false);

  const prodPolicy = evaluateSyntheticImportPolicy({
    nodeEnv: "production",
    enableSyntheticEnvFlag: "true",
    allowedOrgIdsEnv: "11111111-1111-4111-8111-111111111111",
    organizationId: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(prodPolicy.allowed, false);
  if (!prodPolicy.allowed) {
    assert.equal(prodPolicy.code, "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION");
  }
});
