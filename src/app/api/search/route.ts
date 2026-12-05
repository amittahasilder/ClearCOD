import {
  apiMethodNotAllowed,
  apiSuccess,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { searchAuthorizedWorkspace } from "@/server/services/global-search";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const url = new URL(request.url);
    const query = url.searchParams.get("q");
    const data = await searchAuthorizedWorkspace(request.headers, query);
    return apiSuccess(data, { requestId });
  } catch (error: unknown) {
    return mapApiException(error, requestId);
  }
}

export async function POST(request: Request): Promise<Response> {
  return apiMethodNotAllowed(["GET"], resolveRequestId(request.headers));
}
