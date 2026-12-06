import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/components/auth/auth-shell";
import { RegisterForm } from "@/components/auth/register-form";

export const metadata: Metadata = {
  title: "Create Account — ClearCOD",
  description:
    "Create a ClearCOD authentication profile (local development mode).",
};

export default function RegisterPage() {
  const isGoogleOnlySandbox =
    process.env.NEXT_PUBLIC_ONLINE_SANDBOX_MODE === "true" &&
    process.env.NEXT_PUBLIC_SANDBOX_GOOGLE_OAUTH === "true";

  return (
    <AuthShell>
      {isGoogleOnlySandbox ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8 dark:border-slate-800 dark:bg-[#0D1B30]">
          <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8] dark:text-blue-400">
            Online Sandbox Access
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34] dark:text-white">
            Email sign-up is disabled in this sandbox
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
            This isolated online sandbox authenticates approved test accounts
            strictly through verified Google OAuth. Transactional email
            verification requires a verified custom Resend domain.
          </p>
          <Link
            href="/login"
            className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            Continue to Sandbox Sign In →
          </Link>
        </div>
      ) : (
        <RegisterForm />
      )}
    </AuthShell>
  );
}
