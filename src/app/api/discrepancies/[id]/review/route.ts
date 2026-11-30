import {
  apiError,
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import { transitionDiscrepancyCase } from "@/server/services/discrepancies";

const MAX_JSON_BYTES = 32 * 1024;

interface RouteContext {
  readonly params: Promise<{ id: string }>;
}

export async function POST(
  request: Request,
  context: RouteContext,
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

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return apiError({
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Content-Type must be application/json.",
      status: 415,
      requestId,
    });
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return apiError({
      code: "INVALID_INPUT",
      message: "Unable to read request body.",
      status: 400,
      requestId,
    });
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_JSON_BYTES) {
    return apiError({
      code: "PAYLOAD_TOO_LARGE",
      message: "Request payload exceeds maximum allowed size.",
      status: 413,
      requestId,
    });
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(rawText);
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
    const updated = await transitionDiscrepancyCase(
      request.headers,
      id,
      rawBody,
      requestId,
    );
    return apiSuccess(updated, { requestId });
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
