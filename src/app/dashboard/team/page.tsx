import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import {
  WorkspaceSelectorScreen,
  type WorkspaceOption,
} from "@/components/dashboard/workspace-selector-screen";
import { TeamManagementPanel } from "@/components/team/team-management-panel";
import { ROLE_LABELS } from "@/lib/organizations/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import {
  OrganizationServiceError,
  requireActiveOrganizationContext,
  type AuthorizedWorkspaceContext,
} from "@/server/services/organization-context";
import {
  getOrganizationTeamOverview,
  type OrganizationInvitationRecord,
  type TeamMemberRecord,
} from "@/server/services/team-management";

export const instant = false;

export const metadata: Metadata = {
  title: "Team Management — ClearCOD",
  description: "Manage ClearCOD workspace team members, roles, and invitations.",
};

export default async function DashboardTeamPage() {
  const requestHeaders = await headers();

  let workspaceContext: AuthorizedWorkspaceContext | null = null;
  let selectionOptions: readonly WorkspaceOption[] | null = null;
  let teamData: {
    readonly members: readonly TeamMemberRecord[];
    readonly invitations: readonly OrganizationInvitationRecord[];
    readonly capabilities: {
      readonly canInvite: boolean;
      readonly canManageInvitations: boolean;
      readonly canManageMembers: boolean;
    };
  } | null = null;

  try {
    workspaceContext = await requireActiveOrganizationContext(requestHeaders, {
      requiredPermission: "workspace:read",
    });

    if (roleHasPermission(workspaceContext.membership.role, "team:read")) {
      const overview = await getOrganizationTeamOverview(
        requestHeaders,
        workspaceContext.organization.id,
      );
      teamData = {
        members: overview.members,
        invitations: overview.invitations,
        capabilities: overview.capabilities,
      };
    }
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
      } else {
        redirect("/account");
      }
    } else {
      throw error;
    }
  }

  if (selectionOptions) {
    return (
      <WorkspaceSelectorScreen
        workspaces={selectionOptions}
        destination="/dashboard/team"
      />
    );
  }

  if (!workspaceContext) {
    redirect("/account");
  }

  const workspaceOptions: WorkspaceOption[] =
    workspaceContext.activeWorkspaces.map((w) => ({
      id: w.organization.id,
      name: w.organization.name,
      slug: w.organization.slug,
      role: w.membership.role,
      currencyCode: w.organization.currencyCode,
      timezone: w.organization.timezone,
    }));

  return (
    <DashboardShell
      organizationId={workspaceContext.organization.id}
      organizationName={workspaceContext.organization.name}
      organizationSlug={workspaceContext.organization.slug}
      currencyCode={workspaceContext.organization.currencyCode}
      timezone={workspaceContext.organization.timezone}
      userFullName={workspaceContext.identity.fullName}
      userEmail={workspaceContext.identity.email}
      role={workspaceContext.membership.role}
      activeNav="team"
      activeWorkspaces={workspaceOptions}
    >
      {teamData ? (
        <TeamManagementPanel
          organizationId={workspaceContext.organization.id}
          organizationName={workspaceContext.organization.name}
          initialMembers={teamData.members}
          initialInvitations={teamData.invitations}
          capabilities={teamData.capabilities}
        />
      ) : (
        <section
          role="alert"
          className="rounded-2xl border border-amber-200 bg-white p-6 shadow-xs sm:p-8"
        >
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-800">
            Access Restricted
          </p>
          <h2 className="mt-2 text-xl font-semibold text-[#0B1B34]">
            Team directory is restricted to Owners and Administrators
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            Your current workspace role is{" "}
            <span className="font-semibold text-[#0B1B34]">
              {ROLE_LABELS[workspaceContext.membership.role]}
            </span>
            , which does not have permission to view or manage team members.
          </p>
          <div className="mt-5">
            <Link
              href="/dashboard"
              className="inline-flex items-center rounded-lg bg-[#0B1B34] px-4 py-2 text-sm font-medium text-white hover:bg-[#13294B]"
            >
              ← Return to Workspace Overview
            </Link>
          </div>
        </section>
      )}
    </DashboardShell>
  );
}
