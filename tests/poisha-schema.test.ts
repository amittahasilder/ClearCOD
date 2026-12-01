import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PG_BIGINT_MAX,
  PG_BIGINT_MIN,
  assertValidPgBigIntPoisha,
  bigIntPoishaToSafeNumber,
  calculateItemExpectedNetBigIntPoisha,
  formatBigIntPoishaToDecimal,
  formatExactBigIntPoishaToDecimal,
  parseDbBigIntPoisha,
  parseDecimalBdtToBigIntPoisha,
  parseExactBigIntPoishaString,
  safeNumberPoishaToBigInt,
} from "../src/server/db/poisha.ts";
import {
  ApiValidationError,
  escapeSqlLikePattern,
  parseAllowlistedSort,
  parseOptionalDateRange,
  parsePagination,
  validateReceiptAllocationRequest,
} from "../src/server/api/validation.ts";
import {
  ENFORCED_PERMISSIONS,
  FUTURE_RESERVED_PERMISSIONS,
  roleHasPermission,
} from "../src/lib/rbac/permissions.ts";
import {
  validateCreateCourierRequest,
  validateCreateShipmentRequest,
  validateTransitionShipmentStatusRequest,
  validateUpdateCourierRequest,
  validateUpdateShipmentRequest,
} from "../src/lib/logistics/validation.ts";
import {
  parseBdtFormInputToPoishaString,
  validateCancelOrderRequest,
  validateCreateOrderRequest,
  validateUpdateOrderRequest,
} from "../src/lib/orders/validation.ts";
import * as schema from "../src/server/db/schema.ts";
import {
  isReceiptAllocationRole,
  mapDatabaseAllocationError,
  ReceiptAllocationError,
  withFinancialConcurrencyRetry,
} from "../src/server/services/receipt-allocation.ts";

test("parses and formats PostgreSQL BIGINT poisha across positive, zero, negative, and >MAX_SAFE_INTEGER bounds", () => {
  assert.equal(parseDbBigIntPoisha("283000"), BigInt(283_000));
  assert.equal(parseDbBigIntPoisha("-3000"), BigInt(-3_000));
  assert.equal(parseDbBigIntPoisha(BigInt(0)), BigInt(0));
  assert.equal(parseDbBigIntPoisha(101_000), BigInt(101_000));

  // Supports full 64-bit PostgreSQL BIGINT range above JS Number.MAX_SAFE_INTEGER
  const largePoisha = BigInt("900000000000000050");
  assert.equal(parseDbBigIntPoisha(largePoisha.toString()), largePoisha);
  assert.equal(formatBigIntPoishaToDecimal(largePoisha), "9000000000000000.50");
  assert.equal(formatBigIntPoishaToDecimal(PG_BIGINT_MAX), "92233720368547758.07");
  assert.equal(formatBigIntPoishaToDecimal(PG_BIGINT_MIN), "-92233720368547758.08");

  assert.throws(
    () => assertValidPgBigIntPoisha(PG_BIGINT_MAX + BigInt(1)),
    RangeError,
  );
  assert.throws(
    () => assertValidPgBigIntPoisha(PG_BIGINT_MIN - BigInt(1)),
    RangeError,
  );
  assert.throws(() => parseDbBigIntPoisha("12.34"), TypeError);
  assert.throws(() => parseDbBigIntPoisha(12.5), TypeError);
});

test("parses unsigned and signed BDT decimal strings without floating-point arithmetic", () => {
  assert.equal(parseDecimalBdtToBigIntPoisha("1010"), BigInt(101_000));
  assert.equal(parseDecimalBdtToBigIntPoisha("19.99"), BigInt(1_999));
  assert.equal(parseDecimalBdtToBigIntPoisha("500.5"), BigInt(50_050));
  assert.equal(parseDecimalBdtToBigIntPoisha("0.00"), BigInt(0));

  // Reject negative values unless explicitly permitted (e.g. adjustments or negative net settlements)
  assert.throws(() => parseDecimalBdtToBigIntPoisha("-30.00"), TypeError);
  assert.equal(
    parseDecimalBdtToBigIntPoisha("-30.00", { allowNegative: true }),
    BigInt(-3_000),
  );
  assert.equal(
    parseDecimalBdtToBigIntPoisha("-0.00", { allowNegative: true }),
    BigInt(0),
  );

  // Reject commas, >2 decimals, scientific notation
  assert.throws(() => parseDecimalBdtToBigIntPoisha("1,010"), TypeError);
  assert.throws(() => parseDecimalBdtToBigIntPoisha("10.125"), TypeError);
  assert.throws(() => parseDecimalBdtToBigIntPoisha("1e3"), TypeError);
});

