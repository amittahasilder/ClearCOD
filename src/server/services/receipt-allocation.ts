import type { Client, PoolClient } from "pg";

import { isValidUuid, type OrganizationRole } from "../../lib/organizations/validation.ts";
import { roleHasPermission } from "../../lib/rbac/permissions.ts";
import {
  assertValidPgBigIntPoisha,
  parseDbBigIntPoisha,
} from "../db/poisha.ts";

export type QueryablePgClient = Pick<Client | PoolClient, "query">;

export type SupportedIsolationLevel =
  | "READ COMMITTED"
  | "REPEATABLE READ"
  | "SERIALIZABLE";

export type ReceiptAllocationErrorCode =
  | "INVALID_PARAMETERS"
  | "INVALID_ALLOCATION_AMOUNT"
  | "INVALID_IDEMPOTENCY_KEY"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "MEMBERSHIP_SUSPENDED"
  | "TENANT_CONTEXT_INVALID"
  | "RECEIPT_NOT_FOUND"
  | "RECEIPT_NOT_RECORDED"
  | "SYNTHETIC_RECEIPT_NOT_ALLOCATABLE"
  | "BATCH_NOT_FOUND"
  | "BATCH_NON_POSITIVE_SETTLEMENT"
  | "SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE"
  | "SYNTHETIC_ALLOCATION_IMMUTABLE"
  | "SYNTHETIC_IMPORT_DISABLED"
  | "SYNTHETIC_WORKSPACE_NOT_ALLOWED"
  | "LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION"
  | "COURIER_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "DUPLICATE_ACTIVE_ALLOCATION"
  | "RECEIPT_OVER_ALLOCATION"
  | "BATCH_OVER_ALLOCATION"
  | "SERIALIZATION_FAILURE"
  | "DEADLOCK_DETECTED"
  | "LOCK_TIMEOUT"
  | "FINANCIAL_INTEGRITY_ERROR";

export class ReceiptAllocationError extends Error {
  readonly code: ReceiptAllocationErrorCode;
  readonly retryable: boolean;

  constructor(
    code: ReceiptAllocationErrorCode,
    message: string,
    retryable = false,
  ) {
    super(message);
    this.name = "ReceiptAllocationError";
    this.code = code;
    this.retryable = retryable;
  }
}

export interface AllocateReceiptInput {
  /**
   * Server-verified organization ID (must be derived from authenticated membership,
   * never trusted directly from unverified client payloads).
   */
  readonly organizationId: string;
  readonly receiptId: string;
  readonly settlementBatchId: string;
  readonly allocatedPoisha: bigint;
  readonly allocatedByUserId: string;
  readonly requestId?: string;
}

export interface SecureGatewayAllocateReceiptInput {
  /**
   * Server-verified Better Auth user ID from the active authenticated session.
   */
  readonly authUserId: string;
  /**
   * Server-verified active organization ID.
   */
  readonly organizationId: string;
  /**
   * Optional server-resolved organization role for early RBAC fail-closed check.
   * PostgreSQL ALWAYS re-verifies live auth, membership, and role inside
   * `public.app_allocate_receipt_to_batch(...)`.
   */
  readonly actorRole?: OrganizationRole;
  readonly receiptId: string;
  readonly settlementBatchId: string;
  readonly allocatedPoisha: bigint;
  readonly requestId?: string;
  /**
   * Optional durable per-organization idempotency key (8-128 safe ASCII chars).
   * Required for all HTTP API calls to POST /api/receipt-allocations.
   */
  readonly idempotencyKey?: string;
}

export interface AllocateReceiptOptions {
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  readonly isolationLevel?: SupportedIsolationLevel;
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
  readonly provenanceClass?: "LEGACY_UNCLASSIFIED" | "SYNTHETIC_TEST";
  readonly idempotentReplay?: boolean;
}

export interface FinancialRetryOptions {
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
}

const ZERO = BigInt(0);
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 10_000;
const DEFAULT_ISOLATION_LEVEL: SupportedIsolationLevel = "READ COMMITTED";

