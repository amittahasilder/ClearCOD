import { NextResponse } from "next/server";

import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import {
  ensureAuthenticatedDomainIdentity,
  IdentityMappingError,
} from "@/server/services/user-identity";

/**
 * GET is intentionally disallowed so page loads and prefetching can never
 * trigger domain identity creation or expose generic user lookups.
 */
export async function GET(): Promise<Response> {
  return NextResponse.json(
    {
      code: "METHOD_NOT_ALLOWED",
      message: "Use POST to complete application profile setup.",
    },
    {
      status: 405,
      headers: { Allow: "POST" },
    },
  );
}

/**
 * Authenticated, same-origin CSRF-protected endpoint that idempotently creates
 * or retrieves the signed-in verified user's domain identity in `public.users`.
 *
 * Client-supplied request body fields (such as email, userId, authUserId,
 * organizationId, or role) are strictly ignored. Identity is derived solely
 * from the live server-side Better Auth session.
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
        message: "Cross-origin profile setup requests are not permitted.",
      },
      { status: 403 },
    );
  }

  try {
    const { identity, created } = await ensureAuthenticatedDomainIdentity(
      request.headers,
    );

    return NextResponse.json(
      {
        ok: true,
        created,
        profile: {
          id: identity.domainUserId,
          email: identity.email,
          fullName: identity.fullName,
          isActive: identity.isActive,
          createdAt: identity.createdAt,
        },
      },
      {
        status: created ? 201 : 200,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error: unknown) {
    if (error instanceof IdentityMappingError) {
      return NextResponse.json(
        {
          code: error.code,
          message: error.message,
        },
        {
          status: error.statusCode,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    return NextResponse.json(
      {
        code: "IDENTITY_SERVICE_ERROR",
        message: "Unable to complete application profile setup right now.",
      },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
