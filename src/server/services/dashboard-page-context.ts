import "server-only";

import { redirect } from "next/navigation";

import type { WorkspaceOption } from "@/components/dashboard/workspace-selector-screen";
import type { OrganizationRole } from "@/lib/organizations/validation";
import type { Permission } from "@/lib/rbac/permissions";
import {
  OrganizationServiceError,
  requireOrganizationPermission,
} from "@/server/services/organization-context";

export interface DashboardShellContext {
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

export type ResolvedDashboardContext =
  | { readonly kind: "READY"; readonly shell: DashboardShellContext }
  | {
      readonly kind: "SELECT_WORKSPACE";
      readonly workspaces: readonly WorkspaceOption[];
    }
  | {
      readonly kind: "FORBIDDEN_PERMISSION";
      readonly shell: DashboardShellContext;
    };

export async function resolveProtectedDashboardContext(
  requestHeaders: Headers,
  requiredPermission: Permission,
): Promise<ResolvedDashboardContext> {
  try {
    const ctx = await requireOrganizationPermission(
      requestHeaders,
      requiredPermission,
    );
    return {
      kind: "READY",
      shell: {
        organizationId: ctx.organization.id,
        organizationName: ctx.organization.name,
        organizationSlug: ctx.organization.slug,
        currencyCode: ctx.organization.currencyCode,
        timezone: ctx.organization.timezone,
        userFullName: ctx.identity.fullName,
        userEmail: ctx.identity.email,
        role: ctx.membership.role,
        activeWorkspaces: ctx.activeWorkspaces.map((w) => ({
          id: w.organization.id,
          name: w.organization.name,
          slug: w.organization.slug,
          role: w.membership.role,
          currencyCode: w.organization.currencyCode,
          timezone: w.organization.timezone,
        })),
      },
    };
  } catch (error: unknown) {
    if (error instanceof OrganizationServiceError) {
      if (error.code === "UNAUTHENTICATED") redirect("/login");
      if (error.code === "EMAIL_NOT_VERIFIED") {
        redirect("/verify-email?reason=unverified");
      }
      if (error.code === "DOMAIN_IDENTITY_REQUIRED") redirect("/account");
      if (error.code === "WORKSPACE_REQUIRED") redirect("/onboarding");
      if (
        error.code === "WORKSPACE_SELECTION_REQUIRED" &&
        error.availableWorkspaces
      ) {
        return {
          kind: "SELECT_WORKSPACE",
          workspaces: error.availableWorkspaces.map((w) => ({
            id: w.organization.id,
            name: w.organization.name,
            slug: w.organization.slug,
            role: w.membership.role,
            currencyCode: w.organization.currencyCode,
            timezone: w.organization.timezone,
          })),
        };
      }
      if (error.code === "INSUFFICIENT_PERMISSION") {
        // Resolve base workspace:read shell so we can show an honest Access Restricted view
        const base = await requireOrganizationPermission(
          requestHeaders,
          "workspace:read",
        );
        return {
          kind: "FORBIDDEN_PERMISSION",
          shell: {
            organizationId: base.organization.id,
            organizationName: base.organization.name,
            organizationSlug: base.organization.slug,
            currencyCode: base.organization.currencyCode,
            timezone: base.organization.timezone,
            userFullName: base.identity.fullName,
            userEmail: base.identity.email,
            role: base.membership.role,
            activeWorkspaces: base.activeWorkspaces.map((w) => ({
              id: w.organization.id,
              name: w.organization.name,
              slug: w.organization.slug,
              role: w.membership.role,
              currencyCode: w.organization.currencyCode,
              timezone: w.organization.timezone,
            })),
          },
        };
      }
      redirect("/account");
    }
    throw error;
  }
}
