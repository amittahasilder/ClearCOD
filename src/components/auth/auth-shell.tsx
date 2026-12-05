"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { useAppPreferences } from "@/components/providers/app-providers";
import { BrandLogo } from "@/components/ui/brand-logo";
import {
  LanguageSelector,
  ThemeToggle,
} from "@/components/ui/preferences-controls";
import { APP_BRAND } from "@/lib/config/brand";

interface AuthShellProps {
  readonly children: ReactNode;
  readonly wide?: boolean;
}

export function AuthShell({ children, wide = false }: AuthShellProps) {
  const { t } = useAppPreferences();

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-[#0B1B34] dark:bg-[#071122] dark:text-slate-100">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0D1B30]">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="inline-flex shrink-0 items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
            aria-label={`${APP_BRAND.name} ${t.common.home}`}
          >
            <BrandLogo />
          </Link>

          <nav
            aria-label="Authentication navigation"
            className="flex items-center gap-2 sm:gap-3 text-sm"
          >
            <LanguageSelector compact />
            <ThemeToggle compact />
            <Link
              href="/demo"
              className="hidden whitespace-nowrap font-medium text-slate-600 transition-colors hover:text-[#0B1B34] focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] sm:inline dark:text-slate-300 dark:hover:text-white"
            >
              {t.common.exploreDemo}
            </Link>
            <Link
              href="/"
              className="whitespace-nowrap font-medium text-slate-600 transition-colors hover:text-[#0B1B34] focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] dark:text-slate-300 dark:hover:text-white"
            >
              {t.common.home}
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
        <div className={`w-full ${wide ? "max-w-2xl" : "max-w-md"}`}>
          {children}
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0D1B30]">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-5 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8 dark:text-slate-400">
          <p>
            © 2026 {APP_BRAND.name}. {t.auth.footerNotice}
          </p>
          <p>{t.auth.footerSynthetic}</p>
        </div>
      </footer>
    </div>
  );
}
