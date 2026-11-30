# ClearCOD — CSV Parser & Regression Test Report (Step 08A)

**Date:** 2026-11-30  
**Target Database:** Isolated Neon development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, PostgreSQL `18.7 (3190d2f)`, `TLSv1.3 verify-full`)  
**Production Branch (`ep-billowing-glade`):** Untouched  
**Schema Changes in Step 08A:** None (13 `public.*` tables, 12 `FORCE RLS`, 5 `auth.*` tables, 17 migrations `0000`–`0016`, 23 public triggers, 9 permanent roles, 0 temporary roles)

---

## 1. Exact Verified Test & Verification Results

| Suite / Command | Passed | Failed | Skipped / Pending | Execution Mode | Status |
| --- | ---: | ---: | ---: | --- | --- |
| `npm.cmd run test:csv` (Step 08A offline CSV parser, adapters & matcher) | 6 | 0 | 0 | **100% Offline (No DB/Email)** | **PASS** |
| `npm.cmd test` (All offline unit + SQL + CSV tests) | 37 | 0 | 0 | **100% Offline** | **PASS** |
| `npm.cmd run db:check` (Pooled + Direct TLSv1.3 verify-full) | 2 | 0 | 0 | Neon dev | **PASS** |
| `npm.cmd run db:verify-role` (Negative privilege checks) | 10 | 0 | 0 | Neon dev | **PASS** |
| `node scripts/db-verify-schema.ts` (Schema, RLS, triggers, migrations) | Verified | 0 | 0 | Neon dev | **PASS** |
| Permanent PostgreSQL role audit (`pg_roles`) | 9 perm, 0 temp | 0 | 0 | Neon dev | **PASS** |
| `npm.cmd run test:integration` (Step 05B.4B RLS & Concurrency) | 13 | 0 | 0 | Neon dev | **PASS** |
| `npm.cmd run test:financial-integrity` (Step 07A Financial Guards) | 11 | 0 | 0 | Neon dev | **PASS** |
| `npm.cmd run test:auth` (Step 06A–06B.1 Auth & Email Verification) | 18 | 0 | 0 | Loopback HTTP + Neon dev | **PASS** |
| `npm.cmd run test:identity` (Step 06B.2 Identity Mapping) | 10 | 0 | 0 | Loopback HTTP + Neon dev | **PASS** |
| `npm.cmd run test:organization` (Step 06C Org Onboarding) | 9 | 0 | 0 | Loopback HTTP + Neon dev | **PASS** |
| `npm.cmd run test:rbac` (Step 06D Team & RBAC) | 8 | 0 | 0 | Loopback HTTP + Neon dev | **PASS** |
| `npm.cmd run test:api` (Step 07B Core Business APIs) | 7 | 0 | 0 | Loopback HTTP + Neon dev | **PASS** |
| `npm.cmd run test:orders` (Step 07C Orders Management) | 8 | 0 | 0 | Loopback HTTP + Neon dev | **PASS** |
| `npm.cmd run test:shipments` (Step 07D Couriers & Shipments) | 8 | 0 | 0 | Loopback HTTP + Neon dev | **PASS** |
| `npm.cmd run lint` (ESLint) | 0 errors, 0 warnings | 0 | 0 | Offline | **PASS** |
| `npx.cmd tsc --noEmit` (TypeScript strict check) | 0 errors | 0 | 0 | Offline | **PASS** |
| `npm.cmd run build` (Next.js 16.4.6 Turbopack production build) | 39/39 routes built | 0 | 0 | Offline | **PASS** |

---

## 2. Step 08A Offline Parser Suite Breakdown (`tests/csv-import-parser.test.ts`)

| Test Case | Verified Behaviors | Result |
| --- | --- | --- |
| **CSV-1** | Synthetic fixture (`tests/fixtures/synthetic-settlement-v1.csv`): delivered, partial-delivery (signed adjustment `-15.50`), returned (negative net `-60.00`), quoted embedded commas & escaped `""`, leading-zero consignment preservation (`"00012345"`), missing optional fees (`null`) strictly distinct from explicit `"0.00"` (`0n`), `merchantExpected === null` (never copies courier fees) | **PASS** |
| **CSV-2** | UTF-8 BOM stripping, `CRLF` & `LF` line endings, skipped blank lines with exact physical line numbers, stable SHA-256 file fingerprint, deterministic `previewFingerprint` | **PASS** |
| **CSV-3** | Missing blank headers, case-insensitive duplicate headers, unclosed quotes, unescaped inner quotes, trailing chars after closing quote, inconsistent column counts, semicolon/tab delimiter rejection, UTF-16 BOM rejection, NUL binary byte rejection, max file bytes / row count / column count / field bytes enforcement | **PASS** |
| **CSV-4** | Exact `> Number.MAX_SAFE_INTEGER` monetary parsing (`9007199254740999.05` -> `900719925474099905n`), missing vs explicit zero, excessive decimals (`125.125`), 64-bit `BIGINT` overflow, negative fee rejection, scientific notation rejection, ambiguous regional date (`01/02/2026`), impossible date (`2026-02-30`), invalid period range, unknown status, unsupported currency (`USD`) | **PASS** |
| **CSV-5** | Classification of `VALID_MATCHED`, `VALID_UNMATCHED`, `AMBIGUOUS_MATCH` (>1 candidates & merchant account ref mismatch), `DUPLICATE_IN_FILE`, `DUPLICATE_EXISTING_EVENT` (cross-file business dedupe), `CONFLICTING_SOURCE_DATA` (re-statement with different net), `DUPLICATE_FILE_SHA256`, and strict cross-tenant isolation (Org B shipments never matched by Org A) | **PASS** |
| **CSV-6** | All real courier adapters (`PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, `PAPERFLY_SETTLEMENT`) explicitly `NOT_VALIDATED` and fail closed; `SYNTHETIC_TEST_V1` blocked when `allowSyntheticTestAdapter: false`; unknown real-like headers rejected as `UNSUPPORTED_FORMAT`; formula-like untrusted values (`=CMD...`, `+SUM...`, `@SUM(1,2)`) stored safely as inert text + warned + neutralized by `sanitizeCsvExportCell` | **PASS** |

---

## 3. Unresolved Real Courier Source Requirements

No real courier settlement CSVs or contractual fee schedules have been supplied yet. Before enabling any real Bangladesh courier adapter in production, the 14-point checklist in `docs/COURIER_SOURCE_VALIDATION.md` must be completed for each target courier.
