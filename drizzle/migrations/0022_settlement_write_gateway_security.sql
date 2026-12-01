-- ClearCOD Synthetic Settlement Creation Write Gateway Migration (0022)
--
-- public.app_create_synthetic_settlement(...) is the ONLY write path for settlement batches/items.
-- It is SECURITY DEFINER (owned by clearcod_settlement_definer, NOLOGIN, NOSUPERUSER, NOBYPASSRLS
-- after scripts/db-provision-settlement-role.ts), SET search_path = pg_catalog, pg_temp, uses
-- fully qualified objects and zero dynamic SQL.
--
-- The caller supplies ONLY: auth user id (verified by the application session), organization id
-- (must equal the transaction-local tenant context), snapshot id, idempotency key and request id.
-- Every settlement item and every amount is derived here from immutable reconciliation rows.
--
-- Deadlock-free lock order (compatible with app_save_reconciliation_run):
--   (1) clearcod:settle-idemp:<org>:<key>            (exclusive)
--   (2) clearcod:org-team:<org>                      (SHARED, coordinates with role demotion)
--   (3) clearcod:recon-import:<org>:<importId>       (exclusive, same key as snapshot saving,
--                                                     so a snapshot cannot be superseded mid-create)
--   (4) clearcod:settle-events:<org>:<courierId>     (exclusive, serializes overlapping snapshots)
--   (5) public.couriers row                          (FOR SHARE)
--   (6) public.shipments rows (ORDER BY id)          (FOR SHARE)
--   (7) public.orders rows (ORDER BY id)             (FOR SHARE)

