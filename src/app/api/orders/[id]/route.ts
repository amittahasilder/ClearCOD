import { validateUpdateOrderRequest } from "@/lib/orders/validation";
import {
  apiError,
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  getOrderDetailById,
  updateOrderForOrganization,
} from "@/server/services/orders";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const { id } = await context.params;
    const order = await getOrderDetailById(request.headers, id);
    return apiSuccess({ order }, { requestId });
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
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
    const { id } = await context.params;
    const parsed = validateUpdateOrderRequest(rawBody);
    const updated = await updateOrderForOrganization(
      request.headers,
      id,
      parsed,
      requestId,
    );
    return apiSuccess(
      {
        order: updated.order,
        auditLogId: updated.auditLogId,
      },
      { requestId },
    );
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function POST(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET", "PATCH"], resolveRequestId(request.headers));
}

export async function PUT(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET", "PATCH"], resolveRequestId(request.headers));
}

export async function DELETE(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET", "PATCH"], resolveRequestId(request.headers));
}
