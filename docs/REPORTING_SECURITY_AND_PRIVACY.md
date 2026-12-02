# ClearCOD — Reporting Security, RBAC & Privacy Specification (Step 11)

## 1. Role-Based Access Control Matrix
| Role | `GET /api/reports/overview`, `/settlements`, `/couriers`, `/receipts`, `/outstanding` | `GET /api/reports/discrepancies` | `GET /api/reports/shipments` (Operational, 0 Financial Fields) | `GET /api/reports/export` (Financial) | `GET /api/reports/export?report=discrepancies` | `GET /api/reports/export?report=shipments` |
| --- | --- | --- | --- | --- | --- | --- |
| `OWNER` | Allowed | Allowed | Allowed | Allowed | Allowed | Allowed |
| `ADMIN` | Allowed | Allowed | Allowed | Allowed | Allowed | Allowed |
| `FINANCE` | Allowed | Allowed | Allowed | Allowed | Allowed | Allowed |
| `VIEWER` | Allowed | **Denied (`403`)** | Allowed | Allowed | **Denied (`403`)** | Allowed |
| `OPERATIONS` | **Denied (`403`)** | **Denied (`403`)** | Allowed (operational only) | **Denied (`403`)** | **Denied (`403`)** | Allowed (operational only) |
| Suspended / Unverified / Unauthenticated | **Denied (`401`/`403`)** | **Denied (`401`/`403`)** | **Denied (`401`/`403`)** | **Denied (`401`/`403`)** | **Denied (`401`/`403`)** | **Denied (`401`/`403`)** |

- Module-specific permission preservation: `VIEWER` lacks `discrepancies:read`, so `/api/reports/discrepancies` and discrepancy CSV exports return `403`, and `/api/reports/overview` returns `discrepancyAccessGranted: false, discrepancies: null`.
- All 8 reporting endpoints reject `POST`, `PUT`, `PATCH`, and `DELETE` with `405 Method Not Allowed`.
- Every response includes `Cache-Control: private, no-store` and `X-Request-Id`.

## 2. Provenance & Production Policy Controls
- `SYNTHETIC_TEST` and `LEGACY_UNCLASSIFIED` are strictly segregated; no endpoint merges their totals.
- `SYNTHETIC_TEST` reports enforce `resolveServerSyntheticImportPolicy(organizationId)` — failing closed (`403`) in production (`NODE_ENV=production`) and in any unapproved workspace.
- `LEGACY_UNCLASSIFIED` records are explicitly labeled as historical unclassified records, never as verified real financial data.

## 3. CSV Export Security & Privacy
- **Formula-Injection Protection (CWE-1236)**: Every CSV cell passes through `sanitizeCsvExportCell` (`src/lib/csv/parser.ts`), neutralizing leading whitespace/control characters followed by `=`, `+`, `-`, `@`, `\t`, or `\r` with a leading single quote (`'`), and RFC 4180 quoting commas/quotes/newlines.
- **Bounded Export Size**: Strictly capped at `MAX_CSV_EXPORT_ROWS = 5,000` (overridable downward via `maxRows`). Exceeding the limit returns `422 EXPORT_LIMIT_EXCEEDED` instead of silently truncating.
- **Safe Headers & Zero Server Storage**: Streamed directly as `text/csv; charset=utf-8` with `Content-Disposition: attachment; filename="clearcod-report-<type>-<prov>-<YYYY-MM-DD>.csv"`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store`. Never written to `public/`.
- **Data Minimization**: Exports exclude customer phone numbers, addresses, emails, credentials, tokens, and internal SQL details. Operational shipment exports contain zero monetary columns.
