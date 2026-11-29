import "server-only";

import { getAuth } from "@/server/auth/auth";
import { getAppDbPool } from "@/server/db/app-db";

/**
 * Server-Side Authenticated User Identity Mapping Service
 *
 * Security Boundary Note:
 * - The PostgreSQL SECURITY DEFINER functions `public.get_authenticated_user_identity(text)`
 *   and `public.ensure_authenticated_user_identity(text)` trust their authorized server
 *   caller (`clearcod_app`) and are NOT independently an authentication mechanism.
 * - Therefore, EVERY method in this service MUST first validate a live Better Auth
 *   session on the server (`cookieCache: { enabled: false }`), reject missing, expired,
 *   revoked, or unverified sessions, and derive `authUserId` exclusively from that
 *   server-verified session — NEVER from client-supplied request parameters or bodies.
 */

export type IdentityErrorCode =
  | "UNAUTHENTICATED"
  | "EMAIL_NOT_VERIFIED"
  | "EMAIL_CONFLICT_UNMAPPED_DOMAIN_USER"
  | "IDENTITY_SERVICE_ERROR";

export class IdentityMappingError extends Error {
  readonly code: IdentityErrorCode;
  readonly statusCode: number;

  constructor(code: IdentityErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "IdentityMappingError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface VerifiedAuthSession {
  readonly authUserId: string;
  readonly email: string;
  readonly name: string;
  readonly emailVerified: true;
  readonly userCreatedAt: Date | string;
  readonly sessionExpiresAt: Date | string;
}

export interface DomainUserIdentity {
  readonly domainUserId: string;
  readonly email: string;
  readonly fullName: string;
  readonly isActive: boolean;
  readonly createdAt: string;
}

interface GetIdentityRow {
  readonly domain_user_id: string;
  readonly domain_email: string;
  readonly domain_full_name: string;
  readonly domain_is_active: boolean;
  readonly domain_created_at: Date | string;
}

interface EnsureIdentityRow extends GetIdentityRow {
  readonly was_created: boolean;
}

function toIsoString(value: Date | string): string {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function mapRowToIdentity(row: GetIdentityRow): DomainUserIdentity {
  return {
    domainUserId: row.domain_user_id,
    email: row.domain_email,
    fullName: row.domain_full_name,
    isActive: row.domain_is_active,
    createdAt: toIsoString(row.domain_created_at),
  };
}

/**
 * Validates a live Better Auth session directly against `auth."session"` and
 * enforces mandatory verified-email status.
 */
export async function resolveVerifiedAuthSession(
  requestHeaders: Headers,
): Promise<VerifiedAuthSession> {
  const sessionResult = await getAuth().api.getSession({
    headers: requestHeaders,
  });

  if (!sessionResult?.session || !sessionResult.user) {
    throw new IdentityMappingError(
      "UNAUTHENTICATED",
      401,
      "Authentication is required.",
    );
  }

  if (sessionResult.user.emailVerified !== true) {
    throw new IdentityMappingError(
      "EMAIL_NOT_VERIFIED",
      403,
      "Verify your email address before setting up your ClearCOD profile.",
    );
  }

  return {
    authUserId: sessionResult.user.id,
    email: sessionResult.user.email,
    name: sessionResult.user.name,
    emailVerified: true,
    userCreatedAt: sessionResult.user.createdAt,
    sessionExpiresAt: sessionResult.session.expiresAt,
  };
}

/**
 * Read-only lookup of the verified user's mapped domain identity in `public.users`.
 * Safe for GET renders and page loads — NEVER creates database records.
 */
export async function getAuthenticatedDomainIdentity(
  requestHeaders: Headers,
): Promise<{
  readonly session: VerifiedAuthSession;
  readonly identity: DomainUserIdentity | null;
}> {
  const session = await resolveVerifiedAuthSession(requestHeaders);
  const pool = getAppDbPool();

  try {
    const result = await pool.query<GetIdentityRow>(
      `SELECT domain_user_id, domain_email, domain_full_name, domain_is_active, domain_created_at
         FROM public.get_authenticated_user_identity($1)`,
      [session.authUserId],
    );

    const row = result.rows[0];
    return {
      session,
      identity: row ? mapRowToIdentity(row) : null,
    };
  } catch {
    throw new IdentityMappingError(
      "IDENTITY_SERVICE_ERROR",
      500,
      "Unable to check application profile status right now.",
    );
  }
}

/**
 * Idempotently retrieves or creates the verified user's domain identity in
 * `public.users` strictly keyed by the server-verified `authUserId`.
 *
 * - Concurrency-safe via PostgreSQL unique constraint & atomic DB function.
 * - Never auto-links by email; fails closed (409) if an unmapped legacy domain
 *   record holds the same email address.
 * - Never creates organizations, memberships, or financial records.
 */
export async function ensureAuthenticatedDomainIdentity(
  requestHeaders: Headers,
): Promise<{
  readonly session: VerifiedAuthSession;
  readonly identity: DomainUserIdentity;
  readonly created: boolean;
}> {
  const session = await resolveVerifiedAuthSession(requestHeaders);
  const pool = getAppDbPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await client.query<EnsureIdentityRow>(
      `SELECT domain_user_id, domain_email, domain_full_name, domain_is_active, domain_created_at, was_created
         FROM public.ensure_authenticated_user_identity($1)`,
      [session.authUserId],
    );
    await client.query("COMMIT");

    const row = result.rows[0];
    if (!row) {
      throw new IdentityMappingError(
        "IDENTITY_SERVICE_ERROR",
        500,
        "Unable to complete application profile setup right now.",
      );
    }

    return {
      session,
      identity: mapRowToIdentity(row),
      created: Boolean(row.was_created),
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});

    if (error instanceof IdentityMappingError) {
      throw error;
    }

    const pgCode = (error as { code?: string } | null)?.code;
    if (pgCode === "23505") {
      throw new IdentityMappingError(
        "EMAIL_CONFLICT_UNMAPPED_DOMAIN_USER",
        409,
        "We could not complete profile setup because an existing unmapped account record uses this email address. Please contact ClearCOD support.",
      );
    }
    if (pgCode === "42501") {
      throw new IdentityMappingError(
        "EMAIL_NOT_VERIFIED",
        403,
        "Verify your email address before setting up your ClearCOD profile.",
      );
    }
    if (pgCode === "P0002") {
      throw new IdentityMappingError(
        "UNAUTHENTICATED",
        401,
        "Authentication session is no longer valid.",
      );
    }

    throw new IdentityMappingError(
      "IDENTITY_SERVICE_ERROR",
      500,
      "Unable to complete application profile setup right now. Please try again.",
    );
  } finally {
    client.release();
  }
}
