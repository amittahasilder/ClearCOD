-- ClearCOD Corrective Migration (0027): Remove FOR KEY SHARE on organization_memberships
-- inside public.app_allocate_synthetic_receipt_to_batch(...)
--
-- PostgreSQL row-level locking clauses (including FOR KEY SHARE) require UPDATE privilege
-- on the target table. clearcod_financial_definer intentionally holds ONLY column-level
-- SELECT on public.organization_memberships (never UPDATE). Concurrent role demotion is
-- already serialized by pg_advisory_xact_lock_shared('clearcod:org-team:' || org_id),
-- matching the proven Step 10A/10B gateway pattern.

GRANT CREATE ON SCHEMA public TO clearcod_financial_definer;--> statement-breakpoint

GRANT clearcod_financial_definer TO CURRENT_USER;--> statement-breakpoint

SET LOCAL ROLE clearcod_financial_definer;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.app_allocate_synthetic_receipt_to_batch(
  p_auth_user_id text,
  p_organization_id uuid,
  p_receipt_id uuid,
  p_settlement_batch_id uuid,
  p_allocated_poisha bigint,
  p_idempotency_key text,
  p_request_id text DEFAULT NULL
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
  v_domain_user_id uuid;
  v_user_active boolean;
  v_org_active boolean;
  v_membership_role text;
  v_membership_status text;
  v_existing record;
  v_receipt record;
  v_batch record;
  v_existing_pair_id uuid;
  v_receipt_allocated_before numeric;
  v_batch_allocated_before numeric;
  v_receipt_allocated_after numeric;
  v_batch_allocated_after numeric;
  v_receipt_remaining_after bigint;
  v_batch_awaiting_after bigint;
  v_next_batch_status text;
  v_allocation_id uuid;
  v_audit_log_id uuid;
  v_idemp_receipt jsonb;
  v_clean_request_id text;
BEGIN
  -- 1. Validate inputs & tenant context
  IF p_auth_user_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_receipt_id IS NULL OR p_settlement_batch_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Actor, organization, receipt, and settlement batch IDs are required'
      USING ERRCODE = '22023';
  END IF;

  IF p_allocated_poisha IS NULL OR p_allocated_poisha <= 0 THEN
    RAISE EXCEPTION 'INVALID_ALLOCATION_AMOUNT: Allocation amount must be strictly positive (> 0 poisha)'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_REQUIRED: app.current_org_id must be set before synthetic allocation'
      USING ERRCODE = '42501';
  END IF;

  IF v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  v_idemp_key := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  IF pg_catalog.length(v_idemp_key) < 8 OR pg_catalog.length(v_idemp_key) > 128
     OR v_idemp_key !~ '^[A-Za-z0-9._:-]+$' THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: Idempotency key must be 8-128 safe characters'
      USING ERRCODE = '22023';
  END IF;

  v_clean_request_id := NULLIF(pg_catalog.btrim(COALESCE(p_request_id, '')), '');

  v_payload_hash := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        'clearcod:synth-alloc:v1|'
        || p_organization_id::text || '|'
        || p_receipt_id::text || '|'
        || p_settlement_batch_id::text || '|'
        || p_allocated_poisha::text,
        'UTF8'
      )
    ),
    'hex'
  );

  -- 2. Lock Order Steps 1 & 2: idempotency -> shared org-team
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('clearcod:fin-alloc-idemp:' || p_organization_id::text || ':' || v_idemp_key)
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
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified email is required for synthetic allocation'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_domain_user_id, v_user_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id;

  IF v_domain_user_id IS NULL OR v_user_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active mapped domain profile is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization is inactive or unavailable'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status
    INTO v_membership_role, v_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_domain_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization membership is required'
      USING ERRCODE = '42501';
  END IF;

  IF v_membership_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot allocate receipts'
      USING ERRCODE = '42501';
  END IF;

  IF v_membership_role NOT IN ('OWNER', 'ADMIN', 'FINANCE') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: Role % cannot allocate synthetic receipts', v_membership_role
      USING ERRCODE = '42501';
  END IF;

  -- 4. Durable actor-bound idempotency check (AFTER live authorization)
  SELECT a.id,
         a.allocated_by_user_id,
         a.idempotency_payload_hash,
         a.idempotency_response
    INTO v_existing
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = p_organization_id
     AND a.idempotency_key = v_idemp_key;

  IF FOUND THEN
    IF v_existing.allocated_by_user_id IS DISTINCT FROM v_domain_user_id
       OR v_existing.idempotency_payload_hash IS DISTINCT FROM v_payload_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: This idempotency key was already used for a different allocation payload or user'
        USING ERRCODE = 'P0001';
    END IF;

    RETURN QUERY
    SELECT v_existing.id,
           (v_existing.idempotency_response->>'auditLogId')::uuid,
           (v_existing.idempotency_response->>'allocatedPoisha')::bigint,
           (v_existing.idempotency_response->>'receiptTotalAllocatedPoisha')::bigint,
           (v_existing.idempotency_response->>'receiptRemainingPoisha')::bigint,
           (v_existing.idempotency_response->>'batchTotalAllocatedPoisha')::bigint,
           (v_existing.idempotency_response->>'batchAwaitingConfirmationPoisha')::bigint,
           (v_existing.idempotency_response->>'batchStatus')::text,
           true;
    RETURN;
  END IF;

  -- 5. Lock Order Steps 3 & 4: receipts FIRST, settlement_batches SECOND
  SELECT r.id,
         r.courier_id,
         r.amount_poisha,
         r.status,
         r.currency_code,
         r.provenance_class,
         r.eligible_for_real_allocation
    INTO v_receipt
    FROM public.receipts AS r
   WHERE r.organization_id = p_organization_id
     AND r.id = p_receipt_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND: Receipt not found within the active organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_receipt.provenance_class IS DISTINCT FROM 'SYNTHETIC_TEST'
     OR v_receipt.eligible_for_real_allocation IS TRUE THEN
    RAISE EXCEPTION 'SYNTHETIC_RECEIPT_NOT_ALLOCATABLE: Synthetic allocation gateway accepts only SYNTHETIC_TEST receipts'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_receipt.status <> 'RECORDED' THEN
    RAISE EXCEPTION 'RECEIPT_NOT_RECORDED: Only RECORDED receipts can be allocated'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT b.id,
         b.courier_id,
         b.courier_reported_settlement_poisha,
         b.status,
         b.currency_code,
         b.provenance_class,
         b.eligible_for_real_settlement,
         b.expected_settlement_poisha,
         b.signed_variance_poisha
    INTO v_batch
    FROM public.settlement_batches AS b
   WHERE b.organization_id = p_organization_id
     AND b.id = p_settlement_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BATCH_NOT_FOUND: Settlement batch not found within the active organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_batch.provenance_class IS DISTINCT FROM 'SYNTHETIC_TEST'
     OR v_batch.eligible_for_real_settlement IS TRUE THEN
    RAISE EXCEPTION 'SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE: Synthetic allocation gateway accepts only SYNTHETIC_TEST settlement batches'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_batch.courier_reported_settlement_poisha <= 0 THEN
    RAISE EXCEPTION 'BATCH_NON_POSITIVE_SETTLEMENT: Cannot allocate incoming receipt to a zero or negative settlement batch'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_receipt.courier_id IS DISTINCT FROM v_batch.courier_id THEN
    RAISE EXCEPTION 'COURIER_MISMATCH: Receipt courier_id must match settlement_batch courier_id within the organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_receipt.currency_code IS DISTINCT FROM v_batch.currency_code THEN
    RAISE EXCEPTION 'CURRENCY_MISMATCH: Receipt and settlement batch currencies must match'
      USING ERRCODE = 'P0001';
  END IF;

  -- 6. Duplicate active pair & exact NUMERIC over-allocation checks
  SELECT a.id
    INTO v_existing_pair_id
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = p_organization_id
     AND a.receipt_id = p_receipt_id
     AND a.settlement_batch_id = p_settlement_batch_id
     AND a.status = 'ACTIVE'
   LIMIT 1;

  IF v_existing_pair_id IS NOT NULL THEN
    RAISE EXCEPTION 'DUPLICATE_ACTIVE_ALLOCATION: An active allocation already exists for this receipt and settlement batch'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.allocated_poisha::numeric), 0)
    INTO v_receipt_allocated_before
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = p_organization_id
     AND a.receipt_id = p_receipt_id
     AND a.status = 'ACTIVE';

  v_receipt_allocated_after := v_receipt_allocated_before + p_allocated_poisha::numeric;
  IF v_receipt_allocated_after > v_receipt.amount_poisha::numeric THEN
    RAISE EXCEPTION 'RECEIPT_OVER_ALLOCATION: Allocation exceeds remaining unallocated receipt balance'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.allocated_poisha::numeric), 0)
    INTO v_batch_allocated_before
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = p_organization_id
     AND a.settlement_batch_id = p_settlement_batch_id
     AND a.status = 'ACTIVE';

  v_batch_allocated_after := v_batch_allocated_before + p_allocated_poisha::numeric;
  IF v_batch_allocated_after > v_batch.courier_reported_settlement_poisha::numeric THEN
    RAISE EXCEPTION 'BATCH_OVER_ALLOCATION: Allocation exceeds remaining awaiting settlement confirmation balance'
      USING ERRCODE = 'P0001';
  END IF;

  v_receipt_remaining_after := (v_receipt.amount_poisha::numeric - v_receipt_allocated_after)::bigint;
  v_batch_awaiting_after := (v_batch.courier_reported_settlement_poisha::numeric - v_batch_allocated_after)::bigint;
  v_next_batch_status := CASE
    WHEN v_batch_awaiting_after = 0 THEN 'CONFIRMED'
    ELSE 'PARTIALLY_CONFIRMED'
  END;

  v_allocation_id := pg_catalog.gen_random_uuid();
  v_audit_log_id := pg_catalog.gen_random_uuid();

  v_idemp_receipt := pg_catalog.jsonb_build_object(
    'allocationId', v_allocation_id::text,
    'auditLogId', v_audit_log_id::text,
    'allocatedPoisha', p_allocated_poisha::text,
    'receiptTotalAllocatedPoisha', v_receipt_allocated_after::bigint::text,
    'receiptRemainingPoisha', v_receipt_remaining_after::text,
    'batchTotalAllocatedPoisha', v_batch_allocated_after::bigint::text,
    'batchAwaitingConfirmationPoisha', v_batch_awaiting_after::text,
    'batchStatus', v_next_batch_status,
    'provenanceClass', 'SYNTHETIC_TEST'
  );

  -- 7. Scoped gateway flag ONLY for the atomic INSERT + status/row_version update
  PERFORM pg_catalog.set_config('clearcod.synthetic_alloc_gateway', '1', true);

  INSERT INTO public.receipt_allocations (
    id,
    organization_id,
    receipt_id,
    settlement_batch_id,
    allocated_poisha,
    allocated_by_user_id,
    status,
    provenance_class,
    idempotency_key,
    idempotency_payload_hash,
    idempotency_response
  ) VALUES (
    v_allocation_id,
    p_organization_id,
    p_receipt_id,
    p_settlement_batch_id,
    p_allocated_poisha,
    v_domain_user_id,
    'ACTIVE',
    'SYNTHETIC_TEST',
    v_idemp_key,
    v_payload_hash,
    v_idemp_receipt
  );

  UPDATE public.settlement_batches AS b
     SET status = v_next_batch_status,
         row_version = b.row_version + 1,
         updated_at = pg_catalog.now()
   WHERE b.organization_id = p_organization_id
     AND b.id = p_settlement_batch_id;

  PERFORM pg_catalog.set_config('clearcod.synthetic_alloc_gateway', '', true);

  -- 8. Atomic immutable audit log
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
    v_audit_log_id,
    p_organization_id,
    v_domain_user_id,
    'SYNTHETIC_RECEIPT_ALLOCATED',
    'receipt_allocation',
    v_allocation_id,
    v_clean_request_id,
    pg_catalog.jsonb_build_object(
      'provenanceClass', 'SYNTHETIC_TEST',
      'receiptAllocatedPoisha', v_receipt_allocated_before::bigint::text,
      'batchAllocatedPoisha', v_batch_allocated_before::bigint::text,
      'batchStatus', v_batch.status
    ),
    pg_catalog.jsonb_build_object(
      'provenanceClass', 'SYNTHETIC_TEST',
      'receiptId', p_receipt_id::text,
      'settlementBatchId', p_settlement_batch_id::text,
      'allocatedPoisha', p_allocated_poisha::text,
      'receiptTotalAllocatedPoisha', v_receipt_allocated_after::bigint::text,
      'receiptRemainingPoisha', v_receipt_remaining_after::text,
      'batchTotalAllocatedPoisha', v_batch_allocated_after::bigint::text,
      'batchAwaitingConfirmationPoisha', v_batch_awaiting_after::text,
      'batchStatus', v_next_batch_status,
      'expectedSettlementPoisha', v_batch.expected_settlement_poisha::text,
      'signedVariancePoisha', v_batch.signed_variance_poisha::text
    )
  );

  RETURN QUERY
  SELECT v_allocation_id,
         v_audit_log_id,
         p_allocated_poisha,
         v_receipt_allocated_after::bigint,
         v_receipt_remaining_after,
         v_batch_allocated_after::bigint,
         v_batch_awaiting_after,
         v_next_batch_status,
         false;
END;
$$;--> statement-breakpoint

RESET ROLE;--> statement-breakpoint

REVOKE CREATE ON SCHEMA public FROM clearcod_financial_definer;--> statement-breakpoint

REVOKE clearcod_financial_definer FROM CURRENT_USER;
