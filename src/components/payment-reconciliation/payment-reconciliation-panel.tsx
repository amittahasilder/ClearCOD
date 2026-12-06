"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import type { PaymentReconciliationWorkspaceDto } from "@/server/services/payment-reconciliation";

interface PaymentReconciliationPanelProps {
  readonly workspace: PaymentReconciliationWorkspaceDto;
  readonly initialReceiptId?: string | null;
  readonly initialSettlementBatchId?: string | null;
}

const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

function formatBdt(val: string | null): string {
  if (val === null) return "—";
  const neg = val.startsWith("-");
  const clean = neg ? val.slice(1) : val;
  return `${neg ? "-" : ""}৳${clean}`;
}

function formatSignedBdt(val: string | null): string {
  if (val === null) return "—";
  if (val === "0.00") return "৳0.00";
  if (val.startsWith("-")) return `-৳${val.slice(1)}`;
  return `+৳${val}`;
}

function formatBigIntPoishaAsBdt(poisha: bigint): string {
  const neg = poisha < ZERO;
  const abs = neg ? -poisha : poisha;
  const whole = abs / HUNDRED;
  const frac = (abs % HUNDRED).toString().padStart(2, "0");
  return `${neg ? "-" : ""}৳${whole.toString()}.${frac}`;
}

/**
 * Parses a positive BDT decimal string (up to 2 decimal places) strictly into
 * exact BigInt poisha without floating-point arithmetic.
 */
function parsePositiveBdtInputToPoisha(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [wholePart, fracPart = ""] = trimmed.split(".");
  const paddedFrac = fracPart.padEnd(2, "0");
  const poisha = BigInt(wholePart) * HUNDRED + BigInt(paddedFrac);
  return poisha > ZERO ? poisha : null;
}

function computeProgressPercent(confirmedStr: string, reportedStr: string): number {
  const confirmed = BigInt(confirmedStr);
  const reported = BigInt(reportedStr);
  if (reported <= ZERO) return 0;
  if (confirmed >= reported) return 100;
  return Number((confirmed * HUNDRED) / reported);
}

