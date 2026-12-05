"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAppPreferences } from "@/components/providers/app-providers";
import { listSupportedLocales } from "@/lib/i18n";
import { THEME_MODES } from "@/lib/theme/config";

interface SearchApiRecord {
  readonly id: string;
  readonly entityType:
    | "order"
    | "shipment"
    | "courier"
    | "settlement"
    | "receipt"
    | "discrepancy";
  readonly title: string;
  readonly subtitle: string;
  readonly status: string;
  readonly href: string;
}

interface PaletteItem {
  readonly id: string;
  readonly group: "navigation" | "records" | "preferences";
  readonly label: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly action: () => void;
}

export function CommandPalette() {
  const router = useRouter();
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    setThemeMode,
    setLocale,
    t,
    toast,
  } = useAppPreferences();

  const isStaticDemo = process.env.NEXT_PUBLIC_STATIC_DEMO_MODE === "true";
  const [query, setQuery] = useState("");
  const [records, setRecords] = useState<readonly SearchApiRecord[]>([]);
  const [searching, setSearching] = useState(false);
  const [unauthenticatedSearch, setUnauthenticatedSearch] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const closePalette = useCallback(() => {
    setCommandPaletteOpen(false);
    setQuery("");
    setRecords([]);
    setSearching(false);
    setUnauthenticatedSearch(false);
    setActiveIndex(0);
  }, [setCommandPaletteOpen]);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [commandPaletteOpen]);

  // Debounced live tenant-isolated RBAC global search (disabled in public static demo)
  useEffect(() => {
    if (!commandPaletteOpen || isStaticDemo) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setUnauthenticatedSearch(false);
      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(trimmed)}`,
          {
            credentials: "same-origin",
            signal: controller.signal,
          },
        );
        if (res.status === 401 || res.status === 403) {
          setUnauthenticatedSearch(true);
          setRecords([]);
          return;
        }
        if (!res.ok) {
          setRecords([]);
          return;
        }
        const json = (await res.json()) as {
          ok?: boolean;
          data?: { results?: SearchApiRecord[] };
        };
        setRecords(json.data?.results ?? []);
      } catch {
        if (!controller.signal.aborted) {
          setRecords([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 220);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [commandPaletteOpen, isStaticDemo, query]);

  const items = useMemo<readonly PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const effectiveRecords = q.length >= 2 ? records : [];

    const navItems: PaletteItem[] = isStaticDemo
      ? [
          { id: "nav-home", group: "navigation", label: t.common.home, subtitle: "/", action: () => router.push("/") },
          { id: "nav-demo", group: "navigation", label: t.common.publicDemo, subtitle: "/demo", action: () => router.push("/demo") },
        ]
      : [
          { id: "nav-home", group: "navigation", label: t.common.home, subtitle: "/", action: () => router.push("/") },
          { id: "nav-demo", group: "navigation", label: t.common.publicDemo, subtitle: "/demo", action: () => router.push("/demo") },
          { id: "nav-dashboard", group: "navigation", label: t.nav.overview, subtitle: "/dashboard", action: () => router.push("/dashboard") },
          { id: "nav-orders", group: "navigation", label: t.nav.orders, subtitle: "/dashboard/orders", action: () => router.push("/dashboard/orders") },
          { id: "nav-shipments", group: "navigation", label: t.nav.shipments, subtitle: "/dashboard/shipments", action: () => router.push("/dashboard/shipments") },
          { id: "nav-couriers", group: "navigation", label: t.nav.couriers, subtitle: "/dashboard/couriers", action: () => router.push("/dashboard/couriers") },
          { id: "nav-recon", group: "navigation", label: t.nav.reconciliation, subtitle: "/dashboard/reconciliation", action: () => router.push("/dashboard/reconciliation") },
          { id: "nav-discrepancies", group: "navigation", label: t.nav.discrepancies, subtitle: "/dashboard/discrepancies", action: () => router.push("/dashboard/discrepancies") },
          { id: "nav-settlements", group: "navigation", label: t.nav.settlements, subtitle: "/dashboard/settlements", action: () => router.push("/dashboard/settlements") },
          { id: "nav-receipts", group: "navigation", label: t.nav.receipts, subtitle: "/dashboard/receipts", action: () => router.push("/dashboard/receipts") },
          { id: "nav-import", group: "navigation", label: t.nav.importData, subtitle: "/dashboard/import", action: () => router.push("/dashboard/import") },
          { id: "nav-reports", group: "navigation", label: t.nav.reports, subtitle: "/dashboard/reports", action: () => router.push("/dashboard/reports") },
          { id: "nav-team", group: "navigation", label: t.nav.team, subtitle: "/dashboard/team", action: () => router.push("/dashboard/team") },
          { id: "nav-account", group: "navigation", label: t.common.account, subtitle: "/account", action: () => router.push("/account") },
        ];

    const entityLabels: Record<SearchApiRecord["entityType"], string> = {
      order: t.commandPalette.entityOrder,
      shipment: t.commandPalette.entityShipment,
      courier: t.commandPalette.entityCourier,
      settlement: t.commandPalette.entitySettlement,
      receipt: t.commandPalette.entityReceipt,
      discrepancy: t.commandPalette.entityDiscrepancy,
    };

    const recordItems: PaletteItem[] = effectiveRecords.map((rec) => ({
      id: `rec-${rec.entityType}-${rec.id}`,
      group: "records",
      label: rec.title,
      subtitle: rec.subtitle,
      badge: `${entityLabels[rec.entityType]} • ${rec.status}`,
      action: () => router.push(rec.href),
    }));

    const prefItems: PaletteItem[] = [
      ...THEME_MODES.map((mode) => ({
        id: `theme-${mode}`,
        group: "preferences" as const,
        label: `${t.common.switchTheme}: ${
          mode === "light"
            ? t.common.themeLight
            : mode === "dark"
              ? t.common.themeDark
              : t.common.themeSystem
        }`,
        action: () => {
          setThemeMode(mode);
          toast(t.common.preferencesUpdated, "success");
        },
      })),
      ...listSupportedLocales().map((loc) => ({
        id: `lang-${loc.code}`,
        group: "preferences" as const,
        label: `${t.common.switchLanguage}: ${loc.nativeName}`,
        action: () => {
          setLocale(loc.code);
          toast(t.common.preferencesUpdated, "success");
        },
      })),
    ];

    const filteredNav = q
      ? navItems.filter(
          (i) =>
            i.label.toLowerCase().includes(q) ||
            (i.subtitle ?? "").toLowerCase().includes(q),
        )
      : navItems.slice(0, 8);

    const filteredPref = q
      ? prefItems.filter((i) => i.label.toLowerCase().includes(q))
      : prefItems;

    return [...recordItems, ...filteredNav, ...filteredPref];
  }, [isStaticDemo, records, query, router, setLocale, setThemeMode, t, toast]);

  if (!commandPaletteOpen) {
    return null;
  }

  const safeActiveIndex =
    items.length === 0 ? 0 : Math.min(activeIndex, items.length - 1);

  function runItem(item: PaletteItem) {
    closePalette();
    item.action();
  }

  function handleQueryChange(nextValue: string) {
    setQuery(nextValue);
    setActiveIndex(0);
    if (nextValue.trim().length < 2) {
      setRecords([]);
      setSearching(false);
      setUnauthenticatedSearch(false);
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closePalette();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) =>
        items.length === 0 ? 0 : (prev + 1) % items.length,
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) =>
        items.length === 0 ? 0 : (prev - 1 + items.length) % items.length,
      );
      return;
    }
    if (event.key === "Enter" && items[safeActiveIndex]) {
      event.preventDefault();
      runItem(items[safeActiveIndex]!);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/60 px-4 pt-[12vh] backdrop-blur-xs"
      onClick={closePalette}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t.commandPalette.title}
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-[#0D1B30]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <svg
            width="18"
            height="18"
            viewBox="0 0 20 20"
            fill="none"
            className="shrink-0 text-slate-400"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.6" />
            <path d="M13.5 13.5L17 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t.commandPalette.inputPlaceholder}
            aria-label={t.commandPalette.title}
            className="w-full border-0 bg-transparent text-sm text-[#0B1B34] placeholder:text-slate-400 focus:outline-none dark:text-white"
          />
          <button
            type="button"
            onClick={closePalette}
            className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:text-[#0B1B34] dark:border-slate-700 dark:text-slate-400 dark:hover:text-white"
          >
            Esc
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {searching && (
            <p className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
              {t.commandPalette.searching}
            </p>
          )}

          {unauthenticatedSearch && query.trim().length >= 2 && (
            <p className="px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400">
              {t.commandPalette.searchError}
            </p>
          )}

          {items.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
              {t.commandPalette.noMatches}
            </p>
          ) : (
            <ul role="listbox" aria-label={t.commandPalette.title} className="space-y-1">
              {items.map((item, idx) => {
                const isSelected = idx === safeActiveIndex;
                return (
                  <li key={item.id} role="option" aria-selected={isSelected}>
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => runItem(item)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition-colors ${
                        isSelected
                          ? "bg-[#1D4ED8] text-white"
                          : "text-[#0B1B34] hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800/80"
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{item.label}</p>
                        {item.subtitle && (
                          <p
                            className={`truncate text-xs ${
                              isSelected
                                ? "text-blue-100"
                                : "text-slate-500 dark:text-slate-400"
                            }`}
                          >
                            {item.subtitle}
                          </p>
                        )}
                      </div>
                      {item.badge && (
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            isSelected
                              ? "bg-white/20 text-white"
                              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-2.5 text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <span>{t.commandPalette.emptyQueryHint}</span>
          <div className="flex items-center gap-3">
            <span>↑↓ {t.commandPalette.footerNavigate}</span>
            <span>↵ {t.commandPalette.footerSelect}</span>
            <span>Esc {t.commandPalette.footerClose}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
