export interface RegistrationInput {
  readonly name: string;
  readonly email: string;
  readonly password: string;
  readonly confirmPassword: string;
}

export interface LoginInput {
  readonly email: string;
  readonly password: string;
}

export interface PasswordResetInput {
  readonly password: string;
  readonly confirmPassword: string;
}

export type AuthFieldErrors = Partial<
  Record<"name" | "email" | "password" | "confirmPassword" | "form", string>
>;

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateEmailAddress(rawEmail: string): {
  readonly ok: boolean;
  readonly error?: string;
  readonly normalized?: string;
} {
  const email = rawEmail.trim().toLowerCase();
  if (!email) {
    return { ok: false, error: "Enter your email address." };
  }
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  return { ok: true, normalized: email };
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password cannot exceed ${MAX_PASSWORD_LENGTH} characters.`;
  }
  if (
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password) ||
    !/\d/.test(password)
  ) {
    return "Password must include at least one uppercase letter, one lowercase letter, and one number.";
  }
  return null;
}

export function validateRegistrationInput(input: RegistrationInput): {
  readonly ok: boolean;
  readonly fieldErrors: AuthFieldErrors;
  readonly normalized?: {
    readonly name: string;
    readonly email: string;
    readonly password: string;
  };
} {
  const fieldErrors: AuthFieldErrors = {};

  const name = input.name.trim();
  if (name.length < 2) {
    fieldErrors.name = "Enter your full name (at least 2 characters).";
  } else if (name.length > 80) {
    fieldErrors.name = "Full name cannot exceed 80 characters.";
  }

  const emailCheck = validateEmailAddress(input.email);
  if (!emailCheck.ok || !emailCheck.normalized) {
    fieldErrors.email = emailCheck.error;
  }

  const passwordError = validatePasswordStrength(input.password);
  if (passwordError) {
    fieldErrors.password = passwordError;
  }

  if (input.confirmPassword !== input.password) {
    fieldErrors.confirmPassword = "Passwords do not match.";
  }

  if (Object.keys(fieldErrors).length > 0 || !emailCheck.normalized) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    fieldErrors: {},
    normalized: {
      name,
      email: emailCheck.normalized,
      password: input.password,
    },
  };
}

export function validateLoginInput(input: LoginInput): {
  readonly ok: boolean;
  readonly fieldErrors: AuthFieldErrors;
  readonly normalized?: {
    readonly email: string;
    readonly password: string;
  };
} {
  const fieldErrors: AuthFieldErrors = {};

  const emailCheck = validateEmailAddress(input.email);
  if (!emailCheck.ok || !emailCheck.normalized) {
    fieldErrors.email = "Enter a valid email address.";
  }

  if (input.password.length === 0) {
    fieldErrors.password = "Enter your password.";
  }

  if (Object.keys(fieldErrors).length > 0 || !emailCheck.normalized) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    fieldErrors: {},
    normalized: { email: emailCheck.normalized, password: input.password },
  };
}

export function validatePasswordResetInput(input: PasswordResetInput): {
  readonly ok: boolean;
  readonly fieldErrors: AuthFieldErrors;
  readonly normalized?: {
    readonly password: string;
  };
} {
  const fieldErrors: AuthFieldErrors = {};

  const passwordError = validatePasswordStrength(input.password);
  if (passwordError) {
    fieldErrors.password = passwordError;
  }

  if (input.confirmPassword !== input.password) {
    fieldErrors.confirmPassword = "Passwords do not match.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    fieldErrors: {},
    normalized: {
      password: input.password,
    },
  };
}

/**
 * Prevents open-redirect vulnerabilities by permitting strictly relative internal paths.
 */
export function sanitizeInternalRedirect(
  rawTarget: string | null | undefined,
  fallback = "/account",
): string {
  if (!rawTarget) {
    return fallback;
  }
  const trimmed = rawTarget.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /[\r\n\t]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Validates that an explicit callback/redirect destination is either a safe
 * relative path or an exact same-origin URL matching trustedOrigin.
 */
export function isSafeAuthCallbackDestination(
  rawTarget: string | null | undefined,
  trustedOrigin: string,
): boolean {
  if (rawTarget === undefined || rawTarget === null || rawTarget === "") {
    return true;
  }
  const trimmed = rawTarget.trim();
  if (/[\r\n\t]/.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith("/")) {
    return !trimmed.startsWith("//") && !trimmed.startsWith("/\\");
  }
  try {
    const parsed = new URL(trimmed);
    const trusted = new URL(trustedOrigin);
    return parsed.origin === trusted.origin;
  } catch {
    return false;
  }
}

/**
 * Normalizes an OAuth environment value by trimming outer whitespace and
 * stripping accidental matching outer quotes without mutating inner characters.
 */
export function normalizeOAuthEnvValue(raw: string | undefined): string {
  if (!raw) {
    return "";
  }
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Maps OAuth callback `?error=` query codes to safe, sanitized user messages.
 * Never reflects untrusted raw query strings into the UI.
 */
export function mapOAuthCallbackError(
  rawError: string | null | undefined,
): string | null {
  if (!rawError) {
    return null;
  }
  const normalized = rawError.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  switch (normalized) {
    case "invalid_code":
      return "Google sign-in could not complete the authorization exchange. Please try signing in again, or verify that the configured Google OAuth client secret matches Google Cloud Console.";
    case "state_mismatch":
    case "state_not_found":
    case "state_invalid":
      return "Your sign-in session expired or did not match. Please start Google sign-in again from this page.";
    case "access_denied":
      return "Google sign-in was canceled before completion.";
    case "unable_to_create_user":
    case "unable_to_create_session":
    case "sandbox_access_restricted":
      return "Google sign-in is restricted to approved verified sandbox test accounts.";
    case "email_not_verified":
      return "Your Google account must have a verified email address to access this sandbox.";
    case "account_not_linked":
      return "This Google account could not be linked automatically. Please contact the sandbox administrator.";
    default:
      return "Sign-in could not be completed. Please try again.";
  }
}
