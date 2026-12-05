"use client";

import { useAppPreferences } from "@/components/providers/app-providers";
import { formatLocaleBdtFromPoisha } from "@/lib/i18n";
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
  const { locale, t } = useAppPreferences();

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
      label: t.demo.chartExpectedLabel,
      sublabel: t.demo.chartExpectedSub,
      amount: formatLocaleBdtFromPoisha(summary.expectedSettlementPoisha, locale),
      percent: expectedPct,
      barColor: "bg-[#0B1B34] dark:bg-sky-400",
    },
    {
      label: t.demo.chartReportedLabel,
      sublabel: t.demo.chartReportedSub,
      amount: formatLocaleBdtFromPoisha(
        summary.courierReportedSettlementPoisha,
        locale,
      ),
      percent: reportedPct,
      barColor: "bg-slate-600 dark:bg-slate-400",
    },
    {
      label: t.demo.chartConfirmedLabel,
      sublabel: t.demo.chartConfirmedSub,
      amount: formatLocaleBdtFromPoisha(
        summary.merchantConfirmedReceiptsPoisha,
        locale,
      ),
      percent: confirmedPct,
      barColor: "bg-[#1D4ED8] dark:bg-blue-500",
    },
  ] as const;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-[#0D1B30]">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id="comparison-heading"
            className="text-base font-semibold text-[#0B1B34] dark:text-white"
          >
            {t.demo.chartTitle}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {t.demo.chartSubtitle}
          </p>
        </div>
        <span className="inline-flex w-fit items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
          {t.demo.chartBadge}
        </span>
      </div>

      <div className="mt-6 space-y-5">
        {rows.map((row) => (
          <div key={row.label} className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-[#0B1B34] dark:text-slate-100">
                  {row.label}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {row.sublabel}
                </p>
              </div>
              <p className="font-mono text-sm font-semibold tabular-nums text-[#0B1B34] dark:text-white">
                {row.amount}
              </p>
            </div>
            <div
              className="h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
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

      <div className="mt-6 grid grid-cols-1 gap-3 border-t border-slate-200 pt-5 sm:grid-cols-2 dark:border-slate-800">
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-900 dark:text-amber-300">
              {t.demo.chartVarianceTitle}
            </p>
            <p className="font-mono text-sm font-semibold tabular-nums text-amber-900 dark:text-amber-200">
              {formatLocaleBdtFromPoisha(summary.settlementVariancePoisha, locale)}
            </p>
          </div>
          <p className="mt-1.5 text-xs leading-5 text-amber-900/80 dark:text-amber-200/80">
            {t.demo.chartVarianceDesc}
          </p>
        </div>

        <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-4 dark:border-blue-500/30 dark:bg-blue-500/10">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8] dark:text-blue-300">
              {t.demo.chartAwaitingTitle}
            </p>
            <p className="font-mono text-sm font-semibold tabular-nums text-[#1D4ED8] dark:text-blue-200">
              {formatLocaleBdtFromPoisha(
                summary.awaitingReceiptConfirmationPoisha,
                locale,
              )}
            </p>
          </div>
          <p className="mt-1.5 text-xs leading-5 text-slate-700 dark:text-slate-300">
            {t.demo.chartAwaitingDesc}
          </p>
        </div>
      </div>
    </div>
  );
}
