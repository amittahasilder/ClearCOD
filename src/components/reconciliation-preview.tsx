"use client";

import { useState } from "react";

type ReconciliationStatus = "Matched" | "Mismatch" | "Pending";

interface SampleSettlementRow {
  orderRef: string;
  parcelRef: string;
  courierLabel: string;
  expectedNetBdt: number;
  statementNetBdt: number | null;
  status: ReconciliationStatus;
  reconciliationNote: string;
}

const SAMPLE_RECORDS: readonly SampleSettlementRow[] = [
  {
    orderRef: "SAMPLE-1041",
    parcelRef: "CN-88201",
    courierLabel: "Courier A (Sample)",
    expectedNetBdt: 3420,
    statementNetBdt: 3420,
    status: "Matched",
    reconciliationNote:
      "Expected COD after delivery fee matches the courier settlement sheet and bank receipt.",
  },
  {
    orderRef: "SAMPLE-1042",
    parcelRef: "CN-88209",
    courierLabel: "Courier A (Sample)",
    expectedNetBdt: 4850,
    statementNetBdt: 4370,
    status: "Mismatch",
    reconciliationNote:
      "৳ 480 lower than expected. Courier statement includes an unexpected weight tier and COD fee deduction.",
  },
  {
    orderRef: "SAMPLE-1043",
    parcelRef: "CN-88214",
    courierLabel: "Courier B (Sample)",
    expectedNetBdt: 2680,
    statementNetBdt: 2680,
    status: "Matched",
    reconciliationNote:
      "Net receivable verified against sample settlement batch and confirmed deposit.",
  },
  {
    orderRef: "SAMPLE-1044",
    parcelRef: "CN-88227",
    courierLabel: "Courier B (Sample)",
    expectedNetBdt: 3900,
    statementNetBdt: 3600,
    status: "Mismatch",
    reconciliationNote:
      "৳ 300 variance flagged. Partial-return handling fee deducted without a matching warehouse return entry.",
  },
  {
    orderRef: "SAMPLE-1045",
    parcelRef: "CN-88233",
    courierLabel: "Courier A (Sample)",
    expectedNetBdt: 3600,
    statementNetBdt: null,
    status: "Pending",
    reconciliationNote:
      "Marked delivered in dispatch records, but no corresponding payout line has appeared in the bank receipt yet.",
  },
];

type FilterValue = "All" | ReconciliationStatus;

const FILTERS: readonly FilterValue[] = ["All", "Mismatch", "Pending", "Matched"];

function formatBdt(amount: number): string {
  return `৳ ${amount.toLocaleString("en-US")}`;
}

