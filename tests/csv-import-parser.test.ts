import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  UNVALIDATED_COURIER_ADAPTERS,
  resolveCsvAdapter,
} from "../src/lib/csv/adapters/registry.ts";
import {
  runOfflineCsvImportPipeline,
  type AuthorizedShipmentMatchCandidate,
  type ExistingSettledEventSnapshot,
} from "../src/lib/csv/matching.ts";
import {
  computeBufferSha256,
  parseCsvMonetaryBdtToPoisha,
  parseCsvOffline,
  parseStrictIsoDate,
  sanitizeCsvExportCell,
} from "../src/lib/csv/parser.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const COURIER_A = "33333333-3333-4333-8333-333333333333";

const VALID_HEADER =
  "statement_ref,consignment_ref,merchant_account_ref,reported_status,status_date,settlement_date,period_start,period_end,gross_cod_bdt,delivery_fee_bdt,return_fee_bdt,other_fee_bdt,adjustment_bdt,net_settlement_bdt,currency,courier_note";

test("CSV-1: parses synthetic fixture with quoted commas, escaped quotes, leading-zero consignments, negative net, and missing vs zero distinction", () => {
  const fixtureBytes = readFileSync("tests/fixtures/synthetic-settlement-v1.csv");

  const candidates: AuthorizedShipmentMatchCandidate[] = [
    {
      shipmentId: "aaaa1111-1111-4111-8111-111111111111",
      organizationId: ORG_A,
      courierId: COURIER_A,
      courierMerchantAccountRef: "SYNTH-M01",
      orderId: "bbbb1111-1111-4111-8111-111111111111",
      orderExpectedCodPoisha: BigInt(150_000),
      consignmentId: "00012345",
      status: "DELIVERED",
    },
    {
      shipmentId: "aaaa2222-2222-4222-8222-222222222222",
      organizationId: ORG_A,
      courierId: COURIER_A,
      courierMerchantAccountRef: "SYNTH-M01",
      orderId: "bbbb2222-2222-4222-8222-222222222222",
      orderExpectedCodPoisha: BigInt(120_000),
      consignmentId: "00012346",
      status: "PARTIAL_DELIVERED",
    },
    {
      shipmentId: "aaaa3333-3333-4333-8333-333333333333",
      organizationId: ORG_A,
      courierId: COURIER_A,
      courierMerchantAccountRef: "SYNTH-M01",
      orderId: "bbbb3333-3333-4333-8333-333333333333",
      orderExpectedCodPoisha: BigInt(90_000),
      consignmentId: "00012347",
      status: "RETURNED",
    },
  ];

  const preview = runOfflineCsvImportPipeline({
    organizationId: ORG_A,
    courierId: COURIER_A,
    courierMerchantAccountRef: "SYNTH-M01",
    sourceFilename: "synthetic-settlement-v1.csv",
    content: fixtureBytes,
    requestedAdapterId: "SYNTHETIC_TEST_V1",
    allowSyntheticTestAdapter: true,
    existingShipments: candidates,
  });

  assert.equal(preview.adapterId, "SYNTHETIC_TEST_V1");
  assert.equal(preview.adapterValidationStatus, "SYNTHETIC_TEST_ONLY");
  assert.equal(preview.fileIssues.length, 0);
  assert.equal(preview.summary.totalDataRows, 3);
  assert.equal(preview.summary.validMatchedCount, 3);
  assert.equal(preview.summary.blockingErrorCount, 0);

  // Row 1: DELIVERED, leading-zero consignment preserved, escaped quotes & embedded comma, explicit 0.00 vs missing null
  const r1 = preview.rows[0]!;
  assert.equal(r1.classification, "VALID_MATCHED");
  assert.equal(r1.row.consignmentRef, "00012345");
  assert.equal(r1.row.reportedStatus, "DELIVERED");
  assert.equal(r1.row.courierReported.grossCodPoisha, BigInt(150_000));
  assert.equal(r1.row.courierReported.deliveryFeePoisha, BigInt(8_000));
  assert.equal(r1.row.courierReported.returnFeePoisha, BigInt(0));
  assert.equal(r1.row.courierReported.otherFeePoisha, BigInt(0));
  assert.equal(r1.row.courierReported.adjustmentPoisha, null, "Blank adjustment must stay null, not 0n");
  assert.equal(r1.row.courierReported.netSettlementPoisha, BigInt(142_000));
  assert.equal(r1.row.merchantExpected, null, "Courier fees must never be copied into merchantExpected");
  assert.equal(r1.row.provenance.rawFields.courier_note, 'Delivered to reception, signed "OK"');

  // Row 2: PARTIAL_DELIVERED with signed negative adjustment (-15.50 -> -1550n)
  const r2 = preview.rows[1]!;
  assert.equal(r2.row.consignmentRef, "00012346");
  assert.equal(r2.row.reportedStatus, "PARTIAL_DELIVERED");
  assert.equal(r2.row.courierReported.grossCodPoisha, BigInt(95_050));
  assert.equal(r2.row.courierReported.adjustmentPoisha, BigInt(-1_550));
  assert.equal(r2.row.courierReported.netSettlementPoisha, BigInt(84_500));

  // Row 3: RETURNED with negative net settlement (-60.00 -> -6000n) and missing other_fee & adjustment
  const r3 = preview.rows[2]!;
  assert.equal(r3.row.consignmentRef, "00012347");
  assert.equal(r3.row.reportedStatus, "RETURNED");
  assert.equal(r3.row.courierReported.grossCodPoisha, BigInt(0));
  assert.equal(r3.row.courierReported.returnFeePoisha, BigInt(6_000));
  assert.equal(r3.row.courierReported.otherFeePoisha, null);
  assert.equal(r3.row.courierReported.adjustmentPoisha, null);
  assert.equal(r3.row.courierReported.netSettlementPoisha, BigInt(-6_000));
});

