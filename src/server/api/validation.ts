import { isValidUuid } from "../../lib/organizations/validation.ts";
import { parseDbBigIntPoisha } from "../db/poisha.ts";

export class ApiValidationError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, string>;

  constructor(
    message: string,
    details?: Record<string, string>,
    code = "INVALID_INPUT",
    statusCode = 400,
  ) {
    super(message);
    this.name = "ApiValidationError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface PaginationParams {
  readonly page: number;
  readonly limit: number;
  readonly offset: number;
}

export interface PaginationMeta {
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly totalPages: number;
  readonly hasNextPage: boolean;
  readonly hasPreviousPage: boolean;
}

export type SortDirection = "asc" | "desc";

export interface ParsedReceiptAllocationBody {
  readonly receiptId: string;
  readonly settlementBatchId: string;
  readonly allocatedPoisha: bigint;
  readonly idempotencyKey: string;
}

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_PAGE = 1_000;
const MAX_LIMIT = 100;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const POSITIVE_POISHA_STRING_PATTERN = /^[1-9]\d{0,18}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export function parsePagination(searchParams: URLSearchParams): PaginationParams {
  const rawPage = searchParams.get("page");
  const rawLimit = searchParams.get("limit");

  let page = DEFAULT_PAGE;
  if (rawPage !== null && rawPage.trim() !== "") {
    if (!/^\d+$/.test(rawPage.trim())) {
      throw new ApiValidationError("Invalid page parameter.", {
        page: "Page must be a positive integer between 1 and 1000.",
      });
    }
    page = Number.parseInt(rawPage.trim(), 10);
    if (!Number.isSafeInteger(page) || page < 1 || page > MAX_PAGE) {
      throw new ApiValidationError("Invalid page parameter.", {
        page: `Page must be between 1 and ${MAX_PAGE}.`,
      });
    }
  }

  let limit = DEFAULT_LIMIT;
  if (rawLimit !== null && rawLimit.trim() !== "") {
    if (!/^\d+$/.test(rawLimit.trim())) {
      throw new ApiValidationError("Invalid limit parameter.", {
        limit: `Limit must be a positive integer between 1 and ${MAX_LIMIT}.`,
      });
    }
    limit = Number.parseInt(rawLimit.trim(), 10);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new ApiValidationError("Invalid limit parameter.", {
        limit: `Limit must be between 1 and ${MAX_LIMIT}.`,
      });
    }
  }

  return {
    page,
    limit,
    offset: (page - 1) * limit,
  };
}

export function buildPaginationMeta(
  pagination: PaginationParams,
  total: number,
): PaginationMeta {
  const safeTotal = Math.max(0, total);
  const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / pagination.limit);
  return {
    page: pagination.page,
    limit: pagination.limit,
    total: safeTotal,
    totalPages,
    hasNextPage: pagination.page < totalPages,
    hasPreviousPage: pagination.page > 1 && totalPages > 0,
  };
}

export function parseOptionalUuidParam(
  searchParams: URLSearchParams,
  key: string,
): string | null {
  const raw = searchParams.get(key);
  if (raw === null || raw.trim() === "") {
    return null;
  }
  const trimmed = raw.trim();
  if (!isValidUuid(trimmed)) {
    throw new ApiValidationError(`Invalid ${key} parameter.`, {
      [key]: `${key} must be a valid UUID.`,
    });
  }
  return trimmed;
}

export function parseOptionalEnumParam<T extends string>(
  searchParams: URLSearchParams,
  key: string,
  allowed: readonly T[],
): T | null {
  const raw = searchParams.get(key);
  if (raw === null || raw.trim() === "") {
    return null;
  }
  const normalized = raw.trim().toUpperCase();
  if (!(allowed as readonly string[]).includes(normalized)) {
    throw new ApiValidationError(`Invalid ${key} filter value.`, {
      [key]: `Allowed values: ${allowed.join(", ")}.`,
    });
  }
  return normalized as T;
}

export function parseIsoDateString(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) {
    throw new ApiValidationError(`Invalid ${fieldName} format.`, {
      [fieldName]: "Expected YYYY-MM-DD calendar date.",
    });
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const utc = new Date(Date.UTC(year, month - 1, day));

  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    throw new ApiValidationError(`Invalid ${fieldName} calendar date.`, {
      [fieldName]: "Must be a valid calendar date.",
    });
  }

  return trimmed;
}

