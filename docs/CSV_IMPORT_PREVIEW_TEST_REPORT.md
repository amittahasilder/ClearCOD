# ClearCOD â€” CSV Import Preview Verification & Test Report (Step 08B.1)

**Milestone:** Step 08B.1 â€” Secure CSV Upload, Validation, Shipment Matching & Import Preview  
**Target Environment:** Isolated Neon PostgreSQL `18.7 (3190d2f)` dev branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, `ap-southeast-1.aws.neon.tech`, `TLSv1.3 verify-full`)  
**Production Database (`ep-billowing-glade`):** **Untouched**

---

## 1. Automated Verification Summary

| Suite / Verification Check | Command | Result | Exact Count | Notes |
| --- | --- | :---: | :---: | --- |
| DB Connection & Role Separation | `npm.cmd run db:check` | **PASS** | 2 / 2 | Pooled `clearcod_app` + Direct `clearcod_owner`, `TLSv1.3 verify-full` |
| Negative App-Role Privilege Audit | `npm.cmd run db:verify-role` | **PASS** | 10 / 10 | `clearcod_app` retains zero direct write grants on all tables |
| Schema, RLS & Migration Audit | `node scripts/db-verify-schema.ts` | **PASS** | 13 tables / 12 FORCE RLS / 17 migrations | Zero schema changes in Step 08B.1 |
| PostgreSQL Role & Trigger Audit | `verify_roles_07c.ts` | **PASS** | 9 permanent roles / 0 temp / 23 triggers / 5 auth tables | Zero privilege drift |
| CSV Parser, Adversarial, Fuzz & Policy Unit Tests | `npm.cmd run test:csv` | **PASS** | 8 / 8 | Includes `CSV-7` (multiline, invalid UTF-8, 6 binary magic headers, 8 extensions, filename traversal, 150-case deterministic fuzz) & `CSV-8` (RBAC + production fail-closed policy) |
| Full Unit Test Suite | `npm.cmd test` | **PASS** | 39 / 39 | Includes all 8 `test:csv` tests + 31 core/financial/auth/RBAC/order/shipment unit tests |
| ESLint Static Analysis | `npm.cmd run lint` | **PASS** | 0 errors, 0 warnings | Clean across all source & test files |
| TypeScript Type Check | `npx.cmd tsc --noEmit` | **PASS** | 0 errors | Strict TS clean |
| Next.js Production Build | `npm.cmd run build` | **PASS** | 41 / 41 routes | `/api/imports/preview` & `/dashboard/import` built cleanly |
| DB Security & Concurrency Suite | `npm.cmd run test:integration` | **PASS** | 13 / 13 | RLS, cross-tenant isolation, concurrency, audit immutability |
| Financial Integrity Suite (07A) | `npm.cmd run test:financial-integrity` | **PASS** | 11 / 11 | Over-allocation guards, immutability, concurrency, gateway security |
| Authentication Security Suite (06B.1) | `npm.cmd run test:auth` | **PASS** | 18 / 18 | Registration, verification, login/logout, reset, CSRF, rate limits |
| User Identity Mapping Suite (06B.2) | `npm.cmd run test:identity` | **PASS** | 10 / 10 | Immutable `public.users` mapping & least-privilege DB boundaries |
| Organization Onboarding Suite (06C) | `npm.cmd run test:organization` | **PASS** | 9 / 9 | Atomic onboarding, tenant isolation, pooled connection safety |
| RBAC & Team Management Suite (06D) | `npm.cmd run test:rbac` | **PASS** | 8 / 8 | 5-role matrix, invitations, suspension, concurrency |
| Core Business APIs Suite (07B) | `npm.cmd run test:api` | **PASS** | 7 / 7 | Read APIs, idempotent receipt allocation, >MAX_SAFE_INTEGER precision |
| Orders Management Suite (07C) | `npm.cmd run test:orders` | **PASS** | 8 / 8 | Order lifecycle, optimistic locks, shipment/settlement guards |
| Couriers & Shipments Suite (07D) | `npm.cmd run test:shipments` | **PASS** | 8 / 8 | Courier/shipment CRUD, status transitions, concurrency races |
| **CSV Import Preview Suite (08B.1)** | **`npm.cmd run test:import-preview`** | **PASS** | **7 / 7** | **`IMP-1`â€“`IMP-7`: 5-role RBAC, synthetic allowlist, real courier block, live batched matching, >MAX_SAFE_INTEGER, oversized/binary rejection, rate limit `429`, SSR `/dashboard/import`, and verified ZERO-WRITE database guarantee** |
| **Automated Browser QA (Chrome DevTools MCP)** | `browser` subagent | **BLOCKED** | 0 passed / 0 failed / 1 blocked | Local Chrome `DevToolsActivePort` not present (see Section 3) |

**Totals:**
- **Unit & Parser Tests:** 39 passed, 0 failed, 0 skipped (including 8 CSV parser/adversarial/policy tests)
- **Live Integration Tests:** 99 passed, 0 failed, 0 skipped across 10 suites
- **Negative DB Privilege Checks:** 10 passed, 0 failed
- **Automated Browser QA:** Blocked by local Chrome DevTools environment (honestly reported; NOT counted as passed)

---

## 2. Step 08B.1 Live Suite Coverage (`IMP-1`â€“`IMP-7`)