export function PaymentReconciliationPanel({
  workspace,
  initialReceiptId,
  initialSettlementBatchId,
}: PaymentReconciliationPanelProps) {
  const router = useRouter();

  const defaultReceiptId = useMemo(() => {
    if (
      initialReceiptId &&
      workspace.eligibleReceipts.some((r) => r.id === initialReceiptId)
    ) {
      return initialReceiptId;
    }
    if (initialSettlementBatchId) {
      const targetBatch = workspace.eligibleSettlements.find(
        (b) => b.id === initialSettlementBatchId,
      );
      if (targetBatch) {
        const matchingReceipt = workspace.eligibleReceipts.find(
          (r) =>
            r.courierId === targetBatch.courierId &&
            r.currencyCode === targetBatch.currencyCode,
        );
        if (matchingReceipt) return matchingReceipt.id;
      }
    }
    return workspace.eligibleReceipts[0]?.id ?? "";
  }, [
    initialReceiptId,
    initialSettlementBatchId,
    workspace.eligibleReceipts,
    workspace.eligibleSettlements,
  ]);

  const [selectedReceiptId, setSelectedReceiptId] =
    useState<string>(defaultReceiptId);

  const selectedReceipt = useMemo(
    () =>
      workspace.eligibleReceipts.find((r) => r.id === selectedReceiptId) ??
      null,
    [workspace.eligibleReceipts, selectedReceiptId],
  );

  const matchingSettlements = useMemo(() => {
    if (!selectedReceipt) return workspace.eligibleSettlements;
    return workspace.eligibleSettlements.filter(
      (b) =>
        b.courierId === selectedReceipt.courierId &&
        b.currencyCode === selectedReceipt.currencyCode,
    );
  }, [selectedReceipt, workspace.eligibleSettlements]);

  const [selectedSettlementId, setSelectedSettlementId] = useState<string>(
    () => {
      if (
        initialSettlementBatchId &&
        workspace.eligibleSettlements.some(
          (b) => b.id === initialSettlementBatchId,
        )
      ) {
        return initialSettlementBatchId;
      }
      return "";
    },
  );

  const effectiveSettlementId = useMemo(() => {
    if (matchingSettlements.some((b) => b.id === selectedSettlementId)) {
      return selectedSettlementId;
    }
    return matchingSettlements[0]?.id ?? "";
  }, [matchingSettlements, selectedSettlementId]);

  const selectedSettlement = useMemo(
    () =>
      matchingSettlements.find((b) => b.id === effectiveSettlementId) ?? null,
    [matchingSettlements, effectiveSettlementId],
  );

  const maxEligiblePoisha = useMemo(() => {
    if (!selectedReceipt || !selectedSettlement) return ZERO;
    const rem = BigInt(selectedReceipt.remainingPoisha);
    const awaiting = BigInt(selectedSettlement.awaitingConfirmationPoisha);
    return rem < awaiting ? rem : awaiting;
  }, [selectedReceipt, selectedSettlement]);

  const [amountBdtInput, setAmountBdtInput] = useState<string>("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successInfo, setSuccessInfo] = useState<{
    readonly allocationId: string;
    readonly auditLogId: string;
    readonly allocatedBdt: string;
    readonly batchStatus: string;
    readonly batchAwaitingConfirmationBdt: string;
    readonly receiptRemainingBdt: string;
  } | null>(null);

  const parsedAmountPoisha = useMemo(
    () => parsePositiveBdtInputToPoisha(amountBdtInput),
    [amountBdtInput],
  );

  const validationIssue = useMemo(() => {
    if (!selectedReceipt) return "Select an eligible synthetic test receipt.";
    if (!selectedSettlement)
      return "No eligible positive synthetic settlement matches this receipt's courier and currency.";
    if (!amountBdtInput.trim()) return null;
    if (parsedAmountPoisha === null) {
      return "Enter a positive BDT amount with up to 2 decimal places (e.g., 1800.00).";
    }
    if (parsedAmountPoisha > BigInt(selectedReceipt.remainingPoisha)) {
      return `Exceeds receipt unallocated balance (${formatBdt(selectedReceipt.remainingBdt)}).`;
    }
    if (
      parsedAmountPoisha > BigInt(selectedSettlement.awaitingConfirmationPoisha)
    ) {
      return `Exceeds settlement awaiting confirmation (${formatBdt(selectedSettlement.awaitingConfirmationBdt)}).`;
    }
    return null;
  }, [
    selectedReceipt,
    selectedSettlement,
    amountBdtInput,
    parsedAmountPoisha,
  ]);

  const previewAfter = useMemo(() => {
    if (!selectedReceipt || !selectedSettlement || !parsedAmountPoisha) {
      return null;
    }
    const receiptRemBefore = BigInt(selectedReceipt.remainingPoisha);
    const receiptRemAfter = receiptRemBefore - parsedAmountPoisha;
    const batchConfBefore = BigInt(selectedSettlement.confirmedReceiptsPoisha);
    const batchConfAfter = batchConfBefore + parsedAmountPoisha;
    const batchAwaitBefore = BigInt(
      selectedSettlement.awaitingConfirmationPoisha,
    );
    const batchAwaitAfter = batchAwaitBefore - parsedAmountPoisha;
    const targetStatus =
      batchAwaitAfter === ZERO ? "CONFIRMED" : "PARTIALLY_CONFIRMED";
    return {
      receiptRemAfter,
      batchConfAfter,
      batchAwaitAfter,
      targetStatus,
    };
  }, [selectedReceipt, selectedSettlement, parsedAmountPoisha]);

  function handleFillMax() {
    if (maxEligiblePoisha <= ZERO) return;
    const whole = maxEligiblePoisha / HUNDRED;
    const frac = (maxEligiblePoisha % HUNDRED).toString().padStart(2, "0");
    setAmountBdtInput(`${whole.toString()}.${frac}`);
    setErrorMsg(null);
  }

  function handleOpenConfirm(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    if (!selectedReceipt || !selectedSettlement) {
      setErrorMsg(
        "Please select both a synthetic receipt and a matching positive synthetic settlement.",
      );
      return;
    }
    if (!parsedAmountPoisha || validationIssue) {
      setErrorMsg(
        validationIssue ?? "Please enter a valid positive BDT allocation amount.",
      );
      return;
    }
    setConfirmOpen(true);
  }

  async function handleConfirmSubmit() {
    if (!selectedReceipt || !selectedSettlement || !parsedAmountPoisha) return;
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessInfo(null);

    const idempotencyKey =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `synth-alloc-${crypto.randomUUID()}`
        : `synth-alloc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    try {
      const res = await fetch("/api/receipt-allocations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          receiptId: selectedReceipt.id,
          settlementBatchId: selectedSettlement.id,
          allocatedPoisha: parsedAmountPoisha.toString(),
          idempotencyKey,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          allocation?: {
            allocationId: string;
            auditLogId: string;
            allocatedBdt: string;
            batchStatus: string;
            batchAwaitingConfirmationBdt: string;
            receiptRemainingBdt: string;
          };
        };
        error?: { code?: string; message?: string };
      } | null;

      if (!res.ok || !json?.ok || !json.data?.allocation) {
        setErrorMsg(
          json?.error?.message ??
            "Allocation could not be completed. Please verify balances and try again.",
        );
        setConfirmOpen(false);
        return;
      }

      setSuccessInfo(json.data.allocation);
      setAmountBdtInput("");
      setConfirmOpen(false);
      router.refresh();
    } catch {
      setErrorMsg("Network error while submitting allocation. Please try again.");
      setConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-[#1D4ED8]">
            Isolated Synthetic Payment Reconciliation
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#0B1B34]">
            Payment Reconciliation
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            Allocate synthetic test receipts to eligible positive synthetic
            settlement batches with exact BIGINT poisha precision and immutable
            audit trails.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/dashboard/receipts"
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            View Receipts
          </Link>
          <Link
            href="/dashboard/settlements"
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            View Settlements
          </Link>
        </div>
      </div>

      {/* Mandatory Prominent Synthetic Test Notice */}
      <div
        role="note"
        data-testid="synthetic-payment-notice"
        className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-xs leading-5 text-amber-950"
      >
        <p className="font-semibold">
          Synthetic Test Payments — Not Verified Bank Receipts
        </p>
        <p className="mt-1">{workspace.syntheticNotice}</p>
      </div>

      {/* Segregated Synthetic KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Synthetic Receipts Recorded
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]">
            {formatBdt(workspace.summary.syntheticReceiptsTotalBdt)}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-500">
            {workspace.summary.syntheticReceiptsCount} receipt
            {workspace.summary.syntheticReceiptsCount === 1 ? "" : "s"} ·
            Unallocated {formatBdt(workspace.summary.syntheticUnallocatedTotalBdt)}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Confirmed via Synthetic Allocations
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-emerald-700">
            {formatBdt(workspace.summary.syntheticAllocatedTotalBdt)}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-500">
            {workspace.summary.syntheticActiveAllocationsCount} active allocation
            {workspace.summary.syntheticActiveAllocationsCount === 1 ? "" : "s"}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Awaiting Confirmation (Positive)
          </p>
          <p className="mt-1 font-mono text-lg font-semibold text-[#1D4ED8]">
            {formatBdt(workspace.summary.syntheticAwaitingConfirmationTotalBdt)}
          </p>
          <p className="mt-0.5 text-[10px] text-slate-500">
            Of {formatBdt(workspace.summary.syntheticReportedPositiveTotalBdt)}{" "}
            reported across {workspace.summary.syntheticPositiveBatchesCount}{" "}
            positive batch
            {workspace.summary.syntheticPositiveBatchesCount === 1 ? "" : "es"}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-[11px] font-medium text-slate-500">
            Settlement Confirmation Status
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] font-semibold">
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-800">
              {workspace.summary.syntheticConfirmedBatchesCount} Confirmed
            </span>
            <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-blue-800">
              {workspace.summary.syntheticPartiallyConfirmedBatchesCount} Partial
            </span>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-700">
              {workspace.summary.syntheticOpenBatchesCount} Open
            </span>
          </div>
          <p className="mt-1 text-[10px] text-slate-400">
            Signed settlement variance is never altered by receipts
          </p>
        </div>
      </div>

      {/* Feedback Alerts */}
      {successInfo ? (
        <div
          role="status"
          data-testid="allocation-success-banner"
          className="rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs text-emerald-950"
        >
          <p className="font-semibold">
            Synthetic Receipt Allocation Confirmed ({formatBdt(successInfo.allocatedBdt)})
          </p>
          <p className="mt-1">
            Batch status is now{" "}
            <span className="font-mono font-semibold">
              {successInfo.batchStatus}
            </span>{" "}
            · Batch awaiting confirmation:{" "}
            <span className="font-mono font-semibold">
              {formatBdt(successInfo.batchAwaitingConfirmationBdt)}
            </span>{" "}
            · Receipt remaining:{" "}
            <span className="font-mono font-semibold">
              {formatBdt(successInfo.receiptRemainingBdt)}
            </span>
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-emerald-800">
            Allocation ID: {successInfo.allocationId} · Audit Log:{" "}
            {successInfo.auditLogId}
          </p>
        </div>
      ) : null}

      {errorMsg ? (
        <div
          role="alert"
          data-testid="allocation-error-banner"
          className="rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900"
        >
          <p className="font-semibold">Allocation Rejected</p>
          <p className="mt-1">{errorMsg}</p>
        </div>
      ) : null}

      {/* Allocation Form (Authorized Roles Only) */}
      {workspace.canAllocate ? (
        !workspace.syntheticPolicyAllowed ? (
          <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5 text-xs text-amber-950">
            <h2 className="text-sm font-semibold">
              Synthetic Allocation Disabled by Server Policy
            </h2>
            <p className="mt-1">
              {workspace.syntheticPolicyMessage ??
                "Synthetic test allocations are disabled in this environment or workspace."}
            </p>
          </section>
        ) : (
          <section
            data-testid="synthetic-allocation-form-section"
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#0B1B34]">
                  Allocate Synthetic Test Receipt to Positive Synthetic Settlement
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Only same-courier, same-currency SYNTHETIC_TEST pairs are
                  eligible. Allocations are immutable and atomically audited.
                </p>
              </div>
              <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                SYNTHETIC_TEST ↔ SYNTHETIC_TEST Only
              </span>
            </div>

            {workspace.eligibleReceipts.length === 0 ||
            workspace.eligibleSettlements.length === 0 ? (
              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                {workspace.eligibleReceipts.length === 0
                  ? "No unallocated synthetic test receipts are available. Record a synthetic test receipt first."
                  : "No positive synthetic test settlement batches are awaiting confirmation."}
              </div>
            ) : (
              <form
                onSubmit={handleOpenConfirm}
                className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3"
              >
                <div>
                  <label
                    htmlFor="alloc-receipt-select"
                    className="block text-xs font-medium text-slate-700"
                  >
                    1. Synthetic Test Receipt
                  </label>
                  <select
                    id="alloc-receipt-select"
                    value={selectedReceiptId}
                    onChange={(e) => {
                      setSelectedReceiptId(e.target.value);
                      setErrorMsg(null);
                    }}
                    className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
                  >
                    {workspace.eligibleReceipts.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.reference} · {r.courierDisplayName} · Avail{" "}
                        {formatBdt(r.remainingBdt)} ({r.receivedDate})
                      </option>
                    ))}
                  </select>
                  {selectedReceipt ? (
                    <p className="mt-1.5 font-mono text-[11px] text-slate-500">
                      Total {formatBdt(selectedReceipt.amountBdt)} · Allocated{" "}
                      {formatBdt(selectedReceipt.allocatedBdt)} · Remaining{" "}
                      <span className="font-semibold text-[#1D4ED8]">
                        {formatBdt(selectedReceipt.remainingBdt)}
                      </span>
                    </p>
                  ) : null}
                </div>

                <div>
                  <label
                    htmlFor="alloc-settlement-select"
                    className="block text-xs font-medium text-slate-700"
                  >
                    2. Matching Positive Synthetic Settlement
                  </label>
                  <select
                    id="alloc-settlement-select"
                    value={effectiveSettlementId}
                    onChange={(e) => {
                      setSelectedSettlementId(e.target.value);
                      setErrorMsg(null);
                    }}
                    disabled={matchingSettlements.length === 0}
                    className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none disabled:bg-slate-100"
                  >
                    {matchingSettlements.length === 0 ? (
                      <option value="">
                        No matching courier/currency positive batch
                      </option>
                    ) : (
                      matchingSettlements.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.externalBatchRef} · {b.status} · Awaiting{" "}
                          {formatBdt(b.awaitingConfirmationBdt)} (
                          {b.statementDate})
                        </option>
                      ))
                    )}
                  </select>
                  {selectedSettlement ? (
                    <p className="mt-1.5 font-mono text-[11px] text-slate-500">
                      Reported{" "}
                      {formatBdt(selectedSettlement.courierReportedSettlementBdt)}{" "}
                      · Awaiting{" "}
                      <span className="font-semibold text-[#1D4ED8]">
                        {formatBdt(selectedSettlement.awaitingConfirmationBdt)}
                      </span>{" "}
                      · Variance{" "}
                      {formatSignedBdt(selectedSettlement.signedVarianceBdt)}
                    </p>
                  ) : null}
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="alloc-amount-input"
                      className="block text-xs font-medium text-slate-700"
                    >
                      3. Allocation Amount (BDT)
                    </label>
                    <button
                      type="button"
                      onClick={handleFillMax}
                      disabled={maxEligiblePoisha <= ZERO}
                      className="text-[11px] font-medium text-[#1D4ED8] hover:underline disabled:text-slate-400"
                    >
                      Max: {formatBigIntPoishaAsBdt(maxEligiblePoisha)}
                    </button>
                  </div>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      id="alloc-amount-input"
                      type="text"
                      inputMode="decimal"
                      placeholder="e.g. 1800.00"
                      value={amountBdtInput}
                      onChange={(e) => {
                        setAmountBdtInput(e.target.value);
                        setErrorMsg(null);
                      }}
                      className="block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={
                        !selectedReceipt ||
                        !selectedSettlement ||
                        !parsedAmountPoisha ||
                        Boolean(validationIssue)
                      }
                      className="shrink-0 rounded-xl bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white hover:bg-[#152d54] disabled:cursor-not-allowed disabled:bg-slate-300"
                    >
                      Review Allocation
                    </button>
                  </div>
                  {validationIssue && amountBdtInput.trim() ? (
                    <p className="mt-1.5 text-[11px] text-rose-700">
                      {validationIssue}
                    </p>
                  ) : (
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      Converted strictly to integer poisha (no floating-point
                      rounding).
                    </p>
                  )}
                </div>
              </form>
            )}
          </section>
        )
      ) : (
        <section
          data-testid="readonly-role-notice"
          className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700"
        >
          <p className="font-semibold text-[#0B1B34]">Read-Only Access</p>
          <p className="mt-0.5">
            Your workspace role can inspect synthetic payment reconciliation
            balances and audit history, but only Owner, Admin, and Finance
            members can allocate receipts.
          </p>
        </section>
      )}

      {/* Confirmation Modal */}
      {confirmOpen && selectedReceipt && selectedSettlement && parsedAmountPoisha && previewAfter ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-alloc-title"
          data-testid="allocation-confirm-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h3
                id="confirm-alloc-title"
                className="text-base font-semibold text-[#0B1B34]"
              >
                Confirm Synthetic Receipt Allocation
              </h3>
              <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[10px] font-semibold text-amber-900">
                SYNTHETIC_TEST
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-600">
              This allocation is immutable once confirmed and is atomically
              recorded in the workspace audit trail.
            </p>

            <dl className="mt-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Receipt</dt>
                <dd className="font-mono font-semibold text-[#0B1B34]">
                  {selectedReceipt.reference} ({selectedReceipt.courierDisplayName})
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Settlement Batch</dt>
                <dd className="font-mono font-semibold text-[#0B1B34]">
                  {selectedSettlement.externalBatchRef}
                </dd>
              </div>
              <div className="flex justify-between gap-2 border-t border-slate-200 pt-2">
                <dt className="font-semibold text-slate-700">
                  Allocation Amount
                </dt>
                <dd className="font-mono font-bold text-emerald-700">
                  {formatBigIntPoishaAsBdt(parsedAmountPoisha)} (
                  {parsedAmountPoisha.toString()} poisha)
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Receipt Remaining</dt>
                <dd className="font-mono text-slate-800">
                  {formatBdt(selectedReceipt.remainingBdt)} →{" "}
                  <span className="font-semibold">
                    {formatBigIntPoishaAsBdt(previewAfter.receiptRemAfter)}
                  </span>
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Batch Awaiting Confirmation</dt>
                <dd className="font-mono text-slate-800">
                  {formatBdt(selectedSettlement.awaitingConfirmationBdt)} →{" "}
                  <span className="font-semibold">
                    {formatBigIntPoishaAsBdt(previewAfter.batchAwaitAfter)}
                  </span>
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Resulting Batch Status</dt>
                <dd className="font-mono font-semibold text-[#1D4ED8]">
                  {previewAfter.targetStatus}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">
                  Signed Settlement Variance (Unchanged)
                </dt>
                <dd className="font-mono font-semibold text-slate-700">
                  {formatSignedBdt(selectedSettlement.signedVarianceBdt)}
                </dd>
              </div>
            </dl>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmOpen(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                data-testid="confirm-allocation-submit-btn"
                onClick={handleConfirmSubmit}
                className="rounded-xl bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white hover:bg-[#152d54] disabled:bg-slate-400"
              >
                {submitting ? "Allocating..." : "Confirm Allocation"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Eligible Positive Synthetic Settlements Progress */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-[#0B1B34]">
          Positive Synthetic Settlements Awaiting Confirmation (
          {workspace.eligibleSettlements.length})
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Zero and negative settlements are excluded from positive receipt
          allocation. Signed settlement variance (Expected − Reported) is
          tracked separately from payment confirmation.
        </p>

        {workspace.eligibleSettlements.length === 0 ? (
          <p className="mt-3 text-xs text-slate-500">
            All positive synthetic settlement batches are fully confirmed, or
            none have been created yet.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2">Batch Ref</th>
                  <th className="px-3 py-2">Courier</th>
                  <th className="px-3 py-2 text-right">Expected</th>
                  <th className="px-3 py-2 text-right">Reported</th>
                  <th className="px-3 py-2 text-right">Signed Variance</th>
                  <th className="px-3 py-2 text-right">Confirmed</th>
                  <th className="px-3 py-2 text-right">Awaiting</th>
                  <th className="px-3 py-2">Progress</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {workspace.eligibleSettlements.map((b) => {
                  const pct = computeProgressPercent(
                    b.confirmedReceiptsPoisha,
                    b.courierReportedSettlementPoisha,
                  );
                  return (
                    <tr key={b.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2 font-mono">
                        <Link
                          href={`/dashboard/settlements/${b.id}`}
                          className="font-semibold text-[#1D4ED8] hover:underline"
                        >
                          {b.externalBatchRef}
                        </Link>
                      </td>
                      <td className="px-3 py-2 text-slate-700">
                        {b.courierDisplayName}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-700">
                        {formatBdt(b.expectedSettlementBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-medium text-[#0B1B34]">
                        {formatBdt(b.courierReportedSettlementBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-700">
                        {formatSignedBdt(b.signedVarianceBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700">
                        {formatBdt(b.confirmedReceiptsBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#1D4ED8]">
                        {formatBdt(b.awaitingConfirmationBdt)}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-200">
                            <div
                              className="h-full rounded-full bg-emerald-600"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="font-mono text-[10px] text-slate-600">
                            {pct}% ({b.status})
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Synthetic Allocation History & Audit Trail */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-2">
          <h2 className="text-sm font-semibold text-[#0B1B34]">
            Synthetic Allocation History ({workspace.recentAllocations.length})
          </h2>
          {workspace.recentAllocations.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">
              No synthetic test receipt allocations recorded yet.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Receipt</th>
                    <th className="px-3 py-2">Settlement Batch</th>
                    <th className="px-3 py-2">Courier</th>
                    <th className="px-3 py-2 text-right">Allocated</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {workspace.recentAllocations.map((a) => (
                    <tr key={a.id}>
                      <td className="px-3 py-2 font-mono">
                        <Link
                          href={`/dashboard/receipts/${a.receiptId}`}
                          className="text-[#1D4ED8] hover:underline"
                        >
                          {a.receiptReference}
                        </Link>
                      </td>
                      <td className="px-3 py-2 font-mono">
                        <Link
                          href={`/dashboard/settlements/${a.settlementBatchId}`}
                          className="text-[#1D4ED8] hover:underline"
                        >
                          {a.externalBatchRef}
                        </Link>
                      </td>
                      <td className="px-3 py-2 text-slate-700">
                        {a.courierDisplayName}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700">
                        {formatBdt(a.allocatedBdt)}
                      </td>
                      <td className="px-3 py-2">
                        <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                          {a.status} · SYNTHETIC
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-sm font-semibold text-[#0B1B34]">
            Audit Trail ({workspace.recentAudits.length})
          </h2>
          {workspace.recentAudits.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">
              No synthetic allocation audit entries yet.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {workspace.recentAudits.map((a) => (
                <li key={a.id} className="py-2">
                  <p className="font-mono font-semibold text-[#0B1B34]">
                    {a.action}
                  </p>
                  <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                    {a.createdAt}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
