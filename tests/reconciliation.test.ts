import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateReconciliationSummary,
  calculateShipmentNetPoisha,
  filterShipments,
  formatPoishaAsBdt,
  formatPoishaDecimal,
  parseBdtInputToPoisha,
} from "../src/lib/reconciliation/calculations.ts";
import {
  generateReconciliationCsv,
  sanitizeCsvCell,
} from "../src/lib/reconciliation/csv-export.ts";
import { createInitialDemoState } from "../src/lib/reconciliation/fixtures.ts";
import {
  addReceiptToDemoState,
  resetDemoState,
} from "../src/lib/reconciliation/validation.ts";

test("calculates exact initial financial totals in integer poisha", () => {
  const state = createInitialDemoState();
  const summary = calculateReconciliationSummary(state.batch, state.receipts);

  assert.equal(summary.totalCodCollectedPoisha, 300_000); // BDT 3,000
  assert.equal(summary.totalDeliveryChargesPoisha, 14_000); // BDT 140
  assert.equal(summary.totalReturnChargesPoisha, 3_000); // BDT 30
  assert.equal(summary.totalCourierChargesPoisha, 17_000); // BDT 170
  assert.equal(summary.expectedSettlementPoisha, 283_000); // BDT 2,830
  assert.equal(summary.courierReportedSettlementPoisha, 281_000); // BDT 2,810
  assert.equal(summary.merchantConfirmedReceiptsPoisha, 180_000); // BDT 1,800
  assert.equal(summary.settlementVariancePoisha, 2_000); // BDT 20
  assert.equal(summary.awaitingReceiptConfirmationPoisha, 101_000); // BDT 1,010

  assert.equal(summary.deliveredCount, 2);
  assert.equal(summary.returnedCount, 1);
  assert.equal(summary.totalShipmentsCount, 3);

  // Verify individual shipment net contributions sum to expected settlement
  const shipmentNetSum = state.batch.shipments.reduce(
    (sum, shipment) => sum + calculateShipmentNetPoisha(shipment),
    0,
  );
  assert.equal(shipmentNetSum, 283_000);

  // Verify display formatting without floating-point errors
  assert.equal(formatPoishaAsBdt(summary.expectedSettlementPoisha), "BDT 2,830");
  assert.equal(formatPoishaAsBdt(summary.settlementVariancePoisha), "BDT 20");
  assert.equal(
    formatPoishaAsBdt(summary.awaitingReceiptConfirmationPoisha),
    "BDT 1,010",
  );
  assert.equal(formatPoishaDecimal(summary.expectedSettlementPoisha), "2830.00");
});

test("parses BDT strings into integer poisha without floating-point drift", () => {
  assert.equal(parseBdtInputToPoisha("1010"), 101_000);
  assert.equal(parseBdtInputToPoisha("1010.00"), 101_000);
  assert.equal(parseBdtInputToPoisha("19.99"), 1_999);
  assert.equal(parseBdtInputToPoisha("500.5"), 50_050);
  assert.equal(parseBdtInputToPoisha("0.01"), 1);

  assert.equal(parseBdtInputToPoisha(""), null);
  assert.equal(parseBdtInputToPoisha("-10"), null);
  assert.equal(parseBdtInputToPoisha("1,010"), null);
  assert.equal(parseBdtInputToPoisha("10.123"), null);
  assert.equal(parseBdtInputToPoisha("1e3"), null);
  assert.equal(parseBdtInputToPoisha("abc"), null);
});

test("adding a BDT 1010 receipt updates confirmed receipts to BDT 2810, awaiting to BDT 0, and keeps variance at BDT 20", () => {
  const initialState = createInitialDemoState();
  const result = addReceiptToDemoState(initialState, {
    reference: "DEMO-RCPT-002",
    receivedDate: "2026-11-28",
    amountBdt: "1010",
    note: "Remaining bank settlement confirmation",
  });

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }

  assert.equal(result.nextState.receipts.length, 2);
  assert.equal(result.receipt.amountPoisha, 101_000);

  const updatedSummary = calculateReconciliationSummary(
    result.nextState.batch,
    result.nextState.receipts,
  );
  assert.equal(updatedSummary.merchantConfirmedReceiptsPoisha, 281_000); // BDT 2,810
  assert.equal(updatedSummary.awaitingReceiptConfirmationPoisha, 0); // BDT 0
  assert.equal(updatedSummary.settlementVariancePoisha, 2_000); // Remains BDT 20
});

