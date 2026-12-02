import "server-only";

import type { PoolClient } from "pg";

import { isValidUuid } from "@/lib/organizations/validation";
import { checkApiRateLimit } from "@/server/api/rate-limit";
import { ApiValidationError } from "@/server/api/validation";
import {
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
  parseExactBigIntPoishaString,
} from "@/server/db/poisha";
import type { ReceiptProvenanceClass } from "@/server/services/business-reads";
import { resolveServerSyntheticImportPolicy } from "@/server/services/import-preview-policy";
import { withAuthorizedTenantTransaction } from "@/server/services/organization-context";

const ZERO = BigInt(0);
const HUNDRED = BigInt(100);
const PG_BIGINT_MAX = BigInt("9223372036854775807");

const CREATE_RATE_LIMIT = 20;
const CREATE_RATE_WINDOW_MS = 60_000;
const DETAIL_RATE_LIMIT = 180;
const DETAIL_RATE_WINDOW_MS = 60_000;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const POSITIVE_BDT_DECIMAL_PATTERN = /^(\d+)(?:\.(\d{1,2}))?$/;
const POSITIVE_INTEGER_PATTERN = /^\d+$/;

const ALLOWED_CREATE_BODY_KEYS = new Set([
  "courierId",
  "reference",
  "receivedDate",
  "amountBdt",
  "amountPoisha",
  "paymentChannel",
  "transactionRef",
  "note",
  "idempotencyKey",
]);

export const RECEIPT_PAYMENT_CHANNELS = [
  "BANK_TRANSFER",
  "MFS",
  "CASH",
  "OTHER",
] as const;

export type ReceiptPaymentChannel = (typeof RECEIPT_PAYMENT_CHANNELS)[number];

export const SYNTHETIC_RECEIPT_NOTICE =
  "SYNTHETIC TEST RECEIPT ONLY — Merchant-attested development test record. Not independent proof of bank or MFS settlement. Permanently isolated from real financial dashboard totals and blocked from settlement allocation in Step 10B.";

export const LEGACY_RECEIPT_NOTICE =
  "UNCLASSIFIED LEGACY RECORD — Pre-existing historical receipt retained for backward compatibility; not relabeled as a verified real bank or MFS deposit.";

export type ReceiptServiceErrorCode =
  | "RECEIPT_NOT_FOUND"
  | "COURIER_NOT_FOUND"
  | "COURIER_INACTIVE"
  | "DUPLICATE_RECEIPT_REFERENCE"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "RECEIPT_WRITE_FORBIDDEN"
  | "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION"
  | "SYNTHETIC_IMPORT_NOT_ENABLED"
  | "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT"
  | "CONCURRENT_MODIFICATION"
  | "LOCK_TIMEOUT";

export class ReceiptServiceError extends Error {
  readonly code: ReceiptServiceErrorCode;
  readonly statusCode: number;

