import { NextResponse } from "next/server";

import { ACTIVE_ORG_COOKIE_NAME } from "@/lib/rbac/permissions";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  acceptOrganizationInvitationByRawToken,
  TeamServiceError,
} from "@/server/services/team-management";

function isHttpsBaseUrl(): boolean {
  try {
    const raw = (process.env.BETTER_AUTH_URL ?? "").trim();
    return raw ? new URL(raw).protocol === "https:" : false;
  } catch {
    return false;
  }
}

/**
 * GET is explicitly disallowed: GET requests must never consume invitations,
 * create memberships, or receive raw invitation tokens in URL query strings.
 */
export async function GET(): Promise<Response> {
  return NextResponse.json(
    { code: "METHOD_NOT_ALLOWED", message: "Use POST to accept an invitation." },
    {
      status: 405,
      headers: { Allow: "POST", "Referrer-Policy": "no-referrer" },
    },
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
      { status: 403, headers: { "Referrer-Policy": "no-referrer" } },
    );
  }

  let body: { token?: unknown };
  try {
    body = (await request.json()) as { token?: unknown };
  } catch {
    return NextResponse.json(
      { code: "INVALID_INPUT", message: "Invalid JSON payload." },
      { status: 400, headers: { "Referrer-Policy": "no-referrer" } },
    );
  }

  try {
    const accepted = await acceptOrganizationInvitationByRawToken(
      request.headers,
      body.token,
    );

    const response = NextResponse.json(
      {
        ok: true,
        organizationId: accepted.organizationId,
        organizationName: accepted.organizationName,
        membershipId: accepted.membershipId,
        role: accepted.role,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      },
    );

    response.cookies.set(ACTIVE_ORG_COOKIE_NAME, accepted.organizationId, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttpsBaseUrl(),
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });

    return response;
  } catch (error: unknown) {
    if (error instanceof TeamServiceError) {
      const headers: Record<string, string> = {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      };
      if (error.retryAfterSeconds) {
        headers["Retry-After"] = String(error.retryAfterSeconds);
      }
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.statusCode, headers },
      );
    }
    return NextResponse.json(
      { code: "TEAM_SERVICE_ERROR", message: "Unable to accept invitation." },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      },
    );
  }
}
