import { NextResponse } from "next/server";

import { apiMethodNotAllowed, resolveRequestId } from "@/server/api/http";
import { getAppDbPool } from "@/server/db/app-db";
import { evaluateSystemReadiness } from "@/server/observability/health";
import { recordApiResponseMetric } from "@/server/observability/metrics";

/**
 * Bounded dependency readiness probe.
 * Returns minimal public health information without exposing hostnames,
 * credentials, database versions, or internal errors. Never sends email.
 */
export async function GET(request: Request): Promise<Response> {
  const startedAt = Date.now();
  const requestId = resolveRequestId(request.headers);

  const readiness = await evaluateSystemReadiness({
    requestId,
    timeoutMs: 2_500,
    checkDatabase: async () => {
      const pool = getAppDbPool();
      const res = await pool.query<{ ok: number }>("SELECT 1 AS ok");
      return res.rows[0]?.ok === 1;
    },
  });

  recordApiResponseMetric({
    route: "/api/health/ready",
    status: readiness.httpStatus,
    durationMs: Date.now() - startedAt,
  });

  return NextResponse.json(readiness.body, {
    status: readiness.httpStatus,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Request-Id": requestId,
    },
  });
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