  constructor(
    code: ReceiptServiceErrorCode,
    statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "ReceiptServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface CreateSyntheticReceiptResultDto {
  readonly receiptId: string;
  readonly courierId: string;
  readonly reference: string;
  readonly receivedDate: string;
  readonly currencyCode: "BDT";
  readonly amountPoisha: string;
  readonly amountBdt: string;
  readonly paymentChannel: ReceiptPaymentChannel;
  readonly transactionRef: string | null;
  readonly note: string;
  readonly status: "RECORDED";
  readonly provenanceClass: "SYNTHETIC_TEST";
  readonly isSyntheticTest: true;
  readonly eligibleForRealAllocation: false;
  readonly auditLogId: string;
  readonly createdAt: string;
  readonly idempotentReplay: boolean;
  readonly syntheticTestNotice: string;
}

export interface ReceiptAllocationLinkDto {
  readonly id: string;
  readonly settlementBatchId: string;
  readonly externalBatchRef: string;
  readonly statementDate: string;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly status: string;
  readonly createdAt: string;
}

export interface ReceiptAuditEntryDto {
  readonly id: string;
  readonly action: string;
  readonly actorUserId: string | null;
  readonly requestId: string | null;
  readonly createdAt: string;
}

export interface ReceiptDetailDto {
  readonly id: string;
  readonly courierId: string;
  readonly courierCode: string;
  readonly courierDisplayName: string;
  readonly recordedByUserId: string;
  readonly provenanceClass: ReceiptProvenanceClass;
  readonly isSyntheticTest: boolean;
  readonly eligibleForRealAllocation: boolean;
  readonly reference: string;
  readonly transactionRef: string | null;
  readonly receivedDate: string;
  readonly currencyCode: string;
  readonly amountPoisha: string;
  readonly amountBdt: string;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly unallocatedPoisha: string;
  readonly unallocatedBdt: string;
  readonly paymentChannel: string;
  readonly status: string;
  readonly note: string;
  readonly provenanceNotice: string;
  readonly createdAt: string;
  readonly reversedAt: string | null;
  readonly allocations: readonly ReceiptAllocationLinkDto[];
  readonly auditLogs: readonly ReceiptAuditEntryDto[];
}

export interface ReceiptProvenanceBucketSummary {
  readonly receiptCount: number;
  readonly recordedAmountPoisha: string | null;
  readonly recordedAmountBdt: string | null;
  readonly allocatedPoisha: string;
  readonly allocatedBdt: string;
  readonly unallocatedPoisha: string | null;
  readonly unallocatedBdt: string | null;
}

export interface ReceiptsWorkspaceOverviewDto {
  readonly syntheticSummary: ReceiptProvenanceBucketSummary;
  readonly legacySummary: ReceiptProvenanceBucketSummary;
  readonly couriers: ReadonlyArray<{
    readonly id: string;
    readonly code: string;
    readonly displayName: string;
    readonly isActive: boolean;
  }>;
}

function toIsoString(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function toNullableIsoString(val: Date | string | null): string | null {
  if (val === null || val === undefined) return null;
  return toIsoString(val);
}

function isValidIsoCalendarDate(raw: string): boolean {
  const m = ISO_DATE_PATTERN.exec(raw);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Pure exact-BigInt decimal BDT parser (zero floating-point arithmetic).
 * Accepts strictly positive strings with 0–2 fractional digits, e.g. "1500", "1500.5", "1500.50",
 * and values above Number.MAX_SAFE_INTEGER up to PostgreSQL 64-bit BIGINT max.
 */
export function parsePositiveBdtDecimalToPoisha(raw: string): bigint | null {
  const trimmed = raw.trim();
  const match = POSITIVE_BDT_DECIMAL_PATTERN.exec(trimmed);
  if (!match) return null;
  const wholePart = BigInt(match[1]!);
  const fracRaw = match[2] ?? "";
  const fracPart = BigInt(fracRaw.padEnd(2, "0"));
  const total = wholePart * HUNDRED + fracPart;
  if (total <= ZERO || total > PG_BIGINT_MAX) {
    return null;
  }
  return total;
}

function parsePositiveIntegerPoisha(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!POSITIVE_INTEGER_PATTERN.test(trimmed)) return null;
  const total = BigInt(trimmed);
  if (total <= ZERO || total > PG_BIGINT_MAX) return null;
  return total;
}

interface ParsedCreateReceiptBody {
  readonly courierId: string;
  readonly reference: string;
  readonly receivedDate: string;
  readonly amountPoisha: bigint;
  readonly paymentChannel: ReceiptPaymentChannel;
  readonly transactionRef: string | null;
  readonly note: string;
  readonly idempotencyKey: string;
}

export function validateCreateReceiptBody(
  rawBody: unknown,
  headerIdempotencyKey?: string | null,
): ParsedCreateReceiptBody {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new ApiValidationError("Request body must be a JSON object.");
  }

  const body = rawBody as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_CREATE_BODY_KEYS.has(key)) {
      throw new ApiValidationError(
        `Unexpected or untrusted field "${key}" is not permitted. Identity, status, allocated balances, and provenance are controlled exclusively by the server.`,
        {
          [key]:
            "Client-supplied identity, status, allocated amounts, or provenance fields are strictly rejected.",
        },
      );
    }
  }

  const fieldErrors: Record<string, string> = {};

  const courierId =
    typeof body.courierId === "string" ? body.courierId.trim() : "";
  if (!isValidUuid(courierId)) {
    fieldErrors.courierId = "courierId must be a valid UUID.";
  }

  const reference =
    typeof body.reference === "string" ? body.reference.trim() : "";
  if (reference.length < 3 || reference.length > 80) {
    fieldErrors.reference =
      "reference must be between 3 and 80 non-empty characters.";
  }

  const receivedDate =
    typeof body.receivedDate === "string" ? body.receivedDate.trim() : "";
  if (!isValidIsoCalendarDate(receivedDate)) {
    fieldErrors.receivedDate =
      "receivedDate must be a valid YYYY-MM-DD calendar date.";
  }

  // Exact monetary amount parsing (accepts amountBdt string and/or amountPoisha string; never JS float numbers)
  const hasBdt = body.amountBdt !== undefined && body.amountBdt !== null && body.amountBdt !== "";
  const hasPoisha =
    body.amountPoisha !== undefined &&
    body.amountPoisha !== null &&
    body.amountPoisha !== "";

  let resolvedPoisha: bigint | null = null;
  if (!hasBdt && !hasPoisha) {
    fieldErrors.amountBdt =
      "A positive monetary decimal string (amountBdt) or integer string (amountPoisha) is required.";
  } else {
    let fromBdt: bigint | null = null;
    let fromPoisha: bigint | null = null;

    if (hasBdt) {
      if (typeof body.amountBdt !== "string") {
        fieldErrors.amountBdt =
          "amountBdt must be a decimal string (e.g. '1500.50'), never a floating-point number.";
      } else {
        fromBdt = parsePositiveBdtDecimalToPoisha(body.amountBdt);
        if (fromBdt === null) {
          fieldErrors.amountBdt =
            "amountBdt must be a strictly positive BDT decimal string with up to 2 decimal places within 64-bit BIGINT poisha bounds.";
        }
      }
    }

    if (hasPoisha) {
      if (typeof body.amountPoisha !== "string") {
        fieldErrors.amountPoisha =
          "amountPoisha must be a positive integer string.";
      } else {
        fromPoisha = parsePositiveIntegerPoisha(body.amountPoisha);
        if (fromPoisha === null) {
          fieldErrors.amountPoisha =
            "amountPoisha must be a strictly positive integer string within 64-bit BIGINT bounds.";
        }
      }
    }

    if (fromBdt !== null && fromPoisha !== null && fromBdt !== fromPoisha) {
      fieldErrors.amountBdt =
        "amountBdt and amountPoisha must represent the exact same poisha amount when both are supplied.";
    } else {
      resolvedPoisha = fromBdt ?? fromPoisha;
    }
  }

  const rawChannel =
    typeof body.paymentChannel === "string"
      ? body.paymentChannel.trim().toUpperCase()
      : "";
  const paymentChannel = (
    RECEIPT_PAYMENT_CHANNELS as readonly string[]
  ).includes(rawChannel)
    ? (rawChannel as ReceiptPaymentChannel)
    : null;
  if (!paymentChannel) {
    fieldErrors.paymentChannel =
      "paymentChannel must be one of BANK_TRANSFER, MFS, CASH, or OTHER.";
  }

  let transactionRef: string | null = null;
  if (
    body.transactionRef !== undefined &&
    body.transactionRef !== null &&
    body.transactionRef !== ""
  ) {
    if (typeof body.transactionRef !== "string") {
      fieldErrors.transactionRef = "transactionRef must be a string.";
    } else {
      const t = body.transactionRef.trim();
      if (t.length > 80) {
        fieldErrors.transactionRef =
          "transactionRef must be 80 characters or fewer.";
      } else if (t.length > 0) {
        transactionRef = t;
      }
    }
  }

  let note = "";
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") {
      fieldErrors.note = "note must be a string.";
    } else {
      const n = body.note.trim();
      if (n.length > 500) {
        fieldErrors.note = "note must be 500 characters or fewer.";
      } else {
        note = n;
      }
    }
  }

  const bodyKey =
    typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  const headerKey = (headerIdempotencyKey ?? "").trim();

  if (bodyKey && headerKey && bodyKey !== headerKey) {
    fieldErrors.idempotencyKey =
      "Idempotency-Key header and body idempotencyKey must match when both are supplied.";
  }

  const resolvedKey = headerKey || bodyKey;
  if (!resolvedKey) {
    fieldErrors.idempotencyKey =
      "idempotencyKey (or Idempotency-Key header) is required.";
  } else if (!IDEMPOTENCY_KEY_PATTERN.test(resolvedKey)) {
    fieldErrors.idempotencyKey =
      "idempotencyKey must be 8-128 characters using letters, digits, '.', '_', ':', or '-'.";
  }

  if (Object.keys(fieldErrors).length > 0 || resolvedPoisha === null || !paymentChannel) {
    throw new ApiValidationError(
      "Invalid create receipt request payload.",
      fieldErrors,
    );
  }

  return {
    courierId,
    reference,
    receivedDate,
    amountPoisha: resolvedPoisha,
    paymentChannel,
    transactionRef,
    note,
    idempotencyKey: resolvedKey,
  };
}

