"use client";

import Link from "next/link";
import { useState } from "react";

import {
  DISCREPANCY_REASON_CATEGORIES,
  DISCREPANCY_REASON_LABELS,
  type DiscrepancyClassification,
  type DiscrepancyReasonCategory,
  type DiscrepancyReviewAction,
  type DiscrepancyReviewStatus,
} from "@/lib/reconciliation/engine/discrepancy-classifier";
import type { DiscrepancyCaseDetailDto } from "@/lib/reconciliation/engine/types";

interface DiscrepancyDetailPanelProps {
  readonly initialDiscrepancy: DiscrepancyCaseDetailDto;
  readonly canReview: boolean;
}

const CLASSIFICATION_LABELS: Record<DiscrepancyClassification, string> = {
  POSITIVE_VARIANCE: "Positive Variance",
  NEGATIVE_VARIANCE: "Negative Variance",
  EXPECTED_AMOUNT_UNAVAILABLE: "Expected Unavailable",
  REPORTED_AMOUNT_UNAVAILABLE: "Reported Unavailable",
  REVIEW_REQUIRED: "Review Required",
};

function statusBadgeClass(status: DiscrepancyReviewStatus): string {
  switch (status) {
    case "OPEN":
      return "border-amber-300 bg-amber-50 text-amber-950";
    case "IN_REVIEW":
      return "border-blue-300 bg-blue-50 text-[#1D4ED8]";
    case "REVIEWED":
      return "border-emerald-300 bg-emerald-50 text-emerald-900";
  }
}

function formatNullableBdt(
  bdt: string | null,
  missingLabel = "Unavailable",
): string {
  if (bdt === null) return missingLabel;
  const isNeg = bdt.startsWith("-");
  const unsigned = isNeg ? bdt.slice(1) : bdt;
  const [whole, frac = "00"] = unsigned.split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const suffix = frac === "00" ? "" : `.${frac}`;
  return isNeg ? `-BDT ${formatted}${suffix}` : `BDT ${formatted}${suffix}`;
}

function formatSignedVarianceBdt(bdt: string | null): string {
  if (bdt === null) return "Unavailable";
  if (bdt === "0.00") return "BDT 0";
  if (bdt.startsWith("-")) return formatNullableBdt(bdt);
  return `+${formatNullableBdt(bdt)}`;
}

