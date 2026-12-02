import "server-only";

import {
  buildAuthenticatedRateLimitKey,
  enforceRateLimitPolicy,
} from "@/server/api/rate-limit";
import { getAppDbPool } from "@/server/db/app-db";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { resolveServerLegacyAllocationReleasePolicy } from "@/server/services/production-release-policy";
import {
  OrganizationServiceError,
  requireOrganizationPermission,
} from "@/server/services/organization-context";
import {
  allocateReceiptViaSecureGateway,
  allocateSyntheticReceiptViaSecureGateway,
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

  await enforceRateLimitPolicy({
    policyId: "financial:allocation-write",
    key: buildAuthenticatedRateLimitKey({
      organizationId: ctx.organization.id,
      actorUserId: ctx.identity.domainUserId,
      resourceId: payload.receiptId,
    }),
  });

  const pool = getAppDbPool();

  // Inspect tenant-scoped provenance before routing so SYNTHETIC_TEST <-> SYNTHETIC_TEST
  // goes through the dedicated synthetic allocation gateway under server synthetic policy,
  // while mixed-provenance is rejected immediately and LEGACY_UNCLASSIFIED stays untouched.
  let targetGateway: "LEGACY" | "SYNTHETIC" = "LEGACY";
  {
    const inspectClient = await pool.connect();
    try {
      await inspectClient.query("BEGIN READ ONLY");
      await inspectClient.query(
        `SELECT set_config('app.current_org_id', $1, true)`,
        [ctx.organization.id],
      );
      const [receiptRes, batchRes] = await Promise.all([
        inspectClient.query<{ provenance_class: string }>(
          `SELECT provenance_class
             FROM public.receipts
            WHERE organization_id = $1 AND id = $2`,
          [ctx.organization.id, payload.receiptId],
        ),
        inspectClient.query<{ provenance_class: string }>(
          `SELECT provenance_class
             FROM public.settlement_batches
            WHERE organization_id = $1 AND id = $2`,
          [ctx.organization.id, payload.settlementBatchId],
        ),
      ]);
      await inspectClient.query("COMMIT");

      const receiptProv = receiptRes.rows[0]?.provenance_class ?? null;
      const batchProv = batchRes.rows[0]?.provenance_class ?? null;

      if (receiptProv === "SYNTHETIC_TEST" && batchProv === "SYNTHETIC_TEST") {
        const policy = resolveServerSyntheticImportPolicy(ctx.organization.id);
        if (!policy.allowed) {
          throw new ReceiptAllocationError(
            policy.code === "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT"
              ? "SYNTHETIC_WORKSPACE_NOT_ALLOWED"
              : "SYNTHETIC_IMPORT_DISABLED",
            policy.message,
          );
        }
        targetGateway = "SYNTHETIC";
      } else if (
        batchProv === "SYNTHETIC_TEST" &&
        receiptProv === "LEGACY_UNCLASSIFIED"
      ) {
        throw new ReceiptAllocationError(
          "SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE",
          "Cannot allocate a legacy receipt to a synthetic test settlement batch.",
        );
      } else if (
        receiptProv === "SYNTHETIC_TEST" &&
        batchProv === "LEGACY_UNCLASSIFIED"
      ) {
        throw new ReceiptAllocationError(
          "SYNTHETIC_RECEIPT_NOT_ALLOCATABLE",
          "Cannot allocate a synthetic test receipt to a legacy settlement batch.",
        );
      }
    } catch (err: unknown) {
      await inspectClient.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      inspectClient.release();
    }
  }

  if (targetGateway === "LEGACY") {
    const legacyPolicy = resolveServerLegacyAllocationReleasePolicy();
    if (!legacyPolicy.allowed) {
      throw new ReceiptAllocationError(
        legacyPolicy.code,
        legacyPolicy.message,
      );
    }
  }

  const result = await withFinancialConcurrencyRetry(async () => {
    const client = await pool.connect();
    try {
      const gatewayFn =
        targetGateway === "SYNTHETIC"
          ? allocateSyntheticReceiptViaSecureGateway
          : allocateReceiptViaSecureGateway;
      return await gatewayFn(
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
