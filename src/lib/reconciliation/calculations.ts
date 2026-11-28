import type {
  MerchantReceipt,
  Poisha,
  ReconciliationSummary,
  SettlementBatch,
  ShipmentFilterStatus,
  ShipmentRecord,
} from "./types.ts";

const POISHA_PER_BDT = 100;
const BDT_AMOUNT_PATTERN = /^(\d+)(?:\.(\d{1,2}))?$/;

function assertSafeIntegerPoisha(value: Poisha, label: string): Poisha {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer in poisha.`);
  }
  return value;
}

/**
 * Parses a decimal BDT string (e.g. "1010", "1010.00", "250.5") into integer poisha
 * without floating-point arithmetic. Returns null if the format is invalid.
 */
export function parseBdtInputToPoisha(raw: string): Poisha | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const match = BDT_AMOUNT_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const wholePart = Number.parseInt(match[1], 10);
  const fractionalRaw = match[2] ?? "";
  const fractionalPadded = fractionalRaw.padEnd(2, "0");
  const fractionalPart = Number.parseInt(fractionalPadded, 10);

  if (
    !Number.isSafeInteger(wholePart) ||
    !Number.isSafeInteger(fractionalPart)
  ) {
    return null;
  }

  const totalPoisha = wholePart * POISHA_PER_BDT + fractionalPart;
  if (!Number.isSafeInteger(totalPoisha)) {
    return null;
  }

  return totalPoisha;
}

/**
 * Formats integer poisha as a plain decimal string (e.g. 283000 -> "2830.00", -3000 -> "-30.00")
 * using integer division and remainder only.
 */
export function formatPoishaDecimal(poisha: Poisha): string {
  assertSafeIntegerPoisha(poisha, "Poisha amount");
  const isNegative = poisha < 0;
  const absolute = Math.abs(poisha);
  const taka = Math.floor(absolute / POISHA_PER_BDT);
  const remainderPoisha = absolute % POISHA_PER_BDT;
  const formatted = `${taka}.${String(remainderPoisha).padStart(2, "0")}`;
  return isNegative ? `-${formatted}` : formatted;
}

/**
 * Formats integer poisha for UI display in BDT.
 * Whole-taka values render cleanly as "BDT 2,830"; fractional poisha render as "BDT 2,830.50".
 */
export function formatPoishaAsBdt(
  poisha: Poisha,
  options?: { readonly alwaysShowDecimals?: boolean },
): string {
  assertSafeIntegerPoisha(poisha, "Poisha amount");
  const isNegative = poisha < 0;
  const absolute = Math.abs(poisha);
  const taka = Math.floor(absolute / POISHA_PER_BDT);
  const remainderPoisha = absolute % POISHA_PER_BDT;
  const formattedTaka = taka.toLocaleString("en-US");
  const showDecimals =
    options?.alwaysShowDecimals === true || remainderPoisha !== 0;

  const amountStr = showDecimals
    ? `${formattedTaka}.${String(remainderPoisha).padStart(2, "0")}`
    : formattedTaka;

  return isNegative ? `-BDT ${amountStr}` : `BDT ${amountStr}`;
}

/**
 * Calculates the expected net settlement contribution of a single shipment in integer poisha.
 */
export function calculateShipmentNetPoisha(shipment: ShipmentRecord): Poisha {
  const cod = assertSafeIntegerPoisha(
    shipment.codCollectedPoisha,
    "codCollectedPoisha",
  );
  const delivery = assertSafeIntegerPoisha(
    shipment.deliveryChargePoisha,
    "deliveryChargePoisha",
  );
  const returnCharge = assertSafeIntegerPoisha(
    shipment.returnChargePoisha,
    "returnChargePoisha",
  );

  return cod - delivery - returnCharge;
}

/**
 * Computes all settlement reconciliation totals from shared domain records using integer poisha.
 * Settlement variance (expected - courier reported) is intentionally kept separate from
 * awaiting receipt confirmation (courier reported - merchant confirmed receipts).
 */
export function calculateReconciliationSummary(
  batch: SettlementBatch,
  receipts: readonly MerchantReceipt[],
): ReconciliationSummary {
  let totalCodCollectedPoisha = 0;
  let totalDeliveryChargesPoisha = 0;
  let totalReturnChargesPoisha = 0;
  let deliveredCount = 0;
  let returnedCount = 0;

  for (const shipment of batch.shipments) {
    totalCodCollectedPoisha += assertSafeIntegerPoisha(
      shipment.codCollectedPoisha,
      "codCollectedPoisha",
    );
    totalDeliveryChargesPoisha += assertSafeIntegerPoisha(
      shipment.deliveryChargePoisha,
      "deliveryChargePoisha",
    );
    totalReturnChargesPoisha += assertSafeIntegerPoisha(
      shipment.returnChargePoisha,
      "returnChargePoisha",
    );

    if (shipment.status === "Delivered") {
      deliveredCount += 1;
    } else if (shipment.status === "Returned") {
      returnedCount += 1;
    }
  }

  const totalCourierChargesPoisha =
    totalDeliveryChargesPoisha + totalReturnChargesPoisha;
  const expectedSettlementPoisha =
    totalCodCollectedPoisha - totalCourierChargesPoisha;

  const courierReportedSettlementPoisha = assertSafeIntegerPoisha(
    batch.courierReportedSettlementPoisha,
    "courierReportedSettlementPoisha",
  );

  let merchantConfirmedReceiptsPoisha = 0;
  for (const receipt of receipts) {
    merchantConfirmedReceiptsPoisha += assertSafeIntegerPoisha(
      receipt.amountPoisha,
      "receipt.amountPoisha",
    );
  }

  const settlementVariancePoisha =
    expectedSettlementPoisha - courierReportedSettlementPoisha;
  const awaitingReceiptConfirmationPoisha =
    courierReportedSettlementPoisha - merchantConfirmedReceiptsPoisha;

  return {
    totalCodCollectedPoisha,
    totalDeliveryChargesPoisha,
    totalReturnChargesPoisha,
    totalCourierChargesPoisha,
    expectedSettlementPoisha,
    courierReportedSettlementPoisha,
    merchantConfirmedReceiptsPoisha,
    settlementVariancePoisha,
    awaitingReceiptConfirmationPoisha,
    deliveredCount,
    returnedCount,
    totalShipmentsCount: batch.shipments.length,
  };
}

/**
 * Filters shipment records by status and case-insensitive search query.
 */
export function filterShipments(
  shipments: readonly ShipmentRecord[],
  statusFilter: ShipmentFilterStatus,
  searchQuery: string,
): ShipmentRecord[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  return shipments.filter((shipment) => {
    if (statusFilter !== "All" && shipment.status !== statusFilter) {
      return false;
    }

    if (normalizedQuery.length === 0) {
      return true;
    }

    const searchableText = [
      shipment.consignmentId,
      shipment.orderRef,
      shipment.status,
      shipment.routeZone,
      shipment.note,
    ]
      .join(" ")
      .toLowerCase();

    return searchableText.includes(normalizedQuery);
  });
}
