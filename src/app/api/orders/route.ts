import {
  validateCreateOrderRequest,
} from "@/lib/orders/validation";
import {
  apiError,
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  createOrderForOrganization,
  listOrdersWithSummary,
} from "@/server/services/orders";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const url = new URL(request.url);
    const { items, pagination, summary } = await listOrdersWithSummary(
      request.headers,
      url.searchParams,
    );
    return apiSuccess(
      { items, summary },
      { requestId, meta: { pagination } },
    );
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);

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
    const parsed = validateCreateOrderRequest(
      rawBody,
      request.headers.get("idempotency-key"),
    );

    const created = await createOrderForOrganization(
      request.headers,
      parsed,
      requestId,
    );

    return apiSuccess(
      {
        order: created.order,
        auditLogId: created.auditLogId,
        idempotentReplay: created.idempotentReplay,
      },
      {
        status: created.idempotentReplay ? 200 : 201,
        requestId,
        headers: created.idempotentReplay
          ? { "Idempotency-Replayed": "true" }
          : undefined,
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
