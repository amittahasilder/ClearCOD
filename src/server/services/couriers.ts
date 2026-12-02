import "server-only";

import { isValidUuid } from "@/lib/organizations/validation";
import type {
  ParsedCreateCourierInput,
  ParsedUpdateCourierInput,
} from "@/lib/logistics/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import {
  ApiValidationError,
  buildPaginationMeta,
  escapeSqlLikePattern,
  parseAllowlistedSort,
  parseOptionalSearchParam,
  parsePagination,
  type PaginationMeta,
} from "@/server/api/validation";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const COURIER_READ_LIMIT = 180;
const COURIER_WRITE_LIMIT = 60;
const WINDOW_MS = 60_000;

export type CourierServiceErrorCode =
  | "INVALID_PARAMETERS"
  | "COURIER_NOT_FOUND"
  | "DUPLICATE_COURIER_CODE"
  | "DUPLICATE_COURIER_NAME"
  | "STALE_COURIER_VERSION"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "MEMBERSHIP_SUSPENDED"
  | "COURIER_SERVICE_ERROR";

export class CourierServiceError extends Error {
  readonly code: CourierServiceErrorCode;
  readonly statusCode: number;

  constructor(code: CourierServiceErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "CourierServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface CourierDto {
  readonly id: string;
  readonly code: string;
  readonly displayName: string;
  readonly merchantAccountRef: string | null;
  readonly isActive: boolean;
  readonly rowVersion: number;
  readonly shipmentsCount: number;
  readonly canManage: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CourierSummaryCounts {
  readonly totalCount: number;
  readonly activeCount: number;
  readonly inactiveCount: number;
}

const COURIER_SORT_COLUMNS = {
  displayName: "c.display_name",
  code: "c.code",
  createdAt: "c.created_at",
  isActive: "c.is_active",
} as const;

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapPgCourierError(error: unknown): CourierServiceError {
  if (error instanceof CourierServiceError) return error;
  const pgErr = error as { code?: string; message?: string; constraint?: string } | null;
  const code = pgErr?.code ?? "";
  const msg = pgErr?.message ?? "";

  if (
    pgErr?.constraint === "couriers_org_code_lower_uidx" ||
    pgErr?.constraint === "couriers_org_code_trimmed_lower_uidx"
  ) {
    return new CourierServiceError(
      "DUPLICATE_COURIER_CODE",
      409,
      "A courier profile with this identifier code already exists in your workspace.",
    );
  }
  if (pgErr?.constraint === "couriers_org_display_name_lower_uidx") {
    return new CourierServiceError(
      "DUPLICATE_COURIER_NAME",
      409,
      "A courier profile with this name already exists in your workspace.",
    );
  }
  if (code === "23505") {
    return new CourierServiceError(
      "DUPLICATE_COURIER_CODE",
      409,
      "A conflicting courier profile already exists in your workspace.",
    );
  }
  if (msg.includes("STALE_COURIER_VERSION") || code === "40001") {
    return new CourierServiceError(
      "STALE_COURIER_VERSION",
      409,
      "This courier profile was modified by another session. Reload before saving.",
    );
  }
  if (msg.includes("COURIER_NOT_FOUND")) {
    return new CourierServiceError(
      "COURIER_NOT_FOUND",
      404,
      "Courier profile not found in your active workspace.",
    );
  }
  if (msg.includes("MEMBERSHIP_SUSPENDED")) {
    return new CourierServiceError(
      "MEMBERSHIP_SUSPENDED",
      403,
      "Suspended members cannot manage couriers.",
    );
  }
  if (msg.includes("EMAIL_NOT_VERIFIED") || msg.includes("DOMAIN_IDENTITY_MISSING")) {
    return new CourierServiceError(
      "UNAUTHORIZED",
      401,
      "Verified authentication and mapped profile are required.",
    );
  }
  if (
    msg.includes("INSUFFICIENT_PERMISSION") ||
    msg.includes("FORBIDDEN_ORGANIZATION") ||
    msg.includes("TENANT_CONTEXT_") ||
    code === "42501"
  ) {
    return new CourierServiceError(
      "FORBIDDEN",
      403,
      "Only Owner and Admin roles can manage courier profiles.",
    );
  }
  if (code === "22023") {
    return new CourierServiceError(
      "INVALID_PARAMETERS",
      400,
      "One or more courier fields failed validation.",
    );
  }

  return new CourierServiceError(
    "COURIER_SERVICE_ERROR",
    500,
    "Unable to complete the courier operation right now.",
  );
}

export async function listCouriersForOrganization(
  requestHeaders: Headers,
  searchParams: URLSearchParams,
): Promise<{
  readonly items: readonly CourierDto[];
  readonly summary: CourierSummaryCounts;
  readonly pagination: PaginationMeta;
}> {
  const pagination = parsePagination(searchParams);
  const search = parseOptionalSearchParam(searchParams);
  const rawActive = searchParams.get("isActive")?.trim().toLowerCase() ?? "";
  let activeFilter: boolean | null = null;
  if (rawActive === "true") activeFilter = true;
  else if (rawActive === "false") activeFilter = false;
  else if (rawActive !== "") {
    throw new ApiValidationError("isActive must be 'true' or 'false'.", {
      isActive: "Expected true or false.",
    });
  }

  const { sortBy, sortDir } = parseAllowlistedSort(
    searchParams,
    Object.keys(COURIER_SORT_COLUMNS) as Array<keyof typeof COURIER_SORT_COLUMNS>,
    "displayName",
    "asc",
  );

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "couriers:read" },
    async ({ client, organization, session, membership }) => {
      await checkApiRateLimit({
        scope: "api:read:couriers",
        key: `${session.authUserId}:${organization.id}`,
        limit: COURIER_READ_LIMIT,
        windowMs: WINDOW_MS,
      });

      const canManage = roleHasPermission(membership.role, "couriers:write");
      const conditions: string[] = ["c.organization_id = $1"];
      const params: unknown[] = [organization.id];

      if (activeFilter !== null) {
        params.push(activeFilter);
        conditions.push(`c.is_active = $${params.length}`);
      }
      if (search) {
        params.push(`%${escapeSqlLikePattern(search)}%`);
        conditions.push(
          `(c.display_name ILIKE $${params.length} ESCAPE '\\' OR c.code ILIKE $${params.length} ESCAPE '\\' OR COALESCE(c.merchant_account_ref, '') ILIKE $${params.length} ESCAPE '\\')`,
        );
      }

      const whereSql = conditions.join(" AND ");
      const [summaryRes, countRes] = await Promise.all([
        client.query<{
          total_cnt: number;
          active_cnt: number;
          inactive_cnt: number;
        }>(
          `SELECT count(*)::int AS total_cnt,
                  count(*) FILTER (WHERE is_active)::int AS active_cnt,
                  count(*) FILTER (WHERE NOT is_active)::int AS inactive_cnt
             FROM public.couriers
            WHERE organization_id = $1`,
          [organization.id],
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM public.couriers AS c WHERE ${whereSql}`,
          params,
        ),
      ]);

      const total = countRes.rows[0]?.cnt ?? 0;
      const summary: CourierSummaryCounts = {
        totalCount: summaryRes.rows[0]?.total_cnt ?? 0,
        activeCount: summaryRes.rows[0]?.active_cnt ?? 0,
        inactiveCount: summaryRes.rows[0]?.inactive_cnt ?? 0,
      };

      const sortColumn = COURIER_SORT_COLUMNS[sortBy];
      const sortDirectionSql = sortDir === "asc" ? "ASC" : "DESC";
      const listParams = [...params, pagination.limit, pagination.offset];

      const rowsRes = await client.query<{
        id: string;
        code: string;
        display_name: string;
        merchant_account_ref: string | null;
        is_active: boolean;
        row_version: number;
        shipments_count: number;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT c.id,
                c.code,
                c.display_name,
                c.merchant_account_ref,
                c.is_active,
                c.row_version,
                (
                  SELECT count(*)::int
                    FROM public.shipments AS s
                   WHERE s.organization_id = c.organization_id
                     AND s.courier_id = c.id
                ) AS shipments_count,
                c.created_at,
                c.updated_at
           FROM public.couriers AS c
          WHERE ${whereSql}
          ORDER BY ${sortColumn} ${sortDirectionSql}, c.id ASC
          LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );

      const items: CourierDto[] = rowsRes.rows.map((r) => ({
        id: r.id,
        code: r.code,
        displayName: r.display_name,
        merchantAccountRef: r.merchant_account_ref,
        isActive: r.is_active,
        rowVersion: r.row_version,
        shipmentsCount: r.shipments_count,
        canManage,
        createdAt: toIsoString(r.created_at),
        updatedAt: toIsoString(r.updated_at),
      }));

      return {
        items,
        summary,
        pagination: buildPaginationMeta(pagination, total),
      };
    },
  );
}

export async function getCourierDetailById(
  requestHeaders: Headers,
  courierId: string,
): Promise<CourierDto> {
  if (!isValidUuid(courierId)) {
    throw new ApiValidationError("Invalid courier identifier.", {
      id: "Must be a valid UUID.",
    });
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "couriers:read" },
    async ({ client, organization, session, membership }) => {
      await checkApiRateLimit({
        scope: "api:read:couriers",
        key: `${session.authUserId}:${organization.id}`,
        limit: COURIER_READ_LIMIT,
        windowMs: WINDOW_MS,
      });

      const res = await client.query<{
        id: string;
        code: string;
        display_name: string;
        merchant_account_ref: string | null;
        is_active: boolean;
        row_version: number;
        shipments_count: number;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT c.id,
                c.code,
                c.display_name,
                c.merchant_account_ref,
                c.is_active,
                c.row_version,
                (
                  SELECT count(*)::int
                    FROM public.shipments AS s
                   WHERE s.organization_id = c.organization_id
                     AND s.courier_id = c.id
                ) AS shipments_count,
                c.created_at,
                c.updated_at
           FROM public.couriers AS c
          WHERE c.organization_id = $1
            AND c.id = $2`,
        [organization.id, courierId],
      );

      if (res.rows.length === 0) {
        throw new CourierServiceError(
          "COURIER_NOT_FOUND",
          404,
          "Courier profile not found in your active workspace.",
        );
      }

      const r = res.rows[0]!;
      return {
        id: r.id,
        code: r.code,
        displayName: r.display_name,
        merchantAccountRef: r.merchant_account_ref,
        isActive: r.is_active,
        rowVersion: r.row_version,
        shipmentsCount: r.shipments_count,
        canManage: roleHasPermission(membership.role, "couriers:write"),
        createdAt: toIsoString(r.created_at),
        updatedAt: toIsoString(r.updated_at),
      };
    },
  );
}

export async function createCourierForOrganization(
  requestHeaders: Headers,
  input: ParsedCreateCourierInput,
  requestId: string,
): Promise<{ readonly courier: CourierDto; readonly auditLogId: string }> {
  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "couriers:write" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:write:couriers",
        key: `${session.authUserId}:${organization.id}`,
        limit: COURIER_WRITE_LIMIT,
        windowMs: WINDOW_MS,
      });

