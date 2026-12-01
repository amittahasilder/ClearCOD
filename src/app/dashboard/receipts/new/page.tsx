import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ReceiptCreateForm } from "@/components/receipts/receipt-create-form";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import {
  getReceiptsWorkspaceOverview,
  SYNTHETIC_RECEIPT_NOTICE,
} from "@/server/services/receipts";

export const instant = false;

export const metadata: Metadata = {
  title: "Record Synthetic Receipt — ClearCOD",
  description:
    "Record a merchant-attested synthetic COD receipt with exact poisha precision.",
};

export default async function NewReceiptPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "receipts:write",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/receipts/new"
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="receipts">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) does not have permission
            to record receipts. Only Owner, Admin, and Finance members can
            record synthetic test receipts.
          </p>
          <Link
            href="/dashboard/receipts"
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Return to Receipts
          </Link>
        </div>
      </DashboardShell>
    );
  }

  const policy = resolveServerSyntheticImportPolicy(
    resolved.shell.organizationId,
  );

  if (!policy.allowed) {
    return (
      <DashboardShell {...resolved.shell} activeNav="receipts">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Synthetic Test Workspace Required
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            {policy.message}
          </p>
          <Link
            href="/dashboard/receipts"
            className="mt-4 inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Return to Receipts
          </Link>
        </div>
      </DashboardShell>
    );
  }

  const overview = await getReceiptsWorkspaceOverview(requestHeaders);
  const activeCouriers = overview.couriers.filter((c) => c.isActive);

  return (
    <DashboardShell {...resolved.shell} activeNav="receipts">
      <ReceiptCreateForm
        couriers={activeCouriers}
        syntheticNotice={SYNTHETIC_RECEIPT_NOTICE}
      />
    </DashboardShell>
  );
}
