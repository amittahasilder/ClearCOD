"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import {
  ORDER_STATUS_LABELS,
  type OrderStatus,
} from "@/lib/orders/validation";
import type { PaginationMeta } from "@/server/api/validation";
import type {
  OrderListItemDto,
  OrderSummaryCounts,
} from "@/server/services/orders";

interface OrdersListPanelProps {
  readonly initialItems: readonly OrderListItemDto[];
  readonly initialPagination: PaginationMeta;
  readonly initialSummary: OrderSummaryCounts;
  readonly canWriteOrders: boolean;
}

function formatBdtDisplay(decimalBdt: string): string {
  const isNegative = decimalBdt.startsWith("-");
  const unsigned = isNegative ? decimalBdt.slice(1) : decimalBdt;
  const [wholeRaw, fracRaw = "00"] = unsigned.split(".");
  const wholeFormatted = wholeRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const suffix = fracRaw === "00" ? "" : `.${fracRaw}`;
  return isNegative
    ? `-BDT ${wholeFormatted}${suffix}`
    : `BDT ${wholeFormatted}${suffix}`;
}

function statusBadgeClass(status: OrderStatus): string {
  if (status === "FULFILLED") {
    return "border-emerald-200 bg-emerald-50 text-emerald-800";
  }
  if (status === "CANCELLED") {
    return "border-slate-300 bg-slate-100 text-slate-600";
  }
  return "border-blue-200 bg-blue-50 text-[#1D4ED8]";
}

