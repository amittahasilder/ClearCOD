-- ClearCOD Reviewed Financial Integrity & Secure Write-Path Hardening Migration (0009)
--
-- Database-Level Financial Controls Enforced Against Direct SQL & Service Writes:
--   1. No destructive deletion of historical financial records (receipts,
--      settlement_batches, receipt_allocations) via BEFORE DELETE immutability triggers.
--   2. Hardened BEFORE INSERT OR UPDATE trigger on receipt_allocations:
--        - Fail-closed tenant context verification (app.current_org_id = NEW.organization_id)
--        - Strictly positive allocation amount (> 0 poisha)
--        - New allocations must start in ACTIVE status
--        - Immutable allocation linkage (cannot move org, receipt, batch, or allocator)
--        - Terminal REVERSED status (cannot reactivate or modify reversed allocations)
--        - Fast parent validation (RECORDED receipt, same courier, positive batch)
--   3. Authoritative AFTER INSERT OR UPDATE trigger on receipt_allocations:
--        - Deterministic global parent lock acquisition order:
--            1) public.receipts (UPDATE row_version = row_version + 1)
--            2) public.settlement_batches (UPDATE row_version = row_version + 1)
--        - Physical parent version bump ensures concurrent REPEATABLE READ and
--          SERIALIZABLE transactions with stale snapshots fail immediately with
--          SQLSTATE 40001 even in mixed READ COMMITTED + snapshot isolation workloads.
--        - Post-lock NUMERIC aggregate SUM checks (overflow-safe) covering single-row
--          and multi-row INSERT/UPDATE operations:
--            SUM(active allocations for receipt) <= receipt.amount_poisha
--            SUM(active allocations for batch)   <= batch.courier_reported_settlement_poisha
--   4. Hardened AFTER UPDATE triggers on public.receipts and public.settlement_batches:
--        - Reject reducing receipt.amount_poisha below active allocated balance
--        - Reject reducing batch.courier_reported_settlement_poisha below active
--          allocated balance or to non-positive values while active allocations exist
--        - Reject changing organization_id, changing courier_id while active allocations
--          exist, reversing a receipt while active allocations exist, or reactivating
--          a REVERSED receipt
--   5. Narrowly scoped SECURITY DEFINER financial write gateway:
--        public.app_allocate_receipt_to_batch(...)
--      Re-verifies transaction-scoped tenant context, verified auth user, active mapped
--      domain user, active organization, active membership, and RBAC permission
--      (OWNER, ADMIN, FINANCE only; OPERATIONS and VIEWER rejected), locks parents
--      deterministically, inserts allocation, updates batch status, and writes an
--      atomic immutable audit_logs entry.
--
-- Role Provisioning & Ownership Order:
--   After applying migrations 0008 and 0009 as `clearcod_owner`, run:
--     node scripts/db-provision-financial-role.ts
--   to provision the dedicated NOLOGIN, NOSUPERUSER, NOBYPASSRLS role
--   `clearcod_financial_definer`, transfer ownership of the SECURITY DEFINER trigger
--   functions and gateway function, grant minimal column-level privileges, and keep
--   PUBLIC, clearcod_auth, and clearcod_app revoked from executing the financial
--   write gateway during Step 07A.

-- ---------------------------------------------------------------------------
-- 1. Prevent destructive financial deletion (receipts, batches, allocations)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_financial_record_deletion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'FINANCIAL_DELETE_FORBIDDEN: Historical financial records in % cannot be deleted', TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.prevent_financial_record_deletion() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER receipts_no_delete_trg
  BEFORE DELETE ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

CREATE TRIGGER settlement_batches_no_delete_trg
  BEFORE DELETE ON public.settlement_batches
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

CREATE TRIGGER receipt_allocations_no_delete_trg
  BEFORE DELETE ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Hardened BEFORE INSERT OR UPDATE integrity guard on receipt_allocations
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_receipt_allocation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_receipt_courier_id uuid;
  v_receipt_status text;
  v_batch_courier_id uuid;
  v_batch_reported_poisha bigint;
