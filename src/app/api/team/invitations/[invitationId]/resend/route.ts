import { NextResponse } from "next/server";

import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  resendOrganizationInvitation,
  TeamServiceError,
} from "@/server/services/team-management";

export async function GET(): Promise<Response> {
  return NextResponse.json(
    { code: "METHOD_NOT_ALLOWED", message: "Use POST to resend an invitation." },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ invitationId: string }> },
): Promise<Response> {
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

  const { invitationId } = await context.params;

  let body: { organizationId?: unknown } = {};
  try {
    const raw = await request.text();
    if (raw.trim()) {
      body = JSON.parse(raw) as { organizationId?: unknown };
    }
  } catch {
    return NextResponse.json(
      { code: "INVALID_INPUT", message: "Invalid JSON payload." },
      { status: 400 },
    );
  }

  try {
    const result = await resendOrganizationInvitation(request.headers, {
      organizationId:
        typeof body.organizationId === "string" ? body.organizationId : null,
      invitationId,
    });

    return NextResponse.json(
      { ok: true, invitation: result },
      {
        status: 200,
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
      { code: "TEAM_SERVICE_ERROR", message: "Unable to resend invitation." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
