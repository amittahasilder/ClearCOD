import {
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { getReceiptDetail } from "@/server/services/receipts";

interface ReceiptDetailRouteContext {
  readonly params: Promise<{ id: string }>;
}

export async function GET(
  request: Request,
  context: ReceiptDetailRouteContext,
): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const { id } = await context.params;
    const receipt = await getReceiptDetail(request.headers, id);
    return apiSuccess({ receipt }, { requestId });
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
