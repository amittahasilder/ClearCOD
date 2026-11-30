import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ImportHistoryPanel } from "@/components/imports/import-history-panel";
import { listCouriersForOrganization } from "@/server/services/couriers";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { listImportHistory } from "@/server/services/import-history";

export const instant = false;

export const metadata: Metadata = {
  title: "Import History — ClearCOD",
  description:
    "Durable history of committed courier settlement CSV source records.",
};

export default async function ImportHistoryPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "imports:history:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/import/history"
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="import">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) does not have permission
            to view CSV import history. Only Owner, Admin, and Finance members
            can access Import History.
          </p>
          <Link
            href="/dashboard"
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Return to Overview
          </Link>
        </div>
      </DashboardShell>
    );
  }

  const [historyResult, couriersResult] = await Promise.all([
    listImportHistory(requestHeaders, new URLSearchParams("page=1&limit=20")),
    listCouriersForOrganization(
      requestHeaders,
      new URLSearchParams("limit=100&sortBy=displayName&sortDir=asc"),
    ),
  ]);

  return (
    <DashboardShell {...resolved.shell} activeNav="import">
      <ImportHistoryPanel
        initialImports={historyResult.imports}
        initialPagination={historyResult.pagination}
        couriers={couriersResult.items}
      />
    </DashboardShell>
  );
}
