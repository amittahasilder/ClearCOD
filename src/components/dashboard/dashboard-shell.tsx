"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

import { LogoutButton } from "@/components/auth/logout-button";
import type { WorkspaceOption } from "@/components/dashboard/workspace-selector-screen";
import { useAppPreferences } from "@/components/providers/app-providers";
import { BrandLogo } from "@/components/ui/brand-logo";
import {
  LanguageSelector,
  ThemeToggle,
} from "@/components/ui/preferences-controls";
import { SandboxBanner } from "@/components/ui/sandbox-banner";
import type { TranslationDictionary } from "@/lib/i18n";
import { type OrganizationRole } from "@/lib/organizations/validation";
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

function buildNavItems(
  role: OrganizationRole,
  t: TranslationDictionary,
): readonly NavItem[] {
  const canReadTeam = roleHasPermission(role, "team:read");
  const canReadOrders = roleHasPermission(role, "orders:read");
  const canReadShipments = roleHasPermission(role, "shipments:read");
  const canReadCouriers = roleHasPermission(role, "couriers:read");
  const canPreviewImports = roleHasPermission(role, "imports:preview");
  const canReadReconciliation = roleHasPermission(role, "reconciliation:read");
  const canReadDiscrepancies = roleHasPermission(role, "discrepancies:read");
  const canReadSettlements = roleHasPermission(role, "settlements:read");
  const canReadReceipts = roleHasPermission(role, "receipts:read");
  const restricted = t.common.restricted;

  return [
    { id: "overview", label: t.nav.overview, href: "/dashboard", available: true },
    canReadOrders
      ? { id: "orders", label: t.nav.orders, href: "/dashboard/orders", available: true }
      : { id: "orders", label: t.nav.orders, available: false, badge: restricted },
    canReadShipments
      ? { id: "shipments", label: t.nav.shipments, href: "/dashboard/shipments", available: true }
      : { id: "shipments", label: t.nav.shipments, available: false, badge: restricted },
    canReadCouriers
      ? { id: "couriers", label: t.nav.couriers, href: "/dashboard/couriers", available: true }
      : { id: "couriers", label: t.nav.couriers, available: false, badge: restricted },
    canReadReconciliation
      ? {
          id: "reconciliation",
          label: t.nav.reconciliation,
          href: "/dashboard/reconciliation",
          available: true,
        }
      : {
          id: "reconciliation",
          label: t.nav.reconciliation,
          available: false,
          badge: restricted,
        },
    canReadDiscrepancies
      ? {
          id: "discrepancies",
          label: t.nav.discrepancies,
          href: "/dashboard/discrepancies",
          available: true,
        }
      : {
          id: "discrepancies",
          label: t.nav.discrepancies,
          available: false,
          badge: restricted,
        },
    canReadSettlements
      ? {
          id: "settlements",
          label: t.nav.settlements,
          href: "/dashboard/settlements",
          available: true,
        }
      : {
          id: "settlements",
          label: t.nav.settlements,
          available: false,
          badge: restricted,
        },
    canReadReceipts
      ? {
          id: "receipts",
          label: t.nav.receipts,
          href: "/dashboard/receipts",
          available: true,
        }
      : {
          id: "receipts",
          label: t.nav.receipts,
          available: false,
          badge: restricted,
        },
    canReadReceipts && canReadSettlements
      ? {
          id: "payment-reconciliation",
          label: t.nav.paymentReconciliation,
          href: "/dashboard/payment-reconciliation",
          available: true,
        }
      : {
          id: "payment-reconciliation",
          label: t.nav.paymentReconciliation,
          available: false,
          badge: restricted,
        },
    canPreviewImports
      ? { id: "import", label: t.nav.importData, href: "/dashboard/import", available: true }
      : { id: "import", label: t.nav.importData, available: false, badge: restricted },
    roleHasPermission(role, "reports:operational:read")
      ? { id: "reports", label: t.nav.reports, href: "/dashboard/reports", available: true }
      : { id: "reports", label: t.nav.reports, available: false, badge: restricted },
    canReadTeam
      ? { id: "team", label: t.nav.team, href: "/dashboard/team", available: true }
      : { id: "team", label: t.nav.team, available: false, badge: restricted },
    {
      id: "preferences",
      label: t.nav.preferences,
      href: "/account#preferences",
      available: true,
    },
  ];
}

