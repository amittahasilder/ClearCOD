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
  readonly requestId?: string;
}

/**
 * Server-only authenticated receipt allocation service prepared for Step 07B.
 *
 * Security Status in Step 07A:
 * - NOT exposed via any public HTTP route or Server Action in Step 07A.
 * - `clearcod_app` does NOT have EXECUTE permission on
 *   `public.app_allocate_receipt_to_batch(...)` and has zero direct financial DML
 *   privileges in Step 07A, so invoking this against the Step 07A runtime pool
 *   fails closed at PostgreSQL until Step 07B explicitly activates the financial API.
 */
export async function executeAuthenticatedReceiptAllocation(
  requestHeaders: Headers,
  payload: AuthenticatedReceiptAllocationRequest,
  options?: AllocateReceiptOptions,
): Promise<AllocateReceiptResult> {
  let ctx;
  try {
    ctx = await requireOrganizationPermission(requestHeaders, "receipts:write");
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
      throw new ReceiptAllocationError(
        "FORBIDDEN",
        "Your current workspace membership cannot allocate receipts.",
      );
    }
    throw error;
  }

  const pool = getAppDbPool();

  return withFinancialConcurrencyRetry(async () => {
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
          requestId: payload.requestId,
        },
        options,
      );
    } finally {
      client.release();
    }
  });
}
