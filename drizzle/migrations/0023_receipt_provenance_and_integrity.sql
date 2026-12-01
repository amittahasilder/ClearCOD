-- ClearCOD Receipt Provenance, Synthetic Isolation & Immutability Migration (0023)
--
-- Reuses public.receipts (zero new tables):
--   1. Immutable provenance classification consistent with Step 10A:
--        LEGACY_UNCLASSIFIED (default; historical rows remain unclassified, NEVER relabeled real)
--        SYNTHETIC_TEST      (created exclusively by app_create_synthetic_receipt)
--   2. Optional non-sensitive transaction_ref and durable actor-bound idempotency columns.
--   3. Immutability trigger: SYNTHETIC_TEST receipts are frozen permanently; provenance
--      columns are frozen for all receipts. (DELETE is already blocked by receipts_no_delete_trg.)
--   4. Allocation isolation trigger: receipt_allocations cannot reference a SYNTHETIC_TEST
--      receipt at the database level (preserving the Step 10A synthetic settlement block as well).

-- ---------------------------------------------------------------------------
-- 1. Extend public.receipts with provenance, transaction_ref & idempotency
-- ---------------------------------------------------------------------------
ALTER TABLE public.receipts
  ADD COLUMN provenance_class text NOT NULL DEFAULT 'LEGACY_UNCLASSIFIED',
  ADD COLUMN eligible_for_real_allocation boolean NOT NULL DEFAULT false,
  ADD COLUMN transaction_ref text,
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_actor_user_id uuid,
  ADD COLUMN idempotency_payload_hash char(64),
  ADD COLUMN idempotency_response jsonb;--> statement-breakpoint

ALTER TABLE public.receipts
  ADD CONSTRAINT receipts_provenance_class_chk
    CHECK (provenance_class IN ('LEGACY_UNCLASSIFIED', 'SYNTHETIC_TEST')),
  ADD CONSTRAINT receipts_synthetic_not_real_chk
    CHECK (NOT (provenance_class = 'SYNTHETIC_TEST' AND eligible_for_real_allocation)),
  ADD CONSTRAINT receipts_legacy_not_verified_chk
    CHECK (provenance_class <> 'LEGACY_UNCLASSIFIED' OR eligible_for_real_allocation = false),
  ADD CONSTRAINT receipts_transaction_ref_len_chk
    CHECK (transaction_ref IS NULL OR length(trim(transaction_ref)) BETWEEN 1 AND 80),
  ADD CONSTRAINT receipts_note_len_chk
    CHECK (length(note) <= 500),
  ADD CONSTRAINT receipts_org_idemp_actor_fk
    FOREIGN KEY (organization_id, idempotency_actor_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT receipts_idemp_key_fmt_chk
    CHECK (
      idempotency_key IS NULL
      OR (length(trim(idempotency_key)) BETWEEN 8 AND 128 AND idempotency_key ~ '^[A-Za-z0-9._:-]+$')
    ),
  ADD CONSTRAINT receipts_idemp_hash_fmt_chk
    CHECK (idempotency_payload_hash IS NULL OR idempotency_payload_hash ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT receipts_synthetic_evidence_chk
    CHECK (
      provenance_class <> 'SYNTHETIC_TEST'
      OR (
        idempotency_key IS NOT NULL
        AND idempotency_actor_user_id IS NOT NULL
        AND idempotency_payload_hash IS NOT NULL
        AND idempotency_response IS NOT NULL
      )
    );--> statement-breakpoint

CREATE UNIQUE INDEX receipts_org_idemp_uidx
  ON public.receipts USING btree (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;--> statement-breakpoint

CREATE INDEX receipts_org_provenance_date_idx
  ON public.receipts USING btree (organization_id, provenance_class, received_date DESC);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Immutability trigger on public.receipts
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_receipt_provenance_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.provenance_class = 'SYNTHETIC_TEST' THEN
    RAISE EXCEPTION 'SYNTHETIC_RECEIPT_IMMUTABLE: Synthetic test receipts are frozen and cannot be modified or reversed in Step 10B'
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

REVOKE ALL ON FUNCTION public.enforce_receipt_provenance_immutability() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER receipts_provenance_immutability_trg
  BEFORE UPDATE ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_receipt_provenance_immutability();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Allocation isolation: no receipt_allocations row may reference a SYNTHETIC_TEST receipt
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_synthetic_receipt_not_allocatable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_provenance text;
BEGIN
  SELECT r.provenance_class
    INTO v_provenance
    FROM public.receipts AS r
   WHERE r.organization_id = NEW.organization_id
     AND r.id = NEW.receipt_id;

  IF v_provenance IS NOT NULL AND v_provenance <> 'LEGACY_UNCLASSIFIED' THEN
    RAISE EXCEPTION 'SYNTHETIC_RECEIPT_NOT_ALLOCATABLE: Synthetic test receipts cannot be allocated to any settlement batch'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_synthetic_receipt_not_allocatable() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER receipt_allocations_synthetic_receipt_block_trg
  BEFORE INSERT ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_synthetic_receipt_not_allocatable();
