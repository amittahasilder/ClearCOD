import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ReconciliationPreviewPanel } from "@/components/reconciliation/reconciliation-preview-panel";
import { roleHasPermission } from "@/lib/rbac/permissions";
import type {
  ReconciliationPreviewResponseDto,
  ReconciliationRunSummaryDto,
} from "@/lib/reconciliation/engine/types";
import type { PaginationMeta } from "@/server/api/validation";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { listImportHistory } from "@/server/services/import-history";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { generateReconciliationPreview } from "@/server/services/reconciliation-preview";
import {
  listReconciliationRuns,
  type ActiveWorkspaceReconciliationOverview,
} from "@/server/services/reconciliation-runs";

export const instant = false;

export const metadata: Metadata = {
  title: "COD Reconciliation & Snapshots — ClearCOD",
  description:
    "Independent COD settlement calculation, persistent reconciliation snapshots, and discrepancy detection.",
};

interface ReconciliationPageProps {
  readonly searchParams: Promise<{ importId?: string }>;
}

const EMPTY_PAGINATION: PaginationMeta = {
  page: 1,
  limit: 10,
  total: 0,
  totalPages: 0,
  hasNextPage: false,
  hasPreviousPage: false,
};

export default async function ReconciliationPage({
  searchParams,
}: ReconciliationPageProps) {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "reconciliation:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/reconciliation"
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
            to access COD Reconciliation. Only Owner, Admin, and Finance members
            can view or save reconciliation snapshots in this milestone.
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

  const sp = await searchParams;
  const historyRes = await listImportHistory(
    requestHeaders,
    new URLSearchParams("page=1&limit=50&status=PROCESSED"),
  );
  const policy = resolveServerSyntheticImportPolicy(
    resolved.shell.organizationId,
  );

  const requestedId = (sp.importId ?? "").trim();
  const initialSelectedImportId =
    (requestedId && historyRes.imports.some((imp) => imp.id === requestedId)
      ? requestedId
      : historyRes.imports[0]?.id) ?? "";

  let initialPreview: ReconciliationPreviewResponseDto | null = null;
  let initialRuns: readonly ReconciliationRunSummaryDto[] = [];
  let initialRunsPagination: PaginationMeta = EMPTY_PAGINATION;
  let initialActiveOverview: ActiveWorkspaceReconciliationOverview | null =
    null;

  if (policy.allowed) {
    if (initialSelectedImportId) {
      try {
        initialPreview = await generateReconciliationPreview(
          requestHeaders,
          new URLSearchParams(
            `importId=${encodeURIComponent(initialSelectedImportId)}&page=1&limit=25`,
          ),
        );
      } catch {
        initialPreview = null;
      }
    }

    try {
      const runsRes = await listReconciliationRuns(
        requestHeaders,
        new URLSearchParams("page=1&limit=10"),
      );
      initialRuns = runsRes.runs;
      initialRunsPagination = runsRes.pagination;
      initialActiveOverview = runsRes.activeOverview;
    } catch {
      initialRuns = [];
    }
  }

  const canSaveSnapshot = roleHasPermission(
    resolved.shell.role,
    "reconciliation:write",
  );

  return (
    <DashboardShell {...resolved.shell} activeNav="reconciliation">
      <ReconciliationPreviewPanel
        committedImports={historyRes.imports}
        initialSelectedImportId={initialSelectedImportId}
        initialPreview={initialPreview}
        initialRuns={initialRuns}
        initialRunsPagination={initialRunsPagination}
        initialActiveOverview={initialActiveOverview}
        canSaveSnapshot={canSaveSnapshot}
        syntheticPolicy={{
          allowed: policy.allowed,
          message: policy.allowed ? policy.notice : policy.message,
        }}
      />
    </DashboardShell>
  );
}