CREATE OR REPLACE FUNCTION public.app_create_synthetic_settlement(
  p_auth_user_id text,
  p_organization_id uuid,
  p_snapshot_id uuid,
  p_idempotency_key text,
  p_request_id text
)
RETURNS TABLE (
  r_settlement_batch_id uuid,
  r_item_count integer,
  r_expected_poisha bigint,
  r_reported_poisha bigint,
  r_variance_poisha bigint,
  r_audit_log_id uuid,
  r_created_at timestamptz,
  r_idempotent_replay boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c_bigint_max CONSTANT numeric := 9223372036854775807;
  c_bigint_min CONSTANT numeric := -9223372036854775808;
  v_ctx_org_id uuid;
  v_idemp_key text;
  v_payload_hash text;
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_status text;
  v_existing record;
  v_run record;
  v_imp record;
  v_courier record;
  v_agg record;
  v_import_row_count integer;
  v_bad_rows integer;
  v_shipment_ids uuid[];
  v_order_ids uuid[];
  v_locked integer;
  v_stale integer;
  v_dup_events integer;
  v_sum_expected numeric;
  v_sum_reported numeric;
  v_sum_variance numeric;
  v_batch_id uuid;
  v_audit_id uuid;
  v_now timestamptz;
  v_inserted integer;
BEGIN
  -- 1. Required parameters and trusted tenant context
  IF p_auth_user_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_snapshot_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Actor, organization and snapshot identifiers are required'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  v_idemp_key := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  IF pg_catalog.length(v_idemp_key) < 8 OR pg_catalog.length(v_idemp_key) > 128
     OR v_idemp_key !~ '^[A-Za-z0-9._:-]+$' THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: Idempotency key must be 8-128 safe characters'
      USING ERRCODE = '22023';
  END IF;

  -- The payload fingerprint is computed here, never accepted from the client.
  v_payload_hash := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        'clearcod:settlement-create:v1|' || p_organization_id::text || '|' || p_snapshot_id::text,
        'UTF8'
      )
    ),
    'hex'
  );

  -- 2. Locks (1) idempotency, (2) shared org-team
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:settle-idemp:' || p_organization_id::text || ':' || v_idemp_key)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  -- 3. Live authorization re-verification inside the locked transaction
  SELECT u.email_verified
    INTO v_email_verified
    FROM auth."user" AS u
   WHERE u.id = p_auth_user_id;

  IF v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'SETTLEMENT_WRITE_FORBIDDEN: Authenticated user email is not verified'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id;

  IF v_actor_user_id IS NULL OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'SETTLEMENT_WRITE_FORBIDDEN: Active domain identity is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'SETTLEMENT_WRITE_FORBIDDEN: Organization is inactive or unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status
    INTO v_actor_role, v_actor_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id;

  IF v_actor_status IS DISTINCT FROM 'ACTIVE'
     OR v_actor_role IS NULL
     OR v_actor_role NOT IN ('OWNER', 'ADMIN', 'FINANCE') THEN
    RAISE EXCEPTION 'SETTLEMENT_WRITE_FORBIDDEN: Active OWNER, ADMIN, or FINANCE membership is required to create settlements'
      USING ERRCODE = '42501';
  END IF;

  -- 4. Durable actor-bound idempotency (evaluated AFTER live authorization)
  SELECT b.id,
         b.item_count,
         b.expected_settlement_poisha,
         b.courier_reported_settlement_poisha,
         b.signed_variance_poisha,
         b.created_at,
         b.idempotency_actor_user_id,
         b.idempotency_payload_hash,
         b.idempotency_response
    INTO v_existing
    FROM public.settlement_batches AS b
   WHERE b.organization_id = p_organization_id
     AND b.idempotency_key = v_idemp_key;

  IF FOUND THEN
    IF v_existing.idempotency_actor_user_id = v_actor_user_id
       AND v_existing.idempotency_payload_hash = v_payload_hash THEN
      RETURN QUERY
      SELECT v_existing.id,
             v_existing.item_count,
             v_existing.expected_settlement_poisha,
             v_existing.courier_reported_settlement_poisha,
             v_existing.signed_variance_poisha,
             (v_existing.idempotency_response->>'auditLogId')::uuid,
             v_existing.created_at,
             true;
      RETURN;
    END IF;

    RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: This idempotency key was already used for a different settlement request or user'
      USING ERRCODE = 'P0001';
  END IF;

  -- 5. Resolve the snapshot (tenant-scoped) and take the shared reconciliation-import lock
  SELECT rr.import_record_id
    INTO v_imp
    FROM public.reconciliation_runs AS rr
   WHERE rr.organization_id = p_organization_id
     AND rr.id = p_snapshot_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SNAPSHOT_NOT_FOUND: Reconciliation snapshot was not found in this workspace'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:recon-import:' || p_organization_id::text || ':' || v_imp.import_record_id::text)
  );

  -- Re-read the snapshot AFTER the lock: supersession happens only under this same lock.
  SELECT rr.id,
         rr.import_record_id,
         rr.courier_id,
         rr.run_number,
         rr.status,
         rr.is_synthetic_test,
         rr.eligible_for_real_settlement,
         rr.adapter_id,
         rr.rule_provider_id,
         rr.courier_row_version,
         rr.currency_code,
         rr.total_source_rows,
         rr.unique_business_event_rows,
         rr.duplicate_skipped_count,
         rr.is_complete
    INTO v_run
    FROM public.reconciliation_runs AS rr
   WHERE rr.organization_id = p_organization_id
     AND rr.id = p_snapshot_id;

  IF v_run.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'SNAPSHOT_SUPERSEDED: Superseded reconciliation snapshots cannot be settled'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_run.is_synthetic_test IS NOT TRUE OR v_run.eligible_for_real_settlement IS TRUE
     OR v_run.adapter_id <> 'SYNTHETIC_TEST_V1'
     OR v_run.rule_provider_id <> 'SYNTHETIC_FEE_RULES_V1' THEN
    RAISE EXCEPTION 'SYNTHETIC_SNAPSHOT_REQUIRED: Only synthetic test snapshots can create synthetic test settlements'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_run.currency_code <> 'BDT' THEN
    RAISE EXCEPTION 'SNAPSHOT_CURRENCY_UNSUPPORTED: Only BDT snapshots are supported'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_run.is_complete IS NOT TRUE OR v_run.duplicate_skipped_count <> 0
     OR v_run.unique_business_event_rows <> v_run.total_source_rows THEN
    RAISE EXCEPTION 'SNAPSHOT_INCOMPLETE: Only complete snapshots without duplicate or unreconciled rows can be settled'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_run.total_source_rows < 1 OR v_run.total_source_rows > 5000 THEN
    RAISE EXCEPTION 'SNAPSHOT_INCOMPLETE: Snapshot row count is outside the supported range'
      USING ERRCODE = 'P0001';
  END IF;

  -- 6. Import record freshness
  SELECT ir.status, ir.courier_id
    INTO v_imp
    FROM public.import_records AS ir
   WHERE ir.organization_id = p_organization_id
     AND ir.id = v_run.import_record_id;

  IF NOT FOUND OR v_imp.status <> 'PROCESSED' OR v_imp.courier_id IS DISTINCT FROM v_run.courier_id THEN
    RAISE EXCEPTION 'SNAPSHOT_STALE: Source import is no longer a processed import for the snapshot courier'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer
    INTO v_import_row_count
    FROM public.import_source_rows AS isr
   WHERE isr.organization_id = p_organization_id
     AND isr.import_record_id = v_run.import_record_id;

  IF v_import_row_count <> v_run.total_source_rows THEN
    RAISE EXCEPTION 'SNAPSHOT_STALE: Source row count no longer matches the snapshot'
      USING ERRCODE = 'P0001';
  END IF;

  -- 7. Immutable snapshot rows: completeness, grouping and arithmetic integrity
  SELECT count(*)::integer AS row_count,
         count(DISTINCT rrr.business_event_key)::integer AS distinct_events,
         count(DISTINCT rrr.matched_shipment_id)::integer AS distinct_shipments,
         count(DISTINCT rrr.statement_ref)::integer AS distinct_statements,
         count(DISTINCT rrr.settlement_date)::integer AS distinct_settlement_dates,
         min(rrr.statement_ref) AS statement_ref,
         min(rrr.settlement_date) AS settlement_date,
         min(rrr.status_date) AS period_start,
         max(rrr.status_date) AS period_end
    INTO v_agg
    FROM public.reconciliation_result_rows AS rrr
   WHERE rrr.organization_id = p_organization_id
     AND rrr.reconciliation_run_id = p_snapshot_id;

  IF v_agg.row_count IS DISTINCT FROM v_run.total_source_rows
     OR v_agg.distinct_events <> v_agg.row_count
     OR v_agg.distinct_shipments <> v_agg.row_count THEN
    RAISE EXCEPTION 'SNAPSHOT_INCOMPLETE: Snapshot rows are missing or contain duplicate business events or shipments'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_agg.distinct_statements <> 1 OR v_agg.distinct_settlement_dates <> 1 THEN
    RAISE EXCEPTION 'UNSUPPORTED_STATEMENT_GROUPING: A synthetic settlement requires exactly one statement reference and one settlement date'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer
    INTO v_bad_rows
    FROM public.reconciliation_result_rows AS rrr
   WHERE rrr.organization_id = p_organization_id
     AND rrr.reconciliation_run_id = p_snapshot_id
     AND NOT (
       rrr.classification IN ('MATCHED_AMOUNT', 'POSITIVE_VARIANCE', 'NEGATIVE_VARIANCE')
       AND rrr.matched_shipment_id IS NOT NULL
       AND rrr.is_synthetic_test = true
       AND rrr.currency_code = 'BDT'
       AND rrr.expected_cod_poisha IS NOT NULL
       AND rrr.expected_delivery_fee_poisha IS NOT NULL
       AND rrr.expected_return_fee_poisha IS NOT NULL
       AND rrr.expected_net_poisha IS NOT NULL
       AND rrr.courier_reported_net_settlement_poisha IS NOT NULL
       AND rrr.signed_variance_poisha IS NOT NULL
     );

  IF v_bad_rows > 0 THEN
    RAISE EXCEPTION 'SNAPSHOT_INCOMPLETE: % snapshot row(s) are unreconciled, unmatched or lack exact amounts', v_bad_rows
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer
    INTO v_bad_rows
    FROM public.reconciliation_result_rows AS rrr
   WHERE rrr.organization_id = p_organization_id
     AND rrr.reconciliation_run_id = p_snapshot_id
     AND (
       rrr.expected_net_poisha::numeric
         <> rrr.expected_cod_poisha::numeric
            - rrr.expected_delivery_fee_poisha::numeric
            - rrr.expected_return_fee_poisha::numeric
            - COALESCE(rrr.expected_other_fee_poisha, 0)::numeric
            + COALESCE(rrr.authorized_adjustment_poisha, 0)::numeric
       OR rrr.signed_variance_poisha::numeric
         <> rrr.expected_net_poisha::numeric - rrr.courier_reported_net_settlement_poisha::numeric
     );

  IF v_bad_rows > 0 THEN
    RAISE EXCEPTION 'SNAPSHOT_INTEGRITY_VIOLATION: % snapshot row(s) fail exact BIGINT arithmetic verification', v_bad_rows
      USING ERRCODE = 'P0001';
  END IF;

  -- 8. Lock (4) per-courier event serialization, then check duplicates / statement collisions
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:settle-events:' || p_organization_id::text || ':' || v_run.courier_id::text)
  );

  IF EXISTS (
    SELECT 1
      FROM public.settlement_batches AS b
     WHERE b.organization_id = p_organization_id
       AND b.source_reconciliation_run_id = p_snapshot_id
  ) THEN
    RAISE EXCEPTION 'SETTLEMENT_ALREADY_EXISTS_FOR_SNAPSHOT: A settlement batch already exists for this snapshot'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer
    INTO v_dup_events
    FROM public.reconciliation_result_rows AS rrr
    JOIN public.settlement_items AS si
      ON si.organization_id = rrr.organization_id
     AND si.courier_id = v_run.courier_id
     AND si.business_event_key = rrr.business_event_key
   WHERE rrr.organization_id = p_organization_id
     AND rrr.reconciliation_run_id = p_snapshot_id;

  IF v_dup_events > 0 THEN
    RAISE EXCEPTION 'DUPLICATE_SOURCE_EVENT: % business event(s) in this snapshot were already settled in another batch', v_dup_events
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.settlement_batches AS b
     WHERE b.organization_id = p_organization_id
       AND b.courier_id = v_run.courier_id
       AND b.external_batch_ref = v_agg.statement_ref
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_STATEMENT_REFERENCE: A settlement batch with this courier statement reference already exists'
      USING ERRCODE = 'P0001';
  END IF;

  -- 9. Freshness locks: (5) courier, (6) shipments, (7) orders
  SELECT c.row_version
    INTO v_courier
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = v_run.courier_id
     FOR SHARE;

  IF NOT FOUND OR v_courier.row_version IS DISTINCT FROM v_run.courier_row_version THEN
    RAISE EXCEPTION 'SNAPSHOT_STALE: Courier profile changed since the snapshot was saved'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT rrr.matched_shipment_id ORDER BY rrr.matched_shipment_id),
         pg_catalog.array_agg(DISTINCT rrr.merchant_order_id ORDER BY rrr.merchant_order_id)
           FILTER (WHERE rrr.merchant_order_id IS NOT NULL)
    INTO v_shipment_ids, v_order_ids
    FROM public.reconciliation_result_rows AS rrr
   WHERE rrr.organization_id = p_organization_id
     AND rrr.reconciliation_run_id = p_snapshot_id;

  SELECT count(*)::integer
    INTO v_locked
    FROM (
      SELECT s.id
        FROM public.shipments AS s
       WHERE s.organization_id = p_organization_id
         AND s.id = ANY(v_shipment_ids)
       ORDER BY s.id
         FOR SHARE
    ) AS locked_s;

  IF v_locked <> pg_catalog.array_length(v_shipment_ids, 1) THEN
    RAISE EXCEPTION 'SNAPSHOT_STALE: One or more matched shipments are no longer available'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer
    INTO v_stale
    FROM public.reconciliation_result_rows AS rrr
    JOIN public.shipments AS s
      ON s.organization_id = rrr.organization_id
     AND s.id = rrr.matched_shipment_id
   WHERE rrr.organization_id = p_organization_id
     AND rrr.reconciliation_run_id = p_snapshot_id
     AND (
       s.row_version IS DISTINCT FROM rrr.matched_shipment_row_version
       OR s.status IS DISTINCT FROM rrr.merchant_shipment_status
       OR s.route_zone IS DISTINCT FROM rrr.merchant_route_zone
       OR s.data_source IS DISTINCT FROM rrr.merchant_data_source
     );

  IF v_stale > 0 THEN
    RAISE EXCEPTION 'SNAPSHOT_STALE: % matched shipment(s) changed since the snapshot was saved', v_stale
      USING ERRCODE = 'P0001';
  END IF;

  IF v_order_ids IS NOT NULL AND pg_catalog.array_length(v_order_ids, 1) > 0 THEN
    SELECT count(*)::integer
      INTO v_locked
      FROM (
        SELECT o.id
          FROM public.orders AS o
         WHERE o.organization_id = p_organization_id
           AND o.id = ANY(v_order_ids)
         ORDER BY o.id
           FOR SHARE
      ) AS locked_o;

    IF v_locked <> pg_catalog.array_length(v_order_ids, 1) THEN
      RAISE EXCEPTION 'SNAPSHOT_STALE: One or more matched orders are no longer available'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT count(*)::integer
      INTO v_stale
      FROM public.reconciliation_result_rows AS rrr
      JOIN public.orders AS o
        ON o.organization_id = rrr.organization_id
       AND o.id = rrr.merchant_order_id
     WHERE rrr.organization_id = p_organization_id
       AND rrr.reconciliation_run_id = p_snapshot_id
       AND o.row_version IS DISTINCT FROM rrr.merchant_order_row_version;

    IF v_stale > 0 THEN
      RAISE EXCEPTION 'SNAPSHOT_STALE: % matched order(s) changed since the snapshot was saved', v_stale
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 10. Exact BIGINT totals computed in NUMERIC and range-checked before casting
  SELECT sum(rrr.expected_net_poisha::numeric),
         sum(rrr.courier_reported_net_settlement_poisha::numeric)
    INTO v_sum_expected, v_sum_reported
    FROM public.reconciliation_result_rows AS rrr
   WHERE rrr.organization_id = p_organization_id
     AND rrr.reconciliation_run_id = p_snapshot_id;

  v_sum_variance := v_sum_expected - v_sum_reported;

  IF v_sum_expected > c_bigint_max OR v_sum_expected < c_bigint_min
     OR v_sum_reported > c_bigint_max OR v_sum_reported < c_bigint_min
     OR v_sum_variance > c_bigint_max OR v_sum_variance < c_bigint_min THEN
    RAISE EXCEPTION 'SETTLEMENT_AMOUNT_OVERFLOW: Settlement totals exceed the 64-bit BIGINT range'
      USING ERRCODE = '22003';
  END IF;

  v_now := pg_catalog.now();
  v_batch_id := pg_catalog.gen_random_uuid();
  v_audit_id := pg_catalog.gen_random_uuid();

  -- 11. Atomic batch + items + audit
  INSERT INTO public.settlement_batches (
    id,
    organization_id,
    courier_id,
    import_record_id,
    external_batch_ref,
    period_start,
    period_end,
    statement_date,
    currency_code,
    courier_reported_settlement_poisha,
    status,
    notes,
    provenance_class,
    eligible_for_real_settlement,
    source_reconciliation_run_id,
    created_by_user_id,
    item_count,
    expected_settlement_poisha,
    signed_variance_poisha,
    idempotency_key,
    idempotency_actor_user_id,
    idempotency_payload_hash,
    idempotency_response,
    created_at,
    updated_at
  ) VALUES (
    v_batch_id,
    p_organization_id,
    v_run.courier_id,
    v_run.import_record_id,
    v_agg.statement_ref,
    v_agg.period_start,
    v_agg.period_end,
    v_agg.settlement_date,
    'BDT',
    v_sum_reported::bigint,
    'OPEN',
    'SYNTHETIC TEST SETTLEMENT - derived from an immutable reconciliation snapshot. Not a real financial record or confirmed payment.',
    'SYNTHETIC_TEST',
    false,
    p_snapshot_id,
    v_actor_user_id,
    v_agg.row_count,
    v_sum_expected::bigint,
    v_sum_variance::bigint,
    v_idemp_key,
    v_actor_user_id,
    v_payload_hash,
    pg_catalog.jsonb_build_object(
      'settlementBatchId', v_batch_id,
      'auditLogId', v_audit_id
    ),
    v_now,
    v_now
  );

  INSERT INTO public.settlement_items (
    id,
    organization_id,
    settlement_batch_id,
    shipment_id,
    expected_cod_poisha,
    expected_delivery_charge_poisha,
    expected_return_charge_poisha,
    expected_other_charge_poisha,
    expected_adjustment_poisha,
    courier_reported_net_poisha,
    provenance_class,
    courier_id,
    business_event_key,
    reconciliation_result_row_id,
    import_source_row_id,
    expected_net_poisha,
    signed_variance_poisha,
    created_at
  )
  SELECT pg_catalog.gen_random_uuid(),
         p_organization_id,
         v_batch_id,
         rrr.matched_shipment_id,
         rrr.expected_cod_poisha,
         rrr.expected_delivery_fee_poisha,
         rrr.expected_return_fee_poisha,
         COALESCE(rrr.expected_other_fee_poisha, 0),
         COALESCE(rrr.authorized_adjustment_poisha, 0),
         rrr.courier_reported_net_settlement_poisha,
         'SYNTHETIC_TEST',
         v_run.courier_id,
         rrr.business_event_key,
         rrr.id,
         rrr.import_source_row_id,
         rrr.expected_net_poisha,
         rrr.signed_variance_poisha,
         v_now
    FROM public.reconciliation_result_rows AS rrr
   WHERE rrr.organization_id = p_organization_id
     AND rrr.reconciliation_run_id = p_snapshot_id
   ORDER BY rrr.source_row_number;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted <> v_agg.row_count THEN
    RAISE EXCEPTION 'SETTLEMENT_ITEM_COUNT_MISMATCH: Inserted % items but the snapshot has % rows', v_inserted, v_agg.row_count
      USING ERRCODE = 'P0001';
  END IF;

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
    'SETTLEMENT_SYNTHETIC_CREATED',
    'settlement_batch',
    v_batch_id,
    NULLIF(pg_catalog.btrim(COALESCE(p_request_id, '')), ''),
    NULL,
    pg_catalog.jsonb_build_object(
      'provenanceClass', 'SYNTHETIC_TEST',
      'snapshotId', p_snapshot_id,
      'runNumber', v_run.run_number,
      'importRecordId', v_run.import_record_id,
      'courierId', v_run.courier_id,
      'statementRef', v_agg.statement_ref,
      'itemCount', v_agg.row_count,
      'expectedSettlementPoisha', v_sum_expected::text,
      'courierReportedSettlementPoisha', v_sum_reported::text,
      'signedVariancePoisha', v_sum_variance::text
    )
  );

  RETURN QUERY
  SELECT v_batch_id,
         v_agg.row_count,
         v_sum_expected::bigint,
         v_sum_reported::bigint,
         v_sum_variance::bigint,
         v_audit_id,
         v_now,
         false;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_create_synthetic_settlement(text, uuid, uuid, text, text) FROM PUBLIC;
