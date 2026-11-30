import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ReconciliationRunDetailPanel } from "@/components/reconciliation/reconciliation-run-detail-panel";
import { isValidUuid } from "@/lib/organizations/validation";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  getReconciliationRunDetail,
  ReconciliationSnapshotServiceError,
} from "@/server/services/reconciliation-runs";

export const instant = false;

export const metadata: Metadata = {
  title: "Reconciliation Snapshot Detail — ClearCOD",
  description:
    "Immutable synthetic reconciliation calculation snapshot and evidence rows.",
};

interface RunDetailPageProps {
  readonly params: Promise<{ id: string }>;
}

export default async function ReconciliationRunDetailPage({
  params,
}: RunDetailPageProps) {
  const requestHeaders = await headers();
  const { id } = await params;

  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "reconciliation:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination={`/dashboard/reconciliation/runs/${id}`}
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="reconciliation">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) does not have permission
            to inspect saved reconciliation snapshots.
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

  let detail: Awaited<ReturnType<typeof getReconciliationRunDetail>> | null =
    null;
  let restrictedMessage: string | null = null;

  try {
    detail = await getReconciliationRunDetail(
      requestHeaders,
      id,
      new URLSearchParams("page=1&limit=25"),
    );
  } catch (error: unknown) {
    if (
      error instanceof ReconciliationSnapshotServiceError &&
      error.statusCode === 404
    ) {
      notFound();
    }
    if (error instanceof ReconciliationSnapshotServiceError) {
      restrictedMessage = error.message;
    } else {
      throw error;
    }
  }

  if (restrictedMessage || !detail) {
    return (
      <DashboardShell {...resolved.shell} activeNav="reconciliation">
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-xs text-rose-900">
          <p className="font-semibold">Reconciliation Snapshot Restricted</p>
          <p className="mt-1">{restrictedMessage}</p>
        </div>
      </DashboardShell>
    );
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="reconciliation">
      <ReconciliationRunDetailPanel
        run={detail.run}
        initialRows={detail.rows}
        initialPagination={detail.pagination}
      />
    </DashboardShell>
  );
}
