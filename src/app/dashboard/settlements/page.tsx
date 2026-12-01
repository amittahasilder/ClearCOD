import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { SettlementsListPanel } from "@/components/settlements/settlements-list-panel";
import { roleHasPermission } from "@/lib/rbac/permissions";
import type { PaginationMeta } from "@/server/api/validation";
import {
  listSettlements,
  type SettlementBatchDto,
} from "@/server/services/business-reads";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import {
  getSettlementsWorkspaceOverview,
  SYNTHETIC_SETTLEMENT_NOTICE,
  type SettlementProvenanceBucketSummary,
  type SettlementsWorkspaceOverviewDto,
} from "@/server/services/settlements";

export const instant = false;

export const metadata: Metadata = {
  title: "Settlements — ClearCOD",
  description:
    "COD settlement management with exact BIGINT poisha precision, reconciliation provenance, and synthetic test isolation.",
};

const EMPTY_BUCKET: SettlementProvenanceBucketSummary = {
  batchCount: 0,
  itemCount: 0,
  expectedSettlementPoisha: null,
  expectedSettlementBdt: null,
  courierReportedSettlementPoisha: null,
  courierReportedSettlementBdt: null,
  signedVariancePoisha: null,
  signedVarianceBdt: null,
  allocatedReceiptsPoisha: "0",
  allocatedReceiptsBdt: "0.00",
  awaitingConfirmationPoisha: null,
  awaitingConfirmationBdt: null,
};

const EMPTY_PAGINATION: PaginationMeta = {
  page: 1,
  limit: 20,
  total: 0,
  totalPages: 0,
  hasNextPage: false,
  hasPreviousPage: false,
};

export default async function SettlementsPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "settlements:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/settlements"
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
            to access Settlement Management. Owner, Admin, Finance, and Viewer
            members can view settlements; only Owner, Admin, and Finance members
            can create synthetic settlements.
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

  const canCreateSettlement = roleHasPermission(
    resolved.shell.role,
    "settlements:write",
  );
  const policy = resolveServerSyntheticImportPolicy(
    resolved.shell.organizationId,
  );

  let initialItems: readonly SettlementBatchDto[] = [];
  let initialPagination: PaginationMeta = EMPTY_PAGINATION;
  let overview: SettlementsWorkspaceOverviewDto = {
    syntheticSummary: EMPTY_BUCKET,
    legacySummary: EMPTY_BUCKET,
    couriers: [],
    eligibleSnapshots: [],
  };

  try {
    const [listRes, overviewRes] = await Promise.all([
      listSettlements(requestHeaders, new URLSearchParams("page=1&limit=20")),
      getSettlementsWorkspaceOverview(requestHeaders),
    ]);
    initialItems = listRes.items;
    initialPagination = listRes.pagination;
    overview = overviewRes;
  } catch {
    initialItems = [];
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="settlements">
      <SettlementsListPanel
        initialItems={initialItems}
        initialPagination={initialPagination}
        syntheticSummary={overview.syntheticSummary}
        legacySummary={overview.legacySummary}
        couriers={overview.couriers}
        eligibleSnapshots={overview.eligibleSnapshots}
        canCreateSettlement={canCreateSettlement}
        syntheticPolicy={{
          allowed: policy.allowed,
          message: policy.allowed ? policy.notice : policy.message,
        }}
        syntheticNotice={SYNTHETIC_SETTLEMENT_NOTICE}
      />
    </DashboardShell>
  );
}
