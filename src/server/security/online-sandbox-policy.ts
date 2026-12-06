/**
 * Multi-Factor Fail-Closed Online Sandbox Security Policy (ClearCOD).
 *
 * Security Invariants:
 * 1. A single environment flag (CLEARCOD_ONLINE_SANDBOX_MODE=true) is NEVER
 *    sufficient to permit synthetic workflows in NODE_ENV=production.
 * 2. All 6 independent factors MUST pass simultaneously:
 *    - CLEARCOD_ONLINE_SANDBOX_MODE === "true"
 *    - CLEARCOD_SANDBOX_IDENTITY === "clearcod-online-sandbox"
 *    - HTTPS BETTER_AUTH_URL matching CLEARCOD_SANDBOX_ALLOWED_HOST
 *    - DATABASE_URL (clearcod_app) and AUTH_DATABASE_URL (clearcod_auth) both
 *      verified against CLEARCOD_SANDBOX_DB_HOST_PREFIX with sslmode=verify-full,
 *      and strictly NOT matching dev or production DB host prefixes
 *    - Non-empty CLEARCOD_SANDBOX_ALLOWED_EMAILS allowlist for test users
 *    - Real courier integration and real-money posting remain PERMANENTLY disabled
 */

const REQUIRED_SANDBOX_IDENTITY = "clearcod-online-sandbox";
const DEFAULT_FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const FORBIDDEN_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type OnlineSandboxPolicyResult =
  | {
      readonly enabled: true;
      readonly sandboxHost: string;
      readonly sandboxDbHost: string;
      readonly sandboxDbPrefix: string;
      readonly allowedEmails: ReadonlySet<string>;
      readonly realFinancialPostingPermitted: false;
    }
  | {
      readonly enabled: false;
      readonly reasonCode:
        | "SANDBOX_MODE_NOT_ENABLED"
        | "INVALID_SANDBOX_IDENTITY"
        | "INVALID_SANDBOX_AUTH_URL"
        | "SANDBOX_HOST_MISMATCH"
        | "MISSING_SANDBOX_DB_HOST"
        | "SANDBOX_DB_HOST_CONFLICT"
        | "INVALID_SANDBOX_DATABASE_URL"
        | "INVALID_SANDBOX_AUTH_DATABASE_URL"
        | "SANDBOX_EMAIL_ALLOWLIST_REQUIRED";
      readonly realFinancialPostingPermitted: false;
    };

export function parseApprovedSandboxEmails(
  raw: string | undefined,
): ReadonlySet<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const email = part.trim().toLowerCase();
    if (SIMPLE_EMAIL_PATTERN.test(email)) {
      out.add(email);
    }
  }
  return out;
}

function validateSandboxPgUrl(
  rawUrl: string | undefined,
  expectedUser: "clearcod_app" | "clearcod_auth",
  exactAllowedHost: string,
  requiredPrefix: string,
  forbiddenPrefixes: readonly string[],
): boolean {
  if (!rawUrl || !rawUrl.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    return false;
  }
  if (decodeURIComponent(parsed.username) !== expectedUser) {
    return false;
  }
  if (parsed.pathname.replace(/^\/+/, "") !== "clearcod") {
    return false;
  }
  if ((parsed.searchParams.get("sslmode") ?? "").toLowerCase() !== "verify-full") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  // Require BOTH exact approved endpoint host AND prefix match (never prefix alone)
  if (host !== exactAllowedHost.toLowerCase()) {
    return false;
  }
  if (requiredPrefix && !host.startsWith(requiredPrefix.toLowerCase())) {
    return false;
  }
  for (const forbidden of forbiddenPrefixes) {
    if (forbidden && host.includes(forbidden.toLowerCase())) {
      return false;
    }
  }
  return true;
}

