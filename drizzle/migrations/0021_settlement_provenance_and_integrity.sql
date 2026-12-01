-- ClearCOD Settlement Provenance, Synthetic Isolation & Source-Event Integrity Migration (0021)
--
-- Reuses public.settlement_batches and public.settlement_items (no new tables).
--
--   1. Provenance classification on settlement_batches / settlement_items:
--        LEGACY_UNCLASSIFIED  (default; every pre-existing record keeps this label and is
--                              NEVER relabelled as verified real financial data)
--        SYNTHETIC_TEST       (created only by the Step 10A gateway from an immutable snapshot)
--   2. Immutable source evidence pointers (snapshot run, result row, import source row,
--      business event key) and exact BIGINT expected / signed variance columns.
--   3. Database-enforced source-event uniqueness across ALL settlement batches:
--        UNIQUE (organization_id, courier_id, business_event_key)
--   4. Durable actor-bound idempotency columns on settlement_batches.
--   5. Immutability triggers: synthetic batches/items are frozen; provenance columns are frozen
--      for every row.
--   6. Allocation isolation trigger: receipt allocations to SYNTHETIC_TEST batches are rejected
--      by PostgreSQL itself (Steps 10B/10C will introduce the isolated workflow).
--
-- The gateway function is created in 0022. The NOLOGIN definer role, ownership transfer and
-- column-level grants are applied by scripts/db-provision-settlement-role.ts.

-- ---------------------------------------------------------------------------
-- 1. settlement_batches: provenance, evidence, idempotency
-- ---------------------------------------------------------------------------
ALTER TABLE public.settlement_batches
  ADD COLUMN provenance_class text NOT NULL DEFAULT 'LEGACY_UNCLASSIFIED',
  ADD COLUMN eligible_for_real_settlement boolean NOT NULL DEFAULT false,
  ADD COLUMN source_reconciliation_run_id uuid,
  ADD COLUMN created_by_user_id uuid,
  ADD COLUMN item_count integer,
  ADD COLUMN expected_settlement_poisha bigint,
  ADD COLUMN signed_variance_poisha bigint,
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_actor_user_id uuid,
  ADD COLUMN idempotency_payload_hash char(64),
  ADD COLUMN idempotency_response jsonb;--> statement-breakpoint

