"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useAppPreferences } from "@/components/providers/app-providers";
import { BrandLogo } from "@/components/ui/brand-logo";
import {
  LanguageSelector,
  ThemeToggle,
} from "@/components/ui/preferences-controls";
import { APP_BRAND } from "@/lib/config/brand";

export function SiteHeader() {
  const { t, openCommandPalette } = useAppPreferences();
  const isStaticDemo = process.env.NEXT_PUBLIC_STATIC_DEMO_MODE === "true";
  const isOnlineSandbox =
    process.env.NEXT_PUBLIC_ONLINE_SANDBOX_MODE === "true";
  const sandboxLoginUrl =
    process.env.NEXT_PUBLIC_SANDBOX_LOGIN_URL ||
    "https://clearcod-sandbox.vercel.app/login";
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const navLinks = [
    { label: t.nav.productPreview, href: "#preview" },
    { label: t.nav.howItWorks, href: "#how-it-works" },
    { label: t.nav.benefits, href: "#benefits" },
  ] as const;

  useEffect(() => {
    if (!mobileMenuOpen) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMobileMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileMenuOpen]);

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur-md dark:border-slate-800 dark:bg-[#0D1B30]/95">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <a
          href="#top"
          className="inline-flex shrink-0 items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
          aria-label={`${APP_BRAND.name} ${t.common.home}`}
        >
          <BrandLogo />
        </a>

        <nav
          aria-label="Primary navigation"
          className="hidden items-center gap-5 lg:flex xl:gap-7"
        >
          {navLinks.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="whitespace-nowrap text-sm font-medium text-slate-600 transition-colors hover:text-[#0B1B34] focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] dark:text-slate-300 dark:hover:text-white"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          <button
            type="button"
            onClick={openCommandPalette}
            aria-label={t.common.commandPaletteHint}
            title={`${t.common.commandPaletteHint} (Ctrl+K)`}
            className="hidden h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] xl:inline-flex dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <svg width="13" height="13" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.7" />
              <path d="M13.5 13.5L17 17" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <kbd className="font-mono text-[10px] opacity-80">Ctrl+K</kbd>
          </button>
          <LanguageSelector compact />
          <ThemeToggle compact />
          {isStaticDemo ? (
            <a
              href={sandboxLoginUrl}
              className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              {t.common.login}
            </a>
          ) : (
            <>
              <Link
                href="/login"
                className="whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white"
              >
                {t.common.login}
              </Link>
              {!isOnlineSandbox && (
                <Link
                  href="/register"
                  className="hidden whitespace-nowrap items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] xl:inline-flex dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                >
                  {t.common.register}
                </Link>
              )}
            </>
          )}
          <Link
            href="/demo"
            className="inline-flex whitespace-nowrap items-center justify-center rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            {t.common.exploreDemo}
          </Link>
        </div>

        <div className="flex items-center gap-1.5 md:hidden">
          <LanguageSelector compact />
          <ThemeToggle compact />
          <button
            ref={menuButtonRef}
            type="button"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition-colors hover:bg-slate-50 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-navigation"
            aria-label={mobileMenuOpen ? t.common.closeMenu : t.common.openMenu}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
          >
            {mobileMenuOpen ? (
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M5 5L15 15M15 5L5 15"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                />
              </svg>
            ) : isOnlineSandbox ? (
              <div className="mt-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <Link
                  href="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {t.common.login}
                </Link>
              </div>
            ) : (
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M3.5 5.5H16.5M3.5 10H16.5M3.5 14.5H16.5"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <nav
          id="mobile-navigation"
          aria-label="Mobile navigation"
          className="border-t border-slate-200 bg-white px-4 py-4 md:hidden dark:border-slate-800 dark:bg-[#0D1B30]"
        >
          <div className="flex flex-col gap-1">
            {navLinks.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-[#0B1B34] dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {item.label}
              </a>
            ))}
            {isStaticDemo ? (
              <div className="mt-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <a
                  href={sandboxLoginUrl}
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {t.common.login}
                </a>
              </div>
            ) : isOnlineSandbox ? (
              <div className="mt-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <Link
                  href="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {t.common.login}
                </Link>
              </div>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <Link
                  href="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {t.common.login}
                </Link>
                <Link
                  href="/register"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {t.common.register}
                </Link>
              </div>
            )}
            <Link
              href="/demo"
              onClick={() => setMobileMenuOpen(false)}
              className="mt-2 inline-flex items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF]"
            >
              {t.common.exploreDemo}
            </Link>
          </div>
        </nav>
      )}
    </header>
  );
}
