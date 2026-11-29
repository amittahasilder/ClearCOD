import { NextResponse } from "next/server";

import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  manageOrganizationMember,
  TeamServiceError,
} from "@/server/services/team-management";

export async function GET(): Promise<Response> {
  return NextResponse.json(
    { code: "METHOD_NOT_ALLOWED", message: "Use POST to manage team members." },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ membershipId: string }> },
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

  const { membershipId } = await context.params;

  let body: {
    organizationId?: unknown;
    action?: unknown;
    newRole?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { code: "INVALID_INPUT", message: "Invalid JSON payload." },
      { status: 400 },
    );
  }

  try {
    const member = await manageOrganizationMember(request.headers, {
      organizationId:
        typeof body.organizationId === "string" ? body.organizationId : null,
      membershipId,
      action: body.action,
      newRole: body.newRole,
    });

    return NextResponse.json(
      { ok: true, member },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: unknown) {
    if (error instanceof TeamServiceError) {
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.statusCode, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { code: "TEAM_SERVICE_ERROR", message: "Unable to update team member." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
