# ClearCOD — Financial Reports & Analytics Architecture (Step 11)

## 1. Purpose & Design Principles
Step 11 delivers **read-only, tenant-isolated financial reporting, operational shipment analytics, and bounded CSV exports** for ClearCOD on the development branch (`dev-migration-test`).

Key architectural guarantees:
- **Strictly Read-Only**: Zero new financial write endpoints, zero database write grants, and every reporting service runs inside `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`.
- **Consistent Snapshot**: Related KPIs, trend charts, courier comparisons, and tables within each report request execute inside a single PostgreSQL `REPEATABLE READ` snapshot transaction with transaction-local `app.current_org_id` and `FORCE RLS` on `clearcod_app`.
- **Zero Join Fan-Out / Zero Double Counting**: `settlement_items` and `receipt_allocations` are always pre-aggregated in independent CTEs before joining to `settlement_batches` or `couriers`. Discrepancy reports strictly filter `dc.is_superseded = false AND rr.status = 'ACTIVE'` so superseded reconciliation runs are never double-counted.
- **Exact Precision**: All monetary values are stored in signed 64-bit `BIGINT` poisha, aggregated via overflow-safe PostgreSQL `NUMERIC`, parsed via arbitrary-precision `BigInt`, and serialized as exact decimal BDT strings (`"2830.00"`). Zero floating-point arithmetic is used for totals or percentages.
- **Strict Provenance Isolation**: `SYNTHETIC_TEST` and `LEGACY_UNCLASSIFIED` records are NEVER combined. `SYNTHETIC_TEST` reports fail closed (`403`) in production and unapproved workspaces.

## 2. Reporting Services (`src/server/services/reports.ts`)
1. `getFinancialOverviewReport` (`GET /api/reports/overview`)
2. `getSettlementsReport` (`GET /api/reports/settlements`)
3. `getCouriersReport` (`GET /api/reports/couriers`)
4. `getReceiptsReport` (`GET /api/reports/receipts`)
5. `getOutstandingReport` (`GET /api/reports/outstanding`)
6. `getDiscrepanciesReport` (`GET /api/reports/discrepancies`)
7. `getShipmentsReport` (`GET /api/reports/shipments` — operational only, zero financial fields)
8. `exportReportCsv` (`GET /api/reports/export` — bounded to `MAX_CSV_EXPORT_ROWS = 5,000`)

## 3. Dashboard UI (`/dashboard/reports`)
- Implemented in `src/app/dashboard/reports/page.tsx` and `src/components/reports/reports-dashboard-panel.tsx`, enabled in the main sidebar navigation.
- Uses zero-dependency accessible SVG charts (Expected vs. Reported Settlement Trend with exact-value hover/focus tooltips, Courier Comparison bar chart, Positive Settlement Confirmation Progress bar, and Shipment Status Breakdown).
- Role-sensitive rendering:
  - `OWNER`, `ADMIN`, `FINANCE`: all financial tabs + Discrepancies tab + Operational Shipments tab + CSV exports.
  - `VIEWER`: financial overview, settlements, couriers, receipts, outstanding, operational shipments + CSV exports; **Discrepancies tab hidden** (lacks `discrepancies:read`).
  - `OPERATIONS`: **Operational Shipments report only**, zero financial tabs, zero financial KPIs or columns.
