import { ApiValidationError, parseIsoDateString } from "../../server/api/validation.ts";
import {
  assertValidPgBigIntPoisha,
  parseDbBigIntPoisha,
  parseDecimalBdtToBigIntPoisha,
} from "../../server/db/poisha.ts";

export const ORDER_STATUSES = ["OPEN", "FULFILLED", "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  OPEN: "Open",
  FULFILLED: "Fulfilled",
  CANCELLED: "Cancelled",
};

const NON_NEGATIVE_POISHA_PATTERN = /^(?:0|[1-9]\d{0,18})$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const CUSTOMER_PHONE_PATTERN = /^[0-9+\-\s()]{6,32}$/;

const CREATE_ORDER_ALLOWED_KEYS = new Set([
  "externalOrderRef",
  "orderDate",
  "expectedCodPoisha",
  "customerName",
  "customerPhone",
  "notes",
  "idempotencyKey",
]);

const UPDATE_ORDER_ALLOWED_KEYS = new Set([
  "rowVersion",
  "externalOrderRef",
  "orderDate",
  "expectedCodPoisha",
  "customerName",
  "customerPhone",
  "notes",
  "orderStatus",
]);

const CANCEL_ORDER_ALLOWED_KEYS = new Set(["rowVersion", "reason"]);

export interface ParsedCreateOrderInput {
  readonly externalOrderRef: string;
  readonly orderDate: string;
  readonly expectedCodPoisha: bigint;
  readonly customerName: string | null;
  readonly customerPhone: string | null;
  readonly notes: string;
  readonly idempotencyKey: string;
}

export interface ParsedUpdateOrderInput {
  readonly rowVersion: number;
  readonly externalOrderRef?: string;
  readonly orderDate?: string;
  readonly expectedCodPoisha?: bigint;
  readonly customerNameSet: boolean;
  readonly customerName: string | null;
  readonly customerPhoneSet: boolean;
  readonly customerPhone: string | null;
  readonly notesSet: boolean;
  readonly notes: string | null;
  readonly orderStatus?: OrderStatus;
}

export interface ParsedCancelOrderInput {
  readonly rowVersion: number;
  readonly reason: string | null;
}

function assertNoUnexpectedFields(
  body: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): void {
  const unexpected = Object.keys(body).filter((k) => !allowedKeys.has(k));
  if (unexpected.length > 0) {
    throw new ApiValidationError(
      "Unexpected or protected fields are not permitted in this request.",
      {
        unexpectedFields: `Disallowed fields: ${unexpected.slice(0, 6).join(", ")}`,
      },
      "INVALID_INPUT",
      400,
    );
  }
}

function parseNonNegativePoishaString(
  raw: unknown,
  fieldErrors: Record<string, string>,
  fieldName = "expectedCodPoisha",
): bigint | null {
  if (typeof raw !== "string") {
    fieldErrors[fieldName] =
      "expectedCodPoisha must be a non-negative integer decimal string in poisha (e.g. \"150000\").";
    return null;
  }
  const trimmed = raw.trim();
  if (!NON_NEGATIVE_POISHA_PATTERN.test(trimmed)) {
    fieldErrors[fieldName] =
      "expectedCodPoisha must be a non-negative integer decimal string without decimals or signs.";
    return null;
  }
  try {
    const parsed = parseDbBigIntPoisha(trimmed, fieldName);
    if (parsed < BigInt(0)) {
      fieldErrors[fieldName] = "expectedCodPoisha cannot be negative.";
      return null;
    }
    return assertValidPgBigIntPoisha(parsed, fieldName);
  } catch {
    fieldErrors[fieldName] =
      "expectedCodPoisha exceeds maximum supported PostgreSQL BIGINT value.";
    return null;
  }
}

function parseOptionalCustomerName(
  raw: unknown,
  fieldErrors: Record<string, string>,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    fieldErrors.customerName = "customerName must be a string.";
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > 120) {
    fieldErrors.customerName = "customerName must be 120 characters or fewer.";
    return null;
  }
  return trimmed;
}

