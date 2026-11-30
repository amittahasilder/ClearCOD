"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import type {
  ReconciliationClassification,
  ReconciliationRunSummaryDto,
  SavedReconciliationResultRowDto,
} from "@/lib/reconciliation/engine/types";
import type { PaginationMeta } from "@/server/api/validation";

interface ReconciliationRunDetailPanelProps {
  readonly run: ReconciliationRunSummaryDto;
  readonly initialRows: readonly SavedReconciliationResultRowDto[];
  readonly initialPagination: PaginationMeta;
}

const CLASSIFICATION_LABELS: Record<ReconciliationClassification, string> = {
  MATCHED_AMOUNT: "Matched Amount",
  POSITIVE_VARIANCE: "Positive Variance",
  NEGATIVE_VARIANCE: "Negative Variance",
  EXPECTED_AMOUNT_UNAVAILABLE: "Expected Unavailable",
  REPORTED_AMOUNT_UNAVAILABLE: "Reported Unavailable",
  REVIEW_REQUIRED: "Review Required",
};

function classificationBadgeClass(c: ReconciliationClassification): string {
  switch (c) {
    case "MATCHED_AMOUNT":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "POSITIVE_VARIANCE":
      return "border-amber-200 bg-amber-50 text-amber-900";
    case "NEGATIVE_VARIANCE":
      return "border-blue-200 bg-blue-50 text-[#1D4ED8]";
    case "EXPECTED_AMOUNT_UNAVAILABLE":
    case "REPORTED_AMOUNT_UNAVAILABLE":
      return "border-slate-300 bg-slate-100 text-slate-700";
    case "REVIEW_REQUIRED":
      return "border-rose-200 bg-rose-50 text-rose-800";
  }
}

function formatNullableBdt(
  bdt: string | null,
  missingLabel = "Unavailable",
): string {
  if (bdt === null) return missingLabel;
  const isNeg = bdt.startsWith("-");
  const unsigned = isNeg ? bdt.slice(1) : bdt;
  const [whole, frac = "00"] = unsigned.split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const suffix = frac === "00" ? "" : `.${frac}`;
  return isNeg ? `-BDT ${formatted}${suffix}` : `BDT ${formatted}${suffix}`;
}

function formatSignedVarianceBdt(bdt: string | null): string {
  if (bdt === null) return "Unavailable";
  if (bdt === "0.00") return "BDT 0";
  if (bdt.startsWith("-")) return formatNullableBdt(bdt);
  return `+${formatNullableBdt(bdt)}`;
}

