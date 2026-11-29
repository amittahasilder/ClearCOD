import type { Metadata } from "next";
import { Suspense } from "react";

import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyEmailPanel } from "@/components/auth/verify-email-panel";

export const metadata: Metadata = {
  title: "Verify Email — ClearCOD",
  description: "Verify your ClearCOD email address before signing in.",
};

export default function VerifyEmailPage() {
  return (
    <AuthShell>
      <Suspense
        fallback={
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-xs sm:p-8">
            Loading verification status...
          </div>
        }
      >
        <VerifyEmailPanel />
      </Suspense>
    </AuthShell>
  );
}
