import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { CourierServiceError } from "@/server/services/couriers";
import { DiscrepancyServiceError } from "@/server/services/discrepancies";
import { ImportPreviewServiceError } from "@/server/services/import-preview";
import { OrganizationServiceError } from "@/server/services/organization-context";
import { OrderServiceError } from "@/server/services/orders";
import { ReceiptAllocationError } from "@/server/services/receipt-allocation";
import { ReceiptServiceError } from "@/server/services/receipts";
import { ReportServiceError } from "@/server/services/reports";
import { ReconciliationPreviewServiceError } from "@/server/services/reconciliation-preview";
import { ReconciliationSnapshotServiceError } from "@/server/services/reconciliation-runs";
import { SettlementServiceError } from "@/server/services/settlements";
import { ShipmentServiceError } from "@/server/services/shipments";
import {
  ApiRateLimitError,
  RateLimitServiceUnavailableError,
} from "@/server/api/rate-limit";
import {
  EmailConfigurationError,
  EmailProviderError,
  EmailServiceUnavailableError,
} from "@/server/email/service";
import { ApiValidationError } from "@/server/api/validation";
import {
  recordApiResponseMetric,
  recordFinancialGatewayError,
} from "@/server/observability/metrics";

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,64}$/;

export function resolveRequestId(headers?: Headers): string {
  const incoming = headers?.get("x-request-id")?.trim() ?? "";
  if (incoming && SAFE_REQUEST_ID_PATTERN.test(incoming)) {
    return incoming;
  }
  return randomUUID();
}

function buildStandardHeaders(
  requestId: string,
  extra?: Record<string, string>,
): Record<string, string> {
  return {
    "Cache-Control": "private, no-store",
    Vary: "Cookie",
    "X-Request-Id": requestId,
    ...extra,
  };
}

export function apiSuccess<T>(
  data: T,
  options: {
    readonly status?: number;
    readonly requestId: string;
    readonly meta?: Record<string, unknown>;
    readonly headers?: Record<string, string>;
  },
): NextResponse {
  const payload = options.meta
    ? { ok: true, requestId: options.requestId, data, meta: options.meta }
    : { ok: true, requestId: options.requestId, data };

  return NextResponse.json(payload, {
    status: options.status ?? 200,
    headers: buildStandardHeaders(options.requestId, options.headers),
  });
}

export function apiError(options: {
  readonly code: string;
  readonly message: string;
  readonly status: number;
  readonly requestId: string;
  readonly details?: Record<string, unknown>;
  readonly headers?: Record<string, string>;
}): NextResponse {
  const errorBody = options.details
    ? {
        code: options.code,
        message: options.message,
        details: options.details,
      }
    : {
        code: options.code,
        message: options.message,
      };

  if (options.status === 429 || options.status === 503 || options.status >= 500) {
    recordApiResponseMetric({
      route: "/api/error",
      status: options.status,
    });
  }

  return NextResponse.json(
    {
      ok: false,
      requestId: options.requestId,
      error: errorBody,
    },
    {
      status: options.status,
      headers: buildStandardHeaders(options.requestId, options.headers),
    },
  );
}

export function apiMethodNotAllowed(
  allowedMethods: readonly string[],
  requestId: string,
): NextResponse {
  return apiError({
    code: "METHOD_NOT_ALLOWED",
    message: `Method not allowed. Use ${allowedMethods.join(" or ")}.`,
    status: 405,
    requestId,
    headers: { Allow: allowedMethods.join(", ") },
  });
}

function mapReceiptAllocationStatus(error: ReceiptAllocationError): number {
  switch (error.code) {
    case "INVALID_PARAMETERS":
    case "INVALID_ALLOCATION_AMOUNT":
    case "INVALID_IDEMPOTENCY_KEY":
      return 400;
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
    case "MEMBERSHIP_SUSPENDED":
    case "TENANT_CONTEXT_INVALID":
    case "SYNTHETIC_IMPORT_DISABLED":
    case "SYNTHETIC_WORKSPACE_NOT_ALLOWED":
    case "LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION":
      return 403;
    case "RECEIPT_NOT_FOUND":
    case "BATCH_NOT_FOUND":
      return 404;
    case "RECEIPT_NOT_RECORDED":
    case "SYNTHETIC_RECEIPT_NOT_ALLOCATABLE":
    case "BATCH_NON_POSITIVE_SETTLEMENT":
    case "SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE":
    case "SYNTHETIC_ALLOCATION_IMMUTABLE":
    case "COURIER_MISMATCH":
    case "CURRENCY_MISMATCH":
    case "DUPLICATE_ACTIVE_ALLOCATION":
    case "IDEMPOTENCY_KEY_CONFLICT":
    case "RECEIPT_OVER_ALLOCATION":
    case "BATCH_OVER_ALLOCATION":
    case "SERIALIZATION_FAILURE":
    case "DEADLOCK_DETECTED":
      return 409;
    case "LOCK_TIMEOUT":
      return 503;
    default:
      return 422;
  }
}

export function mapApiException(
  error: unknown,
  requestId: string,
): NextResponse {
  if (error instanceof ApiValidationError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
      details: error.details,
    });
  }

  if (error instanceof ApiRateLimitError) {
    return apiError({
      code: "RATE_LIMIT_EXCEEDED",
      message: error.message,
      status: 429,
      requestId,
      headers: { "Retry-After": String(error.retryAfterSeconds) },
    });
  }

  if (error instanceof RateLimitServiceUnavailableError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: 503,
      requestId,
    });
  }

  if (
    error instanceof EmailProviderError ||
    error instanceof EmailServiceUnavailableError ||
    error instanceof EmailConfigurationError
  ) {
    return apiError({
      code: error.code,
      message: error.message,
      status: 503,
      requestId,
    });
  }

  if (error instanceof OrganizationServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
      details: error.availableWorkspaces
        ? {
            availableWorkspaceIds: error.availableWorkspaces.map(
              (w) => w.organization.id,
            ),
          }
        : undefined,
    });
  }

  if (error instanceof ReceiptAllocationError) {
    recordFinancialGatewayError(error.code);
    return apiError({
      code: error.code,
      message: error.message,
      status: mapReceiptAllocationStatus(error),
      requestId,
    });
  }

  if (error instanceof OrderServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
    });
  }

  if (error instanceof CourierServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
    });
  }

  if (error instanceof ShipmentServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
    });
  }

  if (error instanceof ImportPreviewServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
      details: error.details,
    });
  }

  if (error instanceof ReconciliationPreviewServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
    });
  }

  if (error instanceof ReconciliationSnapshotServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
    });
  }

  if (error instanceof DiscrepancyServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
    });
  }

  if (error instanceof SettlementServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
    });
  }

  if (error instanceof ReceiptServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
    });
  }

  if (error instanceof ReportServiceError) {
    return apiError({
      code: error.code,
      message: error.message,
      status: error.statusCode,
      requestId,
      details: error.details,
    });
  }

  return apiError({
    code: "INTERNAL_SERVER_ERROR",
    message: "An unexpected error occurred while processing your request.",
    status: 500,
    requestId,
  });
}
