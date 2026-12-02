# ClearCOD Observability Architecture (Step 12C.1)

## 1. Separation of Security Audit Logs vs Diagnostic Logs
- **Security & Financial Audit Logs (`public.audit_logs`):** Immutable, append-only PostgreSQL records written atomically inside `SECURITY DEFINER` transactions. Protected by `FORCE RLS` and no-update/no-delete triggers.
- **Application Diagnostic Logs (`src/server/observability/logger.ts`):** Lightweight JSON logs emitted to stdout/stderr (or an injectable sink) for latency, error categories, and dependency availability. Strictly separate from `public.audit_logs`.

## 2. Structured Log Schema & Sanitization Rules
Every record emitted by `logStructuredEvent` contains:
- `timestamp` (ISO-8601 UTC)
- `severity` (`info` | `warn` | `error`)
- `event` (sanitized short identifier)
- `requestId` (correlation ID from validated `X-Request-Id` or generated UUID)
- Optional: `route` (normalized low-cardinality template, e.g. `/api/orders/:id`), `httpStatus`, `durationMs`, `errorCategory`, `dependency`, `dependencyAvailable`, and bounded `metadata` (max 12 keys).

### Security & Anti-Abuse Protections
- **Log Injection Prevention:** Strips `\r`, `\n`, `\t`, control characters, and ANSI escape sequences.
- **Volume Control:** Truncates string values to `160` characters and caps metadata to `12` entries.
- **Zero Secret / PII Leakage:** Automatically redacts sensitive keys (`password`, `token`, `secret`, `cookie`, `apiKey`, `connectionString`, `email`, `phone`, `csv`, `amountPoisha`, `verificationUrl`, `resetUrl`, `invitationUrl`) and value patterns (`npg_*`, `re_*`, `postgres://`, `*.upstash.io`, `Bearer *`, email addresses, JWTs) to `[REDACTED]`.

## 3. Low-Cardinality Monitoring Hooks (`src/server/observability/metrics.ts`)
Tracks bounded in-process metrics without high-cardinality labels (UUIDs and tokens are collapsed via `normalizeRoutePath`, capped at 64 tracked routes and 200 latency samples/route):
- Per-route request count, `4xx`/`5xx` counts, and rolling `p50`/`p95` latency
- Global `http429Count` and `http503Count`
- `dependencyFailures` (`database`, `auth_database`, `redis`, `email_provider`)
- `financialGatewayErrors` (by sanitized error code)
- Configurable `registerAlertHandler(handler)` hook for external alerting integration.

**Honest Limitation:** External hosted log aggregation (Datadog/BetterStack/CloudWatch) and external alert delivery (PagerDuty/Slack) are **NOT YET PROVISIONED** and remain a production release blocker (`docs/RELEASE_BLOCKERS.md`).