test("CSV-2: handles UTF-8 BOM, CRLF and LF line endings, and empty blank lines deterministically", () => {
  const rowLine =
    'STMT-BOM-1,009911,M1,DELIVERED,2026-11-28,2026-11-29,,,1000.00,60.00,0.00,,,940.00,BDT,"OK"';
  const crlfWithBom = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(`${VALID_HEADER}\r\n\r\n${rowLine}\r\n\r\n`, "utf8"),
  ]);
  const lfNoBom = Buffer.from(`${VALID_HEADER}\n${rowLine}\n`, "utf8");

  const p1 = parseCsvOffline(crlfWithBom);
  const p2 = parseCsvOffline(lfNoBom);

  assert.equal(p1.ok, true);
  assert.equal(p1.hadUtf8Bom, true);
  assert.equal(p1.rows.length, 1);
  assert.equal(p1.rows[0]!.rowNumber, 3, "Physical line number tracks skipped blank line accurately");
  assert.equal(p1.rows[0]!.byHeader.consignment_ref, "009911");

  assert.equal(p2.ok, true);
  assert.equal(p2.hadUtf8Bom, false);
  assert.equal(p2.rows.length, 1);
  assert.deepEqual(p1.rows[0]!.byHeader, p2.rows[0]!.byHeader);

  // Stable SHA-256 fingerprinting & deterministic normalization
  const hashA = computeBufferSha256(crlfWithBom);
  const hashB = computeBufferSha256(crlfWithBom);
  assert.equal(hashA, hashB);
  assert.equal(hashA.length, 64);

  const run1 = runOfflineCsvImportPipeline({
    organizationId: ORG_A,
    courierId: COURIER_A,
    sourceFilename: "bom.csv",
    content: crlfWithBom,
    allowSyntheticTestAdapter: true,
  });
  const run2 = runOfflineCsvImportPipeline({
    organizationId: ORG_A,
    courierId: COURIER_A,
    sourceFilename: "bom.csv",
    content: crlfWithBom,
    allowSyntheticTestAdapter: true,
  });
  assert.equal(run1.previewFingerprint, run2.previewFingerprint);
});

