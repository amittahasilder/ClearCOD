import {
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { listDiscrepancyCases } from "@/server/services/discrepancies";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const url = new URL(request.url);
    const result = await listDiscrepancyCases(
      request.headers,
      url.searchParams,
    );
    return apiSuccess(
      {
        cases: result.cases,
        statusCounts: result.statusCounts,
        syntheticTestNotice: result.syntheticTestNotice,
        varianceInterpretationNotice: result.varianceInterpretationNotice,
        paymentDisclaimerNotice: result.paymentDisclaimerNotice,
        reviewNonFinancialNotice: result.reviewNonFinancialNotice,
      },
      { requestId, meta: { pagination: result.pagination } },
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
