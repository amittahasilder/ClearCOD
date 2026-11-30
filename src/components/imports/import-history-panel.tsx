"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import type { ImportHistoryItemDto } from "@/lib/csv/preview-types";
import type { CourierDto } from "@/server/services/couriers";

interface ImportHistoryPanelProps {
  readonly initialImports: readonly ImportHistoryItemDto[];
  readonly initialPagination: {
    readonly page: number;
    readonly limit: number;
    readonly total: number;
    readonly totalPages: number;
  };
  readonly couriers: readonly CourierDto[];
}

function formatNullableBdt(bdt: string | null): string {
  if (bdt === null) return "—";
  const isNeg = bdt.startsWith("-");
  const unsigned = isNeg ? bdt.slice(1) : bdt;
  const [whole, frac = "00"] = unsigned.split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const suffix = frac === "00" ? "" : `.${frac}`;
  return isNeg ? `-BDT ${formatted}${suffix}` : `BDT ${formatted}${suffix}`;
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case "PROCESSED":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "PENDING":
      return "border-blue-200 bg-blue-50 text-[#1D4ED8]";
    case "FAILED":
      return "border-rose-200 bg-rose-50 text-rose-800";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

export function ImportHistoryPanel({
  initialImports,
  initialPagination,
  couriers,
}: ImportHistoryPanelProps) {
  const [imports, setImports] =
    useState<readonly ImportHistoryItemDto[]>(initialImports);
  const [pagination, setPagination] = useState(initialPagination);
  const [search, setSearch] = useState("");
  const [courierId, setCourierId] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function fetchPage(targetPage: number, overrides?: {
    readonly search?: string;
    readonly courierId?: string;
    readonly dateFrom?: string;
    readonly dateTo?: string;
  }) {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(targetPage));
      qs.set("limit", String(pagination.limit));
      const s = (overrides?.search ?? search).trim();
      const c = overrides?.courierId ?? courierId;
      const df = overrides?.dateFrom ?? dateFrom;
      const dt = overrides?.dateTo ?? dateTo;
      if (s) qs.set("search", s);
      if (c) qs.set("courierId", c);
      if (df) qs.set("dateFrom", df);
      if (dt) qs.set("dateTo", dt);

      const res = await fetch(`/api/imports?${qs.toString()}`, {
        method: "GET",
        credentials: "same-origin",
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          imports?: readonly ImportHistoryItemDto[];
          pagination?: typeof initialPagination;
        };
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.imports) {
        setError(payload?.error?.message || "Unable to load import history.");
        return;
      }

      setImports(payload.data.imports);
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
    void fetchPage(1);
  }

  function handleResetFilters() {
    setSearch("");
    setCourierId("");
    setDateFrom("");
    setDateTo("");
    void fetchPage(1, { search: "", courierId: "", dateFrom: "", dateTo: "" });
  }

  return (
    <div className="space-y-6">
      {/* Mandatory Source Evidence Notice */}
      <div
        role="region"
        aria-label="Development format and source evidence notice"
        className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-xs text-amber-950 shadow-xs"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <p className="font-semibold uppercase tracking-wider text-amber-900">
              Development Test Format Only — Durable Import History
            </p>
            <p className="leading-5 text-amber-900">
              <span className="font-semibold">
                Development test format only.
              </span>{" "}
              <span className="font-semibold">
                Imported courier-reported source records are not independently verified settlements or confirmed merchant payments.
              </span>{" "}
              Committed import records and normalized source rows are immutable audit evidence.
            </p>
          </div>
          <Link
            href="/dashboard/import"
            className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1E40AF]"
          >
            + New CSV Import Preview
          </Link>
        </div>
      </div>

      {/* Filters Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Source Evidence Archive
            </p>
            <h2 className="mt-0.5 text-xl font-semibold text-[#0B1B34]">
              CSV Import History
            </h2>
          </div>
          <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 font-mono text-xs text-slate-700">
            {pagination.total} total record{pagination.total === 1 ? "" : "s"}
          </span>
        </div>

        <form
          onSubmit={handleFilterSubmit}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
        >
          <div>
            <label
              htmlFor="history-search"
              className="block text-[11px] font-medium text-slate-600"
            >
              Search Filename / SHA-256
            </label>
            <input
              id="history-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="filename or hash prefix..."
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="history-courier"
              className="block text-[11px] font-medium text-slate-600"
            >
              Courier Profile
            </label>
            <select
              id="history-courier"
              value={courierId}
              onChange={(e) => setCourierId(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            >
              <option value="">All Couriers</option>
              {couriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName} ({c.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="history-date-from"
              className="block text-[11px] font-medium text-slate-600"
            >
              From Date
            </label>
            <input
              id="history-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="history-date-to"
              className="block text-[11px] font-medium text-slate-600"
            >
              To Date
            </label>
            <input
              id="history-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div className="flex items-end gap-2">
            <button
              type="submit"
              disabled={loading}
              className="inline-flex flex-1 items-center justify-center rounded-lg bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? "Loading..." : "Apply"}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={handleResetFilters}
              className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Reset
            </button>
          </div>
        </form>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900"
          >
            {error}
          </div>
        )}
      </section>

      {/* Results Table / Empty State */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        {imports.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-semibold text-[#0B1B34]">
              No committed CSV imports found
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Upload and validate a synthetic settlement CSV preview, then confirm import to record durable source evidence here.
            </p>
            <Link
              href="/dashboard/import"
              className="mt-4 inline-flex items-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF]"
            >
              Go to Import Preview
            </Link>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">File &amp; SHA-256</th>
                    <th className="px-4 py-3">Courier &amp; Adapter</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Rows</th>
                    <th className="px-4 py-3 text-right">Reported Gross COD</th>
                    <th className="px-4 py-3 text-right">Reported Net</th>
                    <th className="px-4 py-3">Imported At</th>
                    <th className="px-4 py-3 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {imports.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <p className="font-mono font-medium text-[#0B1B34]">
                          {item.sanitizedFilename}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {item.fileSha256.slice(0, 16)}…
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#0B1B34]">
                          {item.courier
                            ? `${item.courier.displayName} (${item.courier.code})`
                            : "—"}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {item.adapterId ?? "LEGACY"}{" "}
                          {item.adapterVersion ? `v${item.adapterVersion}` : ""}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeClass(item.status)}`}
                        >
                          {item.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-medium text-[#0B1B34]">
                        {item.rowCount}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-700">
                        {formatNullableBdt(item.totalReportedGrossCodBdt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-[#1D4ED8]">
                        {formatNullableBdt(item.totalReportedNetSettlementBdt)}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                        {new Date(item.processedAt ?? item.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/dashboard/import/history/${item.id}`}
                          className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B1B34] hover:bg-slate-50"
                        >
                          Inspect
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="divide-y divide-slate-200 md:hidden">
              {imports.map((item) => (
                <div key={item.id} className="p-4 text-xs space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-mono font-semibold text-[#0B1B34]">
                        {item.sanitizedFilename}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {item.courier?.displayName ?? "—"} • {item.rowCount} rows
                      </p>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(item.status)}`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">Reported Net:</span>
                    <span className="font-mono font-semibold text-[#1D4ED8]">
                      {formatNullableBdt(item.totalReportedNetSettlementBdt)}
                    </span>
                  </div>
                  <div className="pt-1">
                    <Link
                      href={`/dashboard/import/history/${item.id}`}
                      className="inline-flex w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B1B34]"
                    >
                      Inspect Source Rows
                    </Link>
                  </div>
                </div>
              ))}
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
              <span>
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loading || pagination.page <= 1}
                  onClick={() => void fetchPage(pagination.page - 1)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={loading || pagination.page >= pagination.totalPages}
                  onClick={() => void fetchPage(pagination.page + 1)}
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
