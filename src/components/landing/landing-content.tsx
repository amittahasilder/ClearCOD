"use client";

import Link from "next/link";

import { useAppPreferences } from "@/components/providers/app-providers";
import { ReconciliationPreview } from "@/components/reconciliation-preview";
import { SiteHeader } from "@/components/site-header";
import { BrandLogo } from "@/components/ui/brand-logo";
import { APP_BRAND } from "@/lib/config/brand";

export function LandingContent() {
  const { t } = useAppPreferences();
  const isStaticDemo = process.env.NEXT_PUBLIC_STATIC_DEMO_MODE === "true";
  const sandboxLoginUrl =
    process.env.NEXT_PUBLIC_SANDBOX_LOGIN_URL ||
    "https://clearcod-sandbox.vercel.app/login";

  const targetRoles = [
    t.landing.roleOwners,
    t.landing.roleApparel,
    t.landing.roleOps,
    t.landing.roleFinance,
  ] as const;

  const workflowSteps = [
    {
      number: "01",
      title: t.landing.step1Title,
      description: t.landing.step1Desc,
    },
    {
      number: "02",
      title: t.landing.step2Title,
      description: t.landing.step2Desc,
    },
    {
      number: "03",
      title: t.landing.step3Title,
      description: t.landing.step3Desc,
    },
  ] as const;

  const benefits = [
    {
      audience: t.landing.benefit1Audience,
      title: t.landing.benefit1Title,
      description: t.landing.benefit1Desc,
    },
    {
      audience: t.landing.benefit2Audience,
      title: t.landing.benefit2Title,
      description: t.landing.benefit2Desc,
    },
    {
      audience: t.landing.benefit3Audience,
      title: t.landing.benefit3Title,
      description: t.landing.benefit3Desc,
    },
    {
      audience: t.landing.benefit4Audience,
      title: t.landing.benefit4Title,
      description: t.landing.benefit4Desc,
    },
  ] as const;

  return (
    <div id="top" className="flex min-h-screen flex-col bg-white text-[#0B1B34] dark:bg-[#071122] dark:text-slate-100">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-[#0B1B34] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white"
      >
        {t.common.skipToMain}
      </a>

      <SiteHeader />

      <main id="main-content" className="flex-1">
        {/* Hero Section */}
        <section
          aria-labelledby="hero-heading"
          className="border-b border-slate-200/80 bg-gradient-to-b from-slate-50/90 via-white to-white dark:border-slate-800 dark:from-[#0D1B30] dark:via-[#071122] dark:to-[#071122]"
        >
          <div className="mx-auto max-w-6xl px-4 pt-16 pb-16 sm:px-6 sm:pt-22 sm:pb-20 lg:px-8 lg:pt-26 lg:pb-24">
            <div className="mx-auto max-w-3xl text-center">
              <p className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-2xs dark:border-slate-700 dark:bg-[#0D1B30] dark:text-slate-200">
                <span
                  className="h-1.5 w-1.5 rounded-full bg-[#1D4ED8] dark:bg-blue-400"
                  aria-hidden="true"
                />
                {t.landing.badge}
              </p>

              <h1
                id="hero-heading"
                className="mt-6 text-4xl font-semibold tracking-tight text-[#0B1B34] sm:text-5xl lg:text-[3.5rem] lg:leading-[1.12] dark:text-white"
              >
                {t.landing.heroTitle}
              </h1>

              <p className="mx-auto mt-6 max-w-2xl text-base leading-7 text-slate-600 sm:text-lg sm:leading-8 dark:text-slate-300">
                {t.landing.heroSubtitle}
              </p>

              <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <Link
                  href="/demo"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] px-6 py-3 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:w-auto"
                >
                  {t.common.exploreDemo}
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M3.5 8H12.5M12.5 8L8.5 4M12.5 8L8.5 12"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </Link>
                <a
                  href="#how-it-works"
                  className="inline-flex w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-6 py-3 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:w-auto dark:border-slate-700 dark:bg-[#0D1B30] dark:text-slate-100 dark:hover:bg-slate-800"
                >
                  {t.landing.heroSecondaryCta}
                </a>
              </div>
            </div>

            <div className="mt-14 border-t border-slate-200/80 pt-8 text-center dark:border-slate-800">
              <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {t.landing.builtFor}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5 sm:gap-3">
                {targetRoles.map((roleLabel) => (
                  <span
                    key={roleLabel}
                    className="rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-[#0D1B30] dark:text-slate-200"
                  >
                    {roleLabel}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Product Preview Section */}
        <section
          id="preview"
          aria-labelledby="preview-heading"
          className="scroll-mt-20 border-b border-slate-200/80 bg-white py-16 sm:py-22 dark:border-slate-800 dark:bg-[#071122]"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-2xl text-center">
              <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8] dark:text-blue-400">
                {t.landing.previewEyebrow}
              </p>
              <h2
                id="preview-heading"
                className="mt-2.5 text-2xl font-semibold tracking-tight text-[#0B1B34] sm:text-3xl dark:text-white"
              >
                {t.landing.previewTitle}
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-600 sm:text-base dark:text-slate-300">
                {t.landing.previewSubtitle}
              </p>
            </div>

            <div className="mt-10">
              <ReconciliationPreview />
            </div>
          </div>
        </section>

        {/* How It Works Section */}
        <section
          id="how-it-works"
          aria-labelledby="how-it-works-heading"
          className="scroll-mt-20 border-b border-slate-200/80 bg-slate-50/70 py-16 sm:py-22 dark:border-slate-800 dark:bg-[#0A1628]"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-2xl text-center">
              <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8] dark:text-blue-400">
                {t.landing.workflowEyebrow}
              </p>
              <h2
                id="how-it-works-heading"
                className="mt-2.5 text-2xl font-semibold tracking-tight text-[#0B1B34] sm:text-3xl dark:text-white"
              >
                {t.landing.workflowTitle}
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-600 sm:text-base dark:text-slate-300">
                {t.landing.workflowSubtitle}
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-3">
              {workflowSteps.map((step) => (
                <article
                  key={step.number}
                  className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-[#0D1B30]"
                >
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 font-mono text-xs font-semibold text-[#1D4ED8] dark:bg-blue-500/15 dark:text-blue-300">
                    {step.number}
                  </span>
                  <h3 className="mt-4 text-lg font-semibold text-[#0B1B34] dark:text-white">
                    {step.title}
                  </h3>
                  <p className="mt-2.5 text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {step.description}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* Benefits Section */}
        <section
          id="benefits"
          aria-labelledby="benefits-heading"
          className="scroll-mt-20 border-b border-slate-200/80 bg-white py-16 sm:py-22 dark:border-slate-800 dark:bg-[#071122]"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-2xl text-center">
              <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8] dark:text-blue-400">
                {t.landing.benefitsEyebrow}
              </p>
              <h2
                id="benefits-heading"
                className="mt-2.5 text-2xl font-semibold tracking-tight text-[#0B1B34] sm:text-3xl dark:text-white"
              >
                {t.landing.benefitsTitle}
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-600 sm:text-base dark:text-slate-300">
                {t.landing.benefitsSubtitle}
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-2">
              {benefits.map((item) => (
                <article
                  key={item.audience}
                  className="rounded-2xl border border-slate-200 bg-slate-50/70 p-6 dark:border-slate-800 dark:bg-[#0D1B30]"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8] dark:text-blue-400">
                    {item.audience}
                  </p>
                  <h3 className="mt-2 text-lg font-semibold text-[#0B1B34] dark:text-white">
                    {item.title}
                  </h3>
                  <p className="mt-2.5 text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {item.description}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* Bottom CTA Section */}
        <section
          aria-labelledby="cta-heading"
          className="bg-[#0B1B34] py-16 text-white sm:py-20"
        >
          <div className="mx-auto max-w-4xl px-4 text-center sm:px-6 lg:px-8">
            <p className="text-xs font-semibold uppercase tracking-widest text-blue-300">
              {t.landing.ctaEyebrow}
            </p>
            <h2
              id="cta-heading"
              className="mt-2.5 text-2xl font-semibold tracking-tight text-white sm:text-3xl"
            >
              {t.landing.ctaTitle}
            </h2>
            <p className="mx-auto mt-3 max-w-2xl text-sm leading-6 text-slate-300 sm:text-base">
              {t.landing.ctaSubtitle}
            </p>
            <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <Link
                href="/demo"
                className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-6 py-3 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#2563EB] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:w-auto"
              >
                {t.landing.ctaPrimary}
              </Link>
              {isStaticDemo ? (
                <a
                  href={sandboxLoginUrl}
                  className="inline-flex w-full items-center justify-center rounded-lg border border-slate-600 bg-transparent px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:w-auto"
                >
                  {t.landing.ctaSecondary}
                </a>
              ) : (
                <Link
                  href="/login"
                  className="inline-flex w-full items-center justify-center rounded-lg border border-slate-600 bg-transparent px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:w-auto"
                >
                  {t.landing.ctaSecondary}
                </Link>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0D1B30]">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8 dark:text-slate-400">
          <div className="space-y-1.5">
            <BrandLogo />
            <p className="max-w-md">{t.landing.footerSummary}</p>
          </div>
          <div className="space-y-1 sm:text-right">
            <p>{t.landing.footerNote}</p>
            <p>
              © 2026 {APP_BRAND.name}. {t.landing.footerRights}
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
