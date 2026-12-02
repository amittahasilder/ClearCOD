"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

import { LogoutButton } from "@/components/auth/logout-button";
import type { WorkspaceOption } from "@/components/dashboard/workspace-selector-screen";
import {
  ROLE_LABELS,
  type OrganizationRole,
} from "@/lib/organizations/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";

interface DashboardShellProps {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly organizationSlug: string;
  readonly currencyCode: string;
  readonly timezone: string;
  readonly userFullName: string;
  readonly userEmail: string;
  readonly role: OrganizationRole;
  readonly activeNav?:
    | "overview"
    | "orders"
    | "shipments"
    | "couriers"
    | "reconciliation"
    | "discrepancies"
    | "settlements"
    | "receipts"
    | "payment-reconciliation"
    | "import"
    | "reports"
    | "team";
  readonly activeWorkspaces?: readonly WorkspaceOption[];
  readonly children?: ReactNode;
}

interface NavItem {
  readonly id: string;
  readonly label: string;
  readonly href?: string;
  readonly available: boolean;
  readonly badge?: string;
}

const UPCOMING_MODULES = [
  {
    title: "Orders & Courier Shipments",
    description:
      "Import merchant order sheets and match courier consignment tracking numbers for Steadfast, Pathao, and RedX.",
  },
  {
    title: "Settlement Batches & Receipts",
    description:
      "Track expected COD net payouts against courier statements and bank/MFS deposits with exact poisha precision.",
  },
  {
    title: "Financial Write-Path Hardening",
    description:
      "Database-level over-allocation guards and audited reconciliation writes are planned for Step 07A.",
  },
] as const;

function buildNavItems(role: OrganizationRole): readonly NavItem[] {
  const canReadTeam = roleHasPermission(role, "team:read");
  const canReadOrders = roleHasPermission(role, "orders:read");
  const canReadShipments = roleHasPermission(role, "shipments:read");
  const canReadCouriers = roleHasPermission(role, "couriers:read");
  const canPreviewImports = roleHasPermission(role, "imports:preview");
  const canReadReconciliation = roleHasPermission(role, "reconciliation:read");
  const canReadDiscrepancies = roleHasPermission(role, "discrepancies:read");
  const canReadSettlements = roleHasPermission(role, "settlements:read");
  const canReadReceipts = roleHasPermission(role, "receipts:read");
  return [
    { id: "overview", label: "Overview", href: "/dashboard", available: true },
    canReadOrders
      ? { id: "orders", label: "Orders", href: "/dashboard/orders", available: true }
      : { id: "orders", label: "Orders", available: false, badge: "Restricted" },
    canReadShipments
      ? { id: "shipments", label: "Shipments", href: "/dashboard/shipments", available: true }
      : { id: "shipments", label: "Shipments", available: false, badge: "Restricted" },
    canReadCouriers
      ? { id: "couriers", label: "Couriers", href: "/dashboard/couriers", available: true }
      : { id: "couriers", label: "Couriers", available: false, badge: "Restricted" },
    canReadReconciliation
      ? {
          id: "reconciliation",
          label: "Reconciliation",
          href: "/dashboard/reconciliation",
          available: true,
        }
      : {
          id: "reconciliation",
          label: "Reconciliation",
          available: false,
          badge: "Restricted",
        },
    canReadDiscrepancies
      ? {
          id: "discrepancies",
          label: "Discrepancies",
          href: "/dashboard/discrepancies",
          available: true,
        }
      : {
          id: "discrepancies",
          label: "Discrepancies",
          available: false,
          badge: "Restricted",
        },
    canReadSettlements
      ? {
          id: "settlements",
          label: "Settlements",
          href: "/dashboard/settlements",
          available: true,
        }
      : {
          id: "settlements",
          label: "Settlements",
          available: false,
          badge: "Restricted",
        },
    canReadReceipts
      ? {
          id: "receipts",
          label: "Receipts",
          href: "/dashboard/receipts",
          available: true,
        }
      : {
          id: "receipts",
          label: "Receipts",
          available: false,
          badge: "Restricted",
        },
    canReadReceipts && canReadSettlements
      ? {
          id: "payment-reconciliation",
          label: "Payment Reconciliation",
          href: "/dashboard/payment-reconciliation",
          available: true,
        }
      : {
          id: "payment-reconciliation",
          label: "Payment Reconciliation",
          available: false,
          badge: "Restricted",
        },
    canPreviewImports
      ? { id: "import", label: "Import Data", href: "/dashboard/import", available: true }
      : { id: "import", label: "Import Data", available: false, badge: "Restricted" },
    roleHasPermission(role, "reports:operational:read")
      ? { id: "reports", label: "Reports", href: "/dashboard/reports", available: true }
      : { id: "reports", label: "Reports", available: false, badge: "Restricted" },
    canReadTeam
      ? { id: "team", label: "Team", href: "/dashboard/team", available: true }
      : { id: "team", label: "Team", available: false, badge: "Restricted" },
    { id: "settings", label: "Settings", available: false, badge: "Soon" },
  ];
}

