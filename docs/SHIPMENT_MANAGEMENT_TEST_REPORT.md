# ClearCOD â€” Courier & Shipment Management Test & Security Report (Step 07D)

**Date:** 2026-11-30  
**Target Database:** Isolated Neon development branch `dev-migration-test` (`ep-young-thunder-bi5ywtn5`, PostgreSQL `18.7 (3190d2f)`, `TLSv1.3 verify-full`)  
**Production Branch (`ep-billowing-glade`):** Untouched  
**Loopback App Server:** `http://127.0.0.1:3001` (`EMAIL_TRANSPORT=test-capture`)

---

## 1. Review of Step 07C Adjusted Test Assertions

All 5 test adjustments from Step 07C were inspected prior to Step 07D:
1. `ORD-2` (`GET /api/orders/[id]`): Updated to assert read-only `FINANCE` receives `canEditOrder: false, canEditFinancialFields: false, canCancel: false` and added an `OPERATIONS` positive control (`true, true, true`) â€” **strengthened** security coverage.
2. `ORD-3` (`POST /api/orders/[id]/cancel`): Matched actual `{ data: { cancellation: { ... } } }` envelope â€” zero security weakening.
3. `ORD-6` (SSR read-only gating on `/dashboard/orders/new` & `/edit`): Asserted HTML contains `Access Restricted` and excludes create/edit form controls â€” confirms strict server-side role gating.
4. `ORD-7` (Rollback audit check): Queried `public.audit_logs` by exact `id` and `entity_id` â€” **strengthened** precision.
5. `ORD-8` (`orders_no_delete_trg`): Matched exact PostgreSQL exception `FINANCIAL_DELETE_FORBIDDEN` â€” zero weakening.

---

## 2. Complete Automated Verification Matrix (Exact Verified Counts)

| Suite / Command | Passed | Failed | Skipped / Pending | Status |
| --- | ---: | ---: | ---: | --- |
| `npm.cmd run test:shipments` (Step 07D live Couriers & Shipments suite) | 8 | 0 | 0 | **PASS** |
| `npm.cmd run test:orders` (Step 07C live Orders Management) | 8 | 0 | 0 | **PASS** |
| `npm.cmd run test:api` (Step 07B Core Business APIs) | 7 | 0 | 0 | **PASS** |
| `npm.cmd run test:financial-integrity` (Step 07A Financial DB guards) | 11 | 0 | 0 | **PASS** |
| `npm.cmd run test:rbac` (Step 06D Team & RBAC) | 8 | 0 | 0 | **PASS** |
| `npm.cmd run test:organization` (Step 06C Org Onboarding) | 9 | 0 | 0 | **PASS** |
| `npm.cmd run test:identity` (Step 06B.2 Identity Mapping) | 10 | 0 | 0 | **PASS** |
| `npm.cmd run test:auth` (Step 06Aâ€“06B.1 Auth & Email Verification) | 18 | 0 | 0 | **PASS** |
| `npm.cmd run test:integration` (Step 05B.4B RLS & Concurrency) | 13 | 0 | 0 | **PASS** |
| `npm.cmd test` (Offline unit + SQL static security) | 31 | 0 | 0 | **PASS** |
| `npm.cmd run db:verify-role` (Negative privilege checks) | 10 | 0 | 0 | **PASS** |
| `npm.cmd run db:check` (Pooled + Direct TLSv1.3 verify-full) | 2 | 0 | 0 | **PASS** |
| `node scripts/db-verify-schema.ts` (13 public tables, 12 FORCE RLS, 17 migrations, 23 triggers) | Verified | 0 | 0 | **PASS** |
| Permanent PostgreSQL role audit (`pg_roles`) | 9 permanent, 0 temp | 0 | 0 | **PASS** |
| `npm.cmd run lint` (ESLint) | 0 errors, 0 warnings | 0 | 0 | **PASS** |
| `npx.cmd tsc --noEmit` (TypeScript strict check) | 0 errors | 0 | 0 | **PASS** |
| `npm.cmd run build` (Next.js 16.4.6 Turbopack offline production build) | 39/39 routes built | 0 | 0 | **PASS** |
| **Isolated Browser Visual QA (Chrome DevTools)** | **0** | **0** | **Blocked (Env)** | **BLOCKED** |

---

## 3. Step 07D Suite Breakdown (`tests/integration/shipments-couriers.integration.test.ts`)