function buildBeginSql(isolationLevel: SupportedIsolationLevel): string {
  switch (isolationLevel) {
    case "READ COMMITTED":
      return "BEGIN ISOLATION LEVEL READ COMMITTED";
    case "REPEATABLE READ":
      return "BEGIN ISOLATION LEVEL REPEATABLE READ";
    case "SERIALIZABLE":
      return "BEGIN ISOLATION LEVEL SERIALIZABLE";
    default: {
      const exhaustive: never = isolationLevel;
      throw new ReceiptAllocationError(
        "INVALID_PARAMETERS",
        `Unsupported transaction isolation level: ${String(exhaustive)}`,
      );
    }
  }
}

export function isReceiptAllocationRole(
  role: OrganizationRole | null | undefined,
): boolean {
  return roleHasPermission(role, "receipts:allocate");
}

/**
 * Translates PostgreSQL trigger, constraint, concurrency, and gateway errors
 * into sanitized domain errors without leaking internal schema or query details.
 */
export function mapDatabaseAllocationError(
  error: unknown,
): ReceiptAllocationError {
  if (error instanceof ReceiptAllocationError) {
    return error;
  }

  const pgErr = error as {
    code?: string;
    message?: string;
    constraint?: string;
  } | null;

  const pgCode = pgErr?.code ?? "";
  const rawMessage = pgErr?.message ?? "";

  if (pgCode === "40001") {
    return new ReceiptAllocationError(
      "SERIALIZATION_FAILURE",
      "A concurrent financial update occurred; please retry the operation.",
      true,
    );
  }
  if (pgCode === "40P01") {
    return new ReceiptAllocationError(
      "DEADLOCK_DETECTED",
      "A transient lock conflict occurred; please retry the operation.",
      true,
    );
  }
  if (pgCode === "55P03") {
    return new ReceiptAllocationError(
      "LOCK_TIMEOUT",
      "The financial record is busy; please retry shortly.",
      true,
    );
  }

  if (rawMessage.includes("IDEMPOTENCY_KEY_CONFLICT")) {
    return new ReceiptAllocationError(
      "IDEMPOTENCY_KEY_CONFLICT",
      "This idempotency key was already used with a different allocation payload.",
    );
  }
  if (rawMessage.includes("INVALID_IDEMPOTENCY_KEY")) {
    return new ReceiptAllocationError(
      "INVALID_IDEMPOTENCY_KEY",
      "Idempotency key must be 8-128 safe characters.",
    );
  }
  if (
    pgCode === "23505" ||
    rawMessage.includes("DUPLICATE_ACTIVE_ALLOCATION")
  ) {
    return new ReceiptAllocationError(
      "DUPLICATE_ACTIVE_ALLOCATION",
      "An active allocation already exists for this receipt and settlement batch.",
    );
  }

  if (rawMessage.includes("RECEIPT_OVER_ALLOCATION")) {
    return new ReceiptAllocationError(
      "RECEIPT_OVER_ALLOCATION",
      "Allocation exceeds remaining unallocated receipt balance.",
    );
  }
  if (rawMessage.includes("BATCH_OVER_ALLOCATION")) {
    return new ReceiptAllocationError(
      "BATCH_OVER_ALLOCATION",
      "Allocation exceeds remaining awaiting settlement confirmation balance.",
    );
  }
  if (rawMessage.includes("INVALID_ALLOCATION_AMOUNT")) {
    return new ReceiptAllocationError(
      "INVALID_ALLOCATION_AMOUNT",
      "Allocation amount must be strictly positive (> 0 poisha).",
    );
  }
  if (rawMessage.includes("INVALID_PARAMETERS")) {
    return new ReceiptAllocationError(
      "INVALID_PARAMETERS",
      "Required allocation parameters are missing or invalid.",
    );
  }
  if (
    rawMessage.includes("TENANT_CONTEXT_REQUIRED") ||
    rawMessage.includes("TENANT_CONTEXT_MISMATCH")
  ) {
    return new ReceiptAllocationError(
      "TENANT_CONTEXT_INVALID",
      "Valid transaction-scoped organization context is required.",
    );
  }
  if (
    rawMessage.includes("EMAIL_NOT_VERIFIED") ||
    rawMessage.includes("DOMAIN_IDENTITY_MISSING")
  ) {
    return new ReceiptAllocationError(
      "UNAUTHORIZED",
      "Verified authentication and mapped user identity are required.",
    );
  }
  if (rawMessage.includes("MEMBERSHIP_SUSPENDED")) {
    return new ReceiptAllocationError(
      "MEMBERSHIP_SUSPENDED",
      "Suspended organization members cannot perform financial operations.",
    );
  }
  if (
    rawMessage.includes("INSUFFICIENT_PERMISSION") ||
    rawMessage.includes("FORBIDDEN_ORGANIZATION") ||
    pgCode === "42501"
  ) {
    return new ReceiptAllocationError(
      "FORBIDDEN",
      "You do not have permission to perform this financial operation.",
    );
  }
  if (rawMessage.includes("RECEIPT_NOT_FOUND")) {
    return new ReceiptAllocationError(
      "RECEIPT_NOT_FOUND",
      "Receipt not found within the active organization.",
    );
  }
  if (rawMessage.includes("RECEIPT_NOT_RECORDED")) {
    return new ReceiptAllocationError(
      "RECEIPT_NOT_RECORDED",
      "Only RECORDED receipts can be allocated.",
    );
  }
  if (rawMessage.includes("BATCH_NOT_FOUND")) {
    return new ReceiptAllocationError(
      "BATCH_NOT_FOUND",
      "Settlement batch not found within the active organization.",
    );
  }
  if (rawMessage.includes("SYNTHETIC_RECEIPT_NOT_ALLOCATABLE")) {
    return new ReceiptAllocationError(
      "SYNTHETIC_RECEIPT_NOT_ALLOCATABLE",
      "Synthetic test receipts cannot be allocated to any settlement batch.",
    );
  }
  if (rawMessage.includes("SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE")) {
    return new ReceiptAllocationError(
      "SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE",
      "Synthetic test settlements cannot receive receipt allocations.",
    );
  }
  if (rawMessage.includes("BATCH_NON_POSITIVE_SETTLEMENT")) {
    return new ReceiptAllocationError(
      "BATCH_NON_POSITIVE_SETTLEMENT",
      "Cannot allocate a positive receipt to a non-positive settlement batch.",
    );
  }
  if (rawMessage.includes("SYNTHETIC_ALLOCATION_IMMUTABLE")) {
    return new ReceiptAllocationError(
      "SYNTHETIC_ALLOCATION_IMMUTABLE",
      "Synthetic test receipt allocations cannot be modified or reversed.",
    );
  }
  if (rawMessage.includes("CURRENCY_MISMATCH")) {
    return new ReceiptAllocationError(
      "CURRENCY_MISMATCH",
      "Receipt and settlement batch currencies must match.",
    );
  }
  if (
    rawMessage.includes("COURIER_MISMATCH") ||
    /courier_id must match/i.test(rawMessage)
  ) {
    return new ReceiptAllocationError(
      "COURIER_MISMATCH",
      "Receipt courier does not match the settlement batch courier.",
    );
  }

  return new ReceiptAllocationError(
    "FINANCIAL_INTEGRITY_ERROR",
    "The financial allocation could not be completed due to an integrity rule.",
  );
}