test("CSV-3: rejects missing headers, duplicate headers, malformed CSV, unsupported delimiters, unsupported encodings, and resource limit violations", () => {
  // Missing blank header
  const blankHdr = parseCsvOffline("a,,c\n1,2,3\n");
  assert.equal(blankHdr.ok, false);
  assert.ok(blankHdr.issues.some((i) => i.code === "MISSING_HEADER"));

  // Case-insensitive duplicate headers
  const dupHdr = parseCsvOffline("consignment_ref,Consignment_Ref\n1,2\n");
  assert.equal(dupHdr.ok, false);
  assert.ok(dupHdr.issues.some((i) => i.code === "DUPLICATE_HEADER"));

  // Unclosed quote
  const unclosed = parseCsvOffline('a,b\n"unterminated,2\n');
  assert.equal(unclosed.ok, false);
  assert.ok(unclosed.issues.some((i) => i.code === "MALFORMED_CSV_UNCLOSED_QUOTE"));

  // Unexpected quote inside unquoted field
  const badQuote = parseCsvOffline('a,b\nfoo"bar,2\n');
  assert.equal(badQuote.ok, false);
  assert.ok(badQuote.issues.some((i) => i.code === "MALFORMED_CSV_UNEXPECTED_QUOTE"));

  // Trailing characters after closing quote
  const trailing = parseCsvOffline('a,b\n"ok"extra,2\n');
  assert.equal(trailing.ok, false);
  assert.ok(trailing.issues.some((i) => i.code === "MALFORMED_CSV_TRAILING_CHARS"));

  // Inconsistent column count
  const badCols = parseCsvOffline("a,b,c\n1,2\n");
  assert.equal(badCols.ok, false);
  assert.ok(badCols.issues.some((i) => i.code === "INCONSISTENT_COLUMN_COUNT"));

  // Semicolon / Tab delimiter rejected
  const semi = parseCsvOffline("a;b;c\n1;2;3\n");
  assert.equal(semi.ok, false);
  assert.ok(semi.issues.some((i) => i.code === "UNSUPPORTED_DELIMITER"));

  // UTF-16 LE BOM rejected
  const utf16 = new Uint8Array([0xff, 0xfe, 0x61, 0x00]);
  const encErr = parseCsvOffline(utf16);
  assert.equal(encErr.ok, false);
  assert.ok(encErr.issues.some((i) => i.code === "UNSUPPORTED_ENCODING"));

  // NUL binary byte rejected
  const nulBin = new Uint8Array([0x61, 0x2c, 0x62, 0x00, 0x0a]);
  const nulErr = parseCsvOffline(nulBin);
  assert.equal(nulErr.ok, false);
  assert.ok(nulErr.issues.some((i) => i.code === "UNSUPPORTED_BINARY_CONTENT"));

  // Oversized file bytes
  const tooBig = parseCsvOffline("a,b\n1,2\n", { maxFileBytes: 4 });
  assert.equal(tooBig.ok, false);
  assert.ok(tooBig.issues.some((i) => i.code === "FILE_TOO_LARGE"));

  // Row limit exceeded
  const tooManyRows = parseCsvOffline("a,b\n1,2\n3,4\n5,6\n", { maxRows: 2 });
  assert.equal(tooManyRows.ok, false);
  assert.ok(tooManyRows.issues.some((i) => i.code === "ROW_LIMIT_EXCEEDED"));

  // Field byte limit exceeded
  const bigField = parseCsvOffline(`a,b\n${"x".repeat(50)},2\n`, {
    maxFieldBytes: 20,
  });
  assert.equal(bigField.ok, false);
  assert.ok(bigField.issues.some((i) => i.code === "FIELD_TOO_LARGE"));

  // Column limit exceeded
  const manyCols = parseCsvOffline("a,b,c,d\n1,2,3,4\n", { maxColumns: 3 });
  assert.equal(manyCols.ok, false);
  assert.ok(manyCols.issues.some((i) => i.code === "COLUMN_LIMIT_EXCEEDED"));
});

