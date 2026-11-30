import {
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { getDiscrepancyCaseDetail } from "@/server/services/discrepancies";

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
    const discrepancy = await getDiscrepancyCaseDetail(request.headers, id);
    return apiSuccess({ discrepancy }, { requestId });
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
