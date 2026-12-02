export type LogSeverity = "info" | "warn" | "error";

export interface StructuredLogInput {
  readonly severity: LogSeverity;
  readonly event: string;
  readonly requestId?: string;
  readonly route?: string;
  readonly httpStatus?: number;
  readonly durationMs?: number;
  readonly errorCategory?: string;
  readonly dependency?: "database" | "auth_database" | "redis" | "email_provider";
  readonly dependencyAvailable?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface StructuredLogRecord {
  readonly timestamp: string;
  readonly severity: LogSeverity;
  readonly event: string;
  readonly requestId: string;
  readonly route?: string;
  readonly httpStatus?: number;
  readonly durationMs?: number;
  readonly errorCategory?: string;
  readonly dependency?: "database" | "auth_database" | "redis" | "email_provider";
  readonly dependencyAvailable?: boolean;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

const MAX_LOG_STRING_LEN = 160;
const MAX_METADATA_KEYS = 12;

const SENSITIVE_KEY_PATTERN =
  /pass(word|phrase)?|secret|token|cookie|auth(orization)?|api[_-]?key|conn(ection)?[_-]?str|database[_-]?url|email|phone|mobile|address|body|csv|payload|verification[_-]?url|reset[_-]?url|invitation[_-]?url|poisha|amount|cod/i;

const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /npg_[A-Za-z0-9_-]{6,}/g,
  /re_[A-Za-z0-9_-]{12,}/g,
  /postgres(?:ql)?:\/\/\S+/gi,
  /https?:\/\/[A-Za-z0-9.-]+\.upstash\.io\S*/gi,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

const UUID_SEGMENT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT_PATTERN = /^\d+$/;
const LONG_TOKEN_SEGMENT_PATTERN = /^[A-Za-z0-9_-]{24,}$/;

/**
 * Strips CR/LF/control chars (prevents log injection), redacts secret/PII
 * patterns, and bounds length to prevent uncontrolled log volume.
 */
export function sanitizeLogString(raw: string): string {
  // Replace control characters (including CR, LF, NUL, ANSI escapes) with space
  let cleaned = raw
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ")
    .trim();

  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[REDACTED]");
  }

  if (cleaned.length > MAX_LOG_STRING_LEN) {
    cleaned = `${cleaned.slice(0, MAX_LOG_STRING_LEN)}...`;
  }
  return cleaned;
}

/**
 * Normalizes a URL path into a low-cardinality route template so UUIDs,
 * tokens, numeric IDs, and query strings never leak into logs or metrics.
 */
export function normalizeRoutePath(rawRoute: string): string {
  const withoutQuery = rawRoute.split("?")[0]?.split("#")[0] ?? "/";
  const cleaned = sanitizeLogString(withoutQuery);
  if (!cleaned.startsWith("/")) return "/unknown";

  const segments = cleaned
    .split("/")
    .filter((s) => s.length > 0)
    .slice(0, 8)
    .map((seg) => {
      if (UUID_SEGMENT_PATTERN.test(seg)) return ":id";
      if (NUMERIC_SEGMENT_PATTERN.test(seg)) return ":num";
      if (LONG_TOKEN_SEGMENT_PATTERN.test(seg)) return ":token";
      return seg.toLowerCase();
    });

  return `/${segments.join("/")}`;
}

export function sanitizeLogMetadata(
  raw: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, string | number | boolean>> | undefined {
  if (!raw) return undefined;
  const out: Record<string, string | number | boolean> = {};
  let count = 0;

  for (const [k, v] of Object.entries(raw)) {
    if (count >= MAX_METADATA_KEYS) break;
    const safeKey = sanitizeLogString(k).slice(0, 48);
    if (!safeKey) continue;

    if (SENSITIVE_KEY_PATTERN.test(safeKey)) {
      out[safeKey] = "[REDACTED]";
      count++;
      continue;
    }

    if (typeof v === "boolean") {
      out[safeKey] = v;
      count++;
    } else if (typeof v === "number" && Number.isFinite(v)) {
      out[safeKey] = v;
      count++;
    } else if (typeof v === "string") {
      out[safeKey] = sanitizeLogString(v);
      count++;
    }
  }

  return count > 0 ? out : undefined;
}

export function buildStructuredLogRecord(
  input: StructuredLogInput,
): StructuredLogRecord {
  const record: StructuredLogRecord = {
    timestamp: new Date().toISOString(),
    severity: input.severity,
    event: sanitizeLogString(input.event).slice(0, 80) || "app_event",
    requestId: input.requestId
      ? sanitizeLogString(input.requestId).slice(0, 64)
      : "system",
    ...(input.route ? { route: normalizeRoutePath(input.route) } : {}),
    ...(typeof input.httpStatus === "number"
      ? { httpStatus: input.httpStatus }
      : {}),
    ...(typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
      ? { durationMs: Math.max(0, Math.round(input.durationMs * 100) / 100) }
      : {}),
    ...(input.errorCategory
      ? { errorCategory: sanitizeLogString(input.errorCategory).slice(0, 64) }
      : {}),
    ...(input.dependency ? { dependency: input.dependency } : {}),
    ...(typeof input.dependencyAvailable === "boolean"
      ? { dependencyAvailable: input.dependencyAvailable }
      : {}),
    ...(input.metadata ? { metadata: sanitizeLogMetadata(input.metadata) } : {}),
  };

  return record;
}

export type StructuredLogSink = (record: StructuredLogRecord) => void;

let activeLogSink: StructuredLogSink | null = null;

export function setStructuredLogSink(sink: StructuredLogSink | null): void {
  activeLogSink = sink;
}

/**
 * Emits a sanitized diagnostic JSON log record.
 * Strictly separate from immutable PostgreSQL `public.audit_logs`.
 * Suppressed during automated `node --test` runs unless a custom sink is set
 * so test output remains clean and bounded.
 */
export function logStructuredEvent(
  input: StructuredLogInput,
  sinkOverride?: StructuredLogSink,
): StructuredLogRecord {
  const record = buildStructuredLogRecord(input);
  const sink = sinkOverride ?? activeLogSink;

  if (sink) {
    sink(record);
    return record;
  }

  if (process.env.NODE_ENV === "test") {
    return record;
  }

  const line = JSON.stringify(record);
  if (record.severity === "error") {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
  return record;
}
