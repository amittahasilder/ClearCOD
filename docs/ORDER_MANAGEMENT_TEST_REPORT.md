# ClearCOD — Orders Management Test & Security Verification Report (Step 07C)

**Date:** 2026-11-29  
**Target Database:** Isolated Neon development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, PostgreSQL `18.7 (3190d2f)`, `TLSv1.3 verify-full`)  
**Production Branch (`ep-billowing-glade`):** Untouched  
**Loopback App Server:** `http://127.0.0.1:3001` (`EMAIL_TRANSPORT=test-capture`)

---

## 1. Automated Verification Matrix (Exact Verified Results)

| Suite / Command | Passed | Failed | Skipped / Pending | Status |
| --- | ---: | ---: | ---: | --- |
| `npm.cmd test` (Unit + SQL static security) | 30 | 0 | 0 | **PASS** |
| `npm.cmd run test:orders` (Step 07C live Orders API/DB/RBAC/Concurrency) | 8 | 0 | 0 | **PASS** |
| `npm.cmd run test:api` (Step 07B Core Business REST APIs) | 7 | 0 | 0 | **PASS** |
| `npm.cmd run test:financial-integrity` (Step 07A Financial DB guards) | 11 | 0 | 0 | **PASS** |
| `npm.cmd run test:rbac` (Step 06D Team & RBAC) | 8 | 0 | 0 | **PASS** |
| `npm.cmd run test:organization` (Step 06C Org Onboarding) | 9 | 0 | 0 | **PASS** |
| `npm.cmd run test:identity` (Step 06B.2 Identity Mapping) | 10 | 0 | 0 | **PASS** |
| `npm.cmd run test:auth` (Step 06A–06B.1 Auth & Email Verification) | 18 | 0 | 0 | **PASS** |
| `npm.cmd run test:integration` (Step 05B.4B RLS & Concurrency) | 13 | 0 | 0 | **PASS** |
| `npm.cmd run db:verify-role` (Negative privilege checks) | 10 | 0 | 0 | **PASS** |
| `npm.cmd run db:check` (Pooled + Direct TLSv1.3 verify-full) | 2 | 0 | 0 | **PASS** |
| `node scripts/db-verify-schema.ts` (13 tables, 12 FORCE RLS, 15 migrations, 19 triggers) | Verified | 0 | 0 | **PASS** |
| `npm.cmd run lint` (ESLint) | 0 errors, 0 warnings | 0 | 0 | **PASS** |
| `npx.cmd tsc --noEmit` (TypeScript strict check) | 0 errors | 0 | 0 | **PASS** |
| `npm.cmd run build` (Next.js 16.4.6 Turbopack production build) | 33/33 routes built | 0 | 0 | **PASS** |
| Permanent PostgreSQL role audit (`pg_roles`) | 8 permanent, 0 temp | 0 | 0 | **PASS** |
| **Automated Live Browser Visual QA (Chrome DevTools)** | **0** | **0** | **Pending (Manual)** | **BLOCKED (Env)** |

---

## 2. Step 07C Live Suite Coverage (`tests/integration/orders-management.integration.test.ts`)