export function ReconciliationRunDetailPanel({
  run,
  initialRows,
  initialPagination,
}: ReconciliationRunDetailPanelProps) {
  const [rows, setRows] =
    useState<readonly SavedReconciliationResultRowDto[]>(initialRows);
  const [pagination, setPagination] =
    useState<PaginationMeta>(initialPagination);
  const [search, setSearch] = useState("");
  const [classification, setClassification] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  async function loadRows(page: number) {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(page));
      qs.set("limit", "25");
      if (search.trim()) qs.set("search", search.trim());
      if (classification !== "ALL") qs.set("classification", classification);

      const res = await fetch(
        `/api/reconciliation/runs/${run.id}?${qs.toString()}`,
        {
          method: "GET",
          credentials: "same-origin",
        },
      );
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { rows?: readonly SavedReconciliationResultRowDto[] };
        meta?: { pagination?: PaginationMeta };
      } | null;

      if (res.ok && payload?.ok && payload.data?.rows) {
        setRows(payload.data.rows);
        if (payload.meta?.pagination) setPagination(payload.meta.pagination);
        setExpandedRowId(null);
      }
    } finally {
      setLoading(false);
    }
  }

  function handleFilter(e: FormEvent) {
    e.preventDefault();
    void loadRows(1);
  }

  const expectedBdt = run.isComplete
    ? run.completeTotals?.expectedNetBdt ?? null
    : run.partialSubtotals.expectedNetBdt;
  const reportedBdt = run.isComplete
    ? run.completeTotals?.courierReportedNetBdt ?? null
    : run.partialSubtotals.courierReportedNetBdt;
  const varianceBdt = run.isComplete
    ? run.completeTotals?.signedVarianceBdt ?? null
    : run.partialSubtotals.signedVarianceBdt;

  return (
    <div className="space-y-6">
      {/* Synthetic Test Banner */}
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-xs text-amber-950 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold uppercase tracking-wider text-amber-900">
            Synthetic Test Results — Immutable Calculation Snapshot
          </p>
          <span className="rounded-full border border-amber-400 bg-amber-100 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-amber-950">
            TEST-ONLY • NOT REAL SETTLEMENT
          </span>
        </div>
        <p className="leading-5 text-amber-900">
          Saved result rows preserve exact historical inputs, row versions, and
          synthetic rule provenance. Positive variance means expected net
          exceeds courier-reported net — an item for operational review, never
          proven lost money.
        </p>
      </div>

      {/* Header & Provenance */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Link
              href="/dashboard/reconciliation"
              className="text-xs font-medium text-[#1D4ED8] hover:underline"
            >
              ← Back to COD Reconciliation
            </Link>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold text-[#0B1B34]">
                Reconciliation Snapshot #{run.runNumber}
              </h2>
              <span
                className={
                  run.status === "ACTIVE"
                    ? "rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800"
                    : "rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700"
                }
              >
                {run.status}
              </span>
            </div>
            <p className="mt-1 font-mono text-xs text-slate-500">
              Import: {run.importFilename} • Courier: {run.courier.displayName}{" "}
              (v{run.courier.rowVersion}) • Saved{" "}
              {new Date(run.createdAt).toLocaleString()}
            </p>
          </div>
          <Link
            href={`/dashboard/discrepancies?reconciliationRunId=${run.id}`}
            className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF]"
          >
            View Discrepancy Cases ({run.counts.discrepancyCaseCount}) →
          </Link>
        </div>

        {run.status === "SUPERSEDED" && (
          <div className="rounded-xl border border-slate-300 bg-slate-50 p-4 text-xs text-slate-700">
            <span className="font-semibold text-[#0B1B34]">
              Historical Superseded Snapshot:
            </span>{" "}
            This snapshot was superseded on{" "}
            {run.supersededAt
              ? new Date(run.supersededAt).toLocaleString()
              : "a later run"}{" "}
            and is excluded from active workspace totals to prevent
            double-counting.
            {run.supersededByRunId && (
              <>
                {" "}
                <Link
                  href={`/dashboard/reconciliation/runs/${run.supersededByRunId}`}
                  className="font-semibold text-[#1D4ED8] hover:underline"
                >
                  Open Superseding Run →
                </Link>
              </>
            )}
          </div>
        )}

        <dl className="grid grid-cols-1 gap-3 border-t border-slate-200 pt-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-slate-500">Rule Provider &amp; Version</dt>
            <dd className="mt-1 font-mono font-semibold text-[#0B1B34]">
              {run.ruleProviderId} v{run.ruleVersion}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-slate-500">CSV Adapter</dt>
            <dd className="mt-1 font-mono font-semibold text-[#0B1B34]">
              {run.adapterId} v{run.adapterVersion}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:col-span-2">
            <dt className="text-slate-500">Canonical Input Fingerprint</dt>
            <dd className="mt-1 break-all font-mono text-[11px] text-[#0B1B34]">
              {run.inputFingerprint}
            </dd>
          </div>
        </dl>
      </section>

      {/* Complete vs Partial KPIs */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {run.isComplete
              ? "Expected Net (Complete)"
              : `Expected Net (Partial — ${run.partialSubtotals.includedRowsCount}/${run.counts.uniqueBusinessEventRows} rows)`}
          </p>
          <p className="mt-2 font-mono text-2xl font-bold text-[#0B1B34]">
            {formatNullableBdt(expectedBdt)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {run.isComplete
              ? "Courier-Reported Net (Complete)"
              : `Courier-Reported Net (Partial — ${run.partialSubtotals.includedRowsCount}/${run.counts.uniqueBusinessEventRows} rows)`}
          </p>
          <p className="mt-2 font-mono text-2xl font-bold text-[#1D4ED8]">
            {formatNullableBdt(reportedBdt)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {run.isComplete
              ? "Signed Variance (Complete)"
              : "Signed Variance (Partial Subtotal)"}
          </p>
          <p className="mt-2 font-mono text-2xl font-bold text-[#0B1B34]">
            {formatSignedVarianceBdt(varianceBdt)}
          </p>
        </div>
      </section>

      {/* Immutable Result Rows */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <form
          onSubmit={handleFilter}
          className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search consignment, statement, rule..."
              aria-label="Search snapshot rows"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none sm:w-64"
            />
            <select
              value={classification}
              onChange={(e) => setClassification(e.target.value)}
              aria-label="Filter snapshot rows by classification"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            >
              <option value="ALL">All Classifications</option>
              <option value="MATCHED_AMOUNT">Matched Amount</option>
              <option value="POSITIVE_VARIANCE">Positive Variance</option>
              <option value="NEGATIVE_VARIANCE">Negative Variance</option>
              <option value="EXPECTED_AMOUNT_UNAVAILABLE">
                Expected Unavailable
              </option>
              <option value="REPORTED_AMOUNT_UNAVAILABLE">
                Reported Unavailable
              </option>
              <option value="REVIEW_REQUIRED">Review Required</option>
            </select>
            <button
              type="submit"
              disabled={loading}
              className="rounded-lg bg-[#0B1B34] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? "Loading..." : "Filter"}
            </button>
          </div>
          <span className="font-mono text-xs text-slate-500">
            {pagination.total} row{pagination.total === 1 ? "" : "s"}
          </span>
        </form>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-3 py-2.5">Row / Consignment</th>
                <th className="px-3 py-2.5">Classification</th>
                <th className="px-3 py-2.5 text-right">Expected Net</th>
                <th className="px-3 py-2.5 text-right">Reported Net</th>
                <th className="px-3 py-2.5 text-right">Signed Variance</th>
                <th className="px-3 py-2.5 text-right">Review Case</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {rows.map((r) => {
                const isOpen = expandedRowId === r.id;
                return (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2.5">
                      <p className="font-mono font-semibold text-[#0B1B34]">
                        #{r.sourceRowNumber} • {r.consignmentRef}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {r.statementRef} • Ship v
                        {r.matchedShipmentRowVersion ?? "—"} / Ord v
                        {r.merchantOrderRowVersion ?? "—"}
                      </p>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${classificationBadgeClass(r.classification)}`}
                      >
                        {CLASSIFICATION_LABELS[r.classification]}
                      </span>
                      <p className="mt-0.5 max-w-xs text-[10px] text-slate-500">
                        {r.explanation}
                      </p>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#0B1B34]">
                      {formatNullableBdt(r.independentExpected.expectedNetBdt)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-[#1D4ED8]">
                      {formatNullableBdt(r.courierReported.netSettlementBdt)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#0B1B34]">
                      {formatSignedVarianceBdt(r.signedVarianceBdt)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedRowId(isOpen ? null : r.id)
                          }
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0B1B34] hover:bg-slate-50"
                        >
                          {isOpen ? "Hide" : "Evidence"}
                        </button>
                        {r.discrepancyCaseId ? (
                          <Link
                            href={`/dashboard/discrepancies/${r.discrepancyCaseId}`}
                            className="rounded-lg bg-[#1D4ED8] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1E40AF]"
                          >
                            {r.discrepancyReviewStatus ?? "Case"} →
                          </Link>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            No Case
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {expandedRowId &&
          (() => {
            const row = rows.find((x) => x.id === expandedRowId);
            if (!row) return null;
            return (
              <div className="border-t border-slate-200 bg-slate-50 p-5 text-xs space-y-3">
                <p className="font-semibold text-[#0B1B34]">
                  Immutable Evidence — Consignment {row.consignmentRef} (
                  {row.ruleProviderId} v{row.ruleVersion})
                </p>
                {row.missingInputReasons.length > 0 && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[11px] text-rose-900">
                    <p className="font-semibold">Missing-Input Reasons:</p>
                    <ul className="mt-1 list-disc pl-4">
                      {row.missingInputReasons.map((m, i) => (
                        <li key={i}>{m}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <ul className="list-disc pl-5 text-[11px] text-slate-600 space-y-0.5">
                  {row.provenanceNotes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              </div>
            );
          })()}

        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
          <span>
            Page {pagination.page} of {Math.max(1, pagination.totalPages)}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || !pagination.hasPreviousPage}
              onClick={() => void loadRows(pagination.page - 1)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={loading || !pagination.hasNextPage}
              onClick={() => void loadRows(pagination.page + 1)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
