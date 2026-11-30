"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";

import type { CourierDto } from "@/server/services/couriers";
import type {
  EligibleOrderOptionDto,
  ShipmentDetailDto,
} from "@/server/services/shipments";

interface ShipmentFormCreateProps {
  readonly mode: "create";
  readonly eligibleOrders: readonly EligibleOrderOptionDto[];
  readonly activeCouriers: readonly CourierDto[];
  readonly preselectedOrderId?: string;
}

interface ShipmentFormEditProps {
  readonly mode: "edit";
  readonly initialShipment: ShipmentDetailDto;
}

type ShipmentFormProps = ShipmentFormCreateProps | ShipmentFormEditProps;

function todayDhakaIso(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ship-${crypto.randomUUID()}`;
  }
  return `ship-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function ShipmentForm(props: ShipmentFormProps) {
  const router = useRouter();
  const isEdit = props.mode === "edit";

  const [orderId, setOrderId] = useState(
    props.mode === "create"
      ? props.preselectedOrderId &&
        props.eligibleOrders.some((o) => o.id === props.preselectedOrderId)
        ? props.preselectedOrderId
        : (props.eligibleOrders[0]?.id ?? "")
      : (props.initialShipment.orderId ?? ""),
  );
  const [courierId, setCourierId] = useState(
    props.mode === "create"
      ? (props.activeCouriers[0]?.id ?? "")
      : props.initialShipment.courierId,
  );
  const [consignmentId, setConsignmentId] = useState(
    isEdit ? props.initialShipment.consignmentId : "",
  );
  const [dispatchDate, setDispatchDate] = useState(
    isEdit ? props.initialShipment.dispatchDate : todayDhakaIso(),
  );
  const [routeZone, setRouteZone] = useState(
    isEdit ? (props.initialShipment.routeZone ?? "") : "",
  );
  const [note, setNote] = useState(isEdit ? props.initialShipment.note : "");
  const [idempotencyKey] = useState(generateIdempotencyKey);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedOrder = useMemo(() => {
    if (props.mode !== "create") return null;
    return props.eligibleOrders.find((o) => o.id === orderId) ?? null;
  }, [props, orderId]);

  const identityLocked = isEdit && !props.initialShipment.canEditIdentityFields;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);

    try {
      if (props.mode === "create") {
        const res = await fetch("/api/shipments", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            orderId,
            courierId,
            consignmentId: consignmentId.trim(),
            dispatchDate,
            routeZone: routeZone.trim() || null,
            note: note.trim(),
            idempotencyKey,
          }),
        });
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { shipment?: { id: string } };
          error?: { message?: string; details?: Record<string, string> };
        } | null;

        if (!res.ok || !payload?.ok || !payload.data?.shipment?.id) {
          const firstField = payload?.error?.details
            ? Object.values(payload.error.details)[0]
            : null;
          setError(firstField || payload?.error?.message || "Unable to create shipment.");
          return;
        }

        router.push(`/dashboard/shipments/${payload.data.shipment.id}`);
        router.refresh();
      } else {
        const body: Record<string, unknown> = {
          rowVersion: props.initialShipment.rowVersion,
          routeZone: routeZone.trim() || null,
          note: note.trim(),
        };
        if (!identityLocked) {
          body.consignmentId = consignmentId.trim();
          body.dispatchDate = dispatchDate;
        }

        const res = await fetch(`/api/shipments/${props.initialShipment.id}`, {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          error?: { message?: string; details?: Record<string, string> };
        } | null;

        if (!res.ok || !payload?.ok) {
          const firstField = payload?.error?.details
            ? Object.values(payload.error.details)[0]
            : null;
          setError(firstField || payload?.error?.message || "Unable to update shipment.");
          return;
        }

        router.push(`/dashboard/shipments/${props.initialShipment.id}`);
        router.refresh();
      }
    } catch {
      setError("Unable to reach the server right now.");
    } finally {
      setBusy(false);
    }
  }

  if (
    props.mode === "create" &&
    (props.eligibleOrders.length === 0 || props.activeCouriers.length === 0)
  ) {
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-6 shadow-xs">
        <h2 className="text-base font-semibold text-amber-950">
          Prerequisites Required to Record a Shipment
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-900">
          {props.eligibleOrders.length === 0 && (
            <li>
              No eligible <span className="font-semibold">OPEN</span> orders
              without an existing shipment were found. Create an OPEN order first.
            </li>
          )}
          {props.activeCouriers.length === 0 && (
            <li>
              No <span className="font-semibold">Active</span> courier profiles
              exist in this workspace. Ask an Owner or Admin to add or activate a
              courier profile.
            </li>
          )}
        </ul>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {props.eligibleOrders.length === 0 && (
            <Link
              href="/dashboard/orders/new"
              className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF]"
            >
              + Create Order
            </Link>
          )}
          {props.activeCouriers.length === 0 && (
            <Link
              href="/dashboard/couriers"
              className="inline-flex items-center rounded-lg border border-amber-300 bg-white px-3.5 py-2 text-xs font-semibold text-amber-950 hover:bg-amber-100/50"
            >
              Go to Couriers
            </Link>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-7">
      <div className="border-b border-slate-200 pb-4">
        <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
          {isEdit ? "Edit Manual Shipment" : "New Manual Dispatch"}
        </p>
        <h2 className="mt-1 text-xl font-semibold text-[#0B1B34]">
          {isEdit
            ? `Update ${props.initialShipment.consignmentId}`
            : "Record Courier Shipment"}
        </h2>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          {isEdit
            ? "Linked order, courier, and COD basis are protected. Only eligible operational fields can be updated."
            : "Expected COD is derived automatically from the selected OPEN order. Manual shipments are recorded with DISPATCHED status and MANUAL provenance."}
        </p>
      </div>

      {identityLocked && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          Consignment reference and dispatch date are locked because this
          shipment is finalized or linked to settlement records. Only route zone
          and operational notes remain editable.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-5 space-y-5">
        {props.mode === "create" ? (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="shipment-order"
                  className="block text-xs font-semibold text-[#0B1B34]"
                >
                  Eligible OPEN Order <span className="text-rose-600">*</span>
                </label>
                <select
                  id="shipment-order"
                  required
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
                >
                  {props.eligibleOrders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.externalOrderRef} — BDT {o.expectedCodBdt} ({o.orderDate})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="shipment-courier"
                  className="block text-xs font-semibold text-[#0B1B34]"
                >
                  Active Courier Partner <span className="text-rose-600">*</span>
                </label>
                <select
                  id="shipment-courier"
                  required
                  value={courierId}
                  onChange={(e) => setCourierId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
                >
                  {props.activeCouriers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName} ({c.code})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selectedOrder && (
              <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-4 text-xs">
                <p className="font-semibold text-[#0B1B34]">
                  Trusted Order COD Basis (Read-Only)
                </p>
                <p className="mt-1 text-slate-700">
                  Order{" "}
                  <span className="font-mono font-semibold">
                    {selectedOrder.externalOrderRef}
                  </span>{" "}
                  • Expected Customer COD:{" "}
                  <span className="font-mono font-semibold text-[#1D4ED8]">
                    BDT {selectedOrder.expectedCodBdt}
                  </span>{" "}
                  ({selectedOrder.expectedCodPoisha} poisha)
                </p>
              </div>
            )}
          </>
        ) : (
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs sm:grid-cols-2">
            <div>
              <p className="text-slate-500">Linked Order (Immutable)</p>
              <p className="mt-0.5 font-mono font-semibold text-[#0B1B34]">
                {props.initialShipment.orderExternalRef ?? "—"}
              </p>
            </div>
            <div>
              <p className="text-slate-500">Assigned Courier (Immutable)</p>
              <p className="mt-0.5 font-semibold text-[#0B1B34]">
                {props.initialShipment.courierDisplayName} (
                {props.initialShipment.courierCode})
              </p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="shipment-consignment"
              className="block text-xs font-semibold text-[#0B1B34]"
            >
              Consignment / Tracking Reference{" "}
              <span className="text-rose-600">*</span>
            </label>
            <input
              id="shipment-consignment"
              type="text"
              required
              maxLength={80}
              disabled={identityLocked}
              value={consignmentId}
              onChange={(e) => setConsignmentId(e.target.value)}
              placeholder="e.g. SF-2026-88412"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-[#0B1B34] disabled:bg-slate-100 disabled:text-slate-500 focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
            />
          </div>

          <div>
            <label
              htmlFor="shipment-dispatch-date"
              className="block text-xs font-semibold text-[#0B1B34]"
            >
              Dispatch Date <span className="text-rose-600">*</span>
            </label>
            <input
              id="shipment-dispatch-date"
              type="date"
              required
              disabled={identityLocked}
              value={dispatchDate}
              onChange={(e) => setDispatchDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-[#0B1B34] disabled:bg-slate-100 disabled:text-slate-500 focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="shipment-route-zone"
            className="block text-xs font-semibold text-[#0B1B34]"
          >
            Delivery Zone / Route (Optional)
          </label>
          <input
            id="shipment-route-zone"
            type="text"
            maxLength={80}
            value={routeZone}
            onChange={(e) => setRouteZone(e.target.value)}
            placeholder="e.g. Dhaka Metro, Chattogram"
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
          />
        </div>

        <div>
          <label
            htmlFor="shipment-note"
            className="block text-xs font-semibold text-[#0B1B34]"
          >
            Operational Notes (Optional)
          </label>
          <textarea
            id="shipment-note"
            rows={3}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Handover note, packaging details, or manual tracking remarks..."
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-5 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-[#1E40AF] disabled:opacity-60"
          >
            {busy
              ? "Saving..."
              : isEdit
                ? "Save Changes"
                : "Create Shipment"}
          </button>
          <Link
            href={
              isEdit
                ? `/dashboard/shipments/${props.initialShipment.id}`
                : "/dashboard/shipments"
            }
            className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
