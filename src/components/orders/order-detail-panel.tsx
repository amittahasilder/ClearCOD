"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  ORDER_STATUS_LABELS,
  type OrderStatus,
} from "@/lib/orders/validation";
import type { OrderDetailDto } from "@/server/services/orders";

interface OrderDetailPanelProps {
  readonly order: OrderDetailDto;
  readonly canWriteOrders: boolean;
  readonly canWriteShipments?: boolean;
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

export function OrderDetailPanel({
  order: initialOrder,
  canWriteOrders,
  canWriteShipments = false,
}: OrderDetailPanelProps) {
  const router = useRouter();
  const [order, setOrder] = useState<OrderDetailDto>(initialOrder);
  const [confirmMode, setConfirmMode] = useState<"fulfill" | "cancel" | null>(
    null,
  );
  const [cancelReason, setCancelReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function handleConfirmFulfill() {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/orders/${order.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rowVersion: order.rowVersion,
          orderStatus: "FULFILLED",
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { order?: Partial<OrderDetailDto> };
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok) {
        setActionError(
          payload?.error?.message || "Unable to mark order as fulfilled.",
        );
        return;
      }

      setOrder((prev) => ({
        ...prev,
        ...(payload.data?.order ?? {}),
        orderStatus: "FULFILLED",
        canEditFinancialFields: false,
        canCancel: false,
      }));
      setConfirmMode(null);
      router.refresh();
    } catch {
      setActionError("Unable to reach the server right now.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmCancel() {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/orders/${order.id}/cancel`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rowVersion: order.rowVersion,
          reason: cancelReason.trim() || undefined,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { cancellation?: { rowVersion?: number; updatedAt?: string } };
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok) {
        setActionError(payload?.error?.message || "Unable to cancel order.");
        return;
      }

      setOrder((prev) => ({
        ...prev,
        orderStatus: "CANCELLED",
        rowVersion: payload.data?.cancellation?.rowVersion ?? prev.rowVersion + 1,
        updatedAt: payload.data?.cancellation?.updatedAt ?? prev.updatedAt,
        canEditOrder: false,
        canEditFinancialFields: false,
        canCancel: false,
      }));
      setConfirmMode(null);
      router.refresh();
    } catch {
      setActionError("Unable to reach the server right now.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/dashboard/orders"
          className="inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
        >
          ← Back to Orders
        </Link>
      </div>

      {/* Header Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-7">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-mono text-xl font-semibold text-[#0B1B34] sm:text-2xl">
                {order.externalOrderRef}
              </h2>
              <span
                className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(order.orderStatus)}`}
              >
                {ORDER_STATUS_LABELS[order.orderStatus]}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              Order Date: <span className="font-mono">{order.orderDate}</span> •
              Revision <span className="font-mono">v{order.rowVersion}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canWriteShipments &&
              order.orderStatus === "OPEN" &&
              order.linkedShipmentsCount === 0 && (
                <Link
                  href={`/dashboard/shipments/new?orderId=${encodeURIComponent(order.id)}`}
                  className="inline-flex items-center rounded-lg bg-[#0B1B34] px-3.5 py-2 text-xs font-medium text-white shadow-xs hover:bg-slate-800"
                >
                  + Create Shipment
                </Link>
              )}
            {canWriteOrders && order.canEditOrder && (
              <Link
                href={`/dashboard/orders/${order.id}/edit`}
                className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-[#0B1B34] hover:bg-slate-50"
              >
                Edit Order
              </Link>
            )}
            {canWriteOrders && order.orderStatus === "OPEN" && (
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  setConfirmMode("fulfill");
                }}
                className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-xs font-medium text-white shadow-xs hover:bg-[#1E40AF]"
              >
                Mark Fulfilled
              </button>
            )}
            {canWriteOrders && order.canCancel && (
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  setConfirmMode("cancel");
                }}
                className="inline-flex items-center rounded-lg border border-rose-300 bg-white px-3.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
              >
                Cancel Order
              </button>
            )}
          </div>
        </div>

        {actionError && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
          >
            {actionError}
          </div>
        )}

        <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-slate-200 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-500">
              Expected Customer COD
            </dt>
            <dd className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
              {formatBdtDisplay(order.expectedCodBdt)}
            </dd>
            <dd className="mt-0.5 font-mono text-[11px] text-slate-500">
              {order.expectedCodPoisha} poisha
            </dd>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-500">Customer</dt>
            <dd className="mt-1 text-sm font-semibold text-[#0B1B34]">
              {order.customerName ?? "Not specified"}
            </dd>
            <dd className="mt-0.5 font-mono text-xs text-slate-500">
              {order.customerPhone ?? "No contact phone"}
            </dd>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-500">
              Linked Shipments
            </dt>
            <dd className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
              {order.linkedShipmentsCount}
            </dd>
            <dd className="mt-0.5 text-[11px] text-slate-500">
              {order.linkedShipmentsCount > 0
                ? "Financial fields locked"
                : "No shipments linked"}
            </dd>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-500">
              Last Updated
            </dt>
            <dd className="mt-1 font-mono text-xs font-medium text-[#0B1B34]">
              {new Date(order.updatedAt).toLocaleString("en-GB", {
                timeZone: "Asia/Dhaka",
              })}
            </dd>
            <dd className="mt-0.5 text-[11px] text-slate-500">Asia/Dhaka</dd>
          </div>
        </dl>

        {order.notes && (
          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Operational Notes
            </p>
            <p className="mt-1.5 whitespace-pre-wrap text-sm text-slate-700">
              {order.notes}
            </p>
          </div>
        )}
      </section>

      {/* Linked Shipments Section */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-[#0B1B34]">
              Linked Courier Shipments
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Orders linked to courier consignments cannot be cancelled and
              lock core COD amounts to protect reconciliation integrity.
            </p>
          </div>
        </div>

        {order.linkedShipments.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-5 py-8 text-center text-xs text-slate-600">
            No courier shipments are linked to this order yet.
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Consignment ID</th>
                  <th className="px-4 py-2.5">Courier</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Dispatch Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {order.linkedShipments.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-mono font-semibold text-[#1D4ED8]">
                      <Link
                        href={`/dashboard/shipments/${s.id}`}
                        className="hover:underline"
                      >
                        {s.consignmentId}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {s.courierDisplayName}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-700">
                      {s.status}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600">
                      {s.dispatchDate}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Accessible Confirmation Modal */}
      {confirmMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="order-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3
              id="order-confirm-title"
              className="text-base font-semibold text-[#0B1B34]"
            >
              {confirmMode === "fulfill"
                ? `Mark ${order.externalOrderRef} as Fulfilled?`
                : `Cancel Order ${order.externalOrderRef}?`}
            </h3>
            <p className="mt-2 text-xs leading-5 text-slate-600">
              {confirmMode === "fulfill"
                ? "Once marked Fulfilled, the order reference, date, and expected COD amount will be locked and status cannot be reverted."
                : "Cancelled orders become permanently read-only historical records. Permanent deletion is never performed."}
            </p>

            {confirmMode === "cancel" && (
              <div className="mt-4">
                <label
                  htmlFor="cancel-order-reason"
                  className="block text-xs font-semibold text-[#0B1B34]"
                >
                  Cancellation Reason (Optional)
                </label>
                <input
                  id="cancel-order-reason"
                  type="text"
                  maxLength={240}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="e.g. Customer requested cancellation before dispatch"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
                />
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmMode(null)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-[#0B1B34] hover:bg-slate-50"
              >
                Keep Open
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={
                  confirmMode === "fulfill"
                    ? handleConfirmFulfill
                    : handleConfirmCancel
                }
                className={
                  confirmMode === "fulfill"
                    ? "rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF] disabled:opacity-60"
                    : "rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-60"
                }
              >
                {busy
                  ? "Processing…"
                  : confirmMode === "fulfill"
                    ? "Confirm Fulfilled"
                    : "Confirm Cancellation"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
