import { NextResponse } from "next/server";

import { ACTIVE_ORG_COOKIE_NAME } from "@/lib/rbac/permissions";
import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  OrganizationServiceError,
  requireActiveOrganizationContext,
} from "@/server/services/organization-context";

function isHttpsBaseUrl(): boolean {
  try {
    const raw = (process.env.BETTER_AUTH_URL ?? "").trim();
    return raw ? new URL(raw).protocol === "https:" : false;
  } catch {
    return false;
  }
}

export async function GET(): Promise<Response> {
  return NextResponse.json(
    { code: "METHOD_NOT_ALLOWED", message: "Use POST to select a workspace." },
    { status: 405, headers: { Allow: "POST" } },
  );
}

/**
 * Validates active membership in the requested organization server-side before
 * setting the HttpOnly workspace preference cookie.
 */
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

  let body: { organizationId?: unknown };
  try {
    body = (await request.json()) as { organizationId?: unknown };
  } catch {
    return NextResponse.json(
      { code: "INVALID_INPUT", message: "Invalid JSON payload." },
      { status: 400 },
    );
  }

  const organizationId =
    typeof body.organizationId === "string" ? body.organizationId.trim() : "";
  if (!organizationId) {
    return NextResponse.json(
      { code: "INVALID_INPUT", message: "organizationId is required." },
      { status: 400 },
    );
  }

  try {
    const ctx = await requireActiveOrganizationContext(request.headers, {
      organizationId,
    });

    const response = NextResponse.json(
      {
        ok: true,
        organization: {
          id: ctx.organization.id,
          name: ctx.organization.name,
          slug: ctx.organization.slug,
        },
        membership: {
          role: ctx.membership.role,
          status: ctx.membership.status,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );

    response.cookies.set(ACTIVE_ORG_COOKIE_NAME, ctx.organization.id, {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttpsBaseUrl(),
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });

    return response;
  } catch (error: unknown) {
    if (error instanceof OrganizationServiceError) {
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.statusCode, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { code: "ORGANIZATION_SERVICE_ERROR", message: "Unable to switch workspace." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
