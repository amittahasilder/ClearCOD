"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

interface ReceiptCreateFormProps {
  readonly couriers: ReadonlyArray<{
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
  }>;
  readonly syntheticNotice: string;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `rcpt-${crypto.randomUUID()}`;
  }
  return `rcpt-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function ReceiptCreateForm({
  couriers,
  syntheticNotice,
}: ReceiptCreateFormProps) {
  const router = useRouter();
  const [courierId, setCourierId] = useState(couriers[0]?.id ?? "");
  const [reference, setReference] = useState("");
  const [receivedDate, setReceivedDate] = useState(
    new Date().toISOString().slice(0, 10),
  );
  const [amountBdt, setAmountBdt] = useState("");
  const [paymentChannel, setPaymentChannel] = useState("BANK_TRANSFER");
  const [transactionRef, setTransactionRef] = useState("");
  const [note, setNote] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setFieldErrors({});

    try {
      const idempotencyKey = generateIdempotencyKey();
      const payload: Record<string, unknown> = {
        courierId,
        reference: reference.trim(),
        receivedDate: receivedDate.trim(),
        amountBdt: amountBdt.trim(),
        paymentChannel,
        idempotencyKey,
      };
      if (transactionRef.trim()) {
        payload.transactionRef = transactionRef.trim();
      }
      if (note.trim()) {
        payload.note = note.trim();
      }

      const res = await fetch("/api/receipts", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(payload),
      });

      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { receipt?: { receiptId: string } };
        error?: { message?: string; details?: Record<string, string> };
      } | null;

      if (!res.ok || !json?.ok || !json.data?.receipt) {
        setErrorMessage(
          json?.error?.message ?? "Unable to record synthetic receipt.",
        );
        if (json?.error?.details && typeof json.error.details === "object") {
          setFieldErrors(json.error.details);
        }
        return;
      }

      router.push(`/dashboard/receipts/${json.data.receipt.receiptId}`);
      router.refresh();
    } catch {
      setErrorMessage("Network error while recording synthetic receipt.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <Link
          href="/dashboard/receipts"
          className="text-xs font-medium text-[#1D4ED8] hover:underline"
        >
          ← Back to Receipts
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34]">
          Record Synthetic Test Receipt
        </h1>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          Enter a merchant-attested synthetic COD receipt. Amounts are parsed as
          exact integer poisha (no floating-point math).
        </p>
      </div>

      <div
        role="note"
        className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-950"
      >
        <p className="font-semibold">
          Synthetic Test Notice & Sensitive-Data Warning
        </p>
        <p className="mt-1 text-amber-900">{syntheticNotice}</p>
        <p className="mt-1 font-medium text-amber-950">
          Never enter banking credentials, account passwords, PINs, OTPs, or
          sensitive personal information.
        </p>
      </div>

      {couriers.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-xs text-slate-600">
          No active courier profiles found in this workspace. Create an active
          courier in{" "}
          <Link
            href="/dashboard/couriers"
            className="font-medium text-[#1D4ED8] hover:underline"
          >
            Couriers
          </Link>{" "}
          before recording a receipt.
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
        >
          {errorMessage ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
            >
              {errorMessage}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="create-receipt-courier"
                className="block text-xs font-medium text-slate-700"
              >
                Courier Profile *
              </label>
              <select
                id="create-receipt-courier"
                value={courierId}
                onChange={(e) => setCourierId(e.target.value)}
                required
                disabled={submitting}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34]"
              >
                {couriers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName} ({c.code})
                  </option>
                ))}
              </select>
              {fieldErrors.courierId ? (
                <p className="mt-1 text-[11px] text-rose-600">
                  {fieldErrors.courierId}
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="create-receipt-channel"
                className="block text-xs font-medium text-slate-700"
              >
                Payment Method *
              </label>
              <select
                id="create-receipt-channel"
                value={paymentChannel}
                onChange={(e) => setPaymentChannel(e.target.value)}
                required
                disabled={submitting}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34]"
              >
                <option value="BANK_TRANSFER">Bank Transfer (BANK_TRANSFER)</option>
                <option value="MFS">Mobile Financial Service (MFS)</option>
                <option value="CASH">Cash (CASH)</option>
                <option value="OTHER">Other (OTHER)</option>
              </select>
              {fieldErrors.paymentChannel ? (
                <p className="mt-1 text-[11px] text-rose-600">
                  {fieldErrors.paymentChannel}
                </p>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="create-receipt-reference"
                className="block text-xs font-medium text-slate-700"
              >
                Unique Receipt Reference * (3–80 chars)
              </label>
              <input
                id="create-receipt-reference"
                type="text"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                required
                minLength={3}
                maxLength={80}
                disabled={submitting}
                placeholder="e.g. SYNTH-RCPT-2026-001"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#0B1B34]"
              />
              {fieldErrors.reference ? (
                <p className="mt-1 text-[11px] text-rose-600">
                  {fieldErrors.reference}
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="create-receipt-date"
                className="block text-xs font-medium text-slate-700"
              >
                Receipt Date *
              </label>
              <input
                id="create-receipt-date"
                type="date"
                value={receivedDate}
                onChange={(e) => setReceivedDate(e.target.value)}
                required
                disabled={submitting}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#0B1B34]"
              />
              {fieldErrors.receivedDate ? (
                <p className="mt-1 text-[11px] text-rose-600">
                  {fieldErrors.receivedDate}
                </p>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="create-receipt-amount"
                className="block text-xs font-medium text-slate-700"
              >
                Exact Receipt Amount (BDT) *
              </label>
              <input
                id="create-receipt-amount"
                type="text"
                inputMode="decimal"
                value={amountBdt}
                onChange={(e) => setAmountBdt(e.target.value)}
                required
                disabled={submitting}
                placeholder="e.g. 2500.50"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-[#0B1B34]"
              />
              <p className="mt-1 text-[10px] text-slate-500">
                Strictly positive decimal string (up to 2 decimal places).
              </p>
              {fieldErrors.amountBdt ? (
                <p className="mt-1 text-[11px] text-rose-600">
                  {fieldErrors.amountBdt}
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="create-receipt-trx"
                className="block text-xs font-medium text-slate-700"
              >
                Non-Sensitive Transaction Reference (optional)
              </label>
              <input
                id="create-receipt-trx"
                type="text"
                value={transactionRef}
                onChange={(e) => setTransactionRef(e.target.value)}
                maxLength={80}
                disabled={submitting}
                placeholder="e.g. SYNTH-TRX-88412"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-[#0B1B34]"
              />
              {fieldErrors.transactionRef ? (
                <p className="mt-1 text-[11px] text-rose-600">
                  {fieldErrors.transactionRef}
                </p>
              ) : null}
            </div>
          </div>

          <div>
            <label
              htmlFor="create-receipt-note"
              className="block text-xs font-medium text-slate-700"
            >
              Merchant Note (optional, max 500 chars)
            </label>
            <textarea
              id="create-receipt-note"
              rows={3}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={submitting}
              placeholder="Optional internal note (no credentials, PINs, or OTPs)..."
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#0B1B34]"
            />
            {fieldErrors.note ? (
              <p className="mt-1 text-[11px] text-rose-600">
                {fieldErrors.note}
              </p>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <Link
              href="/dashboard/receipts"
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#162d54] disabled:opacity-50"
            >
              {submitting ? "Recording Receipt..." : "Record Synthetic Receipt"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
