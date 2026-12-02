import { createHash } from "node:crypto";
import path from "node:path";

export type EmailMessageKind =
  | "email_verification"
  | "password_reset"
  | "password_changed"
  | "organization_invitation";

export type EmailTransportMode = "none" | "test-capture" | "resend" | "ses" | "smtp";

export interface EmailMessage {
  readonly kind: EmailMessageKind;
  readonly to: string;
  readonly from: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly idempotencyKey?: string;
  readonly metadata?: {
    readonly actionUrl?: string;
    readonly expiresInSeconds?: number;
  };
}

export interface EmailSendResult {
  /**
   * True when the transport accepted the message for queueing/dispatch.
   * For external providers (e.g. Resend), acceptance does NOT prove inbox delivery.
   */
  readonly accepted: boolean;
  /**
   * True ONLY for synchronous local test capture. Always false for async
   * external providers until delivery is confirmed via provider webhooks.
   */
  readonly delivered: boolean;
  readonly deliveryStatus: "accepted_by_provider" | "captured_locally";
  readonly messageId: string;
  readonly transport: string;
  readonly idempotencyKey?: string;
}

export interface EmailTransport {
  readonly name: string;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export interface CapturedEmailRecord {
  readonly id: string;
  readonly capturedAt: string;
  readonly transport: "test-capture";
  readonly kind: EmailMessageKind;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly idempotencyKey?: string;
  readonly actionUrl?: string;
  readonly expiresInSeconds?: number;
}

export class EmailServiceUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = "EMAIL_SERVICE_UNAVAILABLE";

  constructor(
    message = "Email delivery service is not configured. Unable to send email at this time.",
  ) {
    super(message);
    this.name = "EmailServiceUnavailableError";
  }
}

export class EmailConfigurationError extends Error {
  readonly statusCode = 503;
  readonly code = "EMAIL_CONFIGURATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "EmailConfigurationError";
  }
}

export class EmailProviderError extends Error {
  readonly statusCode = 503;
  readonly code = "EMAIL_DELIVERY_FAILED";
  readonly retryable: boolean;

  constructor(
    message = "Email provider could not accept the message at this time.",
    retryable = false,
  ) {
    super(message);
    this.name = "EmailProviderError";
    this.retryable = retryable;
  }
}

export interface ResolvedEmailTransportPolicy {
  readonly configured: boolean;
  readonly mode: EmailTransportMode;
  readonly from: string;
  readonly captureFilePath?: string;
  readonly resendApiKey?: string;
  readonly providerTimeoutMs?: number;
  readonly trustedOrigin?: string;
  readonly unavailableReason?: string;
}

export const DEFAULT_EMAIL_FROM = "ClearCOD Security <no-reply@clearcod.local>";
export const DEFAULT_EMAIL_VERIFICATION_EXPIRES_IN = 1800; // 30 minutes
export const DEFAULT_PASSWORD_RESET_EXPIRES_IN = 1800; // 30 minutes
export const DEFAULT_EMAIL_PROVIDER_TIMEOUT_MS = 5_000;
export const DEFAULT_CAPTURE_DIR_NAME = ".tmp-email-capture";
export const DEFAULT_CAPTURE_FILE_NAME = "outbox.jsonl";

const EMAIL_REQUIRING_AUTH_SUFFIXES = [
  "/sign-up/email",
  "/send-verification-email",
  "/request-password-reset",
] as const;

