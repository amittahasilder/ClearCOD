# ClearCOD — Merchant Receipt Management Architecture (Step 10B)

**Milestone:** Step 10B — Secure Merchant Receipt Management  
**Target Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL 18.7)  
**Migrations:** `0023_receipt_provenance_and_integrity.sql`, `0024_receipt_write_gateway_security.sql`  
**Role Provisioning:** `scripts/db-provision-receipt-role.ts` (`clearcod_receipt_definer`)  
**Services & Routes:** `src/server/services/receipts.ts`, `src/server/services/business-reads.ts`, `src/app/api/receipts/route.ts`, `src/app/api/receipts/[id]/route.ts`, `src/app/dashboard/receipts/page.tsx`, `src/app/dashboard/receipts/new/page.tsx`, `src/app/dashboard/receipts/[id]/page.tsx`

---

## 1. Domain Model & Table Reuse

Step 10B reuses `public.receipts` (zero new public tables; total remains 18 public tables + 5 auth tables) by adding forward-only provenance, non-sensitive transaction reference, and actor-bound idempotency columns:

- **`public.receipts`**
  - `provenance_class`: `'LEGACY_UNCLASSIFIED'` (default for pre-existing records) or `'SYNTHETIC_TEST'` (assigned exclusively by `app_create_synthetic_receipt`).
  - `eligible_for_real_allocation`: `boolean NOT NULL DEFAULT false` with CHECK constraints ensuring neither `SYNTHETIC_TEST` nor `LEGACY_UNCLASSIFIED` records can be relabeled as verified real deposits.
  - `transaction_ref`: optional non-sensitive payment transaction reference (1–80 chars). No bank credentials, PINs, OTPs, or unnecessary PII are collected.
  - `idempotency_key`, `idempotency_actor_user_id` (composite FK to `organization_memberships(organization_id, user_id)`), `idempotency_payload_hash` (64-hex SHA-256), `idempotency_response` (`jsonb`).
  - Existing tenant-scoped uniqueness `receipts_org_ref_active_uidx` on `(organization_id, lower(trim(reference))) WHERE status = 'RECORDED'` prevents duplicate active references.
  - Payment channels supported by the reviewed schema: `BANK_TRANSFER`, `MFS`, `CASH`, `OTHER`.

## 2. Exact Monetary Arithmetic (BIGINT Poisha)

- All receipt amounts are accepted as validated positive decimal strings (`amountBdt`, up to 2 fractional digits) or positive integer strings (`amountPoisha`) and parsed via pure `BigInt` string arithmetic (`parsePositiveBdtDecimalToPoisha`, zero JS floating-point math).
- Rejects zero, negative, malformed, >2 decimal places, JS float numbers, and values exceeding PostgreSQL 64-bit `BIGINT` max (`9223372036854775807` poisha).
- Preserves exact precision above `Number.MAX_SAFE_INTEGER` (verified with `9007199254740999.05` BDT = `900719925474099905` poisha).
- A merchant-entered receipt is explicitly labeled as an **attested record**, not independent proof of bank or MFS settlement.

## 3. Secure Write Gateway & Lock Coordination

- **Definer Role:** `clearcod_receipt_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, `NOREPLICATION`, `NOBYPASSRLS`).
- **Gateway:** `public.app_create_synthetic_receipt(...)` — `SECURITY DEFINER`, `SET search_path = pg_catalog, pg_temp`, fully qualified objects, zero dynamic SQL, `EXECUTE` granted only to `clearcod_app` (`PUBLIC` and `clearcod_auth` revoked).
- **Deadlock-Free Lock Order:**
  1. `clearcod:receipt-idemp:<org>:<key>` (exclusive)
  2. `clearcod:org-team:<org>` (shared — coordinates with exclusive role demotion)
  3. `clearcod:receipt-ref:<org>:<lower(trim(ref))>` (exclusive — serializes concurrent duplicate references)
  4. `public.couriers` row (`FOR SHARE`) — verifies courier belongs to tenant and `is_active = true`.
- **Atomicity:** Inserts into `public.receipts` and `public.audit_logs` (`RECEIPT_SYNTHETIC_CREATED`) inside the exact same PostgreSQL transaction. No deletion, arbitrary amount editing, or reversal is permitted.
