import type { OrganizationRole } from "../organizations/validation.ts";

export const ACTIVE_ORG_COOKIE_NAME = "clearcod_active_org_id";

export const NON_OWNER_ASSIGNABLE_ROLES = [
  "ADMIN",
  "FINANCE",
  "OPERATIONS",
  "VIEWER",
] as const;

export type NonOwnerOrganizationRole =
  (typeof NON_OWNER_ASSIGNABLE_ROLES)[number];

/**
 * Currently enforced workspace, team, business read, receipt allocation,
 * and orders write permissions (active as of Step 07C).
 */
export type EnforcedPermission =
  | "workspace:read"
  | "team:read"
  | "team:invite"
  | "team:manage_invitations"
  | "team:manage_members"
  | "orders:read"
  | "orders:write"
  | "shipments:read"
  | "settlements:read"
  | "receipts:read"
  | "reports:financial:read"
  | "receipts:allocate";

/**
 * Reserved operational and financial write permissions kept inactive until
 * their dedicated creation/import milestones (Step 07D+).
 */
export type FutureReservedPermission =
  | "shipments:write"
  | "settlements:write"
  | "receipts:write";

export type Permission = EnforcedPermission | FutureReservedPermission;

export const ENFORCED_PERMISSIONS: readonly EnforcedPermission[] = [
  "workspace:read",
  "team:read",
  "team:invite",
  "team:manage_invitations",
  "team:manage_members",
  "orders:read",
  "orders:write",
  "shipments:read",
  "settlements:read",
  "receipts:read",
  "reports:financial:read",
  "receipts:allocate",
] as const;

export const FUTURE_RESERVED_PERMISSIONS: readonly FutureReservedPermission[] = [
  "shipments:write",
  "settlements:write",
  "receipts:write",
] as const;

/**
 * Explicit deny-by-default allowlist matrix per organization role.
 *
 * Step 07B Policy:
 * - OWNER / ADMIN / FINANCE: authorized business reads + receipt allocation
 * - OPERATIONS: orders & shipments read only; NO settlements, receipts,
 *   financial reports, or receipt allocations
 * - VIEWER: authorized read-only access including financial reports; NO mutations
 */
export const ROLE_PERMISSION_ALLOWLIST: Readonly<
  Record<OrganizationRole, readonly Permission[]>
> = {
  OWNER: [
    "workspace:read",
    "team:read",
    "team:invite",
    "team:manage_invitations",
    "team:manage_members",
    "orders:read",
    "orders:write",
    "shipments:read",
    "shipments:write",
    "settlements:read",
    "settlements:write",
    "receipts:read",
    "receipts:write",
    "receipts:allocate",
    "reports:financial:read",
  ],
  ADMIN: [
    "workspace:read",
    "team:read",
    "orders:read",
    "orders:write",
    "shipments:read",
    "shipments:write",
    "settlements:read",
    "settlements:write",
    "receipts:read",
    "receipts:write",
    "receipts:allocate",
    "reports:financial:read",
  ],
  FINANCE: [
    "workspace:read",
    "orders:read",
    "shipments:read",
    "settlements:read",
    "settlements:write",
    "receipts:read",
    "receipts:write",
    "receipts:allocate",
    "reports:financial:read",
  ],
  OPERATIONS: [
    "workspace:read",
    "orders:read",
    "orders:write",
    "shipments:read",
    "shipments:write",
  ],
  VIEWER: [
    "workspace:read",
    "orders:read",
    "shipments:read",
    "settlements:read",
    "receipts:read",
    "reports:financial:read",
  ],
};

const ROLE_PERMISSION_SETS: Readonly<
  Record<OrganizationRole, ReadonlySet<Permission>>
> = {
  OWNER: new Set(ROLE_PERMISSION_ALLOWLIST.OWNER),
  ADMIN: new Set(ROLE_PERMISSION_ALLOWLIST.ADMIN),
  FINANCE: new Set(ROLE_PERMISSION_ALLOWLIST.FINANCE),
  OPERATIONS: new Set(ROLE_PERMISSION_ALLOWLIST.OPERATIONS),
  VIEWER: new Set(ROLE_PERMISSION_ALLOWLIST.VIEWER),
};

export function roleHasPermission(
  role: OrganizationRole | null | undefined,
  permission: Permission,
): boolean {
  if (!role) return false;
  const allowed = ROLE_PERMISSION_SETS[role];
  return allowed ? allowed.has(permission) : false;
}

export function isAssignableNonOwnerRole(
  value: string,
): value is NonOwnerOrganizationRole {
  return (NON_OWNER_ASSIGNABLE_ROLES as readonly string[]).includes(value);
}

export const ROLE_DESCRIPTIONS: Record<OrganizationRole, string> = {
  OWNER:
    "Full workspace control including team management, financial reads, and receipt allocations.",
  ADMIN:
    "Can view team members, read operational and financial records, and allocate receipts.",
  FINANCE:
    "Can read business and financial reconciliation data and allocate recorded receipts to settlements.",
  OPERATIONS:
    "Can read orders and courier shipments; no access to settlements, receipts, allocations, or financial summaries.",
  VIEWER:
    "Read-only access to permitted business records and financial summaries; cannot perform mutations.",
};
