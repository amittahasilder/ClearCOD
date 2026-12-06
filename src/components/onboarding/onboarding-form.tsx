"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import {
  SUPPORTED_COUNTRY,
  SUPPORTED_CURRENCY,
  SUPPORTED_TIMEZONES,
  validateOnboardingInput,
  type OnboardingFieldErrors,
} from "@/lib/organizations/validation";

export function OnboardingForm() {
  const router = useRouter();
  const [businessName, setBusinessName] = useState("");
  const [timezone, setTimezone] = useState<string>(SUPPORTED_TIMEZONES[0].value);
  const [fieldErrors, setFieldErrors] = useState<OnboardingFieldErrors>({});
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const validation = validateOnboardingInput({
      businessName,
      country: SUPPORTED_COUNTRY.code,
      currency: SUPPORTED_CURRENCY.code,
      timezone,
    });

    if (!validation.ok || !validation.normalized) {
      setFieldErrors(validation.fieldErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    try {
      const response = await fetch("/api/organizations/onboarding", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          businessName: validation.normalized.businessName,
          country: validation.normalized.country,
          currency: validation.normalized.currency,
          timezone: validation.normalized.timezone,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        message?: string;
        fieldErrors?: OnboardingFieldErrors;
      } | null;

      if (!response.ok || !payload?.ok) {
        if (payload?.code === "ALREADY_HAS_WORKSPACE") {
          router.push("/dashboard");
          router.refresh();
          return;
        }
        setFieldErrors({
          ...(payload?.fieldErrors ?? {}),
          form:
            payload?.message ||
            "Unable to create your business workspace right now. Please try again.",
        });
        setSubmitting(false);
        return;
      }

      router.push("/dashboard");
      router.refresh();
    } catch {
      setFieldErrors({
        form: "Unable to reach the ClearCOD server. Please check your connection and try again.",
      });
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8 dark:border-slate-800 dark:bg-[#0D1B30]">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-[#1D4ED8] dark:text-blue-400">
          Workspace Onboarding
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34] dark:text-white">
          Create your business workspace
        </h1>
        <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
          Set up your initial ClearCOD merchant workspace for COD settlement
          reconciliation in Bangladesh. Your verified account will be assigned
          as the initial workspace owner.
        </p>
      </div>

      {fieldErrors.form && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
        >
          {fieldErrors.form}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-5" noValidate>
        <div>
          <label
            htmlFor="onboarding-business-name"
            className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
          >
            Business Name
          </label>
          <input
            id="onboarding-business-name"
            name="businessName"
            type="text"
            autoComplete="organization"
            required
            disabled={submitting}
            value={businessName}
            onChange={(e) => {
              setBusinessName(e.target.value);
              if (fieldErrors.businessName) {
                setFieldErrors((prev) => ({ ...prev, businessName: undefined }));
              }
            }}
            placeholder="e.g. Dhaka Loom & Apparel Ltd."
            aria-invalid={Boolean(fieldErrors.businessName)}
            aria-describedby={
              fieldErrors.businessName
                ? "onboarding-business-name-error"
                : "onboarding-business-name-hint"
            }
            className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
          />
          {fieldErrors.businessName ? (
            <p
              id="onboarding-business-name-error"
              role="alert"
              className="mt-1.5 text-xs font-medium text-red-700"
            >
              {fieldErrors.businessName}
            </p>
          ) : (
            <p
              id="onboarding-business-name-hint"
              className="mt-1.5 text-xs text-slate-500"
            >
              Use your registered brand or merchant name (2–100 characters).
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="onboarding-country"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Country
            </label>
            <input
              id="onboarding-country"
              type="text"
              readOnly
              value={`${SUPPORTED_COUNTRY.label} (${SUPPORTED_COUNTRY.code})`}
              aria-readonly="true"
              className="mt-1.5 block w-full cursor-not-allowed rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm font-medium text-slate-700"
            />
          </div>

          <div>
            <label
              htmlFor="onboarding-currency"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Settlement Currency
            </label>
            <input
              id="onboarding-currency"
              type="text"
              readOnly
              value={SUPPORTED_CURRENCY.label}
              aria-readonly="true"
              className="mt-1.5 block w-full cursor-not-allowed rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm font-medium text-slate-700"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="onboarding-timezone"
            className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
          >
            Business Timezone
          </label>
          <select
            id="onboarding-timezone"
            name="timezone"
            disabled={submitting}
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            aria-invalid={Boolean(fieldErrors.timezone)}
            className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
          >
            {SUPPORTED_TIMEZONES.map((tz) => (
              <option key={tz.value} value={tz.value}>
                {tz.label}
              </option>
            ))}
          </select>
          {fieldErrors.timezone && (
            <p role="alert" className="mt-1.5 text-xs font-medium text-red-700">
              {fieldErrors.timezone}
            </p>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600 dark:border-slate-800 dark:bg-[#0A1628] dark:text-slate-300">
          <p className="font-semibold text-[#0B1B34] dark:text-white">
            Isolated Multi-Tenant Workspace
          </p>
          <p className="mt-1">
            Your workspace starts with strict tenant isolation (PostgreSQL FORCE
            RLS), integer-poisha COD accounting, and role-based access control
            for orders, couriers, shipments, reconciliation, settlements,
            receipts, and financial reports.
          </p>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
        >
          {submitting
            ? "Creating business workspace..."
            : "Create Business Workspace"}
        </button>
      </form>

      <p className="mt-6 border-t border-slate-200 pt-5 text-center text-sm text-slate-600">
        <Link
          href="/account"
          className="font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
        >
          ← Back to Account Profile
        </Link>
      </p>
    </div>
  );
}
