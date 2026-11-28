"use client";

import { useState, type FormEvent } from "react";

import { formatPoishaAsBdt } from "@/lib/reconciliation/calculations.ts";
import type {
  Poisha,
  ReceiptFieldErrors,
  ReceiptFormInput,
} from "@/lib/reconciliation/types.ts";

interface AddReceiptFormProps {
  readonly remainingUnconfirmedPoisha: Poisha;
  readonly onAddReceipt: (input: ReceiptFormInput) => {
    readonly ok: boolean;
    readonly fieldErrors?: ReceiptFieldErrors;
  };
}

const DEFAULT_RECEIPT_DATE = "2026-11-28";

export function AddReceiptForm({
  remainingUnconfirmedPoisha,
  onAddReceipt,
}: AddReceiptFormProps) {
  const [reference, setReference] = useState("");
  const [receivedDate, setReceivedDate] = useState(DEFAULT_RECEIPT_DATE);
  const [amountBdt, setAmountBdt] = useState("");
  const [note, setNote] = useState("");
  const [fieldErrors, setFieldErrors] = useState<ReceiptFieldErrors>({});

  const isFullyConfirmed = remainingUnconfirmedPoisha <= 0;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const result = onAddReceipt({
      reference,
      receivedDate,
      amountBdt,
      note,
    });

    if (!result.ok) {
      setFieldErrors(result.fieldErrors ?? {});
      return;
    }

    setFieldErrors({});
    setReference("");
    setAmountBdt("");
    setNote("");
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2
            id="add-receipt-heading"
            className="text-base font-semibold text-[#0B1B34]"
          >
            Add Simulated Receipt
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Record a merchant-confirmed payout against the courier-reported
            settlement.
          </p>
        </div>
        <span
          className={`inline-flex items-center rounded-full border px-2.5 py-1 font-mono text-xs font-medium tabular-nums ${
            isFullyConfirmed
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-blue-200 bg-blue-50 text-[#1D4ED8]"
          }`}
        >
          {isFullyConfirmed
            ? "Remaining: BDT 0"
            : `Remaining: ${formatPoishaAsBdt(remainingUnconfirmedPoisha)}`}
        </span>
      </div>

      {isFullyConfirmed ? (
        <div
          className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-sm text-emerald-900"
          role="status"
        >
          <p className="font-medium">
            All courier-reported settlement receipts are confirmed.
          </p>
          <p className="mt-1 text-xs leading-5 text-emerald-800">
            Awaiting receipt confirmation is now BDT 0, while the batch-level
            settlement variance remains separate. Use{" "}
            <span className="font-semibold">Reset Demo</span> in the header to
            test the workflow again.
          </p>
        </div>
      ) : (
        <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs leading-5 text-slate-600">
          Tip: Enter reference{" "}
          <span className="font-mono font-semibold text-[#0B1B34]">
            DEMO-RCPT-002
          </span>{" "}
          and amount{" "}
          <span className="font-mono font-semibold text-[#0B1B34]">
            {formatPoishaAsBdt(remainingUnconfirmedPoisha).replace("BDT ", "").replaceAll(",", "")}
          </span>{" "}
          to confirm the remaining balance in full.
        </p>
      )}

      {fieldErrors.form && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
        >
          {fieldErrors.form}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
        <div>
          <label
            htmlFor="receipt-reference"
            className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
          >
            Receipt Reference
          </label>
          <input
            id="receipt-reference"
            name="reference"
            type="text"
            value={reference}
            disabled={isFullyConfirmed}
            onChange={(event) => {
              setReference(event.target.value);
              if (fieldErrors.reference) {
                setFieldErrors((prev) => ({ ...prev, reference: undefined }));
              }
            }}
            placeholder="e.g. DEMO-RCPT-002"
            autoComplete="off"
            aria-invalid={Boolean(fieldErrors.reference)}
            aria-describedby={
              fieldErrors.reference ? "receipt-reference-error" : undefined
            }
            className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
          />
          {fieldErrors.reference && (
            <p
              id="receipt-reference-error"
              role="alert"
              className="mt-1.5 text-xs font-medium text-red-700"
            >
              {fieldErrors.reference}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="receipt-date"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Receipt Date
            </label>
            <input
              id="receipt-date"
              name="receivedDate"
              type="date"
              value={receivedDate}
              disabled={isFullyConfirmed}
              onChange={(event) => {
                setReceivedDate(event.target.value);
                if (fieldErrors.receivedDate) {
                  setFieldErrors((prev) => ({
                    ...prev,
                    receivedDate: undefined,
                  }));
                }
              }}
              aria-invalid={Boolean(fieldErrors.receivedDate)}
              aria-describedby={
                fieldErrors.receivedDate ? "receipt-date-error" : undefined
              }
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
            />
            {fieldErrors.receivedDate && (
              <p
                id="receipt-date-error"
                role="alert"
                className="mt-1.5 text-xs font-medium text-red-700"
              >
                {fieldErrors.receivedDate}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="receipt-amount"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Amount (BDT)
            </label>
            <input
              id="receipt-amount"
              name="amountBdt"
              type="text"
              inputMode="decimal"
              value={amountBdt}
              disabled={isFullyConfirmed}
              onChange={(event) => {
                setAmountBdt(event.target.value);
                if (fieldErrors.amountBdt) {
                  setFieldErrors((prev) => ({ ...prev, amountBdt: undefined }));
                }
              }}
              placeholder="e.g. 1010"
              autoComplete="off"
              aria-invalid={Boolean(fieldErrors.amountBdt)}
              aria-describedby={
                fieldErrors.amountBdt ? "receipt-amount-error" : undefined
              }
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-[#0B1B34] placeholder:font-sans placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
            />
            {fieldErrors.amountBdt && (
              <p
                id="receipt-amount-error"
                role="alert"
                className="mt-1.5 text-xs font-medium text-red-700"
              >
                {fieldErrors.amountBdt}
              </p>
            )}
          </div>
        </div>

        <div>
          <label
            htmlFor="receipt-note"
            className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
          >
            Note <span className="font-normal normal-case text-slate-400">(optional)</span>
          </label>
          <input
            id="receipt-note"
            name="note"
            type="text"
            value={note}
            disabled={isFullyConfirmed}
            onChange={(event) => {
              setNote(event.target.value);
              if (fieldErrors.note) {
                setFieldErrors((prev) => ({ ...prev, note: undefined }));
              }
            }}
            placeholder="e.g. Simulated bank transfer confirmation"
            maxLength={160}
            aria-invalid={Boolean(fieldErrors.note)}
            aria-describedby={fieldErrors.note ? "receipt-note-error" : undefined}
            className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
          />
          {fieldErrors.note && (
            <p
              id="receipt-note-error"
              role="alert"
              className="mt-1.5 text-xs font-medium text-red-700"
            >
              {fieldErrors.note}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isFullyConfirmed}
          className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
        >
          Add Simulated Receipt
        </button>

        <p className="text-xs text-slate-500">
          In-memory simulation only. Added receipts are cleared when you refresh
          the page or reset the demo.
        </p>
      </form>
    </div>
  );
}
