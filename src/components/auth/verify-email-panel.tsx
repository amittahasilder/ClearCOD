"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { authClient } from "@/lib/auth/client";
import { validateEmailAddress } from "@/lib/auth/validation";

const RESEND_COOLDOWN_SECONDS = 60;

export function VerifyEmailPanel() {
  const searchParams = useSearchParams();
  const tokenParam = searchParams.get("token");
  const errorParam = searchParams.get("error");
  const verifiedParam = searchParams.get("verified");
  const sentParam = searchParams.get("sent");
  const reasonParam = searchParams.get("reason");
  const emailParam = searchParams.get("email") ?? "";

  const [verifyingToken, setVerifyingToken] = useState(
    Boolean(tokenParam && !errorParam),
  );
  const [tokenVerified, setTokenVerified] = useState(
    verifiedParam === "1" && !errorParam,
  );
  const [tokenError, setTokenError] = useState<string | null>(() => {
    if (errorParam === "TOKEN_EXPIRED") {
      return "Your verification link has expired. Request a new verification email below.";
    }
    if (errorParam) {
      return "This verification link is invalid or can no longer be used. Request a new verification email below.";
    }
    return null;
  });

  const [email, setEmail] = useState(emailParam);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const verifiedOnceRef = useRef(false);

  useEffect(() => {
    if (!tokenParam || errorParam || verifiedOnceRef.current) {
      return;
    }
    verifiedOnceRef.current = true;
    let active = true;

    async function verifyDirectToken() {
      setVerifyingToken(true);
      try {
        const { error } = await authClient.verifyEmail({
          query: { token: tokenParam! },
        });
        if (!active) return;

        if (error) {
          const code =
            typeof error.code === "string" ? error.code.toUpperCase() : "";
          setTokenVerified(false);
          setTokenError(
            code === "TOKEN_EXPIRED"
              ? "Your verification link has expired. Request a new verification email below."
              : "This verification link is invalid or can no longer be used. Request a new verification email below.",
          );
        } else {
          setTokenError(null);
          setTokenVerified(true);
        }
      } catch {
        if (!active) return;
        setTokenError(
          "Unable to verify your email right now. Please try again or request a new link.",
        );
      } finally {
        if (active) {
          setVerifyingToken(false);
        }
      }
    }

    void verifyDirectToken();
    return () => {
      active = false;
    };
  }, [tokenParam, errorParam]);

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return;
    }
    const timer = setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSeconds]);

  async function handleResend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cooldownSeconds > 0 || resending) {
      return;
    }

    const check = validateEmailAddress(email);
    if (!check.ok || !check.normalized) {
      setEmailError(check.error ?? "Enter a valid email address.");
      return;
    }

    setEmailError(null);
    setResendError(null);
    setResendMessage(null);
    setResending(true);

    try {
      const { error } = await authClient.sendVerificationEmail({
        email: check.normalized,
        callbackURL: "/verify-email?verified=1",
      });

      if (error) {
        if (error.status === 503) {
          setResendError(
            "Email delivery service is currently unavailable. No verification email was sent.",
          );
        } else if (error.status === 429) {
          setResendError(
            "Too many verification email requests. Please wait a minute before trying again.",
          );
          setCooldownSeconds(RESEND_COOLDOWN_SECONDS);
        } else {
          setResendError(
            error.message ||
              "Unable to send verification email. Please check the email address and try again.",
          );
        }
        setResending(false);
        return;
      }

      setResendMessage(
        "If an unverified account exists for this email address, a new verification link has been sent.",
      );
      setCooldownSeconds(RESEND_COOLDOWN_SECONDS);
      setResending(false);
    } catch {
      setResendError(
        "Unable to reach the authentication service. Please try again.",
      );
      setResending(false);
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
          Email Verification
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34]">
          {verifyingToken
            ? "Verifying your email..."
            : tokenVerified
              ? "Email address verified"
              : "Verify your email address"}
        </h1>
      </div>

      {verifyingToken && (
        <div
          role="status"
          aria-live="polite"
          className="mt-5 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-sm text-slate-700"
        >
          Confirming your verification token with ClearCOD...
        </div>
      )}

      {!verifyingToken && tokenVerified && (
        <div className="mt-5 space-y-5">
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          >
            Your email address has been verified. You can now sign in to access
            your ClearCOD account profile.
          </div>
          <Link
            href="/login"
            className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            Continue to Sign In
          </Link>
        </div>
      )}

      {!verifyingToken && !tokenVerified && (
        <>
          {tokenError && (
            <div
              role="alert"
              className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
            >
              {tokenError}
            </div>
          )}

          {!tokenError && reasonParam === "unverified" && (
            <div
              role="alert"
              className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900"
            >
              Email verification is required before accessing protected account
              pages. Verify your email address and sign in again.
            </div>
          )}

          {!tokenError && sentParam === "1" && (
            <div
              role="status"
              aria-live="polite"
              className="mt-5 rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs leading-5 text-slate-700"
            >
              If your email address is eligible for registration, a verification
              link has been dispatched. Open the verification link before
              signing in.
            </div>
          )}

          <p className="mt-4 text-sm text-slate-600">
            Didn&apos;t receive a verification email or need a fresh link? Enter
            your email address below to request a new one.
          </p>

          {resendError && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
            >
              {resendError}
            </div>
          )}

          {resendMessage && (
            <div
              role="status"
              aria-live="polite"
              className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
            >
              {resendMessage}
            </div>
          )}

          <form onSubmit={handleResend} className="mt-5 space-y-4" noValidate>
            <div>
              <label
                htmlFor="verify-resend-email"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                Email Address
              </label>
              <input
                id="verify-resend-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                disabled={resending}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError(null);
                }}
                placeholder="name@example.com"
                aria-invalid={Boolean(emailError)}
                aria-describedby={
                  emailError ? "verify-resend-email-error" : undefined
                }
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-[#0B1B34] placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-2 focus:outline-offset-0 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
              />
              {emailError && (
                <p
                  id="verify-resend-email-error"
                  role="alert"
                  className="mt-1.5 text-xs font-medium text-red-700"
                >
                  {emailError}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={resending || cooldownSeconds > 0}
              className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
            >
              {resending
                ? "Sending verification link..."
                : cooldownSeconds > 0
                  ? `Resend available in ${cooldownSeconds}s`
                  : "Resend Verification Email"}
            </button>
          </form>

          <p className="mt-6 border-t border-slate-200 pt-5 text-center text-sm text-slate-600">
            Already verified?{" "}
            <Link
              href="/login"
              className="font-medium text-[#1D4ED8] hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              Sign in
            </Link>
          </p>
        </>
      )}
    </div>
  );
}