function getStatusStyles(status: ReconciliationStatus): string {
  switch (status) {
    case "Matched":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "Mismatch":
      return "border-amber-200 bg-amber-50 text-amber-900";
    case "Pending":
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

export function ReconciliationPreview() {
  const [activeFilter, setActiveFilter] = useState<FilterValue>("All");
  const [selectedOrderRef, setSelectedOrderRef] = useState<string>("SAMPLE-1042");

  const filteredRecords =
    activeFilter === "All"
      ? SAMPLE_RECORDS
      : SAMPLE_RECORDS.filter((record) => record.status === activeFilter);

  const selectedRecord =
    filteredRecords.find((record) => record.orderRef === selectedOrderRef) ??
    filteredRecords[0];

  const totalExpected = SAMPLE_RECORDS.reduce(
    (sum, item) => sum + item.expectedNetBdt,
    0,
  );
  const totalReported = SAMPLE_RECORDS.reduce(
    (sum, item) => sum + (item.statementNetBdt ?? 0),
    0,
  );
  const totalUnreconciled = totalExpected - totalReported;
  const flaggedCount = SAMPLE_RECORDS.filter(
    (item) => item.status !== "Matched",
  ).length;

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      {/* Window header with clear synthetic data label */}
      <div className="flex flex-col gap-3 border-b border-slate-200 bg-slate-50/90 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
            <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
            <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
          </div>
          <p className="text-sm font-semibold text-[#0B1B34]">
            Settlement Reconciliation Workbench
          </p>
        </div>
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-medium text-[#1D4ED8]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#1D4ED8]" aria-hidden="true" />
          Synthetic Sample Data — Illustrative Preview
        </span>
      </div>

      {/* Summary metrics derived from synthetic sample rows */}
      <div className="grid grid-cols-1 gap-px border-b border-slate-200 bg-slate-200 sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-white p-4 sm:p-5">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Expected Net COD
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[#0B1B34]">
            {formatBdt(totalExpected)}
          </p>
          <p className="mt-1 text-xs text-slate-500">5 synthetic sample orders</p>
        </div>

        <div className="bg-white p-4 sm:p-5">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Statement Reported
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[#0B1B34]">
            {formatBdt(totalReported)}
          </p>
          <p className="mt-1 text-xs text-slate-500">4 sample payout lines</p>
        </div>

        <div className="bg-white p-4 sm:p-5">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Open Difference
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[#1D4ED8]">
            {formatBdt(totalUnreconciled)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Includes pending &amp; mismatched items
          </p>
        </div>

        <div className="bg-white p-4 sm:p-5">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Items Needing Review
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[#0B1B34]">
            {flaggedCount} / {SAMPLE_RECORDS.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">2 mismatches, 1 pending receipt</p>
        </div>
      </div>

      {/* Interactive filter controls */}
      <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label="Filter sample reconciliation records by status"
        >
          {FILTERS.map((filter) => {
            const count =
              filter === "All"
                ? SAMPLE_RECORDS.length
                : SAMPLE_RECORDS.filter((r) => r.status === filter).length;
            const isActive = activeFilter === filter;

            return (
              <button
                key={filter}
                type="button"
                aria-pressed={isActive}
                onClick={() => setActiveFilter(filter)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                  isActive
                    ? "bg-[#0B1B34] text-white"
                    : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-[#0B1B34]"
                }`}
              >
                <span>{filter}</span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                    isActive
                      ? "bg-white/15 text-white"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
        <p className="text-xs text-slate-500">
          Select any row to inspect the sample reconciliation note.
        </p>
      </div>

      {/* Responsive ledger table */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse text-left text-sm">
          <caption className="sr-only">
            Synthetic sample COD settlement reconciliation records
          </caption>
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <th scope="col" className="px-4 py-3 sm:px-6">
                Order Ref
              </th>
              <th scope="col" className="px-4 py-3">
                Parcel ID
              </th>
              <th scope="col" className="px-4 py-3">
                Courier (Sample)
              </th>
              <th scope="col" className="px-4 py-3 text-right">
                Expected Net
              </th>
              <th scope="col" className="px-4 py-3 text-right">
                Statement Net
              </th>
              <th scope="col" className="px-4 py-3 text-right">
                Difference
              </th>
              <th scope="col" className="px-4 py-3 text-right sm:px-6">
                Status
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/80">
            {filteredRecords.map((record) => {
              const difference =
                record.statementNetBdt === null
                  ? -record.expectedNetBdt
                  : record.statementNetBdt - record.expectedNetBdt;
              const isSelected = selectedRecord?.orderRef === record.orderRef;

              return (
                <tr
                  key={record.orderRef}
                  onClick={() => setSelectedOrderRef(record.orderRef)}
                  className={`cursor-pointer transition-colors ${
                    isSelected ? "bg-blue-50/50" : "hover:bg-slate-50/80"
                  }`}
                >
                  <td className="px-4 py-3.5 font-mono text-xs font-medium text-[#0B1B34] sm:px-6">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelectedOrderRef(record.orderRef);
                      }}
                      className="rounded text-left font-mono font-semibold text-[#0B1B34] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                      aria-pressed={isSelected}
                    >
                      {record.orderRef}
                    </button>
                  </td>
                  <td className="px-4 py-3.5 font-mono text-xs text-slate-600">
                    {record.parcelRef}
                  </td>
                  <td className="px-4 py-3.5 text-slate-700">
                    {record.courierLabel}
                  </td>
                  <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[#0B1B34]">
                    {formatBdt(record.expectedNetBdt)}
                  </td>
                  <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                    {record.statementNetBdt === null
                      ? "Awaiting receipt"
                      : formatBdt(record.statementNetBdt)}
                  </td>
                  <td
                    className={`px-4 py-3.5 text-right font-mono font-medium tabular-nums ${
                      difference < 0 ? "text-amber-800" : "text-slate-600"
                    }`}
                  >
                    {difference === 0
                      ? "৳ 0"
                      : `-${formatBdt(Math.abs(difference))}`}
                  </td>
                  <td className="px-4 py-3.5 text-right sm:px-6">
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${getStatusStyles(
                        record.status,
                      )}`}
                    >
                      {record.status}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Selected record breakdown footer */}
      {selectedRecord && (
        <div
          className="flex flex-col gap-2 border-t border-slate-200 bg-slate-50/80 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6"
          aria-live="polite"
        >
          <div className="space-y-0.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Selected Sample Record: {selectedRecord.orderRef} ({selectedRecord.parcelRef})
            </p>
            <p className="text-sm text-[#0B1B34]">
              {selectedRecord.reconciliationNote}
            </p>
          </div>
          <p className="shrink-0 text-xs text-slate-500">
            Sample illustration only — no live courier connection.
          </p>
        </div>
      )}
    </div>
  );
}
