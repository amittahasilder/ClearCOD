# ClearCOD â€” Atomic CSV Import Verification & Test Report (Step 08B.2)

**Milestone:** Step 08B.2 â€” Secure Atomic CSV Import, Durable Source Records & Import History  
**Target Environment:** Isolated Neon PostgreSQL `18.7 (3190d2f)` dev branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, `ap-southeast-1.aws.neon.tech`, `TLSv1.3 verify-full`)  
**Production Parent Branch (`ep-billowing-glade`):** **Untouched**

---

## 1. Complete Section 13 Regression & Verification Results

| Verification Check / Suite | Command | Result | Passed | Failed | Skipped | Notes |
| --- | --- | :---: | :---: | :---: | :---: | --- |
| DB Connection & Role Separation | `npm.cmd run db:check` | **PASS** | 2 | 0 | 0 | `clearcod_app` (pooled) + `clearcod_owner` (direct), `TLSv1.3 verify-full` |
| Negative App-Role Privilege Audit | `npm.cmd run db:verify-role` | **PASS** | 11 | 0 | 0 | `clearcod_app` SELECT-only on all 13 RLS tables (including `import_source_rows`), zero direct writes |
| Schema, RLS & Migration Audit | `node scripts/db-verify-schema.ts` | **PASS** | 14 tables | 0 | 0 | 14 `public.*` tables, 13 `FORCE RLS`, 0 `CASCADE` FKs, 21 composite tenant FKs, 21 `BIGINT` cols, 19 migrations (`0000`â€“`0018`) |
| Role & Trigger Audit | `verify_roles_07c.ts` | **PASS** | 10 roles | 0 | 0 | 10 permanent roles (`clearcod_import_definer` added), **0 temporary roles**, 27 public triggers, 5 auth tables |
| CSV Parser, Adversarial, Fuzz, Signing & Migration Unit Tests | `npm.cmd run test:csv` | **PASS** | 9 | 0 | 0 | Includes `CSV-8` (Step 08B.2 RBAC) & `CSV-9` (canonical event key, `null` vs `0` payload hash, HMAC-SHA256 / HKDF tokens, migrations `0017`/`0018` audit) |
| Full Unit Test Suite (Offline) | `npm.cmd test` | **PASS** | 40 | 0 | 0 | Independent of live database access (includes all 9 `test:csv` tests) |
| ESLint Static Analysis | `npm.cmd run lint` | **PASS** | 0 errors | 0 | 0 | 0 errors, 0 warnings |
| TypeScript Type Check | `npx.cmd tsc --noEmit` | **PASS** | 0 errors | 0 | 0 | Strict TS clean |
| Next.js Production Build (Offline) | `npm.cmd run build` | **PASS** | 45 routes | 0 | 0 | Independent of live DB; `/api/imports/*` & `/dashboard/import/history/*` built cleanly |
| DB Security & Concurrency Suite | `npm.cmd run test:integration` | **PASS** | 13 | 0 | 0 | RLS, cross-tenant isolation, concurrency, audit immutability |
| Financial Integrity Suite (07A) | `npm.cmd run test:financial-integrity` | **PASS** | 11 | 0 | 0 | Over-allocation guards, immutability, concurrency, gateway security |
| Authentication Security Suite (06B.1) | `npm.cmd run test:auth` | **PASS** | 18 | 0 | 0 | Registration, verification, login/logout, reset, CSRF, rate limits |
| User Identity Mapping Suite (06B.2) | `npm.cmd run test:identity` | **PASS** | 10 | 0 | 0 | Immutable `public.users` mapping & least-privilege DB boundaries |
| Organization Onboarding Suite (06C) | `npm.cmd run test:organization` | **PASS** | 9 | 0 | 0 | Atomic onboarding, tenant isolation, pooled connection safety |
| RBAC & Team Management Suite (06D) | `npm.cmd run test:rbac` | **PASS** | 8 | 0 | 0 | 5-role matrix, invitations, suspension, concurrency |
| Core Business APIs Suite (07B) | `npm.cmd run test:api` | **PASS** | 7 | 0 | 0 | Read APIs, idempotent receipt allocation, >MAX_SAFE_INTEGER precision |
| Orders Management Suite (07C) | `npm.cmd run test:orders` | **PASS** | 8 | 0 | 0 | Order lifecycle, optimistic locks, shipment/settlement guards |
| Couriers & Shipments Suite (07D) | `npm.cmd run test:shipments` | **PASS** | 8 | 0 | 0 | Courier/shipment CRUD, status transitions, concurrency races |
| CSV Import Preview Suite (08B.1) | `npm.cmd run test:import-preview` | **PASS** | 7 | 0 | 0 | Preview RBAC, allowlist, batched matching, zero-write guarantee |
| **Atomic CSV Import Suite (08B.2)** | **`npm.cmd run test:import-commit`** | **PASS** | **9** | **0** | **0** | **`CMT-1`â€“`CMT-9`: 5-role RBAC, tamper-proof tokens, stale checks, all-or-nothing, legacy fail-closed, >MAX_SAFE_INTEGER, null vs zero, negative net, 3-layer dedupe, idempotent replay/conflict, concurrency races, rollback, immutability, history isolation** |
| **Automated Browser QA (Chrome DevTools MCP)** | `browser` subagent | **BLOCKED** | 0 | 0 | 0 (1 blocked) | Local Chrome `DevToolsActivePort` unavailable (see Section 3) |

**Exact Verified Totals:**
- **Unit & Parser Tests:** 40 passed, 0 failed, 0 skipped, 0 pending
- **Live Integration Tests:** 108 passed, 0 failed, 0 skipped, 0 pending across 11 suites
- **Negative App-Role Privilege Checks:** 11 passed, 0 failed
- **Automated Browser QA:** 0 passed, 0 failed, 1 blocked (honestly reported; never counted as passed)

