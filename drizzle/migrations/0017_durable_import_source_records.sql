-- ClearCOD Durable CSV Import Metadata & Normalized Source Rows Migration (0017)
--
-- Extends public.import_records with adapter provenance, preview fingerprint,
-- byte size, and actor-bound durable idempotency metadata.
-- Introduces public.import_source_rows for immutable, tenant-scoped,
-- courier-reported source evidence with FORCE RLS and cross-file
-- business-event uniqueness.

-- ---------------------------------------------------------------------------
-- 1. Extend public.import_records with durable provenance & idempotency
-- ---------------------------------------------------------------------------
ALTER TABLE public.import_records
  ADD COLUMN adapter_id text,
  ADD COLUMN adapter_version text,
  ADD COLUMN preview_fingerprint char(64),
  ADD COLUMN byte_size integer,
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_actor_user_id uuid,
  ADD COLUMN idempotency_payload_hash char(64),
  ADD COLUMN idempotency_response jsonb;--> statement-breakpoint

ALTER TABLE public.import_records
  ADD CONSTRAINT import_records_org_idemp_actor_fk
  FOREIGN KEY (organization_id, idempotency_actor_user_id)
  REFERENCES public.organization_memberships (organization_id, user_id)
  ON DELETE RESTRICT;--> statement-breakpoint

CREATE UNIQUE INDEX import_records_org_type_idemp_uidx
  ON public.import_records USING btree (organization_id, import_type, idempotency_key)
  WHERE idempotency_key IS NOT NULL;--> statement-breakpoint

CREATE INDEX import_records_org_courier_created_idx
  ON public.import_records USING btree (organization_id, courier_id, created_at);--> statement-breakpoint

ALTER TABLE public.import_records
  ADD CONSTRAINT import_records_adapter_id_len_chk
  CHECK (adapter_id IS NULL OR length(trim(adapter_id)) BETWEEN 1 AND 64);--> statement-breakpoint

ALTER TABLE public.import_records
  ADD CONSTRAINT import_records_adapter_version_len_chk
  CHECK (adapter_version IS NULL OR length(trim(adapter_version)) BETWEEN 1 AND 32);--> statement-breakpoint

ALTER TABLE public.import_records
  ADD CONSTRAINT import_records_preview_fp_fmt_chk
  CHECK (preview_fingerprint IS NULL OR preview_fingerprint ~ '^[a-f0-9]{64}$');--> statement-breakpoint

ALTER TABLE public.import_records
  ADD CONSTRAINT import_records_byte_size_non_neg_chk
  CHECK (byte_size IS NULL OR byte_size >= 0);--> statement-breakpoint

ALTER TABLE public.import_records
  ADD CONSTRAINT import_records_idemp_key_fmt_chk
  CHECK (
    idempotency_key IS NULL
    OR (length(trim(idempotency_key)) BETWEEN 8 AND 128 AND idempotency_key ~ '^[A-Za-z0-9._:-]+$')
  );--> statement-breakpoint

ALTER TABLE public.import_records
  ADD CONSTRAINT import_records_idemp_triple_chk
  CHECK (
    (idempotency_key IS NULL AND idempotency_actor_user_id IS NULL AND idempotency_payload_hash IS NULL)
    OR (
      idempotency_key IS NOT NULL
      AND idempotency_actor_user_id IS NOT NULL
      AND idempotency_payload_hash ~ '^[a-f0-9]{64}$'
    )
  );--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Create tenant-scoped public.import_source_rows (courier-reported evidence)
