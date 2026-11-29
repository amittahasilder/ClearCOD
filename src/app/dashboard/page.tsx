import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import {
  WorkspaceSelectorScreen,
  type WorkspaceOption,
} from "@/components/dashboard/workspace-selector-screen";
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
  readonly organizationId: string;
  readonly organizationName: string;
  readonly organizationSlug: string;
  readonly currencyCode: string;
  readonly timezone: string;
  readonly userFullName: string;
  readonly userEmail: string;
  readonly role: OrganizationRole;
  readonly activeWorkspaces: readonly WorkspaceOption[];
}

export default async function DashboardPage() {
  const requestHeaders = await headers();
  let workspace: ResolvedDashboardData | null = null;
  let selectionOptions: readonly WorkspaceOption[] | null = null;

  try {
    workspace = await withAuthorizedTenantTransaction(
      requestHeaders,
      { requiredPermission: "workspace:read" },
      async ({
        client,
        organization,
        membership,
        identity,
        activeWorkspaces,
      }) => {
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
          organizationId: scopedOrg.id,
          organizationName: scopedOrg.name,
          organizationSlug: scopedOrg.slug,
          currencyCode: scopedOrg.currency_code.trim(),
          timezone: scopedOrg.timezone,
          userFullName: identity.fullName,
          userEmail: identity.email,
          role: membership.role,
          activeWorkspaces: activeWorkspaces.map((w) => ({
            id: w.organization.id,
            name: w.organization.name,
            slug: w.organization.slug,
            role: w.membership.role,
            currencyCode: w.organization.currencyCode,
            timezone: w.organization.timezone,
          })),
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
        error.code === "WORKSPACE_SELECTION_REQUIRED" &&
        error.availableWorkspaces
      ) {
        selectionOptions = error.availableWorkspaces.map((w) => ({
          id: w.organization.id,
          name: w.organization.name,
          slug: w.organization.slug,
          role: w.membership.role,
          currencyCode: w.organization.currencyCode,
          timezone: w.organization.timezone,
        }));
      } else if (
        error.code === "CONFLICTING_MEMBERSHIP" ||
        error.code === "FORBIDDEN_ORGANIZATION" ||
        error.code === "INSUFFICIENT_PERMISSION"
      ) {
        redirect("/account");
      } else {
        throw error;
      }
    } else {
      throw error;
    }
  }

  if (selectionOptions) {
    return (
      <WorkspaceSelectorScreen
        workspaces={selectionOptions}
        destination="/dashboard"
      />
    );
  }

  if (!workspace) {
    redirect("/account");
  }

  return <DashboardShell {...workspace} activeNav="overview" />;
}
