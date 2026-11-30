import type {
  SyntheticFeeRuleInput,
  SyntheticFeeRuleResolution,
} from "./types.ts";

export const SYNTHETIC_FEE_RULE_PROVIDER_ID = "SYNTHETIC_FEE_RULES_V1" as const;
export const SYNTHETIC_FEE_RULE_VERSION = "1.0.0" as const;

const ZERO = BigInt(0);

const FORBIDDEN_REAL_COURIER_ADAPTER_PREFIXES = [
  "PATHAO",
  "STEADFAST",
  "REDX",
  "PAPERFLY",
] as const;

interface SyntheticZoneRate {
  readonly ruleCode: string;
  readonly description: string;
  readonly deliveryFeePoisha: bigint;
  readonly returnFeePoisha: bigint;
  readonly otherFeePoisha: bigint | null;
}

/**
 * Deterministic, versioned synthetic test fee schedule ONLY.
 *
 * WARNING:
 * - These synthetic rates are strictly for isolated development and automated testing.
 * - They do NOT represent any real Bangladesh courier contract (Pathao, Steadfast, RedX, Paperfly).
 * - Never enable in production environments.
 */
const SYNTHETIC_ZONE_RATES: Readonly<Record<string, SyntheticZoneRate>> = {
  DHAKA_METRO: {
    ruleCode: "SYNTH_V1_DHAKA_METRO",
    description:
      "Synthetic test rate (Dhaka Metro): BDT 60.00 delivery, BDT 30.00 return, BDT 0.00 other.",
    deliveryFeePoisha: BigInt(6_000),
    returnFeePoisha: BigInt(3_000),
    otherFeePoisha: BigInt(0),
  },
  INSIDE_DHAKA: {
    ruleCode: "SYNTH_V1_INSIDE_DHAKA",
    description:
      "Synthetic test rate (Inside Dhaka): BDT 60.00 delivery, BDT 30.00 return, BDT 0.00 other.",
    deliveryFeePoisha: BigInt(6_000),
    returnFeePoisha: BigInt(3_000),
    otherFeePoisha: BigInt(0),
  },
  DHAKA_SUBURB: {
    ruleCode: "SYNTH_V1_DHAKA_SUBURB",
    description:
      "Synthetic test rate (Dhaka Suburb): BDT 80.00 delivery, BDT 40.00 return, BDT 0.00 other.",
    deliveryFeePoisha: BigInt(8_000),
    returnFeePoisha: BigInt(4_000),
    otherFeePoisha: BigInt(0),
  },
  OUTSIDE_DHAKA: {
    ruleCode: "SYNTH_V1_OUTSIDE_DHAKA",
    description:
      "Synthetic test rate (Outside Dhaka): BDT 120.00 delivery, BDT 60.00 return, BDT 0.00 other.",
    deliveryFeePoisha: BigInt(12_000),
    returnFeePoisha: BigInt(6_000),
    otherFeePoisha: BigInt(0),
  },
  SYNTHETIC_ZERO_FEE: {
    ruleCode: "SYNTH_V1_EXPLICIT_ZERO",
    description:
      "Synthetic test rate (Explicit Zero): BDT 0.00 delivery, BDT 0.00 return, BDT 0.00 other.",
    deliveryFeePoisha: BigInt(0),
    returnFeePoisha: BigInt(0),
    otherFeePoisha: BigInt(0),
  },
};

const DEFAULT_SYNTHETIC_RATE: SyntheticZoneRate = {
  ruleCode: "SYNTH_V1_DEFAULT_FLAT",
  description:
    "Synthetic test default flat rate (unspecified zone): BDT 80.00 delivery, BDT 60.00 return, other fee not applicable (null).",
  deliveryFeePoisha: BigInt(8_000),
  returnFeePoisha: BigInt(6_000),
  otherFeePoisha: null,
};

