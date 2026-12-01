"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import type { PaginationMeta } from "@/server/api/validation";
import type { SettlementBatchDto } from "@/server/services/business-reads";
import type {
  EligibleSnapshotOptionDto,
  SettlementProvenanceBucketSummary,
} from "@/server/services/settlements";

interface SettlementsListPanelProps {
  readonly initialItems: readonly SettlementBatchDto[];
  readonly initialPagination: PaginationMeta;
  readonly syntheticSummary: SettlementProvenanceBucketSummary;
  readonly legacySummary: SettlementProvenanceBucketSummary;
  readonly couriers: ReadonlyArray<{
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
  }>;
  readonly eligibleSnapshots: readonly EligibleSnapshotOptionDto[];
  readonly canCreateSettlement: boolean;
  readonly syntheticPolicy: {
    readonly allowed: boolean;
    readonly message: string;
  };
  readonly syntheticNotice: string;
}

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

function statusBadgeClass(status: string): string {
  switch (status) {
    case "CONFIRMED":
    case "CLOSED":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "PARTIALLY_CONFIRMED":
      return "border-blue-200 bg-blue-50 text-blue-800";
    case "DISPUTED":
      return "border-rose-200 bg-rose-50 text-rose-800";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

function generateClientIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `settle-${crypto.randomUUID()}`;
  }
  return `settle-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function SettlementsListPanel({
  initialItems,
  initialPagination,
  syntheticSummary,
  legacySummary,
  couriers,
  eligibleSnapshots,
  canCreateSettlement,
  syntheticPolicy,
  syntheticNotice,
}: SettlementsListPanelProps) {
  const router = useRouter();
  const [items, setItems] = useState<readonly SettlementBatchDto[]>(initialItems);
  const [pagination, setPagination] = useState<PaginationMeta>(initialPagination);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [courierId, setCourierId] = useState("");
  const [provenanceClass, setProvenanceClass] = useState("");
  const [status, setStatus] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortBy, setSortBy] = useState("statementDate");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  // Creation form
  const [selectedSnapshotId, setSelectedSnapshotId] = useState(
    eligibleSnapshots[0]?.id ?? "",
  );
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSuccess, setCreateSuccess] = useState<{
    readonly batchId: string;
    readonly itemCount: number;
    readonly expectedBdt: string;
    readonly reportedBdt: string;
    readonly replayed: boolean;
  } | null>(null);

  async function fetchSettlements(targetPage: number) {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(targetPage));
      qs.set("limit", String(pagination.limit || 20));
      qs.set("sortBy", sortBy);
      qs.set("sortDir", sortDir);
      if (search.trim()) qs.set("search", search.trim());
      if (courierId) qs.set("courierId", courierId);
      if (provenanceClass) qs.set("provenanceClass", provenanceClass);
      if (status) qs.set("status", status);
      if (dateFrom) qs.set("dateFrom", dateFrom);
      if (dateTo) qs.set("dateTo", dateTo);

      const res = await fetch(`/api/settlements?${qs.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { items?: SettlementBatchDto[] };
        meta?: { pagination?: PaginationMeta };
        error?: { message?: string };
      } | null;

      if (!res.ok || !json?.ok) {
        setLoadError(
          json?.error?.message ?? "Failed to load settlement batches.",
        );
        return;
      }

      setItems(json.data?.items ?? []);
      if (json.meta?.pagination) {
        setPagination(json.meta.pagination);
      }
    } catch {
      setLoadError("Network error while loading settlement batches.");
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateSyntheticSettlement(
    e: React.FormEvent<HTMLFormElement>,
  ) {
    e.preventDefault();
    if (!selectedSnapshotId) return;

    setCreating(true);
    setCreateError(null);
    setCreateSuccess(null);

    try {
      const idempotencyKey = generateClientIdempotencyKey();
      const res = await fetch("/api/settlements", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          snapshotId: selectedSnapshotId,
          idempotencyKey,
        }),
      });

      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          receipt?: {
            settlementBatchId: string;
            itemCount: number;
            expectedSettlementBdt: string;
            courierReportedSettlementBdt: string;
            idempotentReplay: boolean;
          };
        };
        error?: { message?: string };
      } | null;

      if (!res.ok || !json?.ok || !json.data?.receipt) {
        setCreateError(
          json?.error?.message ?? "Unable to create synthetic settlement.",
        );
        return;
      }

      const r = json.data.receipt;
      setCreateSuccess({
        batchId: r.settlementBatchId,
        itemCount: r.itemCount,
        expectedBdt: r.expectedSettlementBdt,
        reportedBdt: r.courierReportedSettlementBdt,
        replayed: r.idempotentReplay,
      });
      await fetchSettlements(1);
      router.refresh();
    } catch {
      setCreateError("Network error while creating synthetic settlement.");
    } finally {
      setCreating(false);
    }
  }

  function handleResetFilters() {
    setSearch("");
    setCourierId("");
    setProvenanceClass("");
    setStatus("");
    setDateFrom("");
    setDateTo("");
    setSortBy("statementDate");
    setSortDir("desc");
    setTimeout(() => {
      void fetchSettlements(1);
    }, 0);
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#1D4ED8]">
            COD Settlement Management
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#0B1B34]">
            Settlement Batches
          </h1>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            Track expected vs courier-reported COD settlements with exact poisha
            precision, full reconciliation provenance, and strict synthetic
            financial isolation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/dashboard/reconciliation"
            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-[#0B1B34] shadow-xs transition hover:border-slate-300 hover:bg-slate-50"
          >
            Reconciliation Snapshots →
          </Link>
        </div>
      </div>

      {/* Prominent Synthetic Isolation Banner */}
      <div
        role="note"
        className="rounded-2xl border border-amber-300 bg-amber-50/90 px-4 py-3 text-xs leading-5 text-amber-950"
      >
        <p className="font-semibold text-amber-950">
          Synthetic Test Isolation & Non-Payment Disclaimer (Step 10A)
        </p>
        <p className="mt-1 text-amber-900">{syntheticNotice}</p>
      </div>

      {/* Segregated Summary Cards — Synthetic vs Legacy NEVER mixed */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Synthetic Test Settlements Bucket */}
        <section className="rounded-2xl border border-blue-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#1D4ED8]">
                Synthetic Test Settlements (Isolated)
              </span>
              <p className="mt-1 text-[11px] text-slate-500">
                Excluded from real dashboard totals and receipt allocations
              </p>
            </div>
            <span className="text-right text-xs font-semibold text-[#0B1B34]">
              {syntheticSummary.batchCount} batch
              {syntheticSummary.batchCount === 1 ? "" : "es"} ·{" "}
              {syntheticSummary.itemCount} items
            </span>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Expected Net</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#0B1B34]">
                {formatBdt(syntheticSummary.expectedSettlementBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Courier Reported</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#0B1B34]">
                {formatBdt(syntheticSummary.courierReportedSettlementBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Signed Variance</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#0B1B34]">
                {formatSignedBdt(syntheticSummary.signedVarianceBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-amber-50/70 p-3">
              <p className="text-[11px] text-amber-900">Awaiting Confirm.</p>
              <p className="mt-1 text-xs font-semibold text-amber-900">
                Not Eligible
              </p>
            </div>
          </div>
        </section>

        {/* Legacy Unclassified Records Bucket */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Legacy Unclassified Records
              </span>
              <p className="mt-1 text-[11px] text-slate-500">
                Historical records kept separate — not relabeled as verified real
                data
              </p>
            </div>
            <span className="text-right text-xs font-semibold text-[#0B1B34]">
              {legacySummary.batchCount} batch
              {legacySummary.batchCount === 1 ? "" : "es"} ·{" "}
              {legacySummary.itemCount} items
            </span>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Expected Net</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#0B1B34]">
                {formatBdt(legacySummary.expectedSettlementBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Courier Reported</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#0B1B34]">
                {formatBdt(legacySummary.courierReportedSettlementBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Allocated Receipts</p>
              <p className="mt-1 font-mono text-sm font-semibold text-emerald-700">
                {formatBdt(legacySummary.allocatedReceiptsBdt)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] text-slate-500">Awaiting Confirm.</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#1D4ED8]">
                {formatBdt(legacySummary.awaitingConfirmationBdt)}
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* Authorized Synthetic Settlement Creation Panel (OWNER / ADMIN / FINANCE only) */}
      {canCreateSettlement ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#0B1B34]">
                Create Synthetic Settlement from Immutable Snapshot
              </h2>
              <p className="text-xs text-slate-600">
                Select an active, complete synthetic reconciliation snapshot. All
                line items and BIGINT poisha amounts are derived exclusively on
                the server.
              </p>
            </div>
          </div>

          {!syntheticPolicy.allowed ? (
            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              {syntheticPolicy.message}
            </div>
          ) : eligibleSnapshots.length === 0 ? (
            <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-600">
              No unsettled active complete synthetic reconciliation snapshots are
              currently available. Save a complete snapshot in{" "}
              <Link
                href="/dashboard/reconciliation"
                className="font-medium text-[#1D4ED8] hover:underline"
              >
                Reconciliation
              </Link>{" "}
              first.
            </div>
          ) : (
            <form
              onSubmit={handleCreateSyntheticSettlement}
              className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-end"
            >
              <div className="flex-1">
                <label
                  htmlFor="snapshot-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Eligible Synthetic Reconciliation Snapshot
                </label>
                <select
                  id="snapshot-select"
                  value={selectedSnapshotId}
                  onChange={(e) => setSelectedSnapshotId(e.target.value)}
                  disabled={creating}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                >
                  {eligibleSnapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      Run #{s.runNumber} · {s.courierDisplayName} ·{" "}
                      {s.statementRef} ({s.settlementDate}) ·{" "}
                      {s.totalSourceRows} rows · Expected{" "}
                      {formatBdt(s.expectedNetBdt)} / Reported{" "}
                      {formatBdt(s.reportedNetBdt)}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={creating || !selectedSnapshotId}
                className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#162d54] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {creating
                  ? "Creating Synthetic Settlement..."
                  : "Create Synthetic Settlement"}
              </button>
            </form>
          )}

          {createError ? (
            <div
              role="alert"
              className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
            >
              {createError}
            </div>
          ) : null}

          {createSuccess ? (
            <div
              role="status"
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900"
            >
              <span>
                {createSuccess.replayed
                  ? "Idempotent replay returned existing synthetic settlement"
                  : "Synthetic settlement created"}{" "}
                ({createSuccess.itemCount} items · Expected{" "}
                {formatBdt(createSuccess.expectedBdt)} · Reported{" "}
                {formatBdt(createSuccess.reportedBdt)}).
              </span>
              <Link
                href={`/dashboard/settlements/${createSuccess.batchId}`}
                className="font-semibold text-[#1D4ED8] hover:underline"
              >
                Open Settlement Detail →
              </Link>
            </div>
          ) : null}
        </section>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
          Read-only access: your role can view settlement batches and evidence
          but cannot create new settlements.
        </div>
      )}

      {/* Search & Filters */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchSettlements(1);
          }}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6"
        >
          <div className="lg:col-span-2">
            <label
              htmlFor="settlement-search"
              className="block text-[11px] font-medium text-slate-600"
            >
              Statement Ref Search
            </label>
            <input
              id="settlement-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search external batch / statement ref..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="settlement-courier"
              className="block text-[11px] font-medium text-slate-600"
            >
              Courier
            </label>
            <select
              id="settlement-courier"
              value={courierId}
              onChange={(e) => setCourierId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="">All Couriers</option>
              {couriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName} ({c.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="settlement-provenance"
              className="block text-[11px] font-medium text-slate-600"
            >
              Provenance
            </label>
            <select
              id="settlement-provenance"
              value={provenanceClass}
              onChange={(e) => setProvenanceClass(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="">All Provenance</option>
              <option value="SYNTHETIC_TEST">Synthetic Test</option>
              <option value="LEGACY_UNCLASSIFIED">Legacy Unclassified</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="settlement-date-from"
              className="block text-[11px] font-medium text-slate-600"
            >
              Statement From
            </label>
            <input
              id="settlement-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-[#0B1B34]"
            />
          </div>

          <div>
            <label
              htmlFor="settlement-date-to"
              className="block text-[11px] font-medium text-slate-600"
            >
              Statement To
            </label>
            <input
              id="settlement-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-[#0B1B34]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-6">
            <select
              aria-label="Status filter"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="">All Statuses</option>
              <option value="OPEN">OPEN</option>
              <option value="PARTIALLY_CONFIRMED">PARTIALLY_CONFIRMED</option>
              <option value="CONFIRMED">CONFIRMED</option>
              <option value="DISPUTED">DISPUTED</option>
              <option value="CLOSED">CLOSED</option>
            </select>

            <select
              aria-label="Sort field"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="statementDate">Sort: Statement Date</option>
              <option value="createdAt">Sort: Created At</option>
              <option value="courierReportedSettlementPoisha">
                Sort: Reported Amount
              </option>
              <option value="externalBatchRef">Sort: Statement Ref</option>
            </select>

            <select
              aria-label="Sort direction"
              value={sortDir}
              onChange={(e) => setSortDir(e.target.value as "asc" | "desc")}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#0B1B34]"
            >
              <option value="desc">Newest / Highest First</option>
              <option value="asc">Oldest / Lowest First</option>
            </select>

            <button
              type="submit"
              disabled={loading}
              className="rounded-lg bg-[#1D4ED8] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-700 disabled:opacity-50"
            >
              {loading ? "Loading..." : "Apply Filters"}
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              disabled={loading}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Reset
            </button>
          </div>
        </form>
      </section>

      {/* Error State */}
      {loadError ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800"
        >
          {loadError}
        </div>
      ) : null}

      {/* Loading / Empty / Data Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        {loading && items.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Loading settlement batches...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-semibold text-[#0B1B34]">
              No settlement batches found
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Adjust your filters or create a synthetic test settlement from an
              eligible reconciliation snapshot.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Statement Ref</th>
                    <th className="px-4 py-3">Courier</th>
                    <th className="px-4 py-3">Provenance</th>
                    <th className="px-4 py-3">Statement Date</th>
                    <th className="px-4 py-3 text-right">Expected Net</th>
                    <th className="px-4 py-3 text-right">Reported Net</th>
                    <th className="px-4 py-3 text-right">Variance</th>
                    <th className="px-4 py-3 text-right">Allocated</th>
                    <th className="px-4 py-3 text-right">Awaiting</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {items.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 font-medium text-[#0B1B34]">
                        <div>{b.externalBatchRef}</div>
                        <div className="text-[11px] font-normal text-slate-500">
                          {b.itemCount} item{b.itemCount === 1 ? "" : "s"}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>{b.courierDisplayName}</div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {b.courierCode}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {b.isSyntheticTest ? (
                          <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                            Synthetic Test
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                            Legacy Unclassified
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">
                        {b.statementDate}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-[#0B1B34]">
                        {formatBdt(b.expectedSettlementBdt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-[#0B1B34]">
                        {formatBdt(b.courierReportedSettlementBdt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-medium text-slate-700">
                        {formatSignedBdt(b.signedSettlementVarianceBdt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-emerald-700">
                        {formatBdt(b.confirmedReceiptsBdt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-600">
                        {b.isSyntheticTest ? (
                          <span className="font-sans text-[11px] text-amber-800">
                            Isolated
                          </span>
                        ) : (
                          formatBdt(b.awaitingConfirmationBdt)
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(b.status)}`}
                        >
                          {b.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/dashboard/settlements/${b.id}`}
                          className="font-semibold text-[#1D4ED8] hover:underline"
                        >
                          View →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="divide-y divide-slate-100 md:hidden">
              {items.map((b) => (
                <div key={b.id} className="space-y-2.5 p-4 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-[#0B1B34]">
                        {b.externalBatchRef}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {b.courierDisplayName} · {b.statementDate} ·{" "}
                        {b.itemCount} items
                      </p>
                    </div>
                    {b.isSyntheticTest ? (
                      <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                        Synthetic Test
                      </span>
                    ) : (
                      <span className="inline-flex rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                        Legacy
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-2.5 font-mono text-[11px]">
                    <div>
                      <span className="font-sans text-slate-500">
                        Expected:{" "}
                      </span>
                      {formatBdt(b.expectedSettlementBdt)}
                    </div>
                    <div>
                      <span className="font-sans text-slate-500">
                        Reported:{" "}
                      </span>
                      {formatBdt(b.courierReportedSettlementBdt)}
                    </div>
                    <div>
                      <span className="font-sans text-slate-500">
                        Variance:{" "}
                      </span>
                      {formatSignedBdt(b.signedSettlementVarianceBdt)}
                    </div>
                    <div>
                      <span className="font-sans text-slate-500">
                        Awaiting:{" "}
                      </span>
                      {b.isSyntheticTest
                        ? "Isolated"
                        : formatBdt(b.awaitingConfirmationBdt)}
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(b.status)}`}
                    >
                      {b.status}
                    </span>
                    <Link
                      href={`/dashboard/settlements/${b.id}`}
                      className="font-semibold text-[#1D4ED8] hover:underline"
                    >
                      View Evidence →
                    </Link>
                  </div>
                </div>
              ))}
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
              <span>
                Page {pagination.page} of {Math.max(1, pagination.totalPages)} ·{" "}
                {pagination.total} total batch
                {pagination.total === 1 ? "" : "es"}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!pagination.hasPreviousPage || loading}
                  onClick={() => void fetchSettlements(pagination.page - 1)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!pagination.hasNextPage || loading}
                  onClick={() => void fetchSettlements(pagination.page + 1)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-[#0B1B34] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