BEGIN
  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.allocated_poisha IS NULL OR NEW.allocated_poisha <= 0 THEN
    RAISE EXCEPTION 'INVALID_ALLOCATION_AMOUNT: Allocation amount must be strictly positive'
      USING ERRCODE = '22023';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'ALLOCATION_INITIAL_STATUS_INVALID: New allocations must be created with status ACTIVE'
        USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.receipt_id IS DISTINCT FROM OLD.receipt_id
       OR NEW.settlement_batch_id IS DISTINCT FROM OLD.settlement_batch_id
       OR NEW.allocated_by_user_id IS DISTINCT FROM OLD.allocated_by_user_id THEN
      RAISE EXCEPTION 'ALLOCATION_IMMUTABLE_LINK: Cannot move an allocation across organizations, receipts, settlement batches, or allocators'
        USING ERRCODE = 'P0001';
    END IF;

    IF OLD.status = 'REVERSED' THEN
      RAISE EXCEPTION 'ALLOCATION_REACTIVATION_FORBIDDEN: Reversed allocations are terminal historical records and cannot be reactivated or modified'
        USING ERRCODE = 'P0001';
    END IF;

    IF OLD.status = 'ACTIVE'
       AND NEW.status = 'REVERSED'
       AND NEW.allocated_poisha IS DISTINCT FROM OLD.allocated_poisha THEN
      RAISE EXCEPTION 'ALLOCATION_AMOUNT_IMMUTABLE_ON_REVERSAL: Cannot change allocated_poisha when reversing an allocation'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.status = 'ACTIVE' THEN
    SELECT r.courier_id, r.status
      INTO v_receipt_courier_id, v_receipt_status
      FROM public.receipts AS r
     WHERE r.organization_id = NEW.organization_id
       AND r.id = NEW.receipt_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'RECEIPT_NOT_FOUND: Receipt not found within the active organization'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT b.courier_id, b.courier_reported_settlement_poisha
      INTO v_batch_courier_id, v_batch_reported_poisha
      FROM public.settlement_batches AS b
     WHERE b.organization_id = NEW.organization_id
       AND b.id = NEW.settlement_batch_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'BATCH_NOT_FOUND: Settlement batch not found within the active organization'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_receipt_status IS DISTINCT FROM 'RECORDED' THEN
      RAISE EXCEPTION 'RECEIPT_NOT_RECORDED: Cannot create an ACTIVE allocation from a non-RECORDED receipt'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_receipt_courier_id IS DISTINCT FROM v_batch_courier_id THEN
      RAISE EXCEPTION 'COURIER_MISMATCH: Receipt courier_id must match settlement_batch courier_id within the organization'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_batch_reported_poisha <= 0 THEN
      RAISE EXCEPTION 'BATCH_NON_POSITIVE_SETTLEMENT: Cannot allocate positive incoming cash receipt to a settlement batch with non-positive courier_reported_settlement_poisha'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_receipt_allocation_integrity() FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Authoritative AFTER INSERT OR UPDATE balance & lock guard on allocations
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_receipt_allocation_balances()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_receipt_courier_id uuid;
  v_receipt_amount_poisha bigint;
  v_receipt_status text;
  v_batch_courier_id uuid;
  v_batch_reported_poisha bigint;
  v_receipt_active_sum numeric;
  v_batch_active_sum numeric;
