"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import {
  SHIPMENT_STATUS_LABELS,
  SHIPMENT_STATUSES,
  type ShipmentStatus,
} from "@/lib/logistics/validation";
import type { CourierDto } from "@/server/services/couriers";
import type {
  ShipmentListItemDto,
  ShipmentSummaryCounts,
} from "@/server/services/shipments";
import type { PaginationMeta } from "@/server/api/validation";

interface ShipmentsListPanelProps {
  readonly canWriteShipments: boolean;
  readonly couriers: readonly CourierDto[];
}

function formatBdt(decimalBdt: string | null): string {
  if (!decimalBdt) return "—";
  const isNeg = decimalBdt.startsWith("-");
  const unsigned = isNeg ? decimalBdt.slice(1) : decimalBdt;
  const [whole, frac = "00"] = unsigned.split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const suffix = frac === "00" ? "" : `.${frac}`;
  return isNeg ? `-BDT ${formatted}${suffix}` : `BDT ${formatted}${suffix}`;
}

function statusPillClass(status: ShipmentStatus): string {
  switch (status) {
    case "DELIVERED":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "PARTIAL_DELIVERED":
      return "border-amber-200 bg-amber-50 text-amber-900";
    case "RETURNED":
      return "border-rose-200 bg-rose-50 text-rose-800";
    case "CANCELLED":
      return "border-slate-300 bg-slate-100 text-slate-600";
    default:
      return "border-blue-200 bg-blue-50 text-[#1D4ED8]";
  }
}

