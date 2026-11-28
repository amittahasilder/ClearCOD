import Link from "next/link";

import { ReconciliationPreview } from "@/components/reconciliation-preview";
import { SiteHeader } from "@/components/site-header";

const TARGET_ROLES = [
  "Online Store Owners",
  "Apparel Sellers",
  "Operations Managers",
  "Finance Teams",
] as const;

const WORKFLOW_STEPS = [
  {
    number: "01",
    title: "Import records",
    description:
      "Bring your order dispatch log, courier COD settlement statements, and payout deposit records into one consistent workspace instead of piecing together scattered spreadsheets.",
  },
  {
    number: "02",
    title: "Review differences",
    description:
      "Surface order-by-order discrepancies immediately—spot short COD remittances, unexpected weight or delivery charges, unrecorded returns, and missing payout lines.",
  },
  {
    number: "03",
    title: "Confirm receipts",
    description:
      "Match approved courier settlement totals against actual bank or merchant account receipts so your operations and finance teams close every cycle with clarity.",
  },
] as const;

const BENEFITS = [
  {
    audience: "Online Ecommerce Store Owners",
    title: "See exact cash owed across every courier batch",
    description:
      "Cash-on-delivery payouts arrive bundled and delayed after multiple deductions. Structured reconciliation turns opaque lump-sum deposits back into order-level accountability.",
  },
  {
    audience: "Apparel & Fashion Sellers",
    title: "Keep high-return and partial-delivery fees transparent",
    description:
      "Apparel orders frequently involve size exchanges, partial deliveries, and return charges. Comparing courier deductions against warehouse return records protects thin unit margins.",
  },
  {
    audience: "Operations Managers",
    title: "Resolve courier disputes with parcel-level evidence",
    description:
      "Instead of manually cross-checking hundreds of consignment numbers, operations teams get a clear list of flagged parcel IDs and exact variance amounts to follow up on.",
  },
  {
    audience: "Finance Teams",
    title: "Maintain an audit-ready COD receivable ledger",
    description:
      "Separate expected COD revenue, courier service fees, pending receivables, and confirmed bank receipts cleanly—reducing end-of-month reconciliation friction.",
  },
] as const;

