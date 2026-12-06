import "server-only";

import { randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import {
  generateOrganizationSlug,
  hasAuthorizedRole,
  isMembershipStatus,
  isOrganizationRole,
  isValidUuid,
  validateOnboardingInput,
  type MembershipStatus,
  type OnboardingFieldErrors,
  type OrganizationRole,
} from "@/lib/organizations/validation";
import {
  ACTIVE_ORG_COOKIE_NAME,
  roleHasPermission,
  type Permission,
} from "@/lib/rbac/permissions";
import { getAppDbPool } from "@/server/db/app-db";
import {
  getAuthenticatedDomainIdentity,
  IdentityMappingError,
  resolveVerifiedAuthSession,
  type DomainUserIdentity,
  type VerifiedAuthSession,
} from "@/server/services/user-identity";

/**
 * Server-Side Organization Onboarding, Multi-Workspace Selection,
 * Centralized RBAC Authorization & Tenant Context Service.
 *
 * Security Boundary Note:
 * - PostgreSQL SECURITY DEFINER functions owned by `clearcod_org_onboarding_definer`
 *   trust their authorized server caller (`clearcod_app`) and are NOT independently
 *   an authentication mechanism.
 * - Every function here MUST first verify a live Better Auth session (`cookieCache: false`)
 *   and mapped domain identity, verify active membership against PostgreSQL on EVERY
 *   request, never silently pick an arbitrary org when multiple active workspaces exist,
 *   and bind transaction-local `app.current_org_id` ONLY after membership verification.
 */

export type OrganizationErrorCode =
  | "UNAUTHENTICATED"
  | "EMAIL_NOT_VERIFIED"
  | "DOMAIN_IDENTITY_REQUIRED"
  | "WORKSPACE_REQUIRED"
  | "WORKSPACE_SELECTION_REQUIRED"
  | "ALREADY_HAS_WORKSPACE"
  | "CONFLICTING_MEMBERSHIP"
  | "FORBIDDEN_ORGANIZATION"
  | "INSUFFICIENT_PERMISSION"
  | "INVALID_INPUT"
  | "ORGANIZATION_SERVICE_ERROR";

export class OrganizationServiceError extends Error {
  readonly code: OrganizationErrorCode;
  readonly statusCode: number;
  readonly fieldErrors?: OnboardingFieldErrors;
  readonly availableWorkspaces?: readonly UserOrganizationMembershipSummary[];

  constructor(
    code: OrganizationErrorCode,
    statusCode: number,
    message: string,
    options?: {
      readonly fieldErrors?: OnboardingFieldErrors;
      readonly availableWorkspaces?: readonly UserOrganizationMembershipSummary[];
    },
  ) {
    super(message);
    this.name = "OrganizationServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.fieldErrors = options?.fieldErrors;
    this.availableWorkspaces = options?.availableWorkspaces;
  }
}

export interface AuthorizedOrganization {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly country: "BD";
  readonly currencyCode: string;
  readonly timezone: string;
  readonly isActive: boolean;
}

export interface AuthorizedMembership {
  readonly id: string;
  readonly organizationId: string;
  readonly role: OrganizationRole;
  readonly status: MembershipStatus;
  readonly createdAt?: string;
}

export interface UserOrganizationMembershipSummary {
  readonly organization: AuthorizedOrganization;
  readonly membership: AuthorizedMembership;
}

export interface AuthorizedWorkspaceContext {
  readonly session: VerifiedAuthSession;
  readonly identity: DomainUserIdentity;
  readonly organization: AuthorizedOrganization;
  readonly membership: AuthorizedMembership;
  readonly activeWorkspaces: readonly UserOrganizationMembershipSummary[];
}

interface ListOrgRow {
  readonly organization_id: string;
  readonly organization_name: string;
  readonly organization_slug: string;
  readonly currency_code: string;
  readonly timezone: string;
  readonly organization_is_active: boolean;
  readonly membership_id: string;
  readonly membership_role: string;
  readonly membership_status: string;
  readonly membership_created_at: Date | string;
}

interface VerifyOrgRow {
  readonly domain_user_id: string;
  readonly organization_id: string;
  readonly organization_name: string;
  readonly organization_slug: string;
  readonly currency_code: string;
  readonly timezone: string;
  readonly membership_id: string;
  readonly membership_role: string;
  readonly membership_status: string;
}

interface CreateOrgRow {
  readonly organization_id: string;
  readonly organization_name: string;
  readonly organization_slug: string;
  readonly currency_code: string;
  readonly timezone: string;
  readonly membership_id: string;
  readonly membership_role: string;
  readonly membership_status: string;
  readonly audit_log_id: string;
  readonly created_at: Date | string;
}

function toIsoString(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime())
    ? new Date(0).toISOString()
    : date.toISOString();
}

