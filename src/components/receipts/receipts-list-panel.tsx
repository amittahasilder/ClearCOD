"use client";

import Link from "next/link";
import { useState } from "react";

import type { PaginationMeta } from "@/server/api/validation";
import type { ReceiptRecordDto } from "@/server/services/business-reads";
import type { ReceiptProvenanceBucketSummary } from "@/server/services/receipts";

interface ReceiptsListPanelProps {
  readonly initialItems: readonly ReceiptRecordDto[];
  readonly initialPagination: PaginationMeta;
  readonly syntheticSummary: ReceiptProvenanceBucketSummary;
  readonly legacySummary: ReceiptProvenanceBucketSummary;
  readonly couriers: ReadonlyArray<{
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
  }>;
  readonly canCreateReceipt: boolean;
  readonly syntheticPolicy: {
    readonly allowed: boolean;
    readonly message: string;
  };
  readonly syntheticNotice: string;
}

function formatBdt(val: string | null): string {
  if (val === null) return "—";
  const neg = val.startsWith("-");
  const clean = neg ? val.slice(1) : val;
  return `${neg ? "-" : ""}৳${clean}`;
}

function channelLabel(ch: string): string {
  switch (ch) {
    case "BANK_TRANSFER":
      return "Bank Transfer";
    case "MFS":
      return "MFS (bKash/Nagad)";
    case "CASH":
      return "Cash";
    default:
      return "Other";
  }
}

