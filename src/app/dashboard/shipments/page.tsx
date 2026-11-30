import type { Metadata } from "next";
import { headers } from "next/headers";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ShipmentsListPanel } from "@/components/shipments/shipments-list-panel";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { listCouriersForOrganization } from "@/server/services/couriers";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";

export const instant = false;

export const metadata: Metadata = {
  title: "Shipments — ClearCOD",
  description: "Manually recorded courier shipments and delivery statuses.",
};

export default async function ShipmentsPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "shipments:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/shipments"
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="shipments">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
          Your role does not have permission to view shipments.
        </div>
      </DashboardShell>
    );
  }

  const couriersResult = await listCouriersForOrganization(
    requestHeaders,
    new URLSearchParams("limit=100&sortBy=displayName&sortDir=asc"),
  );

  return (
    <DashboardShell {...resolved.shell} activeNav="shipments">
      <ShipmentsListPanel
        canWriteShipments={roleHasPermission(
          resolved.shell.role,
          "shipments:write",
        )}
        couriers={couriersResult.items}
      />
    </DashboardShell>
  );
}
