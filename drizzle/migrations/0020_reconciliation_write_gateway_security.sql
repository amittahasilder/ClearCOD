-- ClearCOD Reconciliation Snapshot & Discrepancy Review Write Gateways Migration (0020)
--
-- Security, Immutability & Concurrency Protections:
--   1. Delete protection triggers on all 4 new tables (prevent_financial_record_deletion).
--   2. Strict append-only immutability on reconciliation_result_rows and discrepancy_review_events.
--   3. Snapshot immutability on reconciliation_runs (only ACTIVE -> SUPERSEDED allowed).
--   4. Evidence immutability on discrepancy_cases (amounts, classifications, run/row pointers
--      cannot change; superseded cases are frozen permanently).
--   5. Narrowly scoped SECURITY DEFINER gateways (owned by clearcod_reconciliation_definer,
--      NOLOGIN, NOSUPERUSER, NOBYPASSRLS, SET search_path = pg_catalog, pg_temp, zero dynamic SQL):
--        - public.app_save_reconciliation_run(...)
--        - public.app_transition_discrepancy_case(...)
--   6. Deadlock-free lock order:
--        Save run:
--          (1) clearcod:recon-idemp:<org>:<key> (exclusive)
--          (2) clearcod:org-team:<org> (SHARED — coordinates with exclusive role demotion)
--          (3) clearcod:recon-import:<org>:<importId> (exclusive)
--          (4) public.couriers row (FOR SHARE)
--          (5) public.shipments rows (ORDER BY id FOR SHARE)
--          (6) public.orders rows (ORDER BY id FOR SHARE)
--        Review transition:
--          (1) clearcod:org-team:<org> (SHARED)
--          (2) public.discrepancy_cases row (FOR UPDATE)

-- ---------------------------------------------------------------------------
-- 1. Permanent delete protection on all 4 tables
-- ---------------------------------------------------------------------------
CREATE TRIGGER reconciliation_runs_no_delete_trg
  BEFORE DELETE ON public.reconciliation_runs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

CREATE TRIGGER reconciliation_result_rows_no_delete_trg
  BEFORE DELETE ON public.reconciliation_result_rows
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

CREATE TRIGGER discrepancy_cases_no_delete_trg
  BEFORE DELETE ON public.discrepancy_cases
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

