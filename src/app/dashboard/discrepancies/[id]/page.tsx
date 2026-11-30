import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { DiscrepancyDetailPanel } from "@/components/discrepancies/discrepancy-detail-panel";
import { isValidUuid } from "@/lib/organizations/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  DiscrepancyServiceError,
  getDiscrepancyCaseDetail,
} from "@/server/services/discrepancies";

export const instant = false;

export const metadata: Metadata = {
  title: "Discrepancy Case Review — ClearCOD",
  description:
    "Immutable COD calculation evidence and audited discrepancy review workflow.",
};

interface DiscrepancyDetailPageProps {
  readonly params: Promise<{ id: string }>;
}

export default async function DiscrepancyDetailPage({
  params,
}: DiscrepancyDetailPageProps) {
  const requestHeaders = await headers();
  const { id } = await params;

  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "discrepancies:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination={`/dashboard/discrepancies/${id}`}
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="discrepancies">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) does not have permission
            to access Discrepancy Case details. Only Owner, Admin, and Finance
            members can view or review discrepancies in this milestone.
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

  let discrepancy: Awaited<ReturnType<typeof getDiscrepancyCaseDetail>> | null =
    null;
  let restrictedMessage: string | null = null;

  try {
    discrepancy = await getDiscrepancyCaseDetail(requestHeaders, id);
  } catch (error: unknown) {
    if (error instanceof DiscrepancyServiceError && error.statusCode === 404) {
      notFound();
    }
    if (error instanceof DiscrepancyServiceError) {
      restrictedMessage = error.message;
    } else {
      throw error;
    }
  }

  if (restrictedMessage || !discrepancy) {
    return (
      <DashboardShell {...resolved.shell} activeNav="discrepancies">
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-xs text-rose-900">
          <p className="font-semibold">Discrepancy Review Restricted</p>
          <p className="mt-1">{restrictedMessage}</p>
        </div>
      </DashboardShell>
    );
  }

  const canReview = roleHasPermission(
    resolved.shell.role,
    "discrepancies:review",
  );

  return (
    <DashboardShell {...resolved.shell} activeNav="discrepancies">
      <DiscrepancyDetailPanel
        initialDiscrepancy={discrepancy}
        canReview={canReview}
      />
    </DashboardShell>
  );
}
