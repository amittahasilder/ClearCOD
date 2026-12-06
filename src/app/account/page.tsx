import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthShell } from "@/components/auth/auth-shell";
import { LogoutButton } from "@/components/auth/logout-button";
import { ProfileSetupCard } from "@/components/auth/profile-setup-card";
import { PreferencesPanel } from "@/components/ui/preferences-controls";
import { ROLE_LABELS } from "@/lib/organizations/validation";
import {
  listAuthorizedOrganizations,
  type UserOrganizationMembershipSummary,
} from "@/server/services/organization-context";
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
  let activeWorkspaces: readonly UserOrganizationMembershipSummary[] = [];
  let hasInactiveMembership = false;
  let profileLookupError: string | null = null;

  try {
    const resolved = await getAuthenticatedDomainIdentity(requestHeaders);
    session = resolved.session;
    domainIdentity = resolved.identity;

    if (domainIdentity) {
      const orgSummary = await listAuthorizedOrganizations(requestHeaders, {
        session,
        identity: domainIdentity,
      });
      activeWorkspaces = orgSummary.activeWorkspaces;
      hasInactiveMembership =
        activeWorkspaces.length === 0 && orgSummary.allMemberships.length > 0;
    }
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

  const isOnlineSandbox =
    process.env.NEXT_PUBLIC_ONLINE_SANDBOX_MODE === "true";

  return (
    <AuthShell wide>
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8 dark:border-slate-800 dark:bg-[#0D1B30]">
        <div className="flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-start sm:justify-between dark:border-slate-800">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8] dark:text-blue-400">
              Authenticated Session
            </p>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-[#0B1B34] dark:text-white">
              Account Profile
            </h1>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
              Session, email verification, and workspace status confirmed
              server-side.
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
            <dl className="mt-6 divide-y divide-slate-200 text-sm dark:divide-slate-800">
              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500 dark:text-slate-400">Full Name</dt>
                <dd className="font-medium text-[#0B1B34] dark:text-white">{session.name}</dd>
              </div>

              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500 dark:text-slate-400">Email Address</dt>
                <dd className="font-mono text-xs font-medium text-[#0B1B34] sm:text-sm dark:text-slate-100">
                  {session.email}
                </dd>
              </div>

              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500 dark:text-slate-400">
                  Email Verification
                </dt>
                <dd>
                  <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                    Verified
                  </span>
                </dd>
              </div>

              <div className="flex flex-col justify-between gap-1 py-3.5 sm:flex-row sm:items-center">
                <dt className="font-medium text-slate-500 dark:text-slate-400">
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
                <dt className="font-medium text-slate-500 dark:text-slate-400">
                  Business Workspace
                </dt>
                <dd>
                  {activeWorkspaces.length === 1 ? (
                    <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                      {activeWorkspaces[0]!.organization.name} (
                      {ROLE_LABELS[activeWorkspaces[0]!.membership.role]})
                    </span>
                  ) : activeWorkspaces.length > 1 ? (
                    <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                      {activeWorkspaces.length} Active Workspaces
                    </span>
                  ) : hasInactiveMembership ? (
                    <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                      Membership Inactive / Pending
                    </span>
                  ) : domainIdentity ? (
                    <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                      Setup Required
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                      Complete Profile First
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
              hasActiveWorkspace={
                activeWorkspaces.length > 0 || hasInactiveMembership
              }
            />

            {activeWorkspaces.length > 0 && (
              <section
                aria-labelledby="workspace-ready-heading"
                className="mt-5 rounded-xl border border-blue-200 bg-blue-50/60 p-5 dark:border-blue-900/60 dark:bg-blue-950/30"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8] dark:text-blue-400">
                      {activeWorkspaces.length === 1
                        ? "Active Business Workspace"
                        : "Authorized Business Workspaces"}
                    </p>
                    <h2
                      id="workspace-ready-heading"
                      className="mt-1 text-base font-semibold text-[#0B1B34] dark:text-white"
                    >
                      {activeWorkspaces.length === 1
                        ? activeWorkspaces[0]!.organization.name
                        : `${activeWorkspaces.length} workspaces available`}
                    </h2>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                      {activeWorkspaces.length === 1
                        ? `Role: ${ROLE_LABELS[activeWorkspaces[0]!.membership.role]} • Bangladesh (${activeWorkspaces[0]!.organization.currencyCode}) • ${activeWorkspaces[0]!.organization.timezone}`
                        : activeWorkspaces
                            .map(
                              (w) =>
                                `${w.organization.name} (${ROLE_LABELS[w.membership.role]})`,
                            )
                            .join(" • ")}
                    </p>
                  </div>
                  <Link
                    href="/dashboard"
                    prefetch={false}
                    className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    Open Dashboard →
                  </Link>
                </div>
              </section>
            )}

            {hasInactiveMembership && (
              <div
                role="alert"
                className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-900"
              >
                <p className="font-semibold">
                  Workspace membership is currently inactive or pending
                </p>
                <p className="mt-1">
                  Dashboard access and self-service workspace creation are
                  paused while your existing workspace membership is not active.
                </p>
              </div>
            )}
          </>
        )}

        <PreferencesPanel />

        <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs leading-5 text-slate-600 dark:border-slate-800 dark:bg-[#0A1628] dark:text-slate-300">
          <div className="flex flex-wrap gap-4">
            <Link
              href="/demo"
              className="font-medium text-[#1D4ED8] hover:underline dark:text-blue-400"
            >
              Explore Synthetic Reconciliation Demo →
            </Link>
            {!isOnlineSandbox && (
              <Link
                href="/forgot-password"
                className="font-medium text-slate-700 hover:text-[#0B1B34] hover:underline dark:text-slate-300 dark:hover:text-white"
              >
                Reset Password
              </Link>
            )}
          </div>
        </div>
      </div>
    </AuthShell>
  );
}