test("CSV-4: preserves exact >MAX_SAFE_INTEGER monetary values and rejects excessive decimals, overflow, negative fees, and invalid/ambiguous dates", () => {
  // Exact > Number.MAX_SAFE_INTEGER conversion (9007199254740999.05 -> 900719925474099905n)
  const big = parseCsvMonetaryBdtToPoisha("9007199254740999.05", {
    field: "gross_cod_bdt",
    allowNegative: false,
    required: true,
  });
  assert.equal(big.kind, "VALUE");
  assert.equal(big.value, BigInt("900719925474099905"));

  // Missing vs explicit zero
  const missing = parseCsvMonetaryBdtToPoisha("   ", {
    field: "other_fee_bdt",
    allowNegative: false,
    required: false,
  });
  assert.equal(missing.kind, "MISSING");
  assert.equal(missing.value, null);

  const explicitZero = parseCsvMonetaryBdtToPoisha("0.00", {
    field: "other_fee_bdt",
    allowNegative: false,
    required: false,
  });
  assert.equal(explicitZero.kind, "VALUE");
  assert.equal(explicitZero.value, BigInt(0));

  // Excessive decimal precision (> 2 decimals)
  const prec = parseCsvMonetaryBdtToPoisha("125.125", {
    field: "gross_cod_bdt",
    allowNegative: false,
    required: true,
  });
  assert.equal(prec.kind, "ERROR");
  assert.equal(prec.code, "EXCESSIVE_DECIMAL_PRECISION");

  // PostgreSQL 64-bit BIGINT overflow
  const overflow = parseCsvMonetaryBdtToPoisha("999999999999999999.99", {
    field: "gross_cod_bdt",
    allowNegative: false,
    required: true,
  });
  assert.equal(overflow.kind, "ERROR");
  assert.equal(overflow.code, "INTEGER_OVERFLOW");

  // Negative when disallowed
  const neg = parseCsvMonetaryBdtToPoisha("-10.00", {
    field: "delivery_fee_bdt",
    allowNegative: false,
    required: true,
  });
  assert.equal(neg.kind, "ERROR");
  assert.equal(neg.code, "NEGATIVE_NOT_ALLOWED");

  // Scientific notation / non-numeric string
  const sci = parseCsvMonetaryBdtToPoisha("1e5", {
    field: "gross_cod_bdt",
    allowNegative: false,
    required: true,
  });
  assert.equal(sci.kind, "ERROR");
  assert.equal(sci.code, "INVALID_MONETARY_STRING");

  // Ambiguous regional dates & non-existent calendar dates rejected
  const ambig = parseStrictIsoDate("01/02/2026");
  assert.equal(ambig.ok, false);
  assert.equal(ambig.code, "AMBIGUOUS_DATE");

  const leapInvalid = parseStrictIsoDate("2026-02-30");
  assert.equal(leapInvalid.ok, false);
  assert.equal(leapInvalid.code, "INVALID_DATE");

  // End-to-end row with >MAX_SAFE_INTEGER + unknown status + bad date + period order error
  const csv = [
    VALID_HEADER,
    "STMT-BIG,000777,M1,DELIVERED,2026-11-28,2026-11-29,,,9007199254740999.05,100.00,0.00,,,9007199254740899.05,BDT,",
    "STMT-BAD,000888,M1,COURIER_MYSTERY_STATE,02/03/2026,2026-02-30,2026-11-29,2026-11-20,abc,10.00,0.00,,,0.00,USD,",
  ].join("\n");

  const preview = runOfflineCsvImportPipeline({
    organizationId: ORG_A,
    courierId: COURIER_A,
    sourceFilename: "edge.csv",
    content: csv,
    allowSyntheticTestAdapter: true,
  });

  assert.equal(
    preview.rows[0]!.row.courierReported.grossCodPoisha,
    BigInt("900719925474099905"),
  );
  assert.equal(
    preview.rows[0]!.row.courierReported.netSettlementPoisha,
    BigInt("900719925474089905"),
  );

  const badRow = preview.rows[1]!;
  assert.equal(badRow.classification, "INVALID");
  const badCodes = new Set(badRow.row.issues.map((i) => i.code));
  assert.ok(badCodes.has("UNKNOWN_SHIPMENT_STATUS"));
  assert.ok(badCodes.has("AMBIGUOUS_DATE"));
  assert.ok(badCodes.has("INVALID_DATE"));
  assert.ok(badCodes.has("INVALID_PERIOD_RANGE"));
  assert.ok(badCodes.has("INVALID_MONETARY_STRING"));
  assert.ok(badCodes.has("UNSUPPORTED_CURRENCY"));
});