export function OrdersListPanel({
  initialItems,
  initialPagination,
  initialSummary,
  canWriteOrders,
}: OrdersListPanelProps) {
  const [items, setItems] = useState<readonly OrderListItemDto[]>(initialItems);
  const [pagination, setPagination] = useState<PaginationMeta>(initialPagination);
  const [summary, setSummary] = useState<OrderSummaryCounts>(initialSummary);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | OrderStatus>("");
  const [sortBy, setSortBy] = useState<"orderDate" | "createdAt" | "expectedCodPoisha">("orderDate");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function fetchOrders(next: {
    page?: number;
    search?: string;
    status?: "" | OrderStatus;
    sortBy?: "orderDate" | "createdAt" | "expectedCodPoisha";
  }) {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    params.set("page", String(next.page ?? 1));
    params.set("limit", String(pagination.limit || 20));
    params.set("sortBy", next.sortBy ?? sortBy);
    params.set("sortDir", "desc");
    const q = (next.search ?? search).trim();
    if (q) params.set("search", q);
    const st = next.status ?? statusFilter;
    if (st) params.set("status", st);

    try {
      const res = await fetch(`/api/orders?${params.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          items?: OrderListItemDto[];
          summary?: OrderSummaryCounts;
        };
        meta?: { pagination?: PaginationMeta };
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.items || !payload.meta?.pagination) {
        setError(payload?.error?.message || "Unable to load orders right now.");
        return;
      }

      setItems(payload.data.items);
      setPagination(payload.meta.pagination);
      if (payload.data.summary) {
        setSummary(payload.data.summary);
      }
    } catch {
      setError("Unable to reach the orders service right now.");
    } finally {
      setLoading(false);
    }
  }

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void fetchOrders({ page: 1, search, status: statusFilter, sortBy });
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
            Orders Ledger
          </p>
          <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl">
            Merchant COD Orders
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Track expected customer Cash-on-Delivery values before courier
            dispatch and settlement reconciliation.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {canWriteOrders ? (
            <Link
              href="/dashboard/orders/new"
              className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              + New Order
            </Link>
          ) : (
            <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
              Read-Only Access
            </span>
          )}
        </div>
      </div>

      {/* Real Authorized Order Summary Cards */}
      <section
        aria-label="Order status summary"
        className="grid grid-cols-2 gap-4 lg:grid-cols-4"
      >
        {[
          { label: "Total Orders", value: summary.totalCount, accent: "text-[#0B1B34]" },
          { label: "Open", value: summary.openCount, accent: "text-[#1D4ED8]" },
          { label: "Fulfilled", value: summary.fulfilledCount, accent: "text-emerald-700" },
          { label: "Cancelled", value: summary.cancelledCount, accent: "text-slate-500" },
        ].map((card) => (
          <div
            key={card.label}
            className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5"
          >
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              {card.label}
            </p>
            <p className={`mt-2 font-mono text-2xl font-semibold ${card.accent}`}>
              {card.value.toLocaleString("en-US")}
            </p>
          </div>
        ))}
      </section>

      {/* Search, Filter & Sort Controls */}
      <section
        aria-label="Filter and search orders"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <form
          onSubmit={handleSearchSubmit}
          className="flex flex-col gap-3 md:flex-row md:items-end"
        >
          <div className="flex-1">
            <label
              htmlFor="orders-search-input"
              className="block text-xs font-medium text-slate-700"
            >
              Search Order Reference or Customer
            </label>
            <input
              id="orders-search-input"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="e.g. ORD-2026-1001"
              maxLength={100}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
            />
          </div>

          <div className="w-full md:w-44">
            <label
              htmlFor="orders-status-filter"
              className="block text-xs font-medium text-slate-700"
            >
              Status
            </label>
            <select
              id="orders-status-filter"
              value={statusFilter}
              onChange={(e) => {
                const nextStatus = e.target.value as "" | OrderStatus;
                setStatusFilter(nextStatus);
                void fetchOrders({ page: 1, status: nextStatus });
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
            >
              <option value="">All Statuses</option>
              <option value="OPEN">Open</option>
              <option value="FULFILLED">Fulfilled</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          <div className="w-full md:w-48">
            <label
              htmlFor="orders-sort-select"
              className="block text-xs font-medium text-slate-700"
            >
              Sort By
            </label>
            <select
              id="orders-sort-select"
              value={sortBy}
              onChange={(e) => {
                const nextSort = e.target.value as
                  | "orderDate"
                  | "createdAt"
                  | "expectedCodPoisha";
                setSortBy(nextSort);
                void fetchOrders({ page: 1, sortBy: nextSort });
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
            >
              <option value="orderDate">Order Date (Newest)</option>
              <option value="createdAt">Created Time (Newest)</option>
              <option value="expectedCodPoisha">Expected COD (Highest)</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center rounded-lg bg-[#0B1B34] px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:opacity-60"
          >
            {loading ? "Loading…" : "Apply"}
          </button>
        </form>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
          >
            {error}
          </div>
        )}

        {/* Empty State */}
        {items.length === 0 ? (
          <div className="mt-6 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-12 text-center">
            <p className="text-sm font-semibold text-[#0B1B34]">
              {summary.totalCount === 0
                ? "No orders recorded in this workspace yet"
                : "No orders match your current search or filter"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {summary.totalCount === 0
                ? "Create your first merchant COD order to begin tracking expected collections."
                : "Try clearing your search term or selecting All Statuses."}
            </p>
            {summary.totalCount === 0 && canWriteOrders && (
              <Link
                href="/dashboard/orders/new"
                className="mt-4 inline-flex items-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF]"
              >
                Create First Order →
              </Link>
            )}
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="mt-5 hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Order Reference</th>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3 text-right">Expected COD</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Shipments</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {items.map((order) => (
                    <tr key={order.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3.5 font-mono text-xs font-semibold text-[#0B1B34]">
                        <Link
                          href={`/dashboard/orders/${order.id}`}
                          className="text-[#1D4ED8] hover:underline"
                        >
                          {order.externalOrderRef}
                        </Link>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-600">
                        {order.orderDate}
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-700">
                        {order.customerName ? (
                          <div>
                            <p className="font-medium text-[#0B1B34]">
                              {order.customerName}
                            </p>
                            {order.customerPhone && (
                              <p className="font-mono text-[11px] text-slate-500">
                                {order.customerPhone}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs font-semibold text-[#0B1B34]">
                        {formatBdtDisplay(order.expectedCodBdt)}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusBadgeClass(order.orderStatus)}`}
                        >
                          {ORDER_STATUS_LABELS[order.orderStatus]}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-600">
                        {order.linkedShipmentsCount}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <Link
                          href={`/dashboard/orders/${order.id}`}
                          className="text-xs font-medium text-[#1D4ED8] hover:underline"
                        >
                          View →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card Layout */}
            <div className="mt-5 space-y-3 md:hidden">
              {items.map((order) => (
                <Link
                  key={order.id}
                  href={`/dashboard/orders/${order.id}`}
                  className="block rounded-xl border border-slate-200 bg-white p-4 shadow-2xs transition-colors hover:border-blue-300"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-sm font-semibold text-[#1D4ED8]">
                        {order.externalOrderRef}
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-slate-500">
                        {order.orderDate}
                      </p>
                    </div>
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusBadgeClass(order.orderStatus)}`}
                    >
                      {ORDER_STATUS_LABELS[order.orderStatus]}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs">
                    <span className="text-slate-600">
                      {order.customerName ?? "No customer name"}
                    </span>
                    <span className="font-mono font-semibold text-[#0B1B34]">
                      {formatBdtDisplay(order.expectedCodBdt)}
                    </span>
                  </div>
                </Link>
              ))}
            </div>

            {/* Pagination */}
            <div className="mt-5 flex flex-col items-center justify-between gap-3 border-t border-slate-200 pt-4 text-xs text-slate-600 sm:flex-row">
              <p>
                Page{" "}
                <span className="font-semibold text-[#0B1B34]">
                  {pagination.page}
                </span>{" "}
                of{" "}
                <span className="font-semibold text-[#0B1B34]">
                  {Math.max(1, pagination.totalPages)}
                </span>{" "}
                ({pagination.total.toLocaleString("en-US")} matching orders)
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!pagination.hasPreviousPage || loading}
                  onClick={() =>
                    void fetchOrders({ page: Math.max(1, pagination.page - 1) })
                  }
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  ← Previous
                </button>
                <button
                  type="button"
                  disabled={!pagination.hasNextPage || loading}
                  onClick={() => void fetchOrders({ page: pagination.page + 1 })}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Next →
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