function NavList({
  role,
  activeNav,
  onNavigate,
}: {
  readonly role: OrganizationRole;
  readonly activeNav:
    | "overview"
    | "orders"
    | "shipments"
    | "couriers"
    | "reconciliation"
    | "discrepancies"
    | "settlements"
    | "receipts"
    | "payment-reconciliation"
    | "import"
    | "reports"
    | "team";
  readonly onNavigate?: () => void;
}) {
  const items = buildNavItems(role);

  return (
    <nav
      aria-label="Workspace navigation"
      className="flex-1 space-y-1 px-3 py-4"
    >
      {items.map((item) => {
        const isCurrent = item.id === activeNav;
        if (item.available && item.href) {
          return (
            <Link
              key={item.id}
              href={item.href}
              onClick={onNavigate}
              aria-current={isCurrent ? "page" : undefined}
              className={
                isCurrent
                  ? "flex items-center justify-between rounded-lg bg-[#1D4ED8] px-3 py-2 text-sm font-medium text-white shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                  : "flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
              }
            >
              <span>{item.label}</span>
            </Link>
          );
        }

        return (
          <div
            key={item.id}
            aria-disabled="true"
            className="flex cursor-not-allowed items-center justify-between rounded-lg px-3 py-2 text-sm font-medium text-slate-400"
          >
            <span>{item.label}</span>
            {item.badge && (
              <span className="rounded-full border border-slate-700 bg-slate-800/70 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                {item.badge}
              </span>
            )}
          </div>
        );
      })}
    </nav>
  );
}

