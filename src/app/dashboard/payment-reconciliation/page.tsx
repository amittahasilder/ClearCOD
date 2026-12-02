import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { WorkspaceSelectorScreen } from "@/components/dashboard/workspace-selector-screen";
import { PaymentReconciliationPanel } from "@/components/payment-reconciliation/payment-reconciliation-panel";
import { isValidUuid } from "@/lib/organizations/validation";
import { resolveProtectedDashboardContext } from "@/server/services/dashboard-page-context";
import {
  getPaymentReconciliationWorkspaceData,
  SYNTHETIC_PAYMENT_RECONCILIATION_NOTICE,
  type PaymentReconciliationWorkspaceDto,
} from "@/server/services/payment-reconciliation";

export const instant = false;

export const metadata: Metadata = {
  title: "Payment Reconciliation — ClearCOD",
  description:
    "Isolated synthetic test receipt allocation and settlement payment confirmation workflow with exact BIGINT poisha precision.",
};

interface PaymentReconciliationPageProps {
  readonly searchParams?: Promise<{
    receiptId?: string;
    settlementBatchId?: string;
  }>;
}

const EMPTY_WORKSPACE: PaymentReconciliationWorkspaceDto = {
  canAllocate: false,
  syntheticPolicyAllowed: false,
  syntheticPolicyMessage: null,
  syntheticNotice: SYNTHETIC_PAYMENT_RECONCILIATION_NOTICE,
  summary: {
    syntheticReceiptsCount: 0,
    syntheticReceiptsTotalPoisha: "0",
    syntheticReceiptsTotalBdt: "0.00",
    syntheticAllocatedTotalPoisha: "0",
    syntheticAllocatedTotalBdt: "0.00",
    syntheticUnallocatedTotalPoisha: "0",
    syntheticUnallocatedTotalBdt: "0.00",
    syntheticPositiveBatchesCount: 0,
    syntheticReportedPositiveTotalPoisha: "0",
    syntheticReportedPositiveTotalBdt: "0.00",
    syntheticAwaitingConfirmationTotalPoisha: "0",
    syntheticAwaitingConfirmationTotalBdt: "0.00",
    syntheticConfirmedBatchesCount: 0,
    syntheticPartiallyConfirmedBatchesCount: 0,
    syntheticOpenBatchesCount: 0,
    syntheticActiveAllocationsCount: 0,
  },
  eligibleReceipts: [],
  eligibleSettlements: [],
  recentAllocations: [],
  recentAudits: [],
};

export default async function PaymentReconciliationPage({
  searchParams,
}: PaymentReconciliationPageProps) {
  const requestHeaders = await headers();
  const params = searchParams ? await searchParams : {};

  const resolved = await resolveProtectedDashboardContext(
    requestHeaders,
    "receipts:read",
  );

  if (resolved.kind === "SELECT_WORKSPACE") {
    return (
      <WorkspaceSelectorScreen
        workspaces={resolved.workspaces}
        destination="/dashboard/payment-reconciliation"
      />
    );
  }

  if (resolved.kind === "FORBIDDEN_PERMISSION") {
    return (
      <DashboardShell {...resolved.shell} activeNav="payment-reconciliation">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
          <h2 className="text-base font-semibold text-amber-950">
            Access Restricted
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({resolved.shell.role}) does not have permission
            to access Payment Reconciliation. Owner, Admin, Finance, and Viewer
            members can view payment reconciliation status; only Owner, Admin,
            and Finance members can allocate synthetic test receipts.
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

  let workspace = EMPTY_WORKSPACE;
  try {
    workspace = await getPaymentReconciliationWorkspaceData(requestHeaders);
  } catch {
    workspace = EMPTY_WORKSPACE;
  }

  const initialReceiptId =
    params.receiptId && isValidUuid(params.receiptId)
      ? params.receiptId
      : null;
  const initialSettlementBatchId =
    params.settlementBatchId && isValidUuid(params.settlementBatchId)
      ? params.settlementBatchId
      : null;

  return (
    <DashboardShell {...resolved.shell} activeNav="payment-reconciliation">
      <PaymentReconciliationPanel
        workspace={workspace}
        initialReceiptId={initialReceiptId}
        initialSettlementBatchId={initialSettlementBatchId}
      />
    </DashboardShell>
  );
}
