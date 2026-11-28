/**
 * Integer poisha (100 poisha = 1 BDT).
 * All monetary amounts in ClearCOD are stored and calculated strictly as safe integers
 * to avoid IEEE-754 floating-point rounding drift.
 */
export type Poisha = number;

export type ShipmentStatus = "Delivered" | "Returned";

export type ShipmentFilterStatus = "All" | ShipmentStatus;

export interface ShipmentRecord {
  readonly consignmentId: string;
  readonly orderRef: string;
  readonly status: ShipmentStatus;
  readonly dispatchDate: string;
  readonly statusDate: string;
  readonly routeZone: string;
  readonly codCollectedPoisha: Poisha;
  readonly deliveryChargePoisha: Poisha;
  readonly returnChargePoisha: Poisha;
  readonly note: string;
}

export interface MerchantReceipt {
  readonly id: string;
  readonly reference: string;
  readonly receivedDate: string;
  readonly amountPoisha: Poisha;
  readonly channel: string;
  readonly note: string;
  readonly isInitialSample: boolean;
}

export interface SettlementBatch {
  readonly batchId: string;
  readonly courierLabel: string;
  readonly periodLabel: string;
  readonly statementDate: string;
  readonly disclaimer: string;
  readonly shipments: readonly ShipmentRecord[];
  readonly courierReportedSettlementPoisha: Poisha;
  readonly initialReceipts: readonly MerchantReceipt[];
}

export interface ReconciliationSummary {
  readonly totalCodCollectedPoisha: Poisha;
  readonly totalDeliveryChargesPoisha: Poisha;
  readonly totalReturnChargesPoisha: Poisha;
  readonly totalCourierChargesPoisha: Poisha;
  readonly expectedSettlementPoisha: Poisha;
  readonly courierReportedSettlementPoisha: Poisha;
  readonly merchantConfirmedReceiptsPoisha: Poisha;
  readonly settlementVariancePoisha: Poisha;
  readonly awaitingReceiptConfirmationPoisha: Poisha;
  readonly deliveredCount: number;
  readonly returnedCount: number;
  readonly totalShipmentsCount: number;
}

export interface ReceiptFormInput {
  readonly reference: string;
  readonly receivedDate: string;
  readonly amountBdt: string;
  readonly note?: string;
}

export type ReceiptFieldErrorKey =
  | "reference"
  | "receivedDate"
  | "amountBdt"
  | "note"
  | "form";

export type ReceiptFieldErrors = Partial<Record<ReceiptFieldErrorKey, string>>;

export type ReceiptValidationResult =
  | { readonly ok: true; readonly receipt: MerchantReceipt }
  | { readonly ok: false; readonly fieldErrors: ReceiptFieldErrors };

export interface DemoDashboardState {
  readonly batch: SettlementBatch;
  readonly receipts: readonly MerchantReceipt[];
}
