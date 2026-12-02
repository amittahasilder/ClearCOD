-- ClearCOD Synthetic Allocation Provenance & Mixed-Provenance Isolation Migration (0025)
--
-- Replaces the Step 10A/10B blanket synthetic allocation blocks with reviewed forward-only
-- provenance-matching protections that permit ONLY explicitly authorized SYNTHETIC_TEST <->
-- SYNTHETIC_TEST allocations through public.app_allocate_synthetic_receipt_to_batch(...),
-- while permanently blocking mixed-provenance (SYNTHETIC <-> LEGACY) and direct SQL bypasses:
--
--   1. Adds immutable provenance_class to public.receipt_allocations (default LEGACY_UNCLASSIFIED).
--   2. Adds UNIQUE (organization_id, id, provenance_class) on public.receipts and composite
--      tenant provenance foreign keys on public.receipt_allocations referencing BOTH
--      public.receipts AND public.settlement_batches so mixed-provenance links are impossible
--      even in raw SQL.
--   3. Updates immutability triggers on settlement_batches and receipts so SYNTHETIC_TEST rows
--      remain completely frozen except for allocation row_version/status transitions executed
--      inside the trusted synthetic allocation gateway.
--   4. Updates allocation isolation triggers to enforce strict provenance equality, currency
--      equality, non-real eligibility flags, and gateway-context verification.

-- ---------------------------------------------------------------------------
-- 1. Composite provenance uniqueness on public.receipts & provenance column on receipt_allocations
-- ---------------------------------------------------------------------------
ALTER TABLE public.receipts
  ADD CONSTRAINT receipts_org_id_provenance_uq
    UNIQUE (organization_id, id, provenance_class);--> statement-breakpoint

ALTER TABLE public.receipt_allocations
  ADD COLUMN provenance_class text NOT NULL DEFAULT 'LEGACY_UNCLASSIFIED';--> statement-breakpoint

ALTER TABLE public.receipt_allocations
  ADD CONSTRAINT receipt_allocations_provenance_class_chk
    CHECK (provenance_class IN ('LEGACY_UNCLASSIFIED', 'SYNTHETIC_TEST')),
  ADD CONSTRAINT receipt_allocations_org_receipt_provenance_fk
    FOREIGN KEY (organization_id, receipt_id, provenance_class)
    REFERENCES public.receipts (organization_id, id, provenance_class)
    ON DELETE RESTRICT,
  ADD CONSTRAINT receipt_allocations_org_batch_provenance_fk
    FOREIGN KEY (organization_id, settlement_batch_id, provenance_class)
    REFERENCES public.settlement_batches (organization_id, id, provenance_class)
    ON DELETE RESTRICT;--> statement-breakpoint

CREATE INDEX receipt_allocations_org_provenance_created_idx
  ON public.receipt_allocations USING btree (organization_id, provenance_class, created_at DESC);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Immutable provenance on receipt_allocations updates
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_receipt_allocation_provenance_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.provenance_class = 'SYNTHETIC_TEST' THEN
    RAISE EXCEPTION 'SYNTHETIC_ALLOCATION_IMMUTABLE: Synthetic test receipt allocations cannot be modified or reversed in Step 10C'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.provenance_class IS DISTINCT FROM OLD.provenance_class THEN
    RAISE EXCEPTION 'ALLOCATION_PROVENANCE_IMMUTABLE: Receipt allocation provenance_class cannot be altered'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_receipt_allocation_provenance_immutability() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER receipt_allocations_provenance_immutability_trg
  BEFORE UPDATE ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_receipt_allocation_provenance_immutability();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Refine settlement_batches immutability: SYNTHETIC_TEST frozen except
