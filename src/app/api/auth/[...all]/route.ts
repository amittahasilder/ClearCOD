import { toNextJsHandler } from "better-auth/next-js";
import { NextResponse } from "next/server";

import {
  isSafeAuthCallbackDestination,
  validateEmailAddress,
  validatePasswordStrength,
} from "@/lib/auth/validation";
import {
  ApiRateLimitError,
  enforceRateLimitPolicy,
  RateLimitServiceUnavailableError,
  resolveUntrustedEdgeRateLimitKey,
  type RateLimitPolicyId,
} from "@/server/api/rate-limit";
import { getAuth } from "@/server/auth/auth";
import {
  EmailConfigurationError,
  EmailProviderError,
  EmailServiceUnavailableError,
  preflightEmailDelivery,
} from "@/server/email/service";
import { isApprovedSandboxUserEmail } from "@/server/security/online-sandbox-policy";

function getTrustedAuthOrigin(): string {
  const raw = (process.env.BETTER_AUTH_URL ?? "").trim();
  return raw ? new URL(raw).origin : "";
}

function withPrivateNoStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  if (!headers.has("Vary")) {
    headers.set("Vary", "Cookie");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function handleEmailError(error: unknown): Response | null {
  if (
    error instanceof EmailServiceUnavailableError ||
    error instanceof EmailConfigurationError ||
    error instanceof EmailProviderError
  ) {
    return withPrivateNoStore(
      NextResponse.json(
        {
          code: error.code,
          message: error.message,
        },
        { status: error.statusCode },
      ),
    );
  }
  return null;
}

function handleRateLimitError(error: unknown): Response | null {
  if (error instanceof ApiRateLimitError) {
    return withPrivateNoStore(
      NextResponse.json(
        {
          code: error.code,
          message: error.message,
        },
        {
          status: 429,
          headers: { "Retry-After": String(error.retryAfterSeconds) },
        },
      ),
    );
  }
  if (error instanceof RateLimitServiceUnavailableError) {
    return withPrivateNoStore(
      NextResponse.json(
        {
          code: error.code,
          message: error.message,
        },
        { status: 503 },
      ),
    );
  }
  return null;
}

function resolveAuthPostRateLimitPolicy(
  pathname: string,
): RateLimitPolicyId | null {
  if (pathname.endsWith("/sign-in/email")) return "auth:sign-in";
  if (pathname.endsWith("/sign-up/email")) return "auth:sign-up";
  if (pathname.endsWith("/send-verification-email")) return "auth:verify-resend";
  if (pathname.endsWith("/request-password-reset")) {
    return "auth:password-reset-request";
  }
  if (pathname.endsWith("/reset-password")) return "auth:password-reset-confirm";
  return null;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const callbackURL = url.searchParams.get("callbackURL");
  const trustedOrigin = getTrustedAuthOrigin();

  if (
    callbackURL &&
    trustedOrigin &&
    !isSafeAuthCallbackDestination(callbackURL, trustedOrigin)
  ) {
    return withPrivateNoStore(
      NextResponse.json(
        {
          code: "INVALID_CALLBACK_URL",
          message: "Untrusted callback destination.",
        },
        { status: 403 },
      ),
    );
  }

  try {
    const handler = toNextJsHandler(getAuth());
    return withPrivateNoStore(await handler.GET(request));
  } catch (error) {
    const handled = handleEmailError(error);
    if (handled) return handled;
    throw error;
  }
}

export async function POST(request: Request): Promise<Response> {
  return withPrivateNoStore(await handleAuthPost(request));
}

async function handleAuthPost(request: Request): Promise<Response> {
  const url = new URL(request.url);

  // Distributed rate limit layer (complements Better Auth's DB-backed rate limiter).
  // Never trusts arbitrary client-supplied X-Forwarded-For headers.
  const authRatePolicy = resolveAuthPostRateLimitPolicy(url.pathname);
  if (authRatePolicy) {
    try {
      const edgeKey = resolveUntrustedEdgeRateLimitKey(
        request.headers,
        authRatePolicy,
      );
      let emailScope = "";
      try {
        const cloned = request.clone();
        const body = (await cloned.json()) as { email?: unknown };
        if (typeof body?.email === "string" && body.email.trim()) {
          emailScope = `:${body.email.trim().toLowerCase()}`;
        }
      } catch {
        // Non-JSON or empty payload still falls back to edge-scoped bucket
      }
      await enforceRateLimitPolicy({
        policyId: authRatePolicy,
        key: `${edgeKey}${emailScope}`,
      });
    } catch (error) {
      const rateLimited = handleRateLimitError(error);
      if (rateLimited) return rateLimited;
      throw error;
    }
  }

  // Fail closed with honest 503 if an email-sending endpoint is called without
  // an operational email transport configured.
  const preflight = preflightEmailDelivery(url.pathname);
  if (!preflight.ok) {
    return NextResponse.json(
      {
        code: preflight.code,
        message: preflight.message,
      },
      { status: preflight.status },
    );
  }

  const trustedOrigin = getTrustedAuthOrigin();

  // Enforce server-side registration complexity, name bounds, and callback safety
  // before delegating to Better Auth. Never log raw request bodies or secrets.
  if (url.pathname.endsWith("/sign-up/email")) {
    let rawBody: string;
    try {
      rawBody = await request.text();
    } catch {
      return NextResponse.json(
        { message: "Invalid registration request." },
        { status: 400 },
      );
    }

    let parsed: {
      name?: unknown;
      email?: unknown;
      password?: unknown;
      callbackURL?: unknown;
    };
    try {
      parsed = JSON.parse(rawBody) as typeof parsed;
    } catch {
      return NextResponse.json(
        { message: "Invalid JSON payload." },
        { status: 400 },
      );
    }

    const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
    const emailCheck = validateEmailAddress(
      typeof parsed.email === "string" ? parsed.email : "",
    );
    const password = typeof parsed.password === "string" ? parsed.password : "";
    const rawCallbackUrl =
      typeof parsed.callbackURL === "string" ? parsed.callbackURL.trim() : "";

    if (name.length < 2 || name.length > 80) {
      return NextResponse.json(
        { message: "Full name must be between 2 and 80 characters." },
        { status: 400 },
      );
    }

    if (!emailCheck.ok || !emailCheck.normalized) {
      return NextResponse.json(
        { message: "Enter a valid email address." },
        { status: 400 },
      );
    }

    if (
      (process.env.CLEARCOD_ONLINE_SANDBOX_MODE ?? "").trim().toLowerCase() ===
        "true" &&
      !isApprovedSandboxUserEmail(emailCheck.normalized, process.env)
    ) {
      return NextResponse.json(
        {
          code: "SANDBOX_ACCESS_RESTRICTED",
          message:
            "This isolated online sandbox is restricted to approved test accounts.",
        },
        { status: 403 },
      );
    }

    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
      return NextResponse.json({ message: passwordError }, { status: 400 });
    }

    if (
      rawCallbackUrl &&
      trustedOrigin &&
      !isSafeAuthCallbackDestination(rawCallbackUrl, trustedOrigin)
    ) {
      return NextResponse.json(
        {
          code: "INVALID_CALLBACK_URL",
          message: "Untrusted callback destination.",
        },
        { status: 403 },
      );
    }

    const callbackURL = rawCallbackUrl || "/verify-email?verified=1";

    const sanitizedRequest = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify({
        ...parsed,
        name,
        email: emailCheck.normalized,
        password,
        callbackURL,
      }),
    });

    try {
      const handler = toNextJsHandler(getAuth());
      return await handler.POST(sanitizedRequest);
    } catch (error) {
      const handled = handleEmailError(error);
      if (handled) return handled;
      throw error;
    }
  }

  // Enforce callback safety on verification email resend.
  if (url.pathname.endsWith("/send-verification-email")) {
    let rawBody: string;
    try {
      rawBody = await request.text();
    } catch {
      return NextResponse.json(
        { message: "Invalid verification resend request." },
        { status: 400 },
      );
    }

    let parsed: { email?: unknown; callbackURL?: unknown };
    try {
      parsed = JSON.parse(rawBody) as typeof parsed;
    } catch {
      return NextResponse.json(
        { message: "Invalid JSON payload." },
        { status: 400 },
      );
    }

    const emailCheck = validateEmailAddress(
      typeof parsed.email === "string" ? parsed.email : "",
    );
    if (!emailCheck.ok || !emailCheck.normalized) {
      return NextResponse.json(
        { message: "Enter a valid email address." },
        { status: 400 },
      );
    }

    if (
      (process.env.CLEARCOD_ONLINE_SANDBOX_MODE ?? "").trim().toLowerCase() ===
        "true" &&
      !isApprovedSandboxUserEmail(emailCheck.normalized, process.env)
    ) {
      return NextResponse.json(
        {
          code: "SANDBOX_ACCESS_RESTRICTED",
          message:
            "This isolated online sandbox is restricted to approved test accounts.",
        },
        { status: 403 },
      );
    }

    const rawCallbackUrl =
      typeof parsed.callbackURL === "string" ? parsed.callbackURL.trim() : "";
    if (
      rawCallbackUrl &&
      trustedOrigin &&
      !isSafeAuthCallbackDestination(rawCallbackUrl, trustedOrigin)
    ) {
      return NextResponse.json(
        {
          code: "INVALID_CALLBACK_URL",
          message: "Untrusted callback destination.",
        },
        { status: 403 },
      );
    }

    const sanitizedRequest = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify({
        ...parsed,
        email: emailCheck.normalized,
        callbackURL: rawCallbackUrl || "/verify-email?verified=1",
      }),
    });

    try {
      const handler = toNextJsHandler(getAuth());
      return await handler.POST(sanitizedRequest);
    } catch (error) {
      const handled = handleEmailError(error);
      if (handled) return handled;
      throw error;
    }
  }

  // Enforce redirect destination safety on password reset requests.
  if (url.pathname.endsWith("/request-password-reset")) {
    let rawBody: string;
    try {
      rawBody = await request.text();
    } catch {
      return NextResponse.json(
        { message: "Invalid password reset request." },
        { status: 400 },
      );
    }

    let parsed: { email?: unknown; redirectTo?: unknown };
    try {
      parsed = JSON.parse(rawBody) as typeof parsed;
    } catch {
      return NextResponse.json(
        { message: "Invalid JSON payload." },
        { status: 400 },
      );
    }

    const emailCheck = validateEmailAddress(
      typeof parsed.email === "string" ? parsed.email : "",
    );
    if (!emailCheck.ok || !emailCheck.normalized) {
      return NextResponse.json(
        { message: "Enter a valid email address." },
        { status: 400 },
      );
    }

    if (
      (process.env.CLEARCOD_ONLINE_SANDBOX_MODE ?? "").trim().toLowerCase() ===
        "true" &&
      !isApprovedSandboxUserEmail(emailCheck.normalized, process.env)
    ) {
      return NextResponse.json(
        {
          code: "SANDBOX_ACCESS_RESTRICTED",
          message:
            "This isolated online sandbox is restricted to approved test accounts.",
        },
        { status: 403 },
      );
    }

    const rawRedirectTo =
      typeof parsed.redirectTo === "string" ? parsed.redirectTo.trim() : "";
    if (
      rawRedirectTo &&
      trustedOrigin &&
      !isSafeAuthCallbackDestination(rawRedirectTo, trustedOrigin)
    ) {
      return NextResponse.json(
        {
          code: "INVALID_REDIRECT_URL",
          message: "Untrusted redirect destination.",
        },
        { status: 403 },
      );
    }

    const sanitizedRequest = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify({
        ...parsed,
        email: emailCheck.normalized,
        redirectTo: rawRedirectTo || "/reset-password",
      }),
    });

    try {
      const handler = toNextJsHandler(getAuth());
      return await handler.POST(sanitizedRequest);
    } catch (error) {
      const handled = handleEmailError(error);
      if (handled) return handled;
      throw error;
    }
  }

  // Enforce server-side password complexity on password resets.
  // Never log raw payloads, tokens, or passwords.
  if (url.pathname.endsWith("/reset-password")) {
    let rawBody: string;
    try {
      rawBody = await request.text();
    } catch {
      return NextResponse.json(
        { message: "Invalid password reset request." },
        { status: 400 },
      );
    }

    let parsed: { newPassword?: unknown; token?: unknown };
    try {
      parsed = JSON.parse(rawBody) as typeof parsed;
    } catch {
      return NextResponse.json(
        { message: "Invalid JSON payload." },
        { status: 400 },
      );
    }

    const newPassword =
      typeof parsed.newPassword === "string" ? parsed.newPassword : "";
    const passwordError = validatePasswordStrength(newPassword);
    if (passwordError) {
      return NextResponse.json({ message: passwordError }, { status: 400 });
    }

    const sanitizedRequest = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(parsed),
    });

    try {
      const handler = toNextJsHandler(getAuth());
      return await handler.POST(sanitizedRequest);
    } catch (error) {
      const handled = handleEmailError(error);
      if (handled) return handled;
      throw error;
    }
  }

  try {
    const handler = toNextJsHandler(getAuth());
    return await handler.POST(request);
  } catch (error) {
    const handled = handleEmailError(error);
    if (handled) return handled;
    throw error;
  }
}
