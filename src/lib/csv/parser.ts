import { createHash } from "node:crypto";

import {
  PG_BIGINT_MAX,
  PG_BIGINT_MIN,
  parseDecimalBdtToBigIntPoisha,
} from "../../server/db/poisha.ts";
import type { CsvValidationIssue } from "./canonical-model.ts";

export interface CsvParserLimits {
  /** Maximum uploaded byte length (default: 5 MiB) */
  readonly maxFileBytes: number;
  /** Maximum number of non-empty data rows excluding header (default: 5,000) */
  readonly maxRows: number;
  /** Maximum number of columns per row (default: 64) */
  readonly maxColumns: number;
  /** Maximum byte length of a single cell value (default: 4,096 bytes) */
  readonly maxFieldBytes: number;
  /** Required column delimiter (default: ",") */
  readonly delimiter: ",";
}

export const DEFAULT_CSV_PARSER_LIMITS: CsvParserLimits = {
  maxFileBytes: 5 * 1024 * 1024,
  maxRows: 5_000,
  maxColumns: 64,
  maxFieldBytes: 4_096,
  delimiter: ",",
};

export interface ParsedCsvRow {
  /** 1-based physical line number where this record begins in the source file */
  readonly rowNumber: number;
  readonly cells: readonly string[];
  readonly byHeader: Readonly<Record<string, string>>;
}

export interface ParsedCsvDocument {
  readonly ok: boolean;
  readonly fileSha256: string;
  readonly byteSize: number;
  readonly hadUtf8Bom: boolean;
  readonly headers: readonly string[];
  readonly normalizedHeaders: readonly string[];
  readonly rows: readonly ParsedCsvRow[];
  readonly issues: readonly CsvValidationIssue[];
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const AMBIGUOUS_SLASH_OR_SHORT_DATE_PATTERN =
  /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/;
const FORMULA_TRIGGER_PATTERN = /^[\s\u0000-\u001F]*[=+\-@\t\r]/;
const EXCESSIVE_DECIMALS_PATTERN = /^-?\d+\.\d{3,}$/;

/**
 * Computes deterministic lowercase SHA-256 hex digest for raw file bytes or UTF-8 string.
 */
export function computeBufferSha256(input: Uint8Array | string): string {
  const hash = createHash("sha256");
  if (typeof input === "string") {
    hash.update(Buffer.from(input, "utf8"));
  } else {
    hash.update(input);
  }
  return hash.digest("hex");
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) for future CSV export cells.
 * Never mutates stored canonical data — intended strictly at export serialization boundaries.
 */
export function sanitizeCsvExportCell(rawValue: string): string {
  const safe = FORMULA_TRIGGER_PATTERN.test(rawValue) ? `'${rawValue}` : rawValue;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Detects whether an untrusted imported cell looks like a spreadsheet formula/command.
 * Used for non-blocking security warnings while treating all imported values strictly as inert strings.
 */
export function isFormulaLikeUntrustedValue(value: string): boolean {
  return FORMULA_TRIGGER_PATTERN.test(value);
}

/**
 * Parses an unambiguous calendar date strictly in ISO YYYY-MM-DD format.
 * Rejects ambiguous regional formats (e.g. DD/MM/YYYY or MM/DD/YYYY) and impossible dates.
 */
export function parseStrictIsoDate(
  raw: string,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly code: "INVALID_DATE" | "AMBIGUOUS_DATE"; readonly message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, code: "INVALID_DATE", message: "Date value is empty." };
  }

  if (AMBIGUOUS_SLASH_OR_SHORT_DATE_PATTERN.test(trimmed)) {
    return {
      ok: false,
      code: "AMBIGUOUS_DATE",
      message: `Ambiguous date format "${trimmed}" is rejected; use unambiguous YYYY-MM-DD.`,
    };
  }

  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      code: "INVALID_DATE",
      message: `Invalid date "${trimmed}"; expected YYYY-MM-DD.`,
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return {
      ok: false,
      code: "INVALID_DATE",
      message: `Calendar date "${trimmed}" does not exist.`,
    };
  }

  return { ok: true, value: trimmed };
}

export type ParsedMonetaryFieldResult =
  | { readonly kind: "MISSING"; readonly value: null }
  | { readonly kind: "VALUE"; readonly value: bigint }
  | {
      readonly kind: "ERROR";
      readonly code:
        | "MISSING_REQUIRED_AMOUNT"
        | "INVALID_MONETARY_STRING"
        | "NEGATIVE_NOT_ALLOWED"
        | "EXCESSIVE_DECIMAL_PRECISION"
        | "INTEGER_OVERFLOW";
      readonly message: string;
    };

