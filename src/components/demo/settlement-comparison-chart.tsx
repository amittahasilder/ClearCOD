import { formatPoishaAsBdt } from "@/lib/reconciliation/calculations.ts";
import type { ReconciliationSummary } from "@/lib/reconciliation/types.ts";

interface SettlementComparisonChartProps {
  readonly summary: ReconciliationSummary;
}

function calculateWidthPercent(valuePoisha: number, baselinePoisha: number): number {
  if (baselinePoisha <= 0 || valuePoisha <= 0) {
    return 0;
  }
  const tenths = Math.min(
    1000,
    Math.round((valuePoisha * 1000) / baselinePoisha),
  );
  return tenths / 10;
}

export function SettlementComparisonChart({
  summary,
}: SettlementComparisonChartProps) {
  const baseline = Math.max(
    summary.expectedSettlementPoisha,
    summary.courierReportedSettlementPoisha,
    summary.merchantConfirmedReceiptsPoisha,
    1,
  );

  const expectedPct = calculateWidthPercent(
    summary.expectedSettlementPoisha,
    baseline,
  );
  const reportedPct = calculateWidthPercent(
    summary.courierReportedSettlementPoisha,
    baseline,
  );
  const confirmedPct = calculateWidthPercent(
    summary.merchantConfirmedReceiptsPoisha,
    baseline,
  );

  const rows = [
    {
      label: "Expected Settlement",
      sublabel: "Total COD minus delivery & return charges",
      amount: formatPoishaAsBdt(summary.expectedSettlementPoisha),
      percent: expectedPct,
      barColor: "bg-[#0B1B34]",
    },
    {
      label: "Courier-Reported Settlement",
      sublabel: "Statement total reported by sample courier",
      amount: formatPoishaAsBdt(summary.courierReportedSettlementPoisha),
      percent: reportedPct,
      barColor: "bg-slate-600",
    },
    {
      label: "Merchant-Confirmed Receipts",
      sublabel: "Deposits recorded in merchant receipt history",
      amount: formatPoishaAsBdt(summary.merchantConfirmedReceiptsPoisha),
      percent: confirmedPct,
      barColor: "bg-[#1D4ED8]",
    },
  ] as const;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id="comparison-heading"
            className="text-base font-semibold text-[#0B1B34]"
          >
            Settlement Comparison
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Visual comparison of expected settlement, courier statement total,
            and confirmed merchant receipts.
          </p>
        </div>
        <span className="inline-flex w-fit items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs text-slate-600">
          Integer poisha calculation
        </span>
      </div>

      <div className="mt-6 space-y-5">
        {rows.map((row) => (
          <div key={row.label} className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-[#0B1B34]">{row.label}</p>
                <p className="text-xs text-slate-500">{row.sublabel}</p>
              </div>
              <p className="font-mono text-sm font-semibold tabular-nums text-[#0B1B34]">
                {row.amount}
              </p>
            </div>
            <div
              className="h-3 w-full overflow-hidden rounded-full bg-slate-100"
              role="progressbar"
              aria-label={row.label}
              aria-valuenow={Math.round(row.percent)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${row.barColor}`}
                style={{ width: `${row.percent}%` }}
              />
            </div>
          </div>
        ))}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-3 border-t border-slate-200 pt-5 sm:grid-cols-2">
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-900">
              Batch-Level Settlement Variance
            </p>
            <p className="font-mono text-sm font-semibold tabular-nums text-amber-900">
              {formatPoishaAsBdt(summary.settlementVariancePoisha)}
            </p>
          </div>
          <p className="mt-1.5 text-xs leading-5 text-amber-900/80">
            Gap between Expected Settlement and Courier-Reported Settlement.
            Tracked separately from bank receipt confirmation.
          </p>
        </div>

        <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8]">
              Awaiting Receipt Confirmation
            </p>
            <p className="font-mono text-sm font-semibold tabular-nums text-[#1D4ED8]">
              {formatPoishaAsBdt(summary.awaitingReceiptConfirmationPoisha)}
            </p>
          </div>
          <p className="mt-1.5 text-xs leading-5 text-slate-700">
            Gap between Courier-Reported Settlement and Merchant-Confirmed
            Receipts. Drops to BDT 0 once reported payout receipts are recorded.
          </p>
        </div>
      </div>
    </div>
  );
}
