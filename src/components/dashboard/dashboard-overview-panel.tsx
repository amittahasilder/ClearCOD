"use client";

import Link from "next/link";
import { useState } from "react";

import { ROLE_LABELS } from "@/lib/organizations/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import type { DashboardSummaryData } from "@/server/services/business-reads";

interface DashboardOverviewPanelProps {
  readonly initialSummary: DashboardSummaryData;
}

function formatDecimalBdtDisplay(decimalBdt: string | null): string {
  if (decimalBdt === null) {
    return "—";
  }
  const isNegative = decimalBdt.startsWith("-");
  const unsigned = isNegative ? decimalBdt.slice(1) : decimalBdt;
  const [wholeRaw, fracRaw = "00"] = unsigned.split(".");
  const wholeFormatted = wholeRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const suffix = fracRaw === "00" ? "" : `.${fracRaw}`;
  return isNegative
    ? `-BDT ${wholeFormatted}${suffix}`
    : `BDT ${wholeFormatted}${suffix}`;
}

export function DashboardOverviewPanel({
  initialSummary,
}: DashboardOverviewPanelProps) {
  const [summary, setSummary] = useState<DashboardSummaryData>(initialSummary);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const roleLabel = ROLE_LABELS[summary.role];
  const canReadTeam = roleHasPermission(summary.role, "team:read");

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const res = await fetch("/api/dashboard/summary", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: DashboardSummaryData;
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data) {
        setRefreshError(
          payload?.error?.message ||
            "Unable to refresh workspace summary right now.",
        );
        return;
      }
      setSummary(payload.data);
    } catch {
      setRefreshError("Unable to reach the summary service right now.");
    } finally {
      setRefreshing(false);
    }
  }

  const hasOperationalRecords =
    summary.operational.ordersCount > 0 ||
    summary.operational.shipmentsCount > 0;

  return (
    <>
      {/* Workspace Overview Header Card */}
      <section
        aria-labelledby="workspace-overview-heading"
        className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-7"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Workspace Overview
            </p>
            <h2
              id="workspace-overview-heading"
              className="mt-1.5 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl"
            >
              {summary.organization.name}
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
              Live tenant-scoped summary under PostgreSQL Row-Level Security
              with verified{" "}
              <span className="font-semibold text-[#0B1B34]">{roleLabel}</span>{" "}
              permissions.{" "}
              {hasOperationalRecords
                ? "Showing live figures from your organization ledger."
                : "No orders or settlement records exist in this workspace yet."}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 self-start">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {refreshing ? "Refreshing…" : "Refresh Summary"}
            </button>
            {canReadTeam && (
              <Link
                href="/dashboard/team"
                className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
              >
                Manage Team →
              </Link>
            )}
          </div>
        </div>

        {refreshError && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
          >
            {refreshError}
          </div>
        )}

        <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-slate-200 pt-5 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="font-medium text-slate-500">Workspace Handle</dt>
            <dd className="mt-1 truncate font-mono text-sm font-medium text-[#0B1B34]">
              {summary.organization.slug}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="font-medium text-slate-500">Your Role</dt>
            <dd className="mt-1 text-sm font-semibold text-[#0B1B34]">
              {roleLabel} ({summary.role})
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="font-medium text-slate-500">
              Country &amp; Currency
            </dt>
            <dd className="mt-1 text-sm font-semibold text-[#0B1B34]">
              Bangladesh ({summary.organization.currencyCode})
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="font-medium text-slate-500">Timezone</dt>
            <dd className="mt-1 font-mono text-sm font-medium text-[#0B1B34]">
              {summary.organization.timezone}
            </dd>
          </div>
        </dl>
      </section>

      {/* Operational Activity Summary (All Active Roles) */}
      <section
        aria-labelledby="operational-summary-heading"
        className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2
              id="operational-summary-heading"
              className="text-base font-semibold text-[#0B1B34]"
            >
              Operational Activity
            </h2>
            <p className="text-xs text-slate-500">
              Live order, shipment, and courier partner counts for this
              workspace.
            </p>
          </div>
          {refreshing && (
            <span className="text-xs font-medium text-[#1D4ED8]">
              Loading latest counts…
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Orders
            </p>
            <p className="mt-2 font-mono text-2xl font-semibold text-[#0B1B34]">
              {summary.operational.ordersCount.toLocaleString("en-US")}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {summary.operational.ordersCount === 0
                ? "No orders recorded yet"
                : "Total workspace orders"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Shipments
            </p>
            <p className="mt-2 font-mono text-2xl font-semibold text-[#0B1B34]">
              {summary.operational.shipmentsCount.toLocaleString("en-US")}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Delivered:{" "}
              {summary.operational.shipmentsByStatus.DELIVERED.toLocaleString(
                "en-US",
              )}{" "}
              • Returned:{" "}
              {summary.operational.shipmentsByStatus.RETURNED.toLocaleString(
                "en-US",
              )}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Active Couriers
            </p>
            <p className="mt-2 font-mono text-2xl font-semibold text-[#0B1B34]">
              {summary.operational.activeCouriersCount.toLocaleString("en-US")}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {summary.operational.activeCouriersCount === 0
                ? "No courier partners added yet"
                : "Configured in workspace"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              In-Transit / Partial
            </p>
            <p className="mt-2 font-mono text-2xl font-semibold text-[#0B1B34]">
              {(
                summary.operational.shipmentsByStatus.DISPATCHED +
                summary.operational.shipmentsByStatus.PARTIAL_DELIVERED
              ).toLocaleString("en-US")}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Dispatched:{" "}
              {summary.operational.shipmentsByStatus.DISPATCHED.toLocaleString(
                "en-US",
              )}{" "}
              • Partial:{" "}
              {summary.operational.shipmentsByStatus.PARTIAL_DELIVERED.toLocaleString(
                "en-US",
              )}
            </p>
          </div>
        </div>
      </section>

      {/* Role-Sensitive Financial Reconciliation Summary */}
      {summary.financialAccessGranted && summary.financial ? (
        <section
          aria-labelledby="financial-summary-heading"
          className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
        >
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2
                id="financial-summary-heading"
                className="text-base font-semibold text-[#0B1B34]"
              >
                COD Financial Reconciliation Summary
              </h2>
              <p className="text-xs text-slate-500">
                Expected settlement, courier-reported totals, merchant receipts,
                and signed variance are reported strictly separately in exact
                BDT poisha.
              </p>
            </div>
            <span className="inline-flex self-start rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-[#1D4ED8]">
              {summary.financial.settlementBatchesCount} Batches •{" "}
              {summary.financial.recordedReceiptsCount} Receipts
            </span>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Expected Settlement
              </p>
              <p
                className={`mt-2 font-mono text-xl font-semibold ${
                  summary.financial.expectedSettlementBdt === null
                    ? "text-slate-400"
                    : "text-[#0B1B34]"
                }`}
              >
                {formatDecimalBdtDisplay(
                  summary.financial.expectedSettlementBdt,
                )}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {summary.financial.expectedSettlementBdt === null
                  ? "Unavailable — no settlement items recorded yet"
                  : `Derived from ${summary.financial.settlementItemsCount} settlement items`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Courier-Reported Net
              </p>
              <p
                className={`mt-2 font-mono text-xl font-semibold ${
                  summary.financial.courierReportedSettlementBdt === null
                    ? "text-slate-400"
                    : "text-[#0B1B34]"
                }`}
              >
                {formatDecimalBdtDisplay(
                  summary.financial.courierReportedSettlementBdt,
                )}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {summary.financial.courierReportedSettlementBdt === null
                  ? "Unavailable — no settlement batches recorded yet"
                  : `Across ${summary.financial.settlementBatchesCount} settlement batches`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Signed Settlement Variance
              </p>
              <p
                className={`mt-2 font-mono text-xl font-semibold ${
                  summary.financial.signedSettlementVarianceBdt === null
                    ? "text-slate-400"
                    : "text-[#0B1B34]"
                }`}
              >
                {formatDecimalBdtDisplay(
                  summary.financial.signedSettlementVarianceBdt,
                )}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {summary.financial.signedSettlementVarianceBdt === null
                  ? "Unavailable — requires both expected and reported totals"
                  : "Expected minus courier-reported (neutral discrepancy)"}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Awaiting Confirmation
              </p>
              <p
                className={`mt-2 font-mono text-xl font-semibold ${
                  summary.financial.awaitingConfirmationBdt === null
                    ? "text-slate-400"
                    : "text-[#0B1B34]"
                }`}
              >
                {formatDecimalBdtDisplay(
                  summary.financial.awaitingConfirmationBdt,
                )}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {summary.financial.awaitingConfirmationBdt === null
                  ? "Unavailable — no eligible positive settlement balances"
                  : "Eligible positive settlements minus active allocations"}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <p className="text-xs font-medium text-slate-500">
                Recorded Merchant Receipts
              </p>
              <p
                className={`mt-1.5 font-mono text-lg font-semibold ${
                  summary.financial.recordedReceiptsBdt === null
                    ? "text-slate-400"
                    : "text-[#0B1B34]"
                }`}
              >
                {formatDecimalBdtDisplay(summary.financial.recordedReceiptsBdt)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {summary.financial.recordedReceiptsCount === 0
                  ? "No confirmed payouts recorded yet"
                  : `${summary.financial.recordedReceiptsCount} active recorded receipts`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <p className="text-xs font-medium text-slate-500">
                Allocated to Settlements
              </p>
              <p
                className={`mt-1.5 font-mono text-lg font-semibold ${
                  summary.financial.allocatedToSettlementsBdt === null
                    ? "text-slate-400"
                    : "text-[#0B1B34]"
                }`}
              >
                {formatDecimalBdtDisplay(
                  summary.financial.allocatedToSettlementsBdt,
                )}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {summary.financial.activeAllocationsCount === 0
                  ? "No active receipt allocations yet"
                  : `${summary.financial.activeAllocationsCount} active receipt allocations`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <p className="text-xs font-medium text-slate-500">
                Unallocated Receipt Balance
              </p>
              <p
                className={`mt-1.5 font-mono text-lg font-semibold ${
                  summary.financial.unallocatedReceiptBalanceBdt === null
                    ? "text-slate-400"
                    : "text-[#0B1B34]"
                }`}
              >
                {formatDecimalBdtDisplay(
                  summary.financial.unallocatedReceiptBalanceBdt,
                )}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {summary.financial.unallocatedReceiptBalanceBdt === null
                  ? "Unavailable — no recorded receipts yet"
                  : "Recorded cash available for settlement allocation"}
              </p>
            </div>
          </div>
        </section>
      ) : (
        <section
          aria-labelledby="financial-restricted-heading"
          className="mt-6 rounded-2xl border border-amber-200 bg-amber-50/60 p-6 shadow-xs"
        >
          <h2
            id="financial-restricted-heading"
            className="text-sm font-semibold text-amber-950"
          >
            Financial Summary Restricted for {roleLabel} Role
          </h2>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            Your workspace role ({summary.role}) has access to operational order
            and shipment records only. Settlement statements, bank receipts, and
            financial reconciliation totals are restricted to Owner, Admin,
            Finance, and Viewer members.
          </p>
        </section>
      )}

      {/* Workspace Operations & Demo Quick Link */}
      <section className="mt-6 flex flex-col items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:flex-row sm:items-center dark:border-slate-800 dark:bg-[#0D1B30]">
        <div>
          <h3 className="text-sm font-semibold text-[#0B1B34] dark:text-white">
            Full COD Reconciliation Workflow Active
          </h3>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            Use the sidebar to manage Orders, Couriers, Shipments, Synthetic CSV
            Imports, Reconciliation Runs, Discrepancies, Settlements, Receipts,
            Payment Reconciliation, Reports, and Team RBAC.
          </p>
        </div>
        <Link
          href="/demo"
          className="inline-flex shrink-0 items-center text-xs font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:text-blue-400"
        >
          Explore Public Synthetic Demo →
        </Link>
      </section>
    </>
  );
}