/**
 * Parses a decimal BDT CSV string into exact PostgreSQL BIGINT poisha.
 * Strictly distinguishes missing/blank cells (`kind: "MISSING"`, `value: null`)
 * from explicit `"0"` / `"0.00"` (`kind: "VALUE"`, `value: 0n`).
 */
export function parseCsvMonetaryBdtToPoisha(
  raw: string | undefined,
  options: {
    readonly field: string;
    readonly allowNegative: boolean;
    readonly required: boolean;
  },
): ParsedMonetaryFieldResult {
  const trimmed = (raw ?? "").trim();

  if (trimmed.length === 0) {
    if (options.required) {
      return {
        kind: "ERROR",
        code: "MISSING_REQUIRED_AMOUNT",
        message: `${options.field} is required and cannot be blank.`,
      };
    }
    return { kind: "MISSING", value: null };
  }

  if (EXCESSIVE_DECIMALS_PATTERN.test(trimmed)) {
    return {
      kind: "ERROR",
      code: "EXCESSIVE_DECIMAL_PRECISION",
      message: `${options.field} "${trimmed}" has more than 2 decimal places (poisha precision limit).`,
    };
  }

  if (trimmed.startsWith("-") && !options.allowNegative) {
    return {
      kind: "ERROR",
      code: "NEGATIVE_NOT_ALLOWED",
      message: `${options.field} cannot be negative ("${trimmed}").`,
    };
  }

  try {
    const parsed = parseDecimalBdtToBigIntPoisha(trimmed, {
      allowNegative: options.allowNegative,
    });
    if (parsed < PG_BIGINT_MIN || parsed > PG_BIGINT_MAX) {
      return {
        kind: "ERROR",
        code: "INTEGER_OVERFLOW",
        message: `${options.field} exceeds 64-bit PostgreSQL BIGINT poisha bounds.`,
      };
    }
    return { kind: "VALUE", value: parsed };
  } catch (error: unknown) {
    if (error instanceof RangeError) {
      return {
        kind: "ERROR",
        code: "INTEGER_OVERFLOW",
        message: `${options.field} "${trimmed}" exceeds PostgreSQL BIGINT bounds.`,
      };
    }
    return {
      kind: "ERROR",
      code: "INVALID_MONETARY_STRING",
      message: `${options.field} "${trimmed}" is not a valid BDT monetary decimal string.`,
    };
  }
}

function detectUnsupportedBom(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0xfe &&
    bytes[3] === 0xff
  ) {
    return "UTF-32 BE";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xfe &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x00
  ) {
    return "UTF-32 LE";
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return "UTF-16 LE";
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return "UTF-16 BE";
  }
  return null;
}

/**
 * Parses raw UTF-8 CSV bytes or string offline with strict RFC 4180 grammar,
 * UTF-8 BOM support, conservative resource limits, and zero external dependencies.
 */