export function readSelectedOrgCookieHint(
  requestHeaders: Headers,
): string | null {
  const cookieHeader = requestHeaders.get("cookie") ?? "";
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === ACTIVE_ORG_COOKIE_NAME) {
      const val = decodeURIComponent(part.slice(idx + 1).trim());
      return isValidUuid(val) ? val : null;
    }
  }
  return null;
}

function rethrowIdentityError(error: unknown): never {
  if (error instanceof IdentityMappingError) {
    if (error.code === "UNAUTHENTICATED") {
      throw new OrganizationServiceError(
        "UNAUTHENTICATED",
        401,
        "Authentication is required.",
      );
    }
    if (error.code === "EMAIL_NOT_VERIFIED") {
      throw new OrganizationServiceError(
        "EMAIL_NOT_VERIFIED",
        403,
        "Verify your email address before accessing business workspaces.",
      );
    }
    throw new OrganizationServiceError(
      "ORGANIZATION_SERVICE_ERROR",
      error.statusCode,
      error.message,
    );
  }
  throw error;
}

async function requireVerifiedMappedIdentity(requestHeaders: Headers): Promise<{
  readonly session: VerifiedAuthSession;
  readonly identity: DomainUserIdentity;
}> {
  let resolved: {
    readonly session: VerifiedAuthSession;
    readonly identity: DomainUserIdentity | null;
  };
  try {
    resolved = await getAuthenticatedDomainIdentity(requestHeaders);
  } catch (error) {
    rethrowIdentityError(error);
  }

  if (!resolved.identity) {
    throw new OrganizationServiceError(
      "DOMAIN_IDENTITY_REQUIRED",
      403,
      "Complete application profile setup on your account page before continuing.",
    );
  }

  if (!resolved.identity.isActive) {
    throw new OrganizationServiceError(
      "FORBIDDEN_ORGANIZATION",
      403,
      "Your application profile is inactive.",
    );
  }

  return {
    session: resolved.session,
    identity: resolved.identity,
  };
}

/**
 * Lists ONLY the authenticated, verified, mapped user's own organization
 * memberships. Safe for read-only page renders — NEVER creates rows.
 */
