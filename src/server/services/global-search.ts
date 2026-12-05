import "server-only";

import type { PoolClient } from "pg";

import type { OrganizationRole } from "@/lib/organizations/validation";
import { roleHasPermission } from "@/lib/rbac/permissions";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import { escapeSqlLikePattern } from "@/server/api/validation";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const SEARCH_RATE_LIMIT = 120;
const SEARCH_RATE_WINDOW_MS = 60_000;
const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 80;
const MAX_PER_CATEGORY = 5;

export type SearchEntityType =
  | "order"
  | "shipment"
  | "courier"
  | "settlement"
  | "receipt"
  | "discrepancy";

export interface GlobalSearchResultItem {
  readonly id: string;
  readonly entityType: SearchEntityType;
  readonly title: string;
  readonly subtitle: string;
  readonly status: string;
  readonly href: string;
}

export interface GlobalSearchResponse {
  readonly query: string;
  readonly role: OrganizationRole;
  readonly searchedScopes: readonly SearchEntityType[];
  readonly results: readonly GlobalSearchResultItem[];
}

export function normalizeGlobalSearchQuery(raw: string | null | undefined): string {
  if (!raw) {
    return "";
  }
  return raw.trim().slice(0, MAX_QUERY_LENGTH);
}

export function getAuthorizedSearchScopes(
  role: OrganizationRole,
): readonly SearchEntityType[] {
  const scopes: SearchEntityType[] = [];
  if (roleHasPermission(role, "orders:read")) scopes.push("order");
  if (roleHasPermission(role, "shipments:read")) scopes.push("shipment");
  if (roleHasPermission(role, "couriers:read")) scopes.push("courier");
  if (roleHasPermission(role, "settlements:read")) scopes.push("settlement");
  if (roleHasPermission(role, "receipts:read")) scopes.push("receipt");
  if (roleHasPermission(role, "discrepancies:read")) scopes.push("discrepancy");
  return scopes;
}