| Test Case | Verified Behaviors | Result |
| --- | --- | --- |
| **SHIP-1** | Unauthenticated (`401`), CSRF (`403 INVALID_ORIGIN`), 5-role courier (`OWNER`/`ADMIN` write; others `403`) & shipment (`OWNER`/`ADMIN`/`OPERATIONS` write; `FINANCE`/`VIEWER` `403`) matrix, suspended member (`403`), `405` on all `DELETE` routes | **PASS** |
| **SHIP-2** | Case/trim-insensitive duplicate courier code (`409`) & name (`409`), optimistic `rowVersion` (`409 STALE_COURIER_VERSION`), deactivation preserves historical shipments & blocks new dispatches (`409 COURIER_INACTIVE`), reactivation re-enables dispatch | **PASS** |
| **SHIP-3** | `OPEN` order eligibility with exact `> Number.MAX_SAFE_INTEGER` COD (`900719925474099905`), single-shipment MVP limit (`409 ORDER_ALREADY_HAS_SHIPMENT`), `DELIVERED` derives exact order COD, cancelled (`409`) & fulfilled (`409`) orders rejected, mass assignment & client COD override rejected (`400`), missing UUID (`404`) | **PASS** |
| **SHIP-4** | `PATCH` edit & stale `rowVersion` (`409`), `statusDate < dispatchDate` (`400`), `DELIVERED` mismatched COD override (`400`), `PARTIAL_DELIVERED` cap (`<= order expected COD`), terminal backward transition blocks (`409`), finalized identity lock (`409`), `CANCELLED` full immutability (`409`), audit-derived event `history[]` | **PASS** |
| **SHIP-5** | Durable idempotent replay (`200`, `Idempotency-Replayed: true`), conflict detection (`409 IDEMPOTENCY_KEY_CONFLICT`), duplicate consignment (`409 DUPLICATE_CONSIGNMENT_ID`), concurrent identical retries (1 shipment), concurrent same-order race (1 `201`, 2 `409`) | **PASS** |
| **SHIP-6** | **4 live concurrency races:** (1) Order cancel vs shipment create (never both succeed), (2) Order COD update vs shipment create (zero torn COD snapshot), (3) Courier deactivation vs shipment create, (4) Role demotion (`OPERATIONS -> VIEWER`) vs shipment create | **PASS** |
| **SHIP-7** | Settlement-linked shipment blocks consignment/status/COD mutations at BOTH API (`409 SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED`) and direct-SQL trigger (`shipments_integrity_trg`) layers while allowing operational notes; cross-tenant read/write isolation (`404`); SSR `/dashboard/couriers`, `/dashboard/shipments`, `/new` role gating | **PASS** |
| **SHIP-8** | `clearcod_app` direct DML on `couriers` & `shipments` rejected (`42501`); atomic rollback of `app_create_shipment` leaves 0 rows/audit logs; permanent `DELETE` blocked by `couriers_no_delete_trg` & `shipments_no_delete_trg` even as `clearcod_owner`; `clearcod_logistics_definer` flags & 8 function privileges verified; pooled unscoped queries return `0` rows | **PASS** |

---

## 4. Isolated Browser QA Status & Manual Verification Checklist

An isolated browser QA run was attempted via the `browser` subagent against `http://127.0.0.1:3001` without altering personal Chrome security settings. It was blocked by the workstation environment:

> **Actual Blocker:** `Could not connect to Chrome... ENOENT: no such file or directory, open '<LOCAL_USER_PROFILE>\AppData\Local\Google\Chrome\User Data\DevToolsActivePort'`

SSR HTML rendering and role gating for `/dashboard/couriers`, `/dashboard/shipments`, and `/dashboard/shipments/new` were verified live over HTTP in `SHIP-7`.

### Manual Browser QA Checklist (`http://127.0.0.1:3001`)
1. **Desktop (`1440px`), Tablet (`768px`), Mobile (`390px`):** Open `/dashboard/couriers` and `/dashboard/shipments` and verify clean layout, zero horizontal overflow, legible tables/cards, and working mobile sidebar drawer.
2. **Courier Management (`/dashboard/couriers`):** Sign in as `OWNER` or `ADMIN`, add a courier (`STEADFAST` / `Steadfast Courier`), test duplicate error handling, edit merchant ref, deactivate and reactivate. Sign in as `OPERATIONS`/`FINANCE`/`VIEWER` and confirm create/edit/deactivate buttons are hidden.
3. **Order-to-Shipment Flow (`/dashboard/orders/[id]` -> `/dashboard/shipments/new`):** Open an eligible `OPEN` order without shipments as `OPERATIONS`, click **+ Create Shipment**, confirm order is preselected and read-only Expected COD matches the order, select an active courier, submit, and verify redirect to `/dashboard/shipments/[id]`.
4. **Status Transitions & Provenance (`/dashboard/shipments/[id]`):** Verify the manual provenance & "not payment proof" notice, record a `DELIVERED` or `PARTIAL_DELIVERED` outcome, confirm the Recorded Event History timeline updates from audit logs, and confirm backward transitions are unavailable.
5. **Read-Only Restrictions (`FINANCE` / `VIEWER`):** Confirm **+ Record Shipment**, **Edit Shipment**, and **Record Outcome Status** are hidden, and navigating directly to `/dashboard/shipments/new` displays **Access Restricted**.

---

## 5. Remaining Limitations

- Single shipment per order in MVP (multi-attempt reshipment semantics deferred until future reconciliation design).
- No live courier API integration, no courier CSV import yet (planned for **Step 08A**).
- Automated headless visual screenshot testing remains pending local Chrome remote debugging or Playwright installation.
