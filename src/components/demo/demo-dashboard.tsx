"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { AddReceiptForm } from "@/components/demo/add-receipt-form";
import { SettlementComparisonChart } from "@/components/demo/settlement-comparison-chart";
import {
  calculateReconciliationSummary,
  calculateShipmentNetPoisha,
  filterShipments,
  formatPoishaAsBdt,
} from "@/lib/reconciliation/calculations.ts";
import { generateReconciliationCsv } from "@/lib/reconciliation/csv-export.ts";
import { createInitialDemoState } from "@/lib/reconciliation/fixtures.ts";
import type {
  DemoDashboardState,
  ReceiptFormInput,
  ShipmentFilterStatus,
} from "@/lib/reconciliation/types.ts";
import {
  addReceiptToDemoState,
  resetDemoState,
} from "@/lib/reconciliation/validation.ts";

const SIDEBAR_SECTIONS = [
  { label: "Overview", href: "#overview" },
  { label: "Comparison", href: "#comparison" },
  { label: "Shipments", href: "#shipments" },
  { label: "Variance Details", href: "#variance" },
  { label: "Receipt History", href: "#receipts" },
  { label: "Add Receipt", href: "#add-receipt" },
] as const;

const SHIPMENT_FILTERS: readonly ShipmentFilterStatus[] = [
  "All",
  "Delivered",
  "Returned",
];

