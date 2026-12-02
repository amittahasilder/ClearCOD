# ClearCOD — Synthetic Allocation Security Specification (Step 10C)

## 1. Defense-in-Depth Isolation Guarantees
ClearCOD enforces synthetic vs. legacy financial isolation at **four independent layers**:

1. **Composite Provenance Foreign Keys (Structural DB Layer)**:
   - `public.receipt_allocations` carries an immutable `provenance_class` column referenced by composite foreign keys to BOTH `public.receipts(organization_id, id, provenance_class)` and `public.settlement_batches(organization_id, id, provenance_class)`.
   - Mixed-provenance rows (`SYNTHETIC_TEST ↔ LEGACY_UNCLASSIFIED`) are structurally impossible in PostgreSQL even for `clearcod_owner`.
2. **PostgreSQL Trigger Guards (Direct SQL Bypass Layer)**:
   - `enforce_synthetic_settlement_allocation_guard()` and `enforce_synthetic_receipt_allocation_guard()` reject any `INSERT` involving a synthetic receipt or synthetic batch unless BOTH sides are `SYNTHETIC_TEST`, both `eligible_for_real_*` flags are `false`, currencies match, AND transaction-local `clearcod.synthetic_alloc_gateway = '1'` is set inside `app_allocate_synthetic_receipt_to_batch`.
   - `enforce_receipt_allocation_provenance_immutability()` permanently rejects any `UPDATE` on `SYNTHETIC_TEST` allocations (`SYNTHETIC_ALLOCATION_IMMUTABLE`).
   - `prevent_financial_record_deletion()` permanently rejects any `DELETE` on financial tables.
3. **Least-Privilege Role & Gateway Separation**:
   - Runtime role `clearcod_app` remains `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, with **zero direct `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`** privileges on any financial table.
   - `public.app_allocate_synthetic_receipt_to_batch(...)` is owned by `clearcod_financial_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`), pinned to `SET search_path = pg_catalog, pg_temp`, and granted `EXECUTE` strictly to `clearcod_app` (`PUBLIC` and `clearcod_auth` revoked).
   - `clearcod_financial_definer` holds only column-level `SELECT` on `public.organization_memberships` (no write privileges); concurrent role demotion is serialized via `pg_advisory_xact_lock_shared('clearcod:org-team:<org>')`.
   - All 6 trigger functions are revoked from `PUBLIC`, `clearcod_auth`, and `clearcod_app`.
4. **Application & Policy Layer**:
   - `resolveServerSyntheticImportPolicy(organizationId)` fails closed (`403`) in production (`NODE_ENV=production`) and for any unapproved workspace.
   - All mutations enforce same-origin CSRF validation, strict boundary validation (positive integer `BIGINT` poisha strings, mandatory `Idempotency-Key`), rate limiting, and `Cache-Control: private, no-store`.

## 2. RBAC Matrix for Payment Reconciliation
| Role | View `/dashboard/payment-reconciliation` & `GET /api/receipt-allocations` | `POST /api/receipt-allocations` | UI Allocation Controls |
| --- | --- | --- | --- |
| `OWNER` | Allowed | Allowed | Visible |
| `ADMIN` | Allowed | Allowed | Visible |
| `FINANCE` | Allowed | Allowed | Visible |
| `VIEWER` | Allowed (read-only) | Denied (`403`) | Hidden |
| `OPERATIONS` | Denied (`403` / Access Restricted) | Denied (`403`) | Hidden |
| Suspended / Unverified / Unauthenticated | Denied (`401`/`403`) | Denied (`401`/`403`) | Hidden |

## 3. Concurrency, Idempotency & Audit Integrity
- **Concurrency**: Deterministic row locking (`receipts` → `settlement_batches` `FOR UPDATE`) with exact `NUMERIC` post-lock re-aggregation prevents over-allocation under concurrent bursts against the same receipt or settlement batch.
- **Idempotency**: Durable per-organization actor-bound SHA-256 payload hashing on `idempotency_key` returns `200` with `Idempotency-Replayed: true` on identical replay and `409 IDEMPOTENCY_KEY_CONFLICT` on payload or actor mismatch.
- **Atomic Audit Trail**: Every synthetic allocation appends a `SYNTHETIC_RECEIPT_ALLOCATED` entry to `public.audit_logs` within the same transaction, recording before/after balances, batch status, and unchanged expected/signed variance. If the transaction rolls back, zero allocation rows and zero audit rows persist.
