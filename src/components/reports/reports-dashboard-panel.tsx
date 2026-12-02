"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OrganizationRole } from "@/lib/organizations/validation";
import type { PaginationMeta } from "@/server/api/validation";
import type {
  CourierReportRowDto,
  DiscrepancyReportRowDto,
  FinancialOverviewReportDto,
  OutstandingSettlementRowDto,
  ReceiptReportRowDto,
  ReportProvenanceClass,
  SettlementReportRowDto,
  SettlementTrendPointDto,
  TrendGranularity,
  getShipmentsReport,
} from "@/server/services/reports";

type ShipmentsReportData = Awaited<ReturnType<typeof getShipmentsReport>>;

type ReportTab =
  | "overview"
  | "settlements"
  | "couriers"
  | "receipts"
  | "outstanding"
  | "discrepancies"
  | "shipments";

interface ReportsDashboardPanelProps {
  readonly role: OrganizationRole;
  readonly canReadFinancials: boolean;
  readonly canReadDiscrepancies: boolean;
  readonly canExportFinancials: boolean;
  readonly syntheticPolicyAllowed: boolean;
  readonly initialProvenance: ReportProvenanceClass;
  readonly initialOverview: FinancialOverviewReportDto | null;
  readonly initialCouriers: readonly CourierReportRowDto[];
  readonly initialShipments: ShipmentsReportData | null;
}

function formatBdt(val: string | null | undefined): string {
  if (val === null || val === undefined) return "—";
  const neg = val.startsWith("-");
  const clean = neg ? val.slice(1) : val;
  return `${neg ? "-" : ""}৳${clean}`;
}

function formatSignedBdt(val: string | null | undefined): string {
  if (val === null || val === undefined) return "—";
  if (val === "0.00") return "৳0.00";
  if (val.startsWith("-")) return `-৳${val.slice(1)}`;
  return `+৳${val}`;
}

function bigIntToChartScale(poishaStr: string | null): number {
  if (!poishaStr) return 0;
  try {
    const b = BigInt(poishaStr);
    // Display-only chart bar height scaling (exact values always shown from string DTOs)
    const num = Number(b);
    return Number.isFinite(num) ? Math.max(0, num) : 0;
  } catch {
    return 0;
  }
}

