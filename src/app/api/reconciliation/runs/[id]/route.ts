import {
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { getReconciliationRunDetail } from "@/server/services/reconciliation-runs";

interface RouteContext {
  readonly params: Promise<{ id: string }>;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const { id } = await context.params;
    const url = new URL(request.url);
    const detail = await getReconciliationRunDetail(
      request.headers,
      id,
      url.searchParams,
    );
    return apiSuccess(
      {
        run: detail.run,
        rows: detail.rows,
        syntheticTestNotice: detail.syntheticTestNotice,
        varianceInterpretationNotice: detail.varianceInterpretationNotice,
        paymentDisclaimerNotice: detail.paymentDisclaimerNotice,
        reviewNonFinancialNotice: detail.reviewNonFinancialNotice,
      },
      { requestId, meta: { pagination: detail.pagination } },
    );
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function POST(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET"], resolveRequestId(request.headers));
}

export async function PUT(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET"], resolveRequestId(request.headers));
}

export async function PATCH(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET"], resolveRequestId(request.headers));
}

export async function DELETE(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET"], resolveRequestId(request.headers));
}
