import { ApiValidationError, parseIsoDateString } from "../../server/api/validation.ts";
import {
  assertValidPgBigIntPoisha,
  parseDbBigIntPoisha,
} from "../../server/db/poisha.ts";

export const SHIPMENT_STATUSES = [
  "DISPATCHED",
  "DELIVERED",
  "PARTIAL_DELIVERED",
  "RETURNED",
  "CANCELLED",
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const SHIPMENT_TRANSITION_TARGETS = [
  "DELIVERED",
  "PARTIAL_DELIVERED",
  "RETURNED",
  "CANCELLED",
] as const;

export type ShipmentTransitionTarget =
  (typeof SHIPMENT_TRANSITION_TARGETS)[number];

export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  DISPATCHED: "Dispatched (Manual)",
  DELIVERED: "Delivered (Manual)",
  PARTIAL_DELIVERED: "Partial Delivered (Manual)",
  RETURNED: "Returned (Manual)",
  CANCELLED: "Cancelled (Manual)",
};

export const SHIPMENT_DATA_SOURCES = ["MANUAL", "CSV_IMPORT"] as const;
export type ShipmentDataSource = (typeof SHIPMENT_DATA_SOURCES)[number];

const COURIER_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const NON_NEGATIVE_POISHA_PATTERN = /^(?:0|[1-9]\d{0,18})$/;

const CREATE_COURIER_ALLOWED_KEYS = new Set([
  "code",
  "displayName",
  "merchantAccountRef",
]);

const UPDATE_COURIER_ALLOWED_KEYS = new Set([
  "rowVersion",
  "code",
  "displayName",
  "merchantAccountRef",
  "isActive",
]);

const CREATE_SHIPMENT_ALLOWED_KEYS = new Set([
  "orderId",
  "courierId",
  "consignmentId",
  "dispatchDate",
  "routeZone",
  "note",
  "idempotencyKey",
]);

const UPDATE_SHIPMENT_ALLOWED_KEYS = new Set([
  "rowVersion",
  "consignmentId",
  "dispatchDate",
  "routeZone",
  "note",
]);

const TRANSITION_SHIPMENT_ALLOWED_KEYS = new Set([
  "rowVersion",
  "status",
  "statusDate",
  "codCollectedPoisha",
  "note",
]);

export interface ParsedCreateCourierInput {
  readonly code: string;
  readonly displayName: string;
  readonly merchantAccountRef: string | null;
}

export interface ParsedUpdateCourierInput {
  readonly rowVersion: number;
  readonly code?: string;
  readonly displayName?: string;
  readonly merchantAccountRefSet: boolean;
  readonly merchantAccountRef: string | null;
  readonly isActive?: boolean;
}

export interface ParsedCreateShipmentInput {
  readonly orderId: string;
  readonly courierId: string;
  readonly consignmentId: string;
  readonly dispatchDate: string;
  readonly routeZone: string | null;
  readonly note: string;
  readonly idempotencyKey: string;
}

export interface ParsedUpdateShipmentInput {
  readonly rowVersion: number;
  readonly consignmentId?: string;
  readonly dispatchDate?: string;
  readonly routeZoneSet: boolean;
  readonly routeZone: string | null;
  readonly noteSet: boolean;
  readonly note: string | null;
}

export interface ParsedTransitionShipmentStatusInput {
  readonly rowVersion: number;
  readonly status: ShipmentTransitionTarget;
  readonly statusDate: string;
  readonly codCollectedPoisha: bigint | null;
  readonly note: string | null;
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

function parsePositiveRowVersion(
  raw: unknown,
  fieldErrors: Record<string, string>,
): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
    fieldErrors.rowVersion = "rowVersion must be a positive integer.";
    return 0;
  }
  return raw;
}

