import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ImportHistoryDetailPanel } from "@/components/imports/import-history-detail-panel";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  getImportHistoryDetail,
  listImportHistoryRows,
} from "@/server/services/import-history";
import { ImportPreviewServiceError } from "@/server/services/import-preview";

export const instant = false;

export const metadata: Metadata = {
  title: "Import Record Details — ClearCOD",
  description:
    "Inspect committed courier-reported CSV source evidence rows.",
};

interface ImportHistoryDetailPageProps {
  readonly params: Promise<{ id: string }>;
}

export default async function ImportHistoryDetailPage({
  params,
}: ImportHistoryDetailPageProps) {
  const { id } = await params;
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "imports:history:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination={`/dashboard/import/history/${id}`}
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
            to inspect committed CSV import records. Only Owner, Admin, and
            Finance members can access Import History.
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

  let importRecord;
  let rowsResult;
  try {
    [importRecord, rowsResult] = await Promise.all([
      getImportHistoryDetail(requestHeaders, id),
      listImportHistoryRows(
        requestHeaders,
        id,
        new URLSearchParams("page=1&limit=25"),
      ),
    ]);
  } catch (error: unknown) {
    if (
      error instanceof ImportPreviewServiceError &&
      error.code === "IMPORT_NOT_FOUND"
    ) {
      return (
        <DashboardShell {...resolved.shell} activeNav="import">
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xs">
            <h2 className="text-base font-semibold text-[#0B1B34]">
              Import Record Not Found
            </h2>
            <p className="mt-1.5 text-xs text-slate-500">
              The requested import record does not exist in your active workspace.
            </p>
            <Link
              href="/dashboard/import/history"
              className="mt-4 inline-flex items-center text-xs font-semibold text-[#1D4ED8] hover:underline"
            >
              ← Return to Import History
            </Link>
          </div>
        </DashboardShell>
      );
    }
    throw error;
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="import">
      <ImportHistoryDetailPanel
        importRecord={importRecord}
        initialRows={rowsResult.rows}
        initialPagination={rowsResult.pagination}
      />
    </DashboardShell>
  );
}