---

## 2. Step 08B.2 Live Security & Concurrency Coverage (`CMT-1`â€“`CMT-9`)

- **`CMT-1`:** All 5 RBAC roles on commit & history endpoints, unauthenticated (`401`), unverified, suspended (`403`), cross-origin CSRF (`403`), unsupported methods (`405`), unexpected spoofed fields (`normalizedRows` -> `400`), oversized `> 5 MiB` upload (`413`), and unapproved Org B rejection (`403 WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT`).
- **`CMT-2`:** Malformed token (`400`), tampered HMAC signature (`400`), expired 15-min token (`400 PREVIEW_TOKEN_EXPIRED`), cross-user reuse by `adminA` (`403 PREVIEW_TOKEN_CONTEXT_MISMATCH`), cross-org reuse by `ownerB` (`403`), and modified CSV file after preview (`400 PREVIEW_FILE_MISMATCH`).
- **`CMT-3`:** All-or-nothing rejection on mixed matched/unmatched file, fail-closed rejection on legacy `settlement_items` without `business_event_key`, stale shipment mutation (`409 STALE_PREVIEW`), and stale courier mutation (`409 STALE_PREVIEW`).
- **`CMT-4`:** Successful atomic commit (`201`) preserving `900719925474099905` (`> Number.MAX_SAFE_INTEGER`), `null` vs `"0"` (`otherFeePoisha`), negative net (`"-6000"`), immutable `CSV_IMPORT_COMMITTED` audit log, and verified **zero changes** to `orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, and `receipt_allocations`.
- **`CMT-5`:** Exact-file SHA-256 duplicate (`409 DUPLICATE_FILE_SHA256`), cross-file reordered/CRLF/renamed business-event duplicate (`DUPLICATE_EXISTING_EVENT`), and changed-fee conflict (`CONFLICTING_SOURCE_DATA`).
- **`CMT-6`:** Same-key idempotent replay (`200 OK` + `Idempotency-Replayed: true`), different-payload conflict (`409 IDEMPOTENCY_KEY_CONFLICT`), and post-demotion replay denied (`403 FORBIDDEN` proving live auth recheck).
- **`CMT-7`:** Concurrent identical imports (`[200, 201]`, 1 DB record), concurrent overlapping files (`[201, 409]`, strictly 1 `import_source_rows` record), and concurrent membership demotion serialized cleanly (`201` or `403`, subsequent attempt `403`).
- **`CMT-8`:** Intentional pre-commit `ROLLBACK` leaves 0 `import_records`, 0 `import_source_rows`, 0 `audit_logs`; direct `UPDATE`/`DELETE` on committed `import_source_rows` & `import_records` blocked even for table owner; `clearcod_app` DML blocked (`42501`); unauthorized gateway call by `OPERATIONS` blocked (`42501`); `clearcod_import_definer` verified `NOLOGIN`/`NOSUPERUSER`/`NOBYPASSRLS`; `PUBLIC` & `clearcod_auth` `EXECUTE` revoked; pooled unscoped `import_source_rows` returns `0` rows under `FORCE RLS`.
- **`CMT-9`:** Cross-tenant `GET /api/imports`, `[id]`, `[id]/rows` return `0` / `404`; SSR `/dashboard/import/history` & `/dashboard/import/history/[id]` enforce RBAC (`OWNER`/`ADMIN`/`FINANCE` allowed with mandatory disclaimers; `OPERATIONS`/`VIEWER` -> `Access Restricted`; Org B direct Org A ID -> `Import Record Not Found`).

---

## 3. Browser QA Status & Manual Verification Checklist

Automated Chrome DevTools MCP verification against `http://127.0.0.1:3001` was blocked because the local Chrome profile does not expose `DevToolsActivePort` (personal Chrome settings were not modified):

```text
Could not connect to Chrome. Check if Chrome is running and remote debugging is enabled by going to chrome://inspect/#remote-debugging.
Cause: Could not find DevToolsActivePort for chrome at <LOCAL_USER_PROFILE>\AppData\Local\Google\Chrome\User Data\DevToolsActivePort
Cause: ENOENT: no such file or directory, open '<LOCAL_USER_PROFILE>\AppData\Local\Google\Chrome\User Data\DevToolsActivePort'
```

**Manual Browser QA Checklist (local preview server at `http://127.0.0.1:3001`):**
1. Visit `http://127.0.0.1:3001/dashboard/import` and `http://127.0.0.1:3001/dashboard/import/history` while logged out -> confirm both redirect to `/login`.
2. Sign in as `OWNER`, `ADMIN`, or `FINANCE` in an approved dev workspace:
   - Open `/dashboard/import` -> confirm **Development test format only.** and **Imported courier-reported source records are not independently verified settlements or confirmed merchant payments.** notices appear prominently.
   - Upload a valid matched synthetic CSV -> run preview -> verify **Confirm Import** button enables ONLY when 100% of rows are `Valid & Matched`.
   - Click **Confirm Import** -> verify confirmation modal opens with non-sensitive metadata and explicit source-evidence warning -> click **Confirm & Save Source Records** -> verify loading state and **Import Committed Successfully** receipt.
   - Click **Inspect Imported Source Rows** -> verify `/dashboard/import/history/[id]` renders metadata, source rows (preserving leading zeros, `Missing` vs `BDT 0`, negative nets), search/status filter, and pagination.
   - Open `/dashboard/import/history` -> verify search, courier filter, date range filter, pagination, and mobile card layout (`390x844`, zero horizontal overflow).
3. Sign in as `OPERATIONS` or `VIEWER` -> verify `/dashboard/import` and `/dashboard/import/history` display **Access Restricted** with zero upload form or history rows.