async function runAuthorizedSearchQueries(
  client: PoolClient,
  organizationId: string,
  role: OrganizationRole,
  likePattern: string,
): Promise<{
  searchedScopes: readonly SearchEntityType[];
  results: readonly GlobalSearchResultItem[];
}> {
  const scopes = getAuthorizedSearchScopes(role);
  const results: GlobalSearchResultItem[] = [];

  if (scopes.includes("order")) {
    const res = await client.query<{
      id: string;
      external_order_ref: string;
      customer_name: string | null;
      order_status: string;
    }>(
      `SELECT id, external_order_ref, customer_name, order_status
         FROM orders
        WHERE organization_id = $1
          AND (
            external_order_ref ILIKE $2 ESCAPE '\\'
            OR COALESCE(customer_name, '') ILIKE $2 ESCAPE '\\'
          )
        ORDER BY created_at DESC
        LIMIT $3`,
      [organizationId, likePattern, MAX_PER_CATEGORY],
    );
    for (const row of res.rows) {
      results.push({
        id: row.id,
        entityType: "order",
        title: row.external_order_ref,
        subtitle: row.customer_name?.trim() || "Order",
        status: row.order_status,
        href: `/dashboard/orders/${row.id}`,
      });
    }
  }

  if (scopes.includes("shipment")) {
    const res = await client.query<{
      id: string;
      consignment_id: string;
      status: string;
    }>(
      `SELECT id, consignment_id, status
         FROM shipments
        WHERE organization_id = $1
          AND consignment_id ILIKE $2 ESCAPE '\\'
        ORDER BY created_at DESC
        LIMIT $3`,
      [organizationId, likePattern, MAX_PER_CATEGORY],
    );
    for (const row of res.rows) {
      results.push({
        id: row.id,
        entityType: "shipment",
        title: row.consignment_id,
        subtitle: "Consignment",
        status: row.status,
        href: `/dashboard/shipments/${row.id}`,
      });
    }
  }

  if (scopes.includes("courier")) {
    const res = await client.query<{
      id: string;
      code: string;
      display_name: string;
      is_active: boolean;
    }>(
      `SELECT id, code, display_name, is_active
         FROM couriers
        WHERE organization_id = $1
          AND (
            code ILIKE $2 ESCAPE '\\'
            OR display_name ILIKE $2 ESCAPE '\\'
          )
        ORDER BY display_name ASC
        LIMIT $3`,
      [organizationId, likePattern, MAX_PER_CATEGORY],
    );
    for (const row of res.rows) {
      results.push({
        id: row.id,
        entityType: "courier",
        title: row.display_name,
        subtitle: row.code,
        status: row.is_active ? "ACTIVE" : "INACTIVE",
        href: "/dashboard/couriers",
      });
    }
  }

  if (scopes.includes("settlement")) {
    const res = await client.query<{
      id: string;
      external_batch_ref: string;
      status: string;
    }>(
      `SELECT id, external_batch_ref, status
         FROM settlement_batches
        WHERE organization_id = $1
          AND external_batch_ref ILIKE $2 ESCAPE '\\'
        ORDER BY created_at DESC
        LIMIT $3`,
      [organizationId, likePattern, MAX_PER_CATEGORY],
    );
    for (const row of res.rows) {
      results.push({
        id: row.id,
        entityType: "settlement",
        title: row.external_batch_ref,
        subtitle: "Settlement Batch",
        status: row.status,
        href: `/dashboard/settlements/${row.id}`,
      });
    }
  }

  if (scopes.includes("receipt")) {
    const res = await client.query<{
      id: string;
      reference: string;
      transaction_ref: string | null;
      status: string;
    }>(
      `SELECT id, reference, transaction_ref, status
         FROM receipts
        WHERE organization_id = $1
          AND (
            reference ILIKE $2 ESCAPE '\\'
            OR COALESCE(transaction_ref, '') ILIKE $2 ESCAPE '\\'
          )
        ORDER BY created_at DESC
        LIMIT $3`,
      [organizationId, likePattern, MAX_PER_CATEGORY],
    );
    for (const row of res.rows) {
      results.push({
        id: row.id,
        entityType: "receipt",
        title: row.reference,
        subtitle: row.transaction_ref?.trim() || "Receipt",
        status: row.status,
        href: `/dashboard/receipts/${row.id}`,
      });
    }
  }

  if (scopes.includes("discrepancy")) {
    const res = await client.query<{
      id: string;
      consignment_ref: string | null;
      statement_ref: string | null;
      reason_category: string;
      review_status: string;
    }>(
      `SELECT id, consignment_ref, statement_ref, reason_category, review_status
         FROM discrepancy_cases
        WHERE organization_id = $1
          AND is_superseded = false
          AND (
            COALESCE(consignment_ref, '') ILIKE $2 ESCAPE '\\'
            OR COALESCE(statement_ref, '') ILIKE $2 ESCAPE '\\'
            OR reason_category ILIKE $2 ESCAPE '\\'
          )
        ORDER BY created_at DESC
        LIMIT $3`,
      [organizationId, likePattern, MAX_PER_CATEGORY],
    );
    for (const row of res.rows) {
      results.push({
        id: row.id,
        entityType: "discrepancy",
        title: row.consignment_ref || row.statement_ref || row.reason_category,
        subtitle: row.reason_category,
        status: row.review_status,
        href: `/dashboard/discrepancies/${row.id}`,
      });
    }
  }

  return { searchedScopes: scopes, results };
}

/**
 * Executes a strictly tenant-isolated, RBAC-scoped global search inside the
 * authenticated user's active organization under PostgreSQL RLS (`clearcod_app`).
 */
export async function searchAuthorizedWorkspace(
  requestHeaders: Headers,
  rawQuery: string | null | undefined,
): Promise<GlobalSearchResponse> {
  const query = normalizeGlobalSearchQuery(rawQuery);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "workspace:read" },
    async (tx) => {
      await checkApiRateLimit({
        scope: "global-search",
        key: `${tx.session.authUserId}:${tx.organization.id}`,
        limit: SEARCH_RATE_LIMIT,
        windowMs: SEARCH_RATE_WINDOW_MS,
      });

      if (query.length < MIN_QUERY_LENGTH) {
        return {
          query,
          role: tx.membership.role,
          searchedScopes: getAuthorizedSearchScopes(tx.membership.role),
          results: [],
        };
      }

      const likePattern = `%${escapeSqlLikePattern(query)}%`;
      const { searchedScopes, results } = await runAuthorizedSearchQueries(
        tx.client,
        tx.organization.id,
        tx.membership.role,
        likePattern,
      );

      return {
        query,
        role: tx.membership.role,
        searchedScopes,
        results,
      };
    },
  );
}
