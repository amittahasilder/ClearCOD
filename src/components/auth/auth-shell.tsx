import Link from "next/link";
import type { ReactNode } from "react";

interface AuthShellProps {
  readonly children: ReactNode;
  readonly wide?: boolean;
}

export function AuthShell({ children, wide = false }: AuthShellProps) {
  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-[#0B1B34]">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
            aria-label="ClearCOD Home"
          >
            <span
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0B1B34] text-white shadow-xs"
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
                  stroke="#60A5FA"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="text-lg font-semibold tracking-tight text-[#0B1B34]">
              Clear<span className="text-[#1D4ED8]">COD</span>
            </span>
          </Link>

          <nav
            aria-label="Authentication navigation"
            className="flex items-center gap-4 text-sm"
          >
            <Link
              href="/demo"
              className="whitespace-nowrap font-medium text-slate-600 transition-colors hover:text-[#0B1B34] focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
            >
              Explore Demo
            </Link>
            <Link
              href="/"
              className="whitespace-nowrap font-medium text-slate-600 transition-colors hover:text-[#0B1B34] focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
            >
              Home
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
        <div className={`w-full ${wide ? "max-w-2xl" : "max-w-md"}`}>
          {children}
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-5 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>© 2026 ClearCOD. Local development authentication preview.</p>
          <p>Synthetic test accounts only — isolated local email verification active.</p>
        </div>
      </footer>
    </div>
  );
}