export async function listAuthorizedOrganizations(
  requestHeaders: Headers,
  preResolved?: {
    readonly session: VerifiedAuthSession;
    readonly identity: DomainUserIdentity;
  },
): Promise<{
  readonly session: VerifiedAuthSession;
  readonly identity: DomainUserIdentity;
  readonly allMemberships: readonly UserOrganizationMembershipSummary[];
  readonly activeWorkspaces: readonly UserOrganizationMembershipSummary[];
}> {
  const pool = getAppDbPool();
  let session: VerifiedAuthSession;
  let identity: DomainUserIdentity;
  let result: { rows: ListOrgRow[] };

  if (preResolved) {
    session = preResolved.session;
    identity = preResolved.identity;
    if (!identity.isActive) {
      throw new OrganizationServiceError(
        "FORBIDDEN_ORGANIZATION",
        403,
        "Your application profile is inactive.",
      );
    }
    try {
      result = await pool.query<ListOrgRow>(
        `SELECT organization_id,
                organization_name,
                organization_slug,
                currency_code,
                timezone,
                organization_is_active,
                membership_id,
                membership_role,
                membership_status,
                membership_created_at
           FROM public.list_authenticated_user_organizations($1)`,
        [session.authUserId],
      );
    } catch (error) {
      if (error instanceof OrganizationServiceError) {
        throw error;
      }
      throw new OrganizationServiceError(
        "ORGANIZATION_SERVICE_ERROR",
        500,
        "Unable to retrieve workspace memberships right now.",
      );
    }
  } else {
    try {
      session = await resolveVerifiedAuthSession(requestHeaders);
    } catch (error) {
      rethrowIdentityError(error);
    }

    // Fetch domain identity and workspace memberships concurrently on separate pooled connections
    let idRow:
      | {
          readonly domain_user_id: string;
          readonly domain_email: string;
          readonly domain_full_name: string;
          readonly domain_is_active: boolean;
          readonly domain_created_at: Date | string;
        }
      | undefined;

    try {
      const [idRes, orgRes] = await Promise.all([
        pool.query<{
          domain_user_id: string;
          domain_email: string;
          domain_full_name: string;
          domain_is_active: boolean;
          domain_created_at: Date | string;
        }>(
          `SELECT domain_user_id, domain_email, domain_full_name, domain_is_active, domain_created_at
             FROM public.get_authenticated_user_identity($1)`,
          [session.authUserId],
        ),
        pool.query<ListOrgRow>(
          `SELECT organization_id,
                  organization_name,
                  organization_slug,
                  currency_code,
                  timezone,
                  organization_is_active,
                  membership_id,
                  membership_role,
                  membership_status,
                  membership_created_at
             FROM public.list_authenticated_user_organizations($1)`,
          [session.authUserId],
        ),
      ]);
      idRow = idRes.rows[0];
      result = orgRes;
    } catch (error) {
      if (error instanceof OrganizationServiceError) {
        throw error;
      }
      throw new OrganizationServiceError(
        "ORGANIZATION_SERVICE_ERROR",
        500,
        "Unable to retrieve workspace memberships right now.",
      );
    }

    if (!idRow) {
      throw new OrganizationServiceError(
        "DOMAIN_IDENTITY_REQUIRED",
        403,
        "Complete application profile setup on your account page before continuing.",
      );
    }
    if (!idRow.domain_is_active) {
      throw new OrganizationServiceError(
        "FORBIDDEN_ORGANIZATION",
        403,
        "Your application profile is inactive.",
      );
    }

    identity = {
      domainUserId: idRow.domain_user_id,
      email: idRow.domain_email,
      fullName: idRow.domain_full_name,
      isActive: idRow.domain_is_active,
      createdAt: toIsoString(idRow.domain_created_at),
    };
  }

  const allMemberships: UserOrganizationMembershipSummary[] = [];
  for (const row of result.rows) {
    if (
      !isOrganizationRole(row.membership_role) ||
      !isMembershipStatus(row.membership_status)
    ) {
      continue;
    }
    allMemberships.push({
      organization: {
        id: row.organization_id,
        name: row.organization_name,
        slug: row.organization_slug,
        country: "BD",
        currencyCode: row.currency_code.trim(),
        timezone: row.timezone,
        isActive: row.organization_is_active,
      },
      membership: {
        id: row.membership_id,
        organizationId: row.organization_id,
        role: row.membership_role,
        status: row.membership_status,
        createdAt: toIsoString(row.membership_created_at),
      },
    });
  }

  const activeWorkspaces = allMemberships.filter(
    (m) => m.membership.status === "ACTIVE" && m.organization.isActive,
  );

  return {
    session,
    identity,
    allMemberships,
    activeWorkspaces,
  };
}

/**
 * Verifies live session, verified email, mapped domain identity, active
 * organization membership, multi-workspace selection (never arbitrarily choosing
 * when multiple active orgs exist), and optional RBAC permission/role checks.
 */
