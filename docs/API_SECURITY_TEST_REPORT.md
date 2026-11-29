# ClearCOD — Step 07B Core API & Financial Write Gateway Security Test Report

**Milestone:** Step 07B — Core Business Backend APIs & Authenticated Financial Write Gateway  
**Target Database:** Neon PostgreSQL `18.7 (3190d2f)`, isolated development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, Singapore `ap-southeast-1`, database `clearcod`, TLSv1.3 `verify-full`)  
**Production Branch (`ep-billowing-glade`):** Untouched  
**Loopback App Origin:** `http://127.0.0.1:3001` (`EMAIL_TRANSPORT=test-capture`, Git-ignored `.tmp-email-capture/outbox.jsonl`)

---

## 1. Complete Verification & Regression Matrix (Exact Counts)

| Verification Command | Test Layer | Passed | Failed | Skipped | Pending (`todo`) | Status |
| --- | --- | :---: | :---: | :---: | :---: | :---: |
| `npm.cmd run db:check` | Database TLS / Endpoint | 2 / 2 endpoints | 0 | 0 | 0 | **PASS** |
| `npm.cmd run db:verify-role` | Database Negative Privileges | 10 / 10 checks | 0 | 0 | 0 | **PASS** |
| `node scripts/db-verify-schema.ts` | Schema / RLS / Triggers / Migrations | 13 tables, 12 `FORCE RLS`, 17 triggers, 13 migrations | 0 | 0 | 0 | **PASS** |
| `npm.cmd test` | Offline Unit & Service Validators | 28 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:integration` | Live PostgreSQL RLS & Concurrency | 13 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:auth` | Live HTTP Auth & Recovery | 18 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:identity` | Live HTTP Identity Mapping | 10 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:organization` | Live HTTP Org Onboarding & Tenant Authz | 9 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:rbac` | Live HTTP Team, Invitations & RBAC | 8 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:financial-integrity` | Live DB Financial Triggers & Concurrency | 11 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run test:api` | Live HTTP Core Business APIs & Gateway | 7 | 0 | 0 | 0 | **PASS** |
| `npm.cmd run lint` | Static Lint (ESLint) | 0 errors, 0 warnings | 0 | 0 | 0 | **PASS** |
| `npx.cmd tsc --noEmit` | Static TypeScript Check | 0 errors | 0 | 0 | 0 | **PASS** |
| `npm.cmd run build` | Offline Next.js 16.4.6 Production Build | 29 / 29 routes | 0 | 0 | 0 | **PASS** |

---

## 2. Step 07B Live HTTP API Test Coverage (`npm.cmd run test:api`)

All **7/7** live HTTP suites executed against `http://127.0.0.1:3001` backed by Neon PostgreSQL `dev-migration-test` using genuine Better Auth email verification via isolated `.tmp-email-capture/outbox.jsonl` and synthetic `@synthetic.clearcod.invalid` accounts:

1. **`API-1` (Auth, Identity, Suspension & Multi-Workspace):**
   - Unauthenticated requests across all 6 read endpoints return `401`, `Cache-Control: private, no-store`, and `X-Request-Id`.
   - Unverified accounts, missing domain profiles (`403 DOMAIN_IDENTITY_REQUIRED`), suspended memberships (`403`), expired sessions (`401`), and revoked sessions (`401`) are all rejected cleanly.
   - Multi-workspace user receives `409 WORKSPACE_SELECTION_REQUIRED` when `clearcod_active_org_id` is missing or tampered with an unauthorized workspace, and scopes strictly to Org B after explicit `POST /api/organizations/select`.
2. **`API-2` (All 5 RBAC Roles & Zero Unauthorized Financial Exposure):**
   - `OPERATIONS`: `200` on `/api/dashboard/summary` with `financialAccessGranted: false` and `financial: null`, `200` on `/api/orders` and `/api/shipments`; `403` on `/api/settlements`, `/api/receipts`, `GET /api/receipt-allocations`, and `POST /api/receipt-allocations`.
   - `VIEWER`: `200` on all 6 reads including financial summary; `403` on `POST /api/receipt-allocations`.
   - `OWNER`, `ADMIN`, `FINANCE`: `200` on all 6 reads and `201` on valid `POST /api/receipt-allocations`.
