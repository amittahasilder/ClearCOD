import { NextResponse } from "next/server";

import {
  OrganizationServiceError,
  withAuthorizedTenantTransaction,
} from "@/server/services/organization-context";

/**
 * Read-only, tenant-scoped workspace verification endpoint.
 * Validates live session, verified email, domain identity, and active membership
 * in the requested (or default active) organization before binding
 * transaction-local `app.current_org_id` under FORCE RLS.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const requestedOrgId = url.searchParams.get("organizationId");

  try {
    const payload = await withAuthorizedTenantTransaction(
      request.headers,
      { organizationId: requestedOrgId },
      async ({ client, organization, membership }) => {
        const orgRows = await client.query<{
          id: string;
          name: string;
          slug: string;
          currency_code: string;
          timezone: string;
        }>(
          `SELECT id, name, slug, currency_code, timezone
             FROM public.organizations
            ORDER BY created_at ASC`,
        );

        const memberCountRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM public.organization_memberships`,
        );

        return {
          ok: true,
          organization: {
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            country: organization.country,
            currencyCode: organization.currencyCode,
            timezone: organization.timezone,
          },
          membership: {
            role: membership.role,
            status: membership.status,
          },
          tenantScopeCheck: {
            visibleOrganizationCount: orgRows.rows.length,
            visibleOrganizationIds: orgRows.rows.map((r) => r.id),
            visibleMembershipCount: memberCountRes.rows[0]?.cnt ?? 0,
          },
        };
      },
    );

    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error: unknown) {
    if (error instanceof OrganizationServiceError) {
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
        code: "ORGANIZATION_SERVICE_ERROR",
        message: "Unable to load workspace context right now.",
      },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