/**
 * Retries a financial transaction ONLY on transient PostgreSQL concurrency failures
 * (`40001` serialization failure or `40P01` deadlock). Business validation,
 * over-allocation, duplicate, and authorization errors are never retried.
 */
export async function withFinancialConcurrencyRetry<T>(
  operation: () => Promise<T>,
  options?: FinancialRetryOptions,
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(options?.maxRetries ?? 3, 5));
  const baseDelayMs = Math.max(5, options?.baseDelayMs ?? 25);

  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (error: unknown) {
      const mapped =
        error instanceof ReceiptAllocationError
          ? error
          : mapDatabaseAllocationError(error);

      if (!mapped.retryable || attempt >= maxRetries) {
        throw mapped;
      }

      attempt += 1;
      const delayMs = baseDelayMs * attempt + Math.floor(Math.random() * baseDelayMs);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * Invokes the hardened PostgreSQL `SECURITY DEFINER` financial write gateway
 * (`public.app_allocate_receipt_to_batch`) inside an explicit transaction with
 * transaction-local tenant context, timeouts, and sanitized error handling.
 *
 * Defense-in-Depth:
 * - Application layer validates bigint poisha, UUID formats, and optional pre-resolved RBAC role.
 * - PostgreSQL gateway re-verifies transaction-local `app.current_org_id`, verified `auth."user"`,
 *   active `public.users`, active organization, active `OWNER`/`ADMIN`/`FINANCE` membership,
 *   deterministic `receipts -> settlement_batches` locking, post-lock aggregate balances,
 *   and atomic `receipt_allocations` + `settlement_batches` + `audit_logs` writes.
 * - Database triggers independently enforce over-allocation and immutability invariants.
 */
export async function allocateReceiptViaSecureGateway(
  client: QueryablePgClient,
  input: SecureGatewayAllocateReceiptInput,
  options?: AllocateReceiptOptions,
): Promise<AllocateReceiptResult> {
  const authUserId = input.authUserId.trim();
  if (!authUserId) {
    throw new ReceiptAllocationError(
      "UNAUTHORIZED",
      "Verified authentication is required.",
    );
  }
  if (
    !isValidUuid(input.organizationId) ||
    !isValidUuid(input.receiptId) ||
    !isValidUuid(input.settlementBatchId)
  ) {
    throw new ReceiptAllocationError(
      "INVALID_PARAMETERS",
      "Organization, receipt, and settlement batch IDs must be valid UUIDs.",
    );
  }

  if (
    input.actorRole !== undefined &&
    !isReceiptAllocationRole(input.actorRole)
  ) {
    throw new ReceiptAllocationError(
      "FORBIDDEN",
      "Your organization role is not permitted to allocate receipts.",
    );
  }

  let allocatedPoisha: bigint;
  try {
    allocatedPoisha = assertValidPgBigIntPoisha(
      input.allocatedPoisha,
      "allocatedPoisha",
    );
  } catch {
    throw new ReceiptAllocationError(
      "INVALID_ALLOCATION_AMOUNT",
      "Allocation amount must be a valid PostgreSQL BIGINT poisha integer.",
    );
  }

  if (allocatedPoisha <= ZERO) {
    throw new ReceiptAllocationError(
      "INVALID_ALLOCATION_AMOUNT",
      "Allocation amount must be strictly positive (> 0 poisha).",
    );
  }

  const lockTimeoutMs = options?.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const statementTimeoutMs =
    options?.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
  const isolationLevel = options?.isolationLevel ?? DEFAULT_ISOLATION_LEVEL;

  await client.query(buildBeginSql(isolationLevel));
  try {
    await client.query(
      `SELECT set_config('app.current_org_id', $1, true),
              set_config('lock_timeout', $2, true),
              set_config('statement_timeout', $3, true)`,
      [input.organizationId, `${lockTimeoutMs}ms`, `${statementTimeoutMs}ms`],
    );

    const gwRes = await client.query<{
      allocation_id: string;
      audit_log_id: string;
      allocated_poisha: string;
      receipt_total_allocated_poisha: string;
      receipt_remaining_poisha: string;
      batch_total_allocated_poisha: string;
      batch_awaiting_confirmation_poisha: string;
      batch_status: "PARTIALLY_CONFIRMED" | "CONFIRMED";
      idempotent_replay: boolean;
    }>(
      `SELECT allocation_id,
              audit_log_id,
              allocated_poisha::text AS allocated_poisha,
              receipt_total_allocated_poisha::text AS receipt_total_allocated_poisha,
              receipt_remaining_poisha::text AS receipt_remaining_poisha,
              batch_total_allocated_poisha::text AS batch_total_allocated_poisha,
              batch_awaiting_confirmation_poisha::text AS batch_awaiting_confirmation_poisha,
              batch_status,
              idempotent_replay
         FROM public.app_allocate_receipt_to_batch($1, $2, $3, $4, $5, $6, $7)`,
      [
        authUserId,
        input.organizationId,
        input.receiptId,
        input.settlementBatchId,
        allocatedPoisha.toString(),
        input.requestId?.trim() || null,
        input.idempotencyKey?.trim() || null,
      ],
    );

    const row = gwRes.rows[0];
    if (!row) {
      throw new ReceiptAllocationError(
        "FINANCIAL_INTEGRITY_ERROR",
        "Financial allocation gateway returned no result.",
      );
    }

    if (options?.beforeCommitHook) {
      await options.beforeCommitHook();
    }

    await client.query("COMMIT");

    return {
      allocationId: row.allocation_id,
      auditLogId: row.audit_log_id,
      allocatedPoisha: parseDbBigIntPoisha(
        row.allocated_poisha,
        "allocated_poisha",
      ),
      receiptTotalAllocatedPoisha: parseDbBigIntPoisha(
        row.receipt_total_allocated_poisha,
        "receipt_total_allocated_poisha",
      ),
      receiptRemainingPoisha: parseDbBigIntPoisha(
        row.receipt_remaining_poisha,
        "receipt_remaining_poisha",
      ),
      batchTotalAllocatedPoisha: parseDbBigIntPoisha(
        row.batch_total_allocated_poisha,
        "batch_total_allocated_poisha",
      ),
      batchAwaitingConfirmationPoisha: parseDbBigIntPoisha(
        row.batch_awaiting_confirmation_poisha,
        "batch_awaiting_confirmation_poisha",
      ),
      batchStatus: row.batch_status,
      provenanceClass: "LEGACY_UNCLASSIFIED",
      idempotentReplay: Boolean(row.idempotent_replay),
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    if (
      error instanceof Error &&
      error.message === "INTENTIONAL_PRE_COMMIT_FAILURE"
    ) {
      throw error;
    }
    throw mapDatabaseAllocationError(error);
  }
}

/**
 * Invokes the hardened PostgreSQL `SECURITY DEFINER` synthetic receipt allocation
 * gateway (`public.app_allocate_synthetic_receipt_to_batch`) for strictly isolated
 * `SYNTHETIC_TEST <-> SYNTHETIC_TEST` allocations (Step 10C).
 *
 * Mixed-provenance (`SYNTHETIC_TEST` vs `LEGACY_UNCLASSIFIED`) and non-positive
 * settlements are permanently rejected inside PostgreSQL.
 */
export async function allocateSyntheticReceiptViaSecureGateway(
  client: QueryablePgClient,
  input: SecureGatewayAllocateReceiptInput,
  options?: AllocateReceiptOptions,
): Promise<AllocateReceiptResult> {
  const authUserId = input.authUserId.trim();
  if (!authUserId) {
    throw new ReceiptAllocationError(
      "UNAUTHORIZED",
      "Verified authentication is required.",
    );
  }
  if (
    !isValidUuid(input.organizationId) ||
    !isValidUuid(input.receiptId) ||
    !isValidUuid(input.settlementBatchId)
  ) {
    throw new ReceiptAllocationError(
      "INVALID_PARAMETERS",
      "Organization, receipt, and settlement batch IDs must be valid UUIDs.",
    );
  }

  if (
    input.actorRole !== undefined &&
    !isReceiptAllocationRole(input.actorRole)
  ) {
    throw new ReceiptAllocationError(
      "FORBIDDEN",
      "Your organization role is not permitted to allocate receipts.",
    );
  }

  let allocatedPoisha: bigint;
  try {
    allocatedPoisha = assertValidPgBigIntPoisha(
      input.allocatedPoisha,
      "allocatedPoisha",
    );
  } catch {
    throw new ReceiptAllocationError(
      "INVALID_ALLOCATION_AMOUNT",
      "Allocation amount must be a valid PostgreSQL BIGINT poisha integer.",
    );
  }

  if (allocatedPoisha <= ZERO) {
    throw new ReceiptAllocationError(
      "INVALID_ALLOCATION_AMOUNT",
      "Allocation amount must be strictly positive (> 0 poisha).",
    );
  }

  const lockTimeoutMs = options?.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const statementTimeoutMs =
    options?.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
  const isolationLevel = options?.isolationLevel ?? DEFAULT_ISOLATION_LEVEL;

  await client.query(buildBeginSql(isolationLevel));
  try {
    await client.query(
      `SELECT set_config('app.current_org_id', $1, true),
              set_config('lock_timeout', $2, true),
              set_config('statement_timeout', $3, true)`,
      [input.organizationId, `${lockTimeoutMs}ms`, `${statementTimeoutMs}ms`],
    );

    const gwRes = await client.query<{
      allocation_id: string;
      audit_log_id: string;
      allocated_poisha: string;
      receipt_total_allocated_poisha: string;
      receipt_remaining_poisha: string;
      batch_total_allocated_poisha: string;
      batch_awaiting_confirmation_poisha: string;
      batch_status: "PARTIALLY_CONFIRMED" | "CONFIRMED";
      idempotent_replay: boolean;
    }>(
      `SELECT allocation_id,
              audit_log_id,
              allocated_poisha::text AS allocated_poisha,
              receipt_total_allocated_poisha::text AS receipt_total_allocated_poisha,
              receipt_remaining_poisha::text AS receipt_remaining_poisha,
              batch_total_allocated_poisha::text AS batch_total_allocated_poisha,
              batch_awaiting_confirmation_poisha::text AS batch_awaiting_confirmation_poisha,
              batch_status,
              idempotent_replay
         FROM public.app_allocate_synthetic_receipt_to_batch($1, $2, $3, $4, $5, $6, $7)`,
      [
        authUserId,
        input.organizationId,
        input.receiptId,
        input.settlementBatchId,
        allocatedPoisha.toString(),
        input.idempotencyKey?.trim() || null,
        input.requestId?.trim() || null,
      ],
    );

    const row = gwRes.rows[0];
    if (!row) {
      throw new ReceiptAllocationError(
        "FINANCIAL_INTEGRITY_ERROR",
        "Synthetic receipt allocation gateway returned no result.",
      );
    }

    if (options?.beforeCommitHook) {
      await options.beforeCommitHook();
    }

    await client.query("COMMIT");

    return {
      allocationId: row.allocation_id,
      auditLogId: row.audit_log_id,
      allocatedPoisha: parseDbBigIntPoisha(
        row.allocated_poisha,
        "allocated_poisha",
      ),
      receiptTotalAllocatedPoisha: parseDbBigIntPoisha(
        row.receipt_total_allocated_poisha,
        "receipt_total_allocated_poisha",
      ),
      receiptRemainingPoisha: parseDbBigIntPoisha(
        row.receipt_remaining_poisha,
        "receipt_remaining_poisha",
      ),
      batchTotalAllocatedPoisha: parseDbBigIntPoisha(
        row.batch_total_allocated_poisha,
        "batch_total_allocated_poisha",
      ),
      batchAwaitingConfirmationPoisha: parseDbBigIntPoisha(
        row.batch_awaiting_confirmation_poisha,
        "batch_awaiting_confirmation_poisha",
      ),
      batchStatus: row.batch_status,
      provenanceClass: "SYNTHETIC_TEST",
      idempotentReplay: Boolean(row.idempotent_replay),
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    if (
      error instanceof Error &&
      error.message === "INTENTIONAL_PRE_COMMIT_FAILURE"
    ) {
      throw error;
    }
    throw mapDatabaseAllocationError(error);
  }
}

/**
 * Legacy direct-DML receipt allocation helper preserved for existing Step 05B.4B
 * concurrency/rollback integration tests. Direct DML writes are additionally guarded
 * by database-level triggers (`receipt_allocations_integrity_trg` and
 * `receipt_allocations_balance_guard_trg`).
 *
 * Production authenticated financial APIs (Step 07B+) must use
 * `allocateReceiptViaSecureGateway` instead of direct financial table DML.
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
  const isolationLevel = options?.isolationLevel ?? DEFAULT_ISOLATION_LEVEL;

  await client.query(buildBeginSql(isolationLevel));
  try {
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
      provenance_class: string;
    }>(
      `SELECT id, courier_id, amount_poisha::text AS amount_poisha, status, provenance_class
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

    if (receipt.provenance_class !== "LEGACY_UNCLASSIFIED") {
      throw new ReceiptAllocationError(
        "SYNTHETIC_RECEIPT_NOT_ALLOCATABLE",
        "Synthetic test receipts cannot be allocated to any settlement batch.",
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
      provenance_class: string;
    }>(
      `SELECT id,
              courier_id,
              courier_reported_settlement_poisha::text AS courier_reported_settlement_poisha,
              status,
              row_version,
              provenance_class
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

    if (batch.provenance_class !== "LEGACY_UNCLASSIFIED") {
      throw new ReceiptAllocationError(
        "SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE",
        "Synthetic test settlements cannot receive receipt allocations.",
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
    if (
      error instanceof ReceiptAllocationError ||
      (error instanceof Error &&
        error.message === "INTENTIONAL_PRE_COMMIT_FAILURE")
    ) {
      throw error;
    }
    throw mapDatabaseAllocationError(error);
  }
}
