import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/components/auth/auth-shell";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";

export const metadata: Metadata = {
  title: "Forgot Password — ClearCOD",
  description: "Request a single-use ClearCOD password reset link.",
};

export default function ForgotPasswordPage() {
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
            Password reset is unavailable in this sandbox
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
            Sandbox accounts sign in with verified Google OAuth, and email
            password-reset delivery requires a verified custom Resend domain.
          </p>
          <Link
            href="/login"
            className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            Back to Sandbox Sign In →
          </Link>
        </div>
      ) : (
        <ForgotPasswordForm />
      )}
    </AuthShell>
  );
}