CREATE TRIGGER discrepancy_review_events_no_delete_trg
  BEFORE DELETE ON public.discrepancy_review_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Strict immutability triggers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_reconciliation_run_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'SUPERSEDED' THEN
    RAISE EXCEPTION 'RECONCILIATION_RUN_IMMUTABLE: Superseded reconciliation snapshots cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  -- Only ACTIVE -> SUPERSEDED transition with superseded_by_run_id & superseded_at is permitted
  IF NEW.status IS DISTINCT FROM 'SUPERSEDED'
     OR NEW.superseded_by_run_id IS NULL
     OR NEW.superseded_at IS NULL THEN
    RAISE EXCEPTION 'RECONCILIATION_RUN_IMMUTABLE: Saved reconciliation snapshots are immutable except for supersession'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.import_record_id IS DISTINCT FROM OLD.import_record_id
     OR NEW.courier_id IS DISTINCT FROM OLD.courier_id
     OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
     OR NEW.run_number IS DISTINCT FROM OLD.run_number
     OR NEW.is_synthetic_test IS DISTINCT FROM OLD.is_synthetic_test
     OR NEW.eligible_for_real_settlement IS DISTINCT FROM OLD.eligible_for_real_settlement
     OR NEW.adapter_id IS DISTINCT FROM OLD.adapter_id
     OR NEW.adapter_version IS DISTINCT FROM OLD.adapter_version
     OR NEW.rule_provider_id IS DISTINCT FROM OLD.rule_provider_id
     OR NEW.rule_version IS DISTINCT FROM OLD.rule_version
     OR NEW.courier_row_version IS DISTINCT FROM OLD.courier_row_version
     OR NEW.input_fingerprint IS DISTINCT FROM OLD.input_fingerprint
     OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
     OR NEW.total_source_rows IS DISTINCT FROM OLD.total_source_rows
     OR NEW.unique_business_event_rows IS DISTINCT FROM OLD.unique_business_event_rows
     OR NEW.duplicate_skipped_count IS DISTINCT FROM OLD.duplicate_skipped_count
     OR NEW.matched_amount_count IS DISTINCT FROM OLD.matched_amount_count
     OR NEW.positive_variance_count IS DISTINCT FROM OLD.positive_variance_count
     OR NEW.negative_variance_count IS DISTINCT FROM OLD.negative_variance_count
     OR NEW.expected_unavailable_count IS DISTINCT FROM OLD.expected_unavailable_count
     OR NEW.reported_unavailable_count IS DISTINCT FROM OLD.reported_unavailable_count
     OR NEW.review_required_count IS DISTINCT FROM OLD.review_required_count
     OR NEW.missing_input_count IS DISTINCT FROM OLD.missing_input_count
     OR NEW.reconciled_rows_count IS DISTINCT FROM OLD.reconciled_rows_count
     OR NEW.discrepancy_case_count IS DISTINCT FROM OLD.discrepancy_case_count
     OR NEW.is_complete IS DISTINCT FROM OLD.is_complete
     OR NEW.complete_expected_net_poisha IS DISTINCT FROM OLD.complete_expected_net_poisha
     OR NEW.complete_reported_net_poisha IS DISTINCT FROM OLD.complete_reported_net_poisha
     OR NEW.complete_signed_variance_poisha IS DISTINCT FROM OLD.complete_signed_variance_poisha
     OR NEW.partial_included_rows_count IS DISTINCT FROM OLD.partial_included_rows_count
     OR NEW.partial_excluded_rows_count IS DISTINCT FROM OLD.partial_excluded_rows_count
     OR NEW.partial_expected_net_poisha IS DISTINCT FROM OLD.partial_expected_net_poisha
     OR NEW.partial_reported_net_poisha IS DISTINCT FROM OLD.partial_reported_net_poisha
     OR NEW.partial_signed_variance_poisha IS DISTINCT FROM OLD.partial_signed_variance_poisha
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_actor_user_id IS DISTINCT FROM OLD.idempotency_actor_user_id
     OR NEW.idempotency_payload_hash IS DISTINCT FROM OLD.idempotency_payload_hash
     OR NEW.idempotency_response IS DISTINCT FROM OLD.idempotency_response
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'RECONCILIATION_RUN_IMMUTABLE: Historical reconciliation run evidence and totals cannot be altered'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_reconciliation_run_immutability() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER reconciliation_runs_immutability_trg
  BEFORE UPDATE ON public.reconciliation_runs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_reconciliation_run_immutability();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.prevent_reconciliation_result_row_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'RECONCILIATION_RESULT_ROW_IMMUTABLE: Saved reconciliation result rows are append-only and cannot be modified'
    USING ERRCODE = 'P0001';
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.prevent_reconciliation_result_row_mutation() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER reconciliation_result_rows_no_update_trg
  BEFORE UPDATE ON public.reconciliation_result_rows
  FOR EACH ROW EXECUTE FUNCTION public.prevent_reconciliation_result_row_mutation();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.enforce_discrepancy_case_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.is_superseded = true THEN
    RAISE EXCEPTION 'DISCREPANCY_CASE_SUPERSEDED_IMMUTABLE: Superseded discrepancy cases cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.reconciliation_run_id IS DISTINCT FROM OLD.reconciliation_run_id
     OR NEW.reconciliation_result_row_id IS DISTINCT FROM OLD.reconciliation_result_row_id
     OR NEW.import_record_id IS DISTINCT FROM OLD.import_record_id
     OR NEW.import_source_row_id IS DISTINCT FROM OLD.import_source_row_id
     OR NEW.courier_id IS DISTINCT FROM OLD.courier_id
     OR NEW.matched_shipment_id IS DISTINCT FROM OLD.matched_shipment_id
     OR NEW.business_event_key IS DISTINCT FROM OLD.business_event_key
     OR NEW.consignment_ref IS DISTINCT FROM OLD.consignment_ref
     OR NEW.statement_ref IS DISTINCT FROM OLD.statement_ref
     OR NEW.classification IS DISTINCT FROM OLD.classification
     OR NEW.detected_reason_category IS DISTINCT FROM OLD.detected_reason_category
     OR NEW.expected_net_poisha IS DISTINCT FROM OLD.expected_net_poisha
     OR NEW.courier_reported_net_poisha IS DISTINCT FROM OLD.courier_reported_net_poisha
     OR NEW.signed_variance_poisha IS DISTINCT FROM OLD.signed_variance_poisha
     OR NEW.is_synthetic_test IS DISTINCT FROM OLD.is_synthetic_test
     OR NEW.eligible_for_real_settlement IS DISTINCT FROM OLD.eligible_for_real_settlement
     OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'DISCREPANCY_CASE_EVIDENCE_IMMUTABLE: Financial amounts, classification, and provenance on discrepancy cases cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_discrepancy_case_immutability() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER discrepancy_cases_immutability_trg
  BEFORE UPDATE ON public.discrepancy_cases
  FOR EACH ROW EXECUTE FUNCTION public.enforce_discrepancy_case_immutability();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.prevent_discrepancy_review_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'DISCREPANCY_REVIEW_EVENT_IMMUTABLE: Discrepancy review events are append-only and cannot be modified'
    USING ERRCODE = 'P0001';
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.prevent_discrepancy_review_event_mutation() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER discrepancy_review_events_no_update_trg
  BEFORE UPDATE ON public.discrepancy_review_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_discrepancy_review_event_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Narrowly Scoped Gateway: public.app_save_reconciliation_run(...)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_save_reconciliation_run(
  p_auth_user_id text,
  p_organization_id uuid,
  p_import_record_id uuid,
  p_courier_id uuid,
  p_expected_courier_row_version integer,
  p_adapter_id text,
  p_adapter_version text,
  p_rule_provider_id text,
  p_rule_version text,
  p_input_fingerprint text,
  p_idempotency_key text,
  p_idempotency_payload_hash text,
  p_request_id text,
  p_summary jsonb,
  p_rows jsonb
)
RETURNS TABLE (
  reconciliation_run_id uuid,
  run_number integer,
  status text,
  discrepancy_case_count integer,
  superseded_run_id uuid,
  audit_log_id uuid,
  created_at timestamptz,
  idempotent_replay boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_org_id uuid;
  v_idemp_key text;
  v_payload_hash text;
  v_input_fp text;
  v_adapter_id text;
  v_adapter_ver text;
  v_rule_provider text;
  v_rule_ver text;
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_status text;
  v_existing_idemp record;
  v_imp record;
  v_courier record;
  v_row_count integer;
  v_expected_source_count integer;
  v_shipment_ids uuid[];
  v_order_ids uuid[];
  v_locked_ship_count integer;
  v_stale_ship_count integer;
  v_locked_order_count integer;
  v_stale_order_count integer;
  v_existing_fp_id uuid;
  v_prev_active_run_id uuid;
  v_next_run_number integer;
  v_run_id uuid;
  v_audit_id uuid;
  v_now timestamptz;
  v_disc_count integer := 0;
  v_is_complete boolean;
  v_receipt jsonb;
  v_row jsonb;
  v_result_row_id uuid;
  v_case_id uuid;
  v_prev_case record;
BEGIN
  -- 1. Validate required parameters and active tenant context
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_import_record_id IS NULL OR p_courier_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Actor, organization, import, and courier identifiers are required'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  v_idemp_key := trim(COALESCE(p_idempotency_key, ''));
  IF length(v_idemp_key) < 8 OR length(v_idemp_key) > 128 OR v_idemp_key !~ '^[A-Za-z0-9._:-]+$' THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: Idempotency key must be 8-128 safe characters'
      USING ERRCODE = '22023';
  END IF;

  v_payload_hash := lower(trim(COALESCE(p_idempotency_payload_hash, '')));
  IF v_payload_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Valid 64-hex idempotency payload hash is required'
      USING ERRCODE = '22023';
  END IF;

  v_input_fp := lower(trim(COALESCE(p_input_fingerprint, '')));
  IF v_input_fp !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Valid 64-hex input fingerprint is required'
      USING ERRCODE = '22023';
  END IF;

  v_adapter_id := upper(trim(COALESCE(p_adapter_id, '')));
  v_adapter_ver := trim(COALESCE(p_adapter_version, ''));
  v_rule_provider := upper(trim(COALESCE(p_rule_provider_id, '')));
  v_rule_ver := trim(COALESCE(p_rule_version, ''));

  IF v_rule_provider <> 'SYNTHETIC_FEE_RULES_V1' OR v_adapter_id <> 'SYNTHETIC_TEST_V1' THEN
    RAISE EXCEPTION 'SYNTHETIC_RULES_ONLY: Only SYNTHETIC_FEE_RULES_V1 with SYNTHETIC_TEST_V1 is permitted in Step 09B'
      USING ERRCODE = '22023';
  END IF;

  IF p_summary IS NULL OR pg_catalog.jsonb_typeof(p_summary) <> 'object'
     OR p_rows IS NULL OR pg_catalog.jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Summary object and rows array are required'
      USING ERRCODE = '22023';
  END IF;

  v_row_count := pg_catalog.jsonb_array_length(p_rows);
  IF v_row_count < 1 OR v_row_count > 5000 THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Row count must be between 1 and 5000'
      USING ERRCODE = '22023';
  END IF;

  -- 2. Deterministic Lock Order:
  --    (1) idempotency lock -> (2) shared org-team lock
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:recon-idemp:' || p_organization_id::text || ':' || v_idemp_key)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  -- 3. Live caller authorization re-verification inside locked transaction
  SELECT u.email_verified
    INTO v_email_verified
    FROM auth."user" AS u
   WHERE u.id = p_auth_user_id;

  IF v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'RECONCILIATION_WRITE_FORBIDDEN: Authenticated user email is not verified'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id;

  IF v_actor_user_id IS NULL OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'RECONCILIATION_WRITE_FORBIDDEN: Active domain identity is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'RECONCILIATION_WRITE_FORBIDDEN: Organization is inactive or unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status
    INTO v_actor_role, v_actor_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id;

  IF v_actor_status IS DISTINCT FROM 'ACTIVE'
     OR v_actor_role NOT IN ('OWNER', 'ADMIN', 'FINANCE') THEN
    RAISE EXCEPTION 'RECONCILIATION_WRITE_FORBIDDEN: Active OWNER, ADMIN, or FINANCE membership is required to save reconciliation snapshots'
      USING ERRCODE = '42501';
  END IF;

  -- 4. Durable actor-bound idempotency check (AFTER live authorization!)
  SELECT rr.id,
         rr.run_number,
         rr.status,
         rr.discrepancy_case_count,
         rr.idempotency_actor_user_id,
         rr.idempotency_payload_hash,
         rr.idempotency_response,
         rr.created_at
    INTO v_existing_idemp
    FROM public.reconciliation_runs AS rr
   WHERE rr.organization_id = p_organization_id
     AND rr.idempotency_key = v_idemp_key;

  IF FOUND THEN
    IF v_existing_idemp.idempotency_actor_user_id = v_actor_user_id
       AND v_existing_idemp.idempotency_payload_hash = v_payload_hash THEN
      RETURN QUERY
      SELECT
        v_existing_idemp.id,
        v_existing_idemp.run_number,
        v_existing_idemp.status,
        v_existing_idemp.discrepancy_case_count,
        NULLIF(v_existing_idemp.idempotency_response->>'supersededRunId', '')::uuid,
        (v_existing_idemp.idempotency_response->>'auditLogId')::uuid,
        v_existing_idemp.created_at,
        true;
      RETURN;
    END IF;

    RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: This idempotency key was already used for a different reconciliation payload or user'
      USING ERRCODE = 'P0001';
  END IF;

  -- 5. Acquire per-(organization, import_record) exclusive lock
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:recon-import:' || p_organization_id::text || ':' || p_import_record_id::text)
  );

  -- 6. Verify import record exists, is PROCESSED, and source row count matches
  SELECT ir.id, ir.status, ir.courier_id, ir.row_count
    INTO v_imp
    FROM public.import_records AS ir
   WHERE ir.organization_id = p_organization_id
     AND ir.id = p_import_record_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'IMPORT_NOT_FOUND: Committed import record was not found in this workspace'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_imp.status <> 'PROCESSED' OR v_imp.courier_id IS DISTINCT FROM p_courier_id THEN
    RAISE EXCEPTION 'IMPORT_NOT_COMMITTED: Only processed imports matching the courier can be reconciled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer
    INTO v_expected_source_count
    FROM public.import_source_rows AS isr
   WHERE isr.organization_id = p_organization_id
     AND isr.import_record_id = p_import_record_id;

  IF v_expected_source_count <> v_row_count THEN
    RAISE EXCEPTION 'STALE_PREVIEW_SOURCE_ROWS: Source row count changed since preview; regenerate preview'
      USING ERRCODE = 'P0001';
  END IF;

  -- 7. Lock courier (FOR SHARE) and verify freshness
  SELECT c.id, c.row_version
    INTO v_courier
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = p_courier_id
     FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_NOT_FOUND: Courier profile not found'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_courier.row_version IS DISTINCT FROM p_expected_courier_row_version THEN
    RAISE EXCEPTION 'STALE_PREVIEW_COURIER_STATE: Courier profile changed since preview; regenerate preview'
      USING ERRCODE = 'P0001';
  END IF;

  -- 8. Lock all matched shipments in deterministic ID order (FOR SHARE) and verify freshness
  SELECT array_agg(DISTINCT (r->>'matchedShipmentId')::uuid ORDER BY (r->>'matchedShipmentId')::uuid),
         array_agg(DISTINCT (r->>'merchantOrderId')::uuid ORDER BY (r->>'merchantOrderId')::uuid)
    INTO v_shipment_ids, v_order_ids
    FROM pg_catalog.jsonb_array_elements(p_rows) AS r
   WHERE NULLIF(r->>'matchedShipmentId', '') IS NOT NULL;

  IF v_shipment_ids IS NOT NULL AND pg_catalog.array_length(v_shipment_ids, 1) > 0 THEN
    SELECT count(*)::integer
      INTO v_locked_ship_count
      FROM (
        SELECT s.id
          FROM public.shipments AS s
         WHERE s.organization_id = p_organization_id
           AND s.id = ANY(v_shipment_ids)
         ORDER BY s.id
           FOR SHARE
      ) AS locked_s;

    IF v_locked_ship_count <> pg_catalog.array_length(v_shipment_ids, 1) THEN
      RAISE EXCEPTION 'STALE_PREVIEW_SHIPMENT_STATE: One or more matched shipments are no longer available'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT count(*)::integer
      INTO v_stale_ship_count
      FROM pg_catalog.jsonb_array_elements(p_rows) AS r
      JOIN public.shipments AS s
        ON s.organization_id = p_organization_id
       AND s.id = (r->>'matchedShipmentId')::uuid
     WHERE NULLIF(r->>'matchedShipmentId', '') IS NOT NULL
       AND (
         s.row_version IS DISTINCT FROM (r->>'matchedShipmentRowVersion')::integer
         OR s.status IS DISTINCT FROM NULLIF(r->>'merchantShipmentStatus', '')
         OR s.route_zone IS DISTINCT FROM NULLIF(r->>'merchantRouteZone', '')
         OR s.data_source IS DISTINCT FROM NULLIF(r->>'merchantDataSource', '')
       );

    IF v_stale_ship_count > 0 THEN
      RAISE EXCEPTION 'STALE_PREVIEW_SHIPMENT_STATE: One or more matched shipments changed since preview; regenerate preview'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 9. Lock all matched orders in deterministic ID order (FOR SHARE) and verify freshness
  SELECT array_agg(DISTINCT (r->>'merchantOrderId')::uuid ORDER BY (r->>'merchantOrderId')::uuid)
    INTO v_order_ids
    FROM pg_catalog.jsonb_array_elements(p_rows) AS r
   WHERE NULLIF(r->>'merchantOrderId', '') IS NOT NULL;

  IF v_order_ids IS NOT NULL AND pg_catalog.array_length(v_order_ids, 1) > 0 THEN
    SELECT count(*)::integer
      INTO v_locked_order_count
      FROM (
        SELECT o.id
          FROM public.orders AS o
         WHERE o.organization_id = p_organization_id
           AND o.id = ANY(v_order_ids)
         ORDER BY o.id
           FOR SHARE
      ) AS locked_o;

    IF v_locked_order_count <> pg_catalog.array_length(v_order_ids, 1) THEN
      RAISE EXCEPTION 'STALE_PREVIEW_ORDER_STATE: One or more matched orders are no longer available'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT count(*)::integer
      INTO v_stale_order_count
      FROM pg_catalog.jsonb_array_elements(p_rows) AS r
      JOIN public.orders AS o
        ON o.organization_id = p_organization_id
       AND o.id = (r->>'merchantOrderId')::uuid
     WHERE NULLIF(r->>'merchantOrderId', '') IS NOT NULL
       AND o.row_version IS DISTINCT FROM (r->>'merchantOrderRowVersion')::integer;

    IF v_stale_order_count > 0 THEN
      RAISE EXCEPTION 'STALE_PREVIEW_ORDER_STATE: One or more matched orders changed since preview; regenerate preview'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 10. Prevent duplicate runs for identical canonical input fingerprint
  SELECT rr.id
    INTO v_existing_fp_id
    FROM public.reconciliation_runs AS rr
   WHERE rr.organization_id = p_organization_id
     AND rr.import_record_id = p_import_record_id
     AND rr.input_fingerprint = v_input_fp
   LIMIT 1;

  IF v_existing_fp_id IS NOT NULL THEN
    RAISE EXCEPTION 'DUPLICATE_RECONCILIATION_FINGERPRINT: An identical reconciliation snapshot for these exact source inputs and rule version has already been saved'
      USING ERRCODE = 'P0001';
  END IF;

  -- 11. Determine run_number and find any prior ACTIVE run to supersede atomically
  SELECT COALESCE(max(rr.run_number), 0) + 1
    INTO v_next_run_number
    FROM public.reconciliation_runs AS rr
   WHERE rr.organization_id = p_organization_id
     AND rr.import_record_id = p_import_record_id;

  SELECT rr.id
    INTO v_prev_active_run_id
    FROM public.reconciliation_runs AS rr
   WHERE rr.organization_id = p_organization_id
     AND rr.import_record_id = p_import_record_id
     AND rr.status = 'ACTIVE'
   FOR UPDATE;

  -- Count discrepancy cases to create (all rows except MATCHED_AMOUNT)
  SELECT count(*)::integer
    INTO v_disc_count
    FROM pg_catalog.jsonb_array_elements(p_rows) AS r
   WHERE r->>'classification' <> 'MATCHED_AMOUNT';

  v_run_id := pg_catalog.gen_random_uuid();
  v_audit_id := pg_catalog.gen_random_uuid();
  v_now := pg_catalog.now();
  v_is_complete := COALESCE((p_summary->>'isComplete')::boolean, false);

  v_receipt := pg_catalog.jsonb_build_object(
    'reconciliationRunId', v_run_id,
    'runNumber', v_next_run_number,
    'importRecordId', p_import_record_id,
    'courierId', p_courier_id,
    'inputFingerprint', v_input_fp,
    'ruleProviderId', v_rule_provider,
    'ruleVersion', v_rule_ver,
    'discrepancyCaseCount', v_disc_count,
    'supersededRunId', v_prev_active_run_id,
    'auditLogId', v_audit_id,
    'createdAt', v_now
  );

  -- 12. If a prior ACTIVE run exists, temporarily supersede its active discrepancy cases first
  --     (the partial unique index on reconciliation_runs requires marking old run SUPERSEDED
  --     right after or before inserting the new ACTIVE run; we insert the new run with status='ACTIVE'
  --     ONLY after updating old run, using deferred self-FK or inserting old update right after!
  --     Because superseded_by_run_id references the new run_id, we insert the new run AFTER
  --     clearing the active slot? Wait: if we mark old run SUPERSEDED pointing to v_run_id, FK needs v_run_id
  --     to exist first! So we insert new run ONLY if no active exists; if an old active exists, we first
  --     insert new run? Wait: partial unique index WHERE status = 'ACTIVE' would conflict if both are ACTIVE!
  --     Cleanest solution: supersede old cases first, update old run's status -> Wait, FK requires target row.
  --     Even cleaner: make superseded_by_run_id FK DEFERRABLE INITIALLY DEFERRED or mark old run in 0019?
  --     Wait: we can make reconciliation_runs_org_superseded_by_fk DEFERRABLE INITIALLY DEFERRED in 0020!)
  IF v_prev_active_run_id IS NOT NULL THEN
    UPDATE public.reconciliation_runs
       SET status = 'SUPERSEDED',
           superseded_by_run_id = v_run_id,
           superseded_at = v_now
     WHERE organization_id = p_organization_id
       AND id = v_prev_active_run_id;
  END IF;

  INSERT INTO public.reconciliation_runs (
    id,
    organization_id,
    import_record_id,
    courier_id,
    created_by_user_id,
    run_number,
    status,
    superseded_by_run_id,
    superseded_at,
    is_synthetic_test,
    eligible_for_real_settlement,
    adapter_id,
    adapter_version,
    rule_provider_id,
    rule_version,
    courier_row_version,
    input_fingerprint,
    currency_code,
    total_source_rows,
    unique_business_event_rows,
    duplicate_skipped_count,
    matched_amount_count,
    positive_variance_count,
    negative_variance_count,
    expected_unavailable_count,
    reported_unavailable_count,
    review_required_count,
    missing_input_count,
    reconciled_rows_count,
    discrepancy_case_count,
    is_complete,
    complete_expected_net_poisha,
    complete_reported_net_poisha,
    complete_signed_variance_poisha,
    partial_included_rows_count,
    partial_excluded_rows_count,
    partial_expected_net_poisha,
    partial_reported_net_poisha,
    partial_signed_variance_poisha,
    idempotency_key,
    idempotency_actor_user_id,
    idempotency_payload_hash,
    idempotency_response,
    created_at
  ) VALUES (
    v_run_id,
    p_organization_id,
    p_import_record_id,
    p_courier_id,
    v_actor_user_id,
    v_next_run_number,
    'ACTIVE',
    NULL,
    NULL,
    true,
    false,
    v_adapter_id,
    v_adapter_ver,
    v_rule_provider,
    v_rule_ver,
    p_expected_courier_row_version,
    v_input_fp,
    'BDT',
    (p_summary->>'totalSourceRows')::integer,
    (p_summary->>'uniqueBusinessEventRows')::integer,
    (p_summary->>'duplicateSkippedCount')::integer,
    (p_summary->>'matchedAmountCount')::integer,
    (p_summary->>'positiveVarianceCount')::integer,
    (p_summary->>'negativeVarianceCount')::integer,
    (p_summary->>'expectedUnavailableCount')::integer,
    (p_summary->>'reportedUnavailableCount')::integer,
    (p_summary->>'reviewRequiredCount')::integer,
    (p_summary->>'missingInputCount')::integer,
    (p_summary->>'reconciledRowsCount')::integer,
    v_disc_count,
    v_is_complete,
    CASE WHEN v_is_complete THEN (p_summary->>'completeExpectedNetPoisha')::bigint ELSE NULL END,
    CASE WHEN v_is_complete THEN (p_summary->>'completeReportedNetPoisha')::bigint ELSE NULL END,
    CASE WHEN v_is_complete THEN (p_summary->>'completeSignedVariancePoisha')::bigint ELSE NULL END,
    (p_summary->>'partialIncludedRowsCount')::integer,
    (p_summary->>'partialExcludedRowsCount')::integer,
    NULLIF(p_summary->>'partialExpectedNetPoisha', '')::bigint,
    NULLIF(p_summary->>'partialReportedNetPoisha', '')::bigint,
    NULLIF(p_summary->>'partialSignedVariancePoisha', '')::bigint,
    v_idemp_key,
    v_actor_user_id,
    v_payload_hash,
    v_receipt,
    v_now
  );

  -- 13. Supersede any active discrepancy cases from the superseded run (preserving full history!)
  IF v_prev_active_run_id IS NOT NULL THEN
    FOR v_prev_case IN
      SELECT dc.id, dc.review_status, dc.reason_category, dc.row_version
        FROM public.discrepancy_cases AS dc
       WHERE dc.organization_id = p_organization_id
         AND dc.reconciliation_run_id = v_prev_active_run_id
         AND dc.is_superseded = false
       ORDER BY dc.id
       FOR UPDATE
    LOOP
      UPDATE public.discrepancy_cases
         SET is_superseded = true,
             superseded_at = v_now,
             row_version = v_prev_case.row_version + 1,
             updated_at = v_now
       WHERE organization_id = p_organization_id
         AND id = v_prev_case.id;

      INSERT INTO public.discrepancy_review_events (
        organization_id,
        discrepancy_case_id,
        reconciliation_run_id,
        actor_user_id,
        event_type,
        from_status,
        to_status,
        from_reason_category,
        to_reason_category,
        note,
        case_row_version,
        request_id,
        created_at
      ) VALUES (
        p_organization_id,
        v_prev_case.id,
        v_prev_active_run_id,
        v_actor_user_id,
        'SUPERSEDED',
        v_prev_case.review_status,
        v_prev_case.review_status,
        v_prev_case.reason_category,
        v_prev_case.reason_category,
        'Superseded by reconciliation run #' || v_next_run_number::text || ' due to updated inputs or rules.',
        v_prev_case.row_version + 1,
        NULLIF(trim(COALESCE(p_request_id, '')), ''),
        v_now
      );
    END LOOP;
  END IF;

  -- 14. Insert immutable reconciliation_result_rows and discrepancy_cases (excluding MATCHED_AMOUNT)
  FOR v_row IN SELECT value FROM pg_catalog.jsonb_array_elements(p_rows)
  LOOP
    v_result_row_id := pg_catalog.gen_random_uuid();

    INSERT INTO public.reconciliation_result_rows (
      id,
      organization_id,
      reconciliation_run_id,
      import_record_id,
      import_source_row_id,
      matched_shipment_id,
      merchant_order_id,
      matched_shipment_row_version,
      merchant_order_row_version,
      source_row_number,
      business_event_key,
      statement_ref,
      consignment_ref,
      merchant_shipment_status,
      merchant_data_source,
      merchant_route_zone,
      courier_reported_status,
      status_date,
      settlement_date,
      currency_code,
      expected_cod_poisha,
      expected_delivery_fee_poisha,
      expected_return_fee_poisha,
      expected_other_fee_poisha,
      authorized_adjustment_poisha,
      expected_net_poisha,
      courier_reported_gross_cod_poisha,
      courier_reported_delivery_fee_poisha,
      courier_reported_return_fee_poisha,
      courier_reported_other_fee_poisha,
      courier_reported_adjustment_poisha,
      courier_reported_net_settlement_poisha,
      signed_variance_poisha,
      classification,
      reason_code,
      explanation,
      missing_input_reasons,
      provenance_notes,
      rule_provider_id,
      rule_version,
      rule_code,
      is_synthetic_test,
      created_at
    ) VALUES (
      v_result_row_id,
      p_organization_id,
      v_run_id,
      p_import_record_id,
      (v_row->>'sourceRowId')::uuid,
      NULLIF(v_row->>'matchedShipmentId', '')::uuid,
      NULLIF(v_row->>'merchantOrderId', '')::uuid,
      NULLIF(v_row->>'matchedShipmentRowVersion', '')::integer,
      NULLIF(v_row->>'merchantOrderRowVersion', '')::integer,
      (v_row->>'sourceRowNumber')::integer,
      lower(v_row->>'businessEventKey'),
      trim(v_row->>'statementRef'),
      trim(v_row->>'consignmentRef'),
      NULLIF(v_row->>'merchantShipmentStatus', ''),
      NULLIF(v_row->>'merchantDataSource', ''),
      NULLIF(v_row->>'merchantRouteZone', ''),
      v_row->>'courierReportedStatus',
      (v_row->>'statusDate')::date,
      (v_row->>'settlementDate')::date,
      'BDT',
      NULLIF(v_row->>'expectedCodPoisha', '')::bigint,
      NULLIF(v_row->>'expectedDeliveryFeePoisha', '')::bigint,
      NULLIF(v_row->>'expectedReturnFeePoisha', '')::bigint,
      NULLIF(v_row->>'expectedOtherFeePoisha', '')::bigint,
      NULLIF(v_row->>'authorizedAdjustmentPoisha', '')::bigint,
      NULLIF(v_row->>'expectedNetPoisha', '')::bigint,
      NULLIF(v_row->>'courierReportedGrossCodPoisha', '')::bigint,
      NULLIF(v_row->>'courierReportedDeliveryFeePoisha', '')::bigint,
      NULLIF(v_row->>'courierReportedReturnFeePoisha', '')::bigint,
      NULLIF(v_row->>'courierReportedOtherFeePoisha', '')::bigint,
      NULLIF(v_row->>'courierReportedAdjustmentPoisha', '')::bigint,
      NULLIF(v_row->>'courierReportedNetSettlementPoisha', '')::bigint,
      NULLIF(v_row->>'signedVariancePoisha', '')::bigint,
      v_row->>'classification',
      v_row->>'reasonCode',
      v_row->>'explanation',
      COALESCE(v_row->'missingInputReasons', '[]'::jsonb),
      COALESCE(v_row->'provenanceNotes', '[]'::jsonb),
      v_rule_provider,
      v_rule_ver,
      NULLIF(v_row->>'ruleCode', ''),
      true,
      v_now
    );

    IF (v_row->>'classification') <> 'MATCHED_AMOUNT' THEN
      v_case_id := pg_catalog.gen_random_uuid();

      INSERT INTO public.discrepancy_cases (
        id,
        organization_id,
        reconciliation_run_id,
        reconciliation_result_row_id,
        import_record_id,
        import_source_row_id,
        courier_id,
        matched_shipment_id,
        business_event_key,
        consignment_ref,
        statement_ref,
        classification,
        detected_reason_category,
        reason_category,
        expected_net_poisha,
        courier_reported_net_poisha,
        signed_variance_poisha,
        review_status,
        latest_note,
        assigned_reviewer_user_id,
        reviewed_by_user_id,
        reviewed_at,
        reopened_at,
        is_superseded,
        superseded_by_case_id,
        superseded_at,
        is_synthetic_test,
        eligible_for_real_settlement,
        row_version,
        created_by_user_id,
        created_at,
        updated_at
      ) VALUES (
        v_case_id,
        p_organization_id,
        v_run_id,
        v_result_row_id,
        p_import_record_id,
        (v_row->>'sourceRowId')::uuid,
        p_courier_id,
        NULLIF(v_row->>'matchedShipmentId', '')::uuid,
        lower(v_row->>'businessEventKey'),
        trim(v_row->>'consignmentRef'),
        trim(v_row->>'statementRef'),
        v_row->>'classification',
        v_row->>'detectedReasonCategory',
        v_row->>'detectedReasonCategory',
        NULLIF(v_row->>'expectedNetPoisha', '')::bigint,
        NULLIF(v_row->>'courierReportedNetSettlementPoisha', '')::bigint,
        NULLIF(v_row->>'signedVariancePoisha', '')::bigint,
        'OPEN',
        NULL,
        NULL,
        NULL,
        NULL,
        NULL,
        false,
        NULL,
        NULL,
        true,
        false,
        1,
        v_actor_user_id,
        v_now,
        v_now
      );

      INSERT INTO public.discrepancy_review_events (
        organization_id,
        discrepancy_case_id,
        reconciliation_run_id,
        actor_user_id,
        event_type,
        from_status,
        to_status,
        from_reason_category,
        to_reason_category,
        note,
        case_row_version,
        request_id,
        created_at
      ) VALUES (
        p_organization_id,
        v_case_id,
        v_run_id,
        v_actor_user_id,
        'CASE_CREATED',
        NULL,
        'OPEN',
        NULL,
        v_row->>'detectedReasonCategory',
        'Discrepancy case created automatically from synthetic reconciliation run #' || v_next_run_number::text || '.',
        1,
        NULLIF(trim(COALESCE(p_request_id, '')), ''),
        v_now
      );
    END IF;
  END LOOP;

  -- 15. Atomic immutable audit log entry
  INSERT INTO public.audit_logs (
    id,
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    request_id,
    before_state,
    after_state
  ) VALUES (
    v_audit_id,
    p_organization_id,
    v_actor_user_id,
    'RECONCILIATION_RUN_SAVED',
    'reconciliation_run',
    v_run_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    CASE
      WHEN v_prev_active_run_id IS NOT NULL
        THEN pg_catalog.jsonb_build_object('supersededRunId', v_prev_active_run_id)
      ELSE NULL
    END,
    v_receipt
  );

  RETURN QUERY
  SELECT
    v_run_id,
    v_next_run_number,
    'ACTIVE'::text,
    v_disc_count,
    v_prev_active_run_id,
    v_audit_id,
    v_now,
    false;
