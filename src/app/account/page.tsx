import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthShell } from "@/components/auth/auth-shell";
import { LogoutButton } from "@/components/auth/logout-button";
import { getAuth } from "@/server/auth/auth";

export const instant = false;

export const metadata: Metadata = {
  title: "Account — ClearCOD",
  description: "Your ClearCOD verified authentication profile.",
};

function formatIsoDateUtc(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unavailable";
  }
  return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

export default async function AccountPage() {
  const requestHeaders = await headers();
  const sessionResult = await getAuth().api.getSession({
    headers: requestHeaders,
  });

  if (!sessionResult?.session || !sessionResult.user) {
    redirect("/login");
  }

  // Reject any previously created unverified session from accessing protected account pages.
  if (!sessionResult.user.emailVerified) {
    redirect("/verify-email?reason=unverified");
  }

  const { user, session } = sessionResult;

  return (
    <AuthShell wide>
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Authenticated Session
            </p>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#0B1B34]">
              Account Profile
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              Session and email verification status confirmed server-side
              against the ClearCOD authentication database.
            </p>
          </div>
          <LogoutButton />
        </div>

        <dl className="mt-6 divide-y divide-slate-200 text-sm">
          <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
            <dt className="font-medium text-slate-500">Full Name</dt>
            <dd className="font-medium text-[#0B1B34]">{user.name}</dd>
          </div>

          <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
            <dt className="font-medium text-slate-500">Email Address</dt>
            <dd className="font-mono text-xs font-medium text-[#0B1B34] sm:text-sm">
              {user.email}
            </dd>
          </div>

          <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
            <dt className="font-medium text-slate-500">Email Verification</dt>
            <dd>
              <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                Verified
              </span>
            </dd>
          </div>

          <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
            <dt className="font-medium text-slate-500">Auth User ID</dt>
            <dd className="font-mono text-xs text-slate-600">{user.id}</dd>
          </div>

          <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
            <dt className="font-medium text-slate-500">Account Created</dt>
            <dd className="font-mono text-xs text-slate-600">
              {formatIsoDateUtc(user.createdAt)}
            </dd>
          </div>

          <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
            <dt className="font-medium text-slate-500">Session Expires</dt>
            <dd className="font-mono text-xs text-slate-600">
              {formatIsoDateUtc(session.expiresAt)}
            </dd>
          </div>
        </dl>

        <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs leading-5 text-slate-600">
          <p className="font-semibold text-[#0B1B34]">
            Milestone Scope Notice (Step 06B.1)
          </p>
          <p className="mt-1">
            Email verification and password recovery are active in the isolated{" "}
            <span className="font-mono">auth</span> schema. Organization
            onboarding, role-based access control, and merchant financial records
            are not connected yet and will be introduced in the next milestone.
          </p>
          <div className="mt-3 flex flex-wrap gap-4">
            <Link
              href="/demo"
              className="font-medium text-[#1D4ED8] hover:underline"
            >
              Explore Synthetic Reconciliation Demo →
            </Link>
            <Link
              href="/forgot-password"
              className="font-medium text-slate-700 hover:text-[#0B1B34] hover:underline"
            >
              Reset Password
            </Link>
          </div>
        </div>
      </div>
    </AuthShell>
  );
}
