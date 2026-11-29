export const ORGANIZATION_ROLES = [
  "OWNER",
  "ADMIN",
  "FINANCE",
  "OPERATIONS",
  "VIEWER",
] as const;

export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

export const MEMBERSHIP_STATUSES = [
  "ACTIVE",
  "INVITED",
  "SUSPENDED",
] as const;

export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const ROLE_LABELS: Record<OrganizationRole, string> = {
  OWNER: "Owner",
  ADMIN: "Administrator",
  FINANCE: "Finance",
  OPERATIONS: "Operations",
  VIEWER: "Viewer",
};

export const SUPPORTED_COUNTRY = {
  code: "BD",
  label: "Bangladesh",
} as const;

export const SUPPORTED_CURRENCY = {
  code: "BDT",
  label: "BDT — Bangladeshi Taka (৳)",
} as const;

export const SUPPORTED_TIMEZONES = [
  {
    value: "Asia/Dhaka",
    label: "Asia/Dhaka (Bangladesh Standard Time, UTC+6)",
  },
] as const;

const ALLOWED_TIMEZONE_SET = new Set<string>(
  SUPPORTED_TIMEZONES.map((tz) => tz.value),
);

export const MIN_BUSINESS_NAME_LENGTH = 2;
export const MAX_BUSINESS_NAME_LENGTH = 100;

export interface OnboardingFieldErrors {
  businessName?: string;
  country?: string;
  currency?: string;
  timezone?: string;
  form?: string;
}

export interface ValidatedOnboardingInput {
  readonly businessName: string;
  readonly country: "BD";
  readonly currency: "BDT";
  readonly timezone: string;
}

export function validateOnboardingInput(raw: {
  readonly businessName?: unknown;
  readonly country?: unknown;
  readonly currency?: unknown;
  readonly timezone?: unknown;
}): {
  readonly ok: boolean;
  readonly fieldErrors: OnboardingFieldErrors;
  readonly normalized?: ValidatedOnboardingInput;
} {
  const fieldErrors: OnboardingFieldErrors = {};

  const businessName =
    typeof raw.businessName === "string"
      ? raw.businessName.trim().replace(/\s+/g, " ")
      : "";

  if (businessName.length < MIN_BUSINESS_NAME_LENGTH) {
    fieldErrors.businessName = `Enter a business name (at least ${MIN_BUSINESS_NAME_LENGTH} characters).`;
  } else if (businessName.length > MAX_BUSINESS_NAME_LENGTH) {
    fieldErrors.businessName = `Business name cannot exceed ${MAX_BUSINESS_NAME_LENGTH} characters.`;
  }

  const rawCountry =
    typeof raw.country === "string" && raw.country.trim().length > 0
      ? raw.country.trim().toUpperCase()
      : SUPPORTED_COUNTRY.code;
  if (rawCountry !== SUPPORTED_COUNTRY.code) {
    fieldErrors.country = "ClearCOD currently supports Bangladesh (BD) businesses only.";
  }

  const rawCurrency =
    typeof raw.currency === "string" && raw.currency.trim().length > 0
      ? raw.currency.trim().toUpperCase()
      : SUPPORTED_CURRENCY.code;
  if (rawCurrency !== SUPPORTED_CURRENCY.code) {
    fieldErrors.currency = "ClearCOD currently supports BDT settlement currency only.";
  }

  const rawTimezone =
    typeof raw.timezone === "string" && raw.timezone.trim().length > 0
      ? raw.timezone.trim()
      : SUPPORTED_TIMEZONES[0].value;
  if (!ALLOWED_TIMEZONE_SET.has(rawTimezone)) {
    fieldErrors.timezone = "Select a supported Bangladesh business timezone (Asia/Dhaka).";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    fieldErrors: {},
    normalized: {
      businessName,
      country: SUPPORTED_COUNTRY.code,
      currency: SUPPORTED_CURRENCY.code,
      timezone: rawTimezone,
    },
  };
}

/**
 * Generates a unique, schema-valid lowercase organization slug (`^[a-z0-9]+(?:-[a-z0-9]+)*$`)
 * combining a sanitized prefix of the business name with an unpredictable hex suffix so
 * distinct merchants with identical business names never collide or merge.
 */
export function generateOrganizationSlug(
  businessName: string,
  randomHexSuffix: string,
): string {
  const safeSuffix = randomHexSuffix
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 12);
  if (safeSuffix.length < 4) {
    throw new Error("Slug suffix must contain at least 4 alphanumeric characters.");
  }

  const base = businessName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");

  const prefix = base.length >= 2 ? base : "merchant";
  return `${prefix}-${safeSuffix}`;
}

export function isValidUuid(value: string | null | undefined): value is string {
  if (!value) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value.trim(),
  );
}

export function isOrganizationRole(value: string): value is OrganizationRole {
  return (ORGANIZATION_ROLES as readonly string[]).includes(value);
}

export function isMembershipStatus(value: string): value is MembershipStatus {
  return (MEMBERSHIP_STATUSES as readonly string[]).includes(value);
}

export function hasAuthorizedRole(
  role: OrganizationRole,
  allowedRoles: readonly OrganizationRole[],
): boolean {
  return allowedRoles.includes(role);
}
