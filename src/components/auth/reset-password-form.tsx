"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";

import { authClient } from "@/lib/auth/client";
import {
  MIN_PASSWORD_LENGTH,
  validatePasswordResetInput,
  type AuthFieldErrors,
} from "@/lib/auth/validation";

export function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const token = (searchParams.get("token") ?? "").trim();
  const errorParam = (searchParams.get("error") ?? "").trim();

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [resetComplete, setResetComplete] = useState(false);

  const hasInvalidLink = Boolean(errorParam) || !token;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!token) {
      setFieldErrors({
        form: "This password reset link is missing a valid token. Request a new link.",
      });
      return;
    }

    const validation = validatePasswordResetInput({
      password,
      confirmPassword,
    });
    if (!validation.ok || !validation.normalized) {
      setFieldErrors(validation.fieldErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    try {
      const { error } = await authClient.resetPassword({
        newPassword: validation.normalized.password,
        token,
      });

      if (error) {
        const isRateLimited = error.status === 429;
        setFieldErrors({
          form: isRateLimited
            ? "Too many password reset attempts. Please wait a moment and try again."
            : error.message ||
              "This password reset link is invalid, expired, or has already been used.",
        });
        setSubmitting(false);
        return;
      }

      setResetComplete(true);
      setPassword("");
      setConfirmPassword("");
      setSubmitting(false);
    } catch {
      setFieldErrors({
        form: "Unable to reach the authentication service. Please try again.",
      });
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
          {resetComplete ? "Password updated" : "Choose a new password"}
        </h1>
        {!resetComplete && !hasInvalidLink && (
          <p className="mt-2 text-sm text-slate-600">
            Enter a strong new password. All existing sessions will be signed
            out once updated.
          </p>
        )}
      </div>

      {resetComplete ? (
        <div className="mt-5 space-y-5">
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          >
            Your password has been updated and all previously active sessions
            have been revoked. Sign in with your new password.
          </div>

          <Link
            href="/login"
            className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            Continue to Sign In
          </Link>
        </div>
      ) : hasInvalidLink ? (
        <div className="mt-5 space-y-5">
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            This password reset link is invalid, expired, or has already been
            used. Request a new single-use reset link to continue.
          </div>

          <Link
            href="/forgot-password"
            className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            Request New Reset Link
          </Link>
        </div>
      ) : (
        <>
          {fieldErrors.form && (
            <div
              role="alert"
              className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
            >
              <p>{fieldErrors.form}</p>
              <p className="mt-1.5">
                <Link
                  href="/forgot-password"
                  className="font-semibold underline"
                >
                  Request a new password reset link
                </Link>
              </p>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
            <div>
              <label
                htmlFor="reset-password"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                New Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="reset-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  required
                  disabled={submitting}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (fieldErrors.password) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        password: undefined,
                      }));
                    }
                  }}
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={
                    fieldErrors.password
                      ? "reset-password-error"
                      : "reset-password-hint"
                  }
                  className="block w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-16 pl-3.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-pressed={showPassword}
                  aria-label={
                    showPassword ? "Hide new password" : "Show new password"
                  }
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
              {fieldErrors.password ? (
                <p
                  id="reset-password-error"
                  role="alert"
                  className="mt-1.5 text-xs font-medium text-red-700"
                >
                  {fieldErrors.password}
                </p>
              ) : (
                <p
                  id="reset-password-hint"
                  className="mt-1.5 text-xs text-slate-500"
                >
                  Minimum {MIN_PASSWORD_LENGTH} characters with uppercase,
                  lowercase, and a number.
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="reset-confirm-password"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                Confirm New Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="reset-confirm-password"
                  name="confirmPassword"
                  type={showConfirmPassword ? "text" : "password"}
                  autoComplete="new-password"
                  required
                  disabled={submitting}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (fieldErrors.confirmPassword) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        confirmPassword: undefined,
                      }));
                    }
                  }}
                  aria-invalid={Boolean(fieldErrors.confirmPassword)}
                  aria-describedby={
                    fieldErrors.confirmPassword
                      ? "reset-confirm-error"
                      : undefined
                  }
                  className="block w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-16 pl-3.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  aria-pressed={showConfirmPassword}
                  aria-label={
                    showConfirmPassword
                      ? "Hide confirm password"
                      : "Show confirm password"
                  }
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                >
                  {showConfirmPassword ? "Hide" : "Show"}
                </button>
              </div>
              {fieldErrors.confirmPassword && (
                <p
                  id="reset-confirm-error"
                  role="alert"
                  className="mt-1.5 text-xs font-medium text-red-700"
                >
                  {fieldErrors.confirmPassword}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
            >
              {submitting ? "Updating password..." : "Update Password"}
            </button>
          </form>
        </>
      )}

      <p className="mt-6 border-t border-slate-200 pt-5 text-center text-sm text-slate-600">
        <Link
          href="/login"
          className="font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
        >
          Return to Sign In
        </Link>
      </p>
    </div>
  );
}
