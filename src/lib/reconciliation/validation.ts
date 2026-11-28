import {
  calculateReconciliationSummary,
  formatPoishaAsBdt,
  parseBdtInputToPoisha,
} from "./calculations.ts";
import { createInitialDemoState } from "./fixtures.ts";
import type {
  DemoDashboardState,
  MerchantReceipt,
  Poisha,
  ReceiptFieldErrors,
  ReceiptFormInput,
  ReceiptValidationResult,
} from "./types.ts";

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_REFERENCE_LENGTH = 40;
const MIN_REFERENCE_LENGTH = 3;
const MAX_NOTE_LENGTH = 160;

/**
 * Validates that a string is a real YYYY-MM-DD calendar date.
 */
export function isValidIsoDate(value: string): boolean {
  const trimmed = value.trim();
  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) {
    return false;
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);

  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Normalizes a receipt reference for case-insensitive duplicate detection.
 */
export function normalizeReceiptReference(reference: string): string {
  return reference.trim().toLowerCase();
}

/**
 * Validates a simulated receipt entry against existing receipts and remaining unconfirmed balance.
 */
export function validateAndCreateReceipt(
  input: ReceiptFormInput,
  existingReceipts: readonly MerchantReceipt[],
  remainingUnconfirmedPoisha: Poisha,
): ReceiptValidationResult {
  const fieldErrors: ReceiptFieldErrors = {};

  if (remainingUnconfirmedPoisha <= 0) {
    fieldErrors.form =
      "The courier-reported settlement is already fully confirmed. Reset the demo to test adding receipts again.";
    return { ok: false, fieldErrors };
  }

  const trimmedReference = input.reference.trim();
  if (trimmedReference.length === 0) {
    fieldErrors.reference = "Enter a unique receipt reference.";
  } else if (trimmedReference.length < MIN_REFERENCE_LENGTH) {
    fieldErrors.reference = `Receipt reference must be at least ${MIN_REFERENCE_LENGTH} characters.`;
  } else if (trimmedReference.length > MAX_REFERENCE_LENGTH) {
    fieldErrors.reference = `Receipt reference cannot exceed ${MAX_REFERENCE_LENGTH} characters.`;
  } else {
    const normalizedCandidate = normalizeReceiptReference(trimmedReference);
    const isDuplicate = existingReceipts.some(
      (existing) =>
        normalizeReceiptReference(existing.reference) === normalizedCandidate,
    );
    if (isDuplicate) {
      fieldErrors.reference =
        "This receipt reference already exists in the current demo session. Enter a unique reference.";
    }
  }

  const trimmedDate = input.receivedDate.trim();
  if (trimmedDate.length === 0) {
    fieldErrors.receivedDate = "Select a valid receipt date.";
  } else if (!isValidIsoDate(trimmedDate)) {
    fieldErrors.receivedDate = "Enter a valid calendar date in YYYY-MM-DD format.";
  }

  const parsedPoisha = parseBdtInputToPoisha(input.amountBdt);
  if (parsedPoisha === null) {
    fieldErrors.amountBdt =
      "Enter a valid positive BDT amount without commas and with up to 2 decimal places (for example, 1010 or 500.50).";
  } else if (parsedPoisha <= 0) {
    fieldErrors.amountBdt = "Receipt amount must be greater than BDT 0.";
  } else if (parsedPoisha > remainingUnconfirmedPoisha) {
    fieldErrors.amountBdt = `Amount exceeds the remaining unconfirmed balance of ${formatPoishaAsBdt(
      remainingUnconfirmedPoisha,
    )}.`;
  }

  const trimmedNote = (input.note ?? "").trim();
  if (trimmedNote.length > MAX_NOTE_LENGTH) {
    fieldErrors.note = `Note cannot exceed ${MAX_NOTE_LENGTH} characters.`;
  }

  if (Object.keys(fieldErrors).length > 0 || parsedPoisha === null) {
    return { ok: false, fieldErrors };
  }

  const receipt: MerchantReceipt = {
    id: `rcpt-sim-${existingReceipts.length + 1}-${trimmedReference
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")}`,
    reference: trimmedReference,
    receivedDate: trimmedDate,
    amountPoisha: parsedPoisha,
    channel: "Simulated Receipt Entry",
    note:
      trimmedNote.length > 0
        ? trimmedNote
        : "Simulated merchant receipt confirmation (resets on refresh).",
    isInitialSample: false,
  };

  return { ok: true, receipt };
}

/**
 * Pure state transition for adding a validated receipt to the demo dashboard state.
 */
export function addReceiptToDemoState(
  state: DemoDashboardState,
  input: ReceiptFormInput,
):
  | { readonly ok: true; readonly nextState: DemoDashboardState; readonly receipt: MerchantReceipt }
  | { readonly ok: false; readonly fieldErrors: ReceiptFieldErrors } {
  const summary = calculateReconciliationSummary(state.batch, state.receipts);
  const validation = validateAndCreateReceipt(
    input,
    state.receipts,
    summary.awaitingReceiptConfirmationPoisha,
  );

  if (!validation.ok) {
    return validation;
  }

  return {
    ok: true,
    receipt: validation.receipt,
    nextState: {
      batch: state.batch,
      receipts: [...state.receipts, validation.receipt],
    },
  };
}

/**
 * Pure state transition that restores the original synthetic demo records without duplicates.
 */
export function resetDemoState(): DemoDashboardState {
  return createInitialDemoState();
}