test("bridges bigint poisha and safe JS numbers with explicit overflow protection", () => {
  assert.equal(bigIntPoishaToSafeNumber(BigInt(283_000)), 283_000);
  assert.equal(safeNumberPoishaToBigInt(283_000), BigInt(283_000));

  const aboveSafeInt = BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1);
  assert.throws(() => bigIntPoishaToSafeNumber(aboveSafeInt), RangeError);
  assert.throws(() => safeNumberPoishaToBigInt(12.34), TypeError);
});

test("computes expected item net poisha supporting negative nets and signed adjustments", () => {
  // Standard delivered item: BDT 1,000 COD - BDT 60 delivery = BDT 940
  const deliveredNet = calculateItemExpectedNetBigIntPoisha({
    expectedCodPoisha: BigInt(100_000),
    expectedDeliveryChargePoisha: BigInt(6_000),
    expectedReturnChargePoisha: BigInt(0),
    expectedOtherChargePoisha: BigInt(0),
    expectedAdjustmentPoisha: BigInt(0),
  });
  assert.equal(deliveredNet, BigInt(94_000));

  // Returned item: BDT 0 COD - BDT 30 return fee = -BDT 30
  const returnedNet = calculateItemExpectedNetBigIntPoisha({
    expectedCodPoisha: BigInt(0),
    expectedDeliveryChargePoisha: BigInt(0),
    expectedReturnChargePoisha: BigInt(3_000),
    expectedOtherChargePoisha: BigInt(0),
    expectedAdjustmentPoisha: BigInt(0),
  });
  assert.equal(returnedNet, BigInt(-3_000));
  assert.equal(formatBigIntPoishaToDecimal(returnedNet), "-30.00");

  // Signed adjustment credit (+BDT 15) and other fee (BDT 5)
  const adjustedNet = calculateItemExpectedNetBigIntPoisha({
    expectedCodPoisha: BigInt(200_000),
    expectedDeliveryChargePoisha: BigInt(8_000),
    expectedReturnChargePoisha: BigInt(0),
    expectedOtherChargePoisha: BigInt(500),
    expectedAdjustmentPoisha: BigInt(1_500),
  });
  assert.equal(adjustedNet, BigInt(193_000));
});

test("exports all 12 documented MVP Drizzle schema tables", () => {
  const expectedExports = [
    "users",
    "organizations",
    "organizationMemberships",
    "couriers",
    "importRecords",
    "orders",
    "shipments",
    "settlementBatches",
    "settlementItems",
    "receipts",
    "receiptAllocations",
    "auditLogs",
  ] as const;

  for (const key of expectedExports) {
    assert.ok(key in schema, `Missing Drizzle table export: ${key}`);
  }
});