export function DemoDashboard() {
  const [demoState, setDemoState] = useState<DemoDashboardState>(() =>
    createInitialDemoState(),
  );
  const [statusFilter, setStatusFilter] = useState<ShipmentFilterStatus>("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [showCalculationDetails, setShowCalculationDetails] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [formResetKey, setFormResetKey] = useState(0);
  const mobileNavButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!mobileNavOpen) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMobileNavOpen(false);
        mobileNavButtonRef.current?.focus();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileNavOpen]);

  const summary = calculateReconciliationSummary(
    demoState.batch,
    demoState.receipts,
  );
  const visibleShipments = filterShipments(
    demoState.batch.shipments,
    statusFilter,
    searchQuery,
  );

  const visibleShipmentsNetPoisha = visibleShipments.reduce(
    (sum, shipment) => sum + calculateShipmentNetPoisha(shipment),
    0,
  );

  function handleAddReceipt(input: ReceiptFormInput) {
    const result = addReceiptToDemoState(demoState, input);
    if (!result.ok) {
      return { ok: false, fieldErrors: result.fieldErrors };
    }

    setDemoState(result.nextState);
    setFeedbackMessage(
      `Recorded simulated receipt ${result.receipt.reference} for ${formatPoishaAsBdt(
        result.receipt.amountPoisha,
      )}.`,
    );
    return { ok: true };
  }

  function handleResetDemo() {
    setDemoState(resetDemoState());
    setStatusFilter("All");
    setSearchQuery("");
    setFormResetKey((prev) => prev + 1);
    setFeedbackMessage(
      "Demo restored to the original synthetic settlement batch (1 initial receipt of BDT 1,800).",
    );
  }

  function handleExportCsv() {
    const csvContent = generateReconciliationCsv(
      demoState.batch,
      demoState.receipts,
    );
    const blob = new Blob([csvContent], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${demoState.batch.batchId.toLowerCase()}-reconciliation.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);

    setFeedbackMessage(
      `Exported ${demoState.batch.batchId.toLowerCase()}-reconciliation.csv with current totals and ${demoState.receipts.length} receipt(s).`,
    );
  }

  return (
    <div id="top" className="flex min-h-screen flex-col bg-slate-50 text-[#0B1B34]">
      <a
        href="#demo-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-[#0B1B34] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white"
      >
        Skip to dashboard content
      </a>

      {/* Synthetic Demo Notice Bar */}
      <div className="border-b border-blue-200 bg-blue-50 px-4 py-2 text-center text-xs font-medium text-[#0B1B34] sm:px-6">
        <span className="font-semibold text-[#1D4ED8]">SYNTHETIC DEMO:</span>{" "}
        Fictional consignments and courier rates for illustration only. Changes
        are stored in memory and reset when the page is refreshed.
      </div>

      {/* Responsive Dashboard Header */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              ref={mobileNavButtonRef}
              type="button"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              aria-expanded={mobileNavOpen}
              aria-controls="demo-mobile-nav"
              aria-label={
                mobileNavOpen
                  ? "Close dashboard navigation"
                  : "Open dashboard navigation"
              }
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] lg:hidden"
            >
              {mobileNavOpen ? (
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M5 5L15 15M15 5L5 15"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M3.5 5.5H16.5M3.5 10H16.5M3.5 14.5H16.5"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </button>

            <Link
              href="/"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] sm:gap-2"
              aria-label="ClearCOD Homepage"
            >
              <span
                className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#0B1B34] text-white sm:h-8 sm:w-8"
                aria-hidden="true"
              >
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                  <rect
                    x="2.5"
                    y="3.5"
                    width="15"
                    height="13"
                    rx="2.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  />
                  <path
                    d="M6.5 10.25L8.9 12.6L13.75 7.5"
                    stroke="#60A5FA"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-[#0B1B34] sm:text-base">
                Clear<span className="text-[#1D4ED8]">COD</span>
              </span>
            </Link>

            <span className="hidden whitespace-nowrap rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 sm:inline-flex">
              Interactive Demo
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <Link
              href="/"
              className="hidden whitespace-nowrap items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] md:inline-flex"
            >
              Back to Homepage
            </Link>

            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex whitespace-nowrap items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:px-3"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                className="hidden sm:inline"
              >
                <path
                  d="M8 2.5V10M8 10L5 7M8 10L11 7M3 12.5H13"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Export CSV</span>
            </button>

            <button
              type="button"
              onClick={handleResetDemo}
              aria-label="Reset demo to initial synthetic data"
              className="inline-flex whitespace-nowrap items-center gap-1.5 rounded-lg bg-[#0B1B34] px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:px-3"
            >
              <span>
                Reset<span className="hidden sm:inline"> Demo</span>
              </span>
            </button>
          </div>
        </div>

        {/* Mobile Section Drawer */}
        {mobileNavOpen && (
          <nav
            id="demo-mobile-nav"
            aria-label="Mobile dashboard sections"
            className="border-t border-slate-200 bg-white px-4 py-3 lg:hidden"
          >
            <ul className="space-y-1">
              {SIDEBAR_SECTIONS.map((item) => (
                <li key={item.href}>
                  <a
                    href={item.href}
                    onClick={() => setMobileNavOpen(false)}
                    className="block rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 hover:text-[#0B1B34]"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
              <li className="border-t border-slate-200 pt-2">
                <Link
                  href="/"
                  onClick={() => setMobileNavOpen(false)}
                  className="block rounded-lg px-3 py-2 text-sm font-medium text-[#1D4ED8] hover:bg-blue-50"
                >
                  Back to Homepage
                </Link>
              </li>
            </ul>
          </nav>
        )}
      </header>

      {/* Main Layout: Sidebar + Dashboard Content */}
      <div className="mx-auto flex w-full max-w-7xl flex-1 gap-8 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {/* Desktop Sidebar */}
        <aside className="hidden w-56 shrink-0 lg:block">
          <div className="sticky top-24 space-y-6">
            <nav aria-label="Dashboard sections">
              <p className="px-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Reconciliation
              </p>
              <ul className="mt-2 space-y-1">
                {SIDEBAR_SECTIONS.map((item) => (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      className="block rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-white hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                    >
                      {item.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Active Sample Batch
              </p>
              <p className="mt-1.5 font-mono text-xs font-semibold text-[#0B1B34]">
                {demoState.batch.batchId}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {demoState.batch.courierLabel}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {demoState.batch.periodLabel}
              </p>
              <div className="mt-3 border-t border-slate-200 pt-3">
                <Link
                  href="/"
                  className="text-xs font-medium text-[#1D4ED8] hover:underline"
                >
                  ← Back to Homepage
                </Link>
              </div>
            </div>
          </div>
        </aside>

        {/* Main Workspace */}
        <main id="demo-main" className="min-w-0 flex-1 space-y-8">
          {/* Batch Title Header */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
                Synthetic Settlement Batch · {demoState.batch.batchId}
              </p>
              <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#0B1B34] sm:text-3xl">
                COD Reconciliation Dashboard
              </h1>
              <p className="mt-1.5 text-sm text-slate-600">
                {demoState.batch.courierLabel} · Statement date{" "}
                <span className="font-mono">{demoState.batch.statementDate}</span>
              </p>
            </div>

            <button
              type="button"
              aria-expanded={showCalculationDetails}
              aria-controls="calculation-details-panel"
              onClick={() => setShowCalculationDetails((prev) => !prev)}
              className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              <span>
                {showCalculationDetails
                  ? "Hide Calculation Details"
                  : "Inspect Calculation Details"}
              </span>
            </button>
          </div>

          {/* Live Feedback Banner */}
          {feedbackMessage && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center justify-between gap-4 rounded-xl border border-blue-200 bg-blue-50/80 px-4 py-3 text-sm text-[#0B1B34]"
            >
              <p>{feedbackMessage}</p>
              <button
                type="button"
                onClick={() => setFeedbackMessage(null)}
                className="shrink-0 rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-white/70 hover:text-[#0B1B34]"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Section 1: Settlement Overview Cards */}
          <section
            id="overview"
            aria-labelledby="overview-heading"
            className="scroll-mt-24 space-y-4"
          >
            <h2 id="overview-heading" className="sr-only">
              Settlement Overview
            </h2>

            {/* Primary 4 Reconciliation Cards */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Expected Settlement
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#0B1B34]">
                  {formatPoishaAsBdt(summary.expectedSettlementPoisha)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  COD ({formatPoishaAsBdt(summary.totalCodCollectedPoisha)}) minus
                  charges ({formatPoishaAsBdt(summary.totalCourierChargesPoisha)})
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Courier-Reported Settlement
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#0B1B34]">
                  {formatPoishaAsBdt(summary.courierReportedSettlementPoisha)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Fictional statement net payout total
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Merchant-Confirmed Receipts
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#1D4ED8]">
                  {formatPoishaAsBdt(summary.merchantConfirmedReceiptsPoisha)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Across {demoState.receipts.length}{" "}
                  {demoState.receipts.length === 1 ? "receipt" : "receipts"}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Awaiting Receipt Confirmation
                </p>
                <p
                  className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${
                    summary.awaitingReceiptConfirmationPoisha === 0
                      ? "text-emerald-700"
                      : "text-[#0B1B34]"
                  }`}
                >
                  {formatPoishaAsBdt(summary.awaitingReceiptConfirmationPoisha)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Courier-reported minus confirmed receipts
                </p>
              </div>
            </div>

            {/* Secondary 4 Component Cards (COD, Charges, Batch Variance) */}
            <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
                <p className="text-xs font-medium text-slate-500">
                  Total COD Collected
                </p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0B1B34]">
                  {formatPoishaAsBdt(summary.totalCodCollectedPoisha)}
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
                <p className="text-xs font-medium text-slate-500">
                  Total Delivery Charges
                </p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0B1B34]">
                  {formatPoishaAsBdt(summary.totalDeliveryChargesPoisha)}
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
                <p className="text-xs font-medium text-slate-500">
                  Total Return Charges
                </p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#0B1B34]">
                  {formatPoishaAsBdt(summary.totalReturnChargesPoisha)}
                </p>
              </div>

              <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3.5">
                <p className="text-xs font-semibold text-amber-900">
                  Settlement Variance (Batch)
                </p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-amber-900">
                  {formatPoishaAsBdt(summary.settlementVariancePoisha)}
                </p>
              </div>
            </div>

            {/* Collapsible Calculation Details Panel */}
            {showCalculationDetails && (
              <div
                id="calculation-details-panel"
                className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6"
              >
                <h3 className="text-sm font-semibold text-[#0B1B34]">
                  Calculation Breakdown (Integer Poisha Ledger)
                </h3>
                <p className="mt-1 text-xs text-slate-600">
                  Every dashboard metric is derived from shared domain functions
                  using integer poisha (100 poisha = 1 BDT) to eliminate
                  floating-point rounding drift.
                </p>

                <dl className="mt-4 divide-y divide-slate-200 text-sm">
                  <div className="flex flex-col justify-between gap-1 py-2.5 sm:flex-row sm:items-center">
                    <dt className="text-slate-600">
                      1. Total COD Collected (sum of all {summary.totalShipmentsCount} consignments)
                    </dt>
                    <dd className="font-mono text-xs font-semibold tabular-nums text-[#0B1B34] sm:text-sm">
                      {formatPoishaAsBdt(summary.totalCodCollectedPoisha)}{" "}
                      <span className="font-normal text-slate-500">
                        ({summary.totalCodCollectedPoisha.toLocaleString("en-US")} poisha)
                      </span>
                    </dd>
                  </div>

                  <div className="flex flex-col justify-between gap-1 py-2.5 sm:flex-row sm:items-center">
                    <dt className="text-slate-600">
                      2. Total Fictional Charges (Delivery {formatPoishaAsBdt(summary.totalDeliveryChargesPoisha)} + Return{" "}
                      {formatPoishaAsBdt(summary.totalReturnChargesPoisha)})
                    </dt>
                    <dd className="font-mono text-xs font-semibold tabular-nums text-[#0B1B34] sm:text-sm">
                      {formatPoishaAsBdt(summary.totalCourierChargesPoisha)}{" "}
                      <span className="font-normal text-slate-500">
                        ({summary.totalCourierChargesPoisha.toLocaleString("en-US")} poisha)
                      </span>
                    </dd>
                  </div>

                  <div className="flex flex-col justify-between gap-1 py-2.5 sm:flex-row sm:items-center">
                    <dt className="text-slate-600">
                      3. Expected Settlement (COD Collected − Total Charges)
                    </dt>
                    <dd className="font-mono text-xs font-semibold tabular-nums text-[#0B1B34] sm:text-sm">
                      {formatPoishaAsBdt(summary.expectedSettlementPoisha)}{" "}
                      <span className="font-normal text-slate-500">
                        ({summary.expectedSettlementPoisha.toLocaleString("en-US")} poisha)
                      </span>
                    </dd>
                  </div>

                  <div className="flex flex-col justify-between gap-1 py-2.5 sm:flex-row sm:items-center">
                    <dt className="text-slate-600">
                      4. Settlement Variance (Expected − Courier-Reported{" "}
                      {formatPoishaAsBdt(summary.courierReportedSettlementPoisha)})
                    </dt>
                    <dd className="font-mono text-xs font-semibold tabular-nums text-amber-900 sm:text-sm">
                      {formatPoishaAsBdt(summary.settlementVariancePoisha)}{" "}
                      <span className="font-normal text-slate-500">
                        ({summary.settlementVariancePoisha.toLocaleString("en-US")} poisha)
                      </span>
                    </dd>
                  </div>

                  <div className="flex flex-col justify-between gap-1 py-2.5 sm:flex-row sm:items-center">
                    <dt className="text-slate-600">
                      5. Awaiting Receipt Confirmation (Courier-Reported − Confirmed Receipts{" "}
                      {formatPoishaAsBdt(summary.merchantConfirmedReceiptsPoisha)})
                    </dt>
                    <dd className="font-mono text-xs font-semibold tabular-nums text-[#1D4ED8] sm:text-sm">
                      {formatPoishaAsBdt(summary.awaitingReceiptConfirmationPoisha)}{" "}
                      <span className="font-normal text-slate-500">
                        ({summary.awaitingReceiptConfirmationPoisha.toLocaleString("en-US")} poisha)
                      </span>
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </section>

          {/* Section 2: Settlement Comparison Visualization */}
          <section
            id="comparison"
            aria-labelledby="comparison-heading"
            className="scroll-mt-24"
          >
            <SettlementComparisonChart summary={summary} />
          </section>

          {/* Section 3: Shipment Records Table with Status Filters & Search */}
          <section
            id="shipments"
            aria-labelledby="shipments-heading"
            className="scroll-mt-24 overflow-hidden rounded-2xl border border-slate-200 bg-white"
          >
            <div className="flex flex-col gap-4 border-b border-slate-200 p-5 sm:p-6">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2
                    id="shipments-heading"
                    className="text-base font-semibold text-[#0B1B34]"
                  >
                    Shipment Records
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Synthetic consignments in {demoState.batch.batchId} using
                    fictional delivery and return rates.
                  </p>
                </div>
                <span className="text-xs font-medium text-slate-500">
                  Showing {visibleShipments.length} of {summary.totalShipmentsCount}{" "}
                  consignments
                </span>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                {/* Working Status Filters */}
                <div
                  className="flex flex-wrap items-center gap-2"
                  role="group"
                  aria-label="Filter shipments by status"
                >
                  {SHIPMENT_FILTERS.map((filter) => {
                    const count =
                      filter === "All"
                        ? summary.totalShipmentsCount
                        : filter === "Delivered"
                          ? summary.deliveredCount
                          : summary.returnedCount;
                    const active = statusFilter === filter;

                    return (
                      <button
                        key={filter}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setStatusFilter(filter)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                          active
                            ? "bg-[#0B1B34] text-white"
                            : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-[#0B1B34]"
                        }`}
                      >
                        <span>{filter}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                            active
                              ? "bg-white/15 text-white"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Working Shipment Search */}
                <div className="relative flex w-full items-center sm:w-72">
                  <label htmlFor="shipment-search" className="sr-only">
                    Search shipments by consignment ID, order reference, zone, or
                    note
                  </label>
                  <input
                    id="shipment-search"
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Search DEMO-S001, zone, status..."
                    className="block w-full rounded-lg border border-slate-300 bg-white py-1.5 pr-14 pl-3.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20"
                  />
                  {searchQuery.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      aria-label="Clear shipment search"
                      className="absolute right-2 rounded px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <caption className="sr-only">
                  Synthetic shipment records for {demoState.batch.batchId}
                </caption>
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    <th scope="col" className="px-5 py-3">
                      Consignment
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Zone (Sample)
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      COD Collected
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Delivery Charge
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Return Charge
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      Expected Net
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {visibleShipments.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-10 text-center">
                        <p className="text-sm font-medium text-[#0B1B34]">
                          No shipments match your current filter or search.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setStatusFilter("All");
                            setSearchQuery("");
                          }}
                          className="mt-3 inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-[#0B1B34] hover:bg-slate-50"
                        >
                          Clear Shipment Filters
                        </button>
                      </td>
                    </tr>
                  ) : (
                    visibleShipments.map((shipment) => {
                      const netPoisha = calculateShipmentNetPoisha(shipment);
                      return (
                        <tr
                          key={shipment.consignmentId}
                          className="hover:bg-slate-50/70"
                        >
                          <td className="px-5 py-3.5">
                            <p className="font-mono text-xs font-semibold text-[#0B1B34]">
                              {shipment.consignmentId}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500">
                              {shipment.orderRef}
                            </p>
                          </td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                                shipment.status === "Delivered"
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                  : "border-slate-200 bg-slate-100 text-slate-700"
                              }`}
                            >
                              {shipment.status}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 text-xs text-slate-600">
                            <p className="font-medium text-slate-700">
                              {shipment.routeZone}
                            </p>
                            <p className="text-slate-500">{shipment.statusDate}</p>
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[#0B1B34]">
                            {formatPoishaAsBdt(shipment.codCollectedPoisha)}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                            {formatPoishaAsBdt(shipment.deliveryChargePoisha)}
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                            {formatPoishaAsBdt(shipment.returnChargePoisha)}
                          </td>
                          <td className="px-5 py-3.5 text-right font-mono font-semibold tabular-nums text-[#0B1B34]">
                            {formatPoishaAsBdt(netPoisha)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                {visibleShipments.length > 0 && (
                  <tfoot>
                    <tr className="border-t border-slate-200 bg-slate-50/90 text-xs font-semibold text-[#0B1B34]">
                      <td colSpan={6} className="px-5 py-3">
                        Displayed Shipments Expected Net ({visibleShipments.length}{" "}
                        {visibleShipments.length === 1 ? "row" : "rows"})
                      </td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">
                        {formatPoishaAsBdt(visibleShipmentsNetPoisha)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            <div className="border-t border-slate-200 bg-slate-50/70 px-5 py-3 text-xs text-slate-600">
              Batch-level settlement variance (
              {formatPoishaAsBdt(summary.settlementVariancePoisha)}) is intentionally
              not assigned to any individual shipment because supporting
              courier-side line-item records are not present.
            </div>
          </section>

          {/* Section 4: Settlement Variance Details */}
          <section
            id="variance"
            aria-labelledby="variance-heading"
            className="scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6"
          >
            <div className="max-w-3xl">
              <h2
                id="variance-heading"
                className="text-base font-semibold text-[#0B1B34]"
              >
                Settlement Variance &amp; Receipt Status Details
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                ClearCOD separates statement-level variance from pending bank
                receipt confirmation so finance teams review each issue with
                evidence rather than assumptions.
              </p>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
              <article className="rounded-xl border border-amber-200 bg-amber-50/50 p-5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-amber-950">
                    1. Batch-Level Settlement Variance
                  </h3>
                  <span className="font-mono text-base font-semibold tabular-nums text-amber-900">
                    {formatPoishaAsBdt(summary.settlementVariancePoisha)}
                  </span>
                </div>
                <p className="mt-2 text-xs leading-5 text-slate-700">
                  Expected Settlement (
                  <span className="font-mono font-medium">
                    {formatPoishaAsBdt(summary.expectedSettlementPoisha)}
                  </span>
                  ) minus Courier-Reported Settlement (
                  <span className="font-mono font-medium">
                    {formatPoishaAsBdt(summary.courierReportedSettlementPoisha)}
                  </span>
                  ).
                </p>
                <ul className="mt-3 space-y-1.5 text-xs leading-5 text-slate-700">
                  <li>
                    • Held strictly at the batch level—never assigned to{" "}
                    <span className="font-mono">DEMO-S001</span>,{" "}
                    <span className="font-mono">DEMO-S002</span>, or{" "}
                    <span className="font-mono">DEMO-S003</span> without
                    supporting itemization.
                  </li>
                  <li>
                    • Treated as an unverified statement difference requiring
                    courier statement review, not as lost, stolen, or
                    guaranteed recoverable funds.
                  </li>
                  <li>
                    • Remains{" "}
                    <span className="font-mono font-medium">
                      {formatPoishaAsBdt(summary.settlementVariancePoisha)}
                    </span>{" "}
                    even after all reported settlement receipts are confirmed.
                  </li>
                </ul>
              </article>

              <article className="rounded-xl border border-blue-200 bg-blue-50/40 p-5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#0B1B34]">
                    2. Awaiting Receipt Confirmation
                  </h3>
                  <span className="font-mono text-base font-semibold tabular-nums text-[#1D4ED8]">
                    {formatPoishaAsBdt(summary.awaitingReceiptConfirmationPoisha)}
                  </span>
                </div>
                <p className="mt-2 text-xs leading-5 text-slate-700">
                  Courier-Reported Settlement (
                  <span className="font-mono font-medium">
                    {formatPoishaAsBdt(summary.courierReportedSettlementPoisha)}
                  </span>
                  ) minus Merchant-Confirmed Receipts (
                  <span className="font-mono font-medium">
                    {formatPoishaAsBdt(summary.merchantConfirmedReceiptsPoisha)}
                  </span>
                  ).
                </p>
                <ul className="mt-3 space-y-1.5 text-xs leading-5 text-slate-700">
                  <li>
                    • Represents the remaining reported payout not yet matched
                    against confirmed merchant bank or settlement deposits.
                  </li>
                  <li>
                    • Decreases immediately when you record a simulated receipt
                    below and reaches{" "}
                    <span className="font-mono font-medium">BDT 0</span> once
                    the full{" "}
                    <span className="font-mono font-medium">
                      {formatPoishaAsBdt(summary.courierReportedSettlementPoisha)}
                    </span>{" "}
                    is confirmed.
                  </li>
                  <li>
                    • Fictional rates shown here are for demo modeling only and
                    do not represent real courier pricing.
                  </li>
                </ul>
              </article>
            </div>
          </section>

          {/* Section 5 & 6: Receipt History + Add Receipt Form */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            {/* Receipt History */}
            <section
              id="receipts"
              aria-labelledby="receipts-heading"
              className="scroll-mt-24 overflow-hidden rounded-2xl border border-slate-200 bg-white xl:col-span-7"
            >
              <div className="border-b border-slate-200 p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2
                      id="receipts-heading"
                      className="text-base font-semibold text-[#0B1B34]"
                    >
                      Receipt History
                    </h2>
                    <p className="mt-1 text-sm text-slate-600">
                      Merchant-confirmed payout deposits recorded for this
                      sample batch.
                    </p>
                  </div>
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs font-medium text-slate-700">
                    {demoState.receipts.length}{" "}
                    {demoState.receipts.length === 1 ? "entry" : "entries"}
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse text-left text-sm">
                  <caption className="sr-only">
                    Confirmed merchant receipts for {demoState.batch.batchId}
                  </caption>
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
                      <th scope="col" className="px-5 py-3">
                        Reference
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Date
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Details
                      </th>
                      <th scope="col" className="px-5 py-3 text-right">
                        Amount
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80">
                    {demoState.receipts.map((receipt) => (
                      <tr key={receipt.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 align-top">
                          <p className="font-mono text-xs font-semibold text-[#0B1B34]">
                            {receipt.reference}
                          </p>
                          <span className="mt-1 inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                            {receipt.isInitialSample
                              ? "Initial sample"
                              : "Simulated entry"}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 align-top font-mono text-xs text-slate-600">
                          {receipt.receivedDate}
                        </td>
                        <td className="px-4 py-3.5 align-top text-xs text-slate-600">
                          <p className="font-medium text-slate-700">
                            {receipt.channel}
                          </p>
                          <p className="mt-0.5 text-slate-500">{receipt.note}</p>
                        </td>
                        <td className="px-5 py-3.5 align-top text-right font-mono font-semibold tabular-nums text-[#0B1B34]">
                          {formatPoishaAsBdt(receipt.amountPoisha)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-slate-200 bg-slate-50/90 text-xs font-semibold text-[#0B1B34]">
                      <td colSpan={3} className="px-5 py-3">
                        Total Merchant-Confirmed Receipts
                      </td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-[#1D4ED8]">
                        {formatPoishaAsBdt(
                          summary.merchantConfirmedReceiptsPoisha,
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>

            {/* Add Simulated Receipt Form */}
            <section
              id="add-receipt"
              aria-labelledby="add-receipt-heading"
              className="scroll-mt-24 xl:col-span-5"
            >
              <AddReceiptForm
                key={formResetKey}
                remainingUnconfirmedPoisha={
                  summary.awaitingReceiptConfirmationPoisha
                }
                onAddReceipt={handleAddReceipt}
              />
            </section>
          </div>
        </main>
      </div>

      {/* Footer */}
      <footer className="mt-8 border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-6 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>
            ClearCOD Synthetic Demo · No database, authentication, payments, or
            live courier integrations connected.
          </p>
          <div className="flex items-center gap-4">
            <a href="#top" className="hover:text-[#0B1B34]">
              Back to top
            </a>
            <Link href="/" className="font-medium text-[#1D4ED8] hover:underline">
              Return to Homepage
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
