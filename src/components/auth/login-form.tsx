"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";

import { authClient } from "@/lib/auth/client";
import {
  sanitizeInternalRedirect,
  validateLoginInput,
  type AuthFieldErrors,
} from "@/lib/auth/validation";

interface LoginFormProps {
  readonly nextPath?: string;
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const effectiveNextPath = nextPath ?? searchParams.get("next");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  const [needsVerification, setNeedsVerification] = useState(false);
  const [submitting, setSubmitting] = useState(false);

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
            form: "Please verify your email address before signing in.",
          });
        } else {
          // Generic error response avoids account enumeration
          setFieldErrors({
            form: isRateLimited
              ? "Too many login attempts. Please wait a moment and try again."
              : "Invalid email or password.",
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
        form: "Unable to reach the authentication service. Please try again.",
      });
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
          ClearCOD Sign In
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34]">
          Sign in to your account
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Enter your credentials to view your verified authentication profile.
        </p>
      </div>

      {fieldErrors.form && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
        >
          <p>{fieldErrors.form}</p>
          {needsVerification && (
            <p className="mt-1.5">
              <Link
                href={
                  email.trim()
                    ? `/verify-email?email=${encodeURIComponent(email.trim().toLowerCase())}`
                    : "/verify-email"
                }
                className="font-semibold underline"
              >
                Resend verification email
              </Link>
            </p>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
        <div>
          <label
            htmlFor="login-email"
            className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
          >
            Email Address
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
            className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
          />
          {fieldErrors.email && (
            <p
              id="login-email-error"
              role="alert"
              className="mt-1.5 text-xs font-medium text-red-700"
            >
              {fieldErrors.email}
            </p>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="login-password"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Password
            </label>
            <Link
              href="/forgot-password"
              className="text-xs font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              Forgot password?
            </Link>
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
              className="block w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-16 pl-3.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-pressed={showPassword}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-[#0B1B34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          {fieldErrors.password && (
            <p
              id="login-password-error"
              role="alert"
              className="mt-1.5 text-xs font-medium text-red-700"
            >
              {fieldErrors.password}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
        >
          {submitting ? "Signing in..." : "Sign In"}
        </button>
      </form>

      <p className="mt-6 border-t border-slate-200 pt-5 text-center text-sm text-slate-600">
        Need a local test account?{" "}
        <Link
          href="/register"
          className="font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
        >
          Register
        </Link>
      </p>
    </div>
  );
}
