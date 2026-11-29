import type { Metadata } from "next";
import { headers } from "next/headers";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { OrdersListPanel } from "@/components/orders/orders-list-panel";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { listOrdersWithSummary } from "@/server/services/orders";

export const instant = false;

export const metadata: Metadata = {
  title: "Orders — ClearCOD",
  description: "Manage merchant COD orders inside your ClearCOD workspace.",
};

export default async function DashboardOrdersPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "orders:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/orders"
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="orders">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
          Your role does not have permission to view orders in this workspace.
        </div>
      </DashboardShell>
    );
  }

  const initialData = await listOrdersWithSummary(
    requestHeaders,
    new URLSearchParams("page=1&limit=20&sortBy=orderDate&sortDir=desc"),
  );

  return (
    <DashboardShell {...resolved.shell} activeNav="orders">
      <OrdersListPanel
        initialItems={initialData.items}
        initialPagination={initialData.pagination}
        initialSummary={initialData.summary}
        canWriteOrders={roleHasPermission(resolved.shell.role, "orders:write")}
      />
    </DashboardShell>
  );
}