export function DashboardShell({
  organizationId,
  organizationName,
  organizationSlug,
  currencyCode,
  timezone,
  userFullName,
  userEmail,
  role,
  activeNav = "overview",
  activeWorkspaces = [],
  children,
}: DashboardShellProps) {
  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const roleLabel = ROLE_LABELS[role];
  const hasMultipleWorkspaces = activeWorkspaces.length > 1;

  async function handleSwitchWorkspace(nextOrgId: string) {
    if (!nextOrgId || nextOrgId === organizationId || switchingOrg) return;
    setSwitchingOrg(true);
    try {
      const res = await fetch("/api/organizations/select", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId: nextOrgId }),
      });
      if (res.ok) {
        router.refresh();
      }
    } finally {
      setSwitchingOrg(false);
    }
  }

  return (
    <div className="flex min-h-screen bg-slate-50 text-[#0B1B34]">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-800 bg-[#0B1B34] text-white lg:flex">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-800 px-5">
          <span
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#1D4ED8] text-white shadow-xs"
            aria-hidden="true"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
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
                stroke="#BFDBFE"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className="text-lg font-semibold tracking-tight text-white">
            Clear<span className="text-blue-400">COD</span>
          </span>
        </div>

        <div className="border-b border-slate-800 px-4 py-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Active Workspace
          </p>
          {hasMultipleWorkspaces ? (
            <div className="mt-1.5">
              <label htmlFor="sidebar-workspace-select" className="sr-only">
                Switch active workspace
              </label>
              <select
                id="sidebar-workspace-select"
                value={organizationId}
                disabled={switchingOrg}
                onChange={(e) => handleSwitchWorkspace(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white focus:border-blue-400 focus:outline-2 focus:outline-blue-400/30 disabled:opacity-60"
              >
                {activeWorkspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ROLE_LABELS[ws.role]})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p className="mt-1 truncate text-sm font-semibold text-white">
              {organizationName}
            </p>
          )}
          <div className="mt-1.5 flex items-center gap-2">
            <span className="inline-flex items-center rounded-full bg-blue-500/20 px-2 py-0.5 text-[11px] font-medium text-blue-200">
              {roleLabel}
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {currencyCode}
            </span>
          </div>
        </div>

        <NavList role={role} activeNav={activeNav} />

        <div className="border-t border-slate-800 p-4 text-xs">
          <p className="truncate font-medium text-white">{userFullName}</p>
          <p className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
            {userEmail}
          </p>
          <div className="mt-3 flex items-center gap-3">
            <Link
              href="/account"
              className="font-medium text-blue-300 hover:text-white hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            >
              Account
            </Link>
            <span className="text-slate-600" aria-hidden="true">
              •
            </span>
            <Link
              href="/demo"
              className="font-medium text-slate-300 hover:text-white hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            >
              Public Demo
            </Link>
          </div>
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Dashboard Header */}
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
          <div className="flex h-16 items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                aria-expanded={mobileMenuOpen}
                aria-controls="mobile-dashboard-nav"
                aria-label={
                  mobileMenuOpen
                    ? "Close navigation menu"
                    : "Open navigation menu"
                }
                className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white p-2 text-[#0B1B34] hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] lg:hidden"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 20 20"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d={
                      mobileMenuOpen
                        ? "M5 5L15 15M15 5L5 15"
                        : "M3 6H17M3 10H17M3 14H17"
                    }
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  />
                </svg>
              </button>

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-base font-semibold text-[#0B1B34] sm:text-lg">
                    {organizationName}
                  </h1>
                  <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-[#1D4ED8]">
                    {roleLabel}
                  </span>
                </div>
                <p className="hidden text-xs text-slate-500 sm:block">
                  Bangladesh • {currencyCode} • {timezone}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-3">
              <Link
                href="/account"
                className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:text-sm"
              >
                Account
              </Link>
              <LogoutButton />
            </div>
          </div>

          {/* Mobile Drawer */}
          {mobileMenuOpen && (
            <div
              id="mobile-dashboard-nav"
              className="border-t border-slate-800 bg-[#0B1B34] text-white lg:hidden"
            >
              <div className="border-b border-slate-800 px-4 py-3 text-xs text-slate-300">
                <p className="font-semibold text-white">{organizationName}</p>
                <p className="mt-0.5 text-slate-400">
                  {roleLabel} • Bangladesh • {currencyCode} • {timezone}
                </p>
                {hasMultipleWorkspaces && (
                  <select
                    aria-label="Switch workspace"
                    value={organizationId}
                    disabled={switchingOrg}
                    onChange={(e) => handleSwitchWorkspace(e.target.value)}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white"
                  >
                    {activeWorkspaces.map((ws) => (
                      <option key={ws.id} value={ws.id}>
                        {ws.name} ({ROLE_LABELS[ws.role]})
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <NavList
                role={role}
                activeNav={activeNav}
                onNavigate={() => setMobileMenuOpen(false)}
              />
            </div>
          )}
        </header>

        {/* Main Workspace Canvas */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
          {children ? (
            children
          ) : (
            <>
              <section
                aria-labelledby="workspace-overview-heading"
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-7"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
                      Workspace Overview
                    </p>
                    <h2
                      id="workspace-overview-heading"
                      className="mt-1.5 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl"
                    >
                      {organizationName} is ready for reconciliation data
                    </h2>
                    <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
                      Your tenant workspace is isolated under PostgreSQL
                      Row-Level Security with verified{" "}
                      <span className="font-semibold text-[#0B1B34]">
                        {roleLabel}
                      </span>{" "}
                      access. No financial records have been imported yet—metrics
                      below will populate once CSV imports and settlement
                      workflows are activated.
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 self-start">
                    <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
                      Workspace Active
                    </span>
                    {roleHasPermission(role, "team:read") && (
                      <Link
                        href="/dashboard/team"
                        className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                      >
                        Manage Team →
                      </Link>
                    )}
                  </div>
                </div>

                <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-slate-200 pt-5 text-xs sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <dt className="font-medium text-slate-500">
                      Workspace Handle
                    </dt>
                    <dd className="mt-1 truncate font-mono text-sm font-medium text-[#0B1B34]">
                      {organizationSlug}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <dt className="font-medium text-slate-500">Your Role</dt>
                    <dd className="mt-1 text-sm font-semibold text-[#0B1B34]">
                      {roleLabel} ({role})
                    </dd>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <dt className="font-medium text-slate-500">
                      Country &amp; Currency
                    </dt>
                    <dd className="mt-1 text-sm font-semibold text-[#0B1B34]">
                      Bangladesh ({currencyCode})
                    </dd>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <dt className="font-medium text-slate-500">Timezone</dt>
                    <dd className="mt-1 font-mono text-sm font-medium text-[#0B1B34]">
                      {timezone}
                    </dd>
                  </div>
                </dl>
              </section>

              {/* Honest Empty KPI Summary Row (No Fake Figures) */}
              <section
                aria-label="Settlement metrics empty state"
                className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
              >
                {[
                  { label: "Expected Net COD", note: "No orders imported yet" },
                  {
                    label: "Courier Reported Net",
                    note: "No settlement statements yet",
                  },
                  {
                    label: "Confirmed Bank Receipts",
                    note: "No receipts recorded yet",
                  },
                  {
                    label: "Awaiting Settlement",
                    note: "Available after first import",
                  },
                ].map((card) => (
                  <div
                    key={card.label}
                    className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
                  >
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      {card.label}
                    </p>
                    <p className="mt-3 text-2xl font-semibold tracking-tight text-slate-400">
                      —
                    </p>
                    <p className="mt-1.5 text-xs text-slate-500">{card.note}</p>
                  </div>
                ))}
              </section>

              {/* Upcoming Modules Grid */}
              <section
                aria-labelledby="upcoming-modules-heading"
                className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2
                      id="upcoming-modules-heading"
                      className="text-base font-semibold text-[#0B1B34]"
                    >
                      Upcoming Reconciliation Modules
                    </h2>
                    <p className="mt-1 text-xs text-slate-600">
                      Financial write workflows remain disabled until Step 07A
                      database write-path hardening is completed.
                    </p>
                  </div>
                  <Link
                    href="/demo"
                    className="inline-flex shrink-0 items-center text-xs font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    Explore Synthetic Demo Sandbox →
                  </Link>
                </div>

                <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
                  {UPCOMING_MODULES.map((mod) => (
                    <div
                      key={mod.title}
                      className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-[#0B1B34]">
                          {mod.title}
                        </h3>
                        <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                          Unavailable
                        </span>
                      </div>
                      <p className="mt-2 text-xs leading-5 text-slate-600">
                        {mod.description}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
