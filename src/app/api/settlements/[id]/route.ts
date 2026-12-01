import {
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { getSettlementBatchDetail } from "@/server/services/settlements";

interface SettlementDetailRouteContext {
  readonly params: Promise<{ id: string }>;
}

export async function GET(
  request: Request,
  context: SettlementDetailRouteContext,
): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const { id } = await context.params;
    const settlement = await getSettlementBatchDetail(request.headers, id);
    return apiSuccess({ settlement }, { requestId });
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