export function evaluateOnlineSandboxPolicy(
  env: Readonly<Record<string, string | undefined>>,
): OnlineSandboxPolicyResult {
  if ((env.CLEARCOD_ONLINE_SANDBOX_MODE ?? "").trim().toLowerCase() !== "true") {
    return {
      enabled: false,
      reasonCode: "SANDBOX_MODE_NOT_ENABLED",
      realFinancialPostingPermitted: false,
    };
  }

  if ((env.CLEARCOD_SANDBOX_IDENTITY ?? "").trim() !== REQUIRED_SANDBOX_IDENTITY) {
    return {
      enabled: false,
      reasonCode: "INVALID_SANDBOX_IDENTITY",
      realFinancialPostingPermitted: false,
    };
  }

  const allowedHost = (env.CLEARCOD_SANDBOX_ALLOWED_HOST ?? "")
    .trim()
    .toLowerCase();
  let parsedAuthUrl: URL;
  try {
    parsedAuthUrl = new URL((env.BETTER_AUTH_URL ?? "").trim());
  } catch {
    return {
      enabled: false,
      reasonCode: "INVALID_SANDBOX_AUTH_URL",
      realFinancialPostingPermitted: false,
    };
  }

  const host = parsedAuthUrl.hostname.toLowerCase();
  if (
    parsedAuthUrl.protocol !== "https:" ||
    host === "localhost" ||
    host === "127.0.0.1"
  ) {
    return {
      enabled: false,
      reasonCode: "INVALID_SANDBOX_AUTH_URL",
      realFinancialPostingPermitted: false,
    };
  }

  if (!allowedHost || host !== allowedHost) {
    return {
      enabled: false,
      reasonCode: "SANDBOX_HOST_MISMATCH",
      realFinancialPostingPermitted: false,
    };
  }

  const exactDbHost = (env.CLEARCOD_SANDBOX_EXACT_POOLED_HOST ?? "")
    .trim()
    .toLowerCase();
  const requiredDbPrefix = (env.CLEARCOD_SANDBOX_DB_HOST_PREFIX ?? "").trim();
  if (!exactDbHost || !exactDbHost.includes(".") || requiredDbPrefix.length < 6) {
    return {
      enabled: false,
      reasonCode: "MISSING_SANDBOX_DB_HOST",
      realFinancialPostingPermitted: false,
    };
  }

  const forbiddenProdPrefix =
    (env.CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX ?? "").trim() ||
    DEFAULT_FORBIDDEN_PROD_PREFIX;
  const forbiddenPrefixes = [
    forbiddenProdPrefix,
    DEFAULT_FORBIDDEN_PROD_PREFIX,
    FORBIDDEN_DEV_PREFIX,
  ];

  for (const forbidden of forbiddenPrefixes) {
    const f = forbidden.toLowerCase();
    if (
      exactDbHost.includes(f) ||
      requiredDbPrefix.toLowerCase().includes(f) ||
      f.includes(requiredDbPrefix.toLowerCase())
    ) {
      return {
        enabled: false,
        reasonCode: "SANDBOX_DB_HOST_CONFLICT",
        realFinancialPostingPermitted: false,
      };
    }
  }

  if (
    !validateSandboxPgUrl(
      env.DATABASE_URL,
      "clearcod_app",
      exactDbHost,
      requiredDbPrefix,
      forbiddenPrefixes,
    )
  ) {
    return {
      enabled: false,
      reasonCode: "INVALID_SANDBOX_DATABASE_URL",
      realFinancialPostingPermitted: false,
    };
  }

  if (
    !validateSandboxPgUrl(
      env.AUTH_DATABASE_URL,
      "clearcod_auth",
      exactDbHost,
      requiredDbPrefix,
      forbiddenPrefixes,
    )
  ) {
    return {
      enabled: false,
      reasonCode: "INVALID_SANDBOX_AUTH_DATABASE_URL",
      realFinancialPostingPermitted: false,
    };
  }

  const allowedEmails = parseApprovedSandboxEmails(
    env.CLEARCOD_SANDBOX_ALLOWED_EMAILS,
  );
  if (allowedEmails.size === 0) {
    return {
      enabled: false,
      reasonCode: "SANDBOX_EMAIL_ALLOWLIST_REQUIRED",
      realFinancialPostingPermitted: false,
    };
  }

  return {
    enabled: true,
    sandboxHost: allowedHost,
    sandboxDbHost: exactDbHost,
    sandboxDbPrefix: requiredDbPrefix,
    allowedEmails,
    realFinancialPostingPermitted: false,
  };
}

/**
 * Checks whether an email address is permitted to register or sign in when
 * CLEARCOD_ONLINE_SANDBOX_MODE is requested.
 */
export function isApprovedSandboxUserEmail(
  email: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const policy = evaluateOnlineSandboxPolicy(env);
  if (!policy.enabled) {
    return false;
  }
  return policy.allowedEmails.has(email.trim().toLowerCase());
}