export function ReceiptsListPanel({
  initialItems,
  initialPagination,
  syntheticSummary,
  legacySummary,
  couriers,
  canCreateReceipt,
  syntheticPolicy,
  syntheticNotice,
}: ReceiptsListPanelProps) {
  const [items, setItems] = useState<readonly ReceiptRecordDto[]>(initialItems);
  const [pagination, setPagination] = useState<PaginationMeta>(initialPagination);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [courierId, setCourierId] = useState("");
  const [paymentChannel, setPaymentChannel] = useState("");
  const [provenanceClass, setProvenanceClass] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortBy, setSortBy] = useState("receivedDate");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  async function fetchReceipts(targetPage: number) {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(targetPage));
      qs.set("limit", String(pagination.limit || 20));
      qs.set("sortBy", sortBy);
      qs.set("sortDir", sortDir);
      if (search.trim()) qs.set("search", search.trim());
      if (courierId) qs.set("courierId", courierId);
      if (paymentChannel) qs.set("paymentChannel", paymentChannel);
      if (provenanceClass) qs.set("provenanceClass", provenanceClass);
      if (dateFrom) qs.set("dateFrom", dateFrom);
      if (dateTo) qs.set("dateTo", dateTo);

      const res = await fetch(`/api/receipts?${qs.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { items?: ReceiptRecordDto[] };
        meta?: { pagination?: PaginationMeta };
        error?: { message?: string };
      } | null;

      if (!res.ok || !json?.ok) {
        setLoadError(json?.error?.message ?? "Failed to load receipts.");
        return;
      }

      setItems(json.data?.items ?? []);
      if (json.meta?.pagination) {
        setPagination(json.meta.pagination);
      }
    } catch {
      setLoadError("Network error while loading receipts.");
    } finally {
      setLoading(false);
    }
  }

  function handleReset() {
    setSearch("");
    setCourierId("");
    setPaymentChannel("");
    setProvenanceClass("");
    setDateFrom("");
    setDateTo("");
    setSortBy("receivedDate");
    setSortDir("desc");
    setTimeout(() => {
      void fetchReceipts(1);
    }, 0);
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#1D4ED8]">
            Merchant Receipt Management
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#0B1B34]">
            Receipts
          </h1>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            Merchant-attested COD payout receipts with exact BIGINT poisha
            precision, immutable audit trail, and strict synthetic isolation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canCreateReceipt && syntheticPolicy.allowed ? (
            <Link
              href="/dashboard/receipts/new"
              className="inline-flex items-center rounded-lg bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#162d54]"
            >
              + Record Synthetic Receipt
            </Link>
          ) : null}
        </div>
      </div>

      {/* Prominent Synthetic Test & Non-Bank-Proof Notice */}
      <div
        role="note"
        className="rounded-2xl border border-amber-300 bg-amber-50/90 px-4 py-3 text-xs leading-5 text-amber-950"
      >
        <p className="font-semibold">
          Synthetic Test Receipt Isolation & Attested Record Notice (Step 10B)
        </p>
        <p className="mt-1 text-amber-900">{syntheticNotice}</p>
      </div>

      {!canCreateReceipt ? (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
          Read-only access: your role can view receipt records and audit logs
          but cannot record new receipts.
        </div>
      ) : !syntheticPolicy.allowed ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          {syntheticPolicy.message}
        </div>
      ) : null}

      {/* Segregated Synthetic vs Legacy Summary Cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-blue-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#1D4ED8]">
                Synthetic Test Receipts (Isolated)
              </span>
              <p className="mt-1 text-[11px] text-slate-500">
                Excluded from dashboard financial totals and settlement
                allocations
              </p>
            </div>
            <span className="text-xs font-semibold text-[#0B1B34]">
              {syntheticSummary.receiptCount} receipt
              {syntheticSummary.receiptCount === 1 ? "" : "s"}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Recorded</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#0B1B34]">
                {formatBdt(syntheticSummary.recordedAmountBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Allocated</p>
              <p className="mt-1 font-mono text-sm font-semibold text-slate-600">
                {formatBdt(syntheticSummary.allocatedBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-amber-50/70 p-3">
              <p className="text-[11px] text-amber-900">Unallocated</p>
              <p className="mt-1 font-mono text-sm font-semibold text-amber-950">
                {formatBdt(syntheticSummary.unallocatedBdt)}
              </p>
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Legacy Unclassified Receipts
              </span>
              <p className="mt-1 text-[11px] text-slate-500">
                Historical records kept separate — not relabeled as verified
                bank deposits
              </p>
            </div>
            <span className="text-xs font-semibold text-[#0B1B34]">
              {legacySummary.receiptCount} receipt
              {legacySummary.receiptCount === 1 ? "" : "s"}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Recorded</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#0B1B34]">
                {formatBdt(legacySummary.recordedAmountBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Allocated</p>
              <p className="mt-1 font-mono text-sm font-semibold text-emerald-700">
                {formatBdt(legacySummary.allocatedBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Unallocated</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#1D4ED8]">
                {formatBdt(legacySummary.unallocatedBdt)}
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* Filters */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchReceipts(1);
          }}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6"
        >
          <div className="lg:col-span-2">
            <label
              htmlFor="receipt-search"
              className="block text-[11px] font-medium text-slate-600"
            >
              Reference / Trx Ref Search
            </label>
            <input
              id="receipt-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search receipt ref or transaction ref..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="receipt-courier"
              className="block text-[11px] font-medium text-slate-600"
            >
              Courier
            </label>
            <select
              id="receipt-courier"
              value={courierId}
              onChange={(e) => setCourierId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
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
              htmlFor="receipt-channel"
              className="block text-[11px] font-medium text-slate-600"
            >
              Payment Method
            </label>
            <select
              id="receipt-channel"
              value={paymentChannel}
              onChange={(e) => setPaymentChannel(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="">All Methods</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="MFS">MFS</option>
              <option value="CASH">Cash</option>
              <option value="OTHER">Other</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="receipt-date-from"
              className="block text-[11px] font-medium text-slate-600"
            >
              Date From
            </label>
            <input
              id="receipt-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-[#0B1B34]"
            />
          </div>

          <div>
            <label
              htmlFor="receipt-date-to"
              className="block text-[11px] font-medium text-slate-600"
            >
              Date To
            </label>
            <input
              id="receipt-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-[#0B1B34]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-6">
            <select
              aria-label="Provenance filter"
              value={provenanceClass}
              onChange={(e) => setProvenanceClass(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="">All Provenance</option>
              <option value="SYNTHETIC_TEST">Synthetic Test</option>
              <option value="LEGACY_UNCLASSIFIED">Legacy Unclassified</option>
            </select>

            <select
              aria-label="Sort field"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="receivedDate">Sort: Receipt Date</option>
              <option value="createdAt">Sort: Recorded At</option>
              <option value="amountPoisha">Sort: Amount</option>
              <option value="reference">Sort: Reference</option>
            </select>

            <select
              aria-label="Sort direction"
              value={sortDir}
              onChange={(e) => setSortDir(e.target.value as "asc" | "desc")}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="desc">Newest / Highest First</option>
              <option value="asc">Oldest / Lowest First</option>
            </select>

            <button
              type="submit"
              disabled={loading}
              className="rounded-lg bg-[#1D4ED8] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-700 disabled:opacity-50"
            >
              {loading ? "Loading..." : "Apply Filters"}
            </button>
            <button
              type="button"
              onClick={handleReset}
              disabled={loading}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Reset
            </button>
          </div>
        </form>
      </section>

      {loadError ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800"
        >
          {loadError}
        </div>
      ) : null}

      {/* Table / Mobile Cards / Empty State */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        {loading && items.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Loading receipts...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-semibold text-[#0B1B34]">
              No receipts found
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Adjust your filters or record a new synthetic test receipt.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Reference</th>
                    <th className="px-4 py-3">Courier</th>
                    <th className="px-4 py-3">Provenance</th>
                    <th className="px-4 py-3">Method</th>
                    <th className="px-4 py-3">Receipt Date</th>
                    <th className="px-4 py-3 text-right">Recorded</th>
                    <th className="px-4 py-3 text-right">Allocated</th>
                    <th className="px-4 py-3 text-right">Unallocated</th>
                    <th className="px-4 py-3 text-right">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {items.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 font-medium text-[#0B1B34]">
                        <div>{r.reference}</div>
                        {r.transactionRef ? (
                          <div className="font-mono text-[10px] text-slate-400">
                            Trx: {r.transactionRef}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>{r.courierDisplayName}</div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {r.courierCode}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {r.isSyntheticTest ? (
                          <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                            Synthetic Test
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                            Legacy Unclassified
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {channelLabel(r.paymentChannel)}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">
                        {r.receivedDate}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-[#0B1B34]">
                        {formatBdt(r.amountBdt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-emerald-700">
                        {formatBdt(r.allocatedBdt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-[#1D4ED8]">
                        {formatBdt(r.remainingBdt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/dashboard/receipts/${r.id}`}
                          className="font-semibold text-[#1D4ED8] hover:underline"
                        >
                          View →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="divide-y divide-slate-100 md:hidden">
              {items.map((r) => (
                <div key={r.id} className="space-y-2.5 p-4 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-[#0B1B34]">
                        {r.reference}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {r.courierDisplayName} · {channelLabel(r.paymentChannel)}{" "}
                        · {r.receivedDate}
                      </p>
                    </div>
                    {r.isSyntheticTest ? (
                      <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                        Synthetic
                      </span>
                    ) : (
                      <span className="inline-flex rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                        Legacy
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 font-mono text-[11px]">
                    <div>
                      <span className="block font-sans text-[10px] text-slate-500">
                        Recorded
                      </span>
                      {formatBdt(r.amountBdt)}
                    </div>
                    <div>
                      <span className="block font-sans text-[10px] text-slate-500">
                        Allocated
                      </span>
                      {formatBdt(r.allocatedBdt)}
                    </div>
                    <div>
                      <span className="block font-sans text-[10px] text-slate-500">
                        Unallocated
                      </span>
                      {formatBdt(r.remainingBdt)}
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <Link
                      href={`/dashboard/receipts/${r.id}`}
                      className="font-semibold text-[#1D4ED8] hover:underline"
                    >
                      View Details →
                    </Link>
                  </div>
                </div>
              ))}
            </div>

            {/* Pagination */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
              <span>
                Page {pagination.page} of {Math.max(1, pagination.totalPages)} ·{" "}
                {pagination.total} total receipt
                {pagination.total === 1 ? "" : "s"}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!pagination.hasPreviousPage || loading}
                  onClick={() => void fetchReceipts(pagination.page - 1)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!pagination.hasNextPage || loading}
                  onClick={() => void fetchReceipts(pagination.page + 1)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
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
