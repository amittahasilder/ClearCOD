"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";

import { useAppPreferences } from "@/components/providers/app-providers";
import { authClient } from "@/lib/auth/client";
import {
  mapOAuthCallbackError,
  sanitizeInternalRedirect,
  validateLoginInput,
  type AuthFieldErrors,
} from "@/lib/auth/validation";

interface LoginFormProps {
  readonly nextPath?: string;
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const router = useRouter();
  const { t } = useAppPreferences();
  const searchParams = useSearchParams();
  const effectiveNextPath = nextPath ?? searchParams.get("next");
  const oauthCallbackError = mapOAuthCallbackError(searchParams.get("error"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  const [needsVerification, setNeedsVerification] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const showSandboxGoogleOAuth =
    process.env.NEXT_PUBLIC_SANDBOX_GOOGLE_OAUTH === "true";

  async function handleGoogleSignIn() {
    setFieldErrors({});
    setGoogleSubmitting(true);
    try {
      const safeDestination = sanitizeInternalRedirect(
        effectiveNextPath,
        "/dashboard",
      );
      const { error } = await authClient.signIn.social({
        provider: "google",
        callbackURL: safeDestination,
        errorCallbackURL: "/login",
      });
      if (error) {
        setFieldErrors({
          form: "Google sign-in is restricted to approved verified sandbox test accounts.",
        });
        setGoogleSubmitting(false);
      }
    } catch {
      setFieldErrors({
        form: t.auth.authServiceUnavailable,
      });
      setGoogleSubmitting(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const validation = validateLoginInput({ email, password });
    if (!validation.ok || !validation.normalized) {
      setFieldErrors(validation.fieldErrors);
      return;
    }

    setFieldErrors({});
    setNeedsVerification(false);
    setSubmitting(true);

    try {
      const { error } = await authClient.signIn.email({
        email: validation.normalized.email,
        password: validation.normalized.password,
      });

      if (error) {
        const isRateLimited = error.status === 429;
        const isUnverified =
          error.status === 403 &&
          typeof error.code === "string" &&
          error.code.toUpperCase() === "EMAIL_NOT_VERIFIED";

        if (isUnverified) {
          setNeedsVerification(true);
          setFieldErrors({
            form: t.auth.unverifiedEmail,
          });
        } else {
          // Generic error response avoids account enumeration
          setFieldErrors({
            form: isRateLimited
              ? t.auth.tooManyAttempts
              : t.auth.invalidCredentials,
          });
        }
        setSubmitting(false);
        return;
      }

      const safeDestination = sanitizeInternalRedirect(
        effectiveNextPath,
        "/account",
      );
      router.push(safeDestination);
      router.refresh();
    } catch {
      setFieldErrors({
        form: t.auth.authServiceUnavailable,
      });
      setSubmitting(false);
    }
  }

  const isOnlineSandbox =
    process.env.NEXT_PUBLIC_ONLINE_SANDBOX_MODE === "true";

  const emailPasswordForm = (
    <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
      <div>
        <label
          htmlFor="login-email"
          className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300"
        >
          {t.auth.emailLabel}
        </label>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          disabled={submitting}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (fieldErrors.email) {
              setFieldErrors((prev) => ({ ...prev, email: undefined }));
            }
          }}
          placeholder="name@example.com"
          aria-invalid={Boolean(fieldErrors.email)}
          aria-describedby={fieldErrors.email ? "login-email-error" : undefined}
          className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        />
        {fieldErrors.email && (
          <p
            id="login-email-error"
            role="alert"
            className="mt-1.5 text-xs font-medium text-red-700 dark:text-red-400"
          >
            {fieldErrors.email}
          </p>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="login-password"
            className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300"
          >
            {t.auth.passwordLabel}
          </label>
          {!isOnlineSandbox && (
            <Link
              href="/forgot-password"
              className="text-xs font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:text-blue-400"
            >
              {t.auth.forgotPassword}
            </Link>
          )}
        </div>
        <div className="relative mt-1.5">
          <input
            id="login-password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            required
            disabled={submitting}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (fieldErrors.password) {
                setFieldErrors((prev) => ({ ...prev, password: undefined }));
              }
            }}
            aria-invalid={Boolean(fieldErrors.password)}
            aria-describedby={
              fieldErrors.password ? "login-password-error" : undefined
            }
            className="block w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-16 pl-3.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-pressed={showPassword}
            aria-label={showPassword ? t.common.hidePassword : t.common.showPassword}
            className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            {showPassword ? t.common.hide : t.common.show}
          </button>
        </div>
        {fieldErrors.password && (
          <p
            id="login-password-error"
            role="alert"
            className="mt-1.5 text-xs font-medium text-red-700 dark:text-red-400"
          >
            {fieldErrors.password}
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={submitting || googleSubmitting}
        className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
      >
        {submitting ? t.auth.signingInButton : t.auth.signInButton}
      </button>
    </form>
  );

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8 dark:border-slate-800 dark:bg-[#0D1B30]">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8] dark:text-blue-400">
          {t.auth.signInEyebrow}
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34] dark:text-white">
          {t.auth.signInTitle}
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
          {showSandboxGoogleOAuth
            ? "Sign in with an approved verified Google account to access the isolated ClearCOD synthetic sandbox."
            : t.auth.signInSubtitle}
        </p>
      </div>

      {(fieldErrors.form || oauthCallbackError) && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
        >
          <p>{fieldErrors.form ?? oauthCallbackError}</p>
          {needsVerification && !isOnlineSandbox && (
            <p className="mt-1.5">
              <Link
                href={
                  email.trim()
                    ? `/verify-email?email=${encodeURIComponent(email.trim().toLowerCase())}`
                    : "/verify-email"
                }
                className="font-semibold underline"
              >
                {t.auth.resendVerification}
              </Link>
            </p>
          )}
        </div>
      )}

      {showSandboxGoogleOAuth ? (
        <div className="mt-6 space-y-5">
          <button
            type="button"
            disabled={submitting || googleSubmitting}
            onClick={handleGoogleSignIn}
            className="inline-flex w-full items-center justify-center gap-2.5 rounded-lg bg-[#1D4ED8] px-4 py-3 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="rounded-full bg-white p-0.5">
              <path
                fill="#4285F4"
                d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.7-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.2 0 6-1.1 8-3l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.2 0-5.9-2.1-6.9-5H1.1v3.1C3.1 21.3 7.2 24 12 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.1 14.2c-.2-.7-.4-1.4-.4-2.2s.1-1.5.4-2.2V6.7H1.1C.4 8.3 0 10.1 0 12s.4 3.7 1.1 5.3l4-3.1z"
              />
              <path
                fill="#EA4335"
                d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4C17.9 1.2 15.2 0 12 0 7.2 0 3.1 2.7 1.1 6.7l4 3.1c1-2.9 3.7-5 6.9-5z"
              />
            </svg>
            <span>
              {googleSubmitting
                ? t.auth.signingInButton
                : "Continue with Google (Approved Sandbox Users)"}
            </span>
          </button>

          <p className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs leading-5 text-slate-600 dark:border-slate-800 dark:bg-[#0A1628] dark:text-slate-300">
            Online sandbox access uses verified Google OAuth with an approved test-account allowlist. Email registration, password reset, and email team invitations are disabled on this sandbox until a custom Resend domain is verified.
          </p>
        </div>
      ) : (
        <>
          {emailPasswordForm}
          <p className="mt-6 border-t border-slate-200 pt-5 text-center text-sm text-slate-600 dark:border-slate-800 dark:text-slate-300">
            {t.auth.noAccount}{" "}
            <Link
              href="/register"
              className="font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:text-blue-400"
            >
              {t.auth.createAccount}
            </Link>
          </p>
        </>
      )}
    </div>
  );
}
