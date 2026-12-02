"use client";

import Link from "next/link";

import type { ReceiptDetailDto } from "@/server/services/receipts";

interface ReceiptDetailPanelProps {
  readonly receipt: ReceiptDetailDto;
  readonly canAllocate?: boolean;
}

function formatBdt(val: string): string {
  const neg = val.startsWith("-");
  const clean = neg ? val.slice(1) : val;
  return `${neg ? "-" : ""}৳${clean}`;
}

export function ReceiptDetailPanel({
  receipt,
  canAllocate = false,
}: ReceiptDetailPanelProps) {
  const hasUnallocatedBalance = BigInt(receipt.unallocatedPoisha) > BigInt(0);
  const showAllocateAction =
    canAllocate &&
    receipt.isSyntheticTest &&
    receipt.status === "RECORDED" &&
    hasUnallocatedBalance;
  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/dashboard/receipts"
          className="text-xs font-medium text-[#1D4ED8] hover:underline"
        >
          ← Back to Receipts
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-[#0B1B34]">
            {receipt.reference}
          </h1>
          {receipt.isSyntheticTest ? (
            <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
              Synthetic Test Receipt
            </span>
          ) : (
            <span className="inline-flex rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700">
              Legacy Unclassified
            </span>
          )}
          <span className="inline-flex rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
            {receipt.status}
          </span>
        </div>
        <p className="mt-1 text-xs text-slate-600">
          {receipt.courierDisplayName} ({receipt.courierCode}) · Receipt Date{" "}
          {receipt.receivedDate} · {receipt.paymentChannel} ·{" "}
          {receipt.currencyCode}
        </p>
      </div>

      {/* Provenance & Isolation Notice */}
      <div
        role="note"
        className={
          receipt.isSyntheticTest
            ? "rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-950"
            : "rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-700"
        }
      >
        <p className="font-semibold">
          {receipt.isSyntheticTest
            ? "Synthetic Test Isolation & Attested Record Notice"
            : "Historical Record Provenance"}
        </p>
        <p className="mt-1">{receipt.provenanceNotice}</p>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Recorded Amount
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
            {formatBdt(receipt.amountBdt)}
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-slate-400">
            {receipt.amountPoisha} poisha
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Allocated Balance
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-emerald-700">
            {formatBdt(receipt.allocatedBdt)}
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-slate-400">
            {receipt.allocatedPoisha} poisha
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Unallocated Balance
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#1D4ED8]">
            {formatBdt(receipt.unallocatedBdt)}
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-slate-400">
            {receipt.unallocatedPoisha} poisha
          </p>
        </div>
      </div>

      {/* Receipt Metadata */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-[#0B1B34]">
          Receipt Details & Provenance
        </h2>
        <dl className="mt-3 grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-[11px] text-slate-500">Payment Method</dt>
            <dd className="mt-1 font-medium text-[#0B1B34]">
              {receipt.paymentChannel}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-slate-500">Transaction Ref</dt>
            <dd className="mt-1 font-mono text-slate-700">
              {receipt.transactionRef ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-slate-500">Provenance Class</dt>
            <dd className="mt-1 font-mono text-slate-700">
              {receipt.provenanceClass}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-slate-500">
              Eligible for Real Allocation
            </dt>
            <dd className="mt-1 font-semibold text-amber-800">
              {receipt.eligibleForRealAllocation ? "Yes" : "No (False)"}
            </dd>
          </div>
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-[11px] text-slate-500">Merchant Note</dt>
            <dd className="mt-1 text-slate-700">
              {receipt.note || "No note recorded."}
            </dd>
          </div>
        </dl>
      </section>

      {/* Allocations */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#0B1B34]">
            Settlement Allocations ({receipt.allocations.length})
          </h2>
          {showAllocateAction ? (
            <Link
              href={`/dashboard/payment-reconciliation?receiptId=${receipt.id}`}
              data-testid="receipt-allocate-action"
              className="rounded-xl bg-[#0B1B34] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#152d54]"
            >
              Allocate Synthetic Receipt →
            </Link>
          ) : null}
        </div>
        {receipt.allocations.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">
            {receipt.isSyntheticTest
              ? "No synthetic test settlement allocations recorded for this receipt yet."
              : "No settlement allocations recorded for this receipt."}
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2">Settlement Batch</th>
                  <th className="px-3 py-2">Statement Date</th>
                  <th className="px-3 py-2 text-right">Allocated</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {receipt.allocations.map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2">
                      <Link
                        href={`/dashboard/settlements/${a.settlementBatchId}`}
                        className="font-mono text-[#1D4ED8] hover:underline"
                      >
                        {a.externalBatchRef}
                      </Link>
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-600">
                      {a.statementDate}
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
          Immutable Audit Trail ({receipt.auditLogs.length})
        </h2>
        {receipt.auditLogs.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">
            No audit log entries recorded for this receipt.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-xs">
            {receipt.auditLogs.map((a) => (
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
