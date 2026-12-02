import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { validateEmailAddress } from "@/lib/auth/validation";
import {
  isMembershipStatus,
  isOrganizationRole,
  isValidUuid,
  ROLE_LABELS,
  type MembershipStatus,
  type OrganizationRole,
} from "@/lib/organizations/validation";
import {
  isAssignableNonOwnerRole,
  roleHasPermission,
  type NonOwnerOrganizationRole,
} from "@/lib/rbac/permissions";
import {
  ApiRateLimitError,
  buildAuthenticatedRateLimitKey,
  buildUserRateLimitKey,
  enforceRateLimitPolicy,
  RateLimitServiceUnavailableError,
} from "@/server/api/rate-limit";
import { getAppDbPool } from "@/server/db/app-db";
import {
  createEmailDeliveryService,
  EmailConfigurationError,
  EmailProviderError,
  EmailServiceUnavailableError,
  resolveEmailTransportPolicy,
} from "@/server/email/service";
import {
  OrganizationServiceError,
  requireOrganizationPermission,
  type AuthorizedWorkspaceContext,
} from "@/server/services/organization-context";
import {
  getAuthenticatedDomainIdentity,
  IdentityMappingError,
} from "@/server/services/user-identity";

/**
 * Server-Side Team Management & Invitation Lifecycle Service
 *
 * Security Boundary Note:
 * - PostgreSQL SECURITY DEFINER functions owned by `clearcod_team_definer`
 *   trust their authorized server caller (`clearcod_app`) after live session
 *   and RBAC permission checks, and independently re-verify actor role,
 *   verified email, active org, and per-org serialization locks inside every
 *   mutation transaction.
 * - Raw invitation tokens are 256-bit cryptographically random secrets hashed
 *   with SHA-256 before persistence, delivered via URL fragment (`#token=...`)
 *   to prevent server log and Referer header leakage, and NEVER logged.
 */

export const DEFAULT_INVITATION_EXPIRES_IN_SECONDS = 48 * 60 * 60; // 48 hours

export type TeamErrorCode =
  | "UNAUTHENTICATED"
  | "EMAIL_NOT_VERIFIED"
  | "DOMAIN_IDENTITY_REQUIRED"
  | "FORBIDDEN_ORGANIZATION"
  | "INSUFFICIENT_PERMISSION"
  | "WORKSPACE_REQUIRED"
  | "WORKSPACE_SELECTION_REQUIRED"
  | "INVALID_INPUT"
  | "OWNER_INVITATION_FORBIDDEN"
  | "OWNER_PROMOTION_FORBIDDEN"
  | "OWNER_PROTECTED"
  | "SELF_MUTATION_FORBIDDEN"
  | "DUPLICATE_PENDING_INVITATION"
  | "ALREADY_ORGANIZATION_MEMBER"
  | "MEMBER_CURRENTLY_SUSPENDED"
  | "INVITATION_NOT_FOUND"
  | "INVITATION_INVALID"
  | "INVITATION_EXPIRED"
  | "INVITATION_REVOKED"
  | "INVITATION_ALREADY_USED"
  | "INVITATION_EMAIL_MISMATCH"
  | "ALREADY_ACTIVE_MEMBER"
  | "MEMBERSHIP_SUSPENDED"
  | "TARGET_MEMBER_NOT_FOUND"
  | "EMAIL_SERVICE_UNAVAILABLE"
  | "RATE_LIMIT_EXCEEDED"
  | "RATE_LIMIT_SERVICE_UNAVAILABLE"
  | "TEAM_SERVICE_ERROR";

export class TeamServiceError extends Error {
  readonly code: TeamErrorCode;
  readonly statusCode: number;
  readonly retryAfterSeconds?: number;