function parseOptionalCustomerPhone(
  raw: unknown,
  fieldErrors: Record<string, string>,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    fieldErrors.customerPhone = "customerPhone must be a string.";
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!CUSTOMER_PHONE_PATTERN.test(trimmed)) {
    fieldErrors.customerPhone =
      "customerPhone must be 6-32 characters containing digits, spaces, '+', '-', or parentheses.";
    return null;
  }
  return trimmed;
}

function parseOptionalNotes(
  raw: unknown,
  fieldErrors: Record<string, string>,
): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    fieldErrors.notes = "notes must be a string.";
    return "";
  }
  const trimmed = raw.trim();
  if (trimmed.length > 500) {
    fieldErrors.notes = "notes must be 500 characters or fewer.";
    return "";
  }
  return trimmed;
}

export function validateCreateOrderRequest(
  rawBody: unknown,
  headerIdempotencyKey?: string | null,
): ParsedCreateOrderInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  assertNoUnexpectedFields(body, CREATE_ORDER_ALLOWED_KEYS);

  const fieldErrors: Record<string, string> = {};

  const externalOrderRef =
    typeof body.externalOrderRef === "string" ? body.externalOrderRef.trim() : "";
  if (externalOrderRef.length < 1 || externalOrderRef.length > 80) {
    fieldErrors.externalOrderRef =
      "externalOrderRef is required and must be 1 to 80 characters.";
  }

  let orderDate = "";
  if (typeof body.orderDate !== "string" || body.orderDate.trim() === "") {
    fieldErrors.orderDate = "orderDate is required (YYYY-MM-DD).";
  } else {
    try {
      orderDate = parseIsoDateString(body.orderDate, "orderDate");
    } catch {
      fieldErrors.orderDate = "orderDate must be a valid YYYY-MM-DD calendar date.";
    }
  }

  const expectedCodPoisha = parseNonNegativePoishaString(
    body.expectedCodPoisha,
    fieldErrors,
  );
  const customerName = parseOptionalCustomerName(body.customerName, fieldErrors);
  const customerPhone = parseOptionalCustomerPhone(body.customerPhone, fieldErrors);
  const notes = parseOptionalNotes(body.notes, fieldErrors);

  const bodyKey =
    typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  const headerKey = (headerIdempotencyKey ?? "").trim();

  if (bodyKey && headerKey && bodyKey !== headerKey) {
    fieldErrors.idempotencyKey =
      "Idempotency-Key header and body idempotencyKey must match when both are supplied.";
  }

  const resolvedKey = headerKey || bodyKey;
  if (!resolvedKey) {
    fieldErrors.idempotencyKey =
      "idempotencyKey (or Idempotency-Key header) is required.";
  } else if (!IDEMPOTENCY_KEY_PATTERN.test(resolvedKey)) {
    fieldErrors.idempotencyKey =
      "idempotencyKey must be 8-128 characters using letters, digits, '.', '_', ':', or '-'.";
  }

  if (Object.keys(fieldErrors).length > 0 || expectedCodPoisha === null) {
    throw new ApiValidationError("Invalid order creation payload.", fieldErrors);
  }

  return {
    externalOrderRef,
    orderDate,
    expectedCodPoisha,
    customerName,
    customerPhone,
    notes,
    idempotencyKey: resolvedKey,
  };
}