BEGIN
  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  -- Global deterministic lock order:
  --   1) Lock & version-bump public.receipts FIRST
  --   2) Lock & version-bump public.settlement_batches SECOND
  -- Updating row_version physically versions both parent tuples so any concurrent
  -- REPEATABLE READ or SERIALIZABLE transaction with a stale snapshot immediately
  -- fails with SQLSTATE 40001 (even against READ COMMITTED writers).
  UPDATE public.receipts AS r
     SET row_version = r.row_version + 1
   WHERE r.organization_id = NEW.organization_id
     AND r.id = NEW.receipt_id
   RETURNING r.courier_id, r.amount_poisha, r.status
        INTO v_receipt_courier_id, v_receipt_amount_poisha, v_receipt_status;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND: Receipt not found within the active organization'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.settlement_batches AS b
     SET row_version = b.row_version + 1
   WHERE b.organization_id = NEW.organization_id
     AND b.id = NEW.settlement_batch_id
   RETURNING b.courier_id, b.courier_reported_settlement_poisha
        INTO v_batch_courier_id, v_batch_reported_poisha;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BATCH_NOT_FOUND: Settlement batch not found within the active organization'
      USING ERRCODE = 'P0001';
  END IF;

  -- Re-validate invariants AFTER holding both parent locks
  IF NEW.status = 'ACTIVE' THEN
    IF v_receipt_status IS DISTINCT FROM 'RECORDED' THEN
      RAISE EXCEPTION 'RECEIPT_NOT_RECORDED: Only RECORDED receipts can hold active allocations'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_receipt_courier_id IS DISTINCT FROM v_batch_courier_id THEN
      RAISE EXCEPTION 'COURIER_MISMATCH: Receipt courier_id must match settlement_batch courier_id within the organization'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_batch_reported_poisha <= 0 THEN
      RAISE EXCEPTION 'BATCH_NON_POSITIVE_SETTLEMENT: Cannot allocate incoming cash receipt to a non-positive settlement batch'
        USING ERRCODE = 'P0001';
    END IF;

    -- Overflow-safe NUMERIC aggregation across ALL active rows visible after locking
    SELECT COALESCE(SUM(a.allocated_poisha), 0)::numeric
      INTO v_receipt_active_sum
      FROM public.receipt_allocations AS a
     WHERE a.organization_id = NEW.organization_id
       AND a.receipt_id = NEW.receipt_id
       AND a.status = 'ACTIVE';

    IF v_receipt_active_sum > v_receipt_amount_poisha::numeric THEN
      RAISE EXCEPTION 'RECEIPT_OVER_ALLOCATION: Active allocations exceed receipt amount_poisha'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(SUM(a.allocated_poisha), 0)::numeric
      INTO v_batch_active_sum
      FROM public.receipt_allocations AS a
     WHERE a.organization_id = NEW.organization_id
       AND a.settlement_batch_id = NEW.settlement_batch_id
       AND a.status = 'ACTIVE';

    IF v_batch_active_sum > v_batch_reported_poisha::numeric THEN
      RAISE EXCEPTION 'BATCH_OVER_ALLOCATION: Active allocations exceed settlement batch courier_reported_settlement_poisha'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_receipt_allocation_balances() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER receipt_allocations_balance_guard_trg
  AFTER INSERT OR UPDATE ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_receipt_allocation_balances();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Parent mutation guards on public.receipts and public.settlement_batches
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_receipt_mutation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_active_count bigint;
  v_active_sum numeric;
BEGIN
  -- Fast path for internal row_version bumps with unchanged financial fields
  IF NEW.organization_id = OLD.organization_id
     AND NEW.courier_id = OLD.courier_id
     AND NEW.amount_poisha = OLD.amount_poisha
     AND NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;

  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'RECEIPT_ORG_IMMUTABLE: Receipt organization_id cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status = 'REVERSED' THEN
    RAISE EXCEPTION 'RECEIPT_REACTIVATION_FORBIDDEN: Reversed receipts are terminal historical records and cannot be reactivated or modified'
      USING ERRCODE = 'P0001';
  END IF;

  -- Exclusive row lock on public.receipts is already held by this UPDATE statement
  SELECT count(*)::bigint, COALESCE(SUM(a.allocated_poisha), 0)::numeric
    INTO v_active_count, v_active_sum
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = NEW.organization_id
     AND a.receipt_id = NEW.id
     AND a.status = 'ACTIVE';

  IF v_active_count > 0 THEN
    IF NEW.courier_id IS DISTINCT FROM OLD.courier_id THEN
      RAISE EXCEPTION 'RECEIPT_COURIER_CHANGE_FORBIDDEN: Cannot change receipt courier_id while active allocations exist'
        USING ERRCODE = 'P0001';
    END IF;

    IF NEW.status IS DISTINCT FROM 'RECORDED' THEN
      RAISE EXCEPTION 'RECEIPT_STATUS_CHANGE_FORBIDDEN: Cannot reverse or deactivate a receipt while active allocations exist'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_active_sum > NEW.amount_poisha::numeric THEN
      RAISE EXCEPTION 'RECEIPT_AMOUNT_BELOW_ALLOCATED: Receipt amount_poisha cannot be reduced below active allocated balance'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_receipt_mutation_integrity() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER receipts_financial_integrity_trg
  AFTER UPDATE ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_receipt_mutation_integrity();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.enforce_settlement_batch_mutation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_active_count bigint;
  v_active_sum numeric;
