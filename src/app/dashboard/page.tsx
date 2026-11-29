import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import type { OrganizationRole } from "@/lib/organizations/validation";
import {
  OrganizationServiceError,
  withAuthorizedTenantTransaction,
} from "@/server/services/organization-context";

export const instant = false;

export const metadata: Metadata = {
  title: "Dashboard — ClearCOD",
  description: "ClearCOD merchant COD settlement reconciliation workspace.",
};

interface ResolvedDashboardData {
  readonly organizationName: string;
  readonly organizationSlug: string;
  readonly currencyCode: string;
  readonly timezone: string;
  readonly userFullName: string;
  readonly userEmail: string;
  readonly role: OrganizationRole;
}

export default async function DashboardPage() {
  const requestHeaders = await headers();
  let workspace!: ResolvedDashboardData;

  try {
    workspace = await withAuthorizedTenantTransaction(
      requestHeaders,
      {},
      async ({ client, organization, membership, identity }) => {
        // Confirm tenant-scoped organization read succeeds under FORCE RLS
        const orgRes = await client.query<{
          id: string;
          name: string;
          slug: string;
          currency_code: string;
          timezone: string;
        }>(
          `SELECT id, name, slug, currency_code, timezone
             FROM public.organizations
            WHERE id = $1
            LIMIT 1`,
          [organization.id],
        );

        const scopedOrg = orgRes.rows[0];
        if (!scopedOrg) {
          throw new OrganizationServiceError(
            "FORBIDDEN_ORGANIZATION",
            403,
            "Authorized workspace could not be verified under tenant isolation.",
          );
        }

        return {
          organizationName: scopedOrg.name,
          organizationSlug: scopedOrg.slug,
          currencyCode: scopedOrg.currency_code.trim(),
          timezone: scopedOrg.timezone,
          userFullName: identity.fullName,
          userEmail: identity.email,
          role: membership.role,
        };
      },
    );
  } catch (error: unknown) {
    if (error instanceof OrganizationServiceError) {
      if (error.code === "UNAUTHENTICATED") {
        redirect("/login");
      }
      if (error.code === "EMAIL_NOT_VERIFIED") {
        redirect("/verify-email?reason=unverified");
      }
      if (error.code === "DOMAIN_IDENTITY_REQUIRED") {
        redirect("/account");
      }
      if (error.code === "WORKSPACE_REQUIRED") {
        redirect("/onboarding");
      }
      if (
        error.code === "CONFLICTING_MEMBERSHIP" ||
        error.code === "FORBIDDEN_ORGANIZATION"
      ) {
        redirect("/account");
      }
    }
    throw error;
  }

  return <DashboardShell {...workspace} />;
}
