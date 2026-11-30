import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { CsvImportPreviewPanel } from "@/components/imports/csv-import-preview-panel";
import { listCouriersForOrganization } from "@/server/services/couriers";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";

export const instant = false;

export const metadata: Metadata = {
  title: "Import Data Preview — ClearCOD",
  description:
    "Authenticated CSV upload validation, shipment matching, and settlement import preview.",
};

export default async function ImportDataPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "imports:preview",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/import"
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
            to upload or preview settlement CSV imports. Only Owner, Admin, and
            Finance members can access Import Data.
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

  const couriersResult = await listCouriersForOrganization(
    requestHeaders,
    new URLSearchParams("limit=100&sortBy=displayName&sortDir=asc"),
  );
  const policy = resolveServerSyntheticImportPolicy(
    resolved.shell.organizationId,
  );

  return (
    <DashboardShell {...resolved.shell} activeNav="import">
      <CsvImportPreviewPanel
        couriers={couriersResult.items}
        syntheticPolicy={{
          allowed: policy.allowed,
          message: policy.allowed ? policy.notice : policy.message,
        }}
      />
    </DashboardShell>
  );
}
