import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ReportsDashboardPanel } from "@/components/reports/reports-dashboard-panel";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import {
  getCouriersReport,
  getFinancialOverviewReport,
  getShipmentsReport,
  type CourierReportRowDto,
  type FinancialOverviewReportDto,
  type ReportProvenanceClass,
} from "@/server/services/reports";

export const instant = false;

export const metadata: Metadata = {
  title: "Financial Reports & Analytics — ClearCOD",
  description:
    "Read-only tenant-isolated financial reports, settlement trends, courier comparisons, operational shipment analytics, and secure CSV exports.",
};

export default async function ReportsPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "reports:operational:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/reports"
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="reports">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) does not have permission
            to view Reports.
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

  const canReadFinancials = roleHasPermission(
    resolved.shell.role,
    "reports:financial:read",
  );
  const canReadDiscrepancies = roleHasPermission(
    resolved.shell.role,
    "discrepancies:read",
  );
  const canExportFinancials = roleHasPermission(
    resolved.shell.role,
    "reports:export",
  );
  const syntheticPolicy = resolveServerSyntheticImportPolicy(
    resolved.shell.organizationId,
  );
  const defaultProvenance: ReportProvenanceClass = syntheticPolicy.allowed
    ? "SYNTHETIC_TEST"
    : "LEGACY_UNCLASSIFIED";

  let initialOverview: FinancialOverviewReportDto | null = null;
  let initialCouriers: readonly CourierReportRowDto[] = [];
  let initialShipments: Awaited<ReturnType<typeof getShipmentsReport>> | null =
    null;

  try {
    if (canReadFinancials) {
      const qs = new URLSearchParams({ provenanceClass: defaultProvenance });
      const [ov, cr, sh] = await Promise.all([
        getFinancialOverviewReport(requestHeaders, qs),
        getCouriersReport(requestHeaders, qs),
        getShipmentsReport(requestHeaders, new URLSearchParams("page=1&limit=15")),
      ]);
      initialOverview = ov;
      initialCouriers = cr.items;
      initialShipments = sh;
    } else {
      initialShipments = await getShipmentsReport(
        requestHeaders,
        new URLSearchParams("page=1&limit=15"),
      );
    }
  } catch {
    initialOverview = null;
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="reports">
      <ReportsDashboardPanel
        role={resolved.shell.role}
        canReadFinancials={canReadFinancials}
        canReadDiscrepancies={canReadDiscrepancies}
        canExportFinancials={canExportFinancials}
        syntheticPolicyAllowed={syntheticPolicy.allowed}
        initialProvenance={defaultProvenance}
        initialOverview={initialOverview}
        initialCouriers={initialCouriers}
        initialShipments={initialShipments}
      />
    </DashboardShell>
  );
}