--    row_version/status/updated_at transitions inside the synthetic allocation gateway
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_settlement_batch_provenance_immutability_v2()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.provenance_class = 'SYNTHETIC_TEST' THEN
    IF pg_catalog.current_setting('clearcod.synthetic_alloc_gateway', true) = '1'
       AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
       AND NEW.courier_id IS NOT DISTINCT FROM OLD.courier_id
       AND NEW.import_record_id IS NOT DISTINCT FROM OLD.import_record_id
       AND NEW.external_batch_ref IS NOT DISTINCT FROM OLD.external_batch_ref
       AND NEW.period_start IS NOT DISTINCT FROM OLD.period_start
       AND NEW.period_end IS NOT DISTINCT FROM OLD.period_end
       AND NEW.statement_date IS NOT DISTINCT FROM OLD.statement_date
       AND NEW.currency_code IS NOT DISTINCT FROM OLD.currency_code
       AND NEW.courier_reported_settlement_poisha IS NOT DISTINCT FROM OLD.courier_reported_settlement_poisha
       AND NEW.notes IS NOT DISTINCT FROM OLD.notes
       AND NEW.provenance_class IS NOT DISTINCT FROM OLD.provenance_class
       AND NEW.eligible_for_real_settlement IS NOT DISTINCT FROM OLD.eligible_for_real_settlement
       AND NEW.source_reconciliation_run_id IS NOT DISTINCT FROM OLD.source_reconciliation_run_id
       AND NEW.created_by_user_id IS NOT DISTINCT FROM OLD.created_by_user_id
       AND NEW.item_count IS NOT DISTINCT FROM OLD.item_count
       AND NEW.expected_settlement_poisha IS NOT DISTINCT FROM OLD.expected_settlement_poisha
       AND NEW.signed_variance_poisha IS NOT DISTINCT FROM OLD.signed_variance_poisha
       AND NEW.idempotency_key IS NOT DISTINCT FROM OLD.idempotency_key
       AND NEW.idempotency_actor_user_id IS NOT DISTINCT FROM OLD.idempotency_actor_user_id
       AND NEW.idempotency_payload_hash IS NOT DISTINCT FROM OLD.idempotency_payload_hash
       AND NEW.idempotency_response IS NOT DISTINCT FROM OLD.idempotency_response
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
       AND NEW.status IN ('OPEN', 'PARTIALLY_CONFIRMED', 'CONFIRMED')
       AND NEW.row_version = OLD.row_version + 1 THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'SYNTHETIC_SETTLEMENT_IMMUTABLE: Synthetic test settlement batches are frozen and cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.provenance_class IS DISTINCT FROM OLD.provenance_class
     OR NEW.eligible_for_real_settlement IS DISTINCT FROM OLD.eligible_for_real_settlement
     OR NEW.source_reconciliation_run_id IS DISTINCT FROM OLD.source_reconciliation_run_id
     OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
     OR NEW.item_count IS DISTINCT FROM OLD.item_count
     OR NEW.expected_settlement_poisha IS DISTINCT FROM OLD.expected_settlement_poisha
     OR NEW.signed_variance_poisha IS DISTINCT FROM OLD.signed_variance_poisha
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_actor_user_id IS DISTINCT FROM OLD.idempotency_actor_user_id
     OR NEW.idempotency_payload_hash IS DISTINCT FROM OLD.idempotency_payload_hash
     OR NEW.idempotency_response IS DISTINCT FROM OLD.idempotency_response THEN
    RAISE EXCEPTION 'SETTLEMENT_PROVENANCE_IMMUTABLE: Settlement provenance classification and source evidence cannot be altered'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_settlement_batch_provenance_immutability_v2() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS settlement_batches_provenance_immutability_trg ON public.settlement_batches;--> statement-breakpoint

CREATE TRIGGER settlement_batches_provenance_immutability_trg
  BEFORE UPDATE ON public.settlement_batches
  FOR EACH ROW EXECUTE FUNCTION public.enforce_settlement_batch_provenance_immutability_v2();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Refine receipts immutability: SYNTHETIC_TEST frozen except row_version + 1
--    inside the synthetic allocation gateway
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_receipt_provenance_immutability_v2()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.provenance_class = 'SYNTHETIC_TEST' THEN
    IF pg_catalog.current_setting('clearcod.synthetic_alloc_gateway', true) = '1'
       AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
       AND NEW.courier_id IS NOT DISTINCT FROM OLD.courier_id
       AND NEW.recorded_by_user_id IS NOT DISTINCT FROM OLD.recorded_by_user_id
       AND NEW.reference IS NOT DISTINCT FROM OLD.reference
       AND NEW.received_date IS NOT DISTINCT FROM OLD.received_date
       AND NEW.currency_code IS NOT DISTINCT FROM OLD.currency_code
       AND NEW.amount_poisha IS NOT DISTINCT FROM OLD.amount_poisha
       AND NEW.payment_channel IS NOT DISTINCT FROM OLD.payment_channel
       AND NEW.status IS NOT DISTINCT FROM OLD.status
       AND NEW.note IS NOT DISTINCT FROM OLD.note
       AND NEW.provenance_class IS NOT DISTINCT FROM OLD.provenance_class
       AND NEW.eligible_for_real_allocation IS NOT DISTINCT FROM OLD.eligible_for_real_allocation
       AND NEW.transaction_ref IS NOT DISTINCT FROM OLD.transaction_ref
       AND NEW.idempotency_key IS NOT DISTINCT FROM OLD.idempotency_key
       AND NEW.idempotency_actor_user_id IS NOT DISTINCT FROM OLD.idempotency_actor_user_id
       AND NEW.idempotency_payload_hash IS NOT DISTINCT FROM OLD.idempotency_payload_hash
       AND NEW.idempotency_response IS NOT DISTINCT FROM OLD.idempotency_response
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
       AND NEW.reversed_at IS NOT DISTINCT FROM OLD.reversed_at
       AND NEW.row_version = OLD.row_version + 1 THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'SYNTHETIC_RECEIPT_IMMUTABLE: Synthetic test receipts are frozen and cannot be modified or reversed'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.provenance_class IS DISTINCT FROM OLD.provenance_class
     OR NEW.eligible_for_real_allocation IS DISTINCT FROM OLD.eligible_for_real_allocation
     OR NEW.transaction_ref IS DISTINCT FROM OLD.transaction_ref
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_actor_user_id IS DISTINCT FROM OLD.idempotency_actor_user_id
     OR NEW.idempotency_payload_hash IS DISTINCT FROM OLD.idempotency_payload_hash
     OR NEW.idempotency_response IS DISTINCT FROM OLD.idempotency_response THEN
    RAISE EXCEPTION 'RECEIPT_PROVENANCE_IMMUTABLE: Receipt provenance classification and idempotency metadata cannot be altered'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_receipt_provenance_immutability_v2() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS receipts_provenance_immutability_trg ON public.receipts;--> statement-breakpoint

