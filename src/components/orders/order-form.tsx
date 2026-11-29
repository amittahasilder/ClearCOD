"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

import { parseBdtFormInputToPoishaString } from "@/lib/orders/validation";
import type { OrderDetailDto } from "@/server/services/orders";

interface OrderFormProps {
  readonly mode: "create" | "edit";
  readonly initialOrder?: OrderDetailDto;
}

function generateClientIdempotencyKey(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `ord-ui-${Date.now().toString(36)}-${hex}`;
}

function getTodayDhakaDate(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Dhaka",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function OrderForm({ mode, initialOrder }: OrderFormProps) {
  const router = useRouter();
  const isEdit = mode === "edit" && Boolean(initialOrder);
  const financialFieldsLocked =
    isEdit && initialOrder ? !initialOrder.canEditFinancialFields : false;

  const [externalOrderRef, setExternalOrderRef] = useState(
    initialOrder?.externalOrderRef ?? "",
  );
  const [orderDate, setOrderDate] = useState(
    initialOrder?.orderDate ?? getTodayDhakaDate(),
  );
  const [expectedCodBdt, setExpectedCodBdt] = useState(
    initialOrder?.expectedCodBdt ?? "",
  );
  const [customerName, setCustomerName] = useState(
    initialOrder?.customerName ?? "",
  );
  const [customerPhone, setCustomerPhone] = useState(
    initialOrder?.customerPhone ?? "",
  );
  const [notes, setNotes] = useState(initialOrder?.notes ?? "");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [staleConflict, setStaleConflict] = useState(false);

  // Stable idempotency key per logical create submission; rotates only if user modifies form fields
  const idempotencyKeyRef = useRef<string>(generateClientIdempotencyKey());
  const rotateIdempotencyKey = () => {
    idempotencyKeyRef.current = generateClientIdempotencyKey();
  };

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    setError(null);
    setFieldErrors({});
    setStaleConflict(false);

    const localErrors: Record<string, string> = {};
    if (!financialFieldsLocked && externalOrderRef.trim().length === 0) {
      localErrors.externalOrderRef = "Order reference is required.";
    }
    if (!financialFieldsLocked && !/^\d{4}-\d{2}-\d{2}$/.test(orderDate.trim())) {
      localErrors.orderDate = "Select a valid order date (YYYY-MM-DD).";
    }

    let expectedCodPoisha: string | null = null;
    if (!financialFieldsLocked) {
      expectedCodPoisha = parseBdtFormInputToPoishaString(expectedCodBdt);
      if (expectedCodPoisha === null) {
        localErrors.expectedCodPoisha =
          "Enter a valid non-negative BDT amount (up to 2 decimals, e.g. 1500 or 1500.50).";
      }
    }

    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "create") {
        const res = await fetch("/api/orders", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "idempotency-key": idempotencyKeyRef.current,
          },
          body: JSON.stringify({
            externalOrderRef: externalOrderRef.trim(),
            orderDate: orderDate.trim(),
            expectedCodPoisha,
            customerName: customerName.trim() || null,
            customerPhone: customerPhone.trim() || null,
            notes: notes.trim(),
            idempotencyKey: idempotencyKeyRef.current,
          }),
        });

        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { order?: { id?: string } };
          error?: {
            code?: string;
            message?: string;
            details?: Record<string, string>;
          };
        } | null;

        if (!res.ok || !payload?.ok || !payload.data?.order?.id) {
          setError(payload?.error?.message || "Unable to create order.");
          if (payload?.error?.details) {
            setFieldErrors(payload.error.details);
          }
          return;
        }

        router.push(`/dashboard/orders/${payload.data.order.id}`);
        router.refresh();
        return;
      }

      if (!initialOrder) return;

      const patchPayload: Record<string, unknown> = {
        rowVersion: initialOrder.rowVersion,
        customerName: customerName.trim() || null,
        customerPhone: customerPhone.trim() || null,
        notes: notes.trim(),
      };

      if (!financialFieldsLocked) {
        patchPayload.externalOrderRef = externalOrderRef.trim();
        patchPayload.orderDate = orderDate.trim();
        patchPayload.expectedCodPoisha = expectedCodPoisha;
      }

      const res = await fetch(`/api/orders/${initialOrder.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patchPayload),
      });

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: {
          code?: string;
          message?: string;
          details?: Record<string, string>;
        };
      } | null;

      if (!res.ok || !payload?.ok) {
        if (payload?.error?.code === "STALE_ORDER_VERSION") {
          setStaleConflict(true);
        }
        setError(payload?.error?.message || "Unable to save order changes.");
        if (payload?.error?.details) {
          setFieldErrors(payload.error.details);
        }
        return;
      }

      router.push(`/dashboard/orders/${initialOrder.id}`);
      router.refresh();
    } catch {
      setError("Network error while saving order. You may safely retry.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-7"
    >
      <div className="border-b border-slate-200 pb-4">
        <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
          {isEdit ? "Edit Order" : "Create Order"}
        </p>
        <h2 className="mt-1 text-xl font-semibold text-[#0B1B34]">
          {isEdit
            ? `Update ${initialOrder?.externalOrderRef}`
            : "Record New Merchant COD Order"}
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Expected COD values are stored strictly in integer poisha (BDT) with
          zero floating-point rounding.
        </p>
      </div>

      {financialFieldsLocked && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <p className="font-semibold">
            Financial &amp; reference fields are locked
          </p>
          <p className="mt-0.5">
            {initialOrder?.linkedShipmentsCount
              ? "This order is linked to courier shipments, so order reference, order date, and expected COD amount cannot be modified."
              : "Fulfilled orders lock reference, date, and expected COD amount to preserve reconciliation history."}
          </p>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
        >
          <p className="font-semibold">{error}</p>
          {staleConflict && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-2 inline-flex rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-50"
            >
              Reload Latest Version
            </button>
          )}
        </div>
      )}

      <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
        <div>
          <label
            htmlFor="order-external-ref"
            className="block text-xs font-semibold text-[#0B1B34]"
          >
            Order Reference <span className="text-rose-600">*</span>
          </label>
          <input
            id="order-external-ref"
            type="text"
            required
            disabled={financialFieldsLocked || submitting}
            maxLength={80}
            value={externalOrderRef}
            onChange={(e) => {
              setExternalOrderRef(e.target.value);
              rotateIdempotencyKey();
            }}
            placeholder="e.g. ORD-2026-1042"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
          />
          {fieldErrors.externalOrderRef && (
            <p className="mt-1 text-xs text-rose-700">
              {fieldErrors.externalOrderRef}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="order-date"
            className="block text-xs font-semibold text-[#0B1B34]"
          >
            Order Date <span className="text-rose-600">*</span>
          </label>
          <input
            id="order-date"
            type="date"
            required
            disabled={financialFieldsLocked || submitting}
            value={orderDate}
            onChange={(e) => {
              setOrderDate(e.target.value);
              rotateIdempotencyKey();
            }}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
          />
          {fieldErrors.orderDate && (
            <p className="mt-1 text-xs text-rose-700">{fieldErrors.orderDate}</p>
          )}
        </div>

        <div>
          <label
            htmlFor="order-cod-bdt"
            className="block text-xs font-semibold text-[#0B1B34]"
          >
            Expected COD Amount (BDT) <span className="text-rose-600">*</span>
          </label>
          <input
            id="order-cod-bdt"
            type="text"
            inputMode="decimal"
            required
            disabled={financialFieldsLocked || submitting}
            value={expectedCodBdt}
            onChange={(e) => {
              setExpectedCodBdt(e.target.value);
              rotateIdempotencyKey();
            }}
            placeholder="e.g. 1500.00"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Non-negative BDT value (up to 2 decimal places). Stored as exact
            poisha.
          </p>
          {fieldErrors.expectedCodPoisha && (
            <p className="mt-1 text-xs text-rose-700">
              {fieldErrors.expectedCodPoisha}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="order-customer-name"
            className="block text-xs font-semibold text-[#0B1B34]"
          >
            Customer Name (Optional)
          </label>
          <input
            id="order-customer-name"
            type="text"
            disabled={submitting}
            maxLength={120}
            value={customerName}
            onChange={(e) => {
              setCustomerName(e.target.value);
              rotateIdempotencyKey();
            }}
            placeholder="Optional recipient label"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
          />
          {fieldErrors.customerName && (
            <p className="mt-1 text-xs text-rose-700">
              {fieldErrors.customerName}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="order-customer-phone"
            className="block text-xs font-semibold text-[#0B1B34]"
          >
            Contact Phone (Optional)
          </label>
          <input
            id="order-customer-phone"
            type="tel"
            disabled={submitting}
            maxLength={32}
            value={customerPhone}
            onChange={(e) => {
              setCustomerPhone(e.target.value);
              rotateIdempotencyKey();
            }}
            placeholder="e.g. +8801700000000"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
          />
          {fieldErrors.customerPhone && (
            <p className="mt-1 text-xs text-rose-700">
              {fieldErrors.customerPhone}
            </p>
          )}
        </div>

        <div className="sm:col-span-2">
          <label
            htmlFor="order-notes"
            className="block text-xs font-semibold text-[#0B1B34]"
          >
            Operational Notes (Optional)
          </label>
          <textarea
            id="order-notes"
            rows={3}
            disabled={submitting}
            maxLength={500}
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              rotateIdempotencyKey();
            }}
            placeholder="Internal order notes (max 500 characters)"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
          />
          {fieldErrors.notes && (
            <p className="mt-1 text-xs text-rose-700">{fieldErrors.notes}</p>
          )}
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 pt-5">
        <Link
          href={isEdit && initialOrder ? `/dashboard/orders/${initialOrder.id}` : "/dashboard/orders"}
          className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-[#0B1B34] hover:bg-slate-50"
        >
          Cancel
        </Link>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-5 py-2 text-sm font-medium text-white shadow-xs hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting
            ? isEdit
              ? "Saving Changes…"
              : "Creating Order…"
            : isEdit
              ? "Save Changes"
              : "Create Order"}
        </button>
      </div>
    </form>
  );
}