function mapReceiptGatewayError(error: unknown): never {
  if (error instanceof ReceiptServiceError || error instanceof ApiValidationError) {
    throw error;
  }

  const pgErr = error as {
    code?: string;
    message?: string;
    constraint?: string;
  };
  const msg = pgErr?.message ?? "";

  if (
    pgErr?.code === "42501" ||
    msg.includes("RECEIPT_WRITE_FORBIDDEN") ||
    msg.includes("TENANT_CONTEXT_MISMATCH")
  ) {
    throw new ReceiptServiceError(
      "RECEIPT_WRITE_FORBIDDEN",
      403,
      "Active OWNER, ADMIN, or FINANCE membership is required to record synthetic receipts.",
    );
  }
  if (
    msg.includes("IDEMPOTENCY_KEY_CONFLICT") ||
    pgErr?.constraint === "receipts_org_idemp_uidx"
  ) {
    throw new ReceiptServiceError(
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
      "This idempotency key was already used for a different receipt payload or user.",
    );
  }
  if (
    msg.includes("DUPLICATE_RECEIPT_REFERENCE") ||
    pgErr?.constraint === "receipts_org_ref_active_uidx"
  ) {
    throw new ReceiptServiceError(
      "DUPLICATE_RECEIPT_REFERENCE",
      409,
      "An active receipt with this reference already exists in your workspace.",
    );
  }
  if (msg.includes("COURIER_NOT_FOUND")) {
    throw new ReceiptServiceError(
      "COURIER_NOT_FOUND",
      404,
      "Courier profile was not found in your active workspace.",
    );
  }
  if (msg.includes("COURIER_INACTIVE")) {
    throw new ReceiptServiceError(
      "COURIER_INACTIVE",
      409,
      "Cannot record a receipt for an inactive courier profile.",
    );
  }
  if (pgErr?.code === "40001" || pgErr?.code === "40P01") {
    throw new ReceiptServiceError(
      "CONCURRENT_MODIFICATION",
      409,
      "A concurrent update conflicted with this receipt creation. Please retry.",
    );
  }
  if (pgErr?.code === "55P03") {
    throw new ReceiptServiceError(
      "LOCK_TIMEOUT",
      503,
      "Database lock timed out while recording receipt. Please retry.",
    );
  }

  throw error;
}

