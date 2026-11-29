"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { authClient } from "@/lib/auth/client";
import { validateEmailAddress } from "@/lib/auth/validation";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const check = validateEmailAddress(email);
    if (!check.ok || !check.normalized) {
      setEmailError(check.error ?? "Enter a valid email address.");
      return;
    }

    setEmailError(null);
    setFormError(null);
    setSubmitting(true);

    try {
      const { error } = await authClient.requestPasswordReset({
        email: check.normalized,
        redirectTo: "/reset-password",
      });

      if (error) {
        if (error.status === 503) {
          setFormError(
            "Email delivery service is currently unavailable. No password reset email was sent.",
          );
        } else if (error.status === 429) {
          setFormError(
            "Too many password reset requests. Please wait a moment and try again.",
          );
        } else {
          setFormError(
            "Unable to process your password reset request right now. Please try again.",
          );
        }
        setSubmitting(false);
        return;
      }

      setSubmitted(true);
      setSubmitting(false);
    } catch {
      setFormError(
        "Unable to reach the authentication service. Please try again.",
      );
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
          Password Recovery
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34]">
          Reset your password
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Enter your account email address. If an account exists, we will send a
          single-use password reset link.
        </p>
      </div>

      {formError && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
        >
          {formError}
        </div>
      )}

      {submitted ? (
        <div className="mt-5 space-y-5">
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          >
            If an account exists for that email address, check your inbox for a
            time-limited password reset link. Completing a reset will sign out
            all active sessions.
          </div>

          <button
            type="button"
            onClick={() => {
              setSubmitted(false);
              setFormError(null);
            }}
            className="inline-flex w-full items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            Use a Different Email Address
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
          <div>
            <label
              htmlFor="forgot-email"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Email Address
            </label>
            <input
              id="forgot-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              disabled={submitting}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (emailError) setEmailError(null);
              }}
              placeholder="name@example.com"
              aria-invalid={Boolean(emailError)}
              aria-describedby={emailError ? "forgot-email-error" : undefined}
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
            />
            {emailError && (
              <p
                id="forgot-email-error"
                role="alert"
                className="mt-1.5 text-xs font-medium text-red-700"
              >
                {emailError}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
          >
            {submitting ? "Sending reset link..." : "Send Reset Link"}
          </button>
        </form>
      )}

      <p className="mt-6 border-t border-slate-200 pt-5 text-center text-sm text-slate-600">
        Remembered your password?{" "}
        <Link
          href="/login"
          className="font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
        >
          Back to Sign In
        </Link>
      </p>
    </div>
  );
}
