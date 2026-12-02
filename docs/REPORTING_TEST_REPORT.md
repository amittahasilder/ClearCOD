# ClearCOD — Financial Reports & Analytics Test Report (Step 11)

**Date**: 2026-12-02  
**Target Environment**: Isolated Neon PostgreSQL 18.7 dev branch (`dev-migration-test`, `ep-young-thunder-bi5ywtn5`, database `clearcod`, TLSv1.3 `verify-full`)  
**Production Endpoint Verification**: `ep-billowing-glade` strictly rejected and untouched.

## 1. Database & Role Security Verification
- `npm.cmd run db:check`: **PASS** (TLSv1.3 `authorized=true`, credential separation verified)
- `npm.cmd run db:verify-role`: **PASS** (`clearcod_app` remains read-only on financial tables; zero new write privileges introduced)
- Permanent DB Role Audit: **PASS** (13 permanent `clearcod_*` roles, 0 temporary roles)
- Read-only snapshot enforcement: All reporting queries execute inside `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`.

## 2. Automated Test Results
### Offline Unit Tests (`npm.cmd test`)
- **48 / 48 PASS** (0 failed, 0 skipped)

### Step 11 Live Integration Suite (`npm.cmd run test:reports`)
- **6 / 6 PASS** (0 failed, 0 skipped):
  - `RPT-1`: 5-role RBAC, suspended/unverified rejection, 405 method guards, `Cache-Control: private, no-store`, operational vs. financial field separation (`OPERATIONS` zero financial fields), module boundary (`VIEWER` denied discrepancies) — **PASS**
  - `RPT-2`: Exact `283000 / 281000 / 180000 → 101000 (64.06%) → 281000 / 0 (100.00%)` scenario, signed variance unchanged (`2000`), verified across overview, settlements, couriers, receipts, outstanding — **PASS**
  - `RPT-3`: Missing expected vs. explicit zero (`completeExpected = null`, `missingExpectedBatchCount = 3`), negative settlement exclusion from positive awaiting totals, `> MAX_SAFE_INTEGER` (`9007199254740993`) exact NUMERIC/BigInt aggregation — **PASS**
  - `RPT-4`: Synthetic vs. legacy isolation, cross-tenant isolation, production/unapproved synthetic rejection (`403`), superseded discrepancy exclusion — **PASS**
  - `RPT-5`: `Asia/Dhaka` date-range boundaries, granularity (`daily`/`weekly`/`monthly`), search/filters/pagination, operational shipment share percentages (`66.67%` / `33.33%`) — **PASS**
  - `RPT-6`: Secure CSV export, CWE-1236 formula-injection neutralization (`'=CMD|...`, `'+SUM(...)`), `422 EXPORT_LIMIT_EXCEEDED` on `maxRows`, safe headers, and zero financial DB mutations — **PASS**

### Full Live Integration Regression (All 17 Suites)
- **153 / 153 PASS** (0 failed, 0 skipped) across all 17 live integration suites (`--test-concurrency=1`).

## 3. Static Analysis & Production Build
- `npm.cmd run lint`: **PASS** (0 warnings, 0 errors)
- `npx.cmd tsc --noEmit`: **PASS** (0 errors)
- `npm.cmd run build`: **PASS** (67/67 routes built cleanly)

## 4. Isolated Headless Chromium Browser QA (5 / 5 PASS)
- `BQA-1` **PASS**: `OWNER` desktop (1440×900) `/dashboard/reports` renders exact KPIs (`৳2830.00`, `৳2810.00`, `৳1800.00`, `৳1010.00`), trend SVG chart, and 0 horizontal overflow.
- `BQA-2` **PASS**: Interactive CSV export button triggers authenticated export and displays confirmation banner.
- `BQA-3` **PASS**: Tablet (1024×768) and Mobile (390×844) layouts responsive with 0 horizontal overflow.
- `BQA-4` **PASS**: `VIEWER` sees financial reports and CSV export, with Discrepancies tab hidden.
- `BQA-5` **PASS**: `OPERATIONS` sees operational Shipments report ONLY with zero financial tabs or financial values.
- **Console Errors**: `0` | **Page Exceptions**: `0`.