CREATE TRIGGER receipts_provenance_immutability_trg
  BEFORE UPDATE ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_receipt_provenance_immutability_v2();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. Replace blanket allocation blocks with strict provenance-matching &
--    gateway-context guards (direct SQL & mixed-provenance stay permanently blocked)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_synthetic_settlement_allocation_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_batch record;
  v_receipt record;
BEGIN
  SELECT b.provenance_class, b.eligible_for_real_settlement, b.currency_code
    INTO v_batch
    FROM public.settlement_batches AS b
   WHERE b.organization_id = NEW.organization_id
     AND b.id = NEW.settlement_batch_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF v_batch.provenance_class <> 'LEGACY_UNCLASSIFIED' THEN
    SELECT r.provenance_class, r.eligible_for_real_allocation, r.currency_code
      INTO v_receipt
      FROM public.receipts AS r
     WHERE r.organization_id = NEW.organization_id
       AND r.id = NEW.receipt_id;

    IF NOT FOUND
       OR v_receipt.provenance_class IS DISTINCT FROM 'SYNTHETIC_TEST'
       OR NEW.provenance_class IS DISTINCT FROM 'SYNTHETIC_TEST'
       OR v_batch.eligible_for_real_settlement IS TRUE
       OR v_receipt.eligible_for_real_allocation IS TRUE
       OR pg_catalog.current_setting('clearcod.synthetic_alloc_gateway', true) IS DISTINCT FROM '1' THEN
      RAISE EXCEPTION 'SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE: Direct or mixed-provenance allocation to a synthetic test settlement batch is forbidden'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_batch.currency_code IS DISTINCT FROM v_receipt.currency_code THEN
      RAISE EXCEPTION 'CURRENCY_MISMATCH: Receipt and settlement batch currencies must match'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_synthetic_settlement_allocation_guard() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS receipt_allocations_synthetic_block_trg ON public.receipt_allocations;--> statement-breakpoint

CREATE TRIGGER receipt_allocations_synthetic_block_trg
  BEFORE INSERT ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_synthetic_settlement_allocation_guard();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.enforce_synthetic_receipt_allocation_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_receipt record;
  v_batch record;
BEGIN
  SELECT r.provenance_class, r.eligible_for_real_allocation, r.currency_code
    INTO v_receipt
    FROM public.receipts AS r
   WHERE r.organization_id = NEW.organization_id
     AND r.id = NEW.receipt_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF v_receipt.provenance_class <> 'LEGACY_UNCLASSIFIED' THEN
    SELECT b.provenance_class, b.eligible_for_real_settlement, b.currency_code
      INTO v_batch
      FROM public.settlement_batches AS b
     WHERE b.organization_id = NEW.organization_id
       AND b.id = NEW.settlement_batch_id;

    IF NOT FOUND
       OR v_batch.provenance_class IS DISTINCT FROM 'SYNTHETIC_TEST'
       OR NEW.provenance_class IS DISTINCT FROM 'SYNTHETIC_TEST'
       OR v_receipt.eligible_for_real_allocation IS TRUE
       OR v_batch.eligible_for_real_settlement IS TRUE
       OR pg_catalog.current_setting('clearcod.synthetic_alloc_gateway', true) IS DISTINCT FROM '1' THEN
      RAISE EXCEPTION 'SYNTHETIC_RECEIPT_NOT_ALLOCATABLE: Direct or mixed-provenance allocation from a synthetic test receipt is forbidden'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_batch.currency_code IS DISTINCT FROM v_receipt.currency_code THEN
      RAISE EXCEPTION 'CURRENCY_MISMATCH: Receipt and settlement batch currencies must match'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_synthetic_receipt_allocation_guard() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER IF EXISTS receipt_allocations_synthetic_receipt_block_trg ON public.receipt_allocations;--> statement-breakpoint

CREATE TRIGGER receipt_allocations_synthetic_receipt_block_trg
  BEFORE INSERT ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_synthetic_receipt_allocation_guard();
