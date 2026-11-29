import { NextResponse } from "next/server";

import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  createInitialOrganization,
  OrganizationServiceError,
} from "@/server/services/organization-context";

/**
 * GET is explicitly disallowed so page loads and prefetching can never create
 * organizations, memberships, or audit records.
 */
export async function GET(): Promise<Response> {
  return NextResponse.json(
    {
      code: "METHOD_NOT_ALLOWED",
      message: "Use POST to create your initial business workspace.",
    },
    {
      status: 405,
      headers: { Allow: "POST" },
    },
  );
}

/**
 * Authenticated, same-origin CSRF-protected endpoint for creating a verified,
 * mapped user's initial ClearCOD business workspace.
 *
 * Strictly ignores any client-supplied userId, authUserId, organizationId,
 * role, membership status, or ownership fields.
 */
export async function POST(request: Request): Promise<Response> {
  const originCheck = validateSameOriginRequest(
    request.headers,
    process.env.BETTER_AUTH_URL,
  );
  if (!originCheck.ok) {
    return NextResponse.json(
      {
        code: "INVALID_ORIGIN",
        message: "Cross-origin workspace creation requests are not permitted.",
      },
      { status: 403 },
    );
  }

  let parsedBody: Record<string, unknown>;
  try {
    const raw = await request.json();
    parsedBody =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
  } catch {
    return NextResponse.json(
      {
        code: "INVALID_INPUT",
        message: "Invalid JSON payload.",
      },
      { status: 400 },
    );
  }

  try {
    // Pass ONLY allowlisted workspace configuration fields; never accept client roles/IDs.
    const created = await createInitialOrganization(request.headers, {
      businessName: parsedBody.businessName,
      country: parsedBody.country,
      currency: parsedBody.currency,
      timezone: parsedBody.timezone,
    });

    return NextResponse.json(
      {
        ok: true,
        organization: {
          id: created.organization.id,
          name: created.organization.name,
          slug: created.organization.slug,
          country: created.organization.country,
          currencyCode: created.organization.currencyCode,
          timezone: created.organization.timezone,
        },
        membership: {
          role: created.membership.role,
          status: created.membership.status,
        },
      },
      {
        status: 201,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error: unknown) {
    if (error instanceof OrganizationServiceError) {
      return NextResponse.json(
        {
          code: error.code,
          message: error.message,
          ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
        },
        {
          status: error.statusCode,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    return NextResponse.json(
      {
        code: "ORGANIZATION_SERVICE_ERROR",
        message: "Unable to create your business workspace right now.",
      },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