export function ReportsDashboardPanel({
  role,
  canReadFinancials,
  canReadDiscrepancies,
  canExportFinancials,
  syntheticPolicyAllowed,
  initialProvenance,
  initialOverview,
  initialCouriers,
  initialShipments,
}: ReportsDashboardPanelProps) {
  const [activeTab, setActiveTab] = useState<ReportTab>(
    canReadFinancials ? "overview" : "shipments",
  );
  const [provenance, setProvenance] =
    useState<ReportProvenanceClass>(initialProvenance);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [courierId, setCourierId] = useState("");
  const [granularity, setGranularity] = useState<TrendGranularity>("daily");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [hoveredBucket, setHoveredBucket] =
    useState<SettlementTrendPointDto | null>(null);

  const [overview, setOverview] = useState<FinancialOverviewReportDto | null>(
    initialOverview,
  );
  const [couriers, setCouriers] =
    useState<readonly CourierReportRowDto[]>(initialCouriers);
  const [settlementsRows, setSettlementsRows] = useState<
    readonly SettlementReportRowDto[]
  >([]);
  const [settlementsPag, setSettlementsPag] = useState<PaginationMeta | null>(
    null,
  );
  const [receiptsRows, setReceiptsRows] = useState<
    readonly ReceiptReportRowDto[]
  >([]);
  const [receiptsPag, setReceiptsPag] = useState<PaginationMeta | null>(null);
  const [receiptsChannels, setReceiptsChannels] = useState<
    readonly {
      paymentChannel: string;
      count: number;
      amountBdt: string;
    }[]
  >([]);
  const [outstandingRows, setOutstandingRows] = useState<
    readonly OutstandingSettlementRowDto[]
  >([]);
  const [outstandingPag, setOutstandingPag] = useState<PaginationMeta | null>(
    null,
  );
  const [outstandingSummary, setOutstandingSummary] = useState<{
    outstandingBatchCount: number;
    totalAwaitingConfirmationBdt: string;
    excludedNonPositiveBatchCount: number;
  } | null>(null);
  const [discrepancyRows, setDiscrepancyRows] = useState<
    readonly DiscrepancyReportRowDto[]
  >([]);
  const [discrepancyPag, setDiscrepancyPag] = useState<PaginationMeta | null>(
    null,
  );
  const [shipmentsData, setShipmentsData] =
    useState<ShipmentsReportData | null>(initialShipments);

  const courierOptions = useMemo(() => {
    if (overview?.couriers?.length) return overview.couriers;
    if (shipmentsData?.summary.byCourier?.length) {
      return shipmentsData.summary.byCourier.map((c) => ({
        id: c.courierId,
        code: "",
        displayName: c.courierDisplayName,
      }));
    }
    return [];
  }, [overview, shipmentsData]);

  const buildQueryParams = useCallback(
    (includePagination: boolean): URLSearchParams => {
      const qs = new URLSearchParams();
      if (activeTab !== "shipments") {
        qs.set("provenanceClass", provenance);
      }
      if (dateFrom) qs.set("dateFrom", dateFrom);
      if (dateTo) qs.set("dateTo", dateTo);
      if (courierId) qs.set("courierId", courierId);
      if (activeTab === "overview" || activeTab === "shipments") {
        qs.set("granularity", granularity);
      }
      if (search.trim()) qs.set("search", search.trim());
      if (includePagination) {
        qs.set("page", String(page));
        qs.set("limit", "15");
      }
      return qs;
    },
    [activeTab, provenance, dateFrom, dateTo, courierId, granularity, search, page],
  );

  const isInitialMountRef = useRef(true);

  useEffect(() => {
    if (isInitialMountRef.current) {
      isInitialMountRef.current = false;
      return;
    }
    let cancelled = false;
    async function run() {
      const qs = buildQueryParams(
        activeTab === "settlements" ||
          activeTab === "receipts" ||
          activeTab === "outstanding" ||
          activeTab === "discrepancies" ||
          activeTab === "shipments",
      );
      try {
        if (activeTab === "overview" && canReadFinancials) {
          const [ovRes, crRes] = await Promise.all([
            fetch(`/api/reports/overview?${qs.toString()}`),
            fetch(`/api/reports/couriers?${qs.toString()}`),
          ]);
          const ovJson = await ovRes.json();
          const crJson = await crRes.json();
          if (cancelled) return;
          if (!ovRes.ok || !ovJson.ok) {
            setErrorMsg(ovJson?.error?.message ?? "Failed to load overview report.");
          } else {
            setErrorMsg(null);
            setOverview(ovJson.data.report);
            if (crRes.ok && crJson.ok) setCouriers(crJson.data.items);
          }
        } else if (activeTab === "settlements" && canReadFinancials) {
          const res = await fetch(`/api/reports/settlements?${qs.toString()}`);
          const json = await res.json();
          if (cancelled) return;
          if (!res.ok || !json.ok) {
            setErrorMsg(json?.error?.message ?? "Failed to load settlements report.");
          } else {
            setErrorMsg(null);
            setSettlementsRows(json.data.items);
            setSettlementsPag(json.meta?.pagination ?? null);
          }
        } else if (activeTab === "couriers" && canReadFinancials) {
          const res = await fetch(`/api/reports/couriers?${qs.toString()}`);
          const json = await res.json();
          if (cancelled) return;
          if (!res.ok || !json.ok) {
            setErrorMsg(json?.error?.message ?? "Failed to load couriers report.");
          } else {
            setErrorMsg(null);
            setCouriers(json.data.items);
          }
        } else if (activeTab === "receipts" && canReadFinancials) {
          const res = await fetch(`/api/reports/receipts?${qs.toString()}`);
          const json = await res.json();
          if (cancelled) return;
          if (!res.ok || !json.ok) {
            setErrorMsg(json?.error?.message ?? "Failed to load receipts report.");
          } else {
            setErrorMsg(null);
            setReceiptsRows(json.data.items);
            setReceiptsChannels(json.data.byPaymentChannel ?? []);
            setReceiptsPag(json.meta?.pagination ?? null);
          }
        } else if (activeTab === "outstanding" && canReadFinancials) {
          const res = await fetch(`/api/reports/outstanding?${qs.toString()}`);
          const json = await res.json();
          if (cancelled) return;
          if (!res.ok || !json.ok) {
            setErrorMsg(json?.error?.message ?? "Failed to load outstanding report.");
          } else {
            setErrorMsg(null);
            setOutstandingRows(json.data.items);
            setOutstandingSummary(json.data.summary);
            setOutstandingPag(json.meta?.pagination ?? null);
          }
        } else if (
          activeTab === "discrepancies" &&
          canReadFinancials &&
          canReadDiscrepancies
        ) {
          const res = await fetch(`/api/reports/discrepancies?${qs.toString()}`);
          const json = await res.json();
          if (cancelled) return;
          if (!res.ok || !json.ok) {
            setErrorMsg(json?.error?.message ?? "Failed to load discrepancies report.");
          } else {
            setErrorMsg(null);
            setDiscrepancyRows(json.data.items);
            setDiscrepancyPag(json.meta?.pagination ?? null);
          }
        } else if (activeTab === "shipments") {
          const res = await fetch(`/api/reports/shipments?${qs.toString()}`);
          const json = await res.json();
          if (cancelled) return;
          if (!res.ok || !json.ok) {
            setErrorMsg(json?.error?.message ?? "Failed to load shipments report.");
          } else {
            setErrorMsg(null);
            setShipmentsData({
              meta: json.data.meta,
              summary: json.data.summary,
              trend: json.data.trend,
              items: json.data.items,
              pagination: json.meta?.pagination,
            });
          }
        }
      } catch {
        if (!cancelled) setErrorMsg("Network error while loading report data.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [activeTab, buildQueryParams, canReadFinancials, canReadDiscrepancies]);

  const exportReportTarget = useMemo(() => {
    if (activeTab === "overview") return "settlements";
    return activeTab;
  }, [activeTab]);

  const canExportCurrentTab =
    exportReportTarget === "shipments"
      ? true
      : exportReportTarget === "discrepancies"
        ? canReadFinancials && canReadDiscrepancies && canExportFinancials
        : canReadFinancials && canExportFinancials;

  async function handleExportCsv() {
    setExporting(true);
    setExportMsg(null);
    setErrorMsg(null);
    try {
      const qs = buildQueryParams(false);
      qs.set("report", exportReportTarget);
      const res = await fetch(`/api/reports/export?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        setErrorMsg(
          errJson?.error?.message ?? "CSV export could not be completed.",
        );
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get("content-disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disp);
      const filename = match?.[1] ?? `clearcod-report-${exportReportTarget}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportMsg(
        `Exported ${res.headers.get("x-export-row-count") ?? "0"} rows to ${filename}`,
      );
    } catch {
      setErrorMsg("Network error while exporting CSV.");
    } finally {
      setExporting(false);
    }
  }

  const tabs: readonly { id: ReportTab; label: string }[] = useMemo(() => {
    if (!canReadFinancials) {
      return [{ id: "shipments", label: "Shipments (Operational)" }];
    }
    const list: { id: ReportTab; label: string }[] = [
      { id: "overview", label: "Overview" },
      { id: "settlements", label: "Settlements" },
      { id: "couriers", label: "Couriers" },
      { id: "receipts", label: "Receipts" },
      { id: "outstanding", label: "Outstanding" },
    ];
    if (canReadDiscrepancies) {
      list.push({ id: "discrepancies", label: "Discrepancies" });
    }
    list.push({ id: "shipments", label: "Shipments (Operational)" });
    return list;
  }, [canReadFinancials, canReadDiscrepancies]);

  const trendMax = useMemo(() => {
    if (!overview?.trend?.length) return 1;
    let m = 1;
    for (const pt of overview.trend) {
      m = Math.max(
        m,
        bigIntToChartScale(pt.expectedSettlementPoisha),
        bigIntToChartScale(pt.courierReportedSettlementPoisha),
      );
    }
    return m;
  }, [overview]);

  const courierMax = useMemo(() => {
    let m = 1;
    for (const c of couriers) {
      m = Math.max(
        m,
        bigIntToChartScale(c.courierReportedSettlementPoisha),
        bigIntToChartScale(c.activeAllocatedToPositivePoisha),
      );
    }
    return m;
  }, [couriers]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-[#1D4ED8]">
            {canReadFinancials
              ? "Read-Only Financial Reports & Analytics"
              : "Operational Shipment Analytics"}
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#0B1B34]">
            Reports & Analytics
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            {canReadFinancials
              ? "Tenant-isolated, consistent-snapshot financial reporting with exact BIGINT poisha precision, provenance separation, and safe CSV exports."
              : `Operational shipment status analytics for your ${role} role. Financial totals are excluded.`}
          </p>
        </div>

        {canExportCurrentTab ? (
          <button
            type="button"
            disabled={exporting}
            data-testid="reports-export-csv-btn"
            onClick={handleExportCsv}
            className="inline-flex items-center justify-center rounded-xl bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white hover:bg-[#152d54] disabled:bg-slate-400"
          >
            {exporting
              ? "Exporting CSV..."
              : `Export ${exportReportTarget} CSV`}
          </button>
        ) : null}
      </div>

      {/* Provenance or Operational Notice */}
      {activeTab === "shipments" ? (
        <div
          role="note"
          data-testid="operational-report-notice"
          className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-700"
        >
          <p className="font-semibold text-[#0B1B34]">
            Operational Shipment Data Notice
          </p>
          <p className="mt-0.5">
            {shipmentsData?.meta.operationalNotice ??
              "Manually recorded shipment statuses reflect workspace operational entries and are not independently verified courier performance metrics."}
          </p>
        </div>
      ) : (
        <div
          role="note"
          data-testid="reports-provenance-notice"
          className={
            provenance === "SYNTHETIC_TEST"
              ? "rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-950"
              : "rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-700"
          }
        >
          <p className="font-semibold">
            {provenance === "SYNTHETIC_TEST"
              ? "Synthetic Test Financial Data — Not Verified Bank/Courier Data"
              : "Legacy Unclassified Historical Records — Not Verified Real Financial Data"}
          </p>
          <p className="mt-0.5">
            {overview?.meta.provenanceNotice ??
              "Synthetic test and legacy records are strictly separated and never combined."}
          </p>
        </div>
      )}

      {/* Report Tabs */}
      <nav
        aria-label="Report views"
        className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            data-testid={`report-tab-${t.id}`}
            onClick={() => {
              setActiveTab(t.id);
              setPage(1);
              setExportMsg(null);
            }}
            className={
              activeTab === t.id
                ? "rounded-xl bg-[#0B1B34] px-3.5 py-1.5 text-xs font-semibold text-white"
                : "rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            }
          >
            {t.label}
          </button>
        ))}
      </nav>

      {/* Filters Bar */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
          {canReadFinancials && activeTab !== "shipments" ? (
            <div>
              <label
                htmlFor="report-provenance-select"
                className="block text-[11px] font-medium text-slate-600"
              >
                Provenance
              </label>
              <select
                id="report-provenance-select"
                value={provenance}
                onChange={(e) => {
                  setProvenance(e.target.value as ReportProvenanceClass);
                  setPage(1);
                }}
                className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
              >
                <option value="LEGACY_UNCLASSIFIED">Legacy Unclassified</option>
                {syntheticPolicyAllowed ? (
                  <option value="SYNTHETIC_TEST">Synthetic Test</option>
                ) : null}
              </select>
            </div>
          ) : null}

          <div>
            <label
              htmlFor="report-date-from"
              className="block text-[11px] font-medium text-slate-600"
            >
              Date From (Asia/Dhaka)
            </label>
            <input
              id="report-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            />
          </div>

          <div>
            <label
              htmlFor="report-date-to"
              className="block text-[11px] font-medium text-slate-600"
            >
              Date To (Asia/Dhaka)
            </label>
            <input
              id="report-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            />
          </div>

          <div>
            <label
              htmlFor="report-courier-select"
              className="block text-[11px] font-medium text-slate-600"
            >
              Courier
            </label>
            <select
              id="report-courier-select"
              value={courierId}
              onChange={(e) => {
                setCourierId(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="">All Couriers</option>
              {courierOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName}
                </option>
              ))}
            </select>
          </div>

          {activeTab === "overview" || activeTab === "shipments" ? (
            <div>
              <label
                htmlFor="report-granularity-select"
                className="block text-[11px] font-medium text-slate-600"
              >
                Trend Granularity
              </label>
              <select
                id="report-granularity-select"
                value={granularity}
                onChange={(e) =>
                  setGranularity(e.target.value as TrendGranularity)
                }
                className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
            </div>
          ) : (
            <div>
              <label
                htmlFor="report-search-input"
                className="block text-[11px] font-medium text-slate-600"
              >
                Search Ref
              </label>
              <input
                id="report-search-input"
                type="text"
                placeholder="Batch / Receipt / CN..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
              />
            </div>
          )}

          <div className="flex items-end">
            <button
              type="button"
              onClick={() => {
                setDateFrom("");
                setDateTo("");
                setCourierId("");
                setSearch("");
                setPage(1);
              }}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Reset Filters
            </button>
          </div>
        </div>
      </section>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900"
        >
          {errorMsg}
        </div>
      ) : null}

      {exportMsg ? (
        <div
          role="status"
          data-testid="reports-export-success"
          className="rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs text-emerald-950"
        >
          {exportMsg}
        </div>
      ) : null}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-xs text-slate-500">
          Loading consistent snapshot report...
        </div>
      ) : null}

      {/* OVERVIEW TAB */}
      {!loading && activeTab === "overview" && canReadFinancials && overview ? (
        <div className="space-y-6">
          {/* KPI Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-[11px] font-medium text-slate-500">
                Expected Settlement
              </p>
              <p
                data-testid="kpi-expected-settlement"
                className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]"
              >
                {overview.settlements.isCompleteExpected
                  ? formatBdt(overview.settlements.completeExpectedSettlementBdt)
                  : "Incomplete"}
              </p>
              <p className="mt-0.5 text-[10px] text-slate-500">
                {overview.settlements.isCompleteExpected
                  ? `${overview.settlements.batchCount} batches (complete)`
                  : `Partial: ${formatBdt(overview.settlements.partialExpectedSettlementBdt)} (${overview.settlements.missingExpectedBatchCount} missing)`}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-[11px] font-medium text-slate-500">
                Courier Reported Settlement
              </p>
              <p
                data-testid="kpi-reported-settlement"
                className="mt-1 font-mono text-lg font-semibold text-[#0B1B34]"
              >
                {formatBdt(overview.settlements.courierReportedSettlementBdt)}
              </p>
              <p className="mt-0.5 text-[10px] text-slate-500">
                Signed Variance:{" "}
                <span className="font-mono font-semibold">
                  {formatSignedBdt(
                    overview.settlements.isCompleteExpected
                      ? overview.settlements.completeSignedVarianceBdt
                      : overview.settlements.partialSignedVarianceBdt,
                  )}
                </span>
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-[11px] font-medium text-slate-500">
                Active Allocated Receipts (Current)
              </p>
              <p
                data-testid="kpi-allocated-receipts"
                className="mt-1 font-mono text-lg font-semibold text-emerald-700"
              >
                {formatBdt(overview.settlements.activeAllocatedToPositiveBdt)}
              </p>
              <p className="mt-0.5 text-[10px] text-slate-500">
                Recorded Receipts: {formatBdt(overview.receipts.recordedReceiptsBdt)} ·
                Unallocated: {formatBdt(overview.receipts.unallocatedReceiptBalanceBdt)}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-[11px] font-medium text-slate-500">
                Awaiting Confirmation (Positive Only)
              </p>
              <p
                data-testid="kpi-awaiting-confirmation"
                className="mt-1 font-mono text-lg font-semibold text-[#1D4ED8]"
              >
                {formatBdt(overview.settlements.awaitingConfirmationBdt)}
              </p>
              <p className="mt-0.5 text-[10px] text-slate-500">
                Progress:{" "}
                {overview.settlements.allocationProgressPercent !== null
                  ? `${overview.settlements.allocationProgressPercent}%`
                  : "N/A"}{" "}
                of {formatBdt(overview.settlements.eligiblePositiveReportedBdt)}
              </p>
            </div>
          </div>

          {/* Receipt Allocation Progress Bar */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#0B1B34]">
                  Positive Settlement Confirmation Progress
                </h2>
                <p className="text-[11px] text-slate-500">
                  Denominator: {overview.settlements.allocationProgressDenominator}
                </p>
              </div>
              <span className="font-mono text-sm font-semibold text-[#1D4ED8]">
                {overview.settlements.allocationProgressPercent !== null
                  ? `${overview.settlements.allocationProgressPercent}%`
                  : "—"}
              </span>
            </div>
            <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-[#1D4ED8] transition-all"
                style={{
                  width: `${Math.min(100, Number(overview.settlements.allocationProgressPercent ?? 0))}%`,
                }}
              />
            </div>
            <p className="mt-2 text-[10px] text-slate-500">
              {overview.meta.balanceSemantics}
            </p>
          </section>

          {/* Charts Row */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Expected vs Reported Trend SVG Chart */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#0B1B34]">
                    Expected vs. Courier Reported Settlement Trend
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Cohort by statement_date ({overview.meta.granularity})
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[10px]">
                  <span className="flex items-center gap-1">
                    <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#0B1B34]" />
                    Expected
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#1D4ED8]" />
                    Reported
                  </span>
                </div>
              </div>

              {overview.trend.length === 0 ? (
                <p className="mt-6 text-xs text-slate-500">
                  No settlement batches found for this provenance and filter range.
                </p>
              ) : (
                <div className="mt-4">
                  <svg
                    role="img"
                    aria-label="Expected versus courier reported settlement trend chart"
                    viewBox={`0 0 ${Math.max(320, overview.trend.length * 64)} 180`}
                    className="h-48 w-full"
                  >
                    <desc>
                      Grouped bar chart comparing independently expected
                      settlement against courier reported settlement by{" "}
                      {overview.meta.granularity} statement_date buckets.
                    </desc>
                    {overview.trend.map((pt, idx) => {
                      const x = 16 + idx * 64;
                      const expH = Math.round(
                        (bigIntToChartScale(pt.expectedSettlementPoisha) /
                          trendMax) *
                          130,
                      );
                      const repH = Math.round(
                        (bigIntToChartScale(pt.courierReportedSettlementPoisha) /
                          trendMax) *
                          130,
                      );
                      return (
                        <g
                          key={pt.bucketDate}
                          tabIndex={0}
                          onMouseEnter={() => setHoveredBucket(pt)}
                          onFocus={() => setHoveredBucket(pt)}
                          className="cursor-pointer outline-none"
                        >
                          <rect
                            x={x}
                            y={145 - expH}
                            width={18}
                            height={Math.max(2, expH)}
                            rx={3}
                            fill="#0B1B34"
                          />
                          <rect
                            x={x + 21}
                            y={145 - repH}
                            width={18}
                            height={Math.max(2, repH)}
                            rx={3}
                            fill="#1D4ED8"
                          />
                          <text
                            x={x + 20}
                            y={165}
                            textAnchor="middle"
                            fontSize="9"
                            fill="#475569"
                          >
                            {pt.bucketDate.slice(5)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                  {hoveredBucket ? (
                    <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700">
                      <span className="font-semibold text-[#0B1B34]">
                        {hoveredBucket.bucketDate}
                      </span>{" "}
                      · Expected {formatBdt(hoveredBucket.expectedSettlementBdt)}{" "}
                      · Reported{" "}
                      {formatBdt(hoveredBucket.courierReportedSettlementBdt)} ·
                      Variance{" "}
                      {formatSignedBdt(hoveredBucket.signedVarianceBdt)}
                    </div>
                  ) : (
                    <p className="mt-2 text-[10px] text-slate-400">
                      Hover or focus any bar to inspect exact BDT totals.
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Courier Comparison Chart */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-[#0B1B34]">
                Courier Comparison (Reported vs. Allocated)
              </h2>
              <p className="text-[11px] text-slate-500">
                Exact courier-wise totals within the selected provenance
              </p>

              {couriers.length === 0 ? (
                <p className="mt-6 text-xs text-slate-500">
                  No courier activity recorded for this filter.
                </p>
              ) : (
                <div className="mt-4 space-y-3">
                  {couriers.slice(0, 8).map((c) => {
                    const repPct = Math.round(
                      (bigIntToChartScale(c.courierReportedSettlementPoisha) /
                        courierMax) *
                        100,
                    );
                    const allocPct = Math.round(
                      (bigIntToChartScale(c.activeAllocatedToPositivePoisha) /
                        courierMax) *
                        100,
                    );
                    return (
                      <div key={c.courierId} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-[#0B1B34]">
                            {c.courierDisplayName}
                          </span>
                          <span className="font-mono text-[11px] text-slate-600">
                            Rep {formatBdt(c.courierReportedSettlementBdt)} ·
                            Alloc {formatBdt(c.activeAllocatedToPositiveBdt)}
                          </span>
                        </div>
                        <div className="space-y-1">
                          <div className="h-2 w-full rounded-full bg-slate-100">
                            <div
                              className="h-2 rounded-full bg-[#0B1B34]"
                              style={{ width: `${Math.max(2, repPct)}%` }}
                            />
                          </div>
                          <div className="h-2 w-full rounded-full bg-slate-100">
                            <div
                              className="h-2 rounded-full bg-emerald-600"
                              style={{ width: `${allocPct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Discrepancy Review Summary (Authorized roles only) */}
          {overview.discrepancyAccessGranted && overview.discrepancies ? (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#0B1B34]">
                    Active Discrepancy Review Summary
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Active non-superseded cases from ACTIVE reconciliation snapshots only
                  </p>
                </div>
                <Link
                  href="/dashboard/discrepancies"
                  className="text-xs font-medium text-[#1D4ED8] hover:underline"
                >
                  Open Discrepancy Queue →
                </Link>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[10px] text-slate-500">Active Cases</p>
                  <p className="mt-0.5 font-mono text-base font-semibold text-[#0B1B34]">
                    {overview.discrepancies.activeCasesCount}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[10px] text-slate-500">Open</p>
                  <p className="mt-0.5 font-mono text-base font-semibold text-amber-700">
                    {overview.discrepancies.openCasesCount}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[10px] text-slate-500">In Review</p>
                  <p className="mt-0.5 font-mono text-base font-semibold text-[#1D4ED8]">
                    {overview.discrepancies.inReviewCasesCount}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[10px] text-slate-500">Reviewed</p>
                  <p className="mt-0.5 font-mono text-base font-semibold text-emerald-700">
                    {overview.discrepancies.reviewedCasesCount}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[10px] text-slate-500">Signed Variance</p>
                  <p className="mt-0.5 font-mono text-base font-semibold text-[#0B1B34]">
                    {formatSignedBdt(overview.discrepancies.totalSignedVarianceBdt)}
                  </p>
                </div>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {/* SETTLEMENTS TAB */}
      {!loading && activeTab === "settlements" && canReadFinancials ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-sm font-semibold text-[#0B1B34]">
            Settlement Analysis ({settlementsPag?.total ?? settlementsRows.length})
          </h2>
          {settlementsRows.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">
              No settlement batches match the current filters.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Batch Ref</th>
                    <th className="px-3 py-2">Courier</th>
                    <th className="px-3 py-2">Statement Date</th>
                    <th className="px-3 py-2 text-right">Expected</th>
                    <th className="px-3 py-2 text-right">Reported</th>
                    <th className="px-3 py-2 text-right">Signed Variance</th>
                    <th className="px-3 py-2 text-right">Allocated</th>
                    <th className="px-3 py-2 text-right">Awaiting</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {settlementsRows.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2 font-mono">
                        <Link
                          href={`/dashboard/settlements/${r.id}`}
                          className="text-[#1D4ED8] hover:underline"
                        >
                          {r.externalBatchRef}
                        </Link>
                      </td>
                      <td className="px-3 py-2">{r.courierDisplayName}</td>
                      <td className="px-3 py-2 font-mono">{r.statementDate}</td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatBdt(r.expectedSettlementBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-medium">
                        {formatBdt(r.courierReportedSettlementBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatSignedBdt(r.signedVarianceBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-emerald-700">
                        {formatBdt(r.activeAllocatedBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[#1D4ED8]">
                        {formatBdt(r.awaitingConfirmationBdt)}
                      </td>
                      <td className="px-3 py-2">{r.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* COURIERS TAB */}
      {!loading && activeTab === "couriers" && canReadFinancials ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-sm font-semibold text-[#0B1B34]">
            Courier-Wise Financial Analysis ({couriers.length})
          </h2>
          {couriers.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">No couriers found.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Courier</th>
                    <th className="px-3 py-2 text-right">Batches</th>
                    <th className="px-3 py-2 text-right">Expected</th>
                    <th className="px-3 py-2 text-right">Reported</th>
                    <th className="px-3 py-2 text-right">Signed Variance</th>
                    <th className="px-3 py-2 text-right">Allocated</th>
                    <th className="px-3 py-2 text-right">Awaiting</th>
                    <th className="px-3 py-2 text-right">Alloc %</th>
                    <th className="px-3 py-2 text-right">Receipts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {couriers.map((c) => (
                    <tr key={c.courierId}>
                      <td className="px-3 py-2 font-medium text-[#0B1B34]">
                        {c.courierDisplayName}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {c.batchCount}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatBdt(c.expectedSettlementBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-medium">
                        {formatBdt(c.courierReportedSettlementBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatSignedBdt(c.signedVarianceBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-emerald-700">
                        {formatBdt(c.activeAllocatedToPositiveBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[#1D4ED8]">
                        {formatBdt(c.awaitingConfirmationBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {c.allocationProgressPercent !== null
                          ? `${c.allocationProgressPercent}%`
                          : "—"}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatBdt(c.recordedReceiptsBdt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* RECEIPTS TAB */}
      {!loading && activeTab === "receipts" && canReadFinancials ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#0B1B34]">
              Receipt & Allocation Analysis ({receiptsPag?.total ?? receiptsRows.length})
            </h2>
            <div className="flex flex-wrap gap-2 text-[11px]">
              {receiptsChannels.map((ch) => (
                <span
                  key={ch.paymentChannel}
                  className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono"
                >
                  {ch.paymentChannel}: {ch.count} ({formatBdt(ch.amountBdt)})
                </span>
              ))}
            </div>
          </div>
          {receiptsRows.length === 0 ? (
            <p className="text-xs text-slate-500">
              No receipts match the current filters.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Receipt Ref</th>
                    <th className="px-3 py-2">Courier</th>
                    <th className="px-3 py-2">Received Date</th>
                    <th className="px-3 py-2">Channel</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2 text-right">Allocated</th>
                    <th className="px-3 py-2 text-right">Unallocated</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {receiptsRows.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2 font-mono">
                        <Link
                          href={`/dashboard/receipts/${r.id}`}
                          className="text-[#1D4ED8] hover:underline"
                        >
                          {r.reference}
                        </Link>
                      </td>
                      <td className="px-3 py-2">{r.courierDisplayName}</td>
                      <td className="px-3 py-2 font-mono">{r.receivedDate}</td>
                      <td className="px-3 py-2">{r.paymentChannel}</td>
                      <td className="px-3 py-2 text-right font-mono font-medium">
                        {formatBdt(r.amountBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-emerald-700">
                        {formatBdt(r.allocatedBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[#1D4ED8]">
                        {formatBdt(r.unallocatedBdt)}
                      </td>
                      <td className="px-3 py-2">{r.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* OUTSTANDING TAB */}
      {!loading && activeTab === "outstanding" && canReadFinancials ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#0B1B34]">
                Outstanding Settlement Confirmation (
                {outstandingSummary?.outstandingBatchCount ?? outstandingRows.length})
              </h2>
              <p className="text-[11px] text-slate-500">
                Positive settlements only · Total awaiting:{" "}
                <span className="font-mono font-semibold text-[#1D4ED8]">
                  {formatBdt(outstandingSummary?.totalAwaitingConfirmationBdt)}
                </span>{" "}
                · Non-positive excluded:{" "}
                {outstandingSummary?.excludedNonPositiveBatchCount ?? 0}
              </p>
            </div>
          </div>
          {outstandingRows.length === 0 ? (
            <p className="text-xs text-slate-500">
              No positive settlements are awaiting confirmation.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Batch Ref</th>
                    <th className="px-3 py-2">Courier</th>
                    <th className="px-3 py-2">Statement Date</th>
                    <th className="px-3 py-2">Aging</th>
                    <th className="px-3 py-2 text-right">Reported</th>
                    <th className="px-3 py-2 text-right">Allocated</th>
                    <th className="px-3 py-2 text-right">Awaiting</th>
                    <th className="px-3 py-2 text-right">Signed Variance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {outstandingRows.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2 font-mono">
                        <Link
                          href={`/dashboard/settlements/${r.id}`}
                          className="text-[#1D4ED8] hover:underline"
                        >
                          {r.externalBatchRef}
                        </Link>
                      </td>
                      <td className="px-3 py-2">{r.courierDisplayName}</td>
                      <td className="px-3 py-2 font-mono">{r.statementDate}</td>
                      <td className="px-3 py-2 font-mono text-slate-600">
                        {r.daysSinceStatement}d ({r.agingBucket})
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatBdt(r.courierReportedSettlementBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-emerald-700">
                        {formatBdt(r.activeAllocatedBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#1D4ED8]">
                        {formatBdt(r.awaitingConfirmationBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatSignedBdt(r.signedVarianceBdt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* DISCREPANCIES TAB */}
      {!loading &&
      activeTab === "discrepancies" &&
      canReadFinancials &&
      canReadDiscrepancies ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-sm font-semibold text-[#0B1B34]">
            Discrepancy Analysis ({discrepancyPag?.total ?? discrepancyRows.length})
          </h2>
          {discrepancyRows.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">
              No active non-superseded discrepancy cases match the current filters.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Consignment</th>
                    <th className="px-3 py-2">Statement</th>
                    <th className="px-3 py-2">Courier</th>
                    <th className="px-3 py-2">Classification</th>
                    <th className="px-3 py-2">Review Status</th>
                    <th className="px-3 py-2 text-right">Expected</th>
                    <th className="px-3 py-2 text-right">Reported</th>
                    <th className="px-3 py-2 text-right">Signed Variance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {discrepancyRows.map((d) => (
                    <tr key={d.id}>
                      <td className="px-3 py-2 font-mono">
                        <Link
                          href={`/dashboard/discrepancies/${d.id}`}
                          className="text-[#1D4ED8] hover:underline"
                        >
                          {d.consignmentRef}
                        </Link>
                      </td>
                      <td className="px-3 py-2 font-mono">{d.statementRef}</td>
                      <td className="px-3 py-2">{d.courierDisplayName}</td>
                      <td className="px-3 py-2">{d.classification}</td>
                      <td className="px-3 py-2">{d.reviewStatus}</td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatBdt(d.expectedNetBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatBdt(d.courierReportedNetBdt)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {formatSignedBdt(d.signedVarianceBdt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* OPERATIONAL SHIPMENTS TAB (ZERO FINANCIAL FIELDS) */}
      {!loading && activeTab === "shipments" && shipmentsData ? (
        <div className="space-y-6" data-testid="operational-shipments-report">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-[#0B1B34]">
                Shipment Status Breakdown ({shipmentsData.summary.totalShipments})
              </h2>
              <p className="text-[11px] text-slate-500">
                Denominator: {shipmentsData.summary.shareDenominator}
              </p>
              {shipmentsData.summary.byStatus.length === 0 ? (
                <p className="mt-4 text-xs text-slate-500">
                  No shipments found in this date range.
                </p>
              ) : (
                <div className="mt-4 space-y-2.5">
                  {shipmentsData.summary.byStatus.map((s) => (
                    <div key={s.status} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-medium text-[#0B1B34]">
                          {s.status}
                        </span>
                        <span className="font-mono text-slate-600">
                          {s.count} ({s.sharePercent ?? "0.00"}%)
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100">
                        <div
                          className="h-2 rounded-full bg-[#1D4ED8]"
                          style={{
                            width: `${Math.min(100, Number(s.sharePercent ?? 0))}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-[#0B1B34]">
                Courier Operational Counts
              </h2>
              {shipmentsData.summary.byCourier.length === 0 ? (
                <p className="mt-4 text-xs text-slate-500">
                  No courier shipment counts available.
                </p>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Courier</th>
                        <th className="px-3 py-2 text-right">Total</th>
                        <th className="px-3 py-2 text-right">Delivered</th>
                        <th className="px-3 py-2 text-right">Returned</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {shipmentsData.summary.byCourier.map((c) => (
                        <tr key={c.courierId}>
                          <td className="px-3 py-2 font-medium text-[#0B1B34]">
                            {c.courierDisplayName}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">
                            {c.totalCount}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-emerald-700">
                            {c.deliveredCount}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-amber-700">
                            {c.returnedCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h2 className="text-sm font-semibold text-[#0B1B34]">
              Operational Shipments Table ({shipmentsData.pagination?.total ?? shipmentsData.items.length})
            </h2>
            {shipmentsData.items.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500">
                No shipments match the current filters.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold uppercase text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Consignment ID</th>
                      <th className="px-3 py-2">Courier</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Dispatch Date</th>
                      <th className="px-3 py-2">Status Date</th>
                      <th className="px-3 py-2">Route Zone</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shipmentsData.items.map((s) => (
                      <tr key={s.id}>
                        <td className="px-3 py-2 font-mono">{s.consignmentId}</td>
                        <td className="px-3 py-2">{s.courierDisplayName}</td>
                        <td className="px-3 py-2">{s.status}</td>
                        <td className="px-3 py-2 font-mono">{s.dispatchDate}</td>
                        <td className="px-3 py-2 font-mono">
                          {s.statusDate ?? "—"}
                        </td>
                        <td className="px-3 py-2">{s.routeZone ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}

      {/* Simple Pagination Footer for Paginated Tabs */}
      {!loading &&
      (activeTab === "settlements" ||
        activeTab === "receipts" ||
        activeTab === "outstanding" ||
        activeTab === "discrepancies" ||
        activeTab === "shipments") ? (() => {
        const pag =
          activeTab === "settlements"
            ? settlementsPag
            : activeTab === "receipts"
              ? receiptsPag
              : activeTab === "outstanding"
                ? outstandingPag
                : activeTab === "discrepancies"
                  ? discrepancyPag
                  : shipmentsData?.pagination ?? null;
        if (!pag || pag.totalPages <= 1) return null;
        return (
          <div className="flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {pag.page} of {pag.totalPages} ({pag.total} total)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!pag.hasPreviousPage}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!pag.hasNextPage}
                onClick={() => setPage((p) => p + 1)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        );
      })() : null}
    </div>
  );
}
