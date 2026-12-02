import { NextResponse } from "next/server";

import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  inviteOrganizationMember,
  TeamServiceError,
} from "@/server/services/team-management";

export async function GET(): Promise<Response> {
  return NextResponse.json(
    { code: "METHOD_NOT_ALLOWED", message: "Use POST to create an invitation." },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export async function POST(request: Request): Promise<Response> {
  const originCheck = validateSameOriginRequest(
    request.headers,
    process.env.BETTER_AUTH_URL,
  );
  if (!originCheck.ok) {
    return NextResponse.json(
      { code: "INVALID_ORIGIN", message: "Cross-origin requests are not permitted." },
      { status: 403 },
    );
  }

  let body: { organizationId?: unknown; email?: unknown; role?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { code: "INVALID_INPUT", message: "Invalid JSON payload." },
      { status: 400 },
    );
  }

  try {
    const invitation = await inviteOrganizationMember(request.headers, {
      organizationId:
        typeof body.organizationId === "string" ? body.organizationId : null,
      email: body.email,
      role: body.role,
    });

    return NextResponse.json(
      {
        ok: true,
        invitation,
      },
      {
        status: 201,
        headers: {
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      },
    );
  } catch (error: unknown) {
    if (error instanceof TeamServiceError) {
      const headers: Record<string, string> = { "Cache-Control": "no-store" };
      if (error.retryAfterSeconds) {
        headers["Retry-After"] = String(error.retryAfterSeconds);
      }
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.statusCode, headers },
      );
    }
    return NextResponse.json(
      { code: "TEAM_SERVICE_ERROR", message: "Unable to create invitation." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