- **`IMP-1`:** All 5 RBAC roles (`OWNER`, `ADMIN`, `FINANCE` -> `200`; `OPERATIONS`, `VIEWER` -> `403`), unauthenticated (`401`), unverified, suspended member (`403`), cross-origin CSRF (`403 INVALID_ORIGIN`), unsupported HTTP methods (`GET`/`PUT`/`PATCH`/`DELETE` -> `405` with `Allow: POST`), non-multipart `Content-Type` (`415`), `Cache-Control: private, no-store`, `Vary: Cookie`, `X-Request-Id`.
- **`IMP-2`:** Server-side synthetic workspace allowlist enforcement (`403 WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT` for unapproved Org B even when its workspace name contains `"Synthetic"`), rejection of spoofed extra multipart fields & duplicate `file` parts (`400`), fail-closed rejection of all 4 real unvalidated courier adapters (`PATHAO_SETTLEMENT`, `STEADFAST_SETTLEMENT`, `REDX_SETTLEMENT`, `PAPERFLY_SETTLEMENT` -> `400 ADAPTER_NOT_VALIDATED`), and cross-tenant courier IDOR protection (`404 COURIER_NOT_FOUND`).
- **`IMP-3`:** Live batched matching against PostgreSQL under `FORCE RLS` â€” leading-zero consignment preservation (`"00012345"`), exact `> Number.MAX_SAFE_INTEGER` precision (`9007199254740999.05` BDT -> `"900719925474099905"` poisha), missing (`null`) vs explicit zero (`"0"`), negative net settlement (`"-6000"`), in-file duplicate (`DUPLICATE_IN_FILE`), live DB duplicate (`DUPLICATE_EXISTING_EVENT`) & conflicting restatement (`CONFLICTING_SOURCE_DATA`), formula-like note warning (`UNTRUSTED_FORMULA_LIKE_TEXT`), independent `merchantExpectedTotals` (`expectedNetSettlementPoisha: null`, `feeScheduleStatus: "NOT_CONFIGURED"`), and zero cross-tenant shipment leakage (Org B consignment `00099999` classified `VALID_UNMATCHED` in Org A).
- **`IMP-4`:** Rejection of `.xlsx` extension (`400`), disguised ZIP/XLSX `PK\x03\x04` magic bytes (`400 UNSUPPORTED_BINARY_CONTENT`), UTF-16 LE BOM (`400 UNSUPPORTED_ENCODING`), malformed unclosed-quote CSV (`400 MALFORMED_CSV`), unknown headers (`400 UNSUPPORTED_SOURCE_FORMAT`), `> 5 MiB` upload (`413 PAYLOAD_TOO_LARGE`), `> 4,096`-byte cell (`413 CSV_RESOURCE_LIMIT_EXCEEDED`), and `5,001`-row file (`413 CSV_RESOURCE_LIMIT_EXCEEDED`), with zero leaked SQL or stack traces.
- **`IMP-5`:** Per-user per-workspace rate limiting (`20` valid requests -> `200`; 21st request -> `429 RATE_LIMIT_EXCEEDED` with `Retry-After` header).
- **`IMP-6`:** SSR `/dashboard/import` renders upload UI with mandatory `Development Test Format Only` + `Preview only` banners (and zero fake `Confirm Import` button) for `OWNER`/`ADMIN`/`FINANCE`, renders `Access Restricted` (zero upload form) for `OPERATIONS`/`VIEWER`, and proves **exact before-vs-after zero-write invariance** across all 7 financial/import tables (`orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, `receipt_allocations`, `import_records` = `0`).
- **`IMP-7`:** Pooled `clearcod_app` unscoped reads return `0` rows under `FORCE RLS`, and direct `INSERT` into `import_records` and `settlement_batches` fails with PostgreSQL `42501` (`insufficient_privilege`).

---

## 3. Browser QA Status & Manual Verification Checklist

Automated Chrome DevTools MCP verification against `http://127.0.0.1:3001` could not connect because the local workstation's Chrome profile does not have remote debugging enabled (personal Chrome settings were intentionally left untouched):

```text
Could not connect to Chrome. Check if Chrome is running and remote debugging is enabled by going to chrome://inspect/#remote-debugging.
Cause: Could not find DevToolsActivePort for chrome at <LOCAL_USER_PROFILE>\AppData\Local\Google\Chrome\User Data\DevToolsActivePort
Cause: ENOENT: no such file or directory, open '<LOCAL_USER_PROFILE>\AppData\Local\Google\Chrome\User Data\DevToolsActivePort'
```

**Manual Browser QA Checklist (for local preview at `http://127.0.0.1:3001`):**
1. Open `http://127.0.0.1:3001/dashboard/import` while logged out -> confirm redirect to `/login`.
2. Sign in as an `OWNER`, `ADMIN`, or `FINANCE` member of an approved dev workspace (workspace UUID in `CLEARCOD_SYNTHETIC_IMPORT_ALLOWED_ORG_IDS` or `.tmp-email-capture/synthetic-import-allowlist.json`), navigate to **Import Data** (`/dashboard/import`), and confirm:
   - Prominent **Development Test Format Only â€” Preview Mode (Step 08B.1)** and **Preview only â€” no financial records have been created** banners appear.
   - Real courier adapters (Pathao, Steadfast, RedX, Paperfly) are visibly disabled and labeled `NOT VALIDATED`.
   - Clicking **Download Synthetic CSV Sample** downloads `clearcod-synthetic-settlement-v1-sample.csv`.
   - Uploading a valid synthetic CSV displays KPI summary cards, Courier Reported vs Independent Merchant Expected totals (`Expected Net: Not configured`), and the searchable/filterable/paginated preview table with **no** `Confirm Import` button.
   - Uploading an `.xlsx` or malformed file shows a clear, sanitized error banner without raw SQL/stack traces.
   - Mobile viewport (`390x844`) renders cards cleanly with zero horizontal overflow.
3. Sign in as `OPERATIONS` or `VIEWER` -> confirm **Import Data** is marked `Restricted` in sidebar and `/dashboard/import` displays **Access Restricted** with no upload form.
