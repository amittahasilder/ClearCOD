import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { DiscrepancyListPanel } from "@/components/discrepancies/discrepancy-list-panel";
import { isValidUuid } from "@/lib/organizations/validation";
import type { DiscrepancyCaseSummaryDto } from "@/lib/reconciliation/engine/types";
import type { PaginationMeta } from "@/server/api/validation";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  listDiscrepancyCases,
  type DiscrepancyQueueStatusCounts,
} from "@/server/services/discrepancies";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";

export const instant = false;

export const metadata: Metadata = {
  title: "Discrepancy Review Queue — ClearCOD",
  description:
    "Evidence-backed COD settlement discrepancy triage and immutable review workflow.",
};

interface DiscrepanciesPageProps {
  readonly searchParams: Promise<{ reconciliationRunId?: string }>;
}

const EMPTY_COUNTS: DiscrepancyQueueStatusCounts = {
  openCount: 0,
  inReviewCount: 0,
  reviewedCount: 0,
  totalActiveCount: 0,
  supersededCount: 0,
};

const EMPTY_PAGINATION: PaginationMeta = {
  page: 1,
  limit: 20,
  total: 0,
  totalPages: 0,
  hasNextPage: false,
  hasPreviousPage: false,
};

export default async function DiscrepanciesPage({
  searchParams,
}: DiscrepanciesPageProps) {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "discrepancies:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/discrepancies"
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
            to access Discrepancy Review. Only Owner, Admin, and Finance members
            can view or review reconciliation discrepancies in this milestone.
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
  const rawRunId = (sp.reconciliationRunId ?? "").trim();
  const initialRunFilter = isValidUuid(rawRunId) ? rawRunId : "";

  const policy = resolveServerSyntheticImportPolicy(
    resolved.shell.organizationId,
  );

  let initialCases: readonly DiscrepancyCaseSummaryDto[] = [];
  let initialStatusCounts: DiscrepancyQueueStatusCounts = EMPTY_COUNTS;
  let initialPagination: PaginationMeta = EMPTY_PAGINATION;

  if (policy.allowed) {
    try {
      const qs = new URLSearchParams("page=1&limit=20");
      if (initialRunFilter) qs.set("reconciliationRunId", initialRunFilter);
      const res = await listDiscrepancyCases(requestHeaders, qs);
      initialCases = res.cases;
      initialStatusCounts = res.statusCounts;
      initialPagination = res.pagination;
    } catch {
      initialCases = [];
    }
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="discrepancies">
      <DiscrepancyListPanel
        initialCases={initialCases}
        initialStatusCounts={initialStatusCounts}
        initialPagination={initialPagination}
        initialRunFilter={initialRunFilter}
        syntheticPolicy={{
          allowed: policy.allowed,
          message: policy.allowed ? policy.notice : policy.message,
        }}
      />
    </DashboardShell>
  );
}