test("rejects duplicate receipt references regardless of case or surrounding spaces", () => {
  const state = createInitialDemoState();

  const exactDuplicate = addReceiptToDemoState(state, {
    reference: "DEMO-RCPT-001",
    receivedDate: "2026-11-28",
    amountBdt: "500",
  });
  assert.equal(exactDuplicate.ok, false);
  if (!exactDuplicate.ok) {
    assert.ok(exactDuplicate.fieldErrors.reference);
  }

  const caseInsensitiveDuplicate = addReceiptToDemoState(state, {
    reference: "  demo-rcpt-001  ",
    receivedDate: "2026-11-28",
    amountBdt: "500",
  });
  assert.equal(caseInsensitiveDuplicate.ok, false);
  if (!caseInsensitiveDuplicate.ok) {
    assert.ok(caseInsensitiveDuplicate.fieldErrors.reference);
  }
});

test("rejects invalid dates, invalid amounts, excessive amounts, and additions after full confirmation", () => {
  const state = createInitialDemoState();

  // Zero amount
  const zeroAmount = addReceiptToDemoState(state, {
    reference: "DEMO-RCPT-ZERO",
    receivedDate: "2026-11-28",
    amountBdt: "0",
  });
  assert.equal(zeroAmount.ok, false);
  if (!zeroAmount.ok) {
    assert.ok(zeroAmount.fieldErrors.amountBdt);
  }

  // Negative amount
  const negativeAmount = addReceiptToDemoState(state, {
    reference: "DEMO-RCPT-NEG",
    receivedDate: "2026-11-28",
    amountBdt: "-100",
  });
  assert.equal(negativeAmount.ok, false);
  if (!negativeAmount.ok) {
    assert.ok(negativeAmount.fieldErrors.amountBdt);
  }

  // Excessive amount (1 poisha over BDT 1,010)
  const excessiveAmount = addReceiptToDemoState(state, {
    reference: "DEMO-RCPT-OVER",
    receivedDate: "2026-11-28",
    amountBdt: "1010.01",
  });
  assert.equal(excessiveAmount.ok, false);
  if (!excessiveAmount.ok) {
    assert.ok(excessiveAmount.fieldErrors.amountBdt);
  }

  // Non-existent calendar date
  const invalidDate = addReceiptToDemoState(state, {
    reference: "DEMO-RCPT-BADDATE",
    receivedDate: "2026-02-30",
    amountBdt: "100",
  });
  assert.equal(invalidDate.ok, false);
  if (!invalidDate.ok) {
    assert.ok(invalidDate.fieldErrors.receivedDate);
  }

  // Confirm full remaining balance, then reject any further receipt
  const fullConfirm = addReceiptToDemoState(state, {
    reference: "DEMO-RCPT-002",
    receivedDate: "2026-11-28",
    amountBdt: "1010",
  });
  assert.equal(fullConfirm.ok, true);
  if (!fullConfirm.ok) {
    return;
  }

  const afterFullConfirm = addReceiptToDemoState(fullConfirm.nextState, {
    reference: "DEMO-RCPT-003",
    receivedDate: "2026-11-28",
    amountBdt: "10",
  });
  assert.equal(afterFullConfirm.ok, false);
  if (!afterFullConfirm.ok) {
    assert.ok(afterFullConfirm.fieldErrors.form);
  }
});

test("reset restores original synthetic sample data without duplicate records", () => {
  const initialState = createInitialDemoState();
  const afterFirstAdd = addReceiptToDemoState(initialState, {
    reference: "DEMO-RCPT-002",
    receivedDate: "2026-11-28",
    amountBdt: "500",
  });
  assert.equal(afterFirstAdd.ok, true);
  if (!afterFirstAdd.ok) {
    return;
  }

  const afterSecondAdd = addReceiptToDemoState(afterFirstAdd.nextState, {
    reference: "DEMO-RCPT-003",
    receivedDate: "2026-11-28",
    amountBdt: "510",
  });
  assert.equal(afterSecondAdd.ok, true);
  if (!afterSecondAdd.ok) {
    return;
  }
  assert.equal(afterSecondAdd.nextState.receipts.length, 3);

  const restoredOnce = resetDemoState();
  const restoredTwice = resetDemoState();

  assert.equal(restoredOnce.batch.shipments.length, 3);
  assert.equal(restoredOnce.receipts.length, 1);
  assert.equal(restoredOnce.receipts[0]?.reference, "DEMO-RCPT-001");
  assert.equal(restoredOnce.receipts[0]?.amountPoisha, 180_000);

  assert.equal(restoredTwice.receipts.length, 1);
  assert.notEqual(restoredOnce.receipts, restoredTwice.receipts);

  const restoredSummary = calculateReconciliationSummary(
    restoredOnce.batch,
    restoredOnce.receipts,
  );
  assert.equal(restoredSummary.merchantConfirmedReceiptsPoisha, 180_000);
  assert.equal(restoredSummary.awaitingReceiptConfirmationPoisha, 101_000);
  assert.equal(restoredSummary.settlementVariancePoisha, 2_000);
});

