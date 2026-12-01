-- ClearCOD Synthetic Receipt Creation Write Gateway Migration (0024)
--
-- public.app_create_synthetic_receipt(...) is the ONLY write path for creating receipts in Step 10B.
-- Owned by clearcod_receipt_definer (NOLOGIN, NOSUPERUSER, NOBYPASSRLS) via
-- scripts/db-provision-receipt-role.ts. Fixed SET search_path = pg_catalog, pg_temp,
-- fully qualified objects, zero dynamic SQL.
--
-- Deadlock-free lock order:
--   (1) clearcod:receipt-idemp:<org>:<key>              (exclusive)
--   (2) clearcod:org-team:<org>                         (SHARED — coordinates with role demotion)
--   (3) clearcod:receipt-ref:<org>:<lower(trim(ref))>   (exclusive — serializes duplicate refs)
--   (4) public.couriers row                             (FOR SHARE)

CREATE OR REPLACE FUNCTION public.app_create_synthetic_receipt(
  p_auth_user_id text,
  p_organization_id uuid,
  p_courier_id uuid,
  p_reference text,
  p_received_date date,
  p_amount_poisha bigint,
  p_payment_channel text,
  p_transaction_ref text,
  p_note text,
  p_idempotency_key text,
  p_request_id text
)
RETURNS TABLE (
  r_receipt_id uuid,
  r_reference text,
  r_amount_poisha bigint,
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
  v_ctx_org_id uuid;
  v_ref text;
  v_ref_norm text;
  v_channel text;
  v_trx_ref text;
  v_note text;
  v_idemp_key text;
  v_payload_hash text;
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_status text;
  v_existing record;
  v_courier record;
  v_receipt_id uuid;
  v_audit_id uuid;
  v_now timestamptz;
BEGIN
  -- 1. Validate required parameters and trusted tenant context
  IF p_auth_user_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_courier_id IS NULL OR p_received_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Actor, organization, courier, and received date are required'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  v_ref := pg_catalog.btrim(COALESCE(p_reference, ''));
  IF pg_catalog.length(v_ref) < 3 OR pg_catalog.length(v_ref) > 80 THEN
    RAISE EXCEPTION 'INVALID_RECEIPT_REFERENCE: Receipt reference must be between 3 and 80 characters'
      USING ERRCODE = '22023';
  END IF;
  v_ref_norm := pg_catalog.lower(v_ref);

  IF p_amount_poisha IS NULL OR p_amount_poisha <= 0 THEN
    RAISE EXCEPTION 'INVALID_RECEIPT_AMOUNT: Receipt amount must be strictly positive (> 0 poisha)'
      USING ERRCODE = '22023';
  END IF;

  v_channel := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_payment_channel, '')));
  IF v_channel NOT IN ('BANK_TRANSFER', 'MFS', 'CASH', 'OTHER') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_CHANNEL: Payment channel must be BANK_TRANSFER, MFS, CASH, or OTHER'
      USING ERRCODE = '22023';
  END IF;

  v_trx_ref := NULLIF(pg_catalog.btrim(COALESCE(p_transaction_ref, '')), '');
  IF v_trx_ref IS NOT NULL AND pg_catalog.length(v_trx_ref) > 80 THEN
    RAISE EXCEPTION 'INVALID_TRANSACTION_REF: Transaction reference must be 80 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_note := pg_catalog.btrim(COALESCE(p_note, ''));
  IF pg_catalog.length(v_note) > 500 THEN
    RAISE EXCEPTION 'INVALID_RECEIPT_NOTE: Receipt note must be 500 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_idemp_key := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  IF pg_catalog.length(v_idemp_key) < 8 OR pg_catalog.length(v_idemp_key) > 128
     OR v_idemp_key !~ '^[A-Za-z0-9._:-]+$' THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: Idempotency key must be 8-128 safe characters'
      USING ERRCODE = '22023';
  END IF;

  v_payload_hash := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        'clearcod:receipt-create:v1|'
        || p_organization_id::text || '|'
        || p_courier_id::text || '|'
        || v_ref_norm || '|'
        || p_received_date::text || '|'
        || p_amount_poisha::text || '|'
        || v_channel || '|'
        || COALESCE(v_trx_ref, '') || '|'
        || v_note,
        'UTF8'
      )
    ),
    'hex'
  );

  -- 2. Locks: (1) idempotency, (2) shared org-team
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:receipt-idemp:' || p_organization_id::text || ':' || v_idemp_key)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  -- 3. Live authorization re-verification inside locked transaction
  SELECT u.email_verified
    INTO v_email_verified
    FROM auth."user" AS u
   WHERE u.id = p_auth_user_id;

  IF v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'RECEIPT_WRITE_FORBIDDEN: Authenticated user email is not verified'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id;

  IF v_actor_user_id IS NULL OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'RECEIPT_WRITE_FORBIDDEN: Active domain identity is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'RECEIPT_WRITE_FORBIDDEN: Organization is inactive or unavailable'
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
    RAISE EXCEPTION 'RECEIPT_WRITE_FORBIDDEN: Active OWNER, ADMIN, or FINANCE membership is required to record receipts'
      USING ERRCODE = '42501';
  END IF;

  -- 4. Durable actor-bound idempotency check (AFTER live authorization)
  SELECT r.id,
         r.reference,
         r.amount_poisha,
         r.created_at,
         r.idempotency_actor_user_id,
         r.idempotency_payload_hash,
         r.idempotency_response
    INTO v_existing
    FROM public.receipts AS r
   WHERE r.organization_id = p_organization_id
     AND r.idempotency_key = v_idemp_key;

  IF FOUND THEN
    IF v_existing.idempotency_actor_user_id = v_actor_user_id
       AND v_existing.idempotency_payload_hash = v_payload_hash THEN
      RETURN QUERY
      SELECT v_existing.id,
             v_existing.reference,
             v_existing.amount_poisha,
             (v_existing.idempotency_response->>'auditLogId')::uuid,
             v_existing.created_at,
             true;
      RETURN;
    END IF;

    RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: This idempotency key was already used for a different receipt payload or user'
      USING ERRCODE = 'P0001';
  END IF;

  -- 5. Lock (3) per-reference serialization + (4) courier row FOR SHARE
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:receipt-ref:' || p_organization_id::text || ':' || v_ref_norm)
  );

  SELECT c.id, c.is_active
    INTO v_courier
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = p_courier_id
     FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_NOT_FOUND: Courier profile was not found in this workspace'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_courier.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'COURIER_INACTIVE: Cannot record a new receipt for an inactive courier profile'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.receipts AS r
     WHERE r.organization_id = p_organization_id
       AND r.status = 'RECORDED'
       AND pg_catalog.lower(pg_catalog.btrim(r.reference)) = v_ref_norm
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_RECEIPT_REFERENCE: An active receipt with this reference already exists in this workspace'
      USING ERRCODE = 'P0001';
  END IF;

  -- 6. Atomic INSERT into public.receipts + public.audit_logs
  v_now := pg_catalog.now();
  v_receipt_id := pg_catalog.gen_random_uuid();
  v_audit_id := pg_catalog.gen_random_uuid();

  INSERT INTO public.receipts (
    id,
    organization_id,
    courier_id,
    recorded_by_user_id,
    reference,
    received_date,
    currency_code,
    amount_poisha,
    payment_channel,
    status,
    row_version,
    note,
    provenance_class,
    eligible_for_real_allocation,
    transaction_ref,
    idempotency_key,
    idempotency_actor_user_id,
    idempotency_payload_hash,
    idempotency_response,
    created_at
  ) VALUES (
    v_receipt_id,
    p_organization_id,
    p_courier_id,
    v_actor_user_id,
    v_ref,
    p_received_date,
    'BDT',
    p_amount_poisha,
    v_channel,
    'RECORDED',
    1,
    v_note,
    'SYNTHETIC_TEST',
    false,
    v_trx_ref,
    v_idemp_key,
    v_actor_user_id,
    v_payload_hash,
    pg_catalog.jsonb_build_object(
      'receiptId', v_receipt_id,
      'auditLogId', v_audit_id
    ),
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
    'RECEIPT_SYNTHETIC_CREATED',
    'receipt',
    v_receipt_id,
    NULLIF(pg_catalog.btrim(COALESCE(p_request_id, '')), ''),
    NULL,
    pg_catalog.jsonb_build_object(
      'provenanceClass', 'SYNTHETIC_TEST',
      'eligibleForRealAllocation', false,
      'courierId', p_courier_id,
      'reference', v_ref,
      'receivedDate', p_received_date::text,
      'amountPoisha', p_amount_poisha::text,
      'paymentChannel', v_channel,
      'transactionRef', v_trx_ref
    )
  );

  RETURN QUERY
  SELECT v_receipt_id,
         v_ref,
         p_amount_poisha,
         v_audit_id,
         v_now,
         false;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_create_synthetic_receipt(
  text, uuid, uuid, text, date, bigint, text, text, text, text, text
) FROM PUBLIC;