export function parseOptionalDateRange(searchParams: URLSearchParams): {
  readonly dateFrom: string | null;
  readonly dateTo: string | null;
} {
  const rawFrom = searchParams.get("dateFrom");
  const rawTo = searchParams.get("dateTo");

  const dateFrom =
    rawFrom !== null && rawFrom.trim() !== ""
      ? parseIsoDateString(rawFrom, "dateFrom")
      : null;
  const dateTo =
    rawTo !== null && rawTo.trim() !== ""
      ? parseIsoDateString(rawTo, "dateTo")
      : null;

  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new ApiValidationError("Invalid date range.", {
      dateRange: "dateFrom cannot be later than dateTo.",
    });
  }

  return { dateFrom, dateTo };
}

export function parseOptionalSearchParam(
  searchParams: URLSearchParams,
): string | null {
  const raw = searchParams.get("search");
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > 100) {
    throw new ApiValidationError("Search query is too long.", {
      search: "Search query must be 100 characters or fewer.",
    });
  }
  return trimmed;
}

/**
 * Escapes LIKE/ILIKE wildcard characters so parameterized search terms never
 * behave as unintended wildcard expansions.
 */
export function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function parseAllowlistedSort<T extends string>(
  searchParams: URLSearchParams,
  allowedSortFields: readonly T[],
  defaultSortBy: T,
  defaultSortDir: SortDirection = "desc",
): { readonly sortBy: T; readonly sortDir: SortDirection } {
  const rawSortBy = searchParams.get("sortBy");
  const rawSortDir = searchParams.get("sortDir");

  let sortBy: T = defaultSortBy;
  if (rawSortBy !== null && rawSortBy.trim() !== "") {
    const trimmed = rawSortBy.trim();
    if (!(allowedSortFields as readonly string[]).includes(trimmed)) {
      throw new ApiValidationError("Invalid sortBy parameter.", {
        sortBy: `Allowed values: ${allowedSortFields.join(", ")}.`,
      });
    }
    sortBy = trimmed as T;
  }

  let sortDir: SortDirection = defaultSortDir;
  if (rawSortDir !== null && rawSortDir.trim() !== "") {
    const normalized = rawSortDir.trim().toLowerCase();
    if (normalized !== "asc" && normalized !== "desc") {
      throw new ApiValidationError("Invalid sortDir parameter.", {
        sortDir: "Allowed values: asc, desc.",
      });
    }
    sortDir = normalized;
  }

  return { sortBy, sortDir };
}

/**
 * Validates the JSON payload (and optional Idempotency-Key header) for
 * POST /api/receipt-allocations.
 *
 * Security & Precision Rules:
 * - `allocatedPoisha` MUST be a strictly positive integer decimal string
 *   (no floating-point numbers, no decimals, no negative/zero values, within BIGINT max).
 * - `idempotencyKey` is mandatory (8-128 safe ASCII characters).
 * - Client-supplied identity/tenant/role fields are ignored and never trusted.
 */
export function validateReceiptAllocationRequest(
  rawBody: unknown,
  headerIdempotencyKey?: string | null,
): ParsedReceiptAllocationBody {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  const fieldErrors: Record<string, string> = {};

  const receiptId =
    typeof body.receiptId === "string" ? body.receiptId.trim() : "";
  if (!isValidUuid(receiptId)) {
    fieldErrors.receiptId = "receiptId must be a valid UUID.";
  }

  const settlementBatchId =
    typeof body.settlementBatchId === "string"
      ? body.settlementBatchId.trim()
      : "";
  if (!isValidUuid(settlementBatchId)) {
    fieldErrors.settlementBatchId = "settlementBatchId must be a valid UUID.";
  }

  let allocatedPoisha: bigint | null = null;
  if (typeof body.allocatedPoisha !== "string") {
    fieldErrors.allocatedPoisha =
      "allocatedPoisha must be a positive integer decimal string in poisha (e.g. \"10000\").";
  } else {
    const rawPoisha = body.allocatedPoisha.trim();
    if (!POSITIVE_POISHA_STRING_PATTERN.test(rawPoisha)) {
      fieldErrors.allocatedPoisha =
        "allocatedPoisha must be a strictly positive integer decimal string without decimals or signs.";
    } else {
      try {
        allocatedPoisha = parseDbBigIntPoisha(rawPoisha, "allocatedPoisha");
        if (allocatedPoisha <= BigInt(0)) {
          fieldErrors.allocatedPoisha =
            "allocatedPoisha must be greater than zero.";
          allocatedPoisha = null;
        }
      } catch {
        fieldErrors.allocatedPoisha =
          "allocatedPoisha exceeds maximum supported PostgreSQL BIGINT value.";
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

  if (Object.keys(fieldErrors).length > 0 || allocatedPoisha === null) {
    throw new ApiValidationError(
      "Invalid receipt allocation request payload.",
      fieldErrors,
    );
  }

  return {
    receiptId,
    settlementBatchId,
    allocatedPoisha,
    idempotencyKey: resolvedKey,
  };
}
