import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { ReceiptsListPanel } from "@/components/receipts/receipts-list-panel";
import { roleHasPermission } from "@/lib/rbac/permissions";
import type { PaginationMeta } from "@/server/api/validation";
import {
  listReceipts,
  type ReceiptRecordDto,
} from "@/server/services/business-reads";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import {
  getReceiptsWorkspaceOverview,
  SYNTHETIC_RECEIPT_NOTICE,
  type ReceiptProvenanceBucketSummary,
  type ReceiptsWorkspaceOverviewDto,
} from "@/server/services/receipts";

export const instant = false;

export const metadata: Metadata = {
  title: "Receipts — ClearCOD",
  description:
    "Merchant receipt management with exact BIGINT poisha precision and strict synthetic financial isolation.",
};

const EMPTY_BUCKET: ReceiptProvenanceBucketSummary = {
  receiptCount: 0,
  recordedAmountPoisha: null,
  recordedAmountBdt: null,
  allocatedPoisha: "0",
  allocatedBdt: "0.00",
  unallocatedPoisha: null,
  unallocatedBdt: null,
};

const EMPTY_PAGINATION: PaginationMeta = {
  page: 1,
  limit: 20,
  total: 0,
  totalPages: 0,
  hasNextPage: false,
  hasPreviousPage: false,
};

export default async function ReceiptsPage() {
  const requestHeaders = await headers();
  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "receipts:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/receipts"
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
            to access Merchant Receipts. Owner, Admin, Finance, and Viewer
            members can view receipts; only Owner, Admin, and Finance members
            can record synthetic test receipts.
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

  const canCreateReceipt = roleHasPermission(
    resolved.shell.role,
    "receipts:write",
  );
  const policy = resolveServerSyntheticImportPolicy(
    resolved.shell.organizationId,
  );

  let initialItems: readonly ReceiptRecordDto[] = [];
  let initialPagination: PaginationMeta = EMPTY_PAGINATION;
  let overview: ReceiptsWorkspaceOverviewDto = {
    syntheticSummary: EMPTY_BUCKET,
    legacySummary: EMPTY_BUCKET,
    couriers: [],
  };

  try {
    const [listRes, overviewRes] = await Promise.all([
      listReceipts(requestHeaders, new URLSearchParams("page=1&limit=20")),
      getReceiptsWorkspaceOverview(requestHeaders),
    ]);
    initialItems = listRes.items;
    initialPagination = listRes.pagination;
    overview = overviewRes;
  } catch {
    initialItems = [];
  }

  return (
    <DashboardShell {...resolved.shell} activeNav="receipts">
      <ReceiptsListPanel
        initialItems={initialItems}
        initialPagination={initialPagination}
        syntheticSummary={overview.syntheticSummary}
        legacySummary={overview.legacySummary}
        couriers={overview.couriers}
        canCreateReceipt={canCreateReceipt}
        syntheticPolicy={{
          allowed: policy.allowed,
          message: policy.allowed ? policy.notice : policy.message,
        }}
        syntheticNotice={SYNTHETIC_RECEIPT_NOTICE}
      />
    </DashboardShell>
  );
}