export async function requireActiveOrganizationContext(
  requestHeaders: Headers,
  options?: {
    readonly organizationId?: string | null;
    readonly allowedRoles?: readonly OrganizationRole[];
    readonly requiredPermission?: Permission;
  },
): Promise<AuthorizedWorkspaceContext> {
  const { session, identity, allMemberships, activeWorkspaces } =
    await listAuthorizedOrganizations(requestHeaders);

  const requestedOrgId = options?.organizationId?.trim() || null;
  let targetOrgId: string;

  if (requestedOrgId) {
    if (!isValidUuid(requestedOrgId)) {
      throw new OrganizationServiceError(
        "FORBIDDEN_ORGANIZATION",
        403,
        "You do not have access to the requested workspace.",
      );
    }
    targetOrgId = requestedOrgId;
  } else {
    if (activeWorkspaces.length === 0) {
      if (allMemberships.length > 0) {
        throw new OrganizationServiceError(
          "CONFLICTING_MEMBERSHIP",
          403,
          "Your workspace membership is currently inactive or pending approval.",
        );
      }
      throw new OrganizationServiceError(
        "WORKSPACE_REQUIRED",
        403,
        "Set up your business workspace before accessing the dashboard.",
      );
    }

    if (activeWorkspaces.length === 1) {
      targetOrgId = activeWorkspaces[0]!.organization.id;
    } else {
      // Multiple active workspaces: validate explicit cookie hint against live memberships.
      // NEVER silently pick an arbitrary organization when unset or invalid.
      const cookieHint = readSelectedOrgCookieHint(requestHeaders);
      const matchingCookieOrg = cookieHint
        ? activeWorkspaces.find((w) => w.organization.id === cookieHint)
        : undefined;

      if (!matchingCookieOrg) {
        throw new OrganizationServiceError(
          "WORKSPACE_SELECTION_REQUIRED",
          409,
          "Select an active business workspace to continue.",
          { availableWorkspaces: activeWorkspaces },
        );
      }
      targetOrgId = matchingCookieOrg.organization.id;
    }
  }

  // Re-verify active membership strictly server-side in PostgreSQL
  const pool = getAppDbPool();
  const verifyRes = await pool.query<VerifyOrgRow>(
    `SELECT domain_user_id,
            organization_id,
            organization_name,
            organization_slug,
            currency_code,
            timezone,
            membership_id,
            membership_role,
            membership_status
       FROM public.verify_authenticated_user_org_membership($1, $2::uuid)`,
    [session.authUserId, targetOrgId],
  );

  const verified = verifyRes.rows[0];
  if (
    !verified ||
    !isOrganizationRole(verified.membership_role) ||
    !isMembershipStatus(verified.membership_status) ||
    verified.membership_status !== "ACTIVE"
  ) {
    throw new OrganizationServiceError(
      "FORBIDDEN_ORGANIZATION",
      403,
      "You do not have active access to the requested workspace.",
    );
  }

  if (
    options?.allowedRoles &&
    !hasAuthorizedRole(verified.membership_role, options.allowedRoles)
  ) {
    throw new OrganizationServiceError(
      "INSUFFICIENT_PERMISSION",
      403,
      "Your workspace role does not permit this action.",
    );
  }

  if (
    options?.requiredPermission &&
    !roleHasPermission(verified.membership_role, options.requiredPermission)
  ) {
    throw new OrganizationServiceError(
      "INSUFFICIENT_PERMISSION",
      403,
      "Your workspace role does not have permission for this action.",
    );
  }

  return {
    session,
    identity,
    organization: {
      id: verified.organization_id,
      name: verified.organization_name,
      slug: verified.organization_slug,
      country: "BD",
      currencyCode: verified.currency_code.trim(),
      timezone: verified.timezone,
      isActive: true,
    },
    membership: {
      id: verified.membership_id,
      organizationId: verified.organization_id,
      role: verified.membership_role,
      status: verified.membership_status,
    },
    activeWorkspaces,
  };
}

/**
 * Centralized server-only RBAC authorization helper enforcing explicit
 * deny-by-default permissions on every protected workspace request.
 */
export async function requireOrganizationPermission(
  requestHeaders: Headers,
  permission: Permission,
  options?: { readonly organizationId?: string | null },
): Promise<AuthorizedWorkspaceContext> {
  return requireActiveOrganizationContext(requestHeaders, {
    organizationId: options?.organizationId,
    requiredPermission: permission,
  });
}

/**
 * Runs tenant-scoped queries inside a single PostgreSQL transaction on one
 * checked-out `clearcod_app` connection AFTER verifying active organization
 * membership and RBAC permissions, binding `app.current_org_id` via
 * parameterized transaction-local `set_config(..., true)`.
 */
