import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthShell } from "@/components/auth/auth-shell";
import { OnboardingForm } from "@/components/onboarding/onboarding-form";
import {
  listAuthorizedOrganizations,
  OrganizationServiceError,
} from "@/server/services/organization-context";

export const instant = false;

export const metadata: Metadata = {
  title: "Workspace Onboarding — ClearCOD",
  description: "Create your initial ClearCOD business workspace.",
};

export default async function OnboardingPage() {
  const requestHeaders = await headers();

  let hasConflictingMembership = false;
  let lookupError: string | null = null;

  try {
    const { activeWorkspaces, allMemberships } =
      await listAuthorizedOrganizations(requestHeaders);

    if (activeWorkspaces.length > 0) {
      redirect("/dashboard");
    }

    if (allMemberships.length > 0) {
      hasConflictingMembership = true;
    }
  } catch (error: unknown) {
    if (error instanceof OrganizationServiceError) {
      if (error.code === "UNAUTHENTICATED") {
        redirect("/login");
      }
      if (error.code === "EMAIL_NOT_VERIFIED") {
        redirect("/verify-email?reason=unverified");
      }
      if (error.code === "DOMAIN_IDENTITY_REQUIRED") {
        redirect("/account");
      }
      lookupError = error.message;
    } else {
      throw error;
    }
  }

  return (
    <AuthShell wide>
      {lookupError ? (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-white p-6 text-sm text-red-800 shadow-xs sm:p-8"
        >
          <p className="font-semibold">Unable to check workspace eligibility</p>
          <p className="mt-1.5">{lookupError}</p>
          <div className="mt-4">
            <Link
              href="/account"
              className="font-medium text-[#1D4ED8] hover:underline"
            >
              Return to Account Profile
            </Link>
          </div>
        </div>
      ) : hasConflictingMembership ? (
        <div className="rounded-2xl border border-amber-200 bg-white p-6 shadow-xs sm:p-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-800">
            Workspace Membership Notice
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34]">
            Existing membership requires resolution
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            Your account already has an inactive or pending workspace
            membership. To protect workspace boundaries, self-service creation
            of a new initial workspace is unavailable while an existing
            membership is unresolved.
          </p>
          <div className="mt-6">
            <Link
              href="/account"
              className="inline-flex items-center justify-center rounded-lg bg-[#0B1B34] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#13294B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              Return to Account Profile
            </Link>
          </div>
        </div>
      ) : (
        <OnboardingForm />
      )}
    </AuthShell>
  );
}
