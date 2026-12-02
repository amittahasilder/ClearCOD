"use client";

import Link from "next/link";

import type { SettlementBatchDetailDto } from "@/server/services/settlements";

interface SettlementDetailPanelProps {
  readonly settlement: SettlementBatchDetailDto;
  readonly canAllocate?: boolean;
}

function formatBdt(val: string | null): string {
  if (val === null) return "—";
  const neg = val.startsWith("-");
  const clean = neg ? val.slice(1) : val;
  return `${neg ? "-" : ""}৳${clean}`;
}

function formatSignedBdt(val: string | null): string {
  if (val === null) return "—";
  if (val === "0.00") return "৳0.00";
  if (val.startsWith("-")) return `-৳${val.slice(1)}`;
  return `+৳${val}`;
}

export function SettlementDetailPanel({
  settlement,
  canAllocate = false,
}: SettlementDetailPanelProps) {
  const hasAwaitingConfirmation =
    settlement.awaitingConfirmationPoisha !== null &&
    BigInt(settlement.awaitingConfirmationPoisha) > BigInt(0);
  const showAllocateAction =
    canAllocate && settlement.isSyntheticTest && hasAwaitingConfirmation;
  return (
    <div className="space-y-6">
      {/* Breadcrumb & Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link
            href="/dashboard/settlements"
            className="text-xs font-medium text-[#1D4ED8] hover:underline"
          >
            ← Back to Settlements
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-[#0B1B34]">
              {settlement.externalBatchRef}
            </h1>
            {settlement.isSyntheticTest ? (
              <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                Synthetic Test Settlement
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700">
                Legacy Unclassified
              </span>
            )}
            <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
              {settlement.status}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {settlement.courierDisplayName} ({settlement.courierCode}) ·
            Statement Date {settlement.statementDate} · Period{" "}
            {settlement.periodStart} to {settlement.periodEnd} ·{" "}
            {settlement.currencyCode}
          </p>
        </div>
      </div>

      {/* Provenance & Isolation Notice */}
      <div
        role="note"
        className={
          settlement.isSyntheticTest
            ? "rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-950"
            : "rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-700"
        }
      >
        <p className="font-semibold">
          {settlement.isSyntheticTest
            ? "Synthetic Test Isolation Notice"
            : "Historical Record Provenance"}
        </p>
        <p className="mt-1">{settlement.provenanceNotice}</p>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Expected Settlement
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
            {formatBdt(settlement.expectedSettlementBdt)}
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-slate-400">
            {settlement.expectedSettlementPoisha ?? "—"} poisha
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Courier Reported
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
            {formatBdt(settlement.courierReportedSettlementBdt)}
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-slate-400">
            {settlement.courierReportedSettlementPoisha} poisha
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Signed Variance
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
            {formatSignedBdt(settlement.signedSettlementVarianceBdt)}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-400">
            Expected − Reported
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Allocated Receipts
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-emerald-700">
            {formatBdt(settlement.confirmedReceiptsBdt)}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-400">
            {settlement.activeAllocationCount} active allocation
            {settlement.activeAllocationCount === 1 ? "" : "s"}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Awaiting Confirmation
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#1D4ED8]">
            {settlement.awaitingConfirmationBdt !== null
              ? formatBdt(settlement.awaitingConfirmationBdt)
              : "Not Eligible"}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-400">
            {settlement.awaitingConfirmationBdt === null
              ? "Non-positive settlement (≤ ৳0.00)"
              : settlement.isSyntheticTest
                ? "Synthetic test balance remaining"
                : "Positive balance remaining"}
          </p>
        </div>
      </div>

      {/* Source Evidence & Reconciliation Provenance */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-[#0B1B34]">
          Source Evidence & Reconciliation Provenance
        </h2>
        <dl className="mt-3 grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-[11px] text-slate-500">
              Reconciliation Snapshot
            </dt>
            <dd className="mt-1 font-medium text-[#0B1B34]">
              {settlement.sourceReconciliationRunId ? (
                <Link
                  href={`/dashboard/reconciliation/runs/${settlement.sourceReconciliationRunId}`}
                  className="text-[#1D4ED8] hover:underline"
                >
                  Run #{settlement.sourceReconciliationRunNumber ?? "—"} (
                  {settlement.sourceReconciliationRunStatus ?? "—"}) →
                </Link>
              ) : (
                <span className="text-slate-500">
                  Not linked (Legacy record)
                </span>
              )}
            </dd>
          </div>

          <div>
            <dt className="text-[11px] text-slate-500">Source CSV Import</dt>
            <dd className="mt-1 font-medium text-[#0B1B34]">
              {settlement.importRecordId ? (
                <Link
                  href={`/dashboard/import/history/${settlement.importRecordId}`}
                  className="text-[#1D4ED8] hover:underline"
                >
                  {settlement.importFileName ?? settlement.importRecordId} →
                </Link>
              ) : (
                <span className="text-slate-500">Not linked</span>
              )}
            </dd>
          </div>

          <div>
            <dt className="text-[11px] text-slate-500">Rule Provider</dt>
            <dd className="mt-1 font-mono text-[11px] text-slate-700">
              {settlement.sourceRuleProviderId
                ? `${settlement.sourceRuleProviderId} (${settlement.sourceRuleVersion ?? ""})`
                : "—"}
            </dd>
          </div>

          <div>
            <dt className="text-[11px] text-slate-500">
              Eligible for Real Settlement
            </dt>
            <dd className="mt-1 font-semibold text-amber-800">
              {settlement.eligibleForRealSettlement ? "Yes" : "No (False)"}
            </dd>
          </div>
        </dl>
      </section>

      {/* Itemized Settlement Lines */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-[#0B1B34]">
            Settlement Line Items ({settlement.items.length})
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Immutable BIGINT poisha breakdown derived from snapshot evidence.
          </p>
        </div>

        {settlement.items.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No itemized rows recorded for this batch.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Consignment</th>
                  <th className="px-4 py-2.5">Row #</th>
                  <th className="px-4 py-2.5">Classification</th>
                  <th className="px-4 py-2.5 text-right">Expected COD</th>
                  <th className="px-4 py-2.5 text-right">Fees (Del/Ret/Oth)</th>
                  <th className="px-4 py-2.5 text-right">Adj.</th>
                  <th className="px-4 py-2.5 text-right">Expected Net</th>
                  <th className="px-4 py-2.5 text-right">Reported Net</th>
                  <th className="px-4 py-2.5 text-right">Variance</th>
                  <th className="px-4 py-2.5">Event Key</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {settlement.items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <Link
                        href={`/dashboard/shipments/${item.shipmentId}`}
                        className="font-mono font-medium text-[#1D4ED8] hover:underline"
                      >
                        {item.consignmentId}
                      </Link>
                      <div className="text-[10px] text-slate-500">
                        {item.shipmentStatus}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600">
                      {item.sourceRowNumber ?? "—"}
                    </td>
                    <td className="px-4 py-2.5 text-[11px] text-slate-700">
                      {item.classification ?? "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-[#0B1B34]">
                      {formatBdt(item.expectedCodBdt)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-[11px] text-slate-600">
                      {formatBdt(item.expectedDeliveryChargeBdt)} /{" "}
                      {formatBdt(item.expectedReturnChargeBdt)} /{" "}
                      {formatBdt(item.expectedOtherChargeBdt)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-600">
                      {formatSignedBdt(item.expectedAdjustmentBdt)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold text-[#0B1B34]">
                      {formatBdt(item.expectedNetBdt)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-[#0B1B34]">
                      {formatBdt(item.courierReportedNetBdt)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-medium text-slate-700">
                      {formatSignedBdt(item.signedVarianceBdt)}
                    </td>
                    <td
                      className="px-4 py-2.5 font-mono text-[10px] text-slate-400"
                      title={item.businessEventKey ?? undefined}
                    >
                      {item.businessEventKey
                        ? `${item.businessEventKey.slice(0, 12)}…`
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Receipt Allocations */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#0B1B34]">
            Receipt Allocations ({settlement.allocations.length})
          </h2>
          {showAllocateAction ? (
            <Link
              href={`/dashboard/payment-reconciliation?settlementBatchId=${settlement.id}`}
              data-testid="settlement-allocate-action"
              className="rounded-xl bg-[#0B1B34] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#152d54]"
            >
              Allocate Synthetic Receipt →
            </Link>
          ) : null}
        </div>
        {settlement.allocations.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">
            {settlement.isSyntheticTest
              ? settlement.awaitingConfirmationPoisha === null
                ? "Non-positive synthetic test settlement batches cannot receive positive receipt allocations."
                : "No synthetic test receipt allocations recorded for this settlement batch yet."
              : "No receipt allocations recorded for this settlement batch."}
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2">Receipt Ref</th>
                  <th className="px-3 py-2">Received Date</th>
                  <th className="px-3 py-2">Channel</th>
                  <th className="px-3 py-2 text-right">Allocated</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {settlement.allocations.map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2 font-mono text-[#0B1B34]">
                      {a.receiptReference}
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-600">
                      {a.receivedDate}
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      {a.paymentChannel}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700">
                      {formatBdt(a.allocatedBdt)}
                    </td>
                    <td className="px-3 py-2 text-slate-700">{a.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Immutable Audit Trail */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-[#0B1B34]">
          Immutable Audit Trail ({settlement.auditLogs.length})
        </h2>
        {settlement.auditLogs.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">
            No audit log entries recorded for this batch.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-xs">
            {settlement.auditLogs.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <div>
                  <span className="font-mono font-semibold text-[#0B1B34]">
                    {a.action}
                  </span>
                  {a.requestId ? (
                    <span className="ml-2 font-mono text-[10px] text-slate-400">
                      req: {a.requestId}
                    </span>
                  ) : null}
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {a.createdAt}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
