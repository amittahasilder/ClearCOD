import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthShell } from "@/components/auth/auth-shell";
import { LogoutButton } from "@/components/auth/logout-button";
import { ProfileSetupCard } from "@/components/auth/profile-setup-card";
import {
  getAuthenticatedDomainIdentity,
  IdentityMappingError,
  type DomainUserIdentity,
  type VerifiedAuthSession,
} from "@/server/services/user-identity";

export const instant = false;

export const metadata: Metadata = {
  title: "Account — ClearCOD",
  description: "Your ClearCOD verified authentication and application profile.",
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

  let session!: VerifiedAuthSession;
  let domainIdentity: DomainUserIdentity | null = null;
  let profileLookupError: string | null = null;

  try {
    const resolved = await getAuthenticatedDomainIdentity(requestHeaders);
    session = resolved.session;
    domainIdentity = resolved.identity;
  } catch (error: unknown) {
    if (error instanceof IdentityMappingError) {
      if (error.code === "UNAUTHENTICATED") {
        redirect("/login");
      }
      if (error.code === "EMAIL_NOT_VERIFIED") {
        redirect("/verify-email?reason=unverified");
      }
      profileLookupError = error.message;
    } else {
      throw error;
    }
  }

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

        {profileLookupError ? (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {profileLookupError}
          </div>
        ) : (
          <>
            <dl className="mt-6 divide-y divide-slate-200 text-sm">
              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500">Full Name</dt>
                <dd className="font-medium text-[#0B1B34]">{session.name}</dd>
              </div>

              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500">Email Address</dt>
                <dd className="font-mono text-xs font-medium text-[#0B1B34] sm:text-sm">
                  {session.email}
                </dd>
              </div>

              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500">
                  Email Verification
                </dt>
                <dd>
                  <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                    Verified
                  </span>
                </dd>
              </div>

              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500">
                  Application Profile
                </dt>
                <dd>
                  {domainIdentity ? (
                    <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                      Ready
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                      Setup Required
                    </span>
                  )}
                </dd>
              </div>

              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500">Account Created</dt>
                <dd className="font-mono text-xs text-slate-600">
                  {formatIsoDateUtc(session.userCreatedAt)}
                </dd>
              </div>

              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500">Session Expires</dt>
                <dd className="font-mono text-xs text-slate-600">
                  {formatIsoDateUtc(session.sessionExpiresAt)}
                </dd>
              </div>
            </dl>

            <ProfileSetupCard
              initialMapped={Boolean(domainIdentity)}
              initialCreatedAt={domainIdentity?.createdAt}
            />
          </>
        )}

        <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs leading-5 text-slate-600">
          <p className="font-semibold text-[#0B1B34]">
            Milestone Scope Notice (Step 06B.2)
          </p>
          <p className="mt-1">
            Verified sign-in accounts can now initialize their personal ClearCOD
            application profile securely. Organization onboarding, role-based
            access control, and merchant financial records remain disconnected
            until the next milestone.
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
