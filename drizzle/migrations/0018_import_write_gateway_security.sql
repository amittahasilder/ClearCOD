-- ClearCOD Reviewed Atomic CSV Import Write Gateway & Immutability Migration (0018)
--
-- Security, Immutability & Concurrency Protections:
--   1. No permanent deletion of import_records (`import_records_no_delete_trg`) or
--      import_source_rows (`import_source_rows_no_delete_trg`).
--   2. Strict immutability of committed import_records (`import_records_immutability_trg`)
--      and append-only immutability of import_source_rows (`import_source_rows_no_update_trg`).
--   3. Narrowly scoped SECURITY DEFINER gateway function `public.app_commit_csv_import(...)`
--      owned by `clearcod_import_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`,
--      fixed `search_path = pg_catalog, pg_temp`, zero dynamic SQL):
--        - Enforces active tenant context `app.current_org_id = p_organization_id`
--        - Re-verifies verified email, active domain user, active org, and active OWNER/ADMIN/FINANCE membership
--        - Enforces durable actor-bound idempotency (`idempotency_key` + `idempotency_actor_user_id` + `idempotency_payload_hash`)
--        - Enforces exact-file SHA-256 duplicate prevention
--        - Verifies courier freshness (`row_version`, `is_active`, `merchant_account_ref`) under `FOR SHARE` lock
--        - Verifies every matched shipment's freshness (`row_version`, `status`, exact consignment) under ID-ordered `FOR SHARE` locks
--        - Fails closed if any matched shipment already has a legacy `settlement_items` row
--        - Enforces cross-file business-event uniqueness and distinguishes duplicate vs conflicting source data
--        - Atomically inserts `import_records`, all `import_source_rows`, and `CSV_IMPORT_COMMITTED` in `audit_logs`
--        - NEVER modifies `orders`, `shipments`, `couriers`, `settlement_batches`, `settlement_items`, `receipts`, or `receipt_allocations`
--   4. Deterministic Deadlock-Free Lock Order:
--        1) `clearcod:import-idemp:<org>:<key>` (exclusive advisory lock)
--        2) `clearcod:org-team:<org>` (SHARED advisory lock — serializes with exclusive team role edits)
--        3) `clearcod:import-courier:<org>:<courier>` (exclusive advisory lock — serializes overlapping imports)
--        4) `public.couriers` row (`FOR SHARE`)
--        5) `public.shipments` rows (`ORDER BY id FOR SHARE`)

-- ---------------------------------------------------------------------------
-- 1. Block permanent deletion of import_records and import_source_rows
-- ---------------------------------------------------------------------------
CREATE TRIGGER import_records_no_delete_trg
  BEFORE DELETE ON public.import_records
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

