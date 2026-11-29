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
 * Currently enforced Step 06D workspace & team permissions.
 */
export type EnforcedPermission =
  | "workspace:read"
  | "team:read"
  | "team:invite"
  | "team:manage_invitations"
  | "team:manage_members";

/**
 * Reserved operational and financial permissions documented for upcoming
 * milestones. No financial database write privileges exist in Step 06D.
 */
export type FutureReservedPermission =
  | "orders:read"
  | "orders:write"
  | "shipments:read"
  | "shipments:write"
  | "settlements:read"
  | "settlements:write"
  | "receipts:read"
  | "receipts:write"
  | "reports:financial:read";

export type Permission = EnforcedPermission | FutureReservedPermission;

export const ENFORCED_PERMISSIONS: readonly EnforcedPermission[] = [
  "workspace:read",
  "team:read",
  "team:invite",
  "team:manage_invitations",
  "team:manage_members",
] as const;

export const FUTURE_RESERVED_PERMISSIONS: readonly FutureReservedPermission[] = [
  "orders:read",
  "orders:write",
  "shipments:read",
  "shipments:write",
  "settlements:read",
  "settlements:write",
  "receipts:read",
  "receipts:write",
  "reports:financial:read",
] as const;

/**
 * Explicit deny-by-default allowlist matrix per organization role.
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
    "Full workspace control including team invitations, member roles, and member suspension.",
  ADMIN:
    "Can view team members and invitations; operational and financial permissions reserved for upcoming modules.",
  FINANCE:
    "Reserved for settlement imports, bank receipts, reconciliation, and financial reports.",
  OPERATIONS:
    "Reserved for order and courier shipment operations (no financial mutations or financial reports).",
  VIEWER:
    "Read-only access to permitted business information and future financial reports.",
};