END;
$$;--> statement-breakpoint

-- Make self-referencing supersession FK deferrable so ACTIVE -> SUPERSEDED + new ACTIVE insert succeeds cleanly within the transaction
ALTER TABLE public.reconciliation_runs
  ALTER CONSTRAINT reconciliation_runs_org_superseded_by_fk DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_save_reconciliation_run(
  text, uuid, uuid, uuid, integer, text, text, text, text, text, text, text, text, jsonb, jsonb
) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Narrowly Scoped Gateway: public.app_transition_discrepancy_case(...)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_transition_discrepancy_case(
  p_auth_user_id text,
  p_organization_id uuid,
  p_discrepancy_case_id uuid,
  p_expected_row_version integer,
  p_action text,
  p_reason_category text,
  p_note text,
  p_request_id text
)
RETURNS TABLE (
  discrepancy_case_id uuid,
  review_status text,
  reason_category text,
  latest_note text,
  row_version integer,
  reviewed_by_user_id uuid,
  reviewed_at timestamptz,
  reopened_at timestamptz,
  updated_at timestamptz,
  review_event_id uuid,
  audit_log_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_org_id uuid;
  v_action text;
  v_note text;
  v_new_category text;
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_status text;
  v_case record;
  v_next_status text;
  v_event_type text;
  v_next_reviewed_by uuid;
  v_next_reviewed_at timestamptz;
  v_next_reopened_at timestamptz;
  v_next_assignee uuid;
  v_next_note text;
  v_next_ver integer;
  v_event_id uuid;
  v_audit_id uuid;
  v_now timestamptz;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_discrepancy_case_id IS NULL
     OR p_expected_row_version IS NULL OR p_expected_row_version < 1 THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Valid actor, organization, case ID, and expected rowVersion are required'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  v_action := upper(trim(COALESCE(p_action, '')));
  IF v_action NOT IN ('START_REVIEW', 'ADD_NOTE', 'UPDATE_CATEGORY', 'MARK_REVIEWED', 'REOPEN') THEN
    RAISE EXCEPTION 'INVALID_REVIEW_ACTION: Unsupported discrepancy review action'
      USING ERRCODE = '22023';
  END IF;

  v_note := NULLIF(trim(COALESCE(p_note, '')), '');
  IF v_note IS NOT NULL AND length(v_note) > 1000 THEN
    RAISE EXCEPTION 'INVALID_REVIEW_NOTE: Review note cannot exceed 1000 characters'
      USING ERRCODE = '22023';
  END IF;

  v_new_category := NULLIF(upper(trim(COALESCE(p_reason_category, ''))), '');
  IF v_new_category IS NOT NULL AND v_new_category NOT IN (
    'COD_DIFFERENCE',
    'DELIVERY_FEE_DIFFERENCE',
    'RETURN_FEE_DIFFERENCE',
    'OTHER_FEE_DIFFERENCE',
    'ADJUSTMENT_DIFFERENCE',
    'MULTIPLE_COMPONENT_DIFFERENCES',
    'MISSING_EVIDENCE',
    'STATUS_MISMATCH',
    'UNEXPLAINED_VARIANCE',
    'OTHER_REVIEW_REASON'
  ) THEN
    RAISE EXCEPTION 'INVALID_REASON_CATEGORY: Unsupported discrepancy reason category'
      USING ERRCODE = '22023';
  END IF;

  -- 1. Shared org-team lock (coordinates with concurrent role demotion/suspension)
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  -- 2. Live authorization verification
  SELECT u.email_verified
    INTO v_email_verified
    FROM auth."user" AS u
   WHERE u.id = p_auth_user_id;

  IF v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'DISCREPANCY_REVIEW_FORBIDDEN: Authenticated user email is not verified'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id;

  IF v_actor_user_id IS NULL OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DISCREPANCY_REVIEW_FORBIDDEN: Active domain identity is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DISCREPANCY_REVIEW_FORBIDDEN: Organization is inactive or unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status
    INTO v_actor_role, v_actor_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id;

  IF v_actor_status IS DISTINCT FROM 'ACTIVE'
     OR v_actor_role NOT IN ('OWNER', 'ADMIN', 'FINANCE') THEN
    RAISE EXCEPTION 'DISCREPANCY_REVIEW_FORBIDDEN: Active OWNER, ADMIN, or FINANCE membership is required to review discrepancies'
      USING ERRCODE = '42501';
  END IF;

  -- 3. Lock target case row FOR UPDATE and enforce optimistic concurrency
  SELECT dc.*
    INTO v_case
    FROM public.discrepancy_cases AS dc
   WHERE dc.organization_id = p_organization_id
     AND dc.id = p_discrepancy_case_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DISCREPANCY_CASE_NOT_FOUND: Discrepancy case was not found in this workspace'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_case.is_superseded = true THEN
    RAISE EXCEPTION 'DISCREPANCY_CASE_SUPERSEDED: Superseded discrepancy cases are historical and cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_case.row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_ROW_VERSION: Discrepancy case was updated by another request; reload and retry'
      USING ERRCODE = 'P0001';
  END IF;

  v_now := pg_catalog.now();
  v_next_status := v_case.review_status;
  v_next_reviewed_by := v_case.reviewed_by_user_id;
  v_next_reviewed_at := v_case.reviewed_at;
  v_next_reopened_at := v_case.reopened_at;
  v_next_assignee := v_case.assigned_reviewer_user_id;
  v_next_note := COALESCE(v_note, v_case.latest_note);
  v_new_category := COALESCE(v_new_category, v_case.reason_category);

  -- 4. Strict workflow state machine validation
  IF v_action = 'START_REVIEW' THEN
    IF v_case.review_status <> 'OPEN' THEN
      RAISE EXCEPTION 'INVALID_REVIEW_TRANSITION: Only OPEN cases can start review'
        USING ERRCODE = 'P0001';
    END IF;
    v_next_status := 'IN_REVIEW';
    v_next_assignee := v_actor_user_id;
    v_event_type := 'REVIEW_STARTED';

  ELSIF v_action = 'ADD_NOTE' THEN
    IF v_case.review_status NOT IN ('OPEN', 'IN_REVIEW') THEN
      RAISE EXCEPTION 'INVALID_REVIEW_TRANSITION: Cannot add a note to a REVIEWED case without reopening it first'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_note IS NULL OR length(v_note) < 3 THEN
      RAISE EXCEPTION 'REVIEW_NOTE_REQUIRED: A meaningful note of at least 3 characters is required'
        USING ERRCODE = '22023';
    END IF;
    v_event_type := 'NOTE_ADDED';

  ELSIF v_action = 'UPDATE_CATEGORY' THEN
    IF v_case.review_status NOT IN ('OPEN', 'IN_REVIEW') THEN
      RAISE EXCEPTION 'INVALID_REVIEW_TRANSITION: Cannot change reason category on a REVIEWED case without reopening it first'
        USING ERRCODE = 'P0001';
    END IF;
    IF p_reason_category IS NULL OR length(trim(p_reason_category)) = 0 THEN
      RAISE EXCEPTION 'INVALID_REASON_CATEGORY: Target reason category is required'
        USING ERRCODE = '22023';
    END IF;
    v_event_type := 'CATEGORY_UPDATED';

  ELSIF v_action = 'MARK_REVIEWED' THEN
    IF v_case.review_status NOT IN ('OPEN', 'IN_REVIEW') THEN
      RAISE EXCEPTION 'INVALID_REVIEW_TRANSITION: Only OPEN or IN_REVIEW cases can be marked REVIEWED'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_note IS NULL OR length(v_note) < 5 THEN
      RAISE EXCEPTION 'REVIEW_NOTE_REQUIRED: A meaningful review completion note of at least 5 characters is required'
        USING ERRCODE = '22023';
    END IF;
    v_next_status := 'REVIEWED';
    v_next_reviewed_by := v_actor_user_id;
    v_next_reviewed_at := v_now;
    v_event_type := 'MARKED_REVIEWED';

  ELSIF v_action = 'REOPEN' THEN
    IF v_case.review_status <> 'REVIEWED' THEN
      RAISE EXCEPTION 'INVALID_REVIEW_TRANSITION: Only REVIEWED cases can be reopened'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_note IS NULL OR length(v_note) < 5 THEN
      RAISE EXCEPTION 'REVIEW_NOTE_REQUIRED: A meaningful reopen reason of at least 5 characters is required'
        USING ERRCODE = '22023';
    END IF;
    v_next_status := 'OPEN';
    v_next_reopened_at := v_now;
    v_event_type := 'REOPENED';
  END IF;

  v_next_ver := v_case.row_version + 1;
  v_event_id := pg_catalog.gen_random_uuid();
  v_audit_id := pg_catalog.gen_random_uuid();

  -- 5. Atomically update workflow columns, append review event, and append immutable audit log
  UPDATE public.discrepancy_cases
     SET review_status = v_next_status,
         reason_category = v_new_category,
         latest_note = v_next_note,
         assigned_reviewer_user_id = v_next_assignee,
         reviewed_by_user_id = v_next_reviewed_by,
         reviewed_at = v_next_reviewed_at,
         reopened_at = v_next_reopened_at,
         row_version = v_next_ver,
         updated_at = v_now
   WHERE organization_id = p_organization_id
     AND id = v_case.id;

  INSERT INTO public.discrepancy_review_events (
    id,
    organization_id,
    discrepancy_case_id,
    reconciliation_run_id,
    actor_user_id,
    event_type,
    from_status,
    to_status,
    from_reason_category,
    to_reason_category,
    note,
    case_row_version,
    request_id,
    created_at
  ) VALUES (
    v_event_id,
    p_organization_id,
    v_case.id,
    v_case.reconciliation_run_id,
    v_actor_user_id,
    v_event_type,
    v_case.review_status,
    v_next_status,
    v_case.reason_category,
    v_new_category,
    v_note,
    v_next_ver,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    v_now
  );

  INSERT INTO public.audit_logs (
    id,
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    request_id,
    before_state,
    after_state
  ) VALUES (
    v_audit_id,
    p_organization_id,
    v_actor_user_id,
    'DISCREPANCY_CASE_REVIEW_UPDATED',
    'discrepancy_case',
    v_case.id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    pg_catalog.jsonb_build_object(
      'reviewStatus', v_case.review_status,
      'reasonCategory', v_case.reason_category,
      'latestNote', v_case.latest_note,
      'rowVersion', v_case.row_version
    ),
    pg_catalog.jsonb_build_object(
      'action', v_action,
      'eventType', v_event_type,
      'reviewStatus', v_next_status,
      'reasonCategory', v_new_category,
      'latestNote', v_next_note,
      'rowVersion', v_next_ver,
      'reviewEventId', v_event_id
    )
  );

  RETURN QUERY
  SELECT
    v_case.id,
    v_next_status,
    v_new_category,
    v_next_note,
    v_next_ver,
    v_next_reviewed_by,
    v_next_reviewed_at,
    v_next_reopened_at,
    v_now,
    v_event_id,
    v_audit_id;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_transition_discrepancy_case(
  text, uuid, uuid, integer, text, text, text, text
) FROM PUBLIC;