export async function createSyntheticReceipt(
  requestHeaders: Headers,
  rawBody: unknown,
  headerIdempotencyKey: string | null,
  requestId: string,
): Promise<CreateSyntheticReceiptResultDto> {
  const parsed = validateCreateReceiptBody(rawBody, headerIdempotencyKey);

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "receipts:write" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:write:receipts",
        key: `${session.authUserId}:${organization.id}`,
        limit: CREATE_RATE_LIMIT,
        windowMs: CREATE_RATE_WINDOW_MS,
      });

      const syntheticPolicy = resolveServerSyntheticImportPolicy(
        organization.id,
      );
      if (!syntheticPolicy.allowed) {
        throw new ReceiptServiceError(
          syntheticPolicy.code,
          syntheticPolicy.statusCode,
          syntheticPolicy.message,
        );
      }

      try {
        const res = await client.query<{
          r_receipt_id: string;
          r_reference: string;
          r_amount_poisha: string;
          r_audit_log_id: string;
          r_created_at: Date;
          r_idempotent_replay: boolean;
        }>(
          `SELECT *
             FROM public.app_create_synthetic_receipt(
               $1::text,
               $2::uuid,
               $3::uuid,
               $4::text,
               $5::date,
               $6::bigint,
               $7::text,
               $8::text,
               $9::text,
               $10::text,
               $11::text
             )`,
          [
            session.authUserId,
            organization.id,
            parsed.courierId,
            parsed.reference,
            parsed.receivedDate,
            parsed.amountPoisha.toString(),
            parsed.paymentChannel,
            parsed.transactionRef,
            parsed.note,
            parsed.idempotencyKey,
            requestId,
          ],
        );

        const row = res.rows[0]!;
        const amount = parseDbBigIntPoisha(row.r_amount_poisha, "r_amount_poisha");

        return {
          receiptId: row.r_receipt_id,
          courierId: parsed.courierId,
          reference: row.r_reference,
          receivedDate: parsed.receivedDate,
          currencyCode: "BDT",
          amountPoisha: amount.toString(),
          amountBdt: formatExactBigIntPoishaToDecimal(amount),
          paymentChannel: parsed.paymentChannel,
          transactionRef: parsed.transactionRef,
          note: parsed.note,
          status: "RECORDED",
          provenanceClass: "SYNTHETIC_TEST",
          isSyntheticTest: true,
          eligibleForRealAllocation: false,
          auditLogId: row.r_audit_log_id,
          createdAt: toIsoString(row.r_created_at),
          idempotentReplay: row.r_idempotent_replay,
          syntheticTestNotice: SYNTHETIC_RECEIPT_NOTICE,
        };
      } catch (error: unknown) {
        mapReceiptGatewayError(error);
      }
    },
  );
}