export async function withAuthorizedTenantTransaction<T>(
  requestHeaders: Headers,
  options: {
    readonly organizationId?: string | null;
    readonly allowedRoles?: readonly OrganizationRole[];
    readonly requiredPermission?: Permission;
    readonly readOnlySnapshot?: boolean;
  },
  work: (
    ctx: AuthorizedWorkspaceContext & { readonly client: PoolClient },
  ) => Promise<T>,
): Promise<T> {
  const authorized = await requireActiveOrganizationContext(
    requestHeaders,
    options,
  );
  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query(
      options.readOnlySnapshot
        ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        : "BEGIN",
    );
    await client.query(
      "SELECT pg_catalog.set_config('app.current_org_id', $1, true)",
      [authorized.organization.id],
    );

    const result = await work({
      ...authorized,
      client,
    });

    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Atomically creates the verified, mapped user's initial business workspace,
 * ACTIVE OWNER membership, and append-only `ORGANIZATION_CREATED` audit log
 * within a single PostgreSQL transaction.
 */
export async function createInitialOrganization(
  requestHeaders: Headers,
  rawInput: {
    readonly businessName?: unknown;
    readonly country?: unknown;
    readonly currency?: unknown;
    readonly timezone?: unknown;
  },
): Promise<{
  readonly organization: AuthorizedOrganization;
  readonly membership: AuthorizedMembership;
  readonly auditLogId: string;
  readonly createdAt: string;
}> {
  const { session } = await requireVerifiedMappedIdentity(requestHeaders);

  const validation = validateOnboardingInput(rawInput);
  if (!validation.ok || !validation.normalized) {
    throw new OrganizationServiceError(
      "INVALID_INPUT",
      400,
      "Please correct the highlighted workspace details and try again.",
      { fieldErrors: validation.fieldErrors },
    );
  }

  const slug = generateOrganizationSlug(
    validation.normalized.businessName,
    randomBytes(4).toString("hex"),
  );
  const requestId = randomUUID();

  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await client.query<CreateOrgRow>(
      `SELECT organization_id,
              organization_name,
              organization_slug,
              currency_code,
              timezone,
              membership_id,
              membership_role,
              membership_status,
              audit_log_id,
              created_at
         FROM public.create_initial_organization_for_user($1, $2, $3, $4, $5)`,
      [
        session.authUserId,
        validation.normalized.businessName,
        slug,
        validation.normalized.timezone,
        requestId,
      ],
    );
    await client.query("COMMIT");

    const row = result.rows[0];
    if (
      !row ||
      !isOrganizationRole(row.membership_role) ||
      !isMembershipStatus(row.membership_status)
    ) {
      throw new OrganizationServiceError(
        "ORGANIZATION_SERVICE_ERROR",
        500,
        "Unable to complete workspace creation right now.",
      );
    }

    return {
      organization: {
        id: row.organization_id,
        name: row.organization_name,
        slug: row.organization_slug,
        country: "BD",
        currencyCode: row.currency_code.trim(),
        timezone: row.timezone,
        isActive: true,
      },
      membership: {
        id: row.membership_id,
        organizationId: row.organization_id,
        role: row.membership_role,
        status: row.membership_status,
      },
      auditLogId: row.audit_log_id,
      createdAt: toIsoString(row.created_at),
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});

    if (error instanceof OrganizationServiceError) {
      throw error;
    }

    const pgErr = error as { code?: string; message?: string } | null;
    const msg = pgErr?.message ?? "";

    if (msg.includes("ALREADY_HAS_WORKSPACE")) {
      throw new OrganizationServiceError(
        "ALREADY_HAS_WORKSPACE",
        409,
        "Your account already belongs to an active business workspace.",
      );
    }
    if (msg.includes("CONFLICTING_MEMBERSHIP")) {
      throw new OrganizationServiceError(
        "CONFLICTING_MEMBERSHIP",
        403,
        "Your account has an inactive or pending workspace membership. Contact your workspace administrator or ClearCOD support.",
      );
    }
    if (msg.includes("DOMAIN_IDENTITY_MISSING")) {
      throw new OrganizationServiceError(
        "DOMAIN_IDENTITY_REQUIRED",
        403,
        "Complete application profile setup on your account page before creating a workspace.",
      );
    }
    if (msg.includes("EMAIL_NOT_VERIFIED")) {
      throw new OrganizationServiceError(
        "EMAIL_NOT_VERIFIED",
        403,
        "Verify your email address before creating a workspace.",
      );
    }
    if (pgErr?.code === "22023") {
      throw new OrganizationServiceError(
        "INVALID_INPUT",
        400,
        "Invalid workspace details provided.",
      );
    }

    throw new OrganizationServiceError(
      "ORGANIZATION_SERVICE_ERROR",
      500,
      "Unable to create your business workspace right now. Please try again.",
    );
  } finally {
    client.release();
  }
}