      try {
        const res = await client.query<{
          courier_id: string;
          audit_log_id: string;
          code: string;
          display_name: string;
          merchant_account_ref: string | null;
          is_active: boolean;
          row_version: number;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT courier_id, audit_log_id, code, display_name, merchant_account_ref,
                  is_active, row_version, created_at, updated_at
             FROM public.app_create_courier($1, $2, $3, $4, $5, $6)`,
          [
            session.authUserId,
            organization.id,
            input.code,
            input.displayName,
            input.merchantAccountRef,
            requestId,
          ],
        );
        const r = res.rows[0]!;
        return {
          courier: {
            id: r.courier_id,
            code: r.code,
            displayName: r.display_name,
            merchantAccountRef: r.merchant_account_ref,
            isActive: r.is_active,
            rowVersion: r.row_version,
            shipmentsCount: 0,
            canManage: true,
            createdAt: toIsoString(r.created_at),
            updatedAt: toIsoString(r.updated_at),
          },
          auditLogId: r.audit_log_id,
        };
      } catch (err) {
        throw mapPgCourierError(err);
      }
    },
  );
}

export async function updateCourierForOrganization(
  requestHeaders: Headers,
  courierId: string,
  input: ParsedUpdateCourierInput,
  requestId: string,
): Promise<{ readonly courier: CourierDto; readonly auditLogId: string }> {
  if (!isValidUuid(courierId)) {
    throw new ApiValidationError("Invalid courier identifier.", {
      id: "Must be a valid UUID.",
    });
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "couriers:write" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:write:couriers",
        key: `${session.authUserId}:${organization.id}`,
        limit: COURIER_WRITE_LIMIT,
        windowMs: WINDOW_MS,
      });

      const hasProfileUpdate =
        input.code !== undefined ||
        input.displayName !== undefined ||
        input.merchantAccountRefSet;

      interface CourierGatewayRow {
        courier_id: string;
        audit_log_id: string;
        code: string;
        display_name: string;
        merchant_account_ref: string | null;
        is_active: boolean;
        row_version: number;
        created_at: Date | string;
        updated_at: Date | string;
      }

      try {
        let currentVersion = input.rowVersion;
        let lastRow: CourierGatewayRow | null = null;

        if (hasProfileUpdate) {
          const upd = await client.query<CourierGatewayRow>(
            `SELECT courier_id, audit_log_id, code, display_name, merchant_account_ref,
                    is_active, row_version, created_at, updated_at
               FROM public.app_update_courier($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              session.authUserId,
              organization.id,
              courierId,
              currentVersion,
              input.code ?? null,
              input.displayName ?? null,
              input.merchantAccountRefSet,
              input.merchantAccountRef,
              requestId,
            ],
          );
          const updatedRow = upd.rows[0]!;
          lastRow = updatedRow;
          currentVersion = updatedRow.row_version;
        }

        if (input.isActive !== undefined) {
          const st = await client.query<CourierGatewayRow>(
            `SELECT courier_id, audit_log_id, code, display_name, merchant_account_ref,
                    is_active, row_version, created_at, updated_at
               FROM public.app_set_courier_active_status($1, $2, $3, $4, $5, $6)`,
            [
              session.authUserId,
              organization.id,
              courierId,
              currentVersion,
              input.isActive,
              requestId,
            ],
          );
          lastRow = st.rows[0]!;
        }

        const r = lastRow!;
        const shipCntRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM public.shipments
            WHERE organization_id = $1 AND courier_id = $2`,
          [organization.id, courierId],
        );

        return {
          courier: {
            id: r.courier_id,
            code: r.code,
            displayName: r.display_name,
            merchantAccountRef: r.merchant_account_ref,
            isActive: r.is_active,
            rowVersion: r.row_version,
            shipmentsCount: shipCntRes.rows[0]?.cnt ?? 0,
            canManage: true,
            createdAt: toIsoString(r.created_at),
            updatedAt: toIsoString(r.updated_at),
          },
          auditLogId: r.audit_log_id,
        };
      } catch (err) {
        throw mapPgCourierError(err);
      }
    },
  );
}
