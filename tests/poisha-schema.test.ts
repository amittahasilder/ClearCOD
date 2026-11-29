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
  parseDbBigIntPoisha,
  parseDecimalBdtToBigIntPoisha,
  safeNumberPoishaToBigInt,
} from "../src/server/db/poisha.ts";
import * as schema from "../src/server/db/schema.ts";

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

