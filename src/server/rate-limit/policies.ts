export type RateLimitPolicyId =
  | "auth:sign-in"
  | "auth:sign-up"
  | "auth:verify-resend"
  | "auth:password-reset-request"
  | "auth:password-reset-confirm"
  | "team:invitation-create"
  | "team:invitation-resend"
  | "team:invitation-accept"
  | "imports:preview"
  | "imports:commit"
  | "financial:allocation-write"
  | "financial:settlement-write"
  | "financial:receipt-write"
  | "orders:write"
  | "shipments:write"
  | "reconciliation:write"
  | "discrepancies:write"
  | "reports:read"
  | "reports:export"
  | "api:read-default";

export interface RateLimitPolicyDefinition {
  readonly id: RateLimitPolicyId;
  readonly limit: number;
  readonly windowMs: number;
  readonly scope: "unauthenticated_edge" | "authenticated_user" | "authenticated_org_user";
  readonly rationale: string;
}

/**
 * Centralized endpoint-specific rate-limit policies for ClearCOD.
 *
 * All limits are documented in docs/DISTRIBUTED_RATE_LIMITING_ARCHITECTURE.md.
 * Better Auth's PostgreSQL-backed rate limiter remains active on /api/auth/*
 * as a complementary defense-in-depth layer.
 */
export const RATE_LIMIT_POLICIES: Readonly<
  Record<RateLimitPolicyId, RateLimitPolicyDefinition>
> = {
  "auth:sign-in": {
    id: "auth:sign-in",
    limit: 20,
    windowMs: 60_000,
    scope: "unauthenticated_edge",
    rationale:
      "Mitigates credential stuffing across instances while allowing legitimate team logins; complemented by Better Auth DB limiter (10/60s).",
  },
  "auth:sign-up": {
    id: "auth:sign-up",
    limit: 15,
    windowMs: 60_000,
    scope: "unauthenticated_edge",
    rationale:
      "Prevents automated registration floods and verification email quota abuse.",
  },
  "auth:verify-resend": {
    id: "auth:verify-resend",
    limit: 10,
    windowMs: 60_000,
    scope: "unauthenticated_edge",
    rationale:
      "Caps verification email resend bursts at the distributed layer; complemented by Better Auth DB limiter (3/60s).",
  },
  "auth:password-reset-request": {
    id: "auth:password-reset-request",
    limit: 10,
    windowMs: 60_000,
    scope: "unauthenticated_edge",
    rationale:
      "Prevents password recovery email flooding across instances; complemented by Better Auth DB limiter (5/60s).",
  },
  "auth:password-reset-confirm": {
    id: "auth:password-reset-confirm",
    limit: 15,
    windowMs: 60_000,
    scope: "unauthenticated_edge",
    rationale:
      "Prevents token guessing against password reset confirmation; complemented by Better Auth DB limiter (10/60s).",
  },
  "team:invitation-create": {
    id: "team:invitation-create",
    limit: 15,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Prevents workspace owners from triggering outbound invitation email floods.",
  },
  "team:invitation-resend": {
    id: "team:invitation-resend",
    limit: 10,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Limits invitation token rotation and resend email volume per workspace actor.",
  },
  "team:invitation-accept": {
    id: "team:invitation-accept",
    limit: 15,
    windowMs: 60_000,
    scope: "authenticated_user",
    rationale:
      "Protects invitation token acceptance endpoint from brute-force probing.",
  },
  "imports:preview": {
    id: "imports:preview",
    limit: 20,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Protects server CPU and memory during CSV parsing and validation.",
  },
  "imports:commit": {
    id: "imports:commit",
    limit: 15,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Bounds atomic multi-row CSV import commit transactions per workspace actor.",
  },
  "financial:allocation-write": {
    id: "financial:allocation-write",
    limit: 40,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Limits concurrent receipt-to-settlement allocation lock contention per workspace actor.",
  },
  "financial:settlement-write": {
    id: "financial:settlement-write",
    limit: 20,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Bounds settlement batch creation transactions per workspace actor.",
  },
  "financial:receipt-write": {
    id: "financial:receipt-write",
    limit: 30,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Bounds merchant receipt recording writes per workspace actor.",
  },
  "orders:write": {
    id: "orders:write",
    limit: 60,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Supports batch merchant order entry while preventing write saturation.",
  },
  "shipments:write": {
    id: "shipments:write",
    limit: 60,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Supports courier and shipment lifecycle updates while capping burst abuse.",
  },
  "reconciliation:write": {
    id: "reconciliation:write",
    limit: 20,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Protects database from repeated heavy reconciliation snapshot computations.",
  },
  "discrepancies:write": {
    id: "discrepancies:write",
    limit: 40,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Limits rapid discrepancy review state transitions per workspace actor.",
  },
  "reports:read": {
    id: "reports:read",
    limit: 60,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Protects PostgreSQL analytical aggregation queries from rapid polling.",
  },
  "reports:export": {
    id: "reports:export",
    limit: 15,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "Tightly limits CSV report exports to prevent bulk data scraping and DB load.",
  },
  "api:read-default": {
    id: "api:read-default",
    limit: 120,
    windowMs: 60_000,
    scope: "authenticated_org_user",
    rationale:
      "General authenticated read limit across operational list and detail views.",
  },
};