/**
 * Resolves independent expected COD and fee rules strictly from merchant-owned
 * records (`orders`, `shipments`) and deterministic synthetic test rules.
 *
 * Security & Financial Invariants:
 * - NEVER reads or reuses courier-reported fees or courier-reported COD from the CSV.
 * - Rejects unvalidated real courier adapters and non-BDT currencies.
 * - Requires independent merchant partial-delivery evidence (`MANUAL` status + recorded COD).
 * - Returns explicit `EXPECTED_AMOUNT_UNAVAILABLE` or `REVIEW_REQUIRED` whenever
 *   merchant evidence, status alignment, or applicable fee rules are missing.
 */
export function resolveSyntheticFeeRule(
  input: SyntheticFeeRuleInput,
): SyntheticFeeRuleResolution {
  const normalizedAdapter = input.adapterId.trim().toUpperCase();
  const normalizedCurrency = input.currencyCode.trim().toUpperCase();

  if (
    FORBIDDEN_REAL_COURIER_ADAPTER_PREFIXES.some((p) =>
      normalizedAdapter.startsWith(p),
    )
  ) {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
      ruleCode: null,
      classification: "EXPECTED_AMOUNT_UNAVAILABLE",
      reasonCode: "REAL_COURIER_FEE_SCHEDULE_UNVERIFIED",
      reasonMessage: `No verified contractual fee schedule exists for adapter "${normalizedAdapter}". ClearCOD never invents real courier rates.`,
    };
  }

  if (normalizedAdapter !== "SYNTHETIC_TEST_V1") {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
      ruleCode: null,
      classification: "EXPECTED_AMOUNT_UNAVAILABLE",
      reasonCode: "UNSUPPORTED_ADAPTER",
      reasonMessage: `Adapter "${normalizedAdapter}" is not supported by ${SYNTHETIC_FEE_RULE_PROVIDER_ID}.`,
    };
  }

  if (normalizedCurrency !== "BDT") {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
      ruleCode: null,
      classification: "REVIEW_REQUIRED",
      reasonCode: "UNSUPPORTED_CURRENCY",
      reasonMessage: `Currency "${normalizedCurrency}" is not supported; ClearCOD only reconciles BDT.`,
    };
  }

  if (!input.merchantShipmentStatus) {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
      ruleCode: null,
      classification: "EXPECTED_AMOUNT_UNAVAILABLE",
      reasonCode: "MISSING_MERCHANT_SHIPMENT",
      reasonMessage:
        "No authorized merchant shipment record is linked to this imported source row.",
    };
  }

  const merchantStatus = input.merchantShipmentStatus.trim().toUpperCase();
  const reportedStatus = input.courierReportedStatus.trim().toUpperCase();

  // Only DELIVERED, PARTIAL_DELIVERED, and RETURNED have synthetic reconciliation rules
  if (
    reportedStatus !== "DELIVERED" &&
    reportedStatus !== "PARTIAL_DELIVERED" &&
    reportedStatus !== "RETURNED"
  ) {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
      ruleCode: null,
      classification: "REVIEW_REQUIRED",
      reasonCode: "UNRECONCILABLE_REPORTED_STATUS",
      reasonMessage: `Courier-reported status "${reportedStatus}" is not eligible for automated synthetic settlement calculation and requires manual review.`,
    };
  }

  // Never trust courier-reported delivery/return status if merchant shipment status disagrees!
  if (merchantStatus !== reportedStatus) {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
      ruleCode: null,
      classification: "REVIEW_REQUIRED",
      reasonCode: "MERCHANT_VS_COURIER_STATUS_MISMATCH",
      reasonMessage: `Merchant shipment status is "${merchantStatus}" while courier statement reports "${reportedStatus}". Independently verify delivery/return status before reconciling.`,
    };
  }

  // Resolve fee schedule (either deterministic test override or zone-based synthetic schedule)
  const normalizedZone = (input.merchantRouteZone ?? "").trim().toUpperCase();
  if (!input.ruleOverride && normalizedZone === "SYNTHETIC_MISSING_RULE") {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: SYNTHETIC_FEE_RULE_VERSION,
      ruleCode: null,
      classification: "EXPECTED_AMOUNT_UNAVAILABLE",
      reasonCode: "MISSING_FEE_RULE",
      reasonMessage:
        'No applicable synthetic fee rule is configured for route zone "SYNTHETIC_MISSING_RULE". Missing rules fail closed instead of defaulting to zero.',
    };
  }

  const resolvedVersion =
    input.ruleOverride?.ruleVersion ?? SYNTHETIC_FEE_RULE_VERSION;
  const zoneRate = normalizedZone
    ? (SYNTHETIC_ZONE_RATES[normalizedZone] ?? DEFAULT_SYNTHETIC_RATE)
    : DEFAULT_SYNTHETIC_RATE;

  const ruleCode = input.ruleOverride?.ruleCode ?? zoneRate.ruleCode;
  const ruleDescription = input.ruleOverride
    ? `Synthetic test override rule (${input.ruleOverride.ruleCode}).`
    : zoneRate.description;

  const deliveryFeeCandidate = input.ruleOverride
    ? input.ruleOverride.deliveryFeePoisha
    : zoneRate.deliveryFeePoisha;
  const returnFeeCandidate = input.ruleOverride
    ? input.ruleOverride.returnFeePoisha
    : zoneRate.returnFeePoisha;
  const otherFeeCandidate = input.ruleOverride
    ? input.ruleOverride.otherFeePoisha
    : zoneRate.otherFeePoisha;
  const requireExplicitOtherFee =
    input.ruleOverride?.requireExplicitOtherFee === true;

  const provenanceNotes: string[] = [
    `Fee rule: ${SYNTHETIC_FEE_RULE_PROVIDER_ID} v${resolvedVersion} (${ruleCode}).`,
    "Synthetic test rules only — never derived from courier-reported CSV fees.",
  ];

  // Validate independent authorized adjustment (if present, comes strictly from merchant shipment/order record)
  const authorizedAdjustmentPoisha = input.merchantAuthorizedAdjustmentPoisha;
  if (authorizedAdjustmentPoisha !== null) {
    provenanceNotes.push(
      `Includes independent merchant-authorized adjustment (${authorizedAdjustmentPoisha.toString()} poisha).`,
    );
  }

  // Case 1: DELIVERED
  if (reportedStatus === "DELIVERED") {
    if (input.orderExpectedCodPoisha === null) {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "EXPECTED_AMOUNT_UNAVAILABLE",
        reasonCode: "MISSING_ORDER_EXPECTED_COD",
        reasonMessage:
          "Independent merchant order expected COD is missing; expected settlement cannot be calculated.",
      };
    }
    if (input.orderExpectedCodPoisha < ZERO) {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "REVIEW_REQUIRED",
        reasonCode: "INVALID_ORDER_EXPECTED_COD",
        reasonMessage: "Merchant order expected COD cannot be negative.",
      };
    }
    if (deliveryFeeCandidate === null) {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "EXPECTED_AMOUNT_UNAVAILABLE",
        reasonCode: "MISSING_DELIVERY_FEE_RULE",
        reasonMessage:
          "Required independent delivery fee is missing from the applicable rule (not coerced to zero).",
      };
    }
    if (requireExplicitOtherFee && otherFeeCandidate === null) {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "EXPECTED_AMOUNT_UNAVAILABLE",
        reasonCode: "MISSING_OTHER_FEE_INPUT",
        reasonMessage:
          "Required independent other charge is missing (not coerced to zero).",
      };
    }

    provenanceNotes.push(
      "Expected COD sourced from merchant order record (orders.expected_cod_poisha).",
    );
    return {
      ok: true,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: resolvedVersion,
      ruleCode,
      ruleDescription,
      expectedCodPoisha: input.orderExpectedCodPoisha,
      expectedDeliveryFeePoisha: deliveryFeeCandidate,
      expectedReturnFeePoisha: ZERO,
      expectedOtherFeePoisha: otherFeeCandidate,
      authorizedAdjustmentPoisha,
      requireExplicitOtherFee,
      provenanceNotes,
    };
  }

  // Case 2: PARTIAL_DELIVERED — MUST use independently sourced merchant evidence, NEVER courier CSV COD!
  if (reportedStatus === "PARTIAL_DELIVERED") {
    if (input.merchantDataSource !== "MANUAL") {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "EXPECTED_AMOUNT_UNAVAILABLE",
        reasonCode: "MISSING_INDEPENDENT_PARTIAL_EVIDENCE",
        reasonMessage:
          "Independent manual merchant partial-delivery evidence is required; ClearCOD never derives expected partial COD from courier statements.",
      };
    }
    if (
      input.merchantRecordedCodCollectedPoisha === null ||
      input.orderExpectedCodPoisha === null
    ) {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "EXPECTED_AMOUNT_UNAVAILABLE",
        reasonCode: "MISSING_INDEPENDENT_PARTIAL_COD",
        reasonMessage:
          "Merchant-recorded partial COD collected or linked order COD is missing; expected settlement is unavailable.",
      };
    }
    if (
      input.merchantRecordedCodCollectedPoisha < ZERO ||
      input.merchantRecordedCodCollectedPoisha > input.orderExpectedCodPoisha
    ) {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "REVIEW_REQUIRED",
        reasonCode: "INVALID_MERCHANT_PARTIAL_COD",
        reasonMessage:
          "Merchant-recorded partial COD exceeds linked order expected COD or is negative.",
      };
    }
    if (deliveryFeeCandidate === null) {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "EXPECTED_AMOUNT_UNAVAILABLE",
        reasonCode: "MISSING_DELIVERY_FEE_RULE",
        reasonMessage:
          "Required independent delivery fee is missing for partial delivery calculation.",
      };
    }
    if (requireExplicitOtherFee && otherFeeCandidate === null) {
      return {
        ok: false,
        ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
        ruleVersion: resolvedVersion,
        ruleCode,
        classification: "EXPECTED_AMOUNT_UNAVAILABLE",
        reasonCode: "MISSING_OTHER_FEE_INPUT",
        reasonMessage:
          "Required independent other charge is missing (not coerced to zero).",
      };
    }

    provenanceNotes.push(
      "Expected partial COD sourced strictly from independently recorded merchant shipment evidence (shipments.cod_collected_poisha, data_source=MANUAL).",
    );
    return {
      ok: true,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: resolvedVersion,
      ruleCode,
      ruleDescription,
      expectedCodPoisha: input.merchantRecordedCodCollectedPoisha,
      expectedDeliveryFeePoisha: deliveryFeeCandidate,
      expectedReturnFeePoisha: ZERO,
      expectedOtherFeePoisha: otherFeeCandidate,
      authorizedAdjustmentPoisha,
      requireExplicitOtherFee,
      provenanceNotes,
    };
  }

  // Case 3: RETURNED — Expected COD is explicitly 0n; return fee comes from synthetic rule (negative expected net)
  if (returnFeeCandidate === null) {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: resolvedVersion,
      ruleCode,
      classification: "EXPECTED_AMOUNT_UNAVAILABLE",
      reasonCode: "MISSING_RETURN_FEE_RULE",
      reasonMessage:
        "Required independent return fee is missing from the applicable rule (not coerced to zero).",
    };
  }
  if (requireExplicitOtherFee && otherFeeCandidate === null) {
    return {
      ok: false,
      ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
      ruleVersion: resolvedVersion,
      ruleCode,
      classification: "EXPECTED_AMOUNT_UNAVAILABLE",
      reasonCode: "MISSING_OTHER_FEE_INPUT",
      reasonMessage:
        "Required independent other charge is missing (not coerced to zero).",
    };
  }

  provenanceNotes.push(
    "Returned shipment: independent expected COD is explicit 0 poisha; return charge sourced from synthetic rule.",
  );
  return {
    ok: true,
    ruleProviderId: SYNTHETIC_FEE_RULE_PROVIDER_ID,
    ruleVersion: resolvedVersion,
    ruleCode,
    ruleDescription,
    expectedCodPoisha: ZERO,
    expectedDeliveryFeePoisha: ZERO,
    expectedReturnFeePoisha: returnFeeCandidate,
    expectedOtherFeePoisha: otherFeeCandidate,
    authorizedAdjustmentPoisha,
    requireExplicitOtherFee,
    provenanceNotes,
  };
}