| Test Case | Verified Behaviors | Result |
| --- | --- | --- |
| **ORD-1** | Unauthenticated (`401`), cross-origin CSRF (`403 INVALID_ORIGIN`), 5-role RBAC matrix (`OWNER`/`ADMIN`/`OPERATIONS` read+write; `FINANCE`/`VIEWER` read-only `200`/`403`), suspended member denial (`403`), `405` on `DELETE /api/orders`, `DELETE /api/orders/[id]`, `GET /api/orders/[id]/cancel` | **PASS** |
| **ORD-2** | Exact `> Number.MAX_SAFE_INTEGER` poisha (`900719925474099905` -> `9007199254740999.05` BDT), role-aware capability flags (`canEditOrder`, `canEditFinancialFields`, `canCancel`), invalid COD/date rejections (`400`), mass-assignment & spoofing rejections (`400`), filtered search + status summary totals | **PASS** |
| **ORD-3** | Valid edit increments `rowVersion`, stale `rowVersion` rejected (`409 STALE_ORDER_VERSION`), `OPEN -> FULFILLED` locks financial fields (`409 ORDER_FULFILLED_FIELDS_LOCKED`) & blocks revert/cancel (`409 INVALID_ORDER_STATUS_TRANSITION`) while allowing operational notes, `OPEN -> CANCELLED` becomes terminal immutable (`409 ORDER_CANCELLED_IMMUTABLE`) | **PASS** |
| **ORD-4** | Durable idempotent replay (`200`, `Idempotency-Replayed: true`, same `orderId` & `auditLogId`), payload conflict (`409 IDEMPOTENCY_KEY_CONFLICT`), case-insensitive & trimmed duplicate ref rejection (`409 DUPLICATE_ORDER_REF`), concurrent identical retries produce 1 order + 1 audit row, concurrent different-key duplicate refs allow exactly 1 `201` and reject others `409` | **PASS** |
| **ORD-5** | Orders linked to shipments & settlement items expose `linkedShipmentsCount = 1`, `canEditFinancialFields = false`, `canCancel = false`; API and direct-SQL trigger (`orders_integrity_trg`) both block COD/ref/date changes (`409 ORDER_LINKED_TO_SHIPMENT_LOCKED`) and cancellation (`409 ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS`), while operational notes and `OPEN -> FULFILLED` remain permitted | **PASS** |
| **ORD-6** | Cross-tenant read/update/cancel return `404`; Org B can reuse same `externalOrderRef` (tenant-scoped uniqueness); SSR `/dashboard/orders` renders `200` for all 5 roles; `/dashboard/orders/new` and `/edit` render SSR `Access Restricted` (zero form markup) for `FINANCE`/`VIEWER` and full form for `OPERATIONS` | **PASS** |
| **ORD-7** | Concurrent `OWNER` role demotion (`OPERATIONS -> VIEWER`) racing `POST /api/orders` serializes cleanly via `clearcod:org-team:<org>` lock; atomic `ORDER_CREATED`, `ORDER_UPDATED`, `ORDER_CANCELLED` rows verified in `public.audit_logs`; rolled-back transaction leaves zero partial order or audit record | **PASS** |
| **ORD-8** | `clearcod_app` direct `INSERT`/`UPDATE`/`DELETE` on `public.orders` rejected (`42501`); permanent `DELETE` blocked by `orders_no_delete_trg` (`FINANCIAL_DELETE_FORBIDDEN`) even as `clearcod_owner`; `clearcod_order_definer` verified `NOLOGIN`/`NOSUPERUSER`/`NOBYPASSRLS` and owns all 4 order functions; `PUBLIC` & `clearcod_auth` revoked; pooled unscoped query returns `0` rows | **PASS** |

---

## 3. Database Security & Schema Snapshot

- **Public Tables:** 13 (`12` with `ENABLE` + `FORCE` Row-Level Security; `users` isolated via `clearcod_identity_definer`)
- **Auth Tables:** 5 (`auth.*` isolated to `clearcod_auth`)
- **Applied Migrations:** 15 (`0000` through `0014`)
- **Public Triggers:** 19 (including new `orders_no_delete_trg` and `orders_integrity_trg`)
- **Permanent PostgreSQL Roles (8):** `clearcod_app`, `clearcod_auth`, `clearcod_financial_definer`, `clearcod_identity_definer`, `clearcod_order_definer`, `clearcod_org_onboarding_definer`, `clearcod_owner`, `clearcod_team_definer` (`0` temporary roles).

---

## 4. Live Browser QA Status & Manual Verification Checklist

Automated Chrome DevTools visual QA could not be executed in this environment because Chrome remote debugging (`DevToolsActivePort`) is inactive on this workstation (and personal Chrome security settings were intentionally not altered). SSR HTML rendering, role gating, and all API flows were verified live against `http://127.0.0.1:3001` via automated HTTP integration tests (`ORD-1`–`ORD-8`).

### Manual Browser QA Checklist (`http://127.0.0.1:3001`)
1. **Desktop (`1440px`), Tablet (`768px`), and Mobile (`390px`):** Open `/dashboard/orders` and verify no horizontal overflow, clean filter bar stacking, legible BDT amounts, and responsive table/card layout.
2. **Create Order (`/dashboard/orders/new`):** Sign in as `OWNER`, `ADMIN`, or `OPERATIONS`, submit a new order with decimal BDT (e.g. `1450.50`), verify redirect to detail view displaying `৳1,450.50` and `OPEN` status.
3. **Edit & Optimistic Concurrency (`/dashboard/orders/[id]/edit`):** Edit customer name/notes/COD on an unlinked `OPEN` order; verify locked financial fields display lock notices on shipment-linked or `FULFILLED` orders.
4. **Cancel Flow (`/dashboard/orders/[id]`):** Click **Cancel Order** on an unlinked `OPEN` order, confirm reason dialog, verify status updates to `CANCELLED` and edit/cancel controls disappear.
5. **Read-Only Role UI (`FINANCE` / `VIEWER`):** Verify **New Order**, **Edit**, and **Cancel** buttons are hidden on `/dashboard/orders` and `/dashboard/orders/[id]`, and navigating directly to `/dashboard/orders/new` displays the **Access Restricted** notice.
6. **Preserved Flows:** Confirm `/` (Landing), `/demo` (Demo Dashboard), `/dashboard` (Overview), and `/dashboard/team` still render cleanly with zero console errors.

---

## 5. Known Boundaries / Deferred Scope

- Shipment creation & linking UI/APIs (planned for Step 07D — must acquire parent `orders` row lock before inserting into `shipments`).
- Bulk CSV order import & courier API integrations (deferred to future milestones).
- Automated headless browser screenshot suite (pending local remote-debugging / Playwright setup).