test("CSV-5: classifies unmatched, ambiguous, in-file duplicates, cross-file duplicate business events, conflicts, and cross-tenant isolation", () => {
  const csv = [
    VALID_HEADER,
    // Matched in Org A
    "STMT-2,CN-OK-1,M1,DELIVERED,2026-11-28,2026-11-29,,,1000.00,60.00,0.00,,,940.00,BDT,",
    // Exact duplicate in same file
    "STMT-2,CN-OK-1,M1,DELIVERED,2026-11-28,2026-11-29,,,1000.00,60.00,0.00,,,940.00,BDT,",
    // Unmatched (even though Org B has a shipment with CN-ORGB-ONLY!)
    "STMT-2,CN-ORGB-ONLY,M1,DELIVERED,2026-11-28,2026-11-29,,,500.00,50.00,0.00,,,450.00,BDT,",
    // Ambiguous (>1 shipment candidates)
    "STMT-2,CN-AMBIG,M1,DELIVERED,2026-11-28,2026-11-29,,,500.00,50.00,0.00,,,450.00,BDT,",
    // Cross-file duplicate event (already settled in STMT-1 with identical net 74000)
    "STMT-2,CN-SETTLED-DUP,M1,DELIVERED,2026-11-25,2026-11-29,,,800.00,60.00,0.00,,,740.00,BDT,",
    // Conflicting re-statement (already settled in STMT-1 with 74000, now claims 70000!)
    "STMT-2,CN-SETTLED-CONF,M1,DELIVERED,2026-11-25,2026-11-29,,,800.00,100.00,0.00,,,700.00,BDT,",
    // Merchant account ref mismatch -> AMBIGUOUS_MATCH
    "STMT-2,CN-OK-2,WRONG-STORE,DELIVERED,2026-11-28,2026-11-29,,,1000.00,60.00,0.00,,,940.00,BDT,",
  ].join("\n");

  const existingShipments: AuthorizedShipmentMatchCandidate[] = [
    {
      shipmentId: "s-1",
      organizationId: ORG_A,
      courierId: COURIER_A,
      courierMerchantAccountRef: "M1",
      orderId: "o-1",
      orderExpectedCodPoisha: BigInt(100_000),
      consignmentId: "CN-OK-1",
      status: "DELIVERED",
    },
    {
      shipmentId: "s-2",
      organizationId: ORG_A,
      courierId: COURIER_A,
      courierMerchantAccountRef: "M1",
      orderId: "o-2",
      orderExpectedCodPoisha: BigInt(100_000),
      consignmentId: "CN-OK-2",
      status: "DELIVERED",
    },
    {
      shipmentId: "s-orgb",
      organizationId: ORG_B,
      courierId: COURIER_A,
      courierMerchantAccountRef: "M1",
      orderId: "o-orgb",
      orderExpectedCodPoisha: BigInt(50_000),
      consignmentId: "CN-ORGB-ONLY",
      status: "DELIVERED",
    },
    {
      shipmentId: "s-amb1",
      organizationId: ORG_A,
      courierId: COURIER_A,
      courierMerchantAccountRef: "M1",
      orderId: "o-amb1",
      orderExpectedCodPoisha: BigInt(50_000),
      consignmentId: "CN-AMBIG",
      status: "DELIVERED",
    },
    {
      shipmentId: "s-amb2",
      organizationId: ORG_A,
      courierId: COURIER_A,
      courierMerchantAccountRef: "M1",
      orderId: "o-amb2",
      orderExpectedCodPoisha: BigInt(50_000),
      consignmentId: "CN-AMBIG",
      status: "DELIVERED",
    },
  ];

  const existingSettledEvents: ExistingSettledEventSnapshot[] = [
    {
      organizationId: ORG_A,
      courierId: COURIER_A,
      shipmentId: "s-old-1",
      consignmentId: "CN-SETTLED-DUP",
      settlementBatchRef: "STMT-1",
      reportedNetPoisha: BigInt(74_000),
      businessEventKey: null,
    },
    {
      organizationId: ORG_A,
      courierId: COURIER_A,
      shipmentId: "s-old-2",
      consignmentId: "CN-SETTLED-CONF",
      settlementBatchRef: "STMT-1",
      reportedNetPoisha: BigInt(74_000),
      businessEventKey: null,
    },
  ];

  const preview = runOfflineCsvImportPipeline({
    organizationId: ORG_A,
    courierId: COURIER_A,
    courierMerchantAccountRef: "M1",
    sourceFilename: "matching.csv",
    content: csv,
    allowSyntheticTestAdapter: true,
    existingShipments,
    existingSettledEvents,
  });

  assert.equal(preview.rows[0]!.classification, "VALID_MATCHED");
  assert.equal(preview.rows[1]!.classification, "DUPLICATE_IN_FILE");
  assert.equal(preview.rows[2]!.classification, "VALID_UNMATCHED");
  assert.equal(preview.rows[3]!.classification, "AMBIGUOUS_MATCH");
  assert.equal(preview.rows[4]!.classification, "DUPLICATE_EXISTING_EVENT");
  assert.equal(preview.rows[5]!.classification, "CONFLICTING_SOURCE_DATA");
  assert.equal(preview.rows[6]!.classification, "AMBIGUOUS_MATCH");

  // Exact file SHA-256 duplicate is flagged at file level as an additional layer
  const dupFile = runOfflineCsvImportPipeline({
    organizationId: ORG_A,
    courierId: COURIER_A,
    sourceFilename: "matching-copy.csv",
    content: csv,
    allowSyntheticTestAdapter: true,
    existingProcessedFileHashes: [preview.fileSha256],
  });
  assert.ok(dupFile.fileIssues.some((i) => i.code === "DUPLICATE_FILE_SHA256"));
});

