import {
  apiError,
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  listReconciliationRuns,
  saveReconciliationRun,
} from "@/server/services/reconciliation-runs";

const MAX_JSON_BYTES = 64 * 1024;

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const url = new URL(request.url);
    const result = await listReconciliationRuns(
      request.headers,
      url.searchParams,
    );
    return apiSuccess(
      {
        runs: result.runs,
        activeOverview: result.activeOverview,
        syntheticTestNotice: result.syntheticTestNotice,
        varianceInterpretationNotice: result.varianceInterpretationNotice,
        paymentDisclaimerNotice: result.paymentDisclaimerNotice,
      },
      { requestId, meta: { pagination: result.pagination } },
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
    const receipt = await saveReconciliationRun(
      request.headers,
      rawBody,
      request.headers.get("idempotency-key"),
      requestId,
    );

    return apiSuccess(
      { receipt },
      {
        status: receipt.idempotentReplay ? 200 : 201,
        requestId,
        headers: receipt.idempotentReplay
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