function parseOptionalNonNegativePoishaString(
  raw: unknown,
  fieldErrors: Record<string, string>,
  fieldName = "codCollectedPoisha",
): bigint | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    fieldErrors[fieldName] =
      `${fieldName} must be a non-negative integer decimal string in poisha.`;
    return null;
  }
  const trimmed = raw.trim();
  if (!NON_NEGATIVE_POISHA_PATTERN.test(trimmed)) {
    fieldErrors[fieldName] =
      `${fieldName} must be a non-negative integer decimal string without decimals or signs.`;
    return null;
  }
  try {
    const parsed = parseDbBigIntPoisha(trimmed, fieldName);
    if (parsed < BigInt(0)) {
      fieldErrors[fieldName] = `${fieldName} cannot be negative.`;
      return null;
    }
    return assertValidPgBigIntPoisha(parsed, fieldName);
  } catch {
    fieldErrors[fieldName] =
      `${fieldName} exceeds maximum supported PostgreSQL BIGINT value.`;
    return null;
  }
}

export function validateCreateCourierRequest(
  rawBody: unknown,
): ParsedCreateCourierInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  assertNoUnexpectedFields(body, CREATE_COURIER_ALLOWED_KEYS);

  const fieldErrors: Record<string, string> = {};

  const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!COURIER_CODE_PATTERN.test(code)) {
    fieldErrors.code =
      "code is required (2-40 letters, digits, '_' or '-', starting with a letter or digit).";
  }

  const displayName =
    typeof body.displayName === "string" ? body.displayName.trim() : "";
  if (displayName.length < 2 || displayName.length > 80) {
    fieldErrors.displayName =
      "displayName is required and must be 2 to 80 characters.";
  }

  let merchantAccountRef: string | null = null;
  if (body.merchantAccountRef !== undefined && body.merchantAccountRef !== null) {
    if (typeof body.merchantAccountRef !== "string") {
      fieldErrors.merchantAccountRef = "merchantAccountRef must be a string.";
    } else {
      const trimmed = body.merchantAccountRef.trim();
      if (trimmed.length > 80) {
        fieldErrors.merchantAccountRef =
          "merchantAccountRef must be 80 characters or fewer.";
      } else if (trimmed.length > 0) {
        merchantAccountRef = trimmed;
      }
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError("Invalid courier creation payload.", fieldErrors);
  }

  return {
    code,
    displayName,
    merchantAccountRef,
  };
}

export function validateUpdateCourierRequest(
  rawBody: unknown,
): ParsedUpdateCourierInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  assertNoUnexpectedFields(body, UPDATE_COURIER_ALLOWED_KEYS);

  const fieldErrors: Record<string, string> = {};
  const rowVersion = parsePositiveRowVersion(body.rowVersion, fieldErrors);

  let code: string | undefined;
  let displayName: string | undefined;
  let merchantAccountRefSet = false;
  let merchantAccountRef: string | null = null;
  let isActive: boolean | undefined;
  let hasMutation = false;

  if (body.code !== undefined) {
    hasMutation = true;
    if (typeof body.code !== "string" || !COURIER_CODE_PATTERN.test(body.code.trim())) {
      fieldErrors.code =
        "code must be 2-40 letters, digits, '_' or '-', starting with a letter or digit.";
    } else {
      code = body.code.trim().toUpperCase();
    }
  }

  if (body.displayName !== undefined) {
    hasMutation = true;
    if (typeof body.displayName !== "string") {
      fieldErrors.displayName = "displayName must be a string.";
    } else {
      const trimmed = body.displayName.trim();
      if (trimmed.length < 2 || trimmed.length > 80) {
        fieldErrors.displayName = "displayName must be 2 to 80 characters.";
      } else {
        displayName = trimmed;
      }
    }
  }

  if (body.merchantAccountRef !== undefined) {
    hasMutation = true;
    merchantAccountRefSet = true;
    if (body.merchantAccountRef === null) {
      merchantAccountRef = null;
    } else if (typeof body.merchantAccountRef !== "string") {
      fieldErrors.merchantAccountRef = "merchantAccountRef must be a string or null.";
    } else {
      const trimmed = body.merchantAccountRef.trim();
      if (trimmed.length > 80) {
        fieldErrors.merchantAccountRef =
          "merchantAccountRef must be 80 characters or fewer.";
      } else {
        merchantAccountRef = trimmed.length > 0 ? trimmed : null;
      }
    }
  }

  if (body.isActive !== undefined) {
    hasMutation = true;
    if (typeof body.isActive !== "boolean") {
      fieldErrors.isActive = "isActive must be a boolean.";
    } else {
      isActive = body.isActive;
    }
  }

  if (!hasMutation) {
    fieldErrors.body = "At least one updatable courier field must be provided.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError("Invalid courier update payload.", fieldErrors);
  }

  return {
    rowVersion,
    code,
    displayName,
    merchantAccountRefSet,
    merchantAccountRef,
    isActive,
  };
}

