"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import type { ImportHistoryItemDto } from "@/lib/csv/preview-types";
import type {
  ReconciliationClassification,
  ReconciliationPreviewResponseDto,
  ReconciliationRowDto,
} from "@/lib/reconciliation/engine/types";

interface ReconciliationPreviewPanelProps {
  readonly committedImports: readonly ImportHistoryItemDto[];
  readonly initialSelectedImportId: string;
  readonly initialPreview: ReconciliationPreviewResponseDto | null;
  readonly syntheticPolicy: {
    readonly allowed: boolean;
    readonly message: string;
  };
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

function formatNullableBdt(bdt: string | null, missingLabel = "Unavailable"): string {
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

export function ReconciliationPreviewPanel({
  committedImports,
  initialSelectedImportId,
  initialPreview,
  syntheticPolicy,
}: ReconciliationPreviewPanelProps) {
  const [selectedImportId, setSelectedImportId] = useState(
    initialSelectedImportId,
  );
  const [preview, setPreview] =
    useState<ReconciliationPreviewResponseDto | null>(initialPreview);
  const [search, setSearch] = useState("");
  const [classification, setClassification] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  async function loadPreview(options: {
    readonly importId: string;
    readonly page?: number;
    readonly search?: string;
    readonly classification?: string;
  }) {
    if (!options.importId) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("importId", options.importId);
      qs.set("page", String(options.page ?? 1));
      qs.set("limit", "25");
      const q = (options.search ?? search).trim();
      const cls = options.classification ?? classification;
      if (q) qs.set("search", q);
      if (cls && cls !== "ALL") qs.set("classification", cls);

      const res = await fetch(`/api/reconciliation/preview?${qs.toString()}`, {
        method: "GET",
        credentials: "same-origin",
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { reconciliation?: ReconciliationPreviewResponseDto };
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.reconciliation) {
        setPreview(null);
        setError(
          payload?.error?.message ||
            "Unable to run reconciliation preview right now.",
        );
        return;
      }

      setPreview(payload.data.reconciliation);
      setExpandedRowId(null);
    } catch {
      setError("Unable to reach the reconciliation preview server.");
    } finally {
      setLoading(false);
    }
  }

  function handleSelectImport(newId: string) {
    setSelectedImportId(newId);
    setSearch("");
    setClassification("ALL");
    if (newId && syntheticPolicy.allowed) {
      void loadPreview({ importId: newId, page: 1, search: "", classification: "ALL" });
    } else {
      setPreview(null);
    }
  }

  function handleFilterSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedImportId) return;
    void loadPreview({ importId: selectedImportId, page: 1 });
  }

  const activeTotals = preview
    ? preview.summary.isComplete
      ? preview.summary.completeTotals
      : preview.summary.partialSubtotals.totals
    : null;