-- ---------------------------------------------------------------------------
CREATE TABLE public.import_source_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  import_record_id uuid NOT NULL,
  courier_id uuid NOT NULL,
  matched_shipment_id uuid NOT NULL,
  imported_by_user_id uuid NOT NULL,
  adapter_id text NOT NULL,
  adapter_version text NOT NULL,
  source_row_number integer NOT NULL,
  statement_ref text NOT NULL,
  consignment_ref text NOT NULL,
  merchant_account_ref text,
  reported_status text NOT NULL,
  status_date date NOT NULL,
  settlement_date date NOT NULL,
  period_start date,
  period_end date,
  currency_code char(3) NOT NULL DEFAULT 'BDT',
  courier_reported_gross_cod_poisha bigint NOT NULL,
  courier_reported_delivery_fee_poisha bigint NOT NULL,
  courier_reported_return_fee_poisha bigint NOT NULL,
  courier_reported_other_fee_poisha bigint,
  courier_reported_adjustment_poisha bigint,
  courier_reported_net_settlement_poisha bigint NOT NULL,
  business_event_key char(64) NOT NULL,
  normalized_payload_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT import_source_rows_org_id_uq
    UNIQUE (organization_id, id),
  CONSTRAINT import_source_rows_org_import_rownum_uq
    UNIQUE (organization_id, import_record_id, source_row_number),
  CONSTRAINT import_source_rows_org_import_shipment_uq
    UNIQUE (organization_id, import_record_id, matched_shipment_id),
  CONSTRAINT import_source_rows_org_courier_event_uq
    UNIQUE (organization_id, courier_id, business_event_key),

  CONSTRAINT import_source_rows_org_import_fk
    FOREIGN KEY (organization_id, import_record_id)
    REFERENCES public.import_records (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT import_source_rows_org_courier_fk
    FOREIGN KEY (organization_id, courier_id)
    REFERENCES public.couriers (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT import_source_rows_org_shipment_fk
    FOREIGN KEY (organization_id, matched_shipment_id)
    REFERENCES public.shipments (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT import_source_rows_org_importer_fk
    FOREIGN KEY (organization_id, imported_by_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,

  CONSTRAINT import_source_rows_adapter_id_len_chk
    CHECK (length(trim(adapter_id)) BETWEEN 1 AND 64),
  CONSTRAINT import_source_rows_adapter_ver_len_chk
    CHECK (length(trim(adapter_version)) BETWEEN 1 AND 32),
  CONSTRAINT import_source_rows_rownum_chk
    CHECK (source_row_number >= 2),
  CONSTRAINT import_source_rows_statement_len_chk
    CHECK (length(trim(statement_ref)) BETWEEN 1 AND 80),
  CONSTRAINT import_source_rows_consignment_len_chk
    CHECK (length(trim(consignment_ref)) BETWEEN 1 AND 80),
  CONSTRAINT import_source_rows_merchant_ref_len_chk
    CHECK (merchant_account_ref IS NULL OR length(trim(merchant_account_ref)) BETWEEN 1 AND 80),
  CONSTRAINT import_source_rows_status_chk
    CHECK (reported_status IN ('DISPATCHED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED')),
  CONSTRAINT import_source_rows_period_order_chk
    CHECK (period_start IS NULL OR period_end IS NULL OR period_end >= period_start),
  CONSTRAINT import_source_rows_currency_bdt_chk
    CHECK (currency_code = 'BDT'),
  CONSTRAINT import_source_rows_gross_non_neg_chk
    CHECK (courier_reported_gross_cod_poisha >= 0),
  CONSTRAINT import_source_rows_delivery_non_neg_chk
    CHECK (courier_reported_delivery_fee_poisha >= 0),
  CONSTRAINT import_source_rows_return_non_neg_chk
    CHECK (courier_reported_return_fee_poisha >= 0),
  CONSTRAINT import_source_rows_other_non_neg_chk
    CHECK (courier_reported_other_fee_poisha IS NULL OR courier_reported_other_fee_poisha >= 0),
  CONSTRAINT import_source_rows_event_key_fmt_chk
    CHECK (business_event_key ~ '^[a-f0-9]{64}$'),
  CONSTRAINT import_source_rows_payload_hash_fmt_chk
    CHECK (normalized_payload_hash ~ '^[a-f0-9]{64}$')
);--> statement-breakpoint

CREATE INDEX import_source_rows_org_import_row_idx
  ON public.import_source_rows USING btree (organization_id, import_record_id, source_row_number);--> statement-breakpoint

CREATE INDEX import_source_rows_org_courier_shipment_idx
  ON public.import_source_rows USING btree (organization_id, courier_id, matched_shipment_id);--> statement-breakpoint

CREATE INDEX import_source_rows_org_courier_consignment_lower_idx
  ON public.import_source_rows USING btree (organization_id, courier_id, lower(trim(consignment_ref)));--> statement-breakpoint

CREATE INDEX import_source_rows_org_created_idx
  ON public.import_source_rows USING btree (organization_id, created_at);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. ENABLE + FORCE RLS and least-privilege SELECT-only runtime grant
-- ---------------------------------------------------------------------------
ALTER TABLE public.import_source_rows ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.import_source_rows FORCE ROW LEVEL SECURITY;--> statement-breakpoint

CREATE POLICY tenant_isolation_import_source_rows
  ON public.import_source_rows
  AS PERMISSIVE
  FOR ALL
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

REVOKE ALL ON TABLE public.import_source_rows FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_auth') THEN
    REVOKE ALL ON TABLE public.import_source_rows FROM clearcod_auth;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_app') THEN
    REVOKE ALL ON TABLE public.import_source_rows FROM clearcod_app;
    GRANT SELECT ON TABLE public.import_source_rows TO clearcod_app;
  END IF;
END
$$;