function makeClientRequestId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function DiscrepancyDetailPanel({
  initialDiscrepancy,
  canReview,
}: DiscrepancyDetailPanelProps) {
  const [discrepancy, setDiscrepancy] =
    useState<DiscrepancyCaseDetailDto>(initialDiscrepancy);
  const [selectedCategory, setSelectedCategory] = useState<string>(
    initialDiscrepancy.reasonCategory,
  );
  const [noteInput, setNoteInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  async function reloadCase() {
    setSubmitting(true);
    setError(null);
    setStaleConflict(false);
    try {
      const res = await fetch(`/api/discrepancies/${discrepancy.id}`, {
        method: "GET",
        credentials: "same-origin",
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { discrepancy?: DiscrepancyCaseDetailDto };
        error?: { message?: string };
      } | null;

      if (res.ok && payload?.ok && payload.data?.discrepancy) {
        setDiscrepancy(payload.data.discrepancy);
        setSelectedCategory(payload.data.discrepancy.reasonCategory);
        setSuccessMsg("Reloaded latest discrepancy state.");
      } else {
        setError(payload?.error?.message || "Unable to reload discrepancy.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function submitAction(action: DiscrepancyReviewAction) {
    if (!canReview || submitting || discrepancy.isSuperseded) return;
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    setStaleConflict(false);

    try {
      const body: Record<string, unknown> = {
        action,
        rowVersion: discrepancy.rowVersion,
      };
      if (selectedCategory) {
        body.reasonCategory = selectedCategory;
      }
      if (noteInput.trim()) {
        body.note = noteInput.trim();
      }

      const res = await fetch(`/api/discrepancies/${discrepancy.id}/review`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-request-id": makeClientRequestId("disc-rev"),
        },
        body: JSON.stringify(body),
      });

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { discrepancy?: DiscrepancyCaseDetailDto };
        error?: { code?: string; message?: string };
      } | null;

      if (!res.ok || !payload?.ok || !payload.data?.discrepancy) {
        if (payload?.error?.code === "STALE_ROW_VERSION") {
          setStaleConflict(true);
        }
        setError(
          payload?.error?.message ||
            "Unable to update discrepancy review status.",
        );
        return;
      }

      setDiscrepancy(payload.data.discrepancy);
      setSelectedCategory(payload.data.discrepancy.reasonCategory);
      setNoteInput("");
      setSuccessMsg(
        `Review action ${action} recorded at rowVersion ${payload.data.discrepancy.rowVersion}.`,
      );
    } catch {
      setError("Network error while submitting discrepancy review.");
    } finally {
      setSubmitting(false);
    }
  }

  const ev = discrepancy.calculationEvidence;

  return (
    <div className="space-y-6">
      {/* Mandatory Synthetic Test & Non-Financial Review Banner */}
      <div
        role="region"
        aria-label="Synthetic discrepancy detail notice"
        className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-xs text-amber-950 shadow-xs space-y-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold uppercase tracking-wider text-amber-900">
            Synthetic Test Results — Evidence-Backed Review Case
          </p>
          <span className="rounded-full border border-amber-400 bg-amber-100 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-amber-950">
            TEST-ONLY • IMMUTABLE CALCULATION EVIDENCE
          </span>
        </div>
        <p className="leading-5 text-amber-900">
          {discrepancy.varianceInterpretationNotice}{" "}
          {discrepancy.reviewNonFinancialNotice}
        </p>
      </div>

      {/* Case Header */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Link
              href="/dashboard/discrepancies"
              className="text-xs font-medium text-[#1D4ED8] hover:underline"
            >
              ← Back to Discrepancy Queue
            </Link>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-xl font-semibold text-[#0B1B34]">
                Consignment {discrepancy.consignmentRef}
              </h2>
              <span
                className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(discrepancy.reviewStatus)}`}
              >
                {discrepancy.reviewStatus}
              </span>
              {discrepancy.isSuperseded && (
                <span className="inline-flex rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                  SUPERSEDED
                </span>
              )}
              <span className="font-mono text-xs text-slate-500">
                rowVersion v{discrepancy.rowVersion}
              </span>
            </div>
            <p className="mt-1 font-mono text-xs text-slate-500">
              Statement: {discrepancy.statementRef} • Courier:{" "}
              {discrepancy.courier.displayName} • Snapshot Run #
              {discrepancy.reconciliationRunNumber}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/dashboard/reconciliation/runs/${discrepancy.reconciliationRunId}`}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0B1B34] hover:bg-slate-50"
            >
              View Snapshot #{discrepancy.reconciliationRunNumber} →
            </Link>
            {discrepancy.matchedShipmentId && (
              <Link
                href={`/dashboard/shipments/${discrepancy.matchedShipmentId}`}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] hover:bg-slate-50"
              >
                View Shipment →
              </Link>
            )}
          </div>
        </div>

        {/* Summary KPI Strip */}
        <dl className="grid grid-cols-1 gap-3 border-t border-slate-200 pt-4 text-xs sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="text-slate-500">Classification</dt>
            <dd className="mt-1 font-semibold text-[#0B1B34]">
              {CLASSIFICATION_LABELS[discrepancy.classification]}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="text-slate-500">Expected Net</dt>
            <dd className="mt-1 font-mono text-base font-bold text-[#0B1B34]">
              {formatNullableBdt(discrepancy.expectedNetBdt)}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="text-slate-500">Courier-Reported Net</dt>
            <dd className="mt-1 font-mono text-base font-bold text-[#1D4ED8]">
              {formatNullableBdt(discrepancy.courierReportedNetBdt)}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="text-slate-500">Signed Variance</dt>
            <dd className="mt-1 font-mono text-base font-bold text-[#0B1B34]">
              {formatSignedVarianceBdt(discrepancy.signedVarianceBdt)}
            </dd>
          </div>
        </dl>
      </section>

      {/* Immutable Calculation Evidence */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
            Frozen Snapshot Evidence
          </p>
          <h3 className="mt-1 text-base font-semibold text-[#0B1B34]">
            Independent Expected vs Courier-Reported Inputs
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            {ev.explanation} (Rule: {ev.ruleProviderId} v{ev.ruleVersion}
            {ev.ruleCode ? ` • ${ev.ruleCode}` : ""})
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Independent Merchant Expected (Ship v
              {ev.matchedShipmentRowVersion ?? "—"} / Order v
              {ev.merchantOrderRowVersion ?? "—"})
            </p>
            <dl className="mt-2.5 grid grid-cols-2 gap-2 font-mono text-[11px]">
              <dt className="text-slate-500">Merchant Status:</dt>
              <dd className="text-right text-[#0B1B34]">
                {ev.merchantShipmentStatus ?? "MISSING"}
              </dd>
              <dt className="text-slate-500">Route Zone:</dt>
              <dd className="text-right text-[#0B1B34]">
                {ev.merchantRouteZone ?? "MISSING"}
              </dd>
              <dt className="text-slate-500">Expected COD:</dt>
              <dd className="text-right text-[#0B1B34]">
                {formatNullableBdt(ev.independentExpected.expectedCodBdt)}
              </dd>
              <dt className="text-slate-500">Expected Delivery Fee:</dt>
              <dd className="text-right text-[#0B1B34]">
                {formatNullableBdt(
                  ev.independentExpected.expectedDeliveryFeeBdt,
                )}
              </dd>
              <dt className="text-slate-500">Expected Return Fee:</dt>
              <dd className="text-right text-[#0B1B34]">
                {formatNullableBdt(ev.independentExpected.expectedReturnFeeBdt)}
              </dd>
              <dt className="text-slate-500">Expected Other Charges:</dt>
              <dd className="text-right text-[#0B1B34]">
                {formatNullableBdt(
                  ev.independentExpected.expectedOtherFeeBdt,
                  "Not Applicable (null)",
                )}
              </dd>
              <dt className="text-slate-500">Authorized Adjustment:</dt>
              <dd className="text-right text-[#0B1B34]">
                {formatNullableBdt(
                  ev.independentExpected.authorizedAdjustmentBdt,
                  "None (null)",
                )}
              </dd>
              <dt className="font-semibold text-[#0B1B34]">Expected Net:</dt>
              <dd className="text-right font-semibold text-[#0B1B34]">
                {formatNullableBdt(ev.independentExpected.expectedNetBdt)}
              </dd>
            </dl>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Courier-Reported CSV Source Row #{ev.sourceRowNumber}
            </p>
            <dl className="mt-2.5 grid grid-cols-2 gap-2 font-mono text-[11px]">
              <dt className="text-slate-500">Reported Status:</dt>
              <dd className="text-right text-slate-700">
                {ev.courierReportedStatus}
              </dd>
              <dt className="text-slate-500">Settlement Date:</dt>
              <dd className="text-right text-slate-700">{ev.settlementDate}</dd>
              <dt className="text-slate-500">Reported Gross COD:</dt>
              <dd className="text-right text-slate-700">
                {formatNullableBdt(ev.courierReported.grossCodBdt)}
              </dd>
              <dt className="text-slate-500">Reported Delivery Fee:</dt>
              <dd className="text-right text-slate-700">
                {formatNullableBdt(ev.courierReported.deliveryFeeBdt)}
              </dd>
              <dt className="text-slate-500">Reported Return Fee:</dt>
              <dd className="text-right text-slate-700">
                {formatNullableBdt(ev.courierReported.returnFeeBdt)}
              </dd>
              <dt className="text-slate-500">Reported Other Charges:</dt>
              <dd className="text-right text-slate-700">
                {formatNullableBdt(
                  ev.courierReported.otherFeeBdt,
                  "Missing (null)",
                )}
              </dd>
              <dt className="text-slate-500">Reported Adjustment:</dt>
              <dd className="text-right text-slate-700">
                {formatNullableBdt(
                  ev.courierReported.adjustmentBdt,
                  "Missing (null)",
                )}
              </dd>
              <dt className="font-semibold text-[#1D4ED8]">Reported Net:</dt>
              <dd className="text-right font-semibold text-[#1D4ED8]">
                {formatNullableBdt(ev.courierReported.netSettlementBdt)}
              </dd>
            </dl>
          </div>
        </div>

        {ev.missingInputReasons.length > 0 && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
            <p className="font-semibold">Missing-Input Evidence Reasons</p>
            <ul className="mt-1 list-disc pl-5 space-y-0.5">
              {ev.missingInputReasons.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-[11px] text-slate-600 space-y-1">
          <p className="font-semibold text-[#0B1B34]">
            Detected Evidence Reason:{" "}
            {DISCREPANCY_REASON_LABELS[
              discrepancy.detectedReasonCategory as DiscrepancyReasonCategory
            ] ?? discrepancy.detectedReasonCategory}
          </p>
          <p className="break-all font-mono text-[10px] text-slate-500">
            Business Event Key: {discrepancy.businessEventKey} • Snapshot Input
            Fingerprint: {discrepancy.runProvenance.inputFingerprint}
          </p>
        </div>
      </section>

      {/* Review Workflow Controls */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Audited Workflow State Machine
            </p>
            <h3 className="mt-1 text-base font-semibold text-[#0B1B34]">
              Discrepancy Review Actions
            </h3>
          </div>
          <span className="font-mono text-xs text-slate-500">
            Optimistic Lock: v{discrepancy.rowVersion}
          </span>
        </div>

        {discrepancy.isSuperseded ? (
          <div className="rounded-xl border border-slate-300 bg-slate-50 p-4 text-xs text-slate-700">
            <span className="font-semibold text-[#0B1B34]">
              Historical Superseded Case:
            </span>{" "}
            A newer reconciliation snapshot superseded this case on{" "}
            {discrepancy.supersededAt
              ? new Date(discrepancy.supersededAt).toLocaleString()
              : "a later run"}
            . Its calculation evidence and review history are frozen permanently.
          </div>
        ) : !canReview ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
            Your workspace role has read-only access to this discrepancy case.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="discrepancy-reason-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Documented Reason Category
                </label>
                <div className="mt-1.5 flex items-center gap-2">
                  <select
                    id="discrepancy-reason-select"
                    value={selectedCategory}
                    disabled={
                      submitting || discrepancy.reviewStatus === "REVIEWED"
                    }
                    onChange={(e) => setSelectedCategory(e.target.value)}
                    className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none disabled:bg-slate-100"
                  >
                    {DISCREPANCY_REASON_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {DISCREPANCY_REASON_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                  {discrepancy.reviewStatus !== "REVIEWED" && (
                    <button
                      type="button"
                      disabled={
                        submitting ||
                        selectedCategory === discrepancy.reasonCategory
                      }
                      onClick={() => void submitAction("UPDATE_CATEGORY")}
                      className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                    >
                      Save Category
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="discrepancy-review-note"
                  className="block text-xs font-medium text-slate-700"
                >
                  Review Note (Required to Complete Review or Reopen • Max 1000
                  chars)
                </label>
                <textarea
                  id="discrepancy-review-note"
                  rows={3}
                  maxLength={1000}
                  value={noteInput}
                  disabled={submitting}
                  onChange={(e) => setNoteInput(e.target.value)}
                  placeholder={
                    discrepancy.reviewStatus === "REVIEWED"
                      ? "Document why this reviewed discrepancy case is being reopened (min 5 characters)..."
                      : "Document factual investigation notes based on courier statement and merchant records..."
                  }
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none disabled:bg-slate-100"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {discrepancy.reviewStatus === "OPEN" && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void submitAction("START_REVIEW")}
                  className="rounded-lg bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  Start Review
                </button>
              )}

              {discrepancy.reviewStatus !== "REVIEWED" && (
                <>
                  <button
                    type="button"
                    disabled={submitting || noteInput.trim().length < 3}
                    onClick={() => void submitAction("ADD_NOTE")}
                    className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-[#0B1B34] hover:bg-slate-50 disabled:opacity-45"
                  >
                    Add Review Note
                  </button>
                  <button
                    type="button"
                    disabled={submitting || noteInput.trim().length < 5}
                    onClick={() => void submitAction("MARK_REVIEWED")}
                    className="rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-45"
                  >
                    Mark as Reviewed
                  </button>
                </>
              )}

              {discrepancy.reviewStatus === "REVIEWED" && (
                <button
                  type="button"
                  disabled={submitting || noteInput.trim().length < 5}
                  onClick={() => void submitAction("REOPEN")}
                  className="rounded-lg border border-amber-400 bg-amber-100 px-4 py-2 text-xs font-semibold text-amber-950 hover:bg-amber-200 disabled:opacity-45"
                >
                  Reopen Case (Returns to OPEN)
                </button>
              )}
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900"
          >
            <span>{error}</span>
            {staleConflict && (
              <button
                type="button"
                onClick={() => void reloadCase()}
                className="rounded-lg bg-rose-800 px-3 py-1.5 font-semibold text-white hover:bg-rose-900"
              >
                Reload Latest Version
              </button>
            )}
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900"
          >
            {successMsg}
          </div>
        )}
      </section>

      {/* Append-Only Immutable Review History */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
            Immutable Audit Trail
          </p>
          <h3 className="mt-1 text-base font-semibold text-[#0B1B34]">
            Review Event History ({discrepancy.reviewEvents.length})
          </h3>
        </div>

        <ol className="divide-y divide-slate-200 text-xs">
          {discrepancy.reviewEvents.map((evItem) => (
            <li key={evItem.id} className="py-3.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#0B1B34]">
                    {evItem.eventType}
                  </span>
                  <span className="font-mono text-[11px] text-slate-600">
                    {evItem.fromStatus ? `${evItem.fromStatus} → ` : ""}
                    <span className="font-semibold text-[#0B1B34]">
                      {evItem.toStatus}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-500">
                    •{" "}
                    {DISCREPANCY_REASON_LABELS[
                      evItem.toReasonCategory as DiscrepancyReasonCategory
                    ] ?? evItem.toReasonCategory}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  v{evItem.caseRowVersion} •{" "}
                  {new Date(evItem.createdAt).toLocaleString()}
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                Actor: {evItem.actor.fullName ?? evItem.actor.userId}
              </p>
              {evItem.note && (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-[#0B1B34]">
                  {evItem.note}
                </p>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
