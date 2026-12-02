import { NextResponse } from "next/server";

import { apiMethodNotAllowed, resolveRequestId } from "@/server/api/http";

/**
 * Lightweight liveness probe — zero external dependencies.
 * Confirms only that the Node.js / Next.js application runtime is responsive.
 */
export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  return NextResponse.json(
    {
      status: "alive",
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Request-Id": requestId,
      },
    },
  );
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