export async function getReceiptDetail(
  requestHeaders: Headers,
  receiptId: string,
): Promise<ReceiptDetailDto> {
  const cleanId = receiptId.trim();
  if (!isValidUuid(cleanId)) {
    throw new ApiValidationError("Receipt ID must be a valid UUID.");
  }

  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "receipts:read" },
    async ({ client, organization, session }) => {
      await checkApiRateLimit({
        scope: "api:read:receipt-detail",
        key: `${session.authUserId}:${organization.id}`,
        limit: DETAIL_RATE_LIMIT,
        windowMs: DETAIL_RATE_WINDOW_MS,
      });

      const recRes = await client.query<{
        id: string;
        courier_id: string;
        courier_code: string;
        courier_display_name: string;
        recorded_by_user_id: string;
        provenance_class: ReceiptProvenanceClass;
        eligible_for_real_allocation: boolean;
        reference: string;
        transaction_ref: string | null;
        received_date: string;
        currency_code: string;
        amount_poisha: string;
        payment_channel: string;
        status: string;
        note: string;
        created_at: Date | string;
        reversed_at: Date | string | null;
      }>(
        `SELECT r.id,
                r.courier_id,
                c.code AS courier_code,
                c.display_name AS courier_display_name,
                r.recorded_by_user_id,
                r.provenance_class,
                r.eligible_for_real_allocation,
                r.reference,
                r.transaction_ref,
                r.received_date::text AS received_date,
                r.currency_code,
                r.amount_poisha::text AS amount_poisha,
                r.payment_channel,
                r.status,
                r.note,
                r.created_at,
                r.reversed_at
           FROM public.receipts AS r
           JOIN public.couriers AS c
             ON c.organization_id = r.organization_id
            AND c.id = r.courier_id
          WHERE r.organization_id = $1
            AND r.id = $2`,
        [organization.id, cleanId],
      );

      const rec = recRes.rows[0];
      if (!rec) {
        throw new ReceiptServiceError(
          "RECEIPT_NOT_FOUND",
          404,
          "Receipt was not found in your active workspace.",
        );
      }

      const [allocsRes, auditsRes] = await Promise.all([
        client.query<{
          id: string;
          settlement_batch_id: string;
          external_batch_ref: string;
          statement_date: string;
          allocated_poisha: string;
          status: string;
          created_at: Date | string;
        }>(
          `SELECT ra.id,
                  ra.settlement_batch_id,
                  b.external_batch_ref,
                  b.statement_date::text AS statement_date,
                  ra.allocated_poisha::text AS allocated_poisha,
                  ra.status,
                  ra.created_at
             FROM public.receipt_allocations AS ra
             JOIN public.settlement_batches AS b
               ON b.organization_id = ra.organization_id
              AND b.id = ra.settlement_batch_id
            WHERE ra.organization_id = $1
              AND ra.receipt_id = $2
            ORDER BY ra.created_at DESC, ra.id DESC`,
          [organization.id, cleanId],
        ),
        client.query<{
          id: string;
          action: string;
          actor_user_id: string | null;
          request_id: string | null;
          created_at: Date | string;
        }>(
          `SELECT id, action, actor_user_id, request_id, created_at
             FROM public.audit_logs
            WHERE organization_id = $1
              AND (
                (entity_type = 'receipt' AND entity_id = $2)
                OR (entity_type = 'receipt_allocation' AND after_state->>'receiptId' = $2::text)
              )
            ORDER BY created_at DESC
            LIMIT 25`,
          [organization.id, cleanId],
        ),
      ]);

      let activeAllocated = ZERO;
      const allocations: ReceiptAllocationLinkDto[] = allocsRes.rows.map((a) => {
        const amt = parseDbBigIntPoisha(a.allocated_poisha, "allocated_poisha");
        if (a.status === "ACTIVE") activeAllocated += amt;
        return {
          id: a.id,
          settlementBatchId: a.settlement_batch_id,
          externalBatchRef: a.external_batch_ref,
          statementDate: a.statement_date,
          allocatedPoisha: amt.toString(),
          allocatedBdt: formatExactBigIntPoishaToDecimal(amt),
          status: a.status,
          createdAt: toIsoString(a.created_at),
        };
      });

      const amount = parseDbBigIntPoisha(rec.amount_poisha, "amount_poisha");
      const unallocated = amount - activeAllocated;
      const isSyntheticTest = rec.provenance_class === "SYNTHETIC_TEST";

      return {
        id: rec.id,
        courierId: rec.courier_id,
        courierCode: rec.courier_code,
        courierDisplayName: rec.courier_display_name,
        recordedByUserId: rec.recorded_by_user_id,
        provenanceClass: rec.provenance_class,
        isSyntheticTest,
        eligibleForRealAllocation: rec.eligible_for_real_allocation,
        reference: rec.reference,
        transactionRef: rec.transaction_ref,
        receivedDate: rec.received_date,
        currencyCode: rec.currency_code.trim(),
        amountPoisha: amount.toString(),
        amountBdt: formatExactBigIntPoishaToDecimal(amount),
        allocatedPoisha: activeAllocated.toString(),
        allocatedBdt: formatExactBigIntPoishaToDecimal(activeAllocated),
        unallocatedPoisha: unallocated.toString(),
        unallocatedBdt: formatExactBigIntPoishaToDecimal(unallocated),
        paymentChannel: rec.payment_channel,
        status: rec.status,
        note: rec.note,
        provenanceNotice: isSyntheticTest
          ? SYNTHETIC_RECEIPT_NOTICE
          : LEGACY_RECEIPT_NOTICE,
        createdAt: toIsoString(rec.created_at),
        reversedAt: toNullableIsoString(rec.reversed_at),
        allocations,
        auditLogs: auditsRes.rows.map((a) => ({
          id: a.id,
          action: a.action,
          actorUserId: a.actor_user_id,
          requestId: a.request_id,
          createdAt: toIsoString(a.created_at),
        })),
      };
    },
  );
}

