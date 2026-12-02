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
 * orders write, courier management, and shipments write permissions (Step 07D).
 */
export type EnforcedPermission =
  | "workspace:read"
  | "team:read"
  | "team:invite"
  | "team:manage_invitations"
  | "team:manage_members"
  | "couriers:read"
  | "couriers:write"
  | "orders:read"
  | "orders:write"
  | "shipments:read"
  | "shipments:write"
  | "settlements:read"
  | "settlements:write"
  | "receipts:read"
  | "receipts:write"
  | "reports:financial:read"
  | "reports:operational:read"
  | "reports:export"
  | "receipts:allocate"
  | "imports:preview"
  | "imports:commit"
  | "imports:history:read"
  | "reconciliation:read"
  | "reconciliation:write"
  | "discrepancies:read"
  | "discrepancies:review";

/**
 * Reserved financial write permissions kept inactive until future milestones.
 */
export type FutureReservedPermission = never;

export type Permission = EnforcedPermission;

export const ENFORCED_PERMISSIONS: readonly EnforcedPermission[] = [
  "workspace:read",
  "team:read",
  "team:invite",
  "team:manage_invitations",
  "team:manage_members",
  "couriers:read",
  "couriers:write",
  "orders:read",
  "orders:write",
  "shipments:read",
  "shipments:write",
  "settlements:read",
  "settlements:write",
  "receipts:read",
  "receipts:write",
  "reports:financial:read",
  "reports:operational:read",
  "reports:export",
  "receipts:allocate",
  "imports:preview",
  "imports:commit",
  "imports:history:read",
  "reconciliation:read",
  "reconciliation:write",
  "discrepancies:read",
  "discrepancies:review",
] as const;

export const FUTURE_RESERVED_PERMISSIONS: readonly FutureReservedPermission[] =
  [] as const;

/**
 * Explicit deny-by-default allowlist matrix per organization role.
 *
 * Step 07D Policy:
 * - OWNER: full workspace, team, courier, order, shipment, and receipt allocation control
 * - ADMIN: team read, courier management, order/shipment management, financial reads & receipt allocation
 * - FINANCE: read orders/shipments/couriers/settlements/receipts/reports + receipt allocation (read-only on orders/shipments/couriers)
 * - OPERATIONS: orders & shipments read/write + courier read only; NO courier writes, settlements, receipts, financial reports, or receipt allocations
 * - VIEWER: authorized read-only access including financial reports & couriers; NO mutations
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
    "couriers:read",
    "couriers:write",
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
    "reports:operational:read",
    "reports:export",
    "imports:preview",
    "imports:commit",
    "imports:history:read",
    "reconciliation:read",
    "reconciliation:write",
    "discrepancies:read",
    "discrepancies:review",
  ],
  ADMIN: [
    "workspace:read",
    "team:read",
    "couriers:read",
    "couriers:write",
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
    "reports:operational:read",
    "reports:export",
    "imports:preview",
    "imports:commit",
    "imports:history:read",
    "reconciliation:read",
    "reconciliation:write",
    "discrepancies:read",
    "discrepancies:review",
  ],
  FINANCE: [
    "workspace:read",
    "couriers:read",
    "orders:read",
    "shipments:read",
    "settlements:read",
    "settlements:write",
    "receipts:read",
    "receipts:write",
    "receipts:allocate",
    "reports:financial:read",
    "reports:operational:read",
    "reports:export",
    "imports:preview",
    "imports:commit",
    "imports:history:read",
    "reconciliation:read",
    "reconciliation:write",
    "discrepancies:read",
    "discrepancies:review",
  ],
  OPERATIONS: [
    "workspace:read",
    "couriers:read",
    "orders:read",
    "orders:write",
    "shipments:read",
    "shipments:write",
    "reports:operational:read",
  ],
  VIEWER: [
    "workspace:read",
    "couriers:read",
    "orders:read",
    "shipments:read",
    "settlements:read",
    "receipts:read",
    "reports:financial:read",
    "reports:operational:read",
    "reports:export",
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
    "Full workspace control including team management, courier profiles, orders, shipments, financial reads, and receipt allocations.",
  ADMIN:
    "Can view team members, manage courier profiles, orders, and shipments, read financial records, and allocate receipts.",
  FINANCE:
    "Can read couriers, orders, shipments, and financial reconciliation data, and allocate recorded receipts to settlements.",
  OPERATIONS:
    "Can manage orders and courier shipments and view active couriers; no access to courier management, settlements, receipts, allocations, or financial summaries.",
  VIEWER:
    "Read-only access to permitted business records and financial summaries; cannot perform mutations.",
};