export function validateUpdateOrderRequest(
  rawBody: unknown,
): ParsedUpdateOrderInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  assertNoUnexpectedFields(body, UPDATE_ORDER_ALLOWED_KEYS);

  const fieldErrors: Record<string, string> = {};

  if (
    typeof body.rowVersion !== "number" ||
    !Number.isSafeInteger(body.rowVersion) ||
    body.rowVersion < 1
  ) {
    fieldErrors.rowVersion =
      "rowVersion is required and must be a positive integer for optimistic concurrency.";
  }

  let externalOrderRef: string | undefined;
  if ("externalOrderRef" in body) {
    if (typeof body.externalOrderRef !== "string") {
      fieldErrors.externalOrderRef = "externalOrderRef must be a string.";
    } else {
      const trimmed = body.externalOrderRef.trim();
      if (trimmed.length < 1 || trimmed.length > 80) {
        fieldErrors.externalOrderRef =
          "externalOrderRef must be 1 to 80 characters.";
      } else {
        externalOrderRef = trimmed;
      }
    }
  }

  let orderDate: string | undefined;
  if ("orderDate" in body) {
    if (typeof body.orderDate !== "string") {
      fieldErrors.orderDate = "orderDate must be a YYYY-MM-DD string.";
    } else {
      try {
        orderDate = parseIsoDateString(body.orderDate, "orderDate");
      } catch {
        fieldErrors.orderDate = "orderDate must be a valid YYYY-MM-DD calendar date.";
      }
    }
  }

  let expectedCodPoisha: bigint | undefined;
  if ("expectedCodPoisha" in body) {
    const parsed = parseNonNegativePoishaString(
      body.expectedCodPoisha,
      fieldErrors,
    );
    if (parsed !== null) {
      expectedCodPoisha = parsed;
    }
  }

  const customerNameSet = "customerName" in body;
  const customerName = customerNameSet
    ? parseOptionalCustomerName(body.customerName, fieldErrors)
    : null;

  const customerPhoneSet = "customerPhone" in body;
  const customerPhone = customerPhoneSet
    ? parseOptionalCustomerPhone(body.customerPhone, fieldErrors)
    : null;

  const notesSet = "notes" in body;
  const notes = notesSet ? parseOptionalNotes(body.notes, fieldErrors) : null;

  let orderStatus: OrderStatus | undefined;
  if ("orderStatus" in body) {
    if (
      typeof body.orderStatus !== "string" ||
      !(ORDER_STATUSES as readonly string[]).includes(body.orderStatus.trim().toUpperCase())
    ) {
      fieldErrors.orderStatus = `orderStatus must be one of: ${ORDER_STATUSES.join(", ")}.`;
    } else {
      orderStatus = body.orderStatus.trim().toUpperCase() as OrderStatus;
    }
  }

  const hasAnyMutation =
    externalOrderRef !== undefined ||
    orderDate !== undefined ||
    expectedCodPoisha !== undefined ||
    customerNameSet ||
    customerPhoneSet ||
    notesSet ||
    orderStatus !== undefined;

  if (!hasAnyMutation && Object.keys(fieldErrors).length === 0) {
    fieldErrors.body = "Provide at least one editable order field to update.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError("Invalid order update payload.", fieldErrors);
  }

  return {
    rowVersion: body.rowVersion as number,
    externalOrderRef,
    orderDate,
    expectedCodPoisha,
    customerNameSet,
    customerName,
    customerPhoneSet,
    customerPhone,
    notesSet,
    notes,
    orderStatus,
  };
}

export function validateCancelOrderRequest(
  rawBody: unknown,
): ParsedCancelOrderInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  assertNoUnexpectedFields(body, CANCEL_ORDER_ALLOWED_KEYS);

  const fieldErrors: Record<string, string> = {};

  if (
    typeof body.rowVersion !== "number" ||
    !Number.isSafeInteger(body.rowVersion) ||
    body.rowVersion < 1
  ) {
    fieldErrors.rowVersion =
      "rowVersion is required and must be a positive integer.";
  }

  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== "string") {
      fieldErrors.reason = "reason must be a string.";
    } else {
      const trimmed = body.reason.trim();
      if (trimmed.length > 240) {
        fieldErrors.reason = "reason must be 240 characters or fewer.";
      } else {
        reason = trimmed.length > 0 ? trimmed : null;
      }
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError("Invalid order cancellation payload.", fieldErrors);
  }

  return {
    rowVersion: body.rowVersion as number,
    reason,
  };
}

/**
 * Pure UI helper converting user-entered BDT decimal input (e.g., "1500.50")
 * into an exact integer poisha string ("150050") without floating-point math.
 */
export function parseBdtFormInputToPoishaString(rawBdt: string): string | null {
  try {
    const poisha = parseDecimalBdtToBigIntPoisha(rawBdt, { allowNegative: false });
    return poisha.toString();
  } catch {
    return null;
  }
}