export function validateCreateShipmentRequest(
  rawBody: unknown,
  headerIdempotencyKey?: string | null,
): ParsedCreateShipmentInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  assertNoUnexpectedFields(body, CREATE_SHIPMENT_ALLOWED_KEYS);

  const fieldErrors: Record<string, string> = {};

  const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
  if (!UUID_PATTERN.test(orderId)) {
    fieldErrors.orderId = "orderId must be a valid UUID.";
  }

  const courierId = typeof body.courierId === "string" ? body.courierId.trim() : "";
  if (!UUID_PATTERN.test(courierId)) {
    fieldErrors.courierId = "courierId must be a valid UUID.";
  }

  const consignmentId =
    typeof body.consignmentId === "string" ? body.consignmentId.trim() : "";
  if (consignmentId.length < 1 || consignmentId.length > 80) {
    fieldErrors.consignmentId =
      "consignmentId is required and must be 1 to 80 characters.";
  }

  let dispatchDate = "";
  if (typeof body.dispatchDate !== "string" || body.dispatchDate.trim() === "") {
    fieldErrors.dispatchDate = "dispatchDate is required (YYYY-MM-DD).";
  } else {
    try {
      dispatchDate = parseIsoDateString(body.dispatchDate, "dispatchDate");
    } catch {
      fieldErrors.dispatchDate = "dispatchDate must be a valid YYYY-MM-DD date.";
    }
  }

  let routeZone: string | null = null;
  if (body.routeZone !== undefined && body.routeZone !== null) {
    if (typeof body.routeZone !== "string") {
      fieldErrors.routeZone = "routeZone must be a string.";
    } else {
      const trimmed = body.routeZone.trim();
      if (trimmed.length > 80) {
        fieldErrors.routeZone = "routeZone must be 80 characters or fewer.";
      } else if (trimmed.length > 0) {
        routeZone = trimmed;
      }
    }
  }

  let note = "";
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") {
      fieldErrors.note = "note must be a string.";
    } else {
      const trimmed = body.note.trim();
      if (trimmed.length > 500) {
        fieldErrors.note = "note must be 500 characters or fewer.";
      } else {
        note = trimmed;
      }
    }
  }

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

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError("Invalid shipment creation payload.", fieldErrors);
  }

  return {
    orderId,
    courierId,
    consignmentId,
    dispatchDate,
    routeZone,
    note,
    idempotencyKey: resolvedKey,
  };
}

