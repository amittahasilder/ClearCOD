import type { Client, PoolClient } from "pg";

import {
  assertValidPgBigIntPoisha,
  parseDbBigIntPoisha,
} from "../db/poisha.ts";

export type QueryablePgClient = Pick<Client | PoolClient, "query">;

export type ReceiptAllocationErrorCode =
  | "INVALID_ALLOCATION_AMOUNT"
  | "RECEIPT_NOT_FOUND"
  | "RECEIPT_NOT_RECORDED"
  | "BATCH_NOT_FOUND"
  | "BATCH_NON_POSITIVE_SETTLEMENT"
  | "COURIER_MISMATCH"
  | "DUPLICATE_ACTIVE_ALLOCATION"
  | "RECEIPT_OVER_ALLOCATION"
  | "BATCH_OVER_ALLOCATION";

export class ReceiptAllocationError extends Error {
  readonly code: ReceiptAllocationErrorCode;

  constructor(code: ReceiptAllocationErrorCode, message: string) {
    super(message);
    this.name = "ReceiptAllocationError";
    this.code = code;
  }
}

export interface AllocateReceiptInput {
  /**
   * Server-verified organization ID (must be derived from authenticated membership in Step 06,
   * never trusted directly from unverified client payloads).
   */
  readonly organizationId: string;
  readonly receiptId: string;
  readonly settlementBatchId: string;
  readonly allocatedPoisha: bigint;
  readonly allocatedByUserId: string;
  readonly requestId?: string;
}

export interface AllocateReceiptOptions {
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  /**
   * Optional test hook invoked immediately after acquiring deterministic FOR UPDATE locks
   * (used by concurrency integration tests to coordinate lock contention deterministically).
   */
  readonly afterLocksAcquiredHook?: () => Promise<void>;
  /**
   * Optional test hook invoked after writes succeed but before COMMIT
   * (used by rollback integration tests to verify atomic rollback).
   */
  readonly beforeCommitHook?: () => Promise<void>;
}

export interface AllocateReceiptResult {
  readonly allocationId: string;
  readonly auditLogId: string;
  readonly allocatedPoisha: bigint;
  readonly receiptTotalAllocatedPoisha: bigint;
  readonly receiptRemainingPoisha: bigint;
  readonly batchTotalAllocatedPoisha: bigint;
  readonly batchAwaitingConfirmationPoisha: bigint;
  readonly batchStatus: "PARTIALLY_CONFIRMED" | "CONFIRMED";
}

const ZERO = BigInt(0);
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 10_000;

/**
 * Allocates a positive bigint poisha amount from a recorded merchant receipt to a
 * positive courier settlement batch inside a single PostgreSQL ACID transaction.
 *
 * Concurrency & Security Guarantees:
 * - Sets transaction-local `app.current_org_id`, `lock_timeout`, and `statement_timeout`
 *   using parameterized `set_config(..., true)` (safe under PgBouncer transaction pooling).
 * - Always locks rows in strict deterministic order: `receipts` FIRST, `settlement_batches` SECOND
 *   to eliminate circular deadlock conditions.
 * - Recomputes active allocation sums AFTER acquiring row locks to prevent concurrent over-allocation.
 * - Writes `receipt_allocations`, updates `settlement_batches`, and appends `audit_logs` atomically.
 * - Rolls back the entire transaction on any validation or runtime failure.
 */
