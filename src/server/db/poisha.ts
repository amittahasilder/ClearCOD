/**
 * Monetary serialization and validation utilities for ClearCOD PostgreSQL BIGINT poisha.
 *
 * 1 BDT = 100 poisha.
 * All conversions operate strictly on bigint or integer string arithmetic — never
 * floating-point multiplication/division — to guarantee zero rounding drift across
 * the full signed 64-bit PostgreSQL BIGINT range.
 */

export const POISHA_PER_BDT = BigInt(100);
export const PG_BIGINT_MIN = BigInt("-9223372036854775808");
export const PG_BIGINT_MAX = BigInt("9223372036854775807");

const ZERO_POISHA = BigInt(0);
const UNSIGNED_BDT_DECIMAL_PATTERN = /^(\d+)(?:\.(\d{1,2}))?$/;
const SIGNED_BDT_DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;
const INTEGER_STRING_PATTERN = /^-?\d+$/;

export function assertValidPgBigIntPoisha(
  value: bigint,
  label = "poisha",
): bigint {
  if (value < PG_BIGINT_MIN || value > PG_BIGINT_MAX) {
    throw new RangeError(
      `${label} exceeds PostgreSQL BIGINT bounds (${PG_BIGINT_MIN.toString()}..${PG_BIGINT_MAX.toString()}).`,
    );
  }
  return value;
}

/**
 * Parses a PostgreSQL BIGINT value (bigint, integer string, or safe integer number)
 * into a validated JavaScript bigint in poisha.
 */
export function parseDbBigIntPoisha(
  raw: bigint | string | number,
  label = "poisha",
): bigint {
  if (typeof raw === "bigint") {
    return assertValidPgBigIntPoisha(raw, label);
  }

  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw)) {
      throw new TypeError(`${label} number must be a safe integer.`);
    }
    return assertValidPgBigIntPoisha(BigInt(raw), label);
  }

  const trimmed = raw.trim();
  if (!INTEGER_STRING_PATTERN.test(trimmed)) {
    throw new TypeError(`${label} must be a valid integer poisha string.`);
  }

  return assertValidPgBigIntPoisha(BigInt(trimmed), label);
}

/**
 * Parses a validated decimal BDT string (e.g. "2830", "2830.50", "-30.00")
 * into PostgreSQL-compatible bigint poisha without floating-point math.
 */
export function parseDecimalBdtToBigIntPoisha(
  raw: string,
  options?: { readonly allowNegative?: boolean },
): bigint {
  const trimmed = raw.trim();
  const allowNegative = options?.allowNegative === true;
  const pattern = allowNegative
    ? SIGNED_BDT_DECIMAL_PATTERN
    : UNSIGNED_BDT_DECIMAL_PATTERN;

  const match = pattern.exec(trimmed);
  if (!match) {
    throw new TypeError(
      allowNegative
        ? "Invalid signed BDT decimal string (expected up to 2 decimal places, no commas)."
        : "Invalid non-negative BDT decimal string (expected up to 2 decimal places, no commas).",
    );
  }

  const isNegative = allowNegative && match[1] === "-";
  const wholeDigits = allowNegative ? match[2] : match[1];
  const fractionDigits = (allowNegative ? match[3] : match[2]) ?? "";

  const wholePoisha = BigInt(wholeDigits) * POISHA_PER_BDT;
  const fractionalPoisha = BigInt(fractionDigits.padEnd(2, "0"));
  const magnitude = wholePoisha + fractionalPoisha;

  if (magnitude === ZERO_POISHA) {
    return ZERO_POISHA;
  }

  const signed = isNegative ? -magnitude : magnitude;
  return assertValidPgBigIntPoisha(signed, "bdtAmount");
}

/**
 * Formats a bigint poisha amount into an exact decimal BDT string (e.g. "-30.00", "2830.00")
 * suitable for JSON API serialization, CSV export, and audit logging.
 */
export function formatBigIntPoishaToDecimal(poisha: bigint): string {
  assertValidPgBigIntPoisha(poisha, "poisha");
  return formatExactBigIntPoishaToDecimal(poisha);
}

/**
 * Formats an arbitrary-precision bigint poisha sum (including multi-row PostgreSQL
 * NUMERIC sums that may exceed 64-bit BIGINT) into an exact decimal BDT string
 * without floating-point arithmetic.
 */
export function formatExactBigIntPoishaToDecimal(poisha: bigint): string {
  const isNegative = poisha < ZERO_POISHA;
  const abs = isNegative ? -poisha : poisha;
  const whole = abs / POISHA_PER_BDT;
  const remainder = abs % POISHA_PER_BDT;
  const formatted = `${whole.toString()}.${remainder.toString().padStart(2, "0")}`;
  return isNegative ? `-${formatted}` : formatted;
}

/**
 * Parses an exact PostgreSQL NUMERIC/BIGINT integer string (arbitrary precision)
 * into a JavaScript bigint poisha value without floating-point math.
 */
export function parseExactBigIntPoishaString(
  raw: string | bigint,
  label = "poisha",
): bigint {
  if (typeof raw === "bigint") {
    return raw;
  }
  const trimmed = raw.trim();
  if (!INTEGER_STRING_PATTERN.test(trimmed)) {
    throw new TypeError(`${label} must be an exact integer poisha string.`);
  }
  return BigInt(trimmed);
}

/**
 * Bridges a bigint poisha value to a JavaScript safe integer number for UI/domain helpers.
 * Throws RangeError if the value cannot be represented losslessly as a JS Number.
 */
export function bigIntPoishaToSafeNumber(
  poisha: bigint,
  label = "poisha",
): number {
  assertValidPgBigIntPoisha(poisha, label);
  if (
    poisha < BigInt(Number.MIN_SAFE_INTEGER) ||
    poisha > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new RangeError(
      `${label} exceeds JavaScript Number safe integer precision; keep as bigint or decimal string.`,
    );
  }
  return Number(poisha);
}

/**
 * Bridges a JavaScript safe integer number in poisha to a PostgreSQL BIGINT value.
 */
export function safeNumberPoishaToBigInt(
  poisha: number,
  label = "poisha",
): bigint {
  if (!Number.isSafeInteger(poisha)) {
    throw new TypeError(`${label} must be a safe integer in poisha.`);
  }
  return assertValidPgBigIntPoisha(BigInt(poisha), label);
}

/**
 * Computes expected net settlement contribution for a single settlement item in bigint poisha.
 * Formula: expectedCod - expectedDeliveryCharge - expectedReturnCharge - expectedOtherCharge + expectedAdjustment.
 */
export function calculateItemExpectedNetBigIntPoisha(item: {
  readonly expectedCodPoisha: bigint;
  readonly expectedDeliveryChargePoisha: bigint;
  readonly expectedReturnChargePoisha: bigint;
  readonly expectedOtherChargePoisha: bigint;
  readonly expectedAdjustmentPoisha: bigint;
}): bigint {
  return assertValidPgBigIntPoisha(
    item.expectedCodPoisha -
      item.expectedDeliveryChargePoisha -
      item.expectedReturnChargePoisha -
      item.expectedOtherChargePoisha +
      item.expectedAdjustmentPoisha,
    "expectedNetPoisha",
  );
}
