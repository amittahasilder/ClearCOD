import type {
  CanonicalSettlementRow,
  CanonicalShipmentStatus,
  CsvValidationIssue,
} from "../canonical-model.ts";
import { computeCanonicalBusinessEventKey } from "../event-identity.ts";
import {
  isFormulaLikeUntrustedValue,
  parseCsvMonetaryBdtToPoisha,
  parseStrictIsoDate,
} from "../parser.ts";
import type {
  AdapterColumnMappingEntry,
  AdapterNormalizationContext,
  CourierCsvAdapter,
} from "./types.ts";

/**
 * SYNTHETIC_TEST_V1 — Development & Automated Testing Adapter ONLY.
 *
 * WARNING:
 * - This adapter does NOT represent any real Bangladesh courier export format.
 * - Do NOT enable for live merchant production uploads.
 * - Real courier adapters (Pathao, Steadfast, RedX, Paperfly, etc.) remain
 *   NOT_VALIDATED until authorized merchant sample CSVs and fee schedules are verified.
 */
export const SYNTHETIC_TEST_V1_REQUIRED_HEADERS = [
  "statement_ref",
  "consignment_ref",
  "reported_status",
  "status_date",
  "settlement_date",
  "gross_cod_bdt",
  "delivery_fee_bdt",
  "return_fee_bdt",
  "net_settlement_bdt",
] as const;

export const SYNTHETIC_TEST_V1_OPTIONAL_HEADERS = [
  "merchant_account_ref",
  "period_start",
  "period_end",
  "other_fee_bdt",
  "adjustment_bdt",
  "currency",
  "courier_note",
] as const;

const SYNTHETIC_ALLOWED_HEADERS = new Set<string>([
  ...SYNTHETIC_TEST_V1_REQUIRED_HEADERS,
  ...SYNTHETIC_TEST_V1_OPTIONAL_HEADERS,
]);

const SYNTHETIC_STATUS_MAP: Readonly<Record<string, CanonicalShipmentStatus>> = {
  DELIVERED: "DELIVERED",
  PARTIAL_DELIVERED: "PARTIAL_DELIVERED",
  RETURNED: "RETURNED",
  CANCELLED: "CANCELLED",
  DISPATCHED: "DISPATCHED",
};

const COLUMN_MAPPING: readonly AdapterColumnMappingEntry[] = [
  {
    sourceHeader: "statement_ref",
    canonicalField: "statementRef",
    required: true,
    financialSemantics: "Courier settlement batch / statement identifier",
  },
  {
    sourceHeader: "consignment_ref",
    canonicalField: "consignmentRef",
    required: true,
    financialSemantics: "Verbatim tracking/consignment string (leading zeros preserved)",
  },
  {
    sourceHeader: "merchant_account_ref",
    canonicalField: "merchantAccountRef",
    required: false,
    financialSemantics: "Optional merchant account identifier for multi-store scoping",
  },
  {
    sourceHeader: "reported_status",
    canonicalField: "reportedStatus",
    required: true,
    financialSemantics: "Courier-reported delivery/return status (not payment proof)",
  },
  {
    sourceHeader: "status_date",
    canonicalField: "statusDate",
    required: true,
    financialSemantics: "Unambiguous YYYY-MM-DD delivery/return event date",
  },
  {
    sourceHeader: "settlement_date",
    canonicalField: "settlementDate",
    required: true,
    financialSemantics: "Unambiguous YYYY-MM-DD statement date",
  },
  {
    sourceHeader: "period_start",
    canonicalField: "periodStart",
    required: false,
    financialSemantics: "Optional reporting period start YYYY-MM-DD",
  },
  {
    sourceHeader: "period_end",
    canonicalField: "periodEnd",
    required: false,
    financialSemantics: "Optional reporting period end YYYY-MM-DD",
  },
  {
    sourceHeader: "gross_cod_bdt",
    canonicalField: "courierReported.grossCodPoisha",
    required: true,
    financialSemantics: "Courier-reported gross COD collected (non-negative BDT)",
  },
  {
    sourceHeader: "delivery_fee_bdt",
    canonicalField: "courierReported.deliveryFeePoisha",
    required: true,
    financialSemantics: "Courier-reported delivery fee (non-negative BDT; never reused as expected fee)",
  },
  {
    sourceHeader: "return_fee_bdt",
    canonicalField: "courierReported.returnFeePoisha",
    required: true,
    financialSemantics: "Courier-reported return fee (non-negative BDT; never reused as expected fee)",
  },
  {
    sourceHeader: "other_fee_bdt",
    canonicalField: "courierReported.otherFeePoisha",
    required: false,
    financialSemantics: "Optional courier-reported other fee (blank -> null, distinct from 0.00)",
  },
  {
    sourceHeader: "adjustment_bdt",
    canonicalField: "courierReported.adjustmentPoisha",
    required: false,
    financialSemantics: "Optional signed adjustment (+ credit / - deduction; blank -> null)",
  },
  {
    sourceHeader: "net_settlement_bdt",
    canonicalField: "courierReported.netSettlementPoisha",
    required: true,
    financialSemantics: "Courier-reported net payout (signed; may be negative; not a bank receipt)",
  },
  {
    sourceHeader: "currency",
    canonicalField: "currencyCode",
    required: false,
    financialSemantics: "Must be BDT when supplied",
  },
  {
    sourceHeader: "courier_note",
    canonicalField: "provenance.rawFields.courier_note",
    required: false,
    financialSemantics: "Untrusted text note preserved strictly as inert string data",
  },
];