CREATE TRIGGER import_source_rows_no_delete_trg
  BEFORE DELETE ON public.import_source_rows
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Protect committed import_records and all import_source_rows from mutation
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_import_record_immutability()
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

  IF OLD.status = 'PROCESSED' THEN
    RAISE EXCEPTION 'IMPORT_RECORD_COMMITTED_IMMUTABLE: Committed import records cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.uploaded_by_user_id IS DISTINCT FROM OLD.uploaded_by_user_id
     OR NEW.courier_id IS DISTINCT FROM OLD.courier_id
     OR NEW.import_type IS DISTINCT FROM OLD.import_type
     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename
     OR NEW.file_sha256 IS DISTINCT FROM OLD.file_sha256
     OR NEW.adapter_id IS DISTINCT FROM OLD.adapter_id
     OR NEW.adapter_version IS DISTINCT FROM OLD.adapter_version
     OR NEW.preview_fingerprint IS DISTINCT FROM OLD.preview_fingerprint
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_actor_user_id IS DISTINCT FROM OLD.idempotency_actor_user_id
     OR NEW.idempotency_payload_hash IS DISTINCT FROM OLD.idempotency_payload_hash
     OR NEW.idempotency_response IS DISTINCT FROM OLD.idempotency_response THEN
    RAISE EXCEPTION 'IMPORT_RECORD_PROVENANCE_IMMUTABLE: Import provenance and idempotency metadata cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_import_record_immutability() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER import_records_immutability_trg
  BEFORE UPDATE ON public.import_records
  FOR EACH ROW EXECUTE FUNCTION public.enforce_import_record_immutability();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.prevent_import_source_row_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMPORT_SOURCE_ROW_IMMUTABLE: Committed CSV source evidence rows are append-only and cannot be modified'
    USING ERRCODE = 'P0001';
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.prevent_import_source_row_mutation() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER import_source_rows_no_update_trg
  BEFORE UPDATE ON public.import_source_rows
  FOR EACH ROW EXECUTE FUNCTION public.prevent_import_source_row_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Narrowly Scoped Atomic Import Commit Gateway
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_commit_csv_import(
  p_auth_user_id text,
  p_organization_id uuid,
  p_courier_id uuid,
  p_expected_courier_row_version integer,
  p_expected_courier_is_active boolean,
  p_expected_courier_merchant_ref text,
  p_adapter_id text,
  p_adapter_version text,
  p_original_filename text,
  p_file_sha256 text,
  p_byte_size integer,
  p_preview_fingerprint text,
  p_idempotency_key text,
  p_idempotency_payload_hash text,
  p_request_id text,
  p_rows jsonb
)
RETURNS TABLE (
  import_record_id uuid,
  audit_log_id uuid,
  row_count integer,
  file_sha256 text,
  preview_fingerprint text,
  total_reported_gross_cod_poisha text,
  total_reported_net_settlement_poisha text,
  processed_at timestamptz,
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
  v_filename text;
  v_adapter_id text;
  v_adapter_version text;
  v_file_sha text;
  v_preview_fp text;
  v_payload_hash text;
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_status text;
  v_existing_idemp record;
  v_existing_file_id uuid;
  v_courier record;
  v_row_count integer;
  v_distinct_shipments integer;
  v_distinct_events integer;
  v_distinct_rownums integer;
  v_shipment_ids uuid[];
  v_event_keys text[];
  v_locked_shipment_count integer;
  v_stale_shipment_count integer;
  v_legacy_settled_count integer;
  v_conflict_source_count integer;
  v_dup_source_count integer;
  v_import_id uuid;
  v_audit_id uuid;
  v_now timestamptz;
  v_total_gross text;
  v_total_net text;
  v_receipt jsonb;
BEGIN
  -- 1. Validate required parameters and active tenant context
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_courier_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Actor, organization, and courier identifiers are required'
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

  v_file_sha := lower(trim(COALESCE(p_file_sha256, '')));
  IF v_file_sha !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Valid 64-hex file SHA-256 is required'
      USING ERRCODE = '22023';
  END IF;

  v_preview_fp := lower(trim(COALESCE(p_preview_fingerprint, '')));
  IF v_preview_fp !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Valid 64-hex preview fingerprint is required'
      USING ERRCODE = '22023';
  END IF;

  v_adapter_id := upper(trim(COALESCE(p_adapter_id, '')));
  v_adapter_version := trim(COALESCE(p_adapter_version, ''));
  v_filename := trim(COALESCE(p_original_filename, ''));
  IF length(v_adapter_id) < 1 OR length(v_adapter_id) > 64
     OR length(v_adapter_version) < 1 OR length(v_adapter_version) > 32
     OR length(v_filename) < 1 OR length(v_filename) > 120
     OR p_byte_size IS NULL OR p_byte_size < 1 OR p_byte_size > 5242880
     OR p_expected_courier_row_version IS NULL OR p_expected_courier_row_version < 1 THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Import metadata parameters failed validation'
      USING ERRCODE = '22023';
  END IF;

  IF p_rows IS NULL OR pg_catalog.jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Normalized source rows array is required'
      USING ERRCODE = '22023';
  END IF;

  v_row_count := pg_catalog.jsonb_array_length(p_rows);
  IF v_row_count < 1 OR v_row_count > 5000 THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Import row count must be between 1 and 5000'
      USING ERRCODE = '22023';
  END IF;

  -- 2. Deterministic Lock Order:
  --    (1) idempotency key lock -> (2) shared org-team lock -> (3) courier import lock
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:import-idemp:' || p_organization_id::text || ':' || v_idemp_key)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  -- 3. Re-verify live caller authorization inside the locked transaction
  SELECT u.email_verified
    INTO v_email_verified
    FROM auth."user" AS u
   WHERE u.id = p_auth_user_id;

  IF v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'IMPORT_COMMIT_FORBIDDEN: Authenticated user email is not verified'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id;

  IF v_actor_user_id IS NULL OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'IMPORT_COMMIT_FORBIDDEN: Active domain identity is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'IMPORT_COMMIT_FORBIDDEN: Organization is inactive or unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status
    INTO v_actor_role, v_actor_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id;

  IF v_actor_status IS DISTINCT FROM 'ACTIVE'
     OR v_actor_role NOT IN ('OWNER', 'ADMIN', 'FINANCE') THEN
    RAISE EXCEPTION 'IMPORT_COMMIT_FORBIDDEN: Active OWNER, ADMIN, or FINANCE membership is required to commit CSV imports'
      USING ERRCODE = '42501';
  END IF;

  -- 4. Durable actor-bound idempotency check (runs AFTER live authorization!)
  SELECT ir.id,
         ir.idempotency_actor_user_id,
         ir.idempotency_payload_hash,
         ir.idempotency_response,
         ir.row_count,
         ir.file_sha256,
         ir.preview_fingerprint,
         ir.processed_at
    INTO v_existing_idemp
    FROM public.import_records AS ir
   WHERE ir.organization_id = p_organization_id
     AND ir.import_type = 'SETTLEMENT_STATEMENT'
     AND ir.idempotency_key = v_idemp_key;

  IF FOUND THEN
    IF v_existing_idemp.idempotency_actor_user_id = v_actor_user_id
       AND v_existing_idemp.idempotency_payload_hash = v_payload_hash
       AND v_existing_idemp.idempotency_response IS NOT NULL THEN
      RETURN QUERY
      SELECT
        v_existing_idemp.id,
        (v_existing_idemp.idempotency_response->>'auditLogId')::uuid,
        v_existing_idemp.row_count,
        v_existing_idemp.file_sha256::text,
        COALESCE(v_existing_idemp.preview_fingerprint::text, ''),
        COALESCE(v_existing_idemp.idempotency_response->>'totalReportedGrossCodPoisha', '0'),
        COALESCE(v_existing_idemp.idempotency_response->>'totalReportedNetSettlementPoisha', '0'),
        v_existing_idemp.processed_at,
        true;
      RETURN;
    END IF;

    RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: This idempotency key was already used for a different import payload or actor'
      USING ERRCODE = 'P0001';
  END IF;

  -- 5. Acquire per-(organization, courier) exclusive import advisory lock
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:import-courier:' || p_organization_id::text || ':' || p_courier_id::text)
  );

  -- 6. Check exact-file SHA-256 duplicate
  SELECT ir.id
    INTO v_existing_file_id
    FROM public.import_records AS ir
   WHERE ir.organization_id = p_organization_id
     AND ir.import_type = 'SETTLEMENT_STATEMENT'
     AND ir.status IN ('PENDING', 'PROCESSED')
     AND ir.file_sha256 = v_file_sha
   LIMIT 1;

  IF v_existing_file_id IS NOT NULL THEN
    RAISE EXCEPTION 'DUPLICATE_FILE_SHA256: An identical CSV file has already been imported in this workspace'
      USING ERRCODE = 'P0001';
  END IF;

  -- 7. Lock courier row (FOR SHARE) and verify preview freshness
  SELECT c.id, c.row_version, c.is_active, c.merchant_account_ref
    INTO v_courier
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = p_courier_id
     FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_NOT_FOUND: Selected courier profile does not exist in this workspace'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_courier.row_version IS DISTINCT FROM p_expected_courier_row_version
     OR v_courier.is_active IS DISTINCT FROM p_expected_courier_is_active
     OR v_courier.merchant_account_ref IS DISTINCT FROM p_expected_courier_merchant_ref THEN
    RAISE EXCEPTION 'STALE_PREVIEW_COURIER_STATE: Courier profile changed since preview was generated; generate a fresh preview'
      USING ERRCODE = 'P0001';
  END IF;

  -- 8. Validate in-payload uniqueness of row numbers, shipment IDs, and business event keys
  SELECT
    count(DISTINCT (r->>'matchedShipmentId')::uuid)::integer,
    count(DISTINCT lower(r->>'businessEventKey'))::integer,
    count(DISTINCT (r->>'sourceRowNumber')::integer)::integer,
    array_agg(DISTINCT (r->>'matchedShipmentId')::uuid ORDER BY (r->>'matchedShipmentId')::uuid),
    array_agg(DISTINCT lower(r->>'businessEventKey') ORDER BY lower(r->>'businessEventKey')),
    COALESCE(sum((r->>'grossCodPoisha')::bigint), 0)::text,
    COALESCE(sum((r->>'netSettlementPoisha')::bigint), 0)::text
    INTO
      v_distinct_shipments,
      v_distinct_events,
      v_distinct_rownums,
      v_shipment_ids,
      v_event_keys,
      v_total_gross,
      v_total_net
    FROM pg_catalog.jsonb_array_elements(p_rows) AS r;

  IF v_distinct_shipments <> v_row_count
     OR v_distinct_events <> v_row_count
     OR v_distinct_rownums <> v_row_count THEN
    RAISE EXCEPTION 'DUPLICATE_IN_FILE: Duplicate consignment, row number, or business event detected in import payload'
      USING ERRCODE = 'P0001';
  END IF;

  -- 9. Lock all matched shipments in deterministic ID order (FOR SHARE) and verify freshness
  SELECT count(*)::integer
    INTO v_locked_shipment_count
    FROM (
      SELECT s.id
        FROM public.shipments AS s
       WHERE s.organization_id = p_organization_id
         AND s.courier_id = p_courier_id
         AND s.id = ANY(v_shipment_ids)
       ORDER BY s.id
         FOR SHARE
    ) AS locked_s;

  IF v_locked_shipment_count <> v_row_count THEN
    RAISE EXCEPTION 'STALE_PREVIEW_SHIPMENT_STATE: One or more matched shipments are no longer available for this courier'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer
    INTO v_stale_shipment_count
    FROM pg_catalog.jsonb_array_elements(p_rows) AS r
    JOIN public.shipments AS s
      ON s.organization_id = p_organization_id
     AND s.courier_id = p_courier_id
     AND s.id = (r->>'matchedShipmentId')::uuid
   WHERE s.row_version IS DISTINCT FROM (r->>'expectedShipmentRowVersion')::integer
      OR s.status IS DISTINCT FROM (r->>'expectedShipmentStatus')
      OR lower(trim(s.consignment_id)) IS DISTINCT FROM lower(trim(r->>'consignmentRef'));

  IF v_stale_shipment_count > 0 THEN
    RAISE EXCEPTION 'STALE_PREVIEW_SHIPMENT_STATE: One or more matched shipments changed since preview was generated; generate a fresh preview'
      USING ERRCODE = 'P0001';
  END IF;

  -- 10. Fail closed if any matched shipment already has a legacy settlement_items row
  SELECT count(*)::integer
    INTO v_legacy_settled_count
    FROM public.settlement_items AS si
    JOIN public.settlement_batches AS sb
      ON sb.organization_id = si.organization_id
     AND sb.id = si.settlement_batch_id
   WHERE si.organization_id = p_organization_id
     AND sb.courier_id = p_courier_id
     AND si.shipment_id = ANY(v_shipment_ids);

  IF v_legacy_settled_count > 0 THEN
    RAISE EXCEPTION 'LEGACY_SETTLEMENT_EVENT_CONFLICT: One or more matched shipments already have legacy settlement items without a business event key'
      USING ERRCODE = 'P0001';
  END IF;

  -- 11. Check existing committed import_source_rows (conflicting vs identical duplicate)
  SELECT count(*)::integer
    INTO v_conflict_source_count
    FROM pg_catalog.jsonb_array_elements(p_rows) AS r
    JOIN public.import_source_rows AS isr
      ON isr.organization_id = p_organization_id
     AND isr.courier_id = p_courier_id
     AND (
       isr.business_event_key = lower(r->>'businessEventKey')
       OR isr.matched_shipment_id = (r->>'matchedShipmentId')::uuid
     )
   WHERE isr.normalized_payload_hash IS DISTINCT FROM lower(r->>'normalizedPayloadHash');

  IF v_conflict_source_count > 0 THEN
    RAISE EXCEPTION 'CONFLICTING_SOURCE_DATA: One or more events conflict with previously imported courier source records with different financial values'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer
    INTO v_dup_source_count
    FROM pg_catalog.jsonb_array_elements(p_rows) AS r
    JOIN public.import_source_rows AS isr
      ON isr.organization_id = p_organization_id
     AND isr.courier_id = p_courier_id
     AND (
       isr.business_event_key = lower(r->>'businessEventKey')
       OR isr.matched_shipment_id = (r->>'matchedShipmentId')::uuid
     );

  IF v_dup_source_count > 0 THEN
    RAISE EXCEPTION 'DUPLICATE_BUSINESS_EVENT: One or more settlement events have already been imported in an earlier CSV import'
      USING ERRCODE = 'P0001';
  END IF;

  -- 12. Atomically insert import_records, import_source_rows, and immutable audit_logs
  v_import_id := pg_catalog.gen_random_uuid();
  v_audit_id := pg_catalog.gen_random_uuid();
  v_now := pg_catalog.now();

  v_receipt := pg_catalog.jsonb_build_object(
    'importRecordId', v_import_id,
    'auditLogId', v_audit_id,
    'courierId', p_courier_id,
    'adapterId', v_adapter_id,
    'adapterVersion', v_adapter_version,
    'sanitizedFilename', v_filename,
    'fileSha256', v_file_sha,
    'previewFingerprint', v_preview_fp,
    'rowCount', v_row_count,
    'totalReportedGrossCodPoisha', v_total_gross,
    'totalReportedNetSettlementPoisha', v_total_net,
    'processedAt', v_now
  );

  INSERT INTO public.import_records (
    id,
    organization_id,
    uploaded_by_user_id,
    courier_id,
    import_type,
    original_filename,
    file_sha256,
    row_count,
    status,
    error_summary,
    created_at,
    processed_at,
    adapter_id,
    adapter_version,
    preview_fingerprint,
    byte_size,
    idempotency_key,
    idempotency_actor_user_id,
    idempotency_payload_hash,
    idempotency_response
  ) VALUES (
    v_import_id,
    p_organization_id,
    v_actor_user_id,
    p_courier_id,
    'SETTLEMENT_STATEMENT',
    v_filename,
    v_file_sha,
    v_row_count,
    'PROCESSED',
    NULL,
    v_now,
    v_now,
    v_adapter_id,
    v_adapter_version,
    v_preview_fp,
    p_byte_size,
    v_idemp_key,
    v_actor_user_id,
    v_payload_hash,
    v_receipt
  );

  INSERT INTO public.import_source_rows (
    organization_id,
    import_record_id,
    courier_id,
    matched_shipment_id,
    imported_by_user_id,
    adapter_id,
    adapter_version,
    source_row_number,
    statement_ref,
    consignment_ref,
    merchant_account_ref,
    reported_status,
    status_date,
    settlement_date,
    period_start,
    period_end,
    currency_code,
    courier_reported_gross_cod_poisha,
    courier_reported_delivery_fee_poisha,
    courier_reported_return_fee_poisha,
    courier_reported_other_fee_poisha,
    courier_reported_adjustment_poisha,
    courier_reported_net_settlement_poisha,
    business_event_key,
    normalized_payload_hash,
    created_at
  )
  SELECT
    p_organization_id,
    v_import_id,
    p_courier_id,
    (r->>'matchedShipmentId')::uuid,
    v_actor_user_id,
    v_adapter_id,
    v_adapter_version,
    (r->>'sourceRowNumber')::integer,
    trim(r->>'statementRef'),
    trim(r->>'consignmentRef'),
    NULLIF(trim(COALESCE(r->>'merchantAccountRef', '')), ''),
    r->>'reportedStatus',
    (r->>'statusDate')::date,
    (r->>'settlementDate')::date,
    NULLIF(r->>'periodStart', '')::date,
    NULLIF(r->>'periodEnd', '')::date,
    'BDT',
    (r->>'grossCodPoisha')::bigint,
    (r->>'deliveryFeePoisha')::bigint,
    (r->>'returnFeePoisha')::bigint,
    CASE WHEN r->>'otherFeePoisha' IS NULL OR r->>'otherFeePoisha' = '' THEN NULL ELSE (r->>'otherFeePoisha')::bigint END,
    CASE WHEN r->>'adjustmentPoisha' IS NULL OR r->>'adjustmentPoisha' = '' THEN NULL ELSE (r->>'adjustmentPoisha')::bigint END,
    (r->>'netSettlementPoisha')::bigint,
    lower(r->>'businessEventKey'),
    lower(r->>'normalizedPayloadHash'),
    v_now
  FROM pg_catalog.jsonb_array_elements(p_rows) AS r;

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
    'CSV_IMPORT_COMMITTED',
    'import_record',
    v_import_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    NULL,
    pg_catalog.jsonb_build_object(
      'importRecordId', v_import_id,
      'courierId', p_courier_id,
      'adapterId', v_adapter_id,
      'adapterVersion', v_adapter_version,
      'sanitizedFilename', v_filename,
      'fileSha256', v_file_sha,
      'previewFingerprint', v_preview_fp,
      'rowCount', v_row_count,
      'totalReportedGrossCodPoisha', v_total_gross,
      'totalReportedNetSettlementPoisha', v_total_net
    )
  );

  RETURN QUERY
  SELECT
    v_import_id,
    v_audit_id,
    v_row_count,
    v_file_sha,
    v_preview_fp,
    v_total_gross,
    v_total_net,
    v_now,
    false;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_commit_csv_import(
  text, uuid, uuid, integer, boolean, text, text, text, text, text, integer, text, text, text, text, jsonb
) FROM PUBLIC;