3. **`API-3` (Cross-Tenant Isolation & Honest Empty States):**
   - Org B `OWNER` cannot enumerate or filter Org A orders, shipments, or allocations even when supplying Org A UUIDs in query parameters (`0` rows returned).
   - Fresh workspace returns explicit `null` for unavailable financial totals (`expectedSettlementPoisha`, `courierReportedSettlementPoisha`, `recordedReceiptsPoisha`, `signedSettlementVariancePoisha`, `awaitingConfirmationPoisha`) — never fake `"0"`.
4. **`API-4` (Validation, Allowlisted Sorting, SQLi Resistance & HTTP Methods):**
   - Verified deterministic pagination (`page=1&limit=2`, `page=2&limit=2`), `400` rejection for invalid `page`/`limit`/dates/UUIDs/enums/non-allowlisted `sortBy`, safe parameterized handling of SQLi payload `' OR 1=1 --`, and `405` on unsupported verbs.
5. **`API-5 & API-6` (Exact `> MAX_SAFE_INTEGER` Totals, Zero Double-Counting, CSRF & Over-Allocation):**
   - Cross-origin `POST /api/receipt-allocations` (`Origin: https://evil.example`) rejected (`403 INVALID_ORIGIN`); numeric float amounts rejected (`400`).
   - Verified exact `bigint` totals across `900719925474099905` poisha (`BDT 9,007,199,254,740,999.05`) with zero precision loss and zero double-counting across 2 settlement items + 2 allocations on the same batch.
   - Verified receipt over-allocation (`409`), batch over-allocation (`409`), cross-courier (`409`), non-positive batch (`409`), and cross-tenant (`404`) rejections.
6. **`API-7` (Durable Idempotency Replay, Conflict & Concurrent HTTP Races):**
   - Exact replay returns `200 OK` + `Idempotency-Replayed: true` + identical `allocationId`.
   - Reusing the same `idempotencyKey` with a different amount returns `409 IDEMPOTENCY_KEY_CONFLICT`.
   - Two simultaneous identical HTTP requests with a new `idempotencyKey` produce `[200, 201]`, identical `allocationId`, **1** DB allocation row, and **1** `RECEIPT_ALLOCATED` audit log.
   - Two simultaneous `BDT 700` allocations against one `BDT 1,000` receipt produce `[201, 409]` (total persisted `<= BDT 1,000`).
7. **`API-8` (Concurrent Permission Change Coordination, DB Privilege Boundaries & Pooled Isolation):**
   - Concurrent `POST /api/team/members/[id]` (`FINANCE -> VIEWER`) racing `POST /api/receipt-allocations` serialized cleanly via `clearcod:org-team:<org_id>` shared/exclusive locking; subsequent allocation immediately returned `403`.
   - `clearcod_app` direct financial table `INSERT` blocked (`42501`); `clearcod_auth` gateway call blocked (`42501`); pooled connection reuse leaked `0` rows.

---

## 3. Browser Check Disclosure, Role Cleanup & Remaining Limitations

- **Browser Automation Status:** Automated Chrome DevTools browser inspection could not run in this workstation environment because Chrome remote debugging (`DevToolsActivePort`) is inactive and personal Chrome security settings were intentionally untouched. Live HTTP/SSR behavior was verified through `test:api`, `test:auth`, `test:organization`, `test:rbac`, and `next build`. Manual browser preview is available at `http://127.0.0.1:3001/dashboard`.
- **Temporary Role Cleanup:** Verified in `pg_roles` after all test suites: **exact 7 permanent roles only** (`clearcod_app`, `clearcod_auth`, `clearcod_financial_definer`, `clearcod_identity_definer`, `clearcod_org_onboarding_definer`, `clearcod_owner`, `clearcod_team_definer`), **0 leftover temporary test roles**.
- **Remaining Limitations (Intentional Scope Boundaries):**
  - Order creation, shipment ingestion, settlement statement import, receipt creation, CSV import, and formal reversal workflows remain intentionally deferred to Step 07C+.
  - In-memory sliding-window API rate limiting protects single-instance Node runtimes; multi-instance production deployments should back rate limiting with PostgreSQL or Redis.
  - Database owners (`clearcod_owner`) and platform superusers can alter DDL/triggers and must remain restricted to migration pipelines only.