export function validateUpdateShipmentRequest(
  rawBody: unknown,
): ParsedUpdateShipmentInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  assertNoUnexpectedFields(body, UPDATE_SHIPMENT_ALLOWED_KEYS);

  const fieldErrors: Record<string, string> = {};
  const rowVersion = parsePositiveRowVersion(body.rowVersion, fieldErrors);

  let consignmentId: string | undefined;
  let dispatchDate: string | undefined;
  let routeZoneSet = false;
  let routeZone: string | null = null;
  let noteSet = false;
  let note: string | null = null;
  let hasMutation = false;

  if (body.consignmentId !== undefined) {
    hasMutation = true;
    if (typeof body.consignmentId !== "string") {
      fieldErrors.consignmentId = "consignmentId must be a string.";
    } else {
      const trimmed = body.consignmentId.trim();
      if (trimmed.length < 1 || trimmed.length > 80) {
        fieldErrors.consignmentId = "consignmentId must be 1 to 80 characters.";
      } else {
        consignmentId = trimmed;
      }
    }
  }

  if (body.dispatchDate !== undefined) {
    hasMutation = true;
    if (typeof body.dispatchDate !== "string") {
      fieldErrors.dispatchDate = "dispatchDate must be a YYYY-MM-DD date string.";
    } else {
      try {
        dispatchDate = parseIsoDateString(body.dispatchDate, "dispatchDate");
      } catch {
        fieldErrors.dispatchDate = "dispatchDate must be a valid YYYY-MM-DD date.";
      }
    }
  }

  if (body.routeZone !== undefined) {
    hasMutation = true;
    routeZoneSet = true;
    if (body.routeZone === null) {
      routeZone = null;
    } else if (typeof body.routeZone !== "string") {
      fieldErrors.routeZone = "routeZone must be a string or null.";
    } else {
      const trimmed = body.routeZone.trim();
      if (trimmed.length > 80) {
        fieldErrors.routeZone = "routeZone must be 80 characters or fewer.";
      } else {
        routeZone = trimmed.length > 0 ? trimmed : null;
      }
    }
  }

  if (body.note !== undefined) {
    hasMutation = true;
    noteSet = true;
    if (body.note === null) {
      note = "";
    } else if (typeof body.note !== "string") {
      fieldErrors.note = "note must be a string or null.";
    } else {
      const trimmed = body.note.trim();
      if (trimmed.length > 500) {
        fieldErrors.note = "note must be 500 characters or fewer.";
      } else {
        note = trimmed;
      }
    }
  }

  if (!hasMutation) {
    fieldErrors.body = "At least one updatable shipment field must be provided.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError("Invalid shipment update payload.", fieldErrors);
  }

  return {
    rowVersion,
    consignmentId,
    dispatchDate,
    routeZoneSet,
    routeZone,
    noteSet,
    note,
  };
}

export function validateTransitionShipmentStatusRequest(
  rawBody: unknown,
): ParsedTransitionShipmentStatusInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  assertNoUnexpectedFields(body, TRANSITION_SHIPMENT_ALLOWED_KEYS);

  const fieldErrors: Record<string, string> = {};
  const rowVersion = parsePositiveRowVersion(body.rowVersion, fieldErrors);

  const rawStatus = typeof body.status === "string" ? body.status.trim() : "";
  if (!(SHIPMENT_TRANSITION_TARGETS as readonly string[]).includes(rawStatus)) {
    fieldErrors.status =
      "status must be one of DELIVERED, PARTIAL_DELIVERED, RETURNED, or CANCELLED.";
  }

  let statusDate = "";
  if (typeof body.statusDate !== "string" || body.statusDate.trim() === "") {
    fieldErrors.statusDate = "statusDate is required (YYYY-MM-DD).";
  } else {
    try {
      statusDate = parseIsoDateString(body.statusDate, "statusDate");
    } catch {
      fieldErrors.statusDate = "statusDate must be a valid YYYY-MM-DD date.";
    }
  }

  const codCollectedPoisha = parseOptionalNonNegativePoishaString(
    body.codCollectedPoisha,
    fieldErrors,
  );

  if (
    rawStatus === "PARTIAL_DELIVERED" &&
    codCollectedPoisha === null &&
    !fieldErrors.codCollectedPoisha
  ) {
    fieldErrors.codCollectedPoisha =
      "codCollectedPoisha is required when recording PARTIAL_DELIVERED status.";
  }

  if (
    (rawStatus === "RETURNED" || rawStatus === "CANCELLED") &&
    codCollectedPoisha !== null &&
    codCollectedPoisha !== BigInt(0)
  ) {
    fieldErrors.codCollectedPoisha =
      "RETURNED or CANCELLED shipments cannot record positive collected COD.";
  }

  let note: string | null = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") {
      fieldErrors.note = "note must be a string.";
    } else {
      const trimmed = body.note.trim();
      if (trimmed.length > 500) {
        fieldErrors.note = "note must be 500 characters or fewer.";
      } else if (trimmed.length > 0) {
        note = trimmed;
      }
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiValidationError(
      "Invalid shipment status transition payload.",
      fieldErrors,
    );
  }

  return {
    rowVersion,
    status: rawStatus as ShipmentTransitionTarget,
    statusDate,
    codCollectedPoisha,
    note,
  };
}
