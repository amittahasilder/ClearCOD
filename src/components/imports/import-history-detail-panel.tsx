"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import type {
  ImportHistoryItemDto,
  ImportSourceRowDto,
} from "@/lib/csv/preview-types";

interface ImportHistoryDetailPanelProps {
  readonly importRecord: ImportHistoryItemDto;
  readonly initialRows: readonly ImportSourceRowDto[];
  readonly initialPagination: {
    readonly page: number;
    readonly limit: number;
    readonly total: number;
    readonly totalPages: number;
  };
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

export function ImportHistoryDetailPanel({
  importRecord,
  initialRows,
  initialPagination,
}: ImportHistoryDetailPanelProps) {
  const [rows, setRows] = useState<readonly ImportSourceRowDto[]>(initialRows);
  const [pagination, setPagination] = useState(initialPagination);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function fetchRows(targetPage: number, overrides?: {
    readonly search?: string;
    readonly status?: string;
  }) {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(targetPage));
      qs.set("limit", String(pagination.limit));
      const s = (overrides?.search ?? search).trim();
      const st = overrides?.status ?? status;
      if (s) qs.set("search", s);
      if (st && st !== "ALL") qs.set("status", st);

      const res = await fetch(
        `/api/imports/${importRecord.id}/rows?${qs.toString()}`,
        {
          method: "GET",
          credentials: "same-origin",
        },
      );
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          rows?: readonly ImportSourceRowDto[];
          pagination?: typeof initialPagination;
        };
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.rows) {
        setError(payload?.error?.message || "Unable to load imported rows.");
        return;
      }

      setRows(payload.data.rows);
      if (payload.data.pagination) {
        setPagination(payload.data.pagination);
      }
    } catch {
      setError("Unable to reach the server right now.");
    } finally {
      setLoading(false);
    }
  }

  function handleFilterSubmit(e: FormEvent) {
    e.preventDefault();
    void fetchRows(1);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/dashboard/import/history"
          className="inline-flex items-center text-xs font-semibold text-[#1D4ED8] hover:underline"
        >
          ← Back to Import History
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/dashboard/reconciliation?importId=${importRecord.id}`}
            className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1E40AF]"
          >
            Preview Reconciliation
          </Link>
          <Link
            href="/dashboard/import"
            className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-[#0B1B34] hover:bg-slate-50"
          >
            + New CSV Import
          </Link>
        </div>
      </div>

      {/* Mandatory Source Evidence Banner */}
      <div
        role="region"
        aria-label="Development format and source evidence notice"
        className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 shadow-xs"
      >
        <p className="font-semibold uppercase tracking-wider text-amber-900">
          Development test format only.
        </p>
        <p className="mt-1 leading-5 text-amber-900">
          Imported courier-reported source records are not independently verified
          settlements or confirmed merchant payments. Values below reflect
          immutable normalized courier evidence only.
        </p>
      </div>

      {/* Non-Sensitive Import Metadata Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Committed Source Record
            </p>
            <h2 className="mt-1 truncate font-mono text-lg font-semibold text-[#0B1B34]">
              {importRecord.sanitizedFilename}
            </h2>
            <p className="mt-1 font-mono text-[11px] text-slate-500 break-all">
              Import ID: {importRecord.id} • File SHA-256: {importRecord.fileSha256}
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
            {importRecord.status}
          </span>
        </div>

        <dl className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-[11px] text-slate-500">Courier &amp; Adapter</dt>
            <dd className="mt-1 font-medium text-[#0B1B34]">
              {importRecord.courier
                ? `${importRecord.courier.displayName} (${importRecord.courier.code})`
                : "—"}
            </dd>
            <dd className="mt-0.5 font-mono text-[11px] text-slate-500">
              {importRecord.adapterId ?? "LEGACY"}{" "}
              {importRecord.adapterVersion ? `v${importRecord.adapterVersion}` : ""}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-[11px] text-slate-500">Saved Source Rows</dt>
            <dd className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
              {importRecord.rowCount}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-[11px] text-slate-500">Courier Reported Gross COD</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-[#0B1B34]">
              {formatNullableBdt(importRecord.totalReportedGrossCodBdt)}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <dt className="text-[11px] text-slate-500">Courier Reported Net</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-[#1D4ED8]">
              {formatNullableBdt(importRecord.totalReportedNetSettlementBdt)}
            </dd>
          </div>
        </dl>
      </section>

      {/* Normalized Source Rows Table */}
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
              placeholder="Search consignment or statement ref..."
              aria-label="Search imported rows"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none sm:w-64"
            />
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              aria-label="Filter by reported status"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            >
              <option value="ALL">All Statuses</option>
              <option value="DELIVERED">DELIVERED</option>
              <option value="PARTIAL_DELIVERED">PARTIAL_DELIVERED</option>
              <option value="RETURNED">RETURNED</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="DISPATCHED">DISPATCHED</option>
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

        {error && (
          <div
            role="alert"
            className="m-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900"
          >
            {error}
          </div>
        )}

        {rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No imported source rows match your current filter.
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Row #</th>
                    <th className="px-3 py-2.5">Consignment &amp; Statement</th>
                    <th className="px-3 py-2.5">Reported Status</th>
                    <th className="px-3 py-2.5 text-right">Gross COD</th>
                    <th className="px-3 py-2.5 text-right">Deliv / Ret / Other</th>
                    <th className="px-3 py-2.5 text-right">Adjustment</th>
                    <th className="px-3 py-2.5 text-right">Reported Net</th>
                    <th className="px-3 py-2.5">Matched Shipment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {rows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5 font-mono text-slate-500">
                        {r.sourceRowNumber}
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="font-mono font-semibold text-[#0B1B34]">
                          {r.consignmentRef}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {r.statementRef} • {r.settlementDate}
                        </p>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#0B1B34]">
                          {r.reportedStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-[#0B1B34]">
                        {formatNullableBdt(r.courierReported.grossCodBdt)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-[11px] text-slate-600">
                        {formatNullableBdt(r.courierReported.deliveryFeeBdt)} /{" "}
                        {formatNullableBdt(r.courierReported.returnFeeBdt)} /{" "}
                        {formatNullableBdt(r.courierReported.otherFeeBdt)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                        {formatNullableBdt(r.courierReported.adjustmentBdt)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-[#1D4ED8]">
                        {formatNullableBdt(r.courierReported.netSettlementBdt)}
                      </td>
                      <td className="px-3 py-2.5">
                        <Link
                          href={`/dashboard/shipments/${r.matchedShipmentId}`}
                          className="font-mono text-[11px] font-medium text-[#1D4ED8] hover:underline"
                        >
                          {r.matchedShipmentId.slice(0, 8)}…
                        </Link>
                        {r.matchedOrderExpectedCodBdt && (
                          <p className="font-mono text-[10px] text-slate-500">
                            Order COD: {formatNullableBdt(r.matchedOrderExpectedCodBdt)}
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="divide-y divide-slate-200 md:hidden">
              {rows.map((r) => (
                <div key={r.id} className="p-4 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-[#0B1B34]">
                      #{r.sourceRowNumber} • {r.consignmentRef}
                    </span>
                    <span className="font-mono text-[10px] font-semibold text-slate-700">
                      {r.reportedStatus}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-slate-500">
                    {r.statementRef} • Settled {r.settlementDate}
                  </p>
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-slate-500">Reported Net:</span>
                    <span className="font-mono font-semibold text-[#1D4ED8]">
                      {formatNullableBdt(r.courierReported.netSettlementBdt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
              <span>
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loading || pagination.page <= 1}
                  onClick={() => void fetchRows(pagination.page - 1)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={loading || pagination.page >= pagination.totalPages}
                  onClick={() => void fetchRows(pagination.page + 1)}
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
