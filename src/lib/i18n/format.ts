import { LOCALE_META, type AppLocale } from "./config.ts";

const BENGALI_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"] as const;

function toBengaliDigits(input: string): string {
  return input.replace(/[0-9]/g, (digit) => BENGALI_DIGITS[Number(digit)] ?? digit);
}

function groupIntegerPart(digits: string, locale: AppLocale): string {
  if (digits.length <= 3) {
    return digits;
  }

  if (locale === "bn") {
    // South Asian / Bangladeshi grouping: last 3 digits, then pairs of 2 (e.g. 1,25,000)
    const lastThree = digits.slice(-3);
    const rest = digits.slice(0, -3);
    const groupedRest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    return `${groupedRest},${lastThree}`;
  }

  // Standard 3-digit grouping for en and zh-CN
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Formats an exact integer poisha value (bigint, number, or integer string)
 * into a locale-aware BDT display string WITHOUT converting to floating-point.
 * Preserves exact BIGINT financial precision and BDT currency identity.
 */
export function formatLocaleBdtFromPoisha(
  value: bigint | number | string,
  locale: AppLocale,
): string {
  let poisha: bigint;
  if (typeof value === "bigint") {
    poisha = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError("Poisha number must be a safe integer.");
    }
    poisha = BigInt(value);
  } else {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new RangeError("Poisha string must be an integer.");
    }
    poisha = BigInt(trimmed);
  }

  const ZERO = BigInt(0);
  const HUNDRED = BigInt(100);
  const isNegative = poisha < ZERO;
  const absPoisha = isNegative ? -poisha : poisha;
  const wholeTaka = absPoisha / HUNDRED;
  const remainderPoisha = absPoisha % HUNDRED;

  const groupedWhole = groupIntegerPart(wholeTaka.toString(), locale);
  const decimalSuffix =
    remainderPoisha === ZERO
      ? ""
      : `.${remainderPoisha.toString().padStart(2, "0")}`;

  const rawNumber = `${groupedWhole}${decimalSuffix}`;
  const localizedNumber = locale === "bn" ? toBengaliDigits(rawNumber) : rawNumber;
  const sign = isNegative ? "-" : "";

  if (locale === "bn") {
    return `${sign}BDT ${localizedNumber}`;
  }
  if (locale === "zh-CN") {
    return `${sign}BDT ${localizedNumber}`;
  }
  return `${sign}BDT ${localizedNumber}`;
}

export function formatLocaleInteger(value: number | bigint, locale: AppLocale): string {
  const numStr = typeof value === "bigint" ? value.toString() : Math.trunc(value).toString();
  const isNegative = numStr.startsWith("-");
  const digits = isNegative ? numStr.slice(1) : numStr;
  const grouped = groupIntegerPart(digits, locale);
  const localized = locale === "bn" ? toBengaliDigits(grouped) : grouped;
  return isNegative ? `-${localized}` : localized;
}

export function formatLocaleDate(
  value: Date | string,
  locale: AppLocale,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return typeof value === "string" ? value : "—";
  }

  const intlTag = LOCALE_META[locale].intlTag;
  return new Intl.DateTimeFormat(
    intlTag,
    options ?? {
      year: "numeric",
      month: "short",
      day: "2-digit",
    },
  ).format(date);
}