test("filters shipments by status and search query", () => {
  const { batch } = createInitialDemoState();

  assert.equal(filterShipments(batch.shipments, "All", "").length, 3);
  assert.equal(filterShipments(batch.shipments, "Delivered", "").length, 2);
  assert.equal(filterShipments(batch.shipments, "Returned", "").length, 1);
  assert.equal(filterShipments(batch.shipments, "All", "demo-s002").length, 1);
  assert.equal(filterShipments(batch.shipments, "Delivered", "DEMO-S003").length, 0);
});

test("CSV export matches calculated summary totals and protects against formula injection", () => {
  const initialState = createInitialDemoState();
  const initialCsv = generateReconciliationCsv(
    initialState.batch,
    initialState.receipts,
  );

  assert.match(initialCsv, /Total COD Collected,3000\.00/);
  assert.match(initialCsv, /Total Delivery Charges,140\.00/);
  assert.match(initialCsv, /Total Return Charges,30\.00/);
  assert.match(initialCsv, /Expected Settlement,2830\.00/);
  assert.match(initialCsv, /Courier-Reported Settlement,2810\.00/);
  assert.match(initialCsv, /Merchant-Confirmed Receipts,1800\.00/);
  assert.match(initialCsv, /Settlement Variance \(Batch-Level\),20\.00/);
  assert.match(initialCsv, /Awaiting Receipt Confirmation,1010\.00/);
  assert.match(initialCsv, /DEMO-S001/);
  assert.match(initialCsv, /DEMO-S002/);
  assert.match(initialCsv, /DEMO-S003/);
  assert.match(initialCsv, /DEMO-RCPT-001/);

  // Add BDT 1010 receipt with potentially dangerous formula text in note
  const added = addReceiptToDemoState(initialState, {
    reference: "DEMO-RCPT-002",
    receivedDate: "2026-11-28",
    amountBdt: "1010",
    note: '=HYPERLINK("http://example.com","click"), confirmed',
  });
  assert.equal(added.ok, true);
  if (!added.ok) {
    return;
  }

  const updatedCsv = generateReconciliationCsv(
    added.nextState.batch,
    added.nextState.receipts,
  );
  assert.match(updatedCsv, /Merchant-Confirmed Receipts,2810\.00/);
  assert.match(updatedCsv, /Awaiting Receipt Confirmation,0\.00/);
  assert.match(updatedCsv, /Settlement Variance \(Batch-Level\),20\.00/);
  assert.match(
    updatedCsv,
    /"'=HYPERLINK\(""http:\/\/example\.com"",""click""\), confirmed"/,
  );

  // Direct CSV cell sanitization checks (including whitespace-obfuscated formulas)
  assert.equal(sanitizeCsvCell("=1+1"), "'=1+1");
  assert.equal(sanitizeCsvCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
  assert.equal(sanitizeCsvCell("-cmd|' /C calc'!A0"), "'-cmd|' /C calc'!A0");
  assert.equal(sanitizeCsvCell("@SUM(1+1)"), "'@SUM(1+1)");
  assert.equal(sanitizeCsvCell("  =1+1"), "'  =1+1");
  assert.equal(sanitizeCsvCell("\t=1+1"), "'\t=1+1");
  assert.equal(sanitizeCsvCell("\n=1+1"), "\"'\n=1+1\"");
  assert.equal(sanitizeCsvCell("\u00A0=1+1"), "'\u00A0=1+1");
  assert.equal(sanitizeCsvCell('Hello, "ClearCOD"'), '"Hello, ""ClearCOD"""');
  assert.equal(sanitizeCsvCell("-30.00"), "-30.00");
});
