"use client";

import Link from "next/link";
import { useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";

import type { ImportRowClassification } from "@/lib/csv/canonical-model";
import {
  SYNTHETIC_TEST_V1_SAMPLE_CSV,
  type ImportCommitReceiptDto,
  type ImportPreviewResponseDto,
  type PreviewRowDto,
} from "@/lib/csv/preview-types";
import type { CourierDto } from "@/server/services/couriers";

interface CsvImportPreviewPanelProps {
  readonly couriers: readonly CourierDto[];
  readonly syntheticPolicy: {
    readonly allowed: boolean;
    readonly message: string;
  };
}

const CLASSIFICATION_LABELS: Record<ImportRowClassification, string> = {
  VALID_MATCHED: "Valid & Matched",
  VALID_UNMATCHED: "Valid (Unmatched)",
  AMBIGUOUS_MATCH: "Ambiguous Match",
  DUPLICATE_IN_FILE: "Duplicate in File",
  DUPLICATE_EXISTING_EVENT: "Duplicate Event",
  CONFLICTING_SOURCE_DATA: "Conflicting Data",
  INVALID: "Invalid",
  UNSUPPORTED_FORMAT: "Unsupported Format",
};

const PAGE_SIZE = 25;

function classificationBadgeClass(c: ImportRowClassification): string {
  switch (c) {
    case "VALID_MATCHED":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "VALID_UNMATCHED":
      return "border-amber-200 bg-amber-50 text-amber-900";
    case "AMBIGUOUS_MATCH":
    case "DUPLICATE_IN_FILE":
    case "DUPLICATE_EXISTING_EVENT":
    case "CONFLICTING_SOURCE_DATA":
      return "border-orange-200 bg-orange-50 text-orange-900";
    default:
      return "border-rose-200 bg-rose-50 text-rose-800";
  }
}

function formatNullableBdt(bdt: string | null): string {
  if (bdt === null) return "Missing";
  const isNeg = bdt.startsWith("-");
  const unsigned = isNeg ? bdt.slice(1) : bdt;
  const [whole, frac = "00"] = unsigned.split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const suffix = frac === "00" ? "" : `.${frac}`;
  return isNeg ? `-BDT ${formatted}${suffix}` : `BDT ${formatted}${suffix}`;
}

export function CsvImportPreviewPanel({
  couriers,
  syntheticPolicy,
}: CsvImportPreviewPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [courierId, setCourierId] = useState(couriers[0]?.id ?? "");
  const [adapterId, setAdapterId] = useState("SYNTHETIC_TEST_V1");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<readonly string[]>([]);
  const [preview, setPreview] = useState<ImportPreviewResponseDto | null>(null);

  // Step 08B.2 atomic commit state
  const [commitModalOpen, setCommitModalOpen] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitErrorCode, setCommitErrorCode] = useState<string | null>(null);
  const [commitReceipt, setCommitReceipt] =
    useState<ImportCommitReceiptDto | null>(null);
  const [commitIdempotencyKey, setCommitIdempotencyKey] = useState<string>("");

  // Preview table filters & pagination
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);

  const filteredRows = useMemo<readonly PreviewRowDto[]>(() => {
    if (!preview) return [];
    const q = searchQuery.trim().toLowerCase();
    return preview.rows.filter((r) => {
      if (statusFilter !== "ALL" && r.classification !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (r.consignmentRef ?? "").toLowerCase().includes(q) ||
        (r.statementRef ?? "").toLowerCase().includes(q) ||
        (r.reportedStatus ?? "").toLowerCase().includes(q) ||
        r.issues.some((i) => i.message.toLowerCase().includes(q)) ||
        r.matchNotes.some((n) => n.toLowerCase().includes(q))
      );
    });
  }, [preview, statusFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, safePage]);

  function handleDownloadSample() {
    const blob = new Blob([SYNTHETIC_TEST_V1_SAMPLE_CSV], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "clearcod-synthetic-settlement-v1-sample.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      setSelectedFile(dropped);
      setError(null);
      setErrorDetails([]);
    }
  }

  function handleClear() {
    setSelectedFile(null);
    setPreview(null);
    setError(null);
    setErrorDetails([]);
    setCommitModalOpen(false);
    setCommitError(null);
    setCommitErrorCode(null);
    setCommitReceipt(null);
    setCommitIdempotencyKey("");
    setStatusFilter("ALL");
    setSearchQuery("");
    setPage(1);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function generateStableIdempotencyKey(previewFingerprint: string): string {
    const rand =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
        : Math.random().toString(36).slice(2, 14);
    return `imp-${previewFingerprint.slice(0, 16)}-${rand}`;
  }

  async function handleConfirmCommit() {
    if (
      commitBusy ||
      !preview ||
      !preview.commitEligible ||
      !preview.confirmationToken ||
      !selectedFile
    ) {
      return;
    }

    setCommitBusy(true);
    setCommitError(null);
    setCommitErrorCode(null);

    const activeKey =
      commitIdempotencyKey || generateStableIdempotencyKey(preview.previewFingerprint);
    if (!commitIdempotencyKey) {
      setCommitIdempotencyKey(activeKey);
    }

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("courierId", preview.courier.id);
      formData.append("adapterId", preview.adapterId);
      formData.append("confirmationToken", preview.confirmationToken);
      formData.append("idempotencyKey", activeKey);

      const res = await fetch("/api/imports/commit", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Idempotency-Key": activeKey,
        },
        body: formData,
      });

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { receipt?: ImportCommitReceiptDto };
        error?: { code?: string; message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.receipt) {
        setCommitError(
          payload?.error?.message ||
            "Import commit could not be completed. Please re-run validation preview.",
        );
        setCommitErrorCode(payload?.error?.code ?? null);
        setCommitModalOpen(false);
        return;
      }

      setCommitReceipt(payload.data.receipt);
      setCommitModalOpen(false);
    } catch {
      setCommitError(
        "Unable to reach the server to confirm import. Check Import History before retrying.",
      );
      setCommitModalOpen(false);
    } finally {
      setCommitBusy(false);
    }
  }

  async function handleSubmitPreview(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setErrorDetails([]);

    if (!courierId) {
      setError("Please select a courier profile first.");
      return;
    }
    if (!selectedFile) {
      setError("Please choose or drop a UTF-8 .csv file to validate.");
      return;
    }

    setBusy(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("courierId", courierId);
      formData.append("adapterId", adapterId);

      const res = await fetch("/api/imports/preview", {
        method: "POST",
        credentials: "same-origin",
        body: formData,
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { preview?: ImportPreviewResponseDto };
        error?: {
          code?: string;
          message?: string;
          details?: { issues?: Array<{ message?: string }> };
        };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.preview) {
        setPreview(null);
        setError(
          payload?.error?.message || "Unable to validate uploaded CSV file.",
        );
        const detailMsgs = (payload?.error?.details?.issues ?? [])
          .map((i) => i.message)
          .filter((m): m is string => typeof m === "string" && m.length > 0)
          .slice(0, 6);
        setErrorDetails(detailMsgs);
        return;
      }

      setPreview(payload.data.preview);
      setCommitReceipt(null);
      setCommitError(null);
      setCommitErrorCode(null);
      setCommitModalOpen(false);
      setCommitIdempotencyKey(
        payload.data.preview.commitEligible
          ? generateStableIdempotencyKey(payload.data.preview.previewFingerprint)
          : "",
      );
      setStatusFilter("ALL");
      setSearchQuery("");
      setPage(1);
    } catch {
      setError("Unable to reach the validation server right now.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Mandatory Development Test Format & Source Evidence Banner */}
      <div
        role="region"
        aria-label="Development format and preview-only notice"
        className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-xs text-amber-950 shadow-xs"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <p className="font-semibold uppercase tracking-wider text-amber-900">
              Development Test Format Only — Preview &amp; Atomic Source Import (Step 08B.2)
            </p>
            <p className="leading-5 text-amber-900">
              <span className="font-semibold">
                Development test format only.
              </span>{" "}
              <span className="font-semibold">
                Imported courier-reported source records are not independently verified settlements or confirmed merchant payments.
              </span>{" "}
              Preview only creates zero database rows; confirming an eligible preview atomically stores immutable source evidence using{" "}
              <span className="font-mono font-semibold">SYNTHETIC_TEST_V1</span>{" "}
              without modifying existing orders, shipments, settlements, or receipts. Real courier formats (Pathao, Steadfast, RedX, Paperfly) remain NOT VALIDATED.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Link
              href="/dashboard/import/history"
              className="inline-flex items-center justify-center rounded-lg border border-[#0B1B34]/20 bg-[#0B1B34] px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              View Import History
            </Link>
            <button
              type="button"
              onClick={handleDownloadSample}
              className="inline-flex items-center justify-center rounded-lg border border-amber-400 bg-white px-3.5 py-2 text-xs font-semibold text-[#0B1B34] hover:bg-amber-100/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              Download Synthetic CSV Sample
            </button>
          </div>
        </div>
      </div>

      {/* Upload & Configuration Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-7">
        <div className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Settlement CSV Validation
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl">
              Import Data Preview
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
              ? "Approved Synthetic Test Workspace"
              : "Workspace Not Approved for Synthetic Mode"}
          </span>
        </div>

        {!syntheticPolicy.allowed && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900"
          >
            <p className="font-semibold">Synthetic CSV Preview Restricted</p>
            <p className="mt-1 leading-5">{syntheticPolicy.message}</p>
          </div>
        )}

        {couriers.length === 0 ? (
          <div className="mt-5 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-6 text-center text-xs text-slate-600">
            <p className="font-semibold text-[#0B1B34]">
              No courier profiles found in this workspace
            </p>
            <p className="mt-1">
              Configure at least one courier profile before validating a
              settlement CSV preview.
            </p>
            <Link
              href="/dashboard/couriers"
              className="mt-3 inline-flex items-center rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF]"
            >
              Go to Courier Management →
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmitPreview} className="mt-5 space-y-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="import-courier-select"
                  className="block text-xs font-semibold text-[#0B1B34]"
                >
                  Courier Profile <span className="text-rose-600">*</span>
                </label>
                <select
                  id="import-courier-select"
                  required
                  value={courierId}
                  onChange={(e) => setCourierId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
                >
                  {couriers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName} ({c.code})
                      {c.isActive ? "" : " — Inactive"}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="import-adapter-select"
                  className="block text-xs font-semibold text-[#0B1B34]"
                >
                  CSV Format Adapter <span className="text-rose-600">*</span>
                </label>
                <select
                  id="import-adapter-select"
                  required
                  value={adapterId}
                  onChange={(e) => setAdapterId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
                >
                  <option value="SYNTHETIC_TEST_V1">
                    SYNTHETIC_TEST_V1 — Development Test Format Only (v1.0.0)
                  </option>
                  <option value="PATHAO_SETTLEMENT" disabled>
                    Pathao Courier — NOT VALIDATED (Awaiting Real Sample)
                  </option>
                  <option value="STEADFAST_SETTLEMENT" disabled>
                    Steadfast Courier — NOT VALIDATED (Awaiting Real Sample)
                  </option>
                  <option value="REDX_SETTLEMENT" disabled>
                    RedX — NOT VALIDATED (Awaiting Real Sample)
                  </option>
                  <option value="PAPERFLY_SETTLEMENT" disabled>
                    Paperfly — NOT VALIDATED (Awaiting Real Sample)
                  </option>
                </select>
              </div>
            </div>

            {/* Drag-and-Drop CSV Upload Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className={
                dragActive
                  ? "rounded-2xl border-2 border-dashed border-[#1D4ED8] bg-blue-50/60 p-6 text-center transition-colors"
                  : "rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 p-6 text-center transition-colors hover:border-slate-400"
              }
            >
              <input
                ref={fileInputRef}
                id="csv-upload-input"
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  setSelectedFile(file);
                  setError(null);
                  setErrorDetails([]);
                }}
              />
              <p className="text-sm font-semibold text-[#0B1B34]">
                {selectedFile
                  ? selectedFile.name
                  : "Drag & drop a UTF-8 .csv file here"}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {selectedFile
                  ? `${selectedFile.size.toLocaleString()} bytes selected • Processed strictly in memory (not saved to disk)`
                  : "Maximum 5 MiB • Up to 5,000 rows • Comma-delimited UTF-8 CSV only"}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-[#0B1B34] hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                >
                  Browse Files
                </button>
                <button
                  type="submit"
                  disabled={busy || !selectedFile || !syntheticPolicy.allowed}
                  className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1E40AF] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                >
                  {busy ? "Validating & Matching..." : "Run Validation Preview"}
                </button>
                {(selectedFile || preview) && (
                  <button
                    type="button"
                    onClick={handleClear}
                    className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Clear / Reset
                  </button>
                )}
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900"
              >
                <p className="font-semibold">{error}</p>
                {errorDetails.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {errorDetails.map((d, idx) => (
                      <li key={idx}>{d}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </form>
        )}
      </section>

      {/* Preview Results */}
      {preview && (
        <>
          {/* File Metadata & Honest Preview-Only Footer */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
            <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h3 className="text-base font-semibold text-[#0B1B34]">
                  Validation Preview —{" "}
                  <span className="font-mono text-[#1D4ED8]">
                    {preview.sanitizedFilename}
                  </span>
                </h3>
                <p className="mt-1 font-mono text-[11px] text-slate-500 break-all">
                  SHA-256: {preview.fileSha256} • {preview.byteSize.toLocaleString()} bytes •{" "}
                  {preview.adapterId} v{preview.adapterVersion}
                </p>
              </div>
              <span className="inline-flex shrink-0 items-center rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-[#1D4ED8]">
                Preview Only (0 Records Saved)
              </span>
            </div>

            {/* Row Classification Summary Cards */}
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <dt className="text-[11px] font-medium text-slate-500">Total Rows</dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
                  {preview.summary.totalDataRows}
                </dd>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                <dt className="text-[11px] font-medium text-emerald-800">Valid &amp; Matched</dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-emerald-900">
                  {preview.summary.validMatchedCount}
                </dd>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
                <dt className="text-[11px] font-medium text-amber-800">Unmatched</dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-amber-900">
                  {preview.summary.validUnmatchedCount}
                </dd>
              </div>
              <div className="rounded-xl border border-orange-200 bg-orange-50/60 p-3">
                <dt className="text-[11px] font-medium text-orange-800">Duplicates / Conflicts</dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-orange-900">
                  {preview.summary.duplicateInFileCount +
                    preview.summary.duplicateExistingEventCount +
                    preview.summary.conflictingSourceDataCount +
                    preview.summary.ambiguousMatchCount}
                </dd>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3">
                <dt className="text-[11px] font-medium text-rose-800">Invalid Rows</dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-rose-900">
                  {preview.summary.invalidCount}
                </dd>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <dt className="text-[11px] font-medium text-slate-500">Warnings</dt>
                <dd className="mt-1 font-mono text-lg font-semibold text-slate-700">
                  {preview.summary.warningCount}
                </dd>
              </div>
            </dl>

            {/* Monetary Totals Comparison (Courier Reported vs Independent Expected) */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-xs">
                <p className="font-semibold uppercase tracking-wider text-slate-500">
                  Courier-Reported Totals (Uploaded File)
                </p>
                <dl className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <dt className="text-slate-500">Gross COD</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-[#0B1B34]">
                      {formatNullableBdt(preview.courierReportedTotals.grossCodBdt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Net Settlement</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-[#1D4ED8]">
                      {formatNullableBdt(preview.courierReportedTotals.netSettlementBdt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Delivery + Return Fees</dt>
                    <dd className="mt-0.5 font-mono text-slate-700">
                      {formatNullableBdt(preview.courierReportedTotals.deliveryFeeBdt)} /{" "}
                      {formatNullableBdt(preview.courierReportedTotals.returnFeeBdt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Other Fee / Adjustment</dt>
                    <dd className="mt-0.5 font-mono text-slate-700">
                      {formatNullableBdt(preview.courierReportedTotals.otherFeeBdt)} /{" "}
                      {formatNullableBdt(preview.courierReportedTotals.adjustmentBdt)}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-xs">
                <p className="font-semibold uppercase tracking-wider text-slate-500">
                  Independent Merchant Expected Basis
                </p>
                <dl className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <dt className="text-slate-500">
                      Matched Orders COD ({preview.merchantExpectedTotals.matchedOrdersCount})
                    </dt>
                    <dd className="mt-0.5 font-mono font-semibold text-[#0B1B34]">
                      {formatNullableBdt(
                        preview.merchantExpectedTotals.matchedOrdersExpectedCodBdt,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Expected Net Settlement</dt>
                    <dd className="mt-0.5 font-semibold text-slate-500">
                      Unavailable (Fee Schedule Not Configured)
                    </dd>
                  </div>
                </dl>
                <p className="mt-2.5 text-[11px] leading-4 text-slate-600">
                  {preview.merchantExpectedTotals.explanation}
                </p>
              </div>
            </div>

            {/* File-level Issues & Honest Commit Status */}
            {preview.fileIssues.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950">
                <p className="font-semibold">File-Level Notices</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5">
                  {preview.fileIssues.map((fi, i) => (
                    <li key={i}>
                      <span className="font-mono font-semibold">[{fi.code}]</span>{" "}
                      {fi.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-4 text-xs text-slate-700 space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <p className="font-semibold text-[#0B1B34]">
                    {preview.commitBlockedNotice}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {preview.businessEventDedupeNotice}
                  </p>
                  {preview.commitEligible && preview.confirmationExpiresAt && !commitReceipt && (
                    <p className="text-[11px] text-emerald-800">
                      Signed confirmation token ready • Valid until{" "}
                      <span className="font-mono">
                        {new Date(preview.confirmationExpiresAt).toLocaleTimeString()}
                      </span>
                    </p>
                  )}
                </div>
                {!commitReceipt && (
                  <button
                    type="button"
                    disabled={
                      !preview.commitEligible ||
                      !preview.confirmationToken ||
                      !selectedFile ||
                      !syntheticPolicy.allowed ||
                      commitBusy
                    }
                    onClick={() => {
                      setCommitError(null);
                      setCommitErrorCode(null);
                      setCommitModalOpen(true);
                    }}
                    className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#0B1B34] px-5 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    {commitBusy ? "Committing Import..." : "Confirm Import"}
                  </button>
                )}
              </div>

              {commitError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900"
                >
                  <p className="font-semibold">
                    Import Blocked{commitErrorCode ? ` (${commitErrorCode})` : ""}
                  </p>
                  <p className="mt-1">{commitError}</p>
                </div>
              )}

              {commitReceipt && (
                <div
                  role="status"
                  className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-emerald-900">
                      Import Committed Successfully
                      {commitReceipt.idempotentReplay ? " (Idempotent Replay)" : ""}
                    </p>
                    <Link
                      href={`/dashboard/import/history/${commitReceipt.importRecordId}`}
                      className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1E40AF]"
                    >
                      Inspect Imported Source Rows
                    </Link>
                  </div>
                  <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <dt className="text-[11px] text-emerald-800">Import Record ID</dt>
                      <dd className="font-mono text-[11px] break-all">
                        {commitReceipt.importRecordId}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-emerald-800">Saved Rows</dt>
                      <dd className="font-mono font-semibold">{commitReceipt.rowCount}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-emerald-800">Courier Reported Gross COD</dt>
                      <dd className="font-mono font-semibold">
                        {formatNullableBdt(commitReceipt.totalReportedGrossCodBdt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-emerald-800">Courier Reported Net</dt>
                      <dd className="font-mono font-semibold">
                        {formatNullableBdt(commitReceipt.totalReportedNetSettlementBdt)}
                      </dd>
                    </div>
                  </dl>
                  <p className="text-[11px] text-emerald-900">
                    {commitReceipt.sourceEvidenceNotice}
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* Explicit Confirmation Dialog */}
          {commitModalOpen && (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="confirm-import-dialog-title"
              className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1B34]/60 p-4 backdrop-blur-[1px]"
            >
              <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-[#1D4ED8]">
                    Atomic Source Evidence Commit
                  </p>
                  <h3
                    id="confirm-import-dialog-title"
                    className="mt-1 text-lg font-semibold text-[#0B1B34]"
                  >
                    Confirm CSV Source Import
                  </h3>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1">
                  <p className="font-semibold">Development test format only.</p>
                  <p>
                    Imported courier-reported source records are not independently verified
                    settlements or confirmed merchant payments. Existing orders, shipments,
                    settlement batches, and receipts will not be modified.
                  </p>
                </div>

                <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                  <div>
                    <dt className="text-slate-500">File</dt>
                    <dd className="mt-0.5 font-mono font-medium text-[#0B1B34] truncate">
                      {preview.sanitizedFilename}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Courier</dt>
                    <dd className="mt-0.5 font-medium text-[#0B1B34]">
                      {preview.courier.displayName} ({preview.courier.code})
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Eligible Matched Rows</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-[#0B1B34]">
                      {preview.summary.validMatchedCount} / {preview.summary.totalDataRows}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Courier Reported Net</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-[#1D4ED8]">
                      {formatNullableBdt(preview.courierReportedTotals.netSettlementBdt)}
                    </dd>
                  </div>
                </dl>

                <p className="text-[11px] text-slate-500">
                  The original CSV file will be re-uploaded and re-validated atomically on the
                  server using your signed 15-minute preview confirmation token. Committed
                  source evidence is immutable and cannot be deleted.
                </p>

                <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    disabled={commitBusy}
                    onClick={() => setCommitModalOpen(false)}
                    className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={commitBusy}
                    onClick={handleConfirmCommit}
                    className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1E40AF] disabled:opacity-50"
                  >
                    {commitBusy ? "Committing Import..." : "Confirm & Save Source Records"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Searchable & Paginated Preview Table */}
          <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="w-full sm:w-64">
                <label htmlFor="preview-row-search" className="sr-only">
                  Search preview rows
                </label>
                <input
                  id="preview-row-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search consignment, statement, issue..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
                />
              </div>

              <div>
                <label htmlFor="preview-status-filter" className="sr-only">
                  Filter by row classification
                </label>
                <select
                  id="preview-status-filter"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] sm:w-56"
                >
                  <option value="ALL">All Classifications ({preview.rows.length})</option>
                  {(Object.keys(CLASSIFICATION_LABELS) as ImportRowClassification[]).map(
                    (cls) => (
                      <option key={cls} value={cls}>
                        {CLASSIFICATION_LABELS[cls]}
                      </option>
                    ),
                  )}
                </select>
              </div>
            </div>

            {pagedRows.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No preview rows match the current filter.
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto lg:block">
                  <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                    <thead className="bg-slate-50 font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Row</th>
                        <th className="px-4 py-3">Classification</th>
                        <th className="px-4 py-3">Consignment</th>
                        <th className="px-4 py-3">Reported Status</th>
                        <th className="px-4 py-3 text-right">Reported COD</th>
                        <th className="px-4 py-3 text-right">Reported Net</th>
                        <th className="px-4 py-3">Matched Shipment / Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {pagedRows.map((row) => (
                        <tr key={row.rowNumber} className="align-top hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-slate-500">
                            #{row.rowNumber}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${classificationBadgeClass(row.classification)}`}
                            >
                              {CLASSIFICATION_LABELS[row.classification]}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono font-semibold text-[#0B1B34]">
                            {row.consignmentRef ?? "—"}
                            <p className="mt-0.5 text-[10px] font-normal text-slate-500">
                              {row.statementRef ?? "No statement ref"}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <span className="font-medium text-slate-800">
                              {row.reportedStatus ?? "Unknown"}
                            </span>
                            <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                              {row.statusDate ?? "—"}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-slate-700">
                            {formatNullableBdt(row.courierReported.grossCodBdt)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-semibold text-[#0B1B34]">
                            {formatNullableBdt(row.courierReported.netSettlementBdt)}
                          </td>
                          <td className="px-4 py-3 max-w-xs space-y-1 text-[11px]">
                            {row.matchedShipment && (
                              <p className="text-emerald-800">
                                Shipment{" "}
                                <Link
                                  href={`/dashboard/shipments/${row.matchedShipment.id}`}
                                  className="font-mono font-semibold underline"
                                >
                                  {row.matchedShipment.consignmentId}
                                </Link>{" "}
                                (Order COD:{" "}
                                {formatNullableBdt(
                                  row.matchedShipment.orderExpectedCodBdt,
                                )}
                                )
                              </p>
                            )}
                            {row.matchNotes.map((n, i) => (
                              <p key={`m-${i}`} className="text-slate-600">
                                {n}
                              </p>
                            ))}
                            {row.issues.map((iss, i) => (
                              <p
                                key={`i-${i}`}
                                className={
                                  iss.severity === "ERROR"
                                    ? "font-medium text-rose-700"
                                    : "text-amber-800"
                                }
                              >
                                [{iss.severity}] {iss.message}
                              </p>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile & Tablet Cards */}
                <div className="divide-y divide-slate-200 lg:hidden">
                  {pagedRows.map((row) => (
                    <div key={row.rowNumber} className="space-y-2 p-4 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-mono font-semibold text-[#0B1B34]">
                            Row #{row.rowNumber} • {row.consignmentRef ?? "—"}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {row.reportedStatus ?? "Unknown"} • {row.statusDate ?? "—"}
                          </p>
                        </div>
                        <span
                          className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${classificationBadgeClass(row.classification)}`}
                        >
                          {CLASSIFICATION_LABELS[row.classification]}
                        </span>
                      </div>
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span>COD: {formatNullableBdt(row.courierReported.grossCodBdt)}</span>
                        <span className="font-semibold text-[#0B1B34]">
                          Net: {formatNullableBdt(row.courierReported.netSettlementBdt)}
                        </span>
                      </div>
                      {row.issues.map((iss, i) => (
                        <p
                          key={i}
                          className={
                            iss.severity === "ERROR"
                              ? "text-[11px] font-medium text-rose-700"
                              : "text-[11px] text-amber-800"
                          }
                        >
                          [{iss.severity}] {iss.message}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
                    <span>
                      Page {safePage} of {totalPages} ({filteredRows.length} rows)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] disabled:opacity-40"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
