import { NextResponse } from "next/server";

import {
  getOrganizationTeamOverview,
  TeamServiceError,
} from "@/server/services/team-management";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organizationId");

  try {
    const overview = await getOrganizationTeamOverview(
      request.headers,
      organizationId,
    );

    return NextResponse.json(
      {
        ok: true,
        organization: {
          id: overview.context.organization.id,
          name: overview.context.organization.name,
          slug: overview.context.organization.slug,
        },
        role: overview.context.membership.role,
        capabilities: overview.capabilities,
        members: overview.members,
        invitations: overview.invitations,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error: unknown) {
    if (error instanceof TeamServiceError) {
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.statusCode, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { code: "TEAM_SERVICE_ERROR", message: "Unable to load team information." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
