import type {
  DemoDashboardState,
  MerchantReceipt,
  SettlementBatch,
  ShipmentRecord,
} from "./types.ts";

const INITIAL_SHIPMENTS: readonly ShipmentRecord[] = [
  {
    consignmentId: "DEMO-S001",
    orderRef: "DEMO-ORD-1001",
    status: "Delivered",
    dispatchDate: "2026-11-18",
    statusDate: "2026-11-20",
    routeZone: "Dhaka Metro (Sample)",
    codCollectedPoisha: 100_000, // BDT 1,000.00
    deliveryChargePoisha: 6_000, // BDT 60.00
    returnChargePoisha: 0,
    note: "Delivered COD consignment using fictional demo delivery charge.",
  },
  {
    consignmentId: "DEMO-S002",
    orderRef: "DEMO-ORD-1002",
    status: "Delivered",
    dispatchDate: "2026-11-18",
    statusDate: "2026-11-21",
    routeZone: "Chattogram City (Sample)",
    codCollectedPoisha: 200_000, // BDT 2,000.00
    deliveryChargePoisha: 8_000, // BDT 80.00
    returnChargePoisha: 0,
    note: "Delivered COD consignment using fictional demo delivery charge.",
  },
  {
    consignmentId: "DEMO-S003",
    orderRef: "DEMO-ORD-1003",
    status: "Returned",
    dispatchDate: "2026-11-19",
    statusDate: "2026-11-22",
    routeZone: "Sylhet Sadar (Sample)",
    codCollectedPoisha: 0, // BDT 0.00
    deliveryChargePoisha: 0,
    returnChargePoisha: 3_000, // BDT 30.00
    note: "Returned parcel with zero COD collected and fictional demo return fee.",
  },
];

const INITIAL_RECEIPTS: readonly MerchantReceipt[] = [
  {
    id: "rcpt-initial-1",
    reference: "DEMO-RCPT-001",
    receivedDate: "2026-11-24",
    amountPoisha: 180_000, // BDT 1,800.00
    channel: "Simulated Bank Transfer",
    note: "Initial sample receipt recorded for the fictional settlement batch.",
    isInitialSample: true,
  },
];

/**
 * Creates a fresh deep copy of the fictional ClearCOD demo settlement batch.
 * All monetary figures are integer poisha (100 poisha = 1 BDT) using fictional rates.
 */
export function createInitialDemoBatch(): SettlementBatch {
  return {
    batchId: "DEMO-BATCH-2026-11",
    courierLabel: "Sample Courier Partner (Fictional Rates)",
    periodLabel: "18 Nov – 24 Nov 2026 (Synthetic Sample)",
    statementDate: "2026-11-24",
    disclaimer:
      "Synthetic demo using fictional courier rates and sample consignments. Not connected to live couriers or bank accounts.",
    shipments: INITIAL_SHIPMENTS.map((shipment) => ({ ...shipment })),
    courierReportedSettlementPoisha: 281_000, // BDT 2,810.00
    initialReceipts: INITIAL_RECEIPTS.map((receipt) => ({ ...receipt })),
  };
}

/**
 * Returns a clean initial state for the interactive demo dashboard.
 * Used both on initial load and when resetting the demo.
 */
export function createInitialDemoState(): DemoDashboardState {
  const batch = createInitialDemoBatch();
  return {
    batch,
    receipts: batch.initialReceipts.map((receipt) => ({ ...receipt })),
  };
}
