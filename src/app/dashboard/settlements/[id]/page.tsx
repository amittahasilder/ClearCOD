import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { SettlementDetailPanel } from "@/components/settlements/settlement-detail-panel";
import { isValidUuid } from "@/lib/organizations/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  getSettlementBatchDetail,
  SettlementServiceError,
} from "@/server/services/settlements";

export const instant = false;

export const metadata: Metadata = {
  title: "Settlement Batch Detail — ClearCOD",
  description:
    "Itemized COD settlement batch evidence, reconciliation snapshot provenance, and immutable audit trail.",
};

interface SettlementDetailPageProps {
  readonly params: Promise<{ id: string }>;
}

export default async function SettlementDetailPage({
  params,
}: SettlementDetailPageProps) {
  const requestHeaders = await headers();
  const { id } = await params;

  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "settlements:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination={`/dashboard/settlements/${id}`}
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="settlements">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) does not have permission
            to view Settlement Batch details.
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

  if (!isValidUuid(id)) {
    notFound();
  }

  let settlement: Awaited<ReturnType<typeof getSettlementBatchDetail>> | null =
    null;
  let errorMessage: string | null = null;

  try {
    settlement = await getSettlementBatchDetail(requestHeaders, id);
  } catch (error: unknown) {
    if (error instanceof SettlementServiceError && error.statusCode === 404) {
      notFound();
    }
    if (error instanceof SettlementServiceError) {
      errorMessage = error.message;
    } else {
      throw error;
    }
  }

  if (errorMessage || !settlement) {
    return (
      <DashboardShell {...resolved.shell} activeNav="settlements">
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-xs text-rose-900">
          <p className="font-semibold">Unable to Load Settlement Batch</p>
          <p className="mt-1">{errorMessage}</p>
        </div>
      </DashboardShell>
    );
  }

  const canAllocate =
    roleHasPermission(resolved.shell.role, "receipts:allocate") &&
    resolveServerSyntheticImportPolicy(resolved.shell.organizationId).allowed;

  return (
    <DashboardShell {...resolved.shell} activeNav="settlements">
      <SettlementDetailPanel
        settlement={settlement}
        canAllocate={canAllocate}
      />
    </DashboardShell>
  );
}