BEGIN
  -- Fast path for status/row_version/notes updates with unchanged financial bounds
  IF NEW.organization_id = OLD.organization_id
     AND NEW.courier_id = OLD.courier_id
     AND NEW.courier_reported_settlement_poisha = OLD.courier_reported_settlement_poisha THEN
    RETURN NULL;
  END IF;

  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'BATCH_ORG_IMMUTABLE: Settlement batch organization_id cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  -- Exclusive row lock on public.settlement_batches is already held by this UPDATE statement
  SELECT count(*)::bigint, COALESCE(SUM(a.allocated_poisha), 0)::numeric
    INTO v_active_count, v_active_sum
    FROM public.receipt_allocations AS a
   WHERE a.organization_id = NEW.organization_id
     AND a.settlement_batch_id = NEW.id
     AND a.status = 'ACTIVE';

  IF v_active_count > 0 THEN
    IF NEW.courier_id IS DISTINCT FROM OLD.courier_id THEN
      RAISE EXCEPTION 'BATCH_COURIER_CHANGE_FORBIDDEN: Cannot change settlement batch courier_id while active allocations exist'
        USING ERRCODE = 'P0001';
    END IF;

    IF NEW.courier_reported_settlement_poisha <= 0 THEN
      RAISE EXCEPTION 'BATCH_NON_POSITIVE_WITH_ACTIVE_ALLOCATIONS: Settlement batch with active allocations must retain a positive courier_reported_settlement_poisha'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_active_sum > NEW.courier_reported_settlement_poisha::numeric THEN
      RAISE EXCEPTION 'BATCH_BALANCE_BELOW_ALLOCATED: Settlement batch courier_reported_settlement_poisha cannot be reduced below active allocated balance'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_settlement_batch_mutation_integrity() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER settlement_batches_financial_integrity_trg
  AFTER UPDATE ON public.settlement_batches
  FOR EACH ROW EXECUTE FUNCTION public.enforce_settlement_batch_mutation_integrity();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. Narrowly Scoped Secure Financial Write Gateway (Receipt Allocation)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_allocate_receipt_to_batch(
  p_auth_user_id text,
  p_organization_id uuid,
  p_receipt_id uuid,
  p_settlement_batch_id uuid,
  p_allocated_poisha bigint,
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
  batch_status text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_org_id uuid;
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_membership_status text;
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

  -- 2. Verify authenticated identity and verified email status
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

  -- 3. Verify active organization, active membership, and financial RBAC permission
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
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: receipts:write permission is required'
      USING ERRCODE = '42501';
  END IF;

  -- 4. Acquire deterministic row locks (receipts FIRST, settlement_batches SECOND)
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

  -- 6. Atomic allocation insert (guarded by database triggers), batch status update, and audit log
  INSERT INTO public.receipt_allocations (
    organization_id,
    receipt_id,
    settlement_batch_id,
    allocated_poisha,
    allocated_by_user_id,
    status
  )
  VALUES (
    p_organization_id,
    p_receipt_id,
    p_settlement_batch_id,
    p_allocated_poisha,
    v_actor_user_id,
    'ACTIVE'
  )
  RETURNING id INTO v_allocation_id;

  v_receipt_allocated_after := (v_receipt_allocated_before + p_allocated_poisha::numeric)::bigint;
  v_batch_allocated_after := (v_batch_allocated_before + p_allocated_poisha::numeric)::bigint;

  IF v_batch_allocated_after = v_batch_reported_poisha THEN
    v_new_batch_status := 'CONFIRMED';
  ELSE
    v_new_batch_status := 'PARTIALLY_CONFIRMED';
  END IF;

  UPDATE public.settlement_batches AS b
     SET status = v_new_batch_status
   WHERE b.organization_id = p_organization_id
     AND b.id = p_settlement_batch_id;

  INSERT INTO public.audit_logs (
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
      'batchAwaitingConfirmationPoisha', (v_batch_reported_poisha - v_batch_allocated_after)::text
    )
  )
  RETURNING id INTO v_audit_log_id;

  RETURN QUERY
    SELECT
      v_allocation_id,
      v_audit_log_id,
      p_allocated_poisha,
      v_receipt_allocated_after,
      (v_receipt_amount_poisha - v_receipt_allocated_after),
      v_batch_allocated_after,
      (v_batch_reported_poisha - v_batch_allocated_after),
      v_new_batch_status;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_allocate_receipt_to_batch(text, uuid, uuid, uuid, bigint, text) FROM PUBLIC;
