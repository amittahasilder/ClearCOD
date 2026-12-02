import {
  apiMethodNotAllowed,
  mapApiException,
  resolveRequestId,
} from "@/server/api/http";
import { exportReportCsv } from "@/server/services/reports";

export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  try {
    const url = new URL(request.url);
    const { filename, csvContent, rowCount } = await exportReportCsv(
      request.headers,
      url.searchParams,
    );

    return new Response(csvContent, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
        "X-Export-Row-Count": String(rowCount),
      },
    });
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
