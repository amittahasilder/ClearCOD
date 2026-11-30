import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ReconciliationPreviewPanel } from "@/components/reconciliation/reconciliation-preview-panel";
import type { ReconciliationPreviewResponseDto } from "@/lib/reconciliation/engine/types";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { listImportHistory } from "@/server/services/import-history";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { generateReconciliationPreview } from "@/server/services/reconciliation-preview";

export const instant = false;

export const metadata: Metadata = {
  title: "COD Reconciliation Preview — ClearCOD",
  description:
    "Independent read-only COD settlement calculation and variance preview.",
};

interface ReconciliationPageProps {
  readonly searchParams: Promise<{ importId?: string }>;
}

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
            can view reconciliation previews in this milestone.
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
    (requestedId &&
    historyRes.imports.some((imp) => imp.id === requestedId)
      ? requestedId
      : historyRes.imports[0]?.id) ?? "";

  let initialPreview: ReconciliationPreviewResponseDto | null = null;
  if (policy.allowed && initialSelectedImportId) {
    try {
      initialPreview = await generateReconciliationPreview(
        requestHeaders,
        new URLSearchParams(`importId=${encodeURIComponent(initialSelectedImportId)}&page=1&limit=25`),
      );
    } catch {
      initialPreview = null;
    }
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="reconciliation">
      <ReconciliationPreviewPanel
        committedImports={historyRes.imports}
        initialSelectedImportId={initialSelectedImportId}
        initialPreview={initialPreview}
        syntheticPolicy={{
          allowed: policy.allowed,
          message: policy.allowed ? policy.notice : policy.message,
        }}
      />
    </DashboardShell>
  );
}