  return (
    <div className="space-y-6">
      {/* Mandatory Prominent Synthetic Test Reconciliation Disclaimer */}
      <div
        role="region"
        aria-label="Synthetic test reconciliation notice"
        className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-xs text-amber-950 shadow-xs space-y-2"
      >
        <p className="font-semibold uppercase tracking-wider text-amber-900">
          Synthetic Test Reconciliation — Not Verified Financial Results
        </p>
        <p className="leading-5 text-amber-900">
          <span className="font-semibold">
            Read-only preview (0 records created).
          </span>{" "}
          Independent expected amounts are calculated exclusively from merchant
          orders, merchant shipments, and deterministic synthetic test rules (
          <span className="font-mono font-semibold">SYNTHETIC_FEE_RULES_V1</span>
          ). Courier-reported fees are never copied into expected fees, and no
          real courier contract (Pathao, Steadfast, RedX, Paperfly) is active.
        </p>
        <p className="leading-5 text-amber-900">
          <span className="font-semibold">Variance meaning:</span> Positive
          variance means independent expected net exceeds courier-reported net —{" "}
          <span className="font-semibold">not proven lost money</span>. Neither
          delivery status nor reconciliation totals confirm bank or MFS receipt.
        </p>
      </div>

      {/* Committed Import Selector Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Independent COD Calculation Engine
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl">
              Reconciliation Preview
            </h2>
          </div>
          <span
            className={
              syntheticPolicy.allowed
                ? "inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800"
                : "inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-medium text-rose-800"
            }
          >
            {syntheticPolicy.allowed
              ? "Synthetic Test Mode Approved"
              : "Synthetic Mode Restricted"}
          </span>
        </div>

        {!syntheticPolicy.allowed && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900"
          >
            <p className="font-semibold">Synthetic Reconciliation Blocked</p>
            <p className="mt-1">{syntheticPolicy.message}</p>
          </div>
        )}

        {committedImports.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-8 text-center">
            <p className="text-sm font-semibold text-[#0B1B34]">
              No committed CSV imports available to reconcile
            </p>
            <p className="mt-1 text-xs text-slate-500">
              First upload, validate, and commit a synthetic courier CSV import
              in Import Data before running independent reconciliation.
            </p>
            <Link
              href="/dashboard/import"
              className="mt-4 inline-flex items-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF]"
            >
              Go to Import Data
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="sm:col-span-3">
              <label
                htmlFor="reconciliation-import-select"
                className="block text-xs font-medium text-slate-700"
              >
                Select Committed Import Record
              </label>
              <select
                id="reconciliation-import-select"
                value={selectedImportId}
                disabled={loading || !syntheticPolicy.allowed}
                onChange={(e) => handleSelectImport(e.target.value)}
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none disabled:bg-slate-100"
              >
                {committedImports.map((imp) => (
                  <option key={imp.id} value={imp.id}>
                    {imp.sanitizedFilename} — {imp.courier?.displayName ?? "Courier"}{" "}
                    ({imp.rowCount} rows •{" "}
                    {new Date(imp.processedAt ?? imp.createdAt).toLocaleDateString()})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="button"
                disabled={loading || !selectedImportId || !syntheticPolicy.allowed}
                onClick={() =>
                  void loadPreview({ importId: selectedImportId, page: 1 })
                }
                className="inline-flex w-full items-center justify-center rounded-lg bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {loading ? "Calculating..." : "Recalculate Preview"}
              </button>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900"
          >
            {error}
          </div>
        )}
      </section>

      {/* Reconciliation Results */}
      {preview && (
        <>
          {/* Incomplete Calculation Warning Banner */}
          {!preview.summary.isComplete && (
            <div
              role="status"
              className="rounded-2xl border border-orange-300 bg-orange-50 p-4 text-xs text-orange-950"
            >
              <p className="font-semibold">
                Incomplete Calculation — Partial Subtotals Only (
                {preview.summary.reconciledRowsCount} of{" "}
                {preview.summary.uniqueBusinessEventRows} rows calculated;{" "}
                {preview.summary.missingInputCount} row(s) missing independent
                inputs or require review)
              </p>
              <p className="mt-1 text-orange-900">
                Complete import totals are intentionally withheld (`null`) while
                any row has unavailable expected amounts, missing evidence, or
                status mismatches. Partial subtotals below include ONLY the{" "}
                {preview.summary.reconciledRowsCount} fully calculated rows.
              </p>
            </div>
          )}

          {/* Primary Financial KPI Cards */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {preview.summary.isComplete
                  ? "Expected Settlement (Complete)"
                  : `Expected Settlement (Partial — ${preview.summary.partialSubtotals.includedRowsCount}/${preview.summary.uniqueBusinessEventRows} rows)`}
              </p>
              <p className="mt-2 font-mono text-2xl font-bold text-[#0B1B34]">
                {activeTotals
                  ? formatNullableBdt(activeTotals.expectedNetBdt)
                  : "Unavailable"}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Rule: {preview.ruleProviderId} v{preview.ruleVersion}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {preview.summary.isComplete
                  ? "Courier-Reported Settlement (Complete)"
                  : `Courier-Reported Settlement (Partial — ${preview.summary.partialSubtotals.includedRowsCount}/${preview.summary.uniqueBusinessEventRows} rows)`}
              </p>
              <p className="mt-2 font-mono text-2xl font-bold text-[#1D4ED8]">
                {activeTotals
                  ? formatNullableBdt(activeTotals.courierReportedNetBdt)
                  : "Unavailable"}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Source: {preview.importRecord.sanitizedFilename} (Not bank receipt)
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {preview.summary.isComplete
                  ? "Signed Variance (Expected − Reported)"
                  : `Signed Variance (Partial — ${preview.summary.partialSubtotals.includedRowsCount}/${preview.summary.uniqueBusinessEventRows} rows)`}
              </p>
              <p className="mt-2 font-mono text-2xl font-bold text-[#0B1B34]">
                {activeTotals
                  ? formatSignedVarianceBdt(activeTotals.signedVarianceBdt)
                  : "Unavailable"}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Positive variance means expected exceeds reported, not proven lost money.
              </p>
            </div>
          </section>

          {/* Classification Count Strip + Formula Provenance */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <dt className="text-[11px] font-medium text-slate-500">
                  Total Rows
                </dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
                  {preview.summary.totalSourceRows}
                </dd>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                <dt className="text-[11px] font-medium text-emerald-800">
                  Matched Amount
                </dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-emerald-900">
                  {preview.summary.matchedAmountCount}
                </dd>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
                <dt className="text-[11px] font-medium text-amber-800">
                  Positive Variance
                </dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-amber-900">
                  {preview.summary.positiveVarianceCount}
                </dd>
              </div>
              <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3">
                <dt className="text-[11px] font-medium text-[#1D4ED8]">
                  Negative Variance
                </dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
                  {preview.summary.negativeVarianceCount}
                </dd>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3">
                <dt className="text-[11px] font-medium text-rose-800">
                  Missing-Input / Review
                </dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-rose-900">
                  {preview.summary.missingInputCount}
                </dd>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <dt className="text-[11px] font-medium text-slate-500">
                  Duplicates Skipped
                </dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-slate-700">
                  {preview.summary.duplicateSkippedCount}
                </dd>
              </div>
            </dl>

            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-[11px] text-slate-600 space-y-1">
              <p className="font-mono text-[#0B1B34]">
                Expected Net = Expected COD − Delivery Fee − Return Fee − Other Fees + Authorized Adjustment
              </p>
              <p className="font-mono text-[#0B1B34]">
                Signed Variance = Expected Net − Courier-Reported Net
              </p>
              <p>
                Provider:{" "}
                <span className="font-mono font-semibold">
                  {preview.ruleProviderId} v{preview.ruleVersion}
                </span>{" "}
                • Read-only calculation preview (0 settlements, receipts, or
                allocations created).
              </p>
            </div>
          </section>

          {/* Searchable, Filterable & Paginated Reconciliation Table */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
            <form
              onSubmit={handleFilterSubmit}
              className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex flex-1 flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search consignment, statement, rule..."
                  aria-label="Search reconciliation rows"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none sm:w-64"
                />
                <select
                  value={classification}
                  onChange={(e) => setClassification(e.target.value)}
                  aria-label="Filter by reconciliation state"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
                >
                  <option value="ALL">All States</option>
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
                {preview.pagination.total} row
                {preview.pagination.total === 1 ? "" : "s"}
              </span>
            </form>

            {preview.rows.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No reconciliation rows match your current filter.
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-3 py-2.5">Row / Consignment</th>
                        <th className="px-3 py-2.5">Status (Merchant / Courier)</th>
                        <th className="px-3 py-2.5">Classification</th>
                        <th className="px-3 py-2.5 text-right">Expected Net</th>
                        <th className="px-3 py-2.5 text-right">Reported Net</th>
                        <th className="px-3 py-2.5 text-right">Signed Variance</th>
                        <th className="px-3 py-2.5 text-right">Breakdown</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {preview.rows.map((r: ReconciliationRowDto) => {
                        const isOpen = expandedRowId === r.sourceRowId;
                        return (
                          <tr key={r.sourceRowId} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2.5">
                              <p className="font-mono font-semibold text-[#0B1B34]">
                                #{r.sourceRowNumber} • {r.consignmentRef}
                              </p>
                              <p className="font-mono text-[11px] text-slate-500">
                                {r.statementRef} • {r.ruleCode ?? "NO_RULE"}
                              </p>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[11px] text-slate-700">
                              {r.merchantShipmentStatus ?? "MISSING"} /{" "}
                              {r.courierReportedStatus}
                            </td>
                            <td className="px-3 py-2.5">
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${classificationBadgeClass(r.classification)}`}
                              >
                                {CLASSIFICATION_LABELS[r.classification]}
                              </span>
                              <p className="mt-0.5 text-[10px] text-slate-500 max-w-xs">
                                {r.explanation}
                              </p>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#0B1B34]">
                              {formatNullableBdt(
                                r.independentExpected.expectedNetBdt,
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-[#1D4ED8]">
                              {formatNullableBdt(
                                r.courierReported.netSettlementBdt,
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#0B1B34]">
                              {formatSignedVarianceBdt(r.signedVarianceBdt)}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRowId(isOpen ? null : r.sourceRowId)
                                }
                                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0B1B34] hover:bg-slate-50"
                              >
                                {isOpen ? "Hide" : "Inspect"}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Expanded Calculation Breakdown Drawer */}
                {expandedRowId && (() => {
                  const row = preview.rows.find(
                    (x) => x.sourceRowId === expandedRowId,
                  );
                  if (!row) return null;
                  return (
                    <div className="border-t border-slate-200 bg-slate-50 p-5 text-xs space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-[#0B1B34]">
                          Calculation Breakdown — Consignment{" "}
                          <span className="font-mono text-[#1D4ED8]">
                            {row.consignmentRef}
                          </span>{" "}
                          ({row.ruleProviderId} v{row.ruleVersion}
                          {row.ruleCode ? ` • ${row.ruleCode}` : ""})
                        </p>
                        {row.matchedShipmentId && (
                          <Link
                            href={`/dashboard/shipments/${row.matchedShipmentId}`}
                            className="font-mono text-[11px] font-semibold text-[#1D4ED8] hover:underline"
                          >
                            View Shipment →
                          </Link>
                        )}
                      </div>
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                          <p className="font-semibold uppercase tracking-wider text-[10px] text-slate-500">
                            Independent Merchant Expected
                          </p>
                          <dl className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px]">
                            <dt className="text-slate-500">Expected COD:</dt>
                            <dd className="text-right text-[#0B1B34]">
                              {formatNullableBdt(row.independentExpected.expectedCodBdt)}
                            </dd>
                            <dt className="text-slate-500">Delivery Fee:</dt>
                            <dd className="text-right text-[#0B1B34]">
                              {formatNullableBdt(
                                row.independentExpected.expectedDeliveryFeeBdt,
                              )}
                            </dd>
                            <dt className="text-slate-500">Return Fee:</dt>
                            <dd className="text-right text-[#0B1B34]">
                              {formatNullableBdt(
                                row.independentExpected.expectedReturnFeeBdt,
                              )}
                            </dd>
                            <dt className="text-slate-500">Other Charges:</dt>
                            <dd className="text-right text-[#0B1B34]">
                              {formatNullableBdt(
                                row.independentExpected.expectedOtherFeeBdt,
                                "Not Applicable (null)",
                              )}
                            </dd>
                            <dt className="text-slate-500">Authorized Adj.:</dt>
                            <dd className="text-right text-[#0B1B34]">
                              {formatNullableBdt(
                                row.independentExpected.authorizedAdjustmentBdt,
                                "None (null)",
                              )}
                            </dd>
                            <dt className="font-semibold text-[#0B1B34]">Expected Net:</dt>
                            <dd className="text-right font-semibold text-[#0B1B34]">
                              {formatNullableBdt(row.independentExpected.expectedNetBdt)}
                            </dd>
                          </dl>
                        </div>

                        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                          <p className="font-semibold uppercase tracking-wider text-[10px] text-slate-500">
                            Courier-Reported Source Evidence
                          </p>
                          <dl className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px]">
                            <dt className="text-slate-500">Reported COD:</dt>
                            <dd className="text-right text-slate-700">
                              {formatNullableBdt(row.courierReported.grossCodBdt)}
                            </dd>
                            <dt className="text-slate-500">Reported Delivery:</dt>
                            <dd className="text-right text-slate-700">
                              {formatNullableBdt(row.courierReported.deliveryFeeBdt)}
                            </dd>
                            <dt className="text-slate-500">Reported Return:</dt>
                            <dd className="text-right text-slate-700">
                              {formatNullableBdt(row.courierReported.returnFeeBdt)}
                            </dd>
                            <dt className="text-slate-500">Reported Other:</dt>
                            <dd className="text-right text-slate-700">
                              {formatNullableBdt(
                                row.courierReported.otherFeeBdt,
                                "Missing (null)",
                              )}
                            </dd>
                            <dt className="text-slate-500">Reported Adj.:</dt>
                            <dd className="text-right text-slate-700">
                              {formatNullableBdt(
                                row.courierReported.adjustmentBdt,
                                "Missing (null)",
                              )}
                            </dd>
                            <dt className="font-semibold text-[#1D4ED8]">Reported Net:</dt>
                            <dd className="text-right font-semibold text-[#1D4ED8]">
                              {formatNullableBdt(row.courierReported.netSettlementBdt)}
                            </dd>
                          </dl>
                        </div>
                      </div>
                      <ul className="list-disc pl-5 text-[11px] text-slate-600 space-y-0.5">
                        {row.provenanceNotes.map((note, idx) => (
                          <li key={idx}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  );
                })()}

                {/* Mobile Cards */}
                <div className="divide-y divide-slate-200 md:hidden">
                  {preview.rows.map((r) => (
                    <div key={r.sourceRowId} className="p-4 text-xs space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-mono font-semibold text-[#0B1B34]">
                          #{r.sourceRowNumber} • {r.consignmentRef}
                        </span>
                        <span
                          className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${classificationBadgeClass(r.classification)}`}
                        >
                          {CLASSIFICATION_LABELS[r.classification]}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">{r.explanation}</p>
                      <div className="grid grid-cols-3 gap-2 pt-1 font-mono text-[11px]">
                        <div>
                          <span className="block text-[10px] text-slate-500">Expected</span>
                          <span>
                            {formatNullableBdt(r.independentExpected.expectedNetBdt)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] text-slate-500">Reported</span>
                          <span className="text-[#1D4ED8]">
                            {formatNullableBdt(r.courierReported.netSettlementBdt)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] text-slate-500">Variance</span>
                          <span className="font-semibold">
                            {formatSignedVarianceBdt(r.signedVarianceBdt)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Pagination */}
                <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
                  <span>
                    Page {preview.pagination.page} of {preview.pagination.totalPages}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={loading || preview.pagination.page <= 1}
                      onClick={() =>
                        void loadPreview({
                          importId: selectedImportId,
                          page: preview.pagination.page - 1,
                        })
                      }
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={
                        loading ||
                        preview.pagination.page >= preview.pagination.totalPages
                      }
                      onClick={() =>
                        void loadPreview({
                          importId: selectedImportId,
                          page: preview.pagination.page + 1,
                        })
                      }
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