export async function allocateReceiptToBatch(
  client: QueryablePgClient,
  input: AllocateReceiptInput,
  options?: AllocateReceiptOptions,
): Promise<AllocateReceiptResult> {
  const allocatedPoisha = assertValidPgBigIntPoisha(
    input.allocatedPoisha,
    "allocatedPoisha",
  );
  if (allocatedPoisha <= ZERO) {
    throw new ReceiptAllocationError(
      "INVALID_ALLOCATION_AMOUNT",
      "Allocation amount must be strictly positive (> 0 poisha).",
    );
  }

  const lockTimeoutMs = options?.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const statementTimeoutMs =
    options?.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;

  await client.query("BEGIN");
  try {
    // Parameterized transaction-local context and timeouts (automatically reset on COMMIT/ROLLBACK)
    await client.query(
      `SELECT set_config('app.current_org_id', $1, true),
              set_config('lock_timeout', $2, true),
              set_config('statement_timeout', $3, true)`,
      [input.organizationId, `${lockTimeoutMs}ms`, `${statementTimeoutMs}ms`],
    );

    // 1. Lock receipt row FIRST (consistent global lock order: receipts -> settlement_batches)
    const receiptRes = await client.query<{
      id: string;
      courier_id: string;
      amount_poisha: string;
      status: string;
    }>(
      `SELECT id, courier_id, amount_poisha::text AS amount_poisha, status
         FROM public.receipts
        WHERE organization_id = $1 AND id = $2
        FOR UPDATE`,
      [input.organizationId, input.receiptId],
    );

    const receipt = receiptRes.rows[0];
    if (!receipt) {
      throw new ReceiptAllocationError(
        "RECEIPT_NOT_FOUND",
        "Receipt not found within the active organization.",
      );
    }

    if (receipt.status !== "RECORDED") {
      throw new ReceiptAllocationError(
        "RECEIPT_NOT_RECORDED",
        "Only RECORDED receipts can be allocated.",
      );
    }

    // 2. Lock settlement batch row SECOND
    const batchRes = await client.query<{
      id: string;
      courier_id: string;
      courier_reported_settlement_poisha: string;
      status: string;
      row_version: number;
    }>(
      `SELECT id,
              courier_id,
              courier_reported_settlement_poisha::text AS courier_reported_settlement_poisha,
              status,
              row_version
         FROM public.settlement_batches
        WHERE organization_id = $1 AND id = $2
        FOR UPDATE`,
      [input.organizationId, input.settlementBatchId],
    );

    const batch = batchRes.rows[0];
    if (!batch) {
      throw new ReceiptAllocationError(
        "BATCH_NOT_FOUND",
        "Settlement batch not found within the active organization.",
      );
    }

    if (options?.afterLocksAcquiredHook) {
      await options.afterLocksAcquiredHook();
    }

    const receiptAmountPoisha = parseDbBigIntPoisha(
      receipt.amount_poisha,
      "receipt.amount_poisha",
    );
    const batchReportedPoisha = parseDbBigIntPoisha(
      batch.courier_reported_settlement_poisha,
      "settlement_batches.courier_reported_settlement_poisha",
    );

    if (batchReportedPoisha <= ZERO) {
      throw new ReceiptAllocationError(
        "BATCH_NON_POSITIVE_SETTLEMENT",
        "Cannot allocate a positive receipt to a non-positive settlement batch.",
      );
    }

    if (receipt.courier_id !== batch.courier_id) {
      throw new ReceiptAllocationError(
        "COURIER_MISMATCH",
        "Receipt courier does not match the settlement batch courier.",
      );
    }

    // 3. Check duplicate active pair after locking both parents
    const existingPairRes = await client.query<{ id: string }>(
      `SELECT id
         FROM public.receipt_allocations
        WHERE organization_id = $1
          AND receipt_id = $2
          AND settlement_batch_id = $3
          AND status = 'ACTIVE'
        LIMIT 1`,
      [input.organizationId, input.receiptId, input.settlementBatchId],
    );
    if (existingPairRes.rows.length > 0) {
      throw new ReceiptAllocationError(
        "DUPLICATE_ACTIVE_ALLOCATION",
        "An active allocation already exists for this receipt and settlement batch.",
      );
    }

    // 4. Recalculate active allocated sums AFTER acquiring row locks
    const receiptSumRes = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(allocated_poisha), 0)::text AS total
         FROM public.receipt_allocations
        WHERE organization_id = $1
          AND receipt_id = $2
          AND status = 'ACTIVE'`,
      [input.organizationId, input.receiptId],
    );
    const currentReceiptAllocated = parseDbBigIntPoisha(
      receiptSumRes.rows[0]?.total ?? "0",
      "receiptAllocatedSum",
    );
    const receiptRemainingBefore = receiptAmountPoisha - currentReceiptAllocated;

    if (allocatedPoisha > receiptRemainingBefore) {
      throw new ReceiptAllocationError(
        "RECEIPT_OVER_ALLOCATION",
        "Allocation exceeds remaining unallocated receipt balance.",
      );
    }

    const batchSumRes = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(allocated_poisha), 0)::text AS total
         FROM public.receipt_allocations
        WHERE organization_id = $1
          AND settlement_batch_id = $2
          AND status = 'ACTIVE'`,
      [input.organizationId, input.settlementBatchId],
    );
    const currentBatchAllocated = parseDbBigIntPoisha(
      batchSumRes.rows[0]?.total ?? "0",
      "batchAllocatedSum",
    );
    const batchAwaitingBefore = batchReportedPoisha - currentBatchAllocated;

    if (allocatedPoisha > batchAwaitingBefore) {
      throw new ReceiptAllocationError(
        "BATCH_OVER_ALLOCATION",
        "Allocation exceeds remaining awaiting settlement confirmation balance.",
      );
    }

    // 5. Insert allocation, update batch status/version, and append audit log atomically
    const insertAllocRes = await client.query<{ id: string }>(
      `INSERT INTO public.receipt_allocations (
         organization_id,
         receipt_id,
         settlement_batch_id,
         allocated_poisha,
         allocated_by_user_id,
         status
       )
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
       RETURNING id`,
      [
        input.organizationId,
        input.receiptId,
        input.settlementBatchId,
        allocatedPoisha.toString(),
        input.allocatedByUserId,
      ],
    );

    const allocationId = insertAllocRes.rows[0]?.id;
    if (!allocationId) {
      throw new Error("Failed to insert receipt_allocations row.");
    }

    const newReceiptAllocated = currentReceiptAllocated + allocatedPoisha;
    const newBatchAllocated = currentBatchAllocated + allocatedPoisha;
    const newBatchStatus: "PARTIALLY_CONFIRMED" | "CONFIRMED" =
      newBatchAllocated === batchReportedPoisha
        ? "CONFIRMED"
        : "PARTIALLY_CONFIRMED";

    await client.query(
      `UPDATE public.settlement_batches
          SET status = $1,
              row_version = row_version + 1
        WHERE organization_id = $2
          AND id = $3`,
      [newBatchStatus, input.organizationId, input.settlementBatchId],
    );

    const auditRes = await client.query<{ id: string }>(
      `INSERT INTO public.audit_logs (
         organization_id,
         actor_user_id,
         action,
         entity_type,
         entity_id,
         request_id,
         before_state,
         after_state
       )
       VALUES ($1, $2, 'RECEIPT_ALLOCATED', 'receipt_allocation', $3, $4, $5::jsonb, $6::jsonb)
       RETURNING id`,
      [
        input.organizationId,
        input.allocatedByUserId,
        allocationId,
        input.requestId ?? null,
        JSON.stringify({
          batchStatus: batch.status,
          batchAllocatedPoisha: currentBatchAllocated.toString(),
          receiptAllocatedPoisha: currentReceiptAllocated.toString(),
        }),
        JSON.stringify({
          allocationId,
          allocatedPoisha: allocatedPoisha.toString(),
          batchStatus: newBatchStatus,
          batchAllocatedPoisha: newBatchAllocated.toString(),
          receiptAllocatedPoisha: newReceiptAllocated.toString(),
        }),
      ],
    );

    const auditLogId = auditRes.rows[0]?.id;
    if (!auditLogId) {
      throw new Error("Failed to insert audit_logs entry.");
    }

    if (options?.beforeCommitHook) {
      await options.beforeCommitHook();
    }

    await client.query("COMMIT");

    return {
      allocationId,
      auditLogId,
      allocatedPoisha,
      receiptTotalAllocatedPoisha: newReceiptAllocated,
      receiptRemainingPoisha: receiptAmountPoisha - newReceiptAllocated,
      batchTotalAllocatedPoisha: newBatchAllocated,
      batchAwaitingConfirmationPoisha: batchReportedPoisha - newBatchAllocated,
      batchStatus: newBatchStatus,
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
