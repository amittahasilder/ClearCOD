"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

interface ProfileSetupCardProps {
  readonly initialMapped: boolean;
  readonly initialCreatedAt?: string;
  readonly hasActiveWorkspace?: boolean;
}

function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Available";
  }
  return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

export function ProfileSetupCard({
  initialMapped,
  initialCreatedAt,
  hasActiveWorkspace = false,
}: ProfileSetupCardProps) {
  const router = useRouter();
  const [mapped, setMapped] = useState(initialMapped);
  const [profileCreatedAt, setProfileCreatedAt] = useState<string | undefined>(
    initialCreatedAt,
  );
  const [submitting, setSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleCompleteSetup() {
    if (submitting) return;

    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch("/api/account/profile-setup", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
        },
        body: "{}",
      });

      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        created?: boolean;
        message?: string;
        profile?: { createdAt?: string };
      } | null;

      if (!response.ok || !payload?.ok) {
        setErrorMessage(
          payload?.message ||
            "Unable to complete application profile setup right now. Please try again.",
        );
        setSubmitting(false);
        return;
      }

      setMapped(true);
      if (payload.profile?.createdAt) {
        setProfileCreatedAt(payload.profile.createdAt);
      }
      setSuccessMessage(
        payload.created
          ? "Your ClearCOD application profile has been created. You can now set up your business workspace."
          : "Your ClearCOD application profile is already linked and ready.",
      );
      setSubmitting(false);
      router.refresh();
    } catch {
      setErrorMessage(
        "Unable to reach the ClearCOD server. Please check your connection and try again.",
      );
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-labelledby="profile-setup-heading"
      className="mt-6 rounded-xl border border-slate-200 bg-slate-50/80 p-5 dark:border-slate-800 dark:bg-[#0A1628]"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8] dark:text-blue-400">
            Application Profile
          </p>
          <h2
            id="profile-setup-heading"
            className="mt-1 text-base font-semibold text-[#0B1B34] dark:text-white"
          >
            {mapped
              ? "Application profile is ready"
              : "Complete your application profile setup"}
          </h2>
          <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">
            {mapped
              ? "Your verified sign-in account is securely mapped to your ClearCOD domain profile for workspace and team access."
              : "Link your verified sign-in account to a ClearCOD application profile. This creates your personal profile only—no organization or business role is assigned yet."}
          </p>
          {mapped && profileCreatedAt && (
            <p className="mt-2 font-mono text-xs text-slate-500 dark:text-slate-400">
              Profile initialized: {formatUtcTimestamp(profileCreatedAt)}
            </p>
          )}
        </div>

        <span
          className={
            mapped
              ? "inline-flex shrink-0 items-center self-start rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800"
              : "inline-flex shrink-0 items-center self-start rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900"
          }
        >
          {mapped ? "Profile Ready" : "Setup Required"}
        </span>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
        >
          {successMessage}
        </div>
      )}

      {!mapped ? (
        <div className="mt-4">
          <button
            type="button"
            onClick={handleCompleteSetup}
            disabled={submitting}
            className="inline-flex items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
          >
            {submitting ? "Completing profile setup..." : "Complete Profile Setup"}
          </button>
        </div>
      ) : (
        !hasActiveWorkspace && (
          <div className="mt-4">
            <Link
              href="/onboarding"
              className="inline-flex items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              Set Up Business Workspace →
            </Link>
          </div>
        )
      )}
    </section>
  );
}
