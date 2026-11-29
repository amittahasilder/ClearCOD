-- ClearCOD Financial Integrity & Write Gateway Definer Role Template (Step 07B)
--
-- Review-only SQL template executed by `scripts/db-provision-financial-role.ts`
-- against the isolated development branch (`dev-migration-test`) ONLY.
--
-- Security Design:
--   1. Maintains NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOINHERIT,
--      NOREPLICATION, NOBYPASSRLS role `clearcod_financial_definer`.
--   2. Grants ONLY minimum required column-level privileges needed by the
--      financial integrity triggers and `public.app_allocate_receipt_to_batch(...)`.
--   3. Preserves ENABLE + FORCE RLS on all 12 tenant tables (zero BYPASSRLS).
--   4. Transfers ownership of the 5 financial SECURITY DEFINER functions to
--      `clearcod_financial_definer`.
--   5. Step 07B Approved Least-Privilege Activation:
--        - Grants EXECUTE ONLY on `public.app_allocate_receipt_to_batch(...)` to `clearcod_app`.
--        - Keeps `PUBLIC` and `clearcod_auth` explicitly REVOKED from ALL 6 financial functions.
--        - Keeps `clearcod_app` explicitly REVOKED from all 5 trigger/deletion functions AND
--          from all direct financial table INSERT/UPDATE/DELETE/TRUNCATE privileges.

CREATE ROLE clearcod_financial_definer
  WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

REVOKE ALL ON SCHEMA public FROM clearcod_financial_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM clearcod_financial_definer;
REVOKE ALL ON SCHEMA auth FROM clearcod_financial_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM clearcod_financial_definer;
REVOKE ALL ON SCHEMA drizzle FROM clearcod_financial_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM clearcod_financial_definer;

GRANT USAGE ON SCHEMA public TO clearcod_financial_definer;
GRANT USAGE ON SCHEMA auth TO clearcod_financial_definer;

GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO clearcod_financial_definer;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO clearcod_financial_definer;

GRANT SELECT (id, email_verified) ON auth."user" TO clearcod_financial_definer;
GRANT SELECT (id, auth_user_id, is_active) ON public.users TO clearcod_financial_definer;
GRANT SELECT (id, is_active) ON public.organizations TO clearcod_financial_definer;
GRANT SELECT (organization_id, user_id, role, status)
  ON public.organization_memberships TO clearcod_financial_definer;

GRANT SELECT (id, organization_id, courier_id, amount_poisha, status, row_version),
      UPDATE (row_version)
  ON public.receipts TO clearcod_financial_definer;

GRANT SELECT (id, organization_id, courier_id, courier_reported_settlement_poisha, status, row_version),
      UPDATE (status, row_version, updated_at)
  ON public.settlement_batches TO clearcod_financial_definer;

GRANT SELECT (id, organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id, status, idempotency_key, idempotency_payload_hash, idempotency_response, reversed_at),
      INSERT (id, organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id, status, idempotency_key, idempotency_payload_hash, idempotency_response)
  ON public.receipt_allocations TO clearcod_financial_definer;

GRANT SELECT (id, organization_id),
      INSERT (id, organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state)
  ON public.audit_logs TO clearcod_financial_definer;

ALTER FUNCTION public.enforce_receipt_allocation_integrity() OWNER TO clearcod_financial_definer;
ALTER FUNCTION public.enforce_receipt_allocation_balances() OWNER TO clearcod_financial_definer;
ALTER FUNCTION public.enforce_receipt_mutation_integrity() OWNER TO clearcod_financial_definer;
ALTER FUNCTION public.enforce_settlement_batch_mutation_integrity() OWNER TO clearcod_financial_definer;
ALTER FUNCTION public.app_allocate_receipt_to_batch(text, uuid, uuid, uuid, bigint, text, text) OWNER TO clearcod_financial_definer;

REVOKE ALL ON FUNCTION public.prevent_financial_record_deletion() FROM PUBLIC, clearcod_auth, clearcod_app;
REVOKE ALL ON FUNCTION public.enforce_receipt_allocation_integrity() FROM PUBLIC, clearcod_auth, clearcod_app;
REVOKE ALL ON FUNCTION public.enforce_receipt_allocation_balances() FROM PUBLIC, clearcod_auth, clearcod_app;
REVOKE ALL ON FUNCTION public.enforce_receipt_mutation_integrity() FROM PUBLIC, clearcod_auth, clearcod_app;
REVOKE ALL ON FUNCTION public.enforce_settlement_batch_mutation_integrity() FROM PUBLIC, clearcod_auth, clearcod_app;
REVOKE ALL ON FUNCTION public.app_allocate_receipt_to_batch(text, uuid, uuid, uuid, bigint, text, text) FROM PUBLIC, clearcod_auth;
GRANT EXECUTE ON FUNCTION public.app_allocate_receipt_to_batch(text, uuid, uuid, uuid, bigint, text, text) TO clearcod_app;
