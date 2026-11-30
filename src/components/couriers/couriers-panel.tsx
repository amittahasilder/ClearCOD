"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import type {
  CourierDto,
  CourierSummaryCounts,
} from "@/server/services/couriers";

interface CouriersPanelProps {
  readonly canManageCouriers: boolean;
}

export function CouriersPanel({ canManageCouriers }: CouriersPanelProps) {
  const [items, setItems] = useState<readonly CourierDto[]>([]);
  const [summary, setSummary] = useState<CourierSummaryCounts>({
    totalCount: 0,
    activeCount: 0,
    inactiveCount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");

  // Create form state
  const [showCreate, setShowCreate] = useState(false);
  const [createCode, setCreateCode] = useState("");
  const [createName, setCreateName] = useState("");
  const [createRef, setCreateRef] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Edit modal/inline state
  const [editing, setEditing] = useState<CourierDto | null>(null);
  const [editCode, setEditCode] = useState("");
  const [editName, setEditName] = useState("");
  const [editRef, setEditRef] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [toggleBusyId, setToggleBusyId] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  const [reloadNonce, setReloadNonce] = useState(0);

  const loadCouriers = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams({ limit: "100", sortBy: "displayName", sortDir: "asc" });
    if (search.trim()) qs.set("search", search.trim());
    if (statusFilter === "ACTIVE") qs.set("isActive", "true");
    if (statusFilter === "INACTIVE") qs.set("isActive", "false");

    fetch(`/api/couriers?${qs.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: { items: CourierDto[]; summary: CourierSummaryCounts };
          error?: { message?: string };
        } | null;
        if (!active) return;
        if (!res.ok || !payload?.ok || !payload.data) {
          setError(payload?.error?.message || "Unable to load courier profiles.");
          return;
        }
        setError(null);
        setItems(payload.data.items);
        setSummary(payload.data.summary);
      })
      .catch(() => {
        if (active) setError("Unable to reach the server right now.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [search, statusFilter, reloadNonce]);

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    if (createBusy) return;
    setCreateBusy(true);
    setCreateError(null);
    setActionBanner(null);

    try {
      const res = await fetch("/api/couriers", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: createCode.trim().toUpperCase(),
          displayName: createName.trim(),
          merchantAccountRef: createRef.trim() || null,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string; details?: Record<string, string> };
      } | null;

      if (!res.ok || !payload?.ok) {
        const firstField = payload?.error?.details
          ? Object.values(payload.error.details)[0]
          : null;
        setCreateError(firstField || payload?.error?.message || "Unable to create courier profile.");
        return;
      }

      setCreateCode("");
      setCreateName("");
      setCreateRef("");
      setShowCreate(false);
      setActionBanner("Courier profile created.");
      await loadCouriers();
    } catch {
      setCreateError("Unable to reach the server right now.");
    } finally {
      setCreateBusy(false);
    }
  }

  function startEdit(c: CourierDto) {
    setEditing(c);
    setEditCode(c.code);
    setEditName(c.displayName);
    setEditRef(c.merchantAccountRef ?? "");
    setEditError(null);
    setActionBanner(null);
  }

  async function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    if (!editing || editBusy) return;
    setEditBusy(true);
    setEditError(null);

    try {
      const res = await fetch(`/api/couriers/${editing.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rowVersion: editing.rowVersion,
          code: editCode.trim().toUpperCase(),
          displayName: editName.trim(),
          merchantAccountRef: editRef.trim() || null,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string; details?: Record<string, string> };
      } | null;

      if (!res.ok || !payload?.ok) {
        const firstField = payload?.error?.details
          ? Object.values(payload.error.details)[0]
          : null;
        setEditError(firstField || payload?.error?.message || "Unable to update courier profile.");
        return;
      }

      setEditing(null);
      setActionBanner("Courier profile updated.");
      await loadCouriers();
    } catch {
      setEditError("Unable to reach the server right now.");
    } finally {
      setEditBusy(false);
    }
  }

  async function handleToggleActive(courier: CourierDto) {
    if (toggleBusyId) return;
    setToggleBusyId(courier.id);
    setError(null);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/couriers/${courier.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rowVersion: courier.rowVersion,
          isActive: !courier.isActive,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !payload?.ok) {
        setError(payload?.error?.message || "Unable to update courier status.");
        return;
      }

      setActionBanner(
        courier.isActive
          ? `${courier.displayName} deactivated. Historical shipments remain intact, and new dispatches to this courier are blocked.`
          : `${courier.displayName} reactivated for new shipments.`,
      );
      await loadCouriers();
    } catch {
      setError("Unable to reach the server right now.");
    } finally {
      setToggleBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Logistics Partners
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl">
              Courier Management
            </h2>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              Manually managed workspace courier profiles. ClearCOD does not
              store courier API credentials or apply synthetic rate cards.
            </p>
          </div>
          {canManageCouriers ? (
            <button
              type="button"
              onClick={() => {
                setShowCreate((prev) => !prev);
                setCreateError(null);
              }}
              className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              {showCreate ? "Close Form" : "+ Add Courier"}
            </button>
          ) : (
            <span className="inline-flex shrink-0 items-center rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-600">
              Read-only (Owner / Admin manage couriers)
            </span>
          )}
        </div>

        {/* Summary KPI Strip */}
        <dl className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-200 pt-5 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="text-xs font-medium text-slate-500">Total Couriers</dt>
            <dd className="mt-1 font-mono text-xl font-semibold text-[#0B1B34]">
              {summary.totalCount}
            </dd>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5">
            <dt className="text-xs font-medium text-emerald-700">Active Partners</dt>
            <dd className="mt-1 font-mono text-xl font-semibold text-emerald-900">
              {summary.activeCount}
            </dd>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <dt className="text-xs font-medium text-slate-500">Inactive (Archived)</dt>
            <dd className="mt-1 font-mono text-xl font-semibold text-slate-700">
              {summary.inactiveCount}
            </dd>
          </div>
        </dl>
      </section>

      {/* Create Courier Form (OWNER / ADMIN only) */}
      {canManageCouriers && showCreate && (
        <section className="rounded-2xl border border-blue-200 bg-white p-6 shadow-xs">
          <h3 className="text-base font-semibold text-[#0B1B34]">
            Add Courier Profile
          </h3>
          <p className="mt-1 text-xs text-slate-600">
            Assign a short unique tenant identifier (e.g.{" "}
            <span className="font-mono">STEADFAST</span>,{" "}
            <span className="font-mono">PATHAO</span>,{" "}
            <span className="font-mono">REDX</span>) and display name. Never
            enter API secrets or passwords here.
          </p>

          {createError && (
            <div
              role="alert"
              className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800"
            >
              {createError}
            </div>
          )}

          <form
            onSubmit={handleCreateSubmit}
            className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3"
          >
            <div>
              <label
                htmlFor="courier-code"
                className="block text-xs font-semibold text-[#0B1B34]"
              >
                Courier Code <span className="text-rose-600">*</span>
              </label>
              <input
                id="courier-code"
                type="text"
                required
                minLength={2}
                maxLength={40}
                value={createCode}
                onChange={(e) => setCreateCode(e.target.value)}
                placeholder="e.g. STEADFAST"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
              />
            </div>

            <div>
              <label
                htmlFor="courier-name"
                className="block text-xs font-semibold text-[#0B1B34]"
              >
                Courier Name <span className="text-rose-600">*</span>
              </label>
              <input
                id="courier-name"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder="e.g. Steadfast Courier"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
              />
            </div>

            <div>
              <label
                htmlFor="courier-merchant-ref"
                className="block text-xs font-semibold text-[#0B1B34]"
              >
                Merchant Account Ref (Optional)
              </label>
              <input
                id="courier-merchant-ref"
                type="text"
                maxLength={80}
                value={createRef}
                onChange={(e) => setCreateRef(e.target.value)}
                placeholder="e.g. M-10429"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
              />
            </div>

            <div className="flex items-center gap-2 sm:col-span-3">
              <button
                type="submit"
                disabled={createBusy}
                className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
              >
                {createBusy ? "Saving..." : "Create Courier"}
              </button>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Edit Courier Panel */}
      {canManageCouriers && editing && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50/40 p-6 shadow-xs">
          <h3 className="text-base font-semibold text-[#0B1B34]">
            Edit Courier Profile —{" "}
            <span className="font-mono">{editing.code}</span>
          </h3>
          {editError && (
            <div
              role="alert"
              className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800"
            >
              {editError}
            </div>
          )}
          <form
            onSubmit={handleEditSubmit}
            className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3"
          >
            <div>
              <label
                htmlFor="edit-courier-code"
                className="block text-xs font-semibold text-[#0B1B34]"
              >
                Courier Code
              </label>
              <input
                id="edit-courier-code"
                type="text"
                required
                minLength={2}
                maxLength={40}
                value={editCode}
                onChange={(e) => setEditCode(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs uppercase text-[#0B1B34]"
              />
            </div>
            <div>
              <label
                htmlFor="edit-courier-name"
                className="block text-xs font-semibold text-[#0B1B34]"
              >
                Courier Name
              </label>
              <input
                id="edit-courier-name"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0B1B34]"
              />
            </div>
            <div>
              <label
                htmlFor="edit-courier-ref"
                className="block text-xs font-semibold text-[#0B1B34]"
              >
                Merchant Account Ref
              </label>
              <input
                id="edit-courier-ref"
                type="text"
                maxLength={80}
                value={editRef}
                onChange={(e) => setEditRef(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-[#0B1B34]"
              />
            </div>
            <div className="flex items-center gap-2 sm:col-span-3">
              <button
                type="submit"
                disabled={editBusy}
                className="inline-flex items-center rounded-lg bg-[#0B1B34] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {editBusy ? "Updating..." : "Save Changes"}
              </button>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      {actionBanner && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900"
        >
          {actionBanner}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
        >
          {error}
        </div>
      )}

      {/* Filter Bar & List */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter couriers by status">
            {(["ALL", "ACTIVE", "INACTIVE"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={
                  statusFilter === tab
                    ? "rounded-lg bg-[#0B1B34] px-3 py-1.5 text-xs font-semibold text-white"
                    : "rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                }
              >
                {tab === "ALL" ? "All" : tab === "ACTIVE" ? "Active" : "Inactive"}
              </button>
            ))}
          </div>

          <div className="w-full sm:w-64">
            <label htmlFor="courier-search" className="sr-only">
              Search couriers
            </label>
            <input
              id="courier-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search code, name, or account ref..."
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-blue-200"
            />
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Loading courier profiles...
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-semibold text-[#0B1B34]">
              No courier profiles found
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {canManageCouriers
                ? "Add your first courier partner (such as Steadfast, Pathao, or RedX) to begin recording manual shipments."
                : "Ask a workspace Owner or Admin to configure courier partners."}
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Code</th>
                    <th className="px-5 py-3">Courier Name</th>
                    <th className="px-5 py-3">Merchant Ref</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3 text-right">Shipments</th>
                    {canManageCouriers && (
                      <th className="px-5 py-3 text-right">Actions</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {items.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5 font-mono font-semibold text-[#0B1B34]">
                        {c.code}
                      </td>
                      <td className="px-5 py-3.5 font-medium text-[#0B1B34]">
                        {c.displayName}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-slate-600">
                        {c.merchantAccountRef ?? "—"}
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={
                            c.isActive
                              ? "inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800"
                              : "inline-flex rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600"
                          }
                        >
                          {c.isActive ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-slate-700">
                        {c.shipmentsCount}
                      </td>
                      {canManageCouriers && (
                        <td className="px-5 py-3.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => startEdit(c)}
                              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-[#0B1B34] hover:bg-slate-50"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={toggleBusyId === c.id}
                              onClick={() => handleToggleActive(c)}
                              className={
                                c.isActive
                                  ? "rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-50 disabled:opacity-60"
                                  : "rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-50 disabled:opacity-60"
                              }
                            >
                              {toggleBusyId === c.id
                                ? "Saving..."
                                : c.isActive
                                  ? "Deactivate"
                                  : "Activate"}
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="divide-y divide-slate-200 md:hidden">
              {items.map((c) => (
                <div key={c.id} className="space-y-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs font-semibold text-[#1D4ED8]">
                        {c.code}
                      </p>
                      <p className="text-sm font-semibold text-[#0B1B34]">
                        {c.displayName}
                      </p>
                    </div>
                    <span
                      className={
                        c.isActive
                          ? "inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800"
                          : "inline-flex rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600"
                      }
                    >
                      {c.isActive ? "Active" : "Inactive"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>Ref: {c.merchantAccountRef ?? "—"}</span>
                    <span className="font-mono">{c.shipmentsCount} shipments</span>
                  </div>
                  {canManageCouriers && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => startEdit(c)}
                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-[#0B1B34]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={toggleBusyId === c.id}
                        onClick={() => handleToggleActive(c)}
                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                      >
                        {c.isActive ? "Deactivate" : "Activate"}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
