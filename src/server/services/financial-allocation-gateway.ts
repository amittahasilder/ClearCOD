import "server-only";

import { getAppDbPool } from "@/server/db/app-db";
import {
  OrganizationServiceError,
  requireOrganizationPermission,
} from "@/server/services/organization-context";
import {
  allocateReceiptViaSecureGateway,
  ReceiptAllocationError,
  withFinancialConcurrencyRetry,
  type AllocateReceiptOptions,
  type AllocateReceiptResult,
} from "@/server/services/receipt-allocation";

export interface AuthenticatedReceiptAllocationRequest {
  readonly receiptId: string;
  readonly settlementBatchId: string;
  readonly allocatedPoisha: bigint;
  readonly idempotencyKey: string;
  readonly requestId?: string;
}

/**
 * Server-only authenticated receipt allocation service invoked by
 * `POST /api/receipt-allocations` (Step 07B).
 *
 * Security & Reliability Guarantees:
 * - Verifies live session, verified email, mapped domain identity, active
 *   organization, workspace selection, and `receipts:allocate` permission
 *   (`OWNER`, `ADMIN`, `FINANCE` only).
 * - Invokes `public.app_allocate_receipt_to_batch(...)` over the restricted
 *   `clearcod_app` pool (`EXECUTE` on gateway only, zero direct financial DML).
 * - Inside PostgreSQL, coordinates permission re-verification with concurrent
 *   membership changes via shared `clearcod:org-team:<org_id>` advisory lock
 *   + `FOR KEY SHARE`, enforces durable SHA-256 idempotency, deterministic
 *   `receipts -> settlement_batches` locks, and atomic audit logging.
 * - Bounded retry applies ONLY when PostgreSQL explicitly reports a rolled-back
 *   concurrency failure (`40001`, `40P01`, `55P03`), never blindly retrying
 *   uncertain commit outcomes.
 */
export async function executeAuthenticatedReceiptAllocation(
  requestHeaders: Headers,
  payload: AuthenticatedReceiptAllocationRequest,
  options?: AllocateReceiptOptions,
): Promise<{
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly result: AllocateReceiptResult;
}> {
  let ctx;
  try {
    ctx = await requireOrganizationPermission(
      requestHeaders,
      "receipts:allocate",
    );
  } catch (error: unknown) {
    if (error instanceof OrganizationServiceError) {
      if (
        error.code === "UNAUTHENTICATED" ||
        error.code === "EMAIL_NOT_VERIFIED" ||
        error.code === "DOMAIN_IDENTITY_REQUIRED"
      ) {
        throw new ReceiptAllocationError(
          "UNAUTHORIZED",
          "Verified authentication and mapped profile are required to allocate receipts.",
        );
      }
      if (error.code === "CONFLICTING_MEMBERSHIP") {
        throw new ReceiptAllocationError(
          "MEMBERSHIP_SUSPENDED",
          "Inactive or suspended members cannot perform financial operations.",
        );
      }
      if (error.code === "WORKSPACE_SELECTION_REQUIRED") {
        throw error;
      }
      throw new ReceiptAllocationError(
        "FORBIDDEN",
        "Your current workspace membership cannot allocate receipts.",
      );
    }
    throw error;
  }

  const pool = getAppDbPool();

  const result = await withFinancialConcurrencyRetry(async () => {
    const client = await pool.connect();
    try {
      return await allocateReceiptViaSecureGateway(
        client,
        {
          authUserId: ctx.session.authUserId,
          organizationId: ctx.organization.id,
          actorRole: ctx.membership.role,
          receiptId: payload.receiptId,
          settlementBatchId: payload.settlementBatchId,
          allocatedPoisha: payload.allocatedPoisha,
          idempotencyKey: payload.idempotencyKey,
          requestId: payload.requestId,
        },
        options,
      );
    } finally {
      client.release();
    }
  });

  return {
    organizationId: ctx.organization.id,
    actorUserId: ctx.identity.domainUserId,
    result,
  };
}
