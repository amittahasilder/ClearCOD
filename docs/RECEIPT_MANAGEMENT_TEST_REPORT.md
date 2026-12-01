# ClearCOD — Merchant Receipt Management Test Report (Step 10B)

**Date:** 2026-12-01  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL 18.7, `ep-young-thunder-bi5ywtn5`, TLS 1.3 `verify-full`)  
**Production Touched:** None (`ep-billowing-glade` strictly rejected)

---

## 1. Database & Security Audits

| Check | Command | Result | Details |
| --- | --- | :---: | --- |
| Connectivity & TLS | `npm.cmd run db:check` | **PASS** | Pooled (`clearcod_app`) & Direct (`clearcod_owner`) verified on `clearcod`, TLS 1.3 `authorized=true`, credentials separated |
| Runtime Role Audit | `npm.cmd run db:verify-role` | **PASS** | `allChecksPassed: true`, `clearcod_app` SELECT-only on 17 RLS tables, 14/14 negative privilege tests blocked (`42501`) |
| Schema Audit | `node scripts/db-verify-schema.ts` | **PASS** | 18 public tables, 25 applied migrations (`0000`–`0024`), 40 triggers, 0 cascade-delete FKs |
| Definer Provisioning | `node scripts/db-provision-receipt-role.ts` | **PASS** | `clearcod_receipt_definer`: `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`; `search_path=pg_catalog, pg_temp`; `PUBLIC`/`clearcod_auth` revoked |

---

## 2. Step 10B Live Integration Suite (`npm.cmd run test:receipts`)

**Result:** **8 passed, 0 failed, 0 skipped, 0 blocked**

| Test ID | Scope Verified | Status |
| --- | --- | :---: |
| `RCPT-1` | Unauthenticated (401), unverified, suspended (403), CSRF origin (403), Content-Type (415), 405 method guards, `Cache-Control: private, no-store` | **PASS** |
| `RCPT-2` | All 5 RBAC roles (`OWNER`/`ADMIN`/`FINANCE` read+create, `VIEWER` read-only, `OPERATIONS` 403), unapproved workspace (403), fail-closed production policy | **PASS** |
| `RCPT-3` | Identity/provenance/status spoofing rejected (`400`); zero, negative, malformed, 3-decimal, float, and 64-bit BIGINT overflow amounts rejected (`400`) | **PASS** |
| `RCPT-4` | `BANK_TRANSFER`, `MFS`, and `> Number.MAX_SAFE_INTEGER` (`9007199254740999.05` BDT = `900719925474099905` poisha) receipts created atomically with `RECEIPT_SYNTHETIC_CREATED` audit logs and zero unintended settlement/allocation mutations | **PASS** |
| `RCPT-5` | Actor-bound idempotency replay (`200` + `Idempotency-Replayed: true`), payload/actor conflicts (`409`), case-insensitive duplicate reference (`409`), and 5-way concurrent duplicate race (exactly 1 winner) | **PASS** |
| `RCPT-6` | Cross-tenant courier (`404 COURIER_NOT_FOUND`) & receipt (`404`) isolation and immediate post-demotion rejection (`FINANCE -> VIEWER` -> `403`) | **PASS** |
| `RCPT-7` | Dashboard summary excludes `SYNTHETIC_TEST` receipts, synthetic receipt allocation blocked (`409 SYNTHETIC_RECEIPT_NOT_ALLOCATABLE`), legacy positive control allocation succeeds (`201`) | **PASS** |
| `RCPT-8` | `clearcod_app` direct DML blocked (`42501`), definer role flags verified, immutability & allocation-block triggers reject even `clearcod_owner`, legacy record remains `LEGACY_UNCLASSIFIED`, failed create rolls back atomically | **PASS** |

---

## 3. Complete Regression & Build Summary

| Suite / Check | Passed | Failed | Skipped | Status |
| --- | :---: | :---: | :---: | :---: |
| `npm.cmd test` (all unit tests, incl. `test:csv` 9 & `test:reconciliation` 8) | 48 | 0 | 0 | **PASS** |
| `npm.cmd run test:integration` | 13 | 0 | 0 | **PASS** |
| `npm.cmd run test:financial-integrity` | 11 | 0 | 0 | **PASS** |
| `npm.cmd run test:auth` | 18 | 0 | 0 | **PASS** |
| `npm.cmd run test:identity` | 10 | 0 | 0 | **PASS** |
| `npm.cmd run test:organization` | 9 | 0 | 0 | **PASS** |
| `npm.cmd run test:rbac` | 8 | 0 | 0 | **PASS** |
| `npm.cmd run test:api` | 7 | 0 | 0 | **PASS** |
| `npm.cmd run test:orders` | 8 | 0 | 0 | **PASS** |
| `npm.cmd run test:shipments` | 8 | 0 | 0 | **PASS** |
| `npm.cmd run test:import-preview` | 7 | 0 | 0 | **PASS** |
| `npm.cmd run test:import-commit` | 9 | 0 | 0 | **PASS** |
| `npm.cmd run test:reconciliation-api` | 5 | 0 | 0 | **PASS** |
| `npm.cmd run test:discrepancies` | 9 | 0 | 0 | **PASS** |
| `npm.cmd run test:settlements` | 9 | 0 | 0 | **PASS** |
| `npm.cmd run test:receipts` (Step 10B) | 8 | 0 | 0 | **PASS** |
| **Total Live Integration Tests** | **139** | **0** | **0** | **PASS** |
| **Total Automated Tests** | **187** | **0** | **0** | **PASS** |
| `npm.cmd run lint` | 0 errors, 0 warnings | 0 | — | **PASS** |
| `npx.cmd tsc --noEmit` | 0 errors | 0 | — | **PASS** |
| `npm.cmd run build` | Compiled & built | 0 | — | **PASS** |

---

## 4. Isolated Headless Chromium Browser QA

- **6/6 checks passed, 0 failed, 0 console errors, 0 uncaught page errors** (isolated temporary profile; personal Chrome settings untouched):
  1. `OWNER` desktop (1440×900) `/dashboard/receipts`: sidebar link enabled (no "Soon"), synthetic notice visible, "+ Record Synthetic Receipt" CTA visible, 0 horizontal overflow.
  2. Interactive receipt creation on `/dashboard/receipts/new` -> redirect to `/dashboard/receipts/[id]` showing `৳2450.50`, `RECEIPT_SYNTHETIC_CREATED` audit trail, and zero allocation buttons.
  3. Desktop, Tablet (1024×768), and Mobile (390×844) responsive layouts: 0 horizontal overflow.
  4. `VIEWER` role: read-only access on `/dashboard/receipts` (create CTA hidden) and "Access Restricted" on `/dashboard/receipts/new`.
  5. `OPERATIONS` role: "Access Restricted" on `/dashboard/receipts` with zero receipt data leaked.
  6. Console & runtime exceptions: 0 errors.