async function queryReceiptBucket(
  client: PoolClient,
  organizationId: string,
  provenanceClass: ReceiptProvenanceClass,
): Promise<ReceiptProvenanceBucketSummary> {
  const [recRes, allocRes] = await Promise.all([
    client.query<{ receipt_count: number; amount_poisha: string }>(
      `SELECT count(*)::int AS receipt_count,
              COALESCE(SUM(amount_poisha::numeric), 0)::text AS amount_poisha
         FROM public.receipts
        WHERE organization_id = $1
          AND status = 'RECORDED'
          AND provenance_class = $2`,
      [organizationId, provenanceClass],
    ),
    client.query<{ allocated_poisha: string }>(
      `SELECT COALESCE(SUM(ra.allocated_poisha::numeric), 0)::text AS allocated_poisha
         FROM public.receipt_allocations AS ra
         JOIN public.receipts AS r
           ON r.organization_id = ra.organization_id
          AND r.id = ra.receipt_id
        WHERE ra.organization_id = $1
          AND ra.status = 'ACTIVE'
          AND r.provenance_class = $2`,
      [organizationId, provenanceClass],
    ),
  ]);

  const receiptCount = recRes.rows[0]?.receipt_count ?? 0;
  const recorded =
    receiptCount > 0
      ? parseExactBigIntPoishaString(
          recRes.rows[0]!.amount_poisha,
          "amount_poisha",
        )
      : null;
  const allocated = parseExactBigIntPoishaString(
    allocRes.rows[0]?.allocated_poisha ?? "0",
    "allocated_poisha",
  );
  const unallocated = recorded !== null ? recorded - allocated : null;

  return {
    receiptCount,
    recordedAmountPoisha: recorded !== null ? recorded.toString() : null,
    recordedAmountBdt:
      recorded !== null ? formatExactBigIntPoishaToDecimal(recorded) : null,
    allocatedPoisha: allocated.toString(),
    allocatedBdt: formatExactBigIntPoishaToDecimal(allocated),
    unallocatedPoisha: unallocated !== null ? unallocated.toString() : null,
    unallocatedBdt:
      unallocated !== null ? formatExactBigIntPoishaToDecimal(unallocated) : null,
  };
}

export async function getReceiptsWorkspaceOverview(
  requestHeaders: Headers,
): Promise<ReceiptsWorkspaceOverviewDto> {
  return withAuthorizedTenantTransaction(
    requestHeaders,
    { requiredPermission: "receipts:read" },
    async ({ client, organization }) => {
      const [syntheticSummary, legacySummary, couriersRes] = await Promise.all([
        queryReceiptBucket(client, organization.id, "SYNTHETIC_TEST"),
        queryReceiptBucket(client, organization.id, "LEGACY_UNCLASSIFIED"),
        client.query<{
          id: string;
          code: string;
          display_name: string;
          is_active: boolean;
        }>(
          `SELECT id, code, display_name, is_active
             FROM public.couriers
            WHERE organization_id = $1
            ORDER BY display_name ASC`,
          [organization.id],
        ),
      ]);

      return {
        syntheticSummary,
        legacySummary,
        couriers: couriersRes.rows.map((c) => ({
          id: c.id,
          code: c.code,
          displayName: c.display_name,
          isActive: c.is_active,
        })),
      };
    },
  );
}