export function ShipmentsListPanel({
  canWriteShipments,
  couriers,
}: ShipmentsListPanelProps) {
  const [items, setItems] = useState<readonly ShipmentListItemDto[]>([]);
  const [summary, setSummary] = useState<ShipmentSummaryCounts>({
    totalCount: 0,
    dispatchedCount: 0,
    deliveredCount: 0,
    partialDeliveredCount: 0,
    returnedCount: 0,
    cancelledCount: 0,
  });
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 0,
    hasNextPage: false,
    hasPreviousPage: false,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<string>("");
  const [courierFilter, setCourierFilter] = useState<string>("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams({
      page: String(page),
      limit: "20",
      sortBy: "dispatchDate",
      sortDir: "desc",
    });
    if (statusFilter) qs.set("status", statusFilter);
    if (courierFilter) qs.set("courierId", courierFilter);
    if (search.trim()) qs.set("search", search.trim());

    fetch(`/api/shipments?${qs.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: {
            items: ShipmentListItemDto[];
            summary: ShipmentSummaryCounts;
          };
          meta?: { pagination: PaginationMeta };
          error?: { message?: string };
        } | null;
        if (!active) return;
        if (!res.ok || !payload?.ok || !payload.data) {
          setError(payload?.error?.message || "Unable to load shipments.");
          return;
        }
        setError(null);
        setItems(payload.data.items);
        setSummary(payload.data.summary);
        if (payload.meta?.pagination) {
          setPagination(payload.meta.pagination);
        }
      })
      .catch(() => {
        if (active) setError("Unable to reach the server right now.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [page, statusFilter, courierFilter, search]);

  return (
    <div className="space-y-6">
      {/* Header & Summary */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Manual Dispatch &amp; Tracking Ledger
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl">
              Courier Shipments
            </h2>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              All statuses shown below are manually recorded operational events
              (not live courier API feeds and not confirmation of merchant bank
              receipts).
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Link
              href="/dashboard/couriers"
              className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-[#0B1B34] hover:bg-slate-50"
            >
              Manage Couriers
            </Link>
            {canWriteShipments && (
              <Link
                href="/dashboard/shipments/new"
                className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1E40AF]"
              >
                + Record Shipment
              </Link>
            )}
          </div>
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-200 pt-5 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: "Total", count: summary.totalCount, cls: "text-[#0B1B34]" },
            { label: "Dispatched", count: summary.dispatchedCount, cls: "text-[#1D4ED8]" },
            { label: "Delivered", count: summary.deliveredCount, cls: "text-emerald-800" },
            { label: "Partial", count: summary.partialDeliveredCount, cls: "text-amber-800" },
            { label: "Returned", count: summary.returnedCount, cls: "text-rose-800" },
            { label: "Cancelled", count: summary.cancelledCount, cls: "text-slate-600" },
          ].map((stat) => (
            <div
              key={stat.label}
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
            >
              <dt className="text-[11px] font-medium text-slate-500">
                {stat.label}
              </dt>
              <dd className={`mt-1 font-mono text-lg font-semibold ${stat.cls}`}>
                {stat.count}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Filters + Table/Cards */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="grid grid-cols-1 gap-3 border-b border-slate-200 p-4 sm:grid-cols-3">
          <div>
            <label htmlFor="shipments-search" className="sr-only">
              Search shipments
            </label>
            <input
              id="shipments-search"
              type="search"
              value={search}
              onChange={(e) => {
                setPage(1);
                setSearch(e.target.value);
              }}
              placeholder="Search consignment, order ref, courier..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
            />
          </div>

          <div>
            <label htmlFor="shipments-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="shipments-status-filter"
              value={statusFilter}
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
            >
              <option value="">All Statuses</option>
              {SHIPMENT_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {SHIPMENT_STATUS_LABELS[st]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="shipments-courier-filter" className="sr-only">
              Filter by courier
            </label>
            <select
              id="shipments-courier-filter"
              value={courierFilter}
              onChange={(e) => {
                setPage(1);
                setCourierFilter(e.target.value);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
            >
              <option value="">All Couriers</option>
              {couriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName} ({c.code}){c.isActive ? "" : " — Inactive"}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="m-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Loading shipments...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-semibold text-[#0B1B34]">
              No shipments recorded yet
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {canWriteShipments
                ? "Create an OPEN order and active courier profile, then record your first manual courier shipment."
                : "No shipments match the selected filters in this workspace."}
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Consignment</th>
                    <th className="px-4 py-3">Order</th>
                    <th className="px-4 py-3">Courier</th>
                    <th className="px-4 py-3">Manual Status</th>
                    <th className="px-4 py-3">Dispatch Date</th>
                    <th className="px-4 py-3 text-right">Order Expected COD</th>
                    <th className="px-4 py-3 text-right">Recorded COD</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {items.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5">
                        <Link
                          href={`/dashboard/shipments/${s.id}`}
                          className="font-mono font-semibold text-[#1D4ED8] hover:underline"
                        >
                          {s.consignmentId}
                        </Link>
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          {s.dataSource === "MANUAL" ? "Manual entry" : "CSV import"}
                        </p>
                      </td>
                      <td className="px-4 py-3.5">
                        {s.orderId && s.orderExternalRef ? (
                          <Link
                            href={`/dashboard/orders/${s.orderId}`}
                            className="font-mono text-[#0B1B34] hover:text-[#1D4ED8] hover:underline"
                          >
                            {s.orderExternalRef}
                          </Link>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-slate-700">
                        <span className="font-medium text-[#0B1B34]">
                          {s.courierDisplayName}
                        </span>
                        {!s.courierIsActive && (
                          <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                            Inactive
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusPillClass(s.status)}`}
                        >
                          {SHIPMENT_STATUS_LABELS[s.status]}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-slate-700">
                        {s.dispatchDate}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono font-medium text-[#0B1B34]">
                        {formatBdt(s.orderExpectedCodBdt)}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-slate-700">
                        {formatBdt(s.codCollectedBdt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile & Tablet Cards */}
            <div className="divide-y divide-slate-200 lg:hidden">
              {items.map((s) => (
                <Link
                  key={s.id}
                  href={`/dashboard/shipments/${s.id}`}
                  className="block space-y-2 p-4 hover:bg-slate-50"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-sm font-semibold text-[#1D4ED8]">
                        {s.consignmentId}
                      </p>
                      <p className="text-xs text-slate-600">
                        {s.courierDisplayName} • Order{" "}
                        <span className="font-mono">{s.orderExternalRef ?? "—"}</span>
                      </p>
                    </div>
                    <span
                      className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClass(s.status)}`}
                    >
                      {SHIPMENT_STATUS_LABELS[s.status]}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono text-slate-500">
                      Dispatched {s.dispatchDate}
                    </span>
                    <span className="font-mono font-semibold text-[#0B1B34]">
                      Expected {formatBdt(s.orderExpectedCodBdt)}
                    </span>
                  </div>
                </Link>
              ))}
            </div>

            {/* Pagination */}
            {pagination.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
                <span>
                  Page {pagination.page} of {pagination.totalPages} ({pagination.total} shipments)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!pagination.hasPreviousPage}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-[#0B1B34] disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={!pagination.hasNextPage}
                    onClick={() => setPage((p) => p + 1)}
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
    </div>
  );
}
