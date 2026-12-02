import {
  apiError,
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import { validateReceiptAllocationRequest } from "@/server/api/validation";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import { formatExactBigIntPoishaToDecimal } from "@/server/db/poisha";
import { listReceiptAllocations } from "@/server/services/business-reads";
import { executeAuthenticatedReceiptAllocation } from "@/server/services/financial-allocation-gateway";

const ALLOCATION_WRITE_LIMIT = 40;
const ALLOCATION_WRITE_WINDOW_MS = 60_000;

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const url = new URL(request.url);
    const { items, pagination } = await listReceiptAllocations(
      request.headers,
      url.searchParams,
    );
    return apiSuccess(
      { items },
      { requestId, meta: { pagination } },
    );
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);

  // 1. Strict same-origin / CSRF guard on all mutations
  const originCheck = validateSameOriginRequest(
    request.headers,
    process.env.BETTER_AUTH_URL,
  );
  if (!originCheck.ok) {
    return apiError({
      code: "INVALID_ORIGIN",
      message: "Cross-origin requests are not permitted.",
      status: 403,
      requestId,
    });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return apiError({
      code: "INVALID_INPUT",
      message: "Request body must be valid JSON.",
      status: 400,
      requestId,
    });
  }

  try {
    // 2. Strict boundary validation (positive integer poisha string + mandatory idempotencyKey)
    const parsed = validateReceiptAllocationRequest(
      rawBody,
      request.headers.get("idempotency-key"),
    );

    // 3. Pre-auth IP/origin-level rate limit bucket before DB mutation
    const rateKey =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "loopback";
    checkApiRateLimit({
      scope: "api:write:receipt-allocations",
      key: `${rateKey}:${parsed.receiptId}`,
      limit: ALLOCATION_WRITE_LIMIT,
      windowMs: ALLOCATION_WRITE_WINDOW_MS,
    });

    // 4. Execute through authenticated RBAC + DB SECURITY DEFINER gateway
    const { result } = await executeAuthenticatedReceiptAllocation(
      request.headers,
      {
        receiptId: parsed.receiptId,
        settlementBatchId: parsed.settlementBatchId,
        allocatedPoisha: parsed.allocatedPoisha,
        idempotencyKey: parsed.idempotencyKey,
        requestId,
      },
    );

    const isReplay = result.idempotentReplay === true;
    const provenanceClass = result.provenanceClass ?? "LEGACY_UNCLASSIFIED";
    const isSyntheticTest = provenanceClass === "SYNTHETIC_TEST";

    return apiSuccess(
      {
        allocation: {
          allocationId: result.allocationId,
          auditLogId: result.auditLogId,
          provenanceClass,
          isSyntheticTest,
          ...(isSyntheticTest
            ? {
                syntheticTestNotice:
                  "Synthetic Test Payment Allocation — Not a Verified Bank Receipt. Isolated from real/legacy dashboard totals.",
              }
            : {}),
          allocatedPoisha: result.allocatedPoisha.toString(),
          allocatedBdt: formatExactBigIntPoishaToDecimal(result.allocatedPoisha),
          receiptTotalAllocatedPoisha:
            result.receiptTotalAllocatedPoisha.toString(),
          receiptTotalAllocatedBdt: formatExactBigIntPoishaToDecimal(
            result.receiptTotalAllocatedPoisha,
          ),
          receiptRemainingPoisha: result.receiptRemainingPoisha.toString(),
          receiptRemainingBdt: formatExactBigIntPoishaToDecimal(
            result.receiptRemainingPoisha,
          ),
          batchTotalAllocatedPoisha: result.batchTotalAllocatedPoisha.toString(),
          batchTotalAllocatedBdt: formatExactBigIntPoishaToDecimal(
            result.batchTotalAllocatedPoisha,
          ),
          batchAwaitingConfirmationPoisha:
            result.batchAwaitingConfirmationPoisha.toString(),
          batchAwaitingConfirmationBdt: formatExactBigIntPoishaToDecimal(
            result.batchAwaitingConfirmationPoisha,
          ),
          batchStatus: result.batchStatus,
          idempotentReplay: isReplay,
        },
      },
      {
        status: isReplay ? 200 : 201,
        requestId,
        headers: isReplay ? { "Idempotency-Replayed": "true" } : undefined,
      },
    );
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function PUT(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET", "POST"], resolveRequestId(request.headers));
}

export async function PATCH(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET", "POST"], resolveRequestId(request.headers));
}

export async function DELETE(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET", "POST"], resolveRequestId(request.headers));
}
