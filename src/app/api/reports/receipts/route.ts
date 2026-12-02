import {
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { getReceiptsReport } from "@/server/services/reports";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const url = new URL(request.url);
    const { meta, summary, byPaymentChannel, items, pagination } =
      await getReceiptsReport(request.headers, url.searchParams);
    return apiSuccess(
      { meta, summary, byPaymentChannel, items },
      { requestId, meta: { pagination } },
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
