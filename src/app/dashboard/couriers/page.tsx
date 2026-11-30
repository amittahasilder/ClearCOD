import type { Metadata } from "next";
import { headers } from "next/headers";

import { CouriersPanel } from "@/components/couriers/couriers-panel";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";

export const instant = false;

export const metadata: Metadata = {
  title: "Couriers — ClearCOD",
  description: "Manage workspace courier partner profiles for manual COD shipments.",
};

export default async function CouriersPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "couriers:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/couriers"
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="couriers">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
          Your role does not have permission to view courier profiles.
        </div>
      </DashboardShell>
    );
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="couriers">
      <CouriersPanel
        canManageCouriers={roleHasPermission(
          resolved.shell.role,
          "couriers:write",
        )}
      />
    </DashboardShell>
  );
}