export default function HomePage() {
  return (
    <div id="top" className="flex min-h-screen flex-col bg-white text-[#0B1B34]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-[#0B1B34] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white"
      >
        Skip to main content
      </a>

      <SiteHeader />

      <main id="main-content" className="flex-1">
        {/* Hero Section */}
        <section
          aria-labelledby="hero-heading"
          className="border-b border-slate-200/80 bg-gradient-to-b from-slate-50/90 via-white to-white"
        >
          <div className="mx-auto max-w-6xl px-4 pt-16 pb-16 sm:px-6 sm:pt-22 sm:pb-20 lg:px-8 lg:pt-26 lg:pb-24">
            <div className="mx-auto max-w-3xl text-center">
              <p className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-2xs">
                <span
                  className="h-1.5 w-1.5 rounded-full bg-[#1D4ED8]"
                  aria-hidden="true"
                />
                COD Settlement Reconciliation for Bangladesh Ecommerce
              </p>

              <h1
                id="hero-heading"
                className="mt-6 text-4xl font-semibold tracking-tight text-[#0B1B34] sm:text-5xl lg:text-[3.5rem] lg:leading-[1.1]"
              >
                Know What Your Courier Owes You.
              </h1>

              <p className="mx-auto mt-6 max-w-2xl text-base leading-7 text-slate-600 sm:text-lg sm:leading-8">
                ClearCOD is a settlement reconciliation platform designed for
                Bangladesh ecommerce merchants. Compare dispatched COD orders
                against courier statements and payout receipts to catch missing
                remittances, fee deductions, and unrecorded returns before they
                slip through the cracks.
              </p>

              <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <Link
                  href="/demo"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] px-6 py-3 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:w-auto"
                >
                  Explore Demo
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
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
                  className="inline-flex w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-6 py-3 text-sm font-medium text-[#0B1B34] transition-colors hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:w-auto"
                >
                  See How It Works
                </a>
                <a
                  href="#preview"
                  className="inline-flex w-full items-center justify-center rounded-lg px-4 py-3 text-sm font-medium text-slate-600 transition-colors hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] sm:w-auto"
                >
                  Inspect Sample Preview
                </a>
              </div>
            </div>

            {/* Designed-for strip */}
            <div className="mt-14 border-t border-slate-200/80 pt-8">
              <p className="text-center text-xs font-medium uppercase tracking-widest text-slate-500">
                Designed for Bangladesh ecommerce operations
              </p>
              <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {TARGET_ROLES.map((role) => (
                  <li
                    key={role}
                    className="rounded-lg border border-slate-200/80 bg-white px-4 py-3 text-center text-sm font-medium text-slate-700"
                  >
                    {role}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* Visual Product Preview Section */}
        <section
          id="preview"
          aria-labelledby="preview-heading"
          className="scroll-mt-20 border-b border-slate-200/80 bg-slate-50/60 py-18 sm:py-24"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
                Product Preview
              </p>
              <h2
                id="preview-heading"
                className="mt-2.5 text-2xl font-semibold tracking-tight text-[#0B1B34] sm:text-3xl"
              >
                One ledger for expected COD, courier statements, and actual
                receipts
              </h2>
              <p className="mt-3 text-base leading-7 text-slate-600">
                Below is an interactive layout preview using synthetic BDT
                sample records to illustrate how ClearCOD highlights mismatches
                and pending payouts at the order level.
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
          className="scroll-mt-20 border-b border-slate-200/80 bg-white py-18 sm:py-24"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
                How It Works
              </p>
              <h2
                id="how-it-works-heading"
                className="mt-2.5 text-2xl font-semibold tracking-tight text-[#0B1B34] sm:text-3xl"
              >
                Three clear steps to reconcile every COD settlement
              </h2>
              <p className="mt-3 text-base leading-7 text-slate-600">
                A structured workflow designed to replace ad-hoc spreadsheet
                matching with repeatable financial control.
              </p>
            </div>

            <ol className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-3">
              {WORKFLOW_STEPS.map((step) => (
                <li
                  key={step.number}
                  className="flex flex-col rounded-2xl border border-slate-200 bg-slate-50/50 p-6 sm:p-7"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-blue-200 bg-blue-50 font-mono text-sm font-semibold text-[#1D4ED8]">
                      {step.number}
                    </span>
                    <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                      Step {step.number}
                    </span>
                  </div>
                  <h3 className="mt-6 text-lg font-semibold text-[#0B1B34]">
                    {step.title}
                  </h3>
                  <p className="mt-2.5 text-sm leading-6 text-slate-600">
                    {step.description}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Benefits / Business Problem Section */}
        <section
          id="benefits"
          aria-labelledby="benefits-heading"
          className="scroll-mt-20 border-b border-slate-200/80 bg-slate-50/60 py-18 sm:py-24"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
              <div className="lg:col-span-5">
                <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
                  The Business Problem
                </p>
                <h2
                  id="benefits-heading"
                  className="mt-2.5 text-2xl font-semibold tracking-tight text-[#0B1B34] sm:text-3xl"
                >
                  Why courier COD settlements break down in manual spreadsheets
                </h2>
                <p className="mt-4 text-base leading-7 text-slate-600">
                  In Bangladesh ecommerce, most revenue moves through
                  cash-on-delivery. Couriers collect cash at the doorstep,
                  deduct delivery charges, COD commissions, weight adjustments,
                  and return fees, and settle balances days later in combined
                  payouts.
                </p>
                <p className="mt-4 text-base leading-7 text-slate-600">
                  Without an order-level reconciliation process, teams spend
                  hours matching parcel IDs manually—and small discrepancies
                  quietly accumulate across weekly settlements.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:col-span-7">
                {BENEFITS.map((benefit) => (
                  <article
                    key={benefit.title}
                    className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs"
                  >
                    <p className="text-xs font-medium text-[#1D4ED8]">
                      {benefit.audience}
                    </p>
                    <h3 className="mt-2 text-base font-semibold text-[#0B1B34]">
                      {benefit.title}
                    </h3>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      {benefit.description}
                    </p>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Call to Action Section */}
        <section
          aria-labelledby="cta-heading"
          className="bg-white py-18 sm:py-24"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="rounded-2xl bg-[#0B1B34] px-6 py-12 text-white shadow-sm sm:px-12 sm:py-16">
              <div className="mx-auto max-w-2xl text-center">
                <p className="text-xs font-semibold uppercase tracking-widest text-blue-300">
                  Built for Financial Clarity
                </p>
                <h2
                  id="cta-heading"
                  className="mt-3 text-2xl font-semibold tracking-tight text-white sm:text-3xl"
                >
                  Bring structure to your courier COD reconciliation workflow
                </h2>
                <p className="mt-4 text-base leading-7 text-slate-300">
                  ClearCOD is currently in active early development for
                  Bangladesh ecommerce merchants. Review the three-step
                  reconciliation workflow or inspect the interactive sample
                  workbench above.
                </p>
                <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
                  <Link
                    href="/demo"
                    className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-[#2563EB] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300 sm:w-auto"
                  >
                    Explore Demo
                  </Link>
                  <a
                    href="#how-it-works"
                    className="inline-flex w-full items-center justify-center rounded-lg border border-slate-600 bg-transparent px-6 py-3 text-sm font-medium text-white transition-colors hover:border-slate-400 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300 sm:w-auto"
                  >
                    Review How It Works
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-slate-50">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <a
                href="#top"
                className="text-base font-semibold tracking-tight text-[#0B1B34]"
              >
                Clear<span className="text-[#1D4ED8]">COD</span>
              </a>
              <p className="mt-1 text-sm text-slate-600">
                Courier cash-on-delivery settlement reconciliation for
                Bangladesh ecommerce merchants.
              </p>
            </div>

            <nav
              aria-label="Footer navigation"
              className="flex flex-wrap items-center gap-6 text-sm text-slate-600"
            >
              <a
                href="#top"
                className="transition-colors hover:text-[#0B1B34]"
              >
                Top
              </a>
              <a
                href="#preview"
                className="transition-colors hover:text-[#0B1B34]"
              >
                Product Preview
              </a>
              <a
                href="#how-it-works"
                className="transition-colors hover:text-[#0B1B34]"
              >
                How It Works
              </a>
              <a
                href="#benefits"
                className="transition-colors hover:text-[#0B1B34]"
              >
                Benefits
              </a>
            </nav>
          </div>

          <div className="mt-8 flex flex-col gap-2 border-t border-slate-200 pt-6 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
            <p>© 2026 ClearCOD. All rights reserved.</p>
            <p>
              Early product preview: synthetic sample data shown for
              illustration; live courier integrations are not active yet.
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