ALTER TABLE public.settlement_batches
  ADD CONSTRAINT settlement_batches_provenance_class_chk
    CHECK (provenance_class IN ('LEGACY_UNCLASSIFIED', 'SYNTHETIC_TEST')),
  ADD CONSTRAINT settlement_batches_synthetic_not_real_chk
    CHECK (NOT (provenance_class = 'SYNTHETIC_TEST' AND eligible_for_real_settlement)),
  ADD CONSTRAINT settlement_batches_legacy_not_verified_chk
    CHECK (provenance_class <> 'LEGACY_UNCLASSIFIED' OR eligible_for_real_settlement = false),
  ADD CONSTRAINT settlement_batches_org_id_provenance_uq
    UNIQUE (organization_id, id, provenance_class),
  ADD CONSTRAINT settlement_batches_org_source_run_fk
    FOREIGN KEY (organization_id, source_reconciliation_run_id)
    REFERENCES public.reconciliation_runs (organization_id, id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT settlement_batches_org_creator_fk
    FOREIGN KEY (organization_id, created_by_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT settlement_batches_org_idemp_actor_fk
    FOREIGN KEY (organization_id, idempotency_actor_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT settlement_batches_item_count_chk
    CHECK (item_count IS NULL OR item_count >= 1),
  ADD CONSTRAINT settlement_batches_idemp_key_fmt_chk
    CHECK (
      idempotency_key IS NULL
      OR (length(trim(idempotency_key)) BETWEEN 8 AND 128 AND idempotency_key ~ '^[A-Za-z0-9._:-]+$')
    ),
  ADD CONSTRAINT settlement_batches_idemp_hash_fmt_chk
    CHECK (idempotency_payload_hash IS NULL OR idempotency_payload_hash ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT settlement_batches_synthetic_evidence_chk
    CHECK (
      provenance_class <> 'SYNTHETIC_TEST'
      OR (
        source_reconciliation_run_id IS NOT NULL
        AND created_by_user_id IS NOT NULL
        AND item_count IS NOT NULL
        AND expected_settlement_poisha IS NOT NULL
        AND signed_variance_poisha IS NOT NULL
        AND idempotency_key IS NOT NULL
        AND idempotency_actor_user_id IS NOT NULL
        AND idempotency_payload_hash IS NOT NULL
        AND idempotency_response IS NOT NULL
        AND import_record_id IS NOT NULL
      )
    ),
  ADD CONSTRAINT settlement_batches_synthetic_variance_chk
    CHECK (
      provenance_class <> 'SYNTHETIC_TEST'
      OR (
        expected_settlement_poisha::numeric - courier_reported_settlement_poisha::numeric
        = signed_variance_poisha::numeric
      )
    );--> statement-breakpoint

CREATE UNIQUE INDEX settlement_batches_org_idemp_uidx
  ON public.settlement_batches USING btree (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;--> statement-breakpoint

CREATE UNIQUE INDEX settlement_batches_org_source_run_uidx
  ON public.settlement_batches USING btree (organization_id, source_reconciliation_run_id)
  WHERE source_reconciliation_run_id IS NOT NULL;--> statement-breakpoint

CREATE INDEX settlement_batches_org_provenance_stmt_idx
  ON public.settlement_batches USING btree (organization_id, provenance_class, statement_date DESC);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. settlement_items: provenance + immutable source evidence
-- ---------------------------------------------------------------------------
ALTER TABLE public.settlement_items
  ADD COLUMN provenance_class text NOT NULL DEFAULT 'LEGACY_UNCLASSIFIED',
  ADD COLUMN courier_id uuid,
  ADD COLUMN business_event_key char(64),
  ADD COLUMN reconciliation_result_row_id uuid,
  ADD COLUMN import_source_row_id uuid,
  ADD COLUMN expected_net_poisha bigint,
  ADD COLUMN signed_variance_poisha bigint;--> statement-breakpoint

ALTER TABLE public.settlement_items
  ADD CONSTRAINT settlement_items_provenance_class_chk
    CHECK (provenance_class IN ('LEGACY_UNCLASSIFIED', 'SYNTHETIC_TEST')),
  ADD CONSTRAINT settlement_items_org_batch_provenance_fk
    FOREIGN KEY (organization_id, settlement_batch_id, provenance_class)
    REFERENCES public.settlement_batches (organization_id, id, provenance_class)
    ON DELETE RESTRICT,
  ADD CONSTRAINT settlement_items_org_courier_fk
    FOREIGN KEY (organization_id, courier_id)
    REFERENCES public.couriers (organization_id, id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT settlement_items_org_result_row_fk
    FOREIGN KEY (organization_id, reconciliation_result_row_id)
    REFERENCES public.reconciliation_result_rows (organization_id, id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT settlement_items_org_source_row_fk
    FOREIGN KEY (organization_id, import_source_row_id)
    REFERENCES public.import_source_rows (organization_id, id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT settlement_items_event_key_fmt_chk
    CHECK (business_event_key IS NULL OR business_event_key ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT settlement_items_synthetic_evidence_chk
    CHECK (
      provenance_class <> 'SYNTHETIC_TEST'
      OR (
        courier_id IS NOT NULL
        AND business_event_key IS NOT NULL
        AND reconciliation_result_row_id IS NOT NULL
        AND import_source_row_id IS NOT NULL
        AND expected_net_poisha IS NOT NULL
        AND signed_variance_poisha IS NOT NULL
        AND courier_reported_net_poisha IS NOT NULL
      )
    ),
  ADD CONSTRAINT settlement_items_synthetic_net_chk
    CHECK (
      provenance_class <> 'SYNTHETIC_TEST'
      OR (
        expected_cod_poisha::numeric
          - expected_delivery_charge_poisha::numeric
          - expected_return_charge_poisha::numeric
          - expected_other_charge_poisha::numeric
          + expected_adjustment_poisha::numeric
        = expected_net_poisha::numeric
        AND expected_net_poisha::numeric - courier_reported_net_poisha::numeric
        = signed_variance_poisha::numeric
      )
    );--> statement-breakpoint

-- Database-enforced cross-batch source-event uniqueness (one business event, one settlement item).
CREATE UNIQUE INDEX settlement_items_org_courier_event_uidx
  ON public.settlement_items USING btree (organization_id, courier_id, business_event_key)
  WHERE business_event_key IS NOT NULL;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Immutability triggers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_settlement_batch_provenance_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.provenance_class = 'SYNTHETIC_TEST' THEN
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

REVOKE ALL ON FUNCTION public.enforce_settlement_batch_provenance_immutability() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER settlement_batches_provenance_immutability_trg
  BEFORE UPDATE ON public.settlement_batches
  FOR EACH ROW EXECUTE FUNCTION public.enforce_settlement_batch_provenance_immutability();--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.enforce_settlement_item_provenance_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.provenance_class = 'SYNTHETIC_TEST' THEN
      RAISE EXCEPTION 'SYNTHETIC_SETTLEMENT_IMMUTABLE: Synthetic test settlement items cannot be deleted'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.provenance_class = 'SYNTHETIC_TEST' THEN
    RAISE EXCEPTION 'SYNTHETIC_SETTLEMENT_IMMUTABLE: Synthetic test settlement items are frozen and cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.provenance_class IS DISTINCT FROM OLD.provenance_class
     OR NEW.courier_id IS DISTINCT FROM OLD.courier_id
     OR NEW.business_event_key IS DISTINCT FROM OLD.business_event_key
     OR NEW.reconciliation_result_row_id IS DISTINCT FROM OLD.reconciliation_result_row_id
     OR NEW.import_source_row_id IS DISTINCT FROM OLD.import_source_row_id
     OR NEW.expected_net_poisha IS DISTINCT FROM OLD.expected_net_poisha
     OR NEW.signed_variance_poisha IS DISTINCT FROM OLD.signed_variance_poisha THEN
    RAISE EXCEPTION 'SETTLEMENT_PROVENANCE_IMMUTABLE: Settlement item provenance and source evidence cannot be altered'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_settlement_item_provenance_immutability() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER settlement_items_provenance_immutability_trg
  BEFORE UPDATE OR DELETE ON public.settlement_items
  FOR EACH ROW EXECUTE FUNCTION public.enforce_settlement_item_provenance_immutability();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Allocation isolation: no receipt allocation may target a SYNTHETIC_TEST batch
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_synthetic_settlement_not_allocatable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_provenance text;
BEGIN
  SELECT b.provenance_class
    INTO v_provenance
    FROM public.settlement_batches AS b
   WHERE b.organization_id = NEW.organization_id
     AND b.id = NEW.settlement_batch_id;

  -- A missing batch is reported by the existing allocation gateways (BATCH_NOT_FOUND);
  -- any provenance other than LEGACY_UNCLASSIFIED is blocked here (fail-closed for new classes).
  IF v_provenance IS NOT NULL AND v_provenance <> 'LEGACY_UNCLASSIFIED' THEN
    RAISE EXCEPTION 'SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE: Synthetic test settlements cannot receive receipt allocations'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_synthetic_settlement_not_allocatable() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER receipt_allocations_synthetic_block_trg
  BEFORE INSERT ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_synthetic_settlement_not_allocatable();
