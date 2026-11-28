import {
  calculateReconciliationSummary,
  calculateShipmentNetPoisha,
  formatPoishaDecimal,
} from "./calculations.ts";
import type { MerchantReceipt, SettlementBatch } from "./types.ts";

const SAFE_DECIMAL_PATTERN = /^-?\d+(?:\.\d{1,2})?$/;
const FORMULA_PREFIX_PATTERN = /^[=+\-@\t\r\n]/;

/**
 * Sanitizes and RFC-4180 escapes a single CSV cell.
 * Protects spreadsheet applications (Excel, Google Sheets, LibreOffice) against
 * CSV formula injection by prefixing potentially executable strings with a single quote.
 */
export function sanitizeCsvCell(rawValue: string | number): string {
  const value = String(rawValue);
  const trimmedLeading = value.replace(/^[\s\u00A0]+/, "");

  const isPureSafeDecimal = SAFE_DECIMAL_PATTERN.test(value);
  const startsWithDangerousControl =
    value.startsWith("\t") || value.startsWith("\r") || value.startsWith("\n");
  const startsWithFormulaTrigger =
    !isPureSafeDecimal &&
    (FORMULA_PREFIX_PATTERN.test(value) ||
      FORMULA_PREFIX_PATTERN.test(trimmedLeading));

  const neutralized =
    startsWithDangerousControl || startsWithFormulaTrigger
      ? `'${value}`
      : value;

  const needsQuoting = /[",\r\n]/.test(neutralized);
  if (!needsQuoting) {
    return neutralized;
  }

  return `"${neutralized.replace(/"/g, '""')}"`;
}

function serializeCsvRow(cells: readonly (string | number)[]): string {
  return cells.map((cell) => sanitizeCsvCell(cell)).join(",");
}

/**
 * Generates an RFC-4180 CSV export for the current demo settlement batch, calculated summary,
 * shipment records, and confirmed receipts.
 */
export function generateReconciliationCsv(
  batch: SettlementBatch,
  receipts: readonly MerchantReceipt[],
): string {
  const summary = calculateReconciliationSummary(batch, receipts);
  const rows: string[] = [];

  rows.push(serializeCsvRow(["ClearCOD Reconciliation Export (Synthetic Demo)"]));
  rows.push(serializeCsvRow(["Batch ID", batch.batchId]));
  rows.push(serializeCsvRow(["Courier Partner", batch.courierLabel]));
  rows.push(serializeCsvRow(["Settlement Period", batch.periodLabel]));
  rows.push(serializeCsvRow(["Statement Date", batch.statementDate]));
  rows.push(serializeCsvRow(["Notice", batch.disclaimer]));
  rows.push("");

  rows.push(serializeCsvRow(["SUMMARY METRIC", "AMOUNT (BDT)"]));
  rows.push(
    serializeCsvRow([
      "Total COD Collected",
      formatPoishaDecimal(summary.totalCodCollectedPoisha),
    ]),
  );
  rows.push(
    serializeCsvRow([
      "Total Delivery Charges",
      formatPoishaDecimal(summary.totalDeliveryChargesPoisha),
    ]),
  );
  rows.push(
    serializeCsvRow([
      "Total Return Charges",
      formatPoishaDecimal(summary.totalReturnChargesPoisha),
    ]),
  );
  rows.push(
    serializeCsvRow([
      "Expected Settlement",
      formatPoishaDecimal(summary.expectedSettlementPoisha),
    ]),
  );
  rows.push(
    serializeCsvRow([
      "Courier-Reported Settlement",
      formatPoishaDecimal(summary.courierReportedSettlementPoisha),
    ]),
  );
  rows.push(
    serializeCsvRow([
      "Merchant-Confirmed Receipts",
      formatPoishaDecimal(summary.merchantConfirmedReceiptsPoisha),
    ]),
  );
  rows.push(
    serializeCsvRow([
      "Settlement Variance (Batch-Level)",
      formatPoishaDecimal(summary.settlementVariancePoisha),
    ]),
  );
  rows.push(
    serializeCsvRow([
      "Awaiting Receipt Confirmation",
      formatPoishaDecimal(summary.awaitingReceiptConfirmationPoisha),
    ]),
  );
  rows.push("");

  rows.push(
    serializeCsvRow([
      "SHIPMENT RECORDS",
      "Order Ref",
      "Status",
      "Dispatch Date",
      "Status Date",
      "Route Zone",
      "COD Collected (BDT)",
      "Delivery Charge (BDT)",
      "Return Charge (BDT)",
      "Expected Net (BDT)",
      "Note",
    ]),
  );

  for (const shipment of batch.shipments) {
    rows.push(
      serializeCsvRow([
        shipment.consignmentId,
        shipment.orderRef,
        shipment.status,
        shipment.dispatchDate,
        shipment.statusDate,
        shipment.routeZone,
        formatPoishaDecimal(shipment.codCollectedPoisha),
        formatPoishaDecimal(shipment.deliveryChargePoisha),
        formatPoishaDecimal(shipment.returnChargePoisha),
        formatPoishaDecimal(calculateShipmentNetPoisha(shipment)),
        shipment.note,
      ]),
    );
  }

  rows.push("");
  rows.push(
    serializeCsvRow([
      "CONFIRMED RECEIPTS",
      "Received Date",
      "Channel",
      "Amount (BDT)",
      "Note",
    ]),
  );

  for (const receipt of receipts) {
    rows.push(
      serializeCsvRow([
        receipt.reference,
        receipt.receivedDate,
        receipt.channel,
        formatPoishaDecimal(receipt.amountPoisha),
        receipt.note,
      ]),
    );
  }

  return `${rows.join("\r\n")}\r\n`;
}