export function parseCsvOffline(
  input: Uint8Array | string,
  customLimits?: Partial<CsvParserLimits>,
): ParsedCsvDocument {
  const limits: CsvParserLimits = {
    ...DEFAULT_CSV_PARSER_LIMITS,
    ...customLimits,
  };

  const bytes =
    typeof input === "string" ? Buffer.from(input, "utf8") : input;
  const byteSize = bytes.byteLength;
  const fileSha256 = computeBufferSha256(bytes);
  const issues: CsvValidationIssue[] = [];

  if (byteSize === 0) {
    return {
      ok: false,
      fileSha256,
      byteSize,
      hadUtf8Bom: false,
      headers: [],
      normalizedHeaders: [],
      rows: [],
      issues: [
        {
          severity: "ERROR",
          code: "EMPTY_FILE",
          field: null,
          rowNumber: null,
          message: "CSV file is empty.",
        },
      ],
    };
  }

  if (byteSize > limits.maxFileBytes) {
    return {
      ok: false,
      fileSha256,
      byteSize,
      hadUtf8Bom: false,
      headers: [],
      normalizedHeaders: [],
      rows: [],
      issues: [
        {
          severity: "ERROR",
          code: "FILE_TOO_LARGE",
          field: null,
          rowNumber: null,
          message: `File size (${byteSize} bytes) exceeds maximum allowed limit (${limits.maxFileBytes} bytes).`,
        },
      ],
    };
  }

  const unsupportedEncoding = detectUnsupportedBom(bytes);
  if (unsupportedEncoding) {
    return {
      ok: false,
      fileSha256,
      byteSize,
      hadUtf8Bom: false,
      headers: [],
      normalizedHeaders: [],
      rows: [],
      issues: [
        {
          severity: "ERROR",
          code: "UNSUPPORTED_ENCODING",
          field: null,
          rowNumber: null,
          message: `Unsupported file encoding (${unsupportedEncoding}); export as UTF-8 CSV.`,
        },
      ],
    };
  }

  // Reject binary / NUL bytes early
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x00) {
      return {
        ok: false,
        fileSha256,
        byteSize,
        hadUtf8Bom: false,
        headers: [],
        normalizedHeaders: [],
        rows: [],
        issues: [
          {
            severity: "ERROR",
            code: "UNSUPPORTED_BINARY_CONTENT",
            field: null,
            rowNumber: null,
            message: "File contains NUL bytes and is not valid UTF-8 CSV text.",
          },
        ],
      };
    }
  }

  const hadUtf8Bom =
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf;

  const sliceForDecode = hadUtf8Bom ? bytes.subarray(3) : bytes;

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(sliceForDecode);
  } catch {
    return {
      ok: false,
      fileSha256,
      byteSize,
      hadUtf8Bom,
      headers: [],
      normalizedHeaders: [],
      rows: [],
      issues: [
        {
          severity: "ERROR",
          code: "UNSUPPORTED_ENCODING",
          field: null,
          rowNumber: null,
          message: "File contains invalid UTF-8 byte sequences; export as valid UTF-8 CSV.",
        },
      ],
    };
  }

  // RFC 4180 strict state-machine parse with physical line tracking & per-field/row/column bounds
  interface RawRecord {
    readonly rowNumber: number;
    readonly cells: string[];
  }

  const rawRecords: RawRecord[] = [];
  let currentCells: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let fieldJustClosedQuote = false;
  let fieldStarted = false;
  let lineNumber = 1;
  let recordStartLine = 1;

  const finishField = (): boolean => {
    const fieldBytes = Buffer.byteLength(currentField, "utf8");
    if (fieldBytes > limits.maxFieldBytes) {
      issues.push({
        severity: "ERROR",
        code: "FIELD_TOO_LARGE",
        field: null,
        rowNumber: recordStartLine,
        message: `Field in row ${recordStartLine} exceeds maximum allowed size (${limits.maxFieldBytes} bytes).`,
      });
      return false;
    }
    currentCells.push(currentField);
    if (currentCells.length > limits.maxColumns) {
      issues.push({
        severity: "ERROR",
        code: "COLUMN_LIMIT_EXCEEDED",
        field: null,
        rowNumber: recordStartLine,
        message: `Row ${recordStartLine} exceeds maximum allowed column count (${limits.maxColumns}).`,
      });
      return false;
    }
    currentField = "";
    fieldJustClosedQuote = false;
    fieldStarted = false;
    return true;
  };

  const finishRecord = (): boolean => {
    if (!finishField()) return false;
    // Skip completely empty rows (e.g. blank lines or trailing newline)
    const isCompletelyBlank =
      currentCells.length === 1 && currentCells[0]!.trim() === "";
    if (!isCompletelyBlank) {
      // +1 allows the header row in addition to limits.maxRows data rows
      if (rawRecords.length > limits.maxRows) {
        issues.push({
          severity: "ERROR",
          code: "ROW_LIMIT_EXCEEDED",
          field: null,
          rowNumber: recordStartLine,
          message: `CSV exceeds maximum allowed data row count (${limits.maxRows}).`,
        });
        return false;
      }
      rawRecords.push({
        rowNumber: recordStartLine,
        cells: currentCells,
      });
    }
    currentCells = [];
    return true;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
          fieldJustClosedQuote = true;
        }
      } else {
        if (ch === "\n") {
          lineNumber += 1;
        } else if (ch === "\r") {
          if (text[i + 1] === "\n") {
            currentField += "\n";
            i += 1;
            lineNumber += 1;
            continue;
          }
          lineNumber += 1;
        }
        currentField += ch;
      }
      continue;
    }

    if (fieldJustClosedQuote) {
      if (ch === limits.delimiter) {
        if (!finishField()) break;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") {
          i += 1;
        }
        lineNumber += 1;
        if (!finishRecord()) break;
        recordStartLine = lineNumber;
        continue;
      }
      issues.push({
        severity: "ERROR",
        code: "MALFORMED_CSV_TRAILING_CHARS",
        field: null,
        rowNumber: recordStartLine,
        message: `Unexpected character after closing quote on row ${recordStartLine}.`,
      });
      break;
    }

    if (ch === '"') {
      if (!fieldStarted && currentField.length === 0) {
        inQuotes = true;
        fieldStarted = true;
      } else {
        issues.push({
          severity: "ERROR",
          code: "MALFORMED_CSV_UNEXPECTED_QUOTE",
          field: null,
          rowNumber: recordStartLine,
          message: `Unescaped quote inside unquoted field on row ${recordStartLine}.`,
        });
        break;
      }
      continue;
    }

    if (ch === limits.delimiter) {
      if (!finishField()) break;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      lineNumber += 1;
      if (!finishRecord()) break;
      recordStartLine = lineNumber;
      continue;
    }

    fieldStarted = true;
    currentField += ch;
  }

  if (issues.length === 0) {
    if (inQuotes) {
      issues.push({
        severity: "ERROR",
        code: "MALFORMED_CSV_UNCLOSED_QUOTE",
        field: null,
        rowNumber: recordStartLine,
        message: `Unclosed quoted field starting on row ${recordStartLine}.`,
      });
    } else if (
      currentCells.length > 0 ||
      currentField.length > 0 ||
      fieldJustClosedQuote
    ) {
      finishRecord();
    }
  }

  if (issues.some((i) => i.severity === "ERROR")) {
    return {
      ok: false,
      fileSha256,
      byteSize,
      hadUtf8Bom,
      headers: [],
      normalizedHeaders: [],
      rows: [],
      issues,
    };
  }

  if (rawRecords.length === 0) {
    return {
      ok: false,
      fileSha256,
      byteSize,
      hadUtf8Bom,
      headers: [],
      normalizedHeaders: [],
      rows: [],
      issues: [
        {
          severity: "ERROR",
          code: "EMPTY_FILE",
          field: null,
          rowNumber: null,
          message: "CSV contains no header or data rows.",
        },
      ],
    };
  }

  const headerRecord = rawRecords[0]!;
  const headers = headerRecord.cells.map((h) => h.trim());

  // Detect wrong delimiter (semicolon, tab, or pipe in a single-column header)
  if (headers.length === 1 && /[;\t|]/.test(headers[0]!)) {
    return {
      ok: false,
      fileSha256,
      byteSize,
      hadUtf8Bom,
      headers,
      normalizedHeaders: [],
      rows: [],
      issues: [
        {
          severity: "ERROR",
          code: "UNSUPPORTED_DELIMITER",
          field: null,
          rowNumber: headerRecord.rowNumber,
          message:
            "Unsupported CSV delimiter detected (semicolon, tab, or pipe). Only comma-separated UTF-8 CSV is supported.",
        },
      ],
    };
  }

  // Validate headers: no blank headers, no case-insensitive duplicates
  const normalizedHeaders: string[] = [];
  const seenHeaders = new Set<string>();
  for (let idx = 0; idx < headers.length; idx += 1) {
    const rawH = headers[idx]!;
    if (rawH.length === 0) {
      issues.push({
        severity: "ERROR",
        code: "MISSING_HEADER",
        field: `column_${idx + 1}`,
        rowNumber: headerRecord.rowNumber,
        message: `Header column ${idx + 1} is blank.`,
      });
      normalizedHeaders.push("");
      continue;
    }
    const norm = rawH.toLowerCase();
    if (seenHeaders.has(norm)) {
      issues.push({
        severity: "ERROR",
        code: "DUPLICATE_HEADER",
        field: rawH,
        rowNumber: headerRecord.rowNumber,
        message: `Duplicate CSV header column "${rawH}".`,
      });
    }
    seenHeaders.add(norm);
    normalizedHeaders.push(norm);
  }

  const parsedRows: ParsedCsvRow[] = [];
  for (let r = 1; r < rawRecords.length; r += 1) {
    const rec = rawRecords[r]!;
    if (rec.cells.length !== headers.length) {
      issues.push({
        severity: "ERROR",
        code: "INCONSISTENT_COLUMN_COUNT",
        field: null,
        rowNumber: rec.rowNumber,
        message: `Row ${rec.rowNumber} has ${rec.cells.length} column(s), expected ${headers.length}.`,
      });
      continue;
    }

    const byHeader: Record<string, string> = {};
    for (let c = 0; c < normalizedHeaders.length; c += 1) {
      const key = normalizedHeaders[c]!;
      if (key) {
        byHeader[key] = rec.cells[c]!;
      }
    }
    parsedRows.push({
      rowNumber: rec.rowNumber,
      cells: rec.cells,
      byHeader,
    });
  }

  return {
    ok: !issues.some((i) => i.severity === "ERROR"),
    fileSha256,
    byteSize,
    hadUtf8Bom,
    headers,
    normalizedHeaders,
    rows: parsedRows,
    issues,
  };
}
