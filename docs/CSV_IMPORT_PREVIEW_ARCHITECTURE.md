# ClearCOD — CSV Import Preview Architecture (Step 08B.1)

**Milestone:** Step 08B.1 — Secure CSV Upload, Validation, Shipment Matching & Import Preview  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL `18.7`)  
**Schema Changes:** **None** (17 existing migrations `0000`–`0016`, 13 `public.*` tables, 12 `FORCE RLS`, 5 `auth.*` tables, 23 public triggers, 9 permanent roles)  
**Database Write Posture:** **Strictly Read-Only** (`clearcod_app` retains zero direct write grants; zero rows are created or modified during preview)

---

## 1. End-to-End Preview Pipeline

```mermaid
flowchart TD
    UI["/dashboard/import (OWNER / ADMIN / FINANCE only)"] -->|"multipart/form-data (file, courierId, adapterId)"| API["POST /api/imports/preview"]
    API --> CSRF["1. Same-Origin CSRF Guard"]
    CSRF --> Auth["2. Pre-Body Auth + imports:preview RBAC Check"]
    Auth --> Bound["3. Streaming Request Byte Cap (5 MiB + 128 KiB headroom)"]
    Bound --> Fields["4. Strict Multipart Allowlist (file, courierId, adapterId only)"]
    Fields --> Rate["5. Per-User Per-Workspace Rate Limit (20 req/min)"]
    Rate --> Policy["6. Fail-Closed Adapter Registry & Server-Side Synthetic Workspace Allowlist"]
    Policy --> Courier["7. Tenant-Scoped Courier Lookup (404 cross-tenant)"]
    Courier --> FileCheck["8. Filename Sanitization, Extension/MIME/Magic-Byte Rejection"]
    FileCheck --> Parse["9. In-Memory Pure-TS RFC 4180 Parser (5 MiB / 5,000 rows / 64 cols / 4 KiB cell)"]
    Parse --> BatchDB["10. 3 Bounded Batched Parameterized SELECT Queries under FORCE RLS (Zero N+1)"]
    BatchDB --> Match["11. Deterministic Normalization, Matching & Exact BigInt Aggregation"]
    Match --> Resp["12. JSON Response (previewOnly: true, commitSupported: false, recordsPersistedCount: 0)"]
```

---

## 2. Core Components & Source Files

| Layer | File | Responsibility |
| --- | --- | --- |
| **RBAC Registry** | `src/lib/rbac/permissions.ts` | Activates `imports:preview` (`OWNER`, `ADMIN`, `FINANCE` only; denied for `OPERATIONS`, `VIEWER`) and reserves `imports:commit` in `FUTURE_RESERVED_PERMISSIONS` |
| **Shared Preview DTO & File Guard** | `src/lib/csv/preview-types.ts` | `MAX_CSV_UPLOAD_BYTES` (`5 MiB`), `MAX_MULTIPART_REQUEST_BYTES`, `SYNTHETIC_TEST_V1_SAMPLE_CSV`, `sanitizeUploadedFilename`, `validateUploadedCsvFile` (magic-byte + extension + MIME blocking) |
| **Server-Side Synthetic Policy** | `src/server/services/import-preview-policy.ts` | Pure `evaluateSyntheticImportPolicy(...)` and `resolveServerSyntheticImportPolicy(organizationId)` — ALWAYS rejects `NODE_ENV=production`, requires `CLEARCOD_ALLOW_SYNTHETIC_CSV_IMPORT=true`, and requires exact verified `organization.id` UUID in server-side allowlist |
| **Read-Only Live Matching Service** | `src/server/services/import-preview.ts` | `generateCsvImportPreview(...)` running inside `withAuthorizedTenantTransaction(..., { requiredPermission: "imports:preview" })` using 3 bounded batched queries, exact `bigint` poisha totals, and zero DB mutations |
| **Hardened Multipart Route** | `src/app/api/imports/preview/route.ts` | `POST`-only endpoint (`GET`/`PUT`/`PATCH`/`DELETE` -> `405`) enforcing CSRF, pre-body auth/RBAC, `multipart/form-data`, streaming byte cap BEFORE buffering, and strict field allowlist |
| **Protected Dashboard UI** | `src/app/dashboard/import/page.tsx`, `src/components/imports/csv-import-preview-panel.tsx`, `src/components/dashboard/dashboard-shell.tsx` | Role-gated `/dashboard/import` page with mandatory `Development Test Format Only` and `Preview only` banners, drag-and-drop upload, downloadable synthetic sample, KPI summary cards, Courier Reported vs Independent Merchant Expected totals, searchable/filterable/paginated preview table, and NO fake Confirm Import button |

---

## 3. Batched PostgreSQL Read Queries (Zero N+1)

Inside a single read-only tenant transaction (`SET LOCAL app.current_org_id = $orgId` with `FORCE RLS`), `generateCsvImportPreview` runs at most **3 bounded batched parameterized queries** regardless of whether the CSV contains 1 row or 5,000 rows:

1. **Candidate Shipments + Linked Order Expected COD:**
   - Filters `public.shipments` LEFT JOIN `public.orders` by `organization_id = $1`, `courier_id = $2`, and `lower(trim(consignment_id)) = ANY($3::text[])`.
2. **Existing Settled Events Snapshot:**
   - Filters `public.settlement_items` JOIN `public.settlement_batches` JOIN `public.shipments` by `organization_id = $1`, `courier_id = $2`, and `lower(trim(consignment_id)) = ANY($3::text[])`.
   - Live matching classifies already-settled consignments as `DUPLICATE_EXISTING_EVENT` (identical reported net) or `CONFLICTING_SOURCE_DATA` (conflicting reported net).
   - **Honest Step 08B.2 Disclosure:** `businessEventDedupeNotice` explicitly informs the client that consignment-level settlement linkage and file SHA-256 checks run live today, while persisted cross-file `business_event_key` storage awaits the Step 08B.2 schema migration.
3. **Processed File SHA-256 Deduplication:**
   - Checks `public.import_records` for an existing `PENDING` or `PROCESSED` `SETTLEMENT_STATEMENT` with the same `file_sha256` inside the same `organization_id`.

---

## 4. Exact BigInt Monetary Semantics & Financial Honesty

- **No Float Arithmetic:** All currency parsing, summing, and formatting use exact 64-bit `bigint` integer poisha strings (preserving values strictly greater than `Number.MAX_SAFE_INTEGER`, e.g. `9007199254740999.05` BDT -> `"900719925474099905"` poisha).
- **Missing vs Explicit Zero:** Blank cells remain `null` (never coerced to `"0"`), while explicit `"0.00"` cells normalize to `"0"`.
- **Negative Net Settlements Supported:** Returned parcels whose return charges exceed COD produce exact negative integer poisha totals (e.g. `"-6000"`).
- **Independent Expected Totals:** `merchantExpectedTotals` sums `orders.expected_cod_poisha` for distinct matched orders, sets `feeScheduleStatus: "NOT_CONFIGURED"`, and returns `expectedNetSettlementPoisha: null` / `expectedNetSettlementBdt: null`. Courier-reported fees are **never** copied into merchant-expected figures.
- **Preview-Only Contract:** Every successful response asserts `previewOnly: true`, `commitSupported: false`, and `recordsPersistedCount: 0`. No import commit endpoint exists in Step 08B.1.
