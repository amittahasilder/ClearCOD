-- ClearCOD Forward-Only Migration (0012):
-- Removes `FOR KEY SHARE` from the membership lookup inside
-- `public.app_allocate_receipt_to_batch(...)` so `clearcod_financial_definer`
-- retains strictly SELECT-only privilege on `public.organization_memberships`.
-- Concurrent membership role/status changes remain strictly serialized via the
-- shared transaction-scoped advisory lock `clearcod:org-team:<org_id>` acquired
-- immediately before reading `public.organization_memberships` (paired with the
-- exclusive `clearcod:org-team:<org_id>` lock held by `manage_organization_member`).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'clearcod_financial_definer') THEN
    GRANT clearcod_financial_definer TO CURRENT_USER;
  END IF;
END
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.app_allocate_receipt_to_batch(
  p_auth_user_id text,
  p_organization_id uuid,
  p_receipt_id uuid,
  p_settlement_batch_id uuid,
  p_allocated_poisha bigint,
  p_request_id text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS TABLE (
  allocation_id uuid,
  audit_log_id uuid,
  allocated_poisha bigint,
  receipt_total_allocated_poisha bigint,
  receipt_remaining_poisha bigint,
  batch_total_allocated_poisha bigint,
  batch_awaiting_confirmation_poisha bigint,
  batch_status text,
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
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_membership_status text;
  v_existing_idemp_hash text;
  v_existing_idemp_resp jsonb;
  v_receipt_courier_id uuid;
  v_receipt_amount_poisha bigint;
  v_receipt_status text;
  v_batch_courier_id uuid;
  v_batch_reported_poisha bigint;
  v_batch_status_before text;
  v_existing_pair_id uuid;
  v_receipt_allocated_before numeric;
  v_batch_allocated_before numeric;
  v_receipt_allocated_after bigint;
  v_batch_allocated_after bigint;
  v_new_batch_status text;
  v_allocation_id uuid;
  v_audit_log_id uuid;
  v_response_snapshot jsonb;
BEGIN
  -- 1. Input and transaction-scoped tenant context validation (fail closed)
  IF p_auth_user_id IS NULL
     OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL
     OR p_receipt_id IS NULL
     OR p_settlement_batch_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required allocation identifiers are missing'
      USING ERRCODE = '22023';
  END IF;

  IF p_allocated_poisha IS NULL OR p_allocated_poisha <= 0 THEN
    RAISE EXCEPTION 'INVALID_ALLOCATION_AMOUNT: Allocation amount must be strictly positive'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED: Transaction-local app.current_org_id must be set'
      USING ERRCODE = '42501';
  END IF;

  IF v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context does not match target organization'
      USING ERRCODE = '42501';
  END IF;

  -- Validate optional idempotency key format before locking
  v_idemp_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  IF v_idemp_key IS NOT NULL THEN
    IF length(v_idemp_key) < 8 OR length(v_idemp_key) > 128 OR v_idemp_key !~ '^[A-Za-z0-9._:-]+$' THEN
      RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: Idempotency key must be 8-128 safe characters'
        USING ERRCODE = '22023';
    END IF;
    v_payload_hash := pg_catalog.encode(
      pg_catalog.sha256(
        (p_receipt_id::text || '|' || p_settlement_batch_id::text || '|' || p_allocated_poisha::text)::bytea
      ),
      'hex'
    );

    -- Global Lock Order Step 1: serialize identical idempotency keys within the organization
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('clearcod:fin-idemp:' || p_organization_id::text || ':' || v_idemp_key)
    );
  END IF;

  -- 2. Global Lock Order Step 2: coordinate with concurrent membership role/status changes
  --    Team mutations hold EXCLUSIVE `clearcod:org-team:<org_id>`; financial allocations
  --    hold SHARED `clearcod:org-team:<org_id>`, keeping `organization_memberships` SELECT-only.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified authentication is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active mapped domain profile is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF NOT FOUND OR v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Target organization is unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status
    INTO v_actor_role, v_actor_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization membership is required'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_membership_status = 'SUSPENDED' THEN
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot perform financial operations'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_membership_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization membership is required'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_role NOT IN ('OWNER', 'ADMIN', 'FINANCE') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: receipts:allocate permission is required'
      USING ERRCODE = '42501';
  END IF;

  -- 3. Durable idempotency lookup (evaluated AFTER authorization under advisory lock)
  IF v_idemp_key IS NOT NULL THEN
    SELECT a.idempotency_payload_hash, a.idempotency_response
      INTO v_existing_idemp_hash, v_existing_idemp_resp
      FROM public.receipt_allocations AS a
     WHERE a.organization_id = p_organization_id
       AND a.idempotency_key = v_idemp_key
     LIMIT 1;

    IF FOUND THEN
      IF v_existing_idemp_hash IS DISTINCT FROM v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: Idempotency key was already used with a different allocation payload'
          USING ERRCODE = '23505';
      END IF;

      IF v_existing_idemp_resp IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: Stored idempotency record is incomplete'
          USING ERRCODE = '23505';
      END IF;

      RETURN QUERY
        SELECT
          (v_existing_idemp_resp ->> 'allocationId')::uuid,
          (v_existing_idemp_resp ->> 'auditLogId')::uuid,
          (v_existing_idemp_resp ->> 'allocatedPoisha')::bigint,
          (v_existing_idemp_resp ->> 'receiptTotalAllocatedPoisha')::bigint,
          (v_existing_idemp_resp ->> 'receiptRemainingPoisha')::bigint,
          (v_existing_idemp_resp ->> 'batchTotalAllocatedPoisha')::bigint,
          (v_existing_idemp_resp ->> 'batchAwaitingConfirmationPoisha')::bigint,
          (v_existing_idemp_resp ->> 'batchStatus')::text,
          true;
      RETURN;
    END IF;
  END IF;

  -- 4. Global Lock Order Steps 3 & 4: receipts FIRST, settlement_batches SECOND
  SELECT r.courier_id, r.amount_poisha, r.status
    INTO v_receipt_courier_id, v_receipt_amount_poisha, v_receipt_status
    FROM public.receipts AS r
   WHERE r.organization_id = p_organization_id
     AND r.id = p_receipt_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND: Receipt not found within the active organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_receipt_status IS DISTINCT FROM 'RECORDED' THEN
    RAISE EXCEPTION 'RECEIPT_NOT_RECORDED: Only RECORDED receipts can be allocated'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT b.courier_id, b.courier_reported_settlement_poisha, b.status
    INTO v_batch_courier_id, v_batch_reported_poisha, v_batch_status_before
    FROM public.settlement_batches AS b
   WHERE b.organization_id = p_organization_id
     AND b.id = p_settlement_batch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BATCH_NOT_FOUND: Settlement batch not found within the active organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_batch_reported_poisha <= 0 THEN
    RAISE EXCEPTION 'BATCH_NON_POSITIVE_SETTLEMENT: Cannot allocate incoming cash receipt to a non-positive settlement batch'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_receipt_courier_id IS DISTINCT FROM v_batch_courier_id THEN
    RAISE EXCEPTION 'COURIER_MISMATCH: Receipt courier_id must match settlement_batch courier_id within the organization'
      USING ERRCODE = 'P0001';
  END IF;

  -- 5. Duplicate active pair guard & post-lock balance verification
  SELECT a.id
    INTO v_existing_pair_id
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = p_organization_id
     AND a.receipt_id = p_receipt_id
     AND a.settlement_batch_id = p_settlement_batch_id
     AND a.status = 'ACTIVE'
   LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'DUPLICATE_ACTIVE_ALLOCATION: An active allocation already exists for this receipt and settlement batch'
      USING ERRCODE = '23505';
  END IF;

  SELECT COALESCE(SUM(a.allocated_poisha), 0)::numeric
    INTO v_receipt_allocated_before
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = p_organization_id
     AND a.receipt_id = p_receipt_id
     AND a.status = 'ACTIVE';

  IF v_receipt_allocated_before + p_allocated_poisha::numeric > v_receipt_amount_poisha::numeric THEN
    RAISE EXCEPTION 'RECEIPT_OVER_ALLOCATION: Allocation exceeds remaining unallocated receipt balance'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.allocated_poisha), 0)::numeric
    INTO v_batch_allocated_before
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = p_organization_id
     AND a.settlement_batch_id = p_settlement_batch_id
     AND a.status = 'ACTIVE';

  IF v_batch_allocated_before + p_allocated_poisha::numeric > v_batch_reported_poisha::numeric THEN
    RAISE EXCEPTION 'BATCH_OVER_ALLOCATION: Allocation exceeds remaining awaiting settlement confirmation balance'
      USING ERRCODE = 'P0001';
  END IF;

  -- 6. Pre-generate allocation & audit IDs so both rows commit atomically with zero UPDATE on receipt_allocations
  v_allocation_id := pg_catalog.gen_random_uuid();
  v_audit_log_id := pg_catalog.gen_random_uuid();
  v_receipt_allocated_after := (v_receipt_allocated_before + p_allocated_poisha::numeric)::bigint;
  v_batch_allocated_after := (v_batch_allocated_before + p_allocated_poisha::numeric)::bigint;

  IF v_batch_allocated_after = v_batch_reported_poisha THEN
    v_new_batch_status := 'CONFIRMED';
  ELSE
    v_new_batch_status := 'PARTIALLY_CONFIRMED';
  END IF;

  IF v_idemp_key IS NOT NULL THEN
    v_response_snapshot := pg_catalog.jsonb_build_object(
      'allocationId', v_allocation_id::text,
      'auditLogId', v_audit_log_id::text,
      'allocatedPoisha', p_allocated_poisha::text,
      'receiptTotalAllocatedPoisha', v_receipt_allocated_after::text,
      'receiptRemainingPoisha', (v_receipt_amount_poisha - v_receipt_allocated_after)::text,
      'batchTotalAllocatedPoisha', v_batch_allocated_after::text,
      'batchAwaitingConfirmationPoisha', (v_batch_reported_poisha - v_batch_allocated_after)::text,
      'batchStatus', v_new_batch_status
    );
  END IF;

  INSERT INTO public.receipt_allocations (
    id,
    organization_id,
    receipt_id,
    settlement_batch_id,
    allocated_poisha,
    allocated_by_user_id,
    status,
    idempotency_key,
    idempotency_payload_hash,
    idempotency_response
  )
  VALUES (
    v_allocation_id,
    p_organization_id,
    p_receipt_id,
    p_settlement_batch_id,
    p_allocated_poisha,
    v_actor_user_id,
    'ACTIVE',
    v_idemp_key,
    v_payload_hash,
    v_response_snapshot
  );

  UPDATE public.settlement_batches AS b
     SET status = v_new_batch_status
   WHERE b.organization_id = p_organization_id
     AND b.id = p_settlement_batch_id;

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
  )
  VALUES (
    v_audit_log_id,
    p_organization_id,
    v_actor_user_id,
    'RECEIPT_ALLOCATED',
    'receipt_allocation',
    v_allocation_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    pg_catalog.jsonb_build_object(
      'actorRole', v_actor_role,
      'receiptId', p_receipt_id::text,
      'settlementBatchId', p_settlement_batch_id::text,
      'batchStatus', v_batch_status_before,
      'receiptAllocatedPoisha', v_receipt_allocated_before::bigint::text,
      'batchAllocatedPoisha', v_batch_allocated_before::bigint::text
    ),
    pg_catalog.jsonb_build_object(
      'allocationId', v_allocation_id::text,
      'allocatedPoisha', p_allocated_poisha::text,
      'batchStatus', v_new_batch_status,
      'receiptAllocatedPoisha', v_receipt_allocated_after::text,
      'receiptRemainingPoisha', (v_receipt_amount_poisha - v_receipt_allocated_after)::text,
      'batchAllocatedPoisha', v_batch_allocated_after::text,
      'batchAwaitingConfirmationPoisha', (v_batch_reported_poisha - v_batch_allocated_after)::text,
      'idempotencyKeyPresent', (v_idemp_key IS NOT NULL)
    )
  );

  RETURN QUERY
    SELECT
      v_allocation_id,
      v_audit_log_id,
      p_allocated_poisha,
      v_receipt_allocated_after,
      (v_receipt_amount_poisha - v_receipt_allocated_after),
      v_batch_allocated_after,
      (v_batch_reported_poisha - v_batch_allocated_after),
      v_new_batch_status,
      false;
END;
$$;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'clearcod_financial_definer') THEN
    REVOKE clearcod_financial_definer FROM CURRENT_USER;
  END IF;
END
$$;
