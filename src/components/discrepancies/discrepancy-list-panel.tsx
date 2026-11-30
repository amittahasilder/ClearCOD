"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import {
  DISCREPANCY_REASON_CATEGORIES,
  DISCREPANCY_REASON_LABELS,
  type DiscrepancyClassification,
  type DiscrepancyReasonCategory,
  type DiscrepancyReviewStatus,
} from "@/lib/reconciliation/engine/discrepancy-classifier";
import type { DiscrepancyCaseSummaryDto } from "@/lib/reconciliation/engine/types";
import type { PaginationMeta } from "@/server/api/validation";
import type { DiscrepancyQueueStatusCounts } from "@/server/services/discrepancies";

interface DiscrepancyListPanelProps {
  readonly initialCases: readonly DiscrepancyCaseSummaryDto[];
  readonly initialStatusCounts: DiscrepancyQueueStatusCounts;
  readonly initialPagination: PaginationMeta;
  readonly initialRunFilter: string;
  readonly syntheticPolicy: {
    readonly allowed: boolean;
    readonly message: string;
  };
}

const CLASSIFICATION_LABELS: Record<DiscrepancyClassification, string> = {
  POSITIVE_VARIANCE: "Positive Variance",
  NEGATIVE_VARIANCE: "Negative Variance",
  EXPECTED_AMOUNT_UNAVAILABLE: "Expected Unavailable",
  REPORTED_AMOUNT_UNAVAILABLE: "Reported Unavailable",
  REVIEW_REQUIRED: "Review Required",
};

