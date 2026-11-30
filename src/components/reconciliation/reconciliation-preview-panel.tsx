"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import type { ImportHistoryItemDto } from "@/lib/csv/preview-types";
import type {
  ReconciliationClassification,
  ReconciliationPreviewResponseDto,
  ReconciliationRowDto,
  ReconciliationRunSummaryDto,
  SaveReconciliationRunReceiptDto,
} from "@/lib/reconciliation/engine/types";
import type { PaginationMeta } from "@/server/api/validation";
import type { ActiveWorkspaceReconciliationOverview } from "@/server/services/reconciliation-runs";

interface ReconciliationPreviewPanelProps {
  readonly committedImports: readonly ImportHistoryItemDto[];
  readonly initialSelectedImportId: string;
  readonly initialPreview: ReconciliationPreviewResponseDto | null;
  readonly initialRuns: readonly ReconciliationRunSummaryDto[];
  readonly initialRunsPagination: PaginationMeta;
  readonly initialActiveOverview: ActiveWorkspaceReconciliationOverview | null;
  readonly canSaveSnapshot: boolean;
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

function makeClientRequestId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function ReconciliationPreviewPanel({
  committedImports,
  initialSelectedImportId,
  initialPreview,
  initialRuns,
  initialRunsPagination,
  initialActiveOverview,
  canSaveSnapshot,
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

  // Save Snapshot state
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedReceipt, setSavedReceipt] =
    useState<SaveReconciliationRunReceiptDto | null>(null);
  const [pendingIdempotencyKey, setPendingIdempotencyKey] = useState<
    string | null
  >(null);

  // Historical runs state
  const [runs, setRuns] =
    useState<readonly ReconciliationRunSummaryDto[]>(initialRuns);
  const [runsPagination, setRunsPagination] = useState<PaginationMeta>(
    initialRunsPagination,
  );
  const [activeOverview, setActiveOverview] =
    useState<ActiveWorkspaceReconciliationOverview | null>(
      initialActiveOverview,
    );
  const [runStatusFilter, setRunStatusFilter] = useState("ALL");
  const [runSearch, setRunSearch] = useState("");
  const [loadingRuns, setLoadingRuns] = useState(false);

  async function loadRuns(options?: {
    readonly page?: number;
    readonly status?: string;
    readonly search?: string;
  }) {
    if (!syntheticPolicy.allowed) return;
    setLoadingRuns(true);
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(options?.page ?? 1));
      qs.set("limit", "10");
      const st = options?.status ?? runStatusFilter;
      const q = (options?.search ?? runSearch).trim();
      if (st && st !== "ALL") qs.set("status", st);
      if (q) qs.set("search", q);

      const res = await fetch(`/api/reconciliation/runs?${qs.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        headers: { "x-request-id": makeClientRequestId("rec-runs") },
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          runs?: readonly ReconciliationRunSummaryDto[];
          activeOverview?: ActiveWorkspaceReconciliationOverview;
        };
        meta?: { pagination?: PaginationMeta };
      } | null;

      if (res.ok && payload?.ok && payload.data?.runs) {
        setRuns(payload.data.runs);
        if (payload.data.activeOverview) {
          setActiveOverview(payload.data.activeOverview);
        }
        if (payload.meta?.pagination) {
          setRunsPagination(payload.meta.pagination);
        }
      }
    } finally {
      setLoadingRuns(false);
    }
  }

  async function loadPreview(options: {
    readonly importId: string;
    readonly page?: number;
    readonly search?: string;
    readonly classification?: string;
  }) {
    if (!options.importId) return;
    setLoading(true);
    setError(null);
    setSaveError(null);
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
        headers: { "x-request-id": makeClientRequestId("rec-prev") },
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
      setPendingIdempotencyKey(null);
      setExpandedRowId(null);
    } catch {
      setError("Unable to reach the reconciliation preview server.");
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveSnapshot() {
    if (!preview || !canSaveSnapshot || savingSnapshot) return;
    setSavingSnapshot(true);
    setSaveError(null);

    const idemKey =
      pendingIdempotencyKey ??
      `rec-save-${preview.importRecord.id.slice(0, 8)}-${preview.inputFingerprint.slice(0, 16)}-${Date.now().toString(36)}`;
    if (!pendingIdempotencyKey) {
      setPendingIdempotencyKey(idemKey);
    }

    try {
      const res = await fetch("/api/reconciliation/runs", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idemKey,
          "x-request-id": makeClientRequestId("rec-save"),
        },
        body: JSON.stringify({
          importId: preview.importRecord.id,
          previewToken: preview.previewToken,
          expectedInputFingerprint: preview.inputFingerprint,
          idempotencyKey: idemKey,
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { receipt?: SaveReconciliationRunReceiptDto };
        error?: { code?: string; message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.receipt) {
        setSaveError(
          payload?.error?.message ||
            "Unable to save reconciliation snapshot right now.",
        );
        return;
      }

      setSavedReceipt(payload.data.receipt);
      await Promise.all([
        loadPreview({
          importId: preview.importRecord.id,
          page: preview.pagination.page,
        }),
        loadRuns({ page: 1 }),
      ]);
    } catch {
      setSaveError("Network error while saving reconciliation snapshot.");
    } finally {
      setSavingSnapshot(false);
    }
  }

  function handleSelectImport(newId: string) {
    setSelectedImportId(newId);
    setSearch("");
    setClassification("ALL");
    setSavedReceipt(null);
    setSaveError(null);
    setPendingIdempotencyKey(null);
    if (newId && syntheticPolicy.allowed) {
      void loadPreview({
        importId: newId,
        page: 1,
        search: "",
        classification: "ALL",
      });
    } else {
      setPreview(null);
    }
  }

  function handleFilterSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedImportId) return;
    void loadPreview({ importId: selectedImportId, page: 1 });
  }

  function handleRunsFilterSubmit(e: FormEvent) {
    e.preventDefault();
    void loadRuns({ page: 1 });
  }

  const activeTotals = preview
    ? preview.summary.isComplete
      ? preview.summary.completeTotals
      : preview.summary.partialSubtotals.totals
    : null;

  return (
    <div className="space-y-6">
      {/* Mandatory Prominent Synthetic Test Results Banner */}
      <div
        role="region"
        aria-label="Synthetic test reconciliation notice"
        className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-xs text-amber-950 shadow-xs space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold uppercase tracking-wider text-amber-900">
            Synthetic Test Results — Not Verified Real Courier Financial Statements
          </p>
          <span className="inline-flex items-center rounded-full border border-amber-400 bg-amber-100 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-amber-950">
            TEST-ONLY • NOT ELIGIBLE FOR REAL SETTLEMENT
          </span>
        </div>
        <p className="leading-5 text-amber-900">
          Preview loads are strictly read-only. Saving a reconciliation snapshot
          requires an explicit authorized action and records immutable synthetic
          test evidence calculated under{" "}
          <span className="font-mono font-semibold">SYNTHETIC_FEE_RULES_V1</span>
          . No real courier fee contract (Pathao, Steadfast, RedX, Paperfly) is
          active, and no settlements, receipts, or balance postings are created.
        </p>
        <p className="leading-5 text-amber-900">
          <span className="font-semibold">Variance meaning:</span> Positive
          variance means independent expected net exceeds courier-reported net —{" "}
          <span className="font-semibold">
            an operational review item, never proven lost or stolen money
          </span>
          . Delivery status and reconciliation totals never confirm bank or MFS
          receipt.
        </p>
      </div>

      {/* Committed Import Selector & Explicit Save Action Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Independent COD Calculation &amp; Snapshot Engine
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl">
              COD Reconciliation &amp; Snapshots
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/dashboard/discrepancies"
              className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B1B34] hover:bg-slate-50"
            >
              Discrepancy Review Queue →
            </Link>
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
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <label
                htmlFor="reconciliation-import-select"
                className="block text-xs font-medium text-slate-700"
              >
                Select Committed Import Record
              </label>
              <select
                id="reconciliation-import-select"
                value={selectedImportId}
                disabled={loading || savingSnapshot || !syntheticPolicy.allowed}
                onChange={(e) => handleSelectImport(e.target.value)}
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none disabled:bg-slate-100"
              >
                {committedImports.map((imp) => (
                  <option key={imp.id} value={imp.id}>
                    {imp.sanitizedFilename} —{" "}
                    {imp.courier?.displayName ?? "Courier"} ({imp.rowCount} rows
                    •{" "}
                    {new Date(
                      imp.processedAt ?? imp.createdAt,
                    ).toLocaleDateString()}
                    )
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end lg:col-span-3">
              <button
                type="button"
                disabled={
                  loading ||
                  savingSnapshot ||
                  !selectedImportId ||
                  !syntheticPolicy.allowed
                }
                onClick={() =>
                  void loadPreview({ importId: selectedImportId, page: 1 })
                }
                className="inline-flex w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-[#0B1B34] shadow-xs hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {loading ? "Calculating..." : "Recalculate Preview"}
              </button>
            </div>
            <div className="flex items-end lg:col-span-3">
              {canSaveSnapshot && (
                <button
                  type="button"
                  disabled={
                    loading ||
                    savingSnapshot ||
                    !preview ||
                    !syntheticPolicy.allowed ||
                    Boolean(preview.alreadySavedRunId)
                  }
                  onClick={() => void handleSaveSnapshot()}
                  className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1E40AF] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingSnapshot
                    ? "Saving Snapshot..."
                    : preview?.alreadySavedRunId
                      ? `Snapshot #${preview.alreadySavedRunNumber} Saved`
                      : "Save Reconciliation"}
                </button>
              )}
            </div>
          </div>
        )}

        {preview?.alreadySavedRunId && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-xs text-[#0B1B34]">
            <span>
              Exact input fingerprint{" "}
              <code className="font-mono text-[11px] text-[#1D4ED8]">
                {preview.inputFingerprint.slice(0, 16)}…
              </code>{" "}
              is already saved as immutable{" "}
              <span className="font-semibold">
                Run #{preview.alreadySavedRunNumber}
              </span>
              .
            </span>
            <div className="flex items-center gap-3">
              <Link
                href={`/dashboard/reconciliation/runs/${preview.alreadySavedRunId}`}
                className="font-semibold text-[#1D4ED8] hover:underline"
              >
                Open Saved Snapshot →
              </Link>
              <Link
                href={`/dashboard/discrepancies?reconciliationRunId=${preview.alreadySavedRunId}`}
                className="font-semibold text-[#0B1B34] hover:underline"
              >
                View Run Discrepancies →
              </Link>
            </div>
          </div>
        )}

        {savedReceipt && (
          <div
            role="status"
            className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-950 space-y-1.5"
          >
            <p className="font-semibold">
              Synthetic Reconciliation Snapshot #{savedReceipt.runNumber} Saved
              Successfully
              {savedReceipt.idempotentReplay ? " (Idempotent Replay)" : ""}
            </p>
            <p className="text-emerald-900">
              Created{" "}
              <span className="font-mono font-semibold">
                {savedReceipt.discrepancyCaseCount}
              </span>{" "}
              discrepancy review case(s) (excluding matched rows).
              {savedReceipt.supersededRunId
                ? " Earlier active snapshot for this import was marked SUPERSEDED with full history preserved."
                : ""}
            </p>
            <div className="flex flex-wrap items-center gap-4 pt-1">
              <Link
                href={`/dashboard/reconciliation/runs/${savedReceipt.reconciliationRunId}`}
                className="font-semibold text-emerald-900 underline"
              >
                Inspect Saved Snapshot #{savedReceipt.runNumber} →
              </Link>
              <Link
                href={`/dashboard/discrepancies?reconciliationRunId=${savedReceipt.reconciliationRunId}`}
                className="font-semibold text-[#1D4ED8] underline"
              >
                Review Discrepancy Cases ({savedReceipt.discrepancyCaseCount}) →
              </Link>
            </div>
          </div>
        )}

        {(error || saveError) && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900"
          >
            {saveError ?? error}
          </div>
        )}
      </section>

      {/* Reconciliation Preview Results */}
      {preview && (
        <>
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
                Source: {preview.importRecord.sanitizedFilename} (Not bank
                receipt)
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
                Positive variance means expected exceeds reported, not proven
                lost money.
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
                Expected Net = Expected COD − Delivery Fee − Return Fee − Other
                Fees + Authorized Adjustment
              </p>
              <p className="font-mono text-[#0B1B34]">
                Signed Variance = Expected Net − Courier-Reported Net
              </p>
              <p>
                Provider:{" "}
                <span className="font-mono font-semibold">
                  {preview.ruleProviderId} v{preview.ruleVersion}
                </span>{" "}
                • Input Fingerprint:{" "}
                <span className="font-mono">
                  {preview.inputFingerprint.slice(0, 16)}…
                </span>{" "}
                • Matched rows create 0 discrepancy cases; non-matched rows
                create review cases on save.
              </p>
            </div>
          </section>

          {/* Searchable, Filterable & Paginated Reconciliation Preview Table */}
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
                        <th className="px-3 py-2.5">
                          Status (Merchant / Courier)
                        </th>
                        <th className="px-3 py-2.5">Classification</th>
                        <th className="px-3 py-2.5 text-right">Expected Net</th>
                        <th className="px-3 py-2.5 text-right">Reported Net</th>
                        <th className="px-3 py-2.5 text-right">
                          Signed Variance
                        </th>
                        <th className="px-3 py-2.5 text-right">Breakdown</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {preview.rows.map((r: ReconciliationRowDto) => {
                        const isOpen = expandedRowId === r.sourceRowId;
                        return (
                          <tr
                            key={r.sourceRowId}
                            className="hover:bg-slate-50/70"
                          >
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
                              <p className="mt-0.5 max-w-xs text-[10px] text-slate-500">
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
                {expandedRowId &&
                  (() => {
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
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                              Independent Merchant Expected
                            </p>
                            <dl className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px]">
                              <dt className="text-slate-500">Expected COD:</dt>
                              <dd className="text-right text-[#0B1B34]">
                                {formatNullableBdt(
                                  row.independentExpected.expectedCodBdt,
                                )}
                              </dd>
                              <dt className="text-slate-500">Delivery Fee:</dt>
                              <dd className="text-right text-[#0B1B34]">
                                {formatNullableBdt(
                                  row.independentExpected
                                    .expectedDeliveryFeeBdt,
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
                              <dt className="text-slate-500">
                                Authorized Adj.:
                              </dt>
                              <dd className="text-right text-[#0B1B34]">
                                {formatNullableBdt(
                                  row.independentExpected
                                    .authorizedAdjustmentBdt,
                                  "None (null)",
                                )}
                              </dd>
                              <dt className="font-semibold text-[#0B1B34]">
                                Expected Net:
                              </dt>
                              <dd className="text-right font-semibold text-[#0B1B34]">
                                {formatNullableBdt(
                                  row.independentExpected.expectedNetBdt,
                                )}
                              </dd>
                            </dl>
                          </div>

                          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                              Courier-Reported Source Evidence
                            </p>
                            <dl className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px]">
                              <dt className="text-slate-500">Reported COD:</dt>
                              <dd className="text-right text-slate-700">
                                {formatNullableBdt(
                                  row.courierReported.grossCodBdt,
                                )}
                              </dd>
                              <dt className="text-slate-500">
                                Reported Delivery:
                              </dt>
                              <dd className="text-right text-slate-700">
                                {formatNullableBdt(
                                  row.courierReported.deliveryFeeBdt,
                                )}
                              </dd>
                              <dt className="text-slate-500">
                                Reported Return:
                              </dt>
                              <dd className="text-right text-slate-700">
                                {formatNullableBdt(
                                  row.courierReported.returnFeeBdt,
                                )}
                              </dd>
                              <dt className="text-slate-500">
                                Reported Other:
                              </dt>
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
                              <dt className="font-semibold text-[#1D4ED8]">
                                Reported Net:
                              </dt>
                              <dd className="text-right font-semibold text-[#1D4ED8]">
                                {formatNullableBdt(
                                  row.courierReported.netSettlementBdt,
                                )}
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
                      <p className="text-[11px] text-slate-500">
                        {r.explanation}
                      </p>
                      <div className="grid grid-cols-3 gap-2 pt-1 font-mono text-[11px]">
                        <div>
                          <span className="block text-[10px] text-slate-500">
                            Expected
                          </span>
                          <span>
                            {formatNullableBdt(
                              r.independentExpected.expectedNetBdt,
                            )}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] text-slate-500">
                            Reported
                          </span>
                          <span className="text-[#1D4ED8]">
                            {formatNullableBdt(
                              r.courierReported.netSettlementBdt,
                            )}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] text-slate-500">
                            Variance
                          </span>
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
                    Page {preview.pagination.page} of{" "}
                    {preview.pagination.totalPages}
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

      {/* Historical Saved Reconciliation Snapshots (Complete vs Partial Separated, Superseded Never Double-Counted) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
        <div className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Immutable Snapshot History
            </p>
            <h3 className="mt-1 text-lg font-semibold text-[#0B1B34]">
              Saved Reconciliation Runs
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Active snapshot summaries exclude superseded runs so overlapping
              calculations are never double-counted. Complete totals and partial
              subtotals are reported separately.
            </p>
          </div>
          <Link
            href="/dashboard/discrepancies"
            className="inline-flex items-center rounded-lg bg-[#0B1B34] px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Open Discrepancy Queue →
          </Link>
        </div>

        {activeOverview && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
              <p className="font-semibold uppercase tracking-wider text-[10px] text-slate-500">
                Active vs Superseded Snapshots
              </p>
              <p className="mt-2 font-mono text-xl font-bold text-[#0B1B34]">
                {activeOverview.activeRunCount} Active
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {activeOverview.supersededRunCount} Superseded (excluded from
                active totals) • {activeOverview.activeDiscrepancyCasesCount}{" "}
                active discrepancy case(s)
              </p>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 text-xs">
              <p className="font-semibold uppercase tracking-wider text-[10px] text-emerald-800">
                Active Complete Snapshots ({activeOverview.activeCompleteRunsCount})
              </p>
              <p className="mt-2 font-mono text-xl font-bold text-[#0B1B34]">
                {activeOverview.activeCompleteRunsTotals
                  ? formatSignedVarianceBdt(
                      activeOverview.activeCompleteRunsTotals.signedVarianceBdt,
                    )
                  : "None"}
              </p>
              <p className="mt-1 font-mono text-[11px] text-slate-600">
                {activeOverview.activeCompleteRunsTotals
                  ? `Exp ${formatNullableBdt(activeOverview.activeCompleteRunsTotals.expectedNetBdt)} vs Rep ${formatNullableBdt(activeOverview.activeCompleteRunsTotals.courierReportedNetBdt)}`
                  : "No active 100%-complete snapshots yet"}
              </p>
            </div>

            <div className="rounded-xl border border-orange-200 bg-orange-50/50 p-4 text-xs">
              <p className="font-semibold uppercase tracking-wider text-[10px] text-orange-900">
                Active Incomplete Partial Subtotals (
                {activeOverview.activeIncompleteRunsCount})
              </p>
              <p className="mt-2 font-mono text-xl font-bold text-[#0B1B34]">
                {activeOverview.activeIncompleteRunsPartialSubtotals
                  ? formatSignedVarianceBdt(
                      activeOverview.activeIncompleteRunsPartialSubtotals
                        .signedVarianceBdt,
                    )
                  : "None"}
              </p>
              <p className="mt-1 font-mono text-[11px] text-slate-600">
                {activeOverview.activeIncompleteRunsPartialSubtotals
                  ? `${activeOverview.activeIncompleteRunsPartialSubtotals.includedRowsCount} calculated / ${activeOverview.activeIncompleteRunsPartialSubtotals.excludedRowsCount} excluded row(s)`
                  : "No active incomplete snapshots"}
              </p>
            </div>
          </div>
        )}

        <form
          onSubmit={handleRunsFilterSubmit}
          className="flex flex-wrap items-center gap-2"
        >
          <input
            type="search"
            value={runSearch}
            onChange={(e) => setRunSearch(e.target.value)}
            placeholder="Search filename, courier, fingerprint..."
            aria-label="Search saved reconciliation runs"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none sm:w-64"
          />
          <select
            value={runStatusFilter}
            onChange={(e) => setRunStatusFilter(e.target.value)}
            aria-label="Filter saved runs by status"
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
          >
            <option value="ALL">All Statuses</option>
            <option value="ACTIVE">Active Only</option>
            <option value="SUPERSEDED">Superseded (Historical)</option>
          </select>
          <button
            type="submit"
            disabled={loadingRuns}
            className="rounded-lg bg-[#0B1B34] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {loadingRuns ? "Loading..." : "Filter Runs"}
          </button>
        </form>

        {runs.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
            No saved reconciliation snapshots match your current filter. Use{" "}
            <span className="font-semibold text-[#0B1B34]">
              Save Reconciliation
            </span>{" "}
            above to record an immutable snapshot.
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Run / Import</th>
                    <th className="px-3 py-2.5">Status &amp; Rule</th>
                    <th className="px-3 py-2.5">Totals Mode</th>
                    <th className="px-3 py-2.5 text-right">Signed Variance</th>
                    <th className="px-3 py-2.5 text-right">Discrepancies</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {runs.map((run) => {
                    const varianceBdt = run.isComplete
                      ? run.completeTotals?.signedVarianceBdt ?? null
                      : run.partialSubtotals.signedVarianceBdt;
                    return (
                      <tr key={run.id} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2.5">
                          <p className="font-mono font-semibold text-[#0B1B34]">
                            Run #{run.runNumber} • {run.importFilename}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {run.courier.displayName} •{" "}
                            {new Date(run.createdAt).toLocaleString()}
                          </p>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={
                                run.status === "ACTIVE"
                                  ? "inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800"
                                  : "inline-flex rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600"
                              }
                            >
                              {run.status}
                            </span>
                            <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-900">
                              SYNTHETIC TEST
                            </span>
                          </div>
                          <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                            {run.ruleProviderId} v{run.ruleVersion}
                          </p>
                        </td>
                        <td className="px-3 py-2.5 text-[11px]">
                          {run.isComplete ? (
                            <span className="font-semibold text-emerald-800">
                              Complete ({run.counts.reconciledRowsCount} rows)
                            </span>
                          ) : (
                            <span className="font-semibold text-orange-800">
                              Partial ({run.partialSubtotals.includedRowsCount}/
                              {run.counts.uniqueBusinessEventRows} rows)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#0B1B34]">
                          {formatSignedVarianceBdt(varianceBdt)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#1D4ED8]">
                          {run.counts.discrepancyCaseCount}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <Link
                              href={`/dashboard/reconciliation/runs/${run.id}`}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0B1B34] hover:bg-slate-50"
                            >
                              Snapshot
                            </Link>
                            <Link
                              href={`/dashboard/discrepancies?reconciliationRunId=${run.id}`}
                              className="rounded-lg bg-[#1D4ED8] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1E40AF]"
                            >
                              Cases ({run.counts.discrepancyCaseCount})
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Historical Run Cards */}
            <div className="divide-y divide-slate-200 md:hidden">
              {runs.map((run) => {
                const varianceBdt = run.isComplete
                  ? run.completeTotals?.signedVarianceBdt ?? null
                  : run.partialSubtotals.signedVarianceBdt;
                return (
                  <div key={run.id} className="py-3.5 text-xs space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[#0B1B34]">
                        Run #{run.runNumber} • {run.importFilename}
                      </span>
                      <span
                        className={
                          run.status === "ACTIVE"
                            ? "rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800"
                            : "rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600"
                        }
                      >
                        {run.status}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-slate-500">
                      {run.isComplete ? "Complete" : "Partial"} • Variance{" "}
                      {formatSignedVarianceBdt(varianceBdt)} •{" "}
                      {run.counts.discrepancyCaseCount} case(s)
                    </p>
                    <div className="flex items-center gap-2 pt-1">
                      <Link
                        href={`/dashboard/reconciliation/runs/${run.id}`}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0B1B34]"
                      >
                        View Snapshot
                      </Link>
                      <Link
                        href={`/dashboard/discrepancies?reconciliationRunId=${run.id}`}
                        className="rounded-lg bg-[#1D4ED8] px-2.5 py-1 text-[11px] font-semibold text-white"
                      >
                        Review Cases
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-xs text-slate-600">
              <span>
                Page {runsPagination.page} of{" "}
                {Math.max(1, runsPagination.totalPages)}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingRuns || !runsPagination.hasPreviousPage}
                  onClick={() =>
                    void loadRuns({ page: runsPagination.page - 1 })
                  }
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={loadingRuns || !runsPagination.hasNextPage}
                  onClick={() =>
                    void loadRuns({ page: runsPagination.page + 1 })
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
    </div>
  );
}