function NavList({
  role,
  activeNav,
  t,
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
  readonly t: TranslationDictionary;
  readonly onNavigate?: () => void;
}) {
  const items = buildNavItems(role, t);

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
              prefetch={false}
              onClick={onNavigate}
              aria-current={isCurrent ? "page" : undefined}
              className={
                isCurrent
                  ? "flex items-center justify-between rounded-lg bg-[#1D4ED8] px-3 py-2 text-sm font-medium text-white shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                  : "flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
              }
            >
              <span className="truncate">{item.label}</span>
            </Link>
          );
        }

        return (
          <div
            key={item.id}
            aria-disabled="true"
            className="flex cursor-not-allowed items-center justify-between rounded-lg px-3 py-2 text-sm font-medium text-slate-400"
          >
            <span className="truncate">{item.label}</span>
            {item.badge && (
              <span className="shrink-0 rounded-full border border-slate-700 bg-slate-800/70 px-2 py-0.5 text-[10px] font-medium text-slate-300">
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
  const { t, openCommandPalette } = useAppPreferences();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const roleLabel = t.roles[role];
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
    <div className="flex min-h-screen bg-slate-50 text-[#0B1B34] dark:bg-[#071122] dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-800 bg-[#0B1B34] text-white lg:flex">
        <div className="flex h-16 items-center border-b border-slate-800 px-5">
          <Link href="/dashboard" className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-400">
            <BrandLogo inverted />
          </Link>
        </div>

        <div className="border-b border-slate-800 px-4 py-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {t.nav.activeWorkspace}
          </p>
          {hasMultipleWorkspaces ? (
            <div className="mt-1.5">
              <label htmlFor="sidebar-workspace-select" className="sr-only">
                {t.nav.switchWorkspace}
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
                    {ws.name} ({t.roles[ws.role]})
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

        <NavList role={role} activeNav={activeNav} t={t} />

        <div className="border-t border-slate-800 p-4 text-xs">
          <p className="truncate font-medium text-white">{userFullName}</p>
          <p className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
            {userEmail}
          </p>
          <div className="mt-3 flex items-center gap-3">
            <Link
              href="/account"
              prefetch={false}
              className="font-medium text-blue-300 hover:text-white hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            >
              {t.common.account}
            </Link>
            <span className="text-slate-600" aria-hidden="true">
              •
            </span>
            <Link
              href="/demo"
              className="font-medium text-slate-300 hover:text-white hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            >
              {t.common.publicDemo}
            </Link>
          </div>
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <SandboxBanner />
        {/* Top Dashboard Header */}
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0D1B30]">
          <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                aria-expanded={mobileMenuOpen}
                aria-controls="mobile-dashboard-nav"
                aria-label={
                  mobileMenuOpen ? t.common.closeMenu : t.common.openMenu
                }
                className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white p-2 text-[#0B1B34] hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] lg:hidden dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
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
                  <h1 className="truncate text-base font-semibold text-[#0B1B34] sm:text-lg dark:text-white">
                    {organizationName}
                  </h1>
                  <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-[#1D4ED8] dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-300">
                    {roleLabel}
                  </span>
                </div>
                <p className="hidden text-xs text-slate-500 sm:block dark:text-slate-400">
                  {t.common.bangladesh} • {currencyCode} • {timezone}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={openCommandPalette}
                aria-label={t.common.commandPaletteHint}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
                  <path d="M13.5 13.5L17 17" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
                <span className="hidden md:inline">{t.dashboard.quickSearchButton}</span>
                <kbd className="hidden rounded border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 sm:inline dark:border-slate-700 dark:text-slate-400">
                  Ctrl+K
                </kbd>
              </button>
              <LanguageSelector compact />
              <ThemeToggle compact />
              <Link
                href="/account"
                className="hidden items-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:inline-flex sm:text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                {t.common.account}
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
                  {roleLabel} • {t.common.bangladesh} • {currencyCode} • {timezone}
                </p>
                {hasMultipleWorkspaces && (
                  <select
                    aria-label={t.nav.switchWorkspace}
                    value={organizationId}
                    disabled={switchingOrg}
                    onChange={(e) => handleSwitchWorkspace(e.target.value)}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white"
                  >
                    {activeWorkspaces.map((ws) => (
                      <option key={ws.id} value={ws.id}>
                        {ws.name} ({t.roles[ws.role]})
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <NavList
                role={role}
                activeNav={activeNav}
                t={t}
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
            <section
              aria-labelledby="workspace-overview-heading"
              className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-[#0D1B30]"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8] dark:text-blue-400">
                    {t.dashboard.overviewEyebrow}
                  </p>
                  <h2
                    id="workspace-overview-heading"
                    className="mt-1.5 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl dark:text-white"
                  >
                    {organizationName}
                  </h2>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2 self-start">
                  <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                    {t.dashboard.workspaceActive}
                  </span>
                  {roleHasPermission(role, "team:read") && (
                    <Link
                      href="/dashboard/team"
                      className="inline-flex items-center rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                    >
                      {t.dashboard.manageTeam} →
                    </Link>
                  )}
                </div>
              </div>

              <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-slate-200 pt-5 text-xs sm:grid-cols-2 lg:grid-cols-4 dark:border-slate-800">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-[#0A1628]">
                  <dt className="font-medium text-slate-500 dark:text-slate-400">
                    {t.dashboard.workspaceHandle}
                  </dt>
                  <dd className="mt-1 truncate font-mono text-sm font-medium text-[#0B1B34] dark:text-slate-100">
                    {organizationSlug}
                  </dd>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-[#0A1628]">
                  <dt className="font-medium text-slate-500 dark:text-slate-400">
                    {t.dashboard.yourRole}
                  </dt>
                  <dd className="mt-1 text-sm font-semibold text-[#0B1B34] dark:text-slate-100">
                    {roleLabel} ({role})
                  </dd>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-[#0A1628]">
                  <dt className="font-medium text-slate-500 dark:text-slate-400">
                    {t.dashboard.countryCurrency}
                  </dt>
                  <dd className="mt-1 text-sm font-semibold text-[#0B1B34] dark:text-slate-100">
                    {t.common.bangladesh} ({currencyCode})
                  </dd>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-[#0A1628]">
                  <dt className="font-medium text-slate-500 dark:text-slate-400">
                    {t.dashboard.timezone}
                  </dt>
                  <dd className="mt-1 font-mono text-sm font-medium text-[#0B1B34] dark:text-slate-100">
                    {timezone}
                  </dd>
                </div>
              </dl>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