test("CSV-6: rejects all real unvalidated courier formats, blocks synthetic adapter when disabled, and treats formula-like text safely as inert data", () => {
  // Real courier adapters must all be explicitly marked NOT_VALIDATED and fail closed
  assert.ok(UNVALIDATED_COURIER_ADAPTERS.length >= 4);
  for (const placeholder of UNVALIDATED_COURIER_ADAPTERS) {
    assert.equal(placeholder.validationStatus, "NOT_VALIDATED");
    const res = resolveCsvAdapter({
      requestedAdapterId: placeholder.adapterId,
      normalizedHeaders: [],
      allowSyntheticTestAdapter: true,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, "ADAPTER_NOT_VALIDATED");
  }

  // Synthetic adapter is blocked unless allowSyntheticTestAdapter === true
  const blockedSynth = resolveCsvAdapter({
    requestedAdapterId: "SYNTHETIC_TEST_V1",
    normalizedHeaders: [],
    allowSyntheticTestAdapter: false,
  });
  assert.equal(blockedSynth.ok, false);
  assert.equal(blockedSynth.code, "ADAPTER_NOT_VALIDATED");

  // Unknown real-like headers rejected with UNSUPPORTED_FORMAT
  const unknownRealCsv = "consignment_id,cod_amount,delivery_charge,invoice_no\n12345,1000,60,INV1\n";
  const unsupportedPreview = runOfflineCsvImportPipeline({
    organizationId: ORG_A,
    courierId: COURIER_A,
    sourceFilename: "unknown-courier.csv",
    content: unknownRealCsv,
    allowSyntheticTestAdapter: true,
  });
  assert.equal(unsupportedPreview.adapterId, null);
  assert.equal(unsupportedPreview.summary.unsupportedFormatCount, 1);
  assert.ok(
    unsupportedPreview.fileIssues.some(
      (i) => i.code === "UNSUPPORTED_SOURCE_FORMAT",
    ),
  );

  // Formula-like untrusted cell values stored strictly as inert strings + flagged with warning + neutralized on export
  const formulaCsv = [
    VALID_HEADER,
    'STMT-SEC,000555,M1,DELIVERED,2026-11-28,2026-11-29,,,1000.00,60.00,0.00,,,940.00,BDT,"=CMD|\' /C calc\'!A0"',
  ].join("\n");
  const secPreview = runOfflineCsvImportPipeline({
    organizationId: ORG_A,
    courierId: COURIER_A,
    sourceFilename: "formula.csv",
    content: formulaCsv,
    allowSyntheticTestAdapter: true,
  });
  const secRow = secPreview.rows[0]!;
  assert.equal(
    secRow.row.provenance.rawFields.courier_note,
    "=CMD|' /C calc'!A0",
  );
  assert.ok(
    secRow.row.issues.some((i) => i.code === "UNTRUSTED_FORMULA_LIKE_TEXT"),
  );
  assert.equal(
    sanitizeCsvExportCell("=CMD|' /C calc'!A0"),
    "'=CMD|' /C calc'!A0",
  );
  assert.equal(sanitizeCsvExportCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
  assert.equal(sanitizeCsvExportCell("@SUM(1,2)"), `"'@SUM(1,2)"`);
  assert.equal(sanitizeCsvExportCell(" \t=1+1"), "' \t=1+1");
});
