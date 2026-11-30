import { validateTransitionShipmentStatusRequest } from "@/lib/logistics/validation";
import {
  apiError,
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import { transitionShipmentStatusForOrganization } from "@/server/services/shipments";

export async function POST(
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
    const parsed = validateTransitionShipmentStatusRequest(rawBody);
    const transitioned = await transitionShipmentStatusForOrganization(
      request.headers,
      id,
      parsed,
      requestId,
    );
    return apiSuccess(transitioned, { requestId });
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function GET(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["POST"], resolveRequestId(request.headers));
}

export async function PUT(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["POST"], resolveRequestId(request.headers));
}

export async function PATCH(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["POST"], resolveRequestId(request.headers));
}

export async function DELETE(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["POST"], resolveRequestId(request.headers));
}