function classificationBadgeClass(c: DiscrepancyClassification): string {
  switch (c) {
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

function statusBadgeClass(status: DiscrepancyReviewStatus): string {
  switch (status) {
    case "OPEN":
      return "border-amber-300 bg-amber-50 text-amber-950";
    case "IN_REVIEW":
      return "border-blue-300 bg-blue-50 text-[#1D4ED8]";
    case "REVIEWED":
      return "border-emerald-300 bg-emerald-50 text-emerald-900";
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

export function DiscrepancyListPanel({
  initialCases,
  initialStatusCounts,
  initialPagination,
  initialRunFilter,
  syntheticPolicy,
}: DiscrepancyListPanelProps) {
  const [cases, setCases] =
    useState<readonly DiscrepancyCaseSummaryDto[]>(initialCases);
  const [statusCounts, setStatusCounts] =
    useState<DiscrepancyQueueStatusCounts>(initialStatusCounts);
  const [pagination, setPagination] =
    useState<PaginationMeta>(initialPagination);

  const [reviewStatus, setReviewStatus] = useState("ALL");
  const [classification, setClassification] = useState("ALL");
  const [reasonCategory, setReasonCategory] = useState("ALL");
  const [search, setSearch] = useState("");
  const [runFilter, setRunFilter] = useState(initialRunFilter);
  const [includeSuperseded, setIncludeSuperseded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadCases(options?: {
    readonly page?: number;
    readonly reviewStatus?: string;
    readonly classification?: string;
    readonly reasonCategory?: string;
    readonly search?: string;
    readonly runFilter?: string;
    readonly includeSuperseded?: boolean;
  }) {
    if (!syntheticPolicy.allowed) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(options?.page ?? 1));
      qs.set("limit", "20");

      const st = options?.reviewStatus ?? reviewStatus;
      const cls = options?.classification ?? classification;
      const cat = options?.reasonCategory ?? reasonCategory;
      const q = (options?.search ?? search).trim();
      const rf = (options?.runFilter ?? runFilter).trim();
      const incSup = options?.includeSuperseded ?? includeSuperseded;

      if (st !== "ALL") qs.set("reviewStatus", st);
      if (cls !== "ALL") qs.set("classification", cls);
      if (cat !== "ALL") qs.set("reasonCategory", cat);
      if (q) qs.set("search", q);
      if (rf) qs.set("reconciliationRunId", rf);
      if (incSup) qs.set("includeSuperseded", "true");

      const res = await fetch(`/api/discrepancies?${qs.toString()}`, {
        method: "GET",
        credentials: "same-origin",
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          cases?: readonly DiscrepancyCaseSummaryDto[];
          statusCounts?: DiscrepancyQueueStatusCounts;
        };
        meta?: { pagination?: PaginationMeta };
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.cases) {
        setError(
          payload?.error?.message || "Unable to load discrepancy cases.",
        );
        return;
      }

      setCases(payload.data.cases);
      if (payload.data.statusCounts) setStatusCounts(payload.data.statusCounts);
      if (payload.meta?.pagination) setPagination(payload.meta.pagination);
    } catch {
      setError("Network error while loading discrepancy cases.");
    } finally {
      setLoading(false);
    }
  }

  function handleFilterSubmit(e: FormEvent) {
    e.preventDefault();
    void loadCases({ page: 1 });
  }

  return (
    <div className="space-y-6">
      {/* Prominent Synthetic Test Results Banner */}
      <div
        role="region"
        aria-label="Synthetic discrepancy review notice"
        className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-xs text-amber-950 shadow-xs space-y-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold uppercase tracking-wider text-amber-900">
            Synthetic Test Results — Operational Discrepancy Review Queue
          </p>
          <span className="rounded-full border border-amber-400 bg-amber-100 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-amber-950">
            TEST-ONLY • ZERO FINANCIAL BALANCE CHANGES
          </span>
        </div>
        <p className="leading-5 text-amber-900">
          Discrepancy cases are generated exclusively for non-matched rows of
          saved synthetic reconciliation snapshots. Variances represent
          differences between independent expected calculations and
          courier-reported CSV lines —{" "}
          <span className="font-semibold">
            never proven stolen, lost, or recovered money
          </span>
          . Marking a case reviewed never alters orders, shipments, settlements,
          receipts, or balances.
        </p>
      </div>

      {/* Header */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Evidence-Backed Variance Triage
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl">
              Discrepancy Review Cases
            </h2>
          </div>
          <Link
            href="/dashboard/reconciliation"
            className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#0B1B34] hover:bg-slate-50"
          >
            ← COD Reconciliation &amp; Snapshots
          </Link>
        </div>

        {!syntheticPolicy.allowed && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900"
          >
            <p className="font-semibold">Synthetic Workspace Restricted</p>
            <p className="mt-1">{syntheticPolicy.message}</p>
          </div>
        )}

        {/* Active Queue Status KPIs (Superseded Cases Strictly Separated) */}
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5">
            <dt className="text-[11px] font-medium text-amber-900">
              Open (Active)
            </dt>
            <dd className="mt-1 font-mono text-xl font-bold text-amber-950">
              {statusCounts.openCount}
            </dd>
          </div>
          <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3.5">
            <dt className="text-[11px] font-medium text-[#1D4ED8]">
              In Review (Active)
            </dt>
            <dd className="mt-1 font-mono text-xl font-bold text-[#0B1B34]">
              {statusCounts.inReviewCount}
            </dd>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5">
            <dt className="text-[11px] font-medium text-emerald-800">
              Reviewed (Active)
            </dt>
            <dd className="mt-1 font-mono text-xl font-bold text-emerald-950">
              {statusCounts.reviewedCount}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="text-[11px] font-medium text-slate-600">
              Total Active
            </dt>
            <dd className="mt-1 font-mono text-xl font-bold text-[#0B1B34]">
              {statusCounts.totalActiveCount}
            </dd>
          </div>
          <div className="col-span-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:col-span-1">
            <dt className="text-[11px] font-medium text-slate-500">
              Superseded (Historical)
            </dt>
            <dd className="mt-1 font-mono text-xl font-semibold text-slate-600">
              {statusCounts.supersededCount}
            </dd>
          </div>
        </dl>
      </section>

      {/* Filters & Table */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <form
          onSubmit={handleFilterSubmit}
          className="space-y-3 border-b border-slate-200 p-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search consignment, statement, note..."
              aria-label="Search discrepancy cases"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none sm:w-64"
            />
            <select
              value={reviewStatus}
              onChange={(e) => setReviewStatus(e.target.value)}
              aria-label="Filter by review status"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            >
              <option value="ALL">All Review Statuses</option>
              <option value="OPEN">OPEN</option>
              <option value="IN_REVIEW">IN_REVIEW</option>
              <option value="REVIEWED">REVIEWED</option>
            </select>
            <select
              value={classification}
              onChange={(e) => setClassification(e.target.value)}
              aria-label="Filter by classification"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            >
              <option value="ALL">All Classifications</option>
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
            <select
              value={reasonCategory}
              onChange={(e) => setReasonCategory(e.target.value)}
              aria-label="Filter by reason category"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            >
              <option value="ALL">All Reason Categories</option>
              {DISCREPANCY_REASON_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {DISCREPANCY_REASON_LABELS[cat]}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 px-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={includeSuperseded}
                onChange={(e) => setIncludeSuperseded(e.target.checked)}
                className="rounded border-slate-300 text-[#1D4ED8]"
              />
              Include Superseded
            </label>
            <button
              type="submit"
              disabled={loading || !syntheticPolicy.allowed}
              className="rounded-lg bg-[#0B1B34] px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? "Filtering..." : "Apply Filters"}
            </button>
          </div>

          {runFilter && (
            <div className="flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-1.5 text-xs text-[#0B1B34]">
              <span>
                Filtered to Reconciliation Snapshot ID:{" "}
                <code className="font-mono text-[#1D4ED8]">{runFilter}</code>
              </span>
              <button
                type="button"
                onClick={() => {
                  setRunFilter("");
                  void loadCases({ page: 1, runFilter: "" });
                }}
                className="font-semibold text-[#1D4ED8] hover:underline"
              >
                Clear Snapshot Filter
              </button>
            </div>
          )}
        </form>

        {error && (
          <div
            role="alert"
            className="m-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900"
          >
            {error}
          </div>
        )}

        {cases.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No discrepancy review cases match your current filter.
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Consignment / Snapshot</th>
                    <th className="px-3 py-2.5">Classification &amp; Reason</th>
                    <th className="px-3 py-2.5 text-right">Expected Net</th>
                    <th className="px-3 py-2.5 text-right">Reported Net</th>
                    <th className="px-3 py-2.5 text-right">Signed Variance</th>
                    <th className="px-3 py-2.5">Review Status</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {cases.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5">
                        <p className="font-mono font-semibold text-[#0B1B34]">
                          {c.consignmentRef}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          Run #{c.reconciliationRunNumber} • {c.courier.displayName}
                        </p>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${classificationBadgeClass(c.classification)}`}
                        >
                          {CLASSIFICATION_LABELS[c.classification]}
                        </span>
                        <p className="mt-0.5 text-[11px] text-slate-600">
                          {DISCREPANCY_REASON_LABELS[
                            c.reasonCategory as DiscrepancyReasonCategory
                          ] ?? c.reasonCategory}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#0B1B34]">
                        {formatNullableBdt(c.expectedNetBdt)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#1D4ED8]">
                        {formatNullableBdt(c.courierReportedNetBdt)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#0B1B34]">
                        {formatSignedVarianceBdt(c.signedVarianceBdt)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(c.reviewStatus)}`}
                          >
                            {c.reviewStatus}
                          </span>
                          {c.isSuperseded && (
                            <span className="inline-flex rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                              SUPERSEDED
                            </span>
                          )}
                        </div>
                        {c.latestNote && (
                          <p className="mt-0.5 max-w-48 truncate text-[10px] text-slate-500">
                            {c.latestNote}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <Link
                          href={`/dashboard/discrepancies/${c.id}`}
                          className="inline-flex rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1E40AF]"
                        >
                          Inspect / Review →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Discrepancy Cards */}
            <div className="divide-y divide-slate-200 md:hidden">
              {cases.map((c) => (
                <div key={c.id} className="p-4 text-xs space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono font-semibold text-[#0B1B34]">
                        {c.consignmentRef}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        Run #{c.reconciliationRunNumber} • {c.statementRef}
                      </p>
                    </div>
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(c.reviewStatus)}`}
                    >
                      {c.reviewStatus}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${classificationBadgeClass(c.classification)}`}
                    >
                      {CLASSIFICATION_LABELS[c.classification]}
                    </span>
                    <span className="text-[11px] text-slate-600">
                      {DISCREPANCY_REASON_LABELS[
                        c.reasonCategory as DiscrepancyReasonCategory
                      ] ?? c.reasonCategory}
                    </span>
                  </div>
                  <div className="flex items-center justify-between pt-1 font-mono text-[11px]">
                    <span>
                      Variance: {formatSignedVarianceBdt(c.signedVarianceBdt)}
                    </span>
                    <Link
                      href={`/dashboard/discrepancies/${c.id}`}
                      className="rounded-lg bg-[#1D4ED8] px-3 py-1 font-sans text-[11px] font-semibold text-white"
                    >
                      Inspect →
                    </Link>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
              <span>
                Page {pagination.page} of {Math.max(1, pagination.totalPages)} (
                {pagination.total} case{pagination.total === 1 ? "" : "s"})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loading || !pagination.hasPreviousPage}
                  onClick={() => void loadCases({ page: pagination.page - 1 })}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={loading || !pagination.hasNextPage}
                  onClick={() => void loadCases({ page: pagination.page + 1 })}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
