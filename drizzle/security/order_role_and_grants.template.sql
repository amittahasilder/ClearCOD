-- ClearCOD Orders Write Gateway Definer Role Template (Step 07C)
--
-- Review-only SQL template executed by `scripts/db-provision-order-role.ts`
-- against the isolated development branch (`dev-migration-test`) ONLY.

CREATE ROLE clearcod_order_definer
  WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

REVOKE ALL ON SCHEMA public FROM clearcod_order_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM clearcod_order_definer;
REVOKE ALL ON SCHEMA auth FROM clearcod_order_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM clearcod_order_definer;
REVOKE ALL ON SCHEMA drizzle FROM clearcod_order_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM clearcod_order_definer;

GRANT USAGE ON SCHEMA public TO clearcod_order_definer;
GRANT USAGE ON SCHEMA auth TO clearcod_order_definer;

GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO clearcod_order_definer;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO clearcod_order_definer;

GRANT SELECT (id, email_verified) ON auth."user" TO clearcod_order_definer;
GRANT SELECT (id, auth_user_id, is_active) ON public.users TO clearcod_order_definer;
GRANT SELECT (id, is_active) ON public.organizations TO clearcod_order_definer;
GRANT SELECT (organization_id, user_id, role, status)
  ON public.organization_memberships TO clearcod_order_definer;

GRANT SELECT (id, organization_id, import_record_id, external_order_ref, order_date, currency_code, expected_cod_poisha, order_status, customer_name, customer_phone, notes, row_version, idempotency_key, idempotency_payload_hash, idempotency_response, created_at, updated_at),
      INSERT (id, organization_id, external_order_ref, order_date, currency_code, expected_cod_poisha, order_status, customer_name, customer_phone, notes, row_version, idempotency_key, idempotency_payload_hash, idempotency_response, created_at, updated_at),
      UPDATE (external_order_ref, order_date, expected_cod_poisha, order_status, customer_name, customer_phone, notes, row_version, updated_at)
  ON public.orders TO clearcod_order_definer;

GRANT SELECT (id, organization_id, order_id) ON public.shipments TO clearcod_order_definer;
GRANT SELECT (id, organization_id, shipment_id) ON public.settlement_items TO clearcod_order_definer;

GRANT SELECT (id, organization_id),
      INSERT (id, organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state)
  ON public.audit_logs TO clearcod_order_definer;

ALTER FUNCTION public.enforce_order_mutation_integrity() OWNER TO clearcod_order_definer;
ALTER FUNCTION public.app_create_order(text, uuid, text, date, bigint, text, text, text, text, text) OWNER TO clearcod_order_definer;
ALTER FUNCTION public.app_update_order(text, uuid, uuid, integer, text, date, bigint, boolean, text, boolean, text, boolean, text, text, text) OWNER TO clearcod_order_definer;
ALTER FUNCTION public.app_cancel_order(text, uuid, uuid, integer, text, text) OWNER TO clearcod_order_definer;

REVOKE ALL ON FUNCTION public.enforce_order_mutation_integrity() FROM PUBLIC, clearcod_auth, clearcod_app;
REVOKE ALL ON FUNCTION public.app_create_order(text, uuid, text, date, bigint, text, text, text, text, text) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.app_update_order(text, uuid, uuid, integer, text, date, bigint, boolean, text, boolean, text, boolean, text, text, text) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.app_cancel_order(text, uuid, uuid, integer, text, text) FROM PUBLIC, clearcod_auth;

GRANT EXECUTE ON FUNCTION public.app_create_order(text, uuid, text, date, bigint, text, text, text, text, text) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.app_update_order(text, uuid, uuid, integer, text, date, bigint, boolean, text, boolean, text, boolean, text, text, text) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.app_cancel_order(text, uuid, uuid, integer, text, text) TO clearcod_app;