const SIMPLE_EMAIL_ADDR_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const NAMED_EMAIL_FROM_PATTERN = /^[^<>@]{1,80}\s*<([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)>$/;

const FORBIDDEN_PRODUCTION_SENDER_DOMAINS = [
  ".local",
  ".localhost",
  ".example",
  "example.com",
  "example.org",
  "example.net",
  "resend.dev",
] as const;

export function isLoopbackUrl(rawUrl: string | undefined): boolean {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function extractSenderEmailAddress(fromHeader: string): string | null {
  const trimmed = fromHeader.trim();
  if (SIMPLE_EMAIL_ADDR_PATTERN.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const namedMatch = NAMED_EMAIL_FROM_PATTERN.exec(trimmed);
  if (namedMatch?.[1]) {
    return namedMatch[1].toLowerCase();
  }
  return null;
}

export function isAllowedProductionSender(fromHeader: string): boolean {
  const email = extractSenderEmailAddress(fromHeader);
  if (!email) return false;
  const domain = email.split("@")[1] ?? "";
  if (!domain) return false;
  for (const forbidden of FORBIDDEN_PRODUCTION_SENDER_DOMAINS) {
    if (forbidden.startsWith(".")) {
      if (domain.endsWith(forbidden)) return false;
    } else if (domain === forbidden || domain.endsWith(`.${forbidden}`)) {
      return false;
    }
  }
  return true;
}

export function parseBoundedProviderTimeoutMs(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return DEFAULT_EMAIL_PROVIDER_TIMEOUT_MS;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_EMAIL_PROVIDER_TIMEOUT_MS;
  return Math.min(15_000, Math.max(1_000, parsed));
}

/**
 * Generates a deterministic, privacy-preserving idempotency key for outbound
 * email operations so duplicate sends / safe retries do not produce duplicate emails.
 * Never embeds raw recipient emails, tokens, or URLs.
 */
export function buildEmailIdempotencyKey(params: {
  readonly kind: EmailMessageKind;
  readonly recipientEmail: string;
  readonly operationKey: string;
}): string {
  const normalizedRecipient = params.recipientEmail.trim().toLowerCase();
  const normalizedOp = params.operationKey.trim();
  const digest = createHash("sha256")
    .update(`clearcod:email:v1:${params.kind}:${normalizedRecipient}:${normalizedOp}`)
    .digest("hex")
    .slice(0, 32);
  return `clearcod-${params.kind}-${digest}`;
}

/**
 * Validates that outbound action links (verification, reset, invitation) point
 * strictly to the configured trusted application origin (and HTTPS in production).
 */
export function assertTrustedActionUrl(
  actionUrl: string,
  env: EmailEnvSource = process.env,
): string {
  const rawBase = (env.BETTER_AUTH_URL ?? "").trim();
  if (!rawBase) {
    throw new EmailConfigurationError(
      "BETTER_AUTH_URL must be configured to generate trusted email action links.",
    );
  }
  let baseUrl: URL;
  let targetUrl: URL;
  try {
    baseUrl = new URL(rawBase);
    targetUrl = new URL(actionUrl);
  } catch {
    throw new EmailConfigurationError(
      "Email action URL or BETTER_AUTH_URL is invalid.",
    );
  }

  const isProduction = (env.NODE_ENV ?? "").trim().toLowerCase() === "production";
  if (isProduction) {
    if (baseUrl.protocol !== "https:" || isLoopbackUrl(baseUrl.origin)) {
      throw new EmailConfigurationError(
        "Production email links require a non-loopback HTTPS BETTER_AUTH_URL.",
      );
    }
  }

  if (targetUrl.origin !== baseUrl.origin) {
    throw new EmailConfigurationError(
      "Outbound email action link origin does not match trusted BETTER_AUTH_URL.",
    );
  }

  return targetUrl.toString();
}

export function resolveSafeCaptureFilePath(
  cwd: string,
  customRelativePath?: string,
): string {
  const baseDir = path.resolve(cwd, DEFAULT_CAPTURE_DIR_NAME);
  const candidate = customRelativePath?.trim()
    ? path.resolve(baseDir, customRelativePath.trim())
    : path.resolve(baseDir, DEFAULT_CAPTURE_FILE_NAME);

  const relative = path.relative(baseDir, candidate);
  if (
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    relative.length === 0
  ) {
    throw new EmailConfigurationError(
      "CLEARCOD_TEST_EMAIL_CAPTURE_FILE must stay inside the isolated .tmp-email-capture directory.",
    );
  }

  return candidate;
}

export type EmailEnvSource = Readonly<Record<string, string | undefined>>;

export function resolveEmailTransportPolicy(
  env: EmailEnvSource = process.env,
  cwd: string = process.cwd(),
): ResolvedEmailTransportPolicy {
  const rawMode = (env.EMAIL_TRANSPORT ?? "none").trim().toLowerCase();
  const from = (env.EMAIL_FROM ?? "").trim() || DEFAULT_EMAIL_FROM;
  const isProduction = (env.NODE_ENV ?? "").trim().toLowerCase() === "production";

  if (!rawMode || rawMode === "none") {
    return {
      configured: false,
      mode: "none",
      from,
      unavailableReason:
        "Email delivery service is not configured. Set a supported EMAIL_TRANSPORT before sending authentication emails.",
    };
  }

  if (rawMode === "test-capture") {
    const explicitlyAuthorized =
      (env.CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT ?? "").trim().toLowerCase() ===
      "true";
    const loopbackAuthorized = isLoopbackUrl(env.BETTER_AUTH_URL);

    if (isProduction) {
      throw new EmailConfigurationError(
        "Test email capture transport is strictly forbidden when NODE_ENV=production.",
      );
    }

    if (!explicitlyAuthorized) {
      throw new EmailConfigurationError(
        "Test email capture transport requires explicit local authorization (CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT=true).",
      );
    }

    if (!loopbackAuthorized) {
      throw new EmailConfigurationError(
        "Test email capture transport is permitted only when BETTER_AUTH_URL targets a local loopback address.",
      );
    }

    return {
      configured: true,
      mode: "test-capture",
      from,
      captureFilePath: resolveSafeCaptureFilePath(
        cwd,
        env.CLEARCOD_TEST_EMAIL_CAPTURE_FILE,
      ),
    };
  }

  if (rawMode === "resend") {
    const apiKey = (env.RESEND_API_KEY ?? "").trim();
    if (!apiKey || !apiKey.startsWith("re_") || apiKey.length < 20) {
      throw new EmailConfigurationError(
        "EMAIL_TRANSPORT=resend requires a valid server-side RESEND_API_KEY.",
      );
    }

    const senderEmail = extractSenderEmailAddress(from);
    if (!senderEmail) {
      throw new EmailConfigurationError(
        "EMAIL_TRANSPORT=resend requires a valid EMAIL_FROM sender address.",
      );
    }

    if (isProduction && !isAllowedProductionSender(from)) {
      throw new EmailConfigurationError(
        "Production EMAIL_FROM must use a verified custom domain (local/example/resend.dev senders are forbidden).",
      );
    }

    const rawBaseUrl = (env.BETTER_AUTH_URL ?? "").trim();
    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(rawBaseUrl);
    } catch {
      throw new EmailConfigurationError(
        "EMAIL_TRANSPORT=resend requires a valid BETTER_AUTH_URL.",
      );
    }

    if (
      isProduction &&
      (parsedBaseUrl.protocol !== "https:" || isLoopbackUrl(parsedBaseUrl.origin))
    ) {
      throw new EmailConfigurationError(
        "Production EMAIL_TRANSPORT=resend requires a non-loopback HTTPS BETTER_AUTH_URL.",
      );
    }

    return {
      configured: true,
      mode: "resend",
      from,
      resendApiKey: apiKey,
      providerTimeoutMs: parseBoundedProviderTimeoutMs(
        env.EMAIL_PROVIDER_TIMEOUT_MS,
      ),
      trustedOrigin: parsedBaseUrl.origin,
    };
  }

  if (rawMode === "ses" || rawMode === "smtp") {
    return {
      configured: false,
      mode: rawMode,
      from,
      unavailableReason: `Email transport "${rawMode}" is not provisioned in this milestone. Use "resend" for production or "test-capture" in isolated local dev/test.`,
    };
  }

  throw new EmailConfigurationError(
    `Unsupported EMAIL_TRANSPORT="${rawMode}". Supported values: none, test-capture (local dev/test only), resend, ses, smtp.`,
  );
}

export function parseTokenExpiresInSeconds(
  raw: string | undefined,
  defaultSeconds: number,
  minSeconds: number,
  maxSeconds: number,
): number {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return defaultSeconds;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < minSeconds || parsed > maxSeconds) {
    return defaultSeconds;
  }
  return parsed;
}

export function resolveTokenExpirations(env: EmailEnvSource = process.env): {
  readonly emailVerificationExpiresIn: number;
  readonly passwordResetExpiresIn: number;
} {
  return {
    emailVerificationExpiresIn: parseTokenExpiresInSeconds(
      env.EMAIL_VERIFICATION_EXPIRES_IN,
      DEFAULT_EMAIL_VERIFICATION_EXPIRES_IN,
      60,
      86_400,
    ),
    passwordResetExpiresIn: parseTokenExpiresInSeconds(
      env.PASSWORD_RESET_EXPIRES_IN,
      DEFAULT_PASSWORD_RESET_EXPIRES_IN,
      60,
      3_600,
    ),
  };
}

export function requiresEmailDelivery(pathname: string): boolean {
  return EMAIL_REQUIRING_AUTH_SUFFIXES.some((suffix) =>
    pathname.endsWith(suffix),
  );
}

export function preflightEmailDelivery(
  pathname: string,
  env: EmailEnvSource = process.env,
  cwd: string = process.cwd(),
):
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: 503;
      readonly code: "EMAIL_SERVICE_UNAVAILABLE" | "EMAIL_CONFIGURATION_ERROR";
      readonly message: string;
    } {
  if (!requiresEmailDelivery(pathname)) {
    return { ok: true };
  }

  try {
    const policy = resolveEmailTransportPolicy(env, cwd);
    if (!policy.configured) {
      return {
        ok: false,
        status: 503,
        code: "EMAIL_SERVICE_UNAVAILABLE",
        message:
          "Email delivery service is currently unavailable. No email was sent.",
      };
    }
    return { ok: true };
  } catch (err) {
    if (err instanceof EmailConfigurationError) {
      return {
        ok: false,
        status: 503,
        code: "EMAIL_CONFIGURATION_ERROR",
        message:
          "Email delivery configuration is invalid for this environment. No email was sent.",
      };
    }
    return {
      ok: false,
      status: 503,
      code: "EMAIL_SERVICE_UNAVAILABLE",
      message:
        "Email delivery service is currently unavailable. No email was sent.",
    };
  }
}