test("generated SQL migrations enforce tenant-safe FKs, RESTRICT deletes, RLS, and audit immutability", () => {
  const initialSql = readFileSync(
    "drizzle/migrations/0000_initial_clearcod_schema.sql",
    "utf8",
  );
  const hardeningSql = readFileSync(
    "drizzle/migrations/0001_rls_and_security_hardening.sql",
    "utf8",
  );

  // No CASCADE deletes on financial schema
  assert.equal(/ON DELETE cascade/i.test(initialSql), false);
  assert.match(initialSql, /ON DELETE restrict/i);

  // Composite tenant FKs present
  assert.match(initialSql, /FOREIGN KEY \("organization_id","courier_id"\)/);
  assert.match(initialSql, /FOREIGN KEY \("organization_id","settlement_batch_id"\)/);
  assert.match(initialSql, /FOREIGN KEY \("organization_id","receipt_id"\)/);
  assert.match(initialSql, /FOREIGN KEY \("organization_id","uploaded_by_user_id"\)/);

  // Partial unique indexes preventing duplicate imports, duplicate receipts, duplicate allocations
  assert.match(initialSql, /CREATE UNIQUE INDEX "import_records_dedupe_uidx"/);
  assert.match(initialSql, /CREATE UNIQUE INDEX "receipts_org_ref_active_uidx"/);
  assert.match(initialSql, /CREATE UNIQUE INDEX "receipt_allocations_active_pair_uidx"/);

  // RLS + FORCE RLS + fail-closed function + append-only audit trigger
  assert.match(hardeningSql, /CREATE OR REPLACE FUNCTION public\.app_current_org_id\(\)/);
  assert.match(hardeningSql, /ALTER TABLE public\.settlement_batches ENABLE ROW LEVEL SECURITY/);
  assert.match(hardeningSql, /ALTER TABLE public\.settlement_batches FORCE ROW LEVEL SECURITY/);
  assert.match(hardeningSql, /CREATE TRIGGER audit_logs_immutable_trg/);
  assert.match(hardeningSql, /CREATE TRIGGER receipt_allocations_integrity_trg/);

  // Zero hardcoded credentials in migration SQL
  assert.equal(/postgres(?:ql)?:\/\//i.test(initialSql + hardeningSql), false);
});

test("migrations 0008 and 0009 enforce database-level over-allocation guards, immutability, safe search_path, and PUBLIC revocation", () => {
  const rowVersionSql = readFileSync(
    "drizzle/migrations/0008_receipt_row_version.sql",
    "utf8",
  );
  const financialSql = readFileSync(
    "drizzle/migrations/0009_financial_integrity_and_write_gateway.sql",
    "utf8",
  );

  assert.match(rowVersionSql, /ADD COLUMN "row_version" integer DEFAULT 1 NOT NULL/);
  assert.match(rowVersionSql, /receipts_row_version_chk/);

  // No-delete triggers on financial ledger tables
  assert.match(financialSql, /CREATE TRIGGER receipts_no_delete_trg/);
  assert.match(financialSql, /CREATE TRIGGER settlement_batches_no_delete_trg/);
  assert.match(financialSql, /CREATE TRIGGER receipt_allocations_no_delete_trg/);

  // Database-level balance and parent mutation guards
  assert.match(financialSql, /CREATE TRIGGER receipt_allocations_balance_guard_trg/);
  assert.match(financialSql, /CREATE TRIGGER receipts_financial_integrity_trg/);
  assert.match(financialSql, /CREATE TRIGGER settlement_batches_financial_integrity_trg/);
  assert.match(financialSql, /CREATE OR REPLACE FUNCTION public\.app_allocate_receipt_to_batch/);

  // Safe search_path (pg_temp last), no dynamic SQL EXECUTE statements, PUBLIC revoked
  assert.match(financialSql, /SET search_path = pg_catalog, pg_temp/);
  assert.equal(/\bEXECUTE\s+(?!FUNCTION\b|PROCEDURE\b)/i.test(financialSql), false);
  assert.match(
    financialSql,
    /REVOKE ALL ON FUNCTION public\.app_allocate_receipt_to_batch\(text, uuid, uuid, uuid, bigint, text\) FROM PUBLIC/,
  );
  assert.equal(/postgres(?:ql)?:\/\//i.test(rowVersionSql + financialSql), false);
});

test("receipt allocation RBAC, sanitized error mapping, and bounded concurrency retry behave safely offline", async () => {
  assert.equal(isReceiptAllocationRole("OWNER"), true);
  assert.equal(isReceiptAllocationRole("ADMIN"), true);
  assert.equal(isReceiptAllocationRole("FINANCE"), true);
  assert.equal(isReceiptAllocationRole("OPERATIONS"), false);
  assert.equal(isReceiptAllocationRole("VIEWER"), false);
  assert.equal(isReceiptAllocationRole(null), false);

  const serErr = mapDatabaseAllocationError({ code: "40001", message: "could not serialize access" });
  assert.equal(serErr.code, "SERIALIZATION_FAILURE");
  assert.equal(serErr.retryable, true);

  const deadErr = mapDatabaseAllocationError({ code: "40P01", message: "deadlock detected" });
  assert.equal(deadErr.code, "DEADLOCK_DETECTED");
  assert.equal(deadErr.retryable, true);

  const overErr = mapDatabaseAllocationError({ code: "P0001", message: "RECEIPT_OVER_ALLOCATION: secret detail" });
  assert.equal(overErr.code, "RECEIPT_OVER_ALLOCATION");
  assert.equal(overErr.retryable, false);
  assert.equal(overErr.message.includes("secret detail"), false);

  // Retries transient 40001 and succeeds on attempt 3
  let attempts = 0;
  const recovered = await withFinancialConcurrencyRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        throw { code: "40001", message: "could not serialize access" };
      }
      return "COMMITTED";
    },
    { maxRetries: 3, baseDelayMs: 5 },
  );
  assert.equal(recovered, "COMMITTED");
  assert.equal(attempts, 3);

  // Never retries non-retryable business over-allocation error
  let businessAttempts = 0;
  await assert.rejects(
    () =>
      withFinancialConcurrencyRetry(
        async () => {
          businessAttempts += 1;
          throw new ReceiptAllocationError("RECEIPT_OVER_ALLOCATION", "Over allocated");
        },
        { maxRetries: 3, baseDelayMs: 5 },
      ),
    (err: unknown) =>
      err instanceof ReceiptAllocationError && err.code === "RECEIPT_OVER_ALLOCATION",
  );
  assert.equal(businessAttempts, 1);
});