export const syntheticTestV1Adapter: CourierCsvAdapter = {
  adapterId: "SYNTHETIC_TEST_V1",
  adapterVersion: "1.0.0",
  validationStatus: "SYNTHETIC_TEST_ONLY",
  supportedFormatLabel: "ClearCOD Synthetic Test Settlement CSV v1 (NON-PRODUCTION)",
  description:
    "Synthetic development and automated testing adapter only. Does NOT represent any real Bangladesh courier format.",
  requiredHeaders: SYNTHETIC_TEST_V1_REQUIRED_HEADERS,
  optionalHeaders: SYNTHETIC_TEST_V1_OPTIONAL_HEADERS,
  columnMapping: COLUMN_MAPPING,

  validateHeaders(normalizedHeaders) {
    const headerSet = new Set(normalizedHeaders);
    const missingRequiredHeaders = SYNTHETIC_TEST_V1_REQUIRED_HEADERS.filter(
      (req) => !headerSet.has(req),
    );
    const unknownHeaders = normalizedHeaders.filter(
      (h) => h.length > 0 && !SYNTHETIC_ALLOWED_HEADERS.has(h),
    );

    const issues: CsvValidationIssue[] = [];
    for (const missing of missingRequiredHeaders) {
      issues.push({
        severity: "ERROR",
        code: "MISSING_REQUIRED_HEADER",
        field: missing,
        rowNumber: 1,
        message: `Required header "${missing}" is missing for adapter SYNTHETIC_TEST_V1.`,
      });
    }
    for (const unknown of unknownHeaders) {
      issues.push({
        severity: "WARNING",
        code: "UNKNOWN_HEADER_IGNORED",
        field: unknown,
        rowNumber: 1,
        message: `Unrecognized column "${unknown}" is not mapped by SYNTHETIC_TEST_V1 and will be preserved only in raw snapshot.`,
      });
    }

    return {
      matched: missingRequiredHeaders.length === 0,
      missingRequiredHeaders,
      unknownHeaders,
      issues,
    };
  },

  normalizeRow(ctx: AdapterNormalizationContext): CanonicalSettlementRow {
    const { parsedRow, sourceFilename, fileSha256 } = ctx;
    const raw = parsedRow.byHeader;
    const rowNumber = parsedRow.rowNumber;
    const issues: CsvValidationIssue[] = [];
    const normalizationNotes: string[] = [];

    // Warn (non-blocking) if untrusted text fields contain formula-like prefixes
    for (const [k, v] of Object.entries(raw)) {
      if (v.length > 0 && isFormulaLikeUntrustedValue(v)) {
        // Signed numeric columns legitimately start with '-'
        const isSignedNumericField =
          (k === "adjustment_bdt" || k === "net_settlement_bdt") &&
          /^-\d+(?:\.\d{1,2})?$/.test(v.trim());
        if (!isSignedNumericField) {
          issues.push({
            severity: "WARNING",
            code: "UNTRUSTED_FORMULA_LIKE_TEXT",
            field: k,
            rowNumber,
            message: `Cell "${k}" begins with a spreadsheet formula character and is stored strictly as inert text.`,
          });
          normalizationNotes.push(
            `Stored formula-like value in "${k}" verbatim as inert string.`,
          );
        }
      }
    }

    // 1. Statement reference
    const statementRefRaw = (raw.statement_ref ?? "").trim();
    const statementRef = statementRefRaw.length > 0 ? statementRefRaw : null;
    if (!statementRef) {
      issues.push({
        severity: "ERROR",
        code: "MISSING_STATEMENT_REF",
        field: "statement_ref",
        rowNumber,
        message: "statement_ref is required.",
      });
    } else if (statementRef.length > 80) {
      issues.push({
        severity: "ERROR",
        code: "INVALID_STATEMENT_REF",
        field: "statement_ref",
        rowNumber,
        message: "statement_ref exceeds 80 characters.",
      });
    }

    // 2. Consignment reference — preserve verbatim including leading zeros!
    const consignmentRaw = (raw.consignment_ref ?? "").trim();
    const consignmentRef = consignmentRaw.length > 0 ? consignmentRaw : null;
    if (!consignmentRef) {
      issues.push({
        severity: "ERROR",
        code: "MISSING_CONSIGNMENT_REF",
        field: "consignment_ref",
        rowNumber,
        message: "consignment_ref is required.",
      });
    } else if (consignmentRef.length > 80) {
      issues.push({
        severity: "ERROR",
        code: "INVALID_CONSIGNMENT_REF",
        field: "consignment_ref",
        rowNumber,
        message: "consignment_ref exceeds 80 characters.",
      });
    } else if (/^0\d+/.test(consignmentRef)) {
      normalizationNotes.push(
        `Preserved leading-zero consignment_ref verbatim ("${consignmentRef}").`,
      );
    }

    // 3. Optional merchant_account_ref
    const merchantRefRaw = (raw.merchant_account_ref ?? "").trim();
    const merchantAccountRef = merchantRefRaw.length > 0 ? merchantRefRaw : null;

    // 4. Reported status
    const statusRaw = (raw.reported_status ?? "").trim().toUpperCase();
    const reportedStatus = SYNTHETIC_STATUS_MAP[statusRaw] ?? null;
    if (!reportedStatus) {
      issues.push({
        severity: "ERROR",
        code: "UNKNOWN_SHIPMENT_STATUS",
        field: "reported_status",
        rowNumber,
        message: `Unknown shipment status "${raw.reported_status ?? ""}".`,
      });
    }

    // 5. Strict ISO dates (reject ambiguous DD/MM/YYYY or MM/DD/YYYY)
    const statusDateRes = parseStrictIsoDate(raw.status_date ?? "");
    const statusDate = statusDateRes.ok ? statusDateRes.value : null;
    if (!statusDateRes.ok) {
      issues.push({
        severity: "ERROR",
        code: statusDateRes.code,
        field: "status_date",
        rowNumber,
        message: statusDateRes.message,
      });
    }

    const settlementDateRes = parseStrictIsoDate(raw.settlement_date ?? "");
    const settlementDate = settlementDateRes.ok ? settlementDateRes.value : null;
    if (!settlementDateRes.ok) {
      issues.push({
        severity: "ERROR",
        code: settlementDateRes.code,
        field: "settlement_date",
        rowNumber,
        message: settlementDateRes.message,
      });
    }

    let periodStart: string | null = null;
    if ((raw.period_start ?? "").trim().length > 0) {
      const ps = parseStrictIsoDate(raw.period_start!);
      if (ps.ok) periodStart = ps.value;
      else {
        issues.push({
          severity: "ERROR",
          code: ps.code,
          field: "period_start",
          rowNumber,
          message: ps.message,
        });
      }
    }

    let periodEnd: string | null = null;
    if ((raw.period_end ?? "").trim().length > 0) {
      const pe = parseStrictIsoDate(raw.period_end!);
      if (pe.ok) periodEnd = pe.value;
      else {
        issues.push({
          severity: "ERROR",
          code: pe.code,
          field: "period_end",
          rowNumber,
          message: pe.message,
        });
      }
    }

    if (periodStart && periodEnd && periodEnd < periodStart) {
      issues.push({
        severity: "ERROR",
        code: "INVALID_PERIOD_RANGE",
        field: "period_end",
        rowNumber,
        message: `period_end (${periodEnd}) cannot precede period_start (${periodStart}).`,
      });
    }

    // 6. Currency validation (BDT only)
    const currencyRaw = (raw.currency ?? "").trim().toUpperCase();
    if (currencyRaw.length > 0 && currencyRaw !== "BDT") {
      issues.push({
        severity: "ERROR",
        code: "UNSUPPORTED_CURRENCY",
        field: "currency",
        rowNumber,
        message: `Unsupported currency "${currencyRaw}"; ClearCOD only accepts BDT.`,
      });
    }

    // 7. Monetary fields — exact bigint poisha, distinguishing missing (null) from explicit zero (0n)
    const grossCod = parseCsvMonetaryBdtToPoisha(raw.gross_cod_bdt, {
      field: "gross_cod_bdt",
      allowNegative: false,
      required: true,
    });
    const deliveryFee = parseCsvMonetaryBdtToPoisha(raw.delivery_fee_bdt, {
      field: "delivery_fee_bdt",
      allowNegative: false,
      required: true,
    });
    const returnFee = parseCsvMonetaryBdtToPoisha(raw.return_fee_bdt, {
      field: "return_fee_bdt",
      allowNegative: false,
      required: true,
    });
    const otherFee = parseCsvMonetaryBdtToPoisha(raw.other_fee_bdt, {
      field: "other_fee_bdt",
      allowNegative: false,
      required: false,
    });
    const adjustment = parseCsvMonetaryBdtToPoisha(raw.adjustment_bdt, {
      field: "adjustment_bdt",
      allowNegative: true,
      required: false,
    });
    const netSettlement = parseCsvMonetaryBdtToPoisha(raw.net_settlement_bdt, {
      field: "net_settlement_bdt",
      allowNegative: true,
      required: true,
    });

    for (const [fieldName, res] of [
      ["gross_cod_bdt", grossCod],
      ["delivery_fee_bdt", deliveryFee],
      ["return_fee_bdt", returnFee],
      ["other_fee_bdt", otherFee],
      ["adjustment_bdt", adjustment],
      ["net_settlement_bdt", netSettlement],
    ] as const) {
      if (res.kind === "ERROR") {
        issues.push({
          severity: "ERROR",
          code: res.code,
          field: fieldName,
          rowNumber,
          message: res.message,
        });
      }
    }

    const grossCodPoisha = grossCod.kind === "VALUE" ? grossCod.value : null;
    const deliveryFeePoisha =
      deliveryFee.kind === "VALUE" ? deliveryFee.value : null;
    const returnFeePoisha = returnFee.kind === "VALUE" ? returnFee.value : null;
    const otherFeePoisha = otherFee.kind === "VALUE" ? otherFee.value : null;
    const adjustmentPoisha =
      adjustment.kind === "VALUE" ? adjustment.value : null;
    const netSettlementPoisha =
      netSettlement.kind === "VALUE" ? netSettlement.value : null;

    if (otherFee.kind === "MISSING") {
      normalizationNotes.push(
        "other_fee_bdt left as null (missing, not coerced to 0).",
      );
    }
    if (adjustment.kind === "MISSING") {
      normalizationNotes.push(
        "adjustment_bdt left as null (missing, not coerced to 0).",
      );
    }

    // Arithmetic self-consistency check on courier's own reported columns (never mutates values!)
    if (
      grossCodPoisha !== null &&
      deliveryFeePoisha !== null &&
      returnFeePoisha !== null &&
      netSettlementPoisha !== null
    ) {
      const computedFromCourierCols =
        grossCodPoisha -
        deliveryFeePoisha -
        returnFeePoisha -
        (otherFeePoisha ?? BigInt(0)) +
        (adjustmentPoisha ?? BigInt(0));

      if (computedFromCourierCols !== netSettlementPoisha) {
        issues.push({
          severity: "WARNING",
          code: "COURIER_NET_ARITHMETIC_MISMATCH",
          field: "net_settlement_bdt",
          rowNumber,
          message: `Courier reported net (${netSettlementPoisha.toString()} poisha) differs from component sum (${computedFromCourierCols.toString()} poisha); flagged for review without altering reported values.`,
        });
      }
    }

    // Deterministic canonical business event key (independent of source filename, row order, or file SHA-256)
    const businessEventKey =
      consignmentRef && statementRef && reportedStatus && settlementDate
        ? computeCanonicalBusinessEventKey({
            adapterId: this.adapterId,
            effectiveMerchantAccountRef: merchantAccountRef,
            statementRef,
            consignmentRef,
            reportedStatus,
            settlementDate,
          })
        : null;

    return {
      rowNumber,
      consignmentRef,
      merchantAccountRef,
      statementRef,
      reportedStatus,
      statusDate,
      settlementDate,
      periodStart,
      periodEnd,
      currencyCode: "BDT",
      courierReported: {
        grossCodPoisha,
        deliveryFeePoisha,
        returnFeePoisha,
        otherFeePoisha,
        adjustmentPoisha,
        netSettlementPoisha,
      },
      // NEVER copy courier-reported fees into merchantExpected!
      merchantExpected: null,
      provenance: {
        sourceFilename,
        fileSha256,
        adapterId: this.adapterId,
        adapterVersion: this.adapterVersion,
        rowNumber,
        statementRef,
        normalizationNotes,
        rawFields: { ...raw },
      },
      businessEventKey,
      issues,
    };
  },
};
