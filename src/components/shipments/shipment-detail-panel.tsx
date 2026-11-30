"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import {
  SHIPMENT_STATUS_LABELS,
  SHIPMENT_TRANSITION_TARGETS,
  type ShipmentStatus,
  type ShipmentTransitionTarget,
} from "@/lib/logistics/validation";
import { parseBdtFormInputToPoishaString } from "@/lib/orders/validation";
import type { ShipmentDetailDto } from "@/server/services/shipments";

interface ShipmentDetailPanelProps {
  readonly shipment: ShipmentDetailDto;
  readonly canWriteShipments: boolean;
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

function statusBadgeClass(status: ShipmentStatus): string {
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

export function ShipmentDetailPanel({
  shipment: initialShipment,
  canWriteShipments,
}: ShipmentDetailPanelProps) {
  const router = useRouter();
  const [shipment, setShipment] = useState<ShipmentDetailDto>(initialShipment);

  const [showTransition, setShowTransition] = useState(false);
  const [targetStatus, setTargetStatus] =
    useState<ShipmentTransitionTarget>("DELIVERED");
  const [statusDate, setStatusDate] = useState(initialShipment.dispatchDate);
  const [partialCodBdt, setPartialCodBdt] = useState("");
  const [transitionNote, setTransitionNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleTransitionSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);

    let codCollectedPoisha: string | undefined;
    if (targetStatus === "PARTIAL_DELIVERED") {
      const parsed = parseBdtFormInputToPoishaString(partialCodBdt);
      if (parsed === null) {
        setError(
          "Enter a valid non-negative BDT amount with up to 2 decimal places (e.g. 950.00).",
        );
        return;
      }
      codCollectedPoisha = parsed;
    }

    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        rowVersion: shipment.rowVersion,
        status: targetStatus,
        statusDate,
      };
      if (codCollectedPoisha !== undefined) {
        body.codCollectedPoisha = codCollectedPoisha;
      }
      if (transitionNote.trim()) {
        body.note = transitionNote.trim();
      }

      const res = await fetch(`/api/shipments/${shipment.id}/status`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { shipment?: Partial<ShipmentDetailDto> };
        error?: { message?: string; details?: Record<string, string> };
      } | null;

      if (!res.ok || !payload?.ok) {
        const firstField = payload?.error?.details
          ? Object.values(payload.error.details)[0]
          : null;
        setError(firstField || payload?.error?.message || "Unable to update shipment status.");
        return;
      }

      setShipment((prev) => ({
        ...prev,
        ...(payload.data?.shipment ?? {}),
      }));
      setShowTransition(false);
      router.refresh();
    } catch {
      setError("Unable to reach the server right now.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/dashboard/shipments"
          className="inline-flex items-center text-xs font-medium text-[#1D4ED8] hover:underline"
        >
          ← Back to Shipments
        </Link>
      </div>

      {/* Provenance & Reconciliation Separation Notice */}
      <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-xs text-slate-800">
        <span className="font-semibold text-[#0B1B34]">
          Data Provenance:{" "}
          {shipment.dataSource === "MANUAL"
            ? "Manually Recorded Entry"
            : "Imported Courier Record"}
          .
        </span>{" "}
        Delivery statuses recorded here reflect operational tracking only—they
        are <span className="font-semibold">not</span> courier settlement
        statements and <span className="font-semibold">never</span> proof that
        merchant payment has been received in the bank/MFS account.
      </div>

      {/* Main Header Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-7">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-mono text-xl font-semibold text-[#0B1B34] sm:text-2xl">
                {shipment.consignmentId}
              </h2>
              <span
                className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(shipment.status)}`}
              >
                {SHIPMENT_STATUS_LABELS[shipment.status]}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              Courier:{" "}
              <span className="font-semibold text-[#0B1B34]">
                {shipment.courierDisplayName}
              </span>{" "}
              (<span className="font-mono">{shipment.courierCode}</span>) •
              Revision <span className="font-mono">v{shipment.rowVersion}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canWriteShipments && shipment.canEditShipment && (
              <Link
                href={`/dashboard/shipments/${shipment.id}/edit`}
                className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-[#0B1B34] hover:bg-slate-50"
              >
                Edit Shipment
              </Link>
            )}
            {canWriteShipments && shipment.canTransitionStatus && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setShowTransition((prev) => !prev);
                }}
                className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1E40AF]"
              >
                {showTransition ? "Close Status Panel" : "Record Outcome Status"}
              </button>
            )}
          </div>
        </div>

        {/* Status Transition Panel */}
        {canWriteShipments && shipment.canTransitionStatus && showTransition && (
          <form
            onSubmit={handleTransitionSubmit}
            className="mt-5 space-y-4 rounded-xl border border-blue-200 bg-slate-50/70 p-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-[#0B1B34]">
                Record Final Delivery / Return Outcome (Manual)
              </h3>
              <p className="mt-0.5 text-xs text-slate-600">
                Transitions from DISPATCHED are final to prevent un-audited
                reversals. Full DELIVERED derives exact COD from the linked
                order ({formatBdt(shipment.orderExpectedCodBdt)}).
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800"
              >
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="transition-status"
                  className="block text-xs font-semibold text-[#0B1B34]"
                >
                  New Status <span className="text-rose-600">*</span>
                </label>
                <select
                  id="transition-status"
                  value={targetStatus}
                  onChange={(e) =>
                    setTargetStatus(e.target.value as ShipmentTransitionTarget)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34]"
                >
                  {SHIPMENT_TRANSITION_TARGETS.map((st) => (
                    <option key={st} value={st}>
                      {SHIPMENT_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="transition-date"
                  className="block text-xs font-semibold text-[#0B1B34]"
                >
                  Outcome Date <span className="text-rose-600">*</span>
                </label>
                <input
                  id="transition-date"
                  type="date"
                  required
                  min={shipment.dispatchDate}
                  value={statusDate}
                  onChange={(e) => setStatusDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-[#0B1B34]"
                />
              </div>

              {targetStatus === "PARTIAL_DELIVERED" && (
                <div>
                  <label
                    htmlFor="transition-partial-cod"
                    className="block text-xs font-semibold text-[#0B1B34]"
                  >
                    Collected COD (BDT) <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="transition-partial-cod"
                    type="text"
                    required
                    value={partialCodBdt}
                    onChange={(e) => setPartialCodBdt(e.target.value)}
                    placeholder="e.g. 950.00"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-[#0B1B34]"
                  />
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="transition-note"
                className="block text-xs font-semibold text-[#0B1B34]"
              >
                Transition Note (Optional)
              </label>
              <input
                id="transition-note"
                type="text"
                maxLength={500}
                value={transitionNote}
                onChange={(e) => setTransitionNote(e.target.value)}
                placeholder="Reason or delivery confirmation remark..."
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34]"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {busy ? "Recording..." : "Confirm Status Transition"}
              </button>
              <button
                type="button"
                onClick={() => setShowTransition(false)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* Key Metadata Grid */}
        <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-slate-200 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-500">Linked Order</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-[#1D4ED8]">
              {shipment.orderId && shipment.orderExternalRef ? (
                <Link
                  href={`/dashboard/orders/${shipment.orderId}`}
                  className="hover:underline"
                >
                  {shipment.orderExternalRef}
                </Link>
              ) : (
                "—"
              )}
            </dd>
            <dd className="mt-0.5 text-[11px] text-slate-500">
              Expected COD: {formatBdt(shipment.orderExpectedCodBdt)}
            </dd>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-500">
              Manually Recorded COD
            </dt>
            <dd className="mt-1 font-mono text-base font-semibold text-[#0B1B34]">
              {formatBdt(shipment.codCollectedBdt)}
            </dd>
            <dd className="mt-0.5 font-mono text-[11px] text-slate-500">
              {shipment.codCollectedPoisha} poisha
            </dd>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-500">Dates</dt>
            <dd className="mt-1 font-mono text-xs font-semibold text-[#0B1B34]">
              Dispatched: {shipment.dispatchDate}
            </dd>
            <dd className="mt-0.5 font-mono text-xs text-slate-600">
              Outcome: {shipment.statusDate ?? "Pending"}
            </dd>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-500">
              Settlement Linkage
            </dt>
            <dd className="mt-1 font-mono text-base font-semibold text-[#0B1B34]">
              {shipment.linkedSettlementItemsCount}
            </dd>
            <dd className="mt-0.5 text-[11px] text-slate-500">
              {shipment.linkedSettlementItemsCount > 0
                ? "Protected by settlement records"
                : "No settlement statements linked"}
            </dd>
          </div>
        </dl>

        {(shipment.routeZone || shipment.note) && (
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {shipment.routeZone && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Route / Zone
                </p>
                <p className="mt-1 text-sm text-[#0B1B34]">{shipment.routeZone}</p>
              </div>
            )}
            {shipment.note && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Operational Notes
                </p>
                <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
                  {shipment.note}
                </p>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Recorded Audit / Status History */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h3 className="text-base font-semibold text-[#0B1B34]">
          Recorded Shipment Event History
        </h3>
        <p className="mt-0.5 text-xs text-slate-500">
          Derived directly from immutable workspace audit logs.
        </p>

        {shipment.history.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-6 text-center text-xs text-slate-500">
            No audited transition events recorded for this shipment yet.
          </div>
        ) : (
          <ol className="mt-4 space-y-3">
            {shipment.history.map((ev) => (
              <li
                key={ev.id}
                className="rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-[#0B1B34]">
                    {ev.action}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {new Date(ev.createdAt).toLocaleString("en-GB", {
                      timeZone: "Asia/Dhaka",
                    })}{" "}
                    (Asia/Dhaka)
                  </span>
                </div>
                {(ev.fromStatus || ev.toStatus) && (
                  <p className="mt-1 text-slate-700">
                    Status:{" "}
                    {ev.fromStatus ? `${ev.fromStatus} → ` : ""}
                    <span className="font-semibold">{ev.toStatus ?? "—"}</span>
                    {ev.statusDate ? ` (Date: ${ev.statusDate})` : ""}
                  </p>
                )}
                {ev.note && (
                  <p className="mt-1 text-slate-600">Note: {ev.note}</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