test("migrations 0010 and 0011 enforce durable idempotency, permission synchronization, and zero dynamic SQL", () => {
  const mig0010 = readFileSync(
    "drizzle/migrations/0010_allocation_idempotency.sql",
    "utf8",
  );
  const mig0011 = readFileSync(
    "drizzle/migrations/0011_gateway_idempotency_and_permission_sync.sql",
    "utf8",
  );

  assert.match(mig0010, /ADD COLUMN "idempotency_key" text/);
  assert.match(mig0010, /ADD COLUMN "idempotency_payload_hash" text/);
  assert.match(mig0010, /ADD COLUMN "idempotency_response" jsonb/);
  assert.match(mig0010, /receipt_allocations_org_idemp_uidx/);

  assert.match(mig0011, /pg_catalog\.sha256/);
  assert.match(mig0011, /pg_advisory_xact_lock_shared/);
  assert.match(mig0011, /clearcod:org-team:/);
  assert.match(mig0011, /FOR KEY SHARE/);
  assert.match(mig0011, /IDEMPOTENCY_KEY_CONFLICT/);
  assert.match(mig0011, /SET search_path = pg_catalog, pg_temp/);
  const mig0011NoComments = mig0011.replace(/--.*$/gm, "");
  assert.equal(/\bEXECUTE\s+(?!FUNCTION\b|PROCEDURE\b)/i.test(mig0011NoComments), false);
  assert.match(
    mig0011,
    /REVOKE ALL ON FUNCTION public\.app_allocate_receipt_to_batch\(text, uuid, uuid, uuid, bigint, text, text\) FROM PUBLIC/,
  );
  assert.equal(/postgres(?:ql)?:\/\//i.test(mig0010 + mig0011), false);
});

test("Step 07B API validators, large-bigint decimal serialization, and business RBAC enforce strict boundaries offline", () => {
  // Large monetary sum beyond Number.MAX_SAFE_INTEGER serializes without precision loss
  const hugePoisha = parseExactBigIntPoishaString("1801439850948199805");
  assert.equal(
    formatExactBigIntPoishaToDecimal(hugePoisha),
    "18014398509481998.05",
  );
  assert.equal(
    formatExactBigIntPoishaToDecimal(BigInt("-900719925474099905")),
    "-9007199254740999.05",
  );

  // Pagination & date range bounds
  assert.deepEqual(parsePagination(new URLSearchParams("page=2&limit=25")), {
    page: 2,
    limit: 25,
    offset: 25,
  });
  assert.throws(
    () => parsePagination(new URLSearchParams("page=0")),
    ApiValidationError,
  );
  assert.throws(
    () => parsePagination(new URLSearchParams("limit=101")),
    ApiValidationError,
  );
  assert.throws(
    () => parseOptionalDateRange(new URLSearchParams("dateFrom=2026-02-30")),
    ApiValidationError,
  );
  assert.throws(
    () =>
      parseOptionalDateRange(
        new URLSearchParams("dateFrom=2026-11-20&dateTo=2026-11-10"),
      ),
    ApiValidationError,
  );
  assert.throws(
    () =>
      parseAllowlistedSort(
        new URLSearchParams("sortBy=password_hash"),
        ["createdAt", "orderDate"] as const,
        "createdAt",
      ),
    ApiValidationError,
  );
  assert.equal(escapeSqlLikePattern("100%_test\\a"), "100\\%\\_test\\\\a");

  // Receipt allocation payload validation
  const valid = validateReceiptAllocationRequest({
    receiptId: "11111111-1111-4111-8111-111111111111",
    settlementBatchId: "22222222-2222-4222-8222-222222222222",
    allocatedPoisha: "900719925474099900",
    idempotencyKey: "idem-key-123456",
  });
  assert.equal(valid.allocatedPoisha, BigInt("900719925474099900"));

  // Rejects numeric floats, zero, negative, and short idempotency keys
  assert.throws(
    () =>
      validateReceiptAllocationRequest({
        receiptId: "11111111-1111-4111-8111-111111111111",
        settlementBatchId: "22222222-2222-4222-8222-222222222222",
        allocatedPoisha: 1000,
        idempotencyKey: "idem-key-123456",
      }),
    ApiValidationError,
  );
  assert.throws(
    () =>
      validateReceiptAllocationRequest({
        receiptId: "11111111-1111-4111-8111-111111111111",
        settlementBatchId: "22222222-2222-4222-8222-222222222222",
        allocatedPoisha: "0",
        idempotencyKey: "idem-key-123456",
      }),
    ApiValidationError,
  );
  assert.throws(
    () =>
      validateReceiptAllocationRequest({
        receiptId: "11111111-1111-4111-8111-111111111111",
        settlementBatchId: "22222222-2222-4222-8222-222222222222",
        allocatedPoisha: "1000",
        idempotencyKey: "short",
      }),
    ApiValidationError,
  );

  // Active Step 07B/07C RBAC policy
  assert.ok(ENFORCED_PERMISSIONS.includes("receipts:allocate"));
  assert.ok(ENFORCED_PERMISSIONS.includes("orders:write"));
  assert.ok(ENFORCED_PERMISSIONS.includes("receipts:write"));
  assert.equal(FUTURE_RESERVED_PERMISSIONS.length, 0);
  assert.equal(roleHasPermission("OWNER", "receipts:allocate"), true);
  assert.equal(roleHasPermission("ADMIN", "receipts:allocate"), true);
  assert.equal(roleHasPermission("FINANCE", "receipts:allocate"), true);
  assert.equal(roleHasPermission("OPERATIONS", "receipts:allocate"), false);
  assert.equal(roleHasPermission("OPERATIONS", "settlements:read"), false);
  assert.equal(roleHasPermission("OPERATIONS", "receipts:read"), false);
  assert.equal(roleHasPermission("OPERATIONS", "reports:financial:read"), false);
  assert.equal(roleHasPermission("OPERATIONS", "orders:read"), true);
  assert.equal(roleHasPermission("OPERATIONS", "orders:write"), true);
  assert.equal(roleHasPermission("OWNER", "orders:write"), true);
  assert.equal(roleHasPermission("ADMIN", "orders:write"), true);
  assert.equal(roleHasPermission("FINANCE", "orders:write"), false);
  assert.equal(roleHasPermission("VIEWER", "orders:write"), false);
  assert.equal(roleHasPermission("OPERATIONS", "shipments:read"), true);
  assert.equal(roleHasPermission("VIEWER", "reports:financial:read"), true);
  assert.equal(roleHasPermission("VIEWER", "receipts:allocate"), false);
});

test("Step 07C order validation enforces exact poisha strings, strict allowlists against mass assignment, and valid lifecycle payloads", () => {
  // Valid create with >MAX_SAFE_INTEGER poisha
  const created = validateCreateOrderRequest(
    {
      externalOrderRef: "  ORD-2026-0001  ",
      orderDate: "2026-11-29",
      expectedCodPoisha: "900719925474099905",
      customerName: "  Nadia Rahman ",
      customerPhone: "+880 1711-000111",
      notes: "Deliver before 6pm",
      idempotencyKey: "order-create-key-0001",
    },
    null,
  );
  assert.equal(created.externalOrderRef, "ORD-2026-0001");
  assert.equal(created.expectedCodPoisha, BigInt("900719925474099905"));
  assert.equal(created.customerName, "Nadia Rahman");
  assert.equal(created.idempotencyKey, "order-create-key-0001");

  // Header idempotency key supported and mismatch rejected
  const fromHeader = validateCreateOrderRequest(
    {
      externalOrderRef: "ORD-HDR-1",
      orderDate: "2026-11-29",
      expectedCodPoisha: "0",
    },
    "header-idem-key-0001",
  );
  assert.equal(fromHeader.expectedCodPoisha, BigInt(0));
  assert.equal(fromHeader.idempotencyKey, "header-idem-key-0001");

  assert.throws(
    () =>
      validateCreateOrderRequest(
        {
          externalOrderRef: "ORD-MISMATCH",
          orderDate: "2026-11-29",
          expectedCodPoisha: "10000",
          idempotencyKey: "body-key-12345678",
        },
        "header-key-98765432",
      ),
    ApiValidationError,
  );

  // Rejects mass assignment of protected tenant/identity/lifecycle fields
  for (const forbidden of [
    { organizationId: "11111111-1111-4111-8111-111111111111" },
    { createdByUserId: "22222222-2222-4222-8222-222222222222" },
    { orderStatus: "FULFILLED" },
    { rowVersion: 99 },
    { role: "OWNER" },
  ]) {
    assert.throws(
      () =>
        validateCreateOrderRequest({
          externalOrderRef: "ORD-MASS-ASSIGN",
          orderDate: "2026-11-29",
          expectedCodPoisha: "150000",
          idempotencyKey: "mass-assign-key-0001",
          ...forbidden,
        }),
      ApiValidationError,
    );
  }

  // Rejects numeric floats, negative strings, decimal strings, invalid dates
  for (const badCod of [1500, "-100", "150.50", "999999999999999999999"]) {
    assert.throws(
      () =>
        validateCreateOrderRequest({
          externalOrderRef: "ORD-BAD-COD",
          orderDate: "2026-11-29",
          expectedCodPoisha: badCod,
          idempotencyKey: "bad-cod-key-0001",
        }),
      ApiValidationError,
    );
  }

  assert.throws(
    () =>
      validateCreateOrderRequest({
        externalOrderRef: "ORD-BAD-DATE",
        orderDate: "2026-02-30",
        expectedCodPoisha: "10000",
        idempotencyKey: "bad-date-key-0001",
      }),
    ApiValidationError,
  );

  // Update validation requires rowVersion + at least one mutable field, rejects mass assignment
  const updated = validateUpdateOrderRequest({
    rowVersion: 1,
    customerName: "",
    orderStatus: "FULFILLED",
  });
  assert.equal(updated.rowVersion, 1);
  assert.equal(updated.customerNameSet, true);
  assert.equal(updated.customerName, null);
  assert.equal(updated.orderStatus, "FULFILLED");

  assert.throws(() => validateUpdateOrderRequest({ rowVersion: 1 }), ApiValidationError);
  assert.throws(
    () =>
      validateUpdateOrderRequest({
        rowVersion: 1,
        organizationId: "11111111-1111-4111-8111-111111111111",
        notes: "hack",
      }),
    ApiValidationError,
  );

  // Cancel validation
  const cancelled = validateCancelOrderRequest({
    rowVersion: 2,
    reason: "Customer cancelled before dispatch",
  });
  assert.equal(cancelled.rowVersion, 2);
  assert.equal(cancelled.reason, "Customer cancelled before dispatch");
  assert.throws(() => validateCancelOrderRequest({ rowVersion: 0 }), ApiValidationError);

  // Exact decimal BDT form parser -> poisha string (no IEEE-754 rounding)
  assert.equal(parseBdtFormInputToPoishaString("1450.50"), "145050");
  assert.equal(parseBdtFormInputToPoishaString("9007199254740999.05"), "900719925474099905");
  assert.equal(parseBdtFormInputToPoishaString("0"), "0");
  assert.equal(parseBdtFormInputToPoishaString("-5.00"), null);
  assert.equal(parseBdtFormInputToPoishaString("12.345"), null);
});

test("Step 07C order migrations 0013 and 0014 enforce immutable delete protection, integrity triggers, and safe SECURITY DEFINER search_path", () => {
  const m0013 = readFileSync("drizzle/migrations/0013_orders_management_fields.sql", "utf8");
  const m0014 = readFileSync("drizzle/migrations/0014_orders_write_gateway_security.sql", "utf8");

  assert.match(m0013, /orders_org_external_ref_lower_uidx/i);
  assert.match(m0013, /orders_org_idemp_uidx/i);
  assert.match(m0013, /orders_row_version_chk/i);

  // Strip SQL line comments before asserting zero dynamic EXECUTE
  const stripped0014 = m0014.replace(/--.*$/gm, "");
  assert.doesNotMatch(stripped0014, /\bEXECUTE\s+(?!FUNCTION\b|PROCEDURE\b)/i);
  assert.match(m0014, /orders_no_delete_trg/i);
  assert.match(m0014, /orders_integrity_trg/i);
  assert.match(m0014, /app_create_order/i);
  assert.match(m0014, /app_update_order/i);
  assert.match(m0014, /app_cancel_order/i);
  assert.match(m0014, /SET search_path = pg_catalog, pg_temp/i);
  assert.match(m0014, /pg_advisory_xact_lock_shared/i);
  assert.match(m0014, /clearcod:order-idemp:/i);
  assert.match(m0014, /clearcod_order_definer/i);
});

test("Step 07D RBAC policy, courier/shipment validation allowlists, and migrations 0015/0016 enforce strict security boundaries offline", () => {
  // RBAC permissions activated in Step 07D
  assert.ok(ENFORCED_PERMISSIONS.includes("couriers:read"));
  assert.ok(ENFORCED_PERMISSIONS.includes("couriers:write"));
  assert.ok(ENFORCED_PERMISSIONS.includes("shipments:write"));
  assert.ok(!FUTURE_RESERVED_PERMISSIONS.includes("shipments:write" as never));

  assert.equal(roleHasPermission("OWNER", "couriers:write"), true);
  assert.equal(roleHasPermission("ADMIN", "couriers:write"), true);
  assert.equal(roleHasPermission("OPERATIONS", "couriers:write"), false);
  assert.equal(roleHasPermission("FINANCE", "couriers:write"), false);
  assert.equal(roleHasPermission("VIEWER", "couriers:write"), false);

  assert.equal(roleHasPermission("OWNER", "shipments:write"), true);
  assert.equal(roleHasPermission("ADMIN", "shipments:write"), true);
  assert.equal(roleHasPermission("OPERATIONS", "shipments:write"), true);
  assert.equal(roleHasPermission("FINANCE", "shipments:write"), false);
  assert.equal(roleHasPermission("VIEWER", "shipments:write"), false);

  for (const r of ["OWNER", "ADMIN", "FINANCE", "OPERATIONS", "VIEWER"] as const) {
    assert.equal(roleHasPermission(r, "couriers:read"), true);
  }

  // Courier validation + anti-mass-assignment
  const c = validateCreateCourierRequest({
    code: " steadfast_bd ",
    displayName: " Steadfast Courier ",
    merchantAccountRef: "M-1042",
  });
  assert.equal(c.code, "STEADFAST_BD");
  assert.equal(c.displayName, "Steadfast Courier");
  assert.throws(
    () =>
      validateCreateCourierRequest({
        code: "REDX",
        displayName: "RedX",
        apiKey: "secret-should-fail",
      }),
    ApiValidationError,
  );
  assert.throws(
    () =>
      validateUpdateCourierRequest({
        rowVersion: 1,
        organizationId: "11111111-1111-4111-8111-111111111111",
        isActive: false,
      }),
    ApiValidationError,
  );

  // Shipment creation/update/transition validation + anti-mass-assignment
  const s = validateCreateShipmentRequest(
    {
      orderId: "11111111-1111-4111-8111-111111111111",
      courierId: "22222222-2222-4222-8222-222222222222",
      consignmentId: "  SF-90001  ",
      dispatchDate: "2026-11-29",
      routeZone: "Dhaka Metro",
      note: "Manual dispatch",
    },
    "ship-idem-key-0001",
  );
  assert.equal(s.consignmentId, "SF-90001");
  assert.equal(s.idempotencyKey, "ship-idem-key-0001");

  // Rejects client COD overrides, status spoofing, dataSource spoofing on shipment create
  for (const forbidden of [
    { codCollectedPoisha: "50000" },
    { status: "DELIVERED" },
    { dataSource: "CSV_IMPORT" },
    { organizationId: "33333333-3333-4333-8333-333333333333" },
  ]) {
    assert.throws(
      () =>
        validateCreateShipmentRequest(
          {
            orderId: "11111111-1111-4111-8111-111111111111",
            courierId: "22222222-2222-4222-8222-222222222222",
            consignmentId: "SF-SPOOF",
            dispatchDate: "2026-11-29",
            ...forbidden,
          },
          "ship-spoof-key-0001",
        ),
      ApiValidationError,
    );
  }

  // Transition validation
  const tr = validateTransitionShipmentStatusRequest({
    rowVersion: 1,
    status: "PARTIAL_DELIVERED",
    statusDate: "2026-11-30",
    codCollectedPoisha: "900719925474099900",
  });
  assert.equal(tr.codCollectedPoisha, BigInt("900719925474099900"));

  assert.throws(
    () =>
      validateTransitionShipmentStatusRequest({
        rowVersion: 1,
        status: "PARTIAL_DELIVERED",
        statusDate: "2026-11-30",
      }),
    ApiValidationError,
  );
  assert.throws(
    () =>
      validateTransitionShipmentStatusRequest({
        rowVersion: 1,
        status: "DISPATCHED",
        statusDate: "2026-11-30",
      }),
    ApiValidationError,
  );
  assert.throws(
    () => validateUpdateShipmentRequest({ rowVersion: 1 }),
    ApiValidationError,
  );

  // Migrations 0015 and 0016 static SQL security verification
  const m0015 = readFileSync(
    "drizzle/migrations/0015_courier_and_shipment_management_fields.sql",
    "utf8",
  );
  const m0016 = readFileSync(
    "drizzle/migrations/0016_logistics_write_gateway_security.sql",
    "utf8",
  );
  assert.match(m0015, /couriers_org_display_name_lower_uidx/i);
  assert.match(m0015, /shipments_org_courier_consignment_lower_uidx/i);
  assert.match(m0015, /shipments_org_order_single_uidx/i);
  assert.match(m0015, /shipments_org_idemp_uidx/i);

  const stripped0016 = m0016.replace(/--.*$/gm, "");
  assert.doesNotMatch(stripped0016, /\bEXECUTE\s+(?!FUNCTION\b|PROCEDURE\b)/i);
  assert.match(m0016, /couriers_no_delete_trg/i);
  assert.match(m0016, /shipments_no_delete_trg/i);
  assert.match(m0016, /couriers_integrity_trg/i);
  assert.match(m0016, /shipments_integrity_trg/i);
  assert.match(m0016, /FOR UPDATE/i);
  assert.match(m0016, /SET search_path = pg_catalog, pg_temp/i);
  assert.match(m0016, /pg_advisory_xact_lock_shared/i);
  assert.match(m0016, /clearcod:shipment-idemp:/i);
});