  constructor(
    code: TeamErrorCode,
    statusCode: number,
    message: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "TeamServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface TeamMemberRecord {
  readonly membershipId: string;
  readonly userId: string;
  readonly fullName: string;
  readonly email: string;
  readonly role: OrganizationRole;
  readonly status: MembershipStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly isCurrentUser: boolean;
}

export interface OrganizationInvitationRecord {
  readonly id: string;
  readonly invitedEmail: string;
  readonly role: NonOwnerOrganizationRole;
  readonly status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  readonly invitedByName: string;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface InvitationPreview {
  readonly organizationName: string;
  readonly role: NonOwnerOrganizationRole;
  readonly status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  readonly isExpired: boolean;
  readonly expiresAt: string;
  readonly organizationIsActive: boolean;
}

export function generateRawInvitationToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashInvitationToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function buildSafeInvitationFragmentUrl(rawToken: string): string {
  const base = (process.env.BETTER_AUTH_URL ?? "").trim();
  if (!base) {
    throw new TeamServiceError(
      "TEAM_SERVICE_ERROR",
      500,
      "Application base URL is not configured.",
    );
  }
  const origin = new URL(base).origin;
  // Fragment (#token=...) is never transmitted in HTTP query strings, server logs, or Referer headers.
  return `${origin}/invite/accept#token=${encodeURIComponent(rawToken)}`;
}

function assertEmailTransportConfigured(): void {
  try {
    const policy = resolveEmailTransportPolicy();
    if (!policy.configured) {
      throw new TeamServiceError(
        "EMAIL_SERVICE_UNAVAILABLE",
        503,
        "Email delivery service is not configured. No invitation was created or sent.",
      );
    }
  } catch (err) {
    if (err instanceof TeamServiceError) throw err;
    if (
      err instanceof EmailServiceUnavailableError ||
      err instanceof EmailConfigurationError
    ) {
      throw new TeamServiceError(
        "EMAIL_SERVICE_UNAVAILABLE",
        503,
        "Email delivery service is currently unavailable. No invitation was created or sent.",
      );
    }
    throw new TeamServiceError(
      "EMAIL_SERVICE_UNAVAILABLE",
      503,
      "Email delivery service is currently unavailable.",
    );
  }
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function mapOrgServiceError(error: unknown): never {
  if (error instanceof OrganizationServiceError) {
    throw new TeamServiceError(
      error.code as TeamErrorCode,
      error.statusCode,
      error.message,
    );
  }
  if (error instanceof IdentityMappingError) {
    throw new TeamServiceError(
      error.code as TeamErrorCode,
      error.statusCode,
      error.message,
    );
  }
  throw error;
}

function mapPgTeamError(error: unknown): never {
  if (error instanceof TeamServiceError) throw error;
  if (error instanceof ApiRateLimitError) {
    throw new TeamServiceError(
      "RATE_LIMIT_EXCEEDED",
      429,
      error.message,
      error.retryAfterSeconds,
    );
  }
  if (error instanceof RateLimitServiceUnavailableError) {
    throw new TeamServiceError(
      "RATE_LIMIT_SERVICE_UNAVAILABLE",
      503,
      error.message,
    );
  }
  if (
    error instanceof EmailServiceUnavailableError ||
    error instanceof EmailConfigurationError ||
    error instanceof EmailProviderError
  ) {
    throw new TeamServiceError(
      "EMAIL_SERVICE_UNAVAILABLE",
      503,
      "Email delivery service is unavailable. Changes were rolled back.",
    );
  }

  const msg = (error as { message?: string } | null)?.message ?? "";
  if (msg.includes("OWNER_INVITATION_FORBIDDEN")) {
    throw new TeamServiceError(
      "OWNER_INVITATION_FORBIDDEN",
      400,
      "Invitations cannot assign the OWNER role.",
    );
  }
  if (msg.includes("OWNER_PROMOTION_FORBIDDEN")) {
    throw new TeamServiceError(
      "OWNER_PROMOTION_FORBIDDEN",
      400,
      "Promoting members to OWNER is not permitted.",
    );
  }
  if (msg.includes("OWNER_PROTECTED") || msg.includes("LAST_OWNER_PROTECTED")) {
    throw new TeamServiceError(
      "OWNER_PROTECTED",
      403,
      "Existing OWNER memberships are protected and cannot be modified or suspended.",
    );
  }
  if (msg.includes("SELF_MUTATION_FORBIDDEN")) {
    throw new TeamServiceError(
      "SELF_MUTATION_FORBIDDEN",
      403,
      "You cannot change your own membership role or suspend yourself.",
    );
  }
  if (msg.includes("OWNER_REQUIRED") || msg.includes("INSUFFICIENT_PERMISSION")) {
    throw new TeamServiceError(
      "INSUFFICIENT_PERMISSION",
      403,
      "You do not have permission to perform this team management action.",
    );
  }
  if (msg.includes("ALREADY_ORGANIZATION_MEMBER")) {
    throw new TeamServiceError(
      "ALREADY_ORGANIZATION_MEMBER",
      409,
      "This email address already belongs to an active workspace member.",
    );
  }
  if (msg.includes("MEMBER_CURRENTLY_SUSPENDED")) {
    throw new TeamServiceError(
      "MEMBER_CURRENTLY_SUSPENDED",
      409,
      "This user has a suspended membership. Reactivate them from the team list instead.",
    );
  }
  if (msg.includes("DUPLICATE_PENDING_INVITATION")) {
    throw new TeamServiceError(
      "DUPLICATE_PENDING_INVITATION",
      409,
      "An active pending invitation already exists for this email address.",
    );
  }
  if (msg.includes("INVITATION_NOT_FOUND")) {
    throw new TeamServiceError(
      "INVITATION_NOT_FOUND",
      404,
      "Invitation not found in this workspace.",
    );
  }
  if (msg.includes("INVITATION_INVALID")) {
    throw new TeamServiceError(
      "INVITATION_INVALID",
      400,
      "This invitation link is invalid.",
    );
  }
  if (msg.includes("INVITATION_EXPIRED")) {
    throw new TeamServiceError(
      "INVITATION_EXPIRED",
      410,
      "This invitation link has expired. Ask the workspace owner to resend a new invitation.",
    );
  }
  if (msg.includes("INVITATION_REVOKED")) {
    throw new TeamServiceError(
      "INVITATION_REVOKED",
      410,
      "This invitation has been revoked by the workspace owner.",
    );
  }
  if (msg.includes("INVITATION_ALREADY_USED")) {
    throw new TeamServiceError(
      "INVITATION_ALREADY_USED",
      409,
      "This invitation has already been accepted.",
    );
  }
  if (msg.includes("INVITATION_EMAIL_MISMATCH")) {
    throw new TeamServiceError(
      "INVITATION_EMAIL_MISMATCH",
      403,
      "Your signed-in verified email address does not match the invited email address.",
    );
  }
  if (msg.includes("ALREADY_ACTIVE_MEMBER")) {
    throw new TeamServiceError(
      "ALREADY_ACTIVE_MEMBER",
      409,
      "You are already an active member of this workspace.",
    );
  }
  if (msg.includes("MEMBERSHIP_SUSPENDED")) {
    throw new TeamServiceError(
      "MEMBERSHIP_SUSPENDED",
      403,
      "Your membership in this workspace is suspended and cannot be reactivated via invitation.",
    );
  }
  if (msg.includes("TARGET_MEMBER_NOT_FOUND")) {
    throw new TeamServiceError(
      "TARGET_MEMBER_NOT_FOUND",
      404,
      "Team member not found in this workspace.",
    );
  }
  if (msg.includes("DOMAIN_IDENTITY_MISSING")) {
    throw new TeamServiceError(
      "DOMAIN_IDENTITY_REQUIRED",
      403,
      "Complete application profile setup on your account page before continuing.",
    );
  }
  if (msg.includes("EMAIL_NOT_VERIFIED")) {
    throw new TeamServiceError(
      "EMAIL_NOT_VERIFIED",
      403,
      "Verify your email address before continuing.",
    );
  }
  if (
    msg.includes("INVALID_") ||
    msg.includes("ROLE_UNCHANGED") ||
    msg.includes("MEMBER_NOT_ACTIVE") ||
    msg.includes("MEMBER_NOT_SUSPENDED") ||
    msg.includes("INVITATION_NOT_PENDING")
  ) {
    throw new TeamServiceError(
      "INVALID_INPUT",
      400,
      "Unable to apply the requested change to this member or invitation.",
    );
  }

  throw new TeamServiceError(
    "TEAM_SERVICE_ERROR",
    500,
    "Unable to complete this team request right now.",
  );
}

/**
 * Retrieves team members and invitations for an authorized workspace.
 * Enforces `team:read` (`OWNER` and `ADMIN` only).
 */
export async function getOrganizationTeamOverview(
  requestHeaders: Headers,
  organizationId?: string | null,
): Promise<{
  readonly context: AuthorizedWorkspaceContext;
  readonly members: readonly TeamMemberRecord[];
  readonly invitations: readonly OrganizationInvitationRecord[];
  readonly capabilities: {
    readonly canInvite: boolean;
    readonly canManageInvitations: boolean;
    readonly canManageMembers: boolean;
  };
}> {
  let context: AuthorizedWorkspaceContext;
  try {
    context = await requireOrganizationPermission(requestHeaders, "team:read", {
      organizationId,
    });
  } catch (err) {
    mapOrgServiceError(err);
  }

  const pool = getAppDbPool();
  try {
    const [membersRes, invRes] = await Promise.all([
      pool.query<{
        membership_id: string;
        user_id: string;
        full_name: string;
        email: string;
        role: string;
        status: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT membership_id, user_id, full_name, email, role, status, created_at, updated_at
           FROM public.list_organization_team_members($1, $2::uuid)`,
        [context.session.authUserId, context.organization.id],
      ),
      pool.query<{
        invitation_id: string;
        invited_email: string;
        role: string;
        status: string;
        invited_by_name: string;
        expires_at: Date | string;
        accepted_at: Date | string | null;
        revoked_at: Date | string | null;
        created_at: Date | string;
      }>(
        `SELECT invitation_id, invited_email, role, status, invited_by_name,
                expires_at, accepted_at, revoked_at, created_at
           FROM public.list_organization_invitations($1, $2::uuid)`,
        [context.session.authUserId, context.organization.id],
      ),
    ]);

    const members: TeamMemberRecord[] = [];
    for (const row of membersRes.rows) {
      if (!isOrganizationRole(row.role) || !isMembershipStatus(row.status)) {
        continue;
      }
      members.push({
        membershipId: row.membership_id,
        userId: row.user_id,
        fullName: row.full_name,
        email: row.email,
        role: row.role,
        status: row.status,
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
        isCurrentUser: row.user_id === context.identity.domainUserId,
      });
    }

    const invitations: OrganizationInvitationRecord[] = [];
    for (const row of invRes.rows) {
      if (!isAssignableNonOwnerRole(row.role)) continue;
      const status =
        row.status === "PENDING" ||
        row.status === "ACCEPTED" ||
        row.status === "REVOKED" ||
        row.status === "EXPIRED"
          ? row.status
          : "EXPIRED";
      invitations.push({
        id: row.invitation_id,
        invitedEmail: row.invited_email,
        role: row.role,
        status,
        invitedByName: row.invited_by_name,
        expiresAt: toIso(row.expires_at),
        acceptedAt: row.accepted_at ? toIso(row.accepted_at) : null,
        revokedAt: row.revoked_at ? toIso(row.revoked_at) : null,
        createdAt: toIso(row.created_at),
      });
    }

    return {
      context,
      members,
      invitations,
      capabilities: {
        canInvite: roleHasPermission(context.membership.role, "team:invite"),
        canManageInvitations: roleHasPermission(
          context.membership.role,
          "team:manage_invitations",
        ),
        canManageMembers: roleHasPermission(
          context.membership.role,
          "team:manage_members",
        ),
      },
    };
  } catch (err) {
    mapPgTeamError(err);
  }
}

/**
 * Creates a non-owner member invitation (OWNER only) and dispatches the
 * invitation email inside the transaction boundary (rolls back if email
 * delivery is unconfigured or fails — never fakes delivery).
 */
export async function inviteOrganizationMember(
  requestHeaders: Headers,
  input: {
    readonly organizationId?: string | null;
    readonly email: unknown;
    readonly role: unknown;
  },
): Promise<{
  readonly invitationId: string;
  readonly invitedEmail: string;
  readonly role: NonOwnerOrganizationRole;
  readonly expiresAt: string;
}> {
  let context: AuthorizedWorkspaceContext;
  try {
    context = await requireOrganizationPermission(
      requestHeaders,
      "team:invite",
      { organizationId: input.organizationId },
    );
  } catch (err) {
    mapOrgServiceError(err);
  }

  const emailCheck = validateEmailAddress(
    typeof input.email === "string" ? input.email : "",
  );
  if (!emailCheck.ok || !emailCheck.normalized) {
    throw new TeamServiceError(
      "INVALID_INPUT",
      400,
      emailCheck.error ?? "Enter a valid email address.",
    );
  }

  const rawRole =
    typeof input.role === "string" ? input.role.trim().toUpperCase() : "";
  if (rawRole === "OWNER") {
    throw new TeamServiceError(
      "OWNER_INVITATION_FORBIDDEN",
      400,
      "Invitations cannot assign the OWNER role.",
    );
  }
  if (!isAssignableNonOwnerRole(rawRole)) {
    throw new TeamServiceError(
      "INVALID_INPUT",
      400,
      "Select a valid non-owner role (ADMIN, FINANCE, OPERATIONS, or VIEWER).",
    );
  }

  try {
    await enforceRateLimitPolicy({
      policyId: "team:invitation-create",
      key: buildAuthenticatedRateLimitKey({
        organizationId: context.organization.id,
        actorUserId: context.identity.domainUserId,
      }),
    });
  } catch (err) {
    mapPgTeamError(err);
  }

  assertEmailTransportConfigured();

  const rawToken = generateRawInvitationToken();
  const tokenHash = hashInvitationToken(rawToken);
  const expiresAt = new Date(
    Date.now() + DEFAULT_INVITATION_EXPIRES_IN_SECONDS * 1000,
  );
  const requestId = randomUUID();
  const invitationUrl = buildSafeInvitationFragmentUrl(rawToken);

  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const res = await client.query<{
      invitation_id: string;
      organization_name: string;
      invited_email: string;
      role: string;
      expires_at: Date | string;
    }>(
      `SELECT invitation_id, organization_name, invited_email, role, expires_at
         FROM public.create_organization_invitation($1, $2::uuid, $3, $4, $5, $6::timestamptz, $7)`,
      [
        context.session.authUserId,
        context.organization.id,
        emailCheck.normalized,
        rawRole,
        tokenHash,
        expiresAt.toISOString(),
        requestId,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new TeamServiceError(
        "TEAM_SERVICE_ERROR",
        500,
        "Unable to create invitation.",
      );
    }

    const emailService = createEmailDeliveryService();
    await emailService.sendOrganizationInvitationEmail({
      recipientEmail: row.invited_email,
      inviterName: context.identity.fullName,
      organizationName: row.organization_name,
      roleLabel: ROLE_LABELS[rawRole],
      invitationUrl,
      expiresInSeconds: DEFAULT_INVITATION_EXPIRES_IN_SECONDS,
      operationKey: `invite-create:${row.invitation_id}:${tokenHash.slice(0, 16)}`,
    });

    await client.query("COMMIT");

    return {
      invitationId: row.invitation_id,
      invitedEmail: row.invited_email,
      role: rawRole,
      expiresAt: toIso(row.expires_at),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    mapPgTeamError(err);
  } finally {
    client.release();
  }
}

/**
 * Resends a pending invitation (OWNER only), rotating the stored token hash so
 * the previous invitation token is immediately invalidated.
 */
export async function resendOrganizationInvitation(
  requestHeaders: Headers,
  input: {
    readonly organizationId?: string | null;
    readonly invitationId: unknown;
  },
): Promise<{
  readonly invitationId: string;
  readonly invitedEmail: string;
  readonly expiresAt: string;
}> {
  let context: AuthorizedWorkspaceContext;
  try {
    context = await requireOrganizationPermission(
      requestHeaders,
      "team:manage_invitations",
      { organizationId: input.organizationId },
    );
  } catch (err) {
    mapOrgServiceError(err);
  }

  const invitationId =
    typeof input.invitationId === "string" ? input.invitationId.trim() : "";
  if (!isValidUuid(invitationId)) {
    throw new TeamServiceError(
      "INVALID_INPUT",
      400,
      "Invalid invitation identifier.",
    );
  }

  try {
    await enforceRateLimitPolicy({
      policyId: "team:invitation-resend",
      key: buildAuthenticatedRateLimitKey({
        organizationId: context.organization.id,
        actorUserId: context.identity.domainUserId,
        resourceId: invitationId,
      }),
    });
  } catch (err) {
    mapPgTeamError(err);
  }

  assertEmailTransportConfigured();

  const rawToken = generateRawInvitationToken();
  const tokenHash = hashInvitationToken(rawToken);
  const newExpiresAt = new Date(
    Date.now() + DEFAULT_INVITATION_EXPIRES_IN_SECONDS * 1000,
  );
  const requestId = randomUUID();
  const invitationUrl = buildSafeInvitationFragmentUrl(rawToken);

  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const res = await client.query<{
      invitation_id: string;
      organization_name: string;
      invited_email: string;
      role: string;
      expires_at: Date | string;
    }>(
      `SELECT invitation_id, organization_name, invited_email, role, expires_at
         FROM public.resend_organization_invitation($1, $2::uuid, $3::uuid, $4, $5::timestamptz, $6)`,
      [
        context.session.authUserId,
        context.organization.id,
        invitationId,
        tokenHash,
        newExpiresAt.toISOString(),
        requestId,
      ],
    );

    const row = res.rows[0];
    if (!row || !isAssignableNonOwnerRole(row.role)) {
      throw new TeamServiceError(
        "INVITATION_NOT_FOUND",
        404,
        "Invitation not found in this workspace.",
      );
    }

    const emailService = createEmailDeliveryService();
    await emailService.sendOrganizationInvitationEmail({
      recipientEmail: row.invited_email,
      inviterName: context.identity.fullName,
      organizationName: row.organization_name,
      roleLabel: ROLE_LABELS[row.role],
      invitationUrl,
      expiresInSeconds: DEFAULT_INVITATION_EXPIRES_IN_SECONDS,
      operationKey: `invite-resend:${row.invitation_id}:${tokenHash.slice(0, 16)}`,
    });

    await client.query("COMMIT");

    return {
      invitationId: row.invitation_id,
      invitedEmail: row.invited_email,
      expiresAt: toIso(row.expires_at),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    mapPgTeamError(err);
  } finally {
    client.release();
  }
}

/**
 * Revokes a pending invitation (OWNER only) atomically with an audit event.
 */
export async function revokeOrganizationInvitation(
  requestHeaders: Headers,
  input: {
    readonly organizationId?: string | null;
    readonly invitationId: unknown;
  },
): Promise<{ readonly invitationId: string; readonly revokedAt: string }> {
  let context: AuthorizedWorkspaceContext;
  try {
    context = await requireOrganizationPermission(
      requestHeaders,
      "team:manage_invitations",
      { organizationId: input.organizationId },
    );
  } catch (err) {
    mapOrgServiceError(err);
  }

  const invitationId =
    typeof input.invitationId === "string" ? input.invitationId.trim() : "";
  if (!isValidUuid(invitationId)) {
    throw new TeamServiceError(
      "INVALID_INPUT",
      400,
      "Invalid invitation identifier.",
    );
  }

  const requestId = randomUUID();
  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const res = await client.query<{
      invitation_id: string;
      revoked_at: Date | string;
    }>(
      `SELECT invitation_id, revoked_at
         FROM public.revoke_organization_invitation($1, $2::uuid, $3::uuid, $4)`,
      [
        context.session.authUserId,
        context.organization.id,
        invitationId,
        requestId,
      ],
    );
    await client.query("COMMIT");

    const row = res.rows[0];
    if (!row) {
      throw new TeamServiceError(
        "INVITATION_NOT_FOUND",
        404,
        "Invitation not found in this workspace.",
      );
    }

    return {
      invitationId: row.invitation_id,
      revokedAt: toIso(row.revoked_at),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    mapPgTeamError(err);
  } finally {
    client.release();
  }
}

/**
 * Read-only invitation metadata preview (never consumes token, never exposes
 * invited email or token hash).
 */
export async function previewInvitationByRawToken(
  rawToken: unknown,
): Promise<InvitationPreview | null> {
  const trimmed = typeof rawToken === "string" ? rawToken.trim() : "";
  if (trimmed.length < 16 || trimmed.length > 256) {
    return null;
  }

  const tokenHash = hashInvitationToken(trimmed);
  const pool = getAppDbPool();
  const res = await pool.query<{
    organization_name: string;
    role: string;
    status: string;
    is_expired: boolean;
    expires_at: Date | string;
    organization_is_active: boolean;
  }>(
    `SELECT organization_name, role, status, is_expired, expires_at, organization_is_active
       FROM public.preview_invitation_by_token_hash($1)`,
    [tokenHash],
  );

  const row = res.rows[0];
  if (!row || !isAssignableNonOwnerRole(row.role)) {
    return null;
  }

  const status =
    row.status === "PENDING" ||
    row.status === "ACCEPTED" ||
    row.status === "REVOKED" ||
    row.status === "EXPIRED"
      ? row.status
      : "EXPIRED";

  return {
    organizationName: row.organization_name,
    role: row.role,
    status,
    isExpired: Boolean(row.is_expired),
    expiresAt: toIso(row.expires_at),
    organizationIsActive: Boolean(row.organization_is_active),
  };
}

/**
 * Atomically accepts a single-use invitation for the signed-in, email-verified,
 * mapped domain user (without requiring the user to create their own workspace first).
 */
export async function acceptOrganizationInvitationByRawToken(
  requestHeaders: Headers,
  rawToken: unknown,
): Promise<{
  readonly organizationId: string;
  readonly organizationName: string;
  readonly membershipId: string;
  readonly role: NonOwnerOrganizationRole;
}> {
  let resolved: Awaited<ReturnType<typeof getAuthenticatedDomainIdentity>>;
  try {
    resolved = await getAuthenticatedDomainIdentity(requestHeaders);
  } catch (err) {
    mapOrgServiceError(err);
  }

  if (!resolved.identity) {
    throw new TeamServiceError(
      "DOMAIN_IDENTITY_REQUIRED",
      403,
      "Complete application profile setup on your account page before accepting this invitation.",
    );
  }

  const trimmed = typeof rawToken === "string" ? rawToken.trim() : "";
  if (trimmed.length < 16 || trimmed.length > 256) {
    throw new TeamServiceError(
      "INVITATION_INVALID",
      400,
      "Invalid invitation token.",
    );
  }

  try {
    await enforceRateLimitPolicy({
      policyId: "team:invitation-accept",
      key: buildUserRateLimitKey(resolved.identity.domainUserId),
    });
  } catch (err) {
    mapPgTeamError(err);
  }

  const tokenHash = hashInvitationToken(trimmed);
  const requestId = randomUUID();
  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const res = await client.query<{
      organization_id: string;
      organization_name: string;
      membership_id: string;
      role: string;
    }>(
      `SELECT organization_id, organization_name, membership_id, role
         FROM public.accept_organization_invitation($1, $2, $3)`,
      [resolved.session.authUserId, tokenHash, requestId],
    );
    await client.query("COMMIT");

    const row = res.rows[0];
    if (!row || !isAssignableNonOwnerRole(row.role)) {
      throw new TeamServiceError(
        "TEAM_SERVICE_ERROR",
        500,
        "Unable to accept invitation right now.",
      );
    }

    return {
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      membershipId: row.membership_id,
      role: row.role,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    mapPgTeamError(err);
  } finally {
    client.release();
  }
}

/**
 * Performs OWNER-only non-owner member mutations (`CHANGE_ROLE`, `SUSPEND`, `REACTIVATE`)
 * inside a serialized per-organization transaction with atomic audit logging.
 */
export async function manageOrganizationMember(
  requestHeaders: Headers,
  input: {
    readonly organizationId?: string | null;
    readonly membershipId: unknown;
    readonly action: unknown;
    readonly newRole?: unknown;
  },
): Promise<{
  readonly membershipId: string;
  readonly role: OrganizationRole;
  readonly status: MembershipStatus;
}> {
  let context: AuthorizedWorkspaceContext;
  try {
    context = await requireOrganizationPermission(
      requestHeaders,
      "team:manage_members",
      { organizationId: input.organizationId },
    );
  } catch (err) {
    mapOrgServiceError(err);
  }

  const membershipId =
    typeof input.membershipId === "string" ? input.membershipId.trim() : "";
  if (!isValidUuid(membershipId)) {
    throw new TeamServiceError(
      "INVALID_INPUT",
      400,
      "Invalid member identifier.",
    );
  }

  const action =
    typeof input.action === "string" ? input.action.trim().toUpperCase() : "";
  if (action !== "CHANGE_ROLE" && action !== "SUSPEND" && action !== "REACTIVATE") {
    throw new TeamServiceError(
      "INVALID_INPUT",
      400,
      "Unsupported member management action.",
    );
  }

  let newRole: string | null = null;
  if (action === "CHANGE_ROLE") {
    const candidate =
      typeof input.newRole === "string" ? input.newRole.trim().toUpperCase() : "";
    if (candidate === "OWNER") {
      throw new TeamServiceError(
        "OWNER_PROMOTION_FORBIDDEN",
        400,
        "Promoting members to OWNER is not permitted.",
      );
    }
    if (!isAssignableNonOwnerRole(candidate)) {
      throw new TeamServiceError(
        "INVALID_INPUT",
        400,
        "Select a valid non-owner role (ADMIN, FINANCE, OPERATIONS, or VIEWER).",
      );
    }
    newRole = candidate;
  }

  const requestId = randomUUID();
  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const res = await client.query<{
      membership_id: string;
      role: string;
      status: string;
    }>(
      `SELECT membership_id, role, status
         FROM public.manage_organization_member($1, $2::uuid, $3::uuid, $4, $5, $6)`,
      [
        context.session.authUserId,
        context.organization.id,
        membershipId,
        action,
        newRole,
        requestId,
      ],
    );
    await client.query("COMMIT");

    const row = res.rows[0];
    if (!row || !isOrganizationRole(row.role) || !isMembershipStatus(row.status)) {
      throw new TeamServiceError(
        "TEAM_SERVICE_ERROR",
        500,
        "Unable to update team member right now.",
      );
    }

    return {
      membershipId: row.membership_id,
      role: row.role,
      status: row.status,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    mapPgTeamError(err);
  } finally {
    client.release();
  }
}
