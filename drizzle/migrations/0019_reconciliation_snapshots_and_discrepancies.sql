-- ClearCOD Persistent Reconciliation Snapshots & Discrepancy Review Workflow Migration (0019)
--
-- Introduces four minimal tenant-scoped tables with ENABLE + FORCE RLS,
-- composite tenant foreign keys (ON DELETE RESTRICT), exact BIGINT poisha
-- columns preserving null vs zero, and synthetic-test safety guards:
--   1. public.reconciliation_runs
--   2. public.reconciliation_result_rows (immutable evidence rows)
--   3. public.discrepancy_cases (review workflow state + immutable calculation pointers)
--   4. public.discrepancy_review_events (append-only review history)

-- ---------------------------------------------------------------------------
-- 1. public.reconciliation_runs
-- ---------------------------------------------------------------------------
CREATE TABLE public.reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  import_record_id uuid NOT NULL,
  courier_id uuid NOT NULL,
  created_by_user_id uuid NOT NULL,
  run_number integer NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  superseded_by_run_id uuid,
  superseded_at timestamptz,
  is_synthetic_test boolean NOT NULL DEFAULT true,
  eligible_for_real_settlement boolean NOT NULL DEFAULT false,
  adapter_id text NOT NULL,
  adapter_version text NOT NULL,
  rule_provider_id text NOT NULL,
  rule_version text NOT NULL,
  courier_row_version integer NOT NULL,
  input_fingerprint char(64) NOT NULL,
  currency_code char(3) NOT NULL DEFAULT 'BDT',
  total_source_rows integer NOT NULL,
  unique_business_event_rows integer NOT NULL,
  duplicate_skipped_count integer NOT NULL,
  matched_amount_count integer NOT NULL,
  positive_variance_count integer NOT NULL,
  negative_variance_count integer NOT NULL,
  expected_unavailable_count integer NOT NULL,
  reported_unavailable_count integer NOT NULL,
  review_required_count integer NOT NULL,
  missing_input_count integer NOT NULL,
  reconciled_rows_count integer NOT NULL,
  discrepancy_case_count integer NOT NULL,
  is_complete boolean NOT NULL,
  complete_expected_net_poisha bigint,
  complete_reported_net_poisha bigint,
  complete_signed_variance_poisha bigint,
  partial_included_rows_count integer NOT NULL,
  partial_excluded_rows_count integer NOT NULL,
  partial_expected_net_poisha bigint,
  partial_reported_net_poisha bigint,
  partial_signed_variance_poisha bigint,
  idempotency_key text NOT NULL,
  idempotency_actor_user_id uuid NOT NULL,
  idempotency_payload_hash char(64) NOT NULL,
  idempotency_response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT reconciliation_runs_org_id_uq
    UNIQUE (organization_id, id),
  CONSTRAINT reconciliation_runs_org_import_run_num_uq
    UNIQUE (organization_id, import_record_id, run_number),
  CONSTRAINT reconciliation_runs_org_import_fingerprint_uq
    UNIQUE (organization_id, import_record_id, input_fingerprint),
  CONSTRAINT reconciliation_runs_org_idemp_uq
    UNIQUE (organization_id, idempotency_key),

  CONSTRAINT reconciliation_runs_org_import_fk
    FOREIGN KEY (organization_id, import_record_id)
    REFERENCES public.import_records (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT reconciliation_runs_org_courier_fk
    FOREIGN KEY (organization_id, courier_id)
    REFERENCES public.couriers (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT reconciliation_runs_org_creator_fk
    FOREIGN KEY (organization_id, created_by_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,
  CONSTRAINT reconciliation_runs_org_idemp_actor_fk
    FOREIGN KEY (organization_id, idempotency_actor_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,
  CONSTRAINT reconciliation_runs_org_superseded_by_fk
    FOREIGN KEY (organization_id, superseded_by_run_id)
    REFERENCES public.reconciliation_runs (organization_id, id)
    ON DELETE RESTRICT,

  CONSTRAINT reconciliation_runs_run_num_chk
    CHECK (run_number >= 1),
  CONSTRAINT reconciliation_runs_status_chk
    CHECK (status IN ('ACTIVE', 'SUPERSEDED')),
  CONSTRAINT reconciliation_runs_superseded_consistency_chk
    CHECK (
      (status = 'ACTIVE' AND superseded_by_run_id IS NULL AND superseded_at IS NULL)
      OR (status = 'SUPERSEDED' AND superseded_by_run_id IS NOT NULL AND superseded_at IS NOT NULL AND superseded_by_run_id <> id)
    ),
  CONSTRAINT reconciliation_runs_synthetic_no_real_settlement_chk
    CHECK (NOT (is_synthetic_test AND eligible_for_real_settlement)),
  CONSTRAINT reconciliation_runs_adapter_id_len_chk
    CHECK (length(trim(adapter_id)) BETWEEN 1 AND 64),
  CONSTRAINT reconciliation_runs_adapter_ver_len_chk
    CHECK (length(trim(adapter_version)) BETWEEN 1 AND 32),
  CONSTRAINT reconciliation_runs_rule_provider_len_chk
    CHECK (length(trim(rule_provider_id)) BETWEEN 1 AND 64),
  CONSTRAINT reconciliation_runs_rule_ver_len_chk
    CHECK (length(trim(rule_version)) BETWEEN 1 AND 32),
  CONSTRAINT reconciliation_runs_courier_ver_chk
    CHECK (courier_row_version >= 1),
  CONSTRAINT reconciliation_runs_fingerprint_fmt_chk
    CHECK (input_fingerprint ~ '^[a-f0-9]{64}$'),
  CONSTRAINT reconciliation_runs_currency_bdt_chk
    CHECK (currency_code = 'BDT'),
  CONSTRAINT reconciliation_runs_counts_non_neg_chk
    CHECK (
      total_source_rows >= 1
      AND unique_business_event_rows >= 0
      AND duplicate_skipped_count >= 0
      AND matched_amount_count >= 0
      AND positive_variance_count >= 0
      AND negative_variance_count >= 0
      AND expected_unavailable_count >= 0
      AND reported_unavailable_count >= 0
      AND review_required_count >= 0
      AND missing_input_count >= 0
      AND reconciled_rows_count >= 0
      AND discrepancy_case_count >= 0
      AND partial_included_rows_count >= 0
      AND partial_excluded_rows_count >= 0
    ),
  CONSTRAINT reconciliation_runs_complete_totals_chk
    CHECK (
      (
        is_complete = true
        AND complete_expected_net_poisha IS NOT NULL
        AND complete_reported_net_poisha IS NOT NULL
        AND complete_signed_variance_poisha IS NOT NULL
      )
      OR (
        is_complete = false
        AND complete_expected_net_poisha IS NULL
        AND complete_reported_net_poisha IS NULL
        AND complete_signed_variance_poisha IS NULL
      )
    ),
  CONSTRAINT reconciliation_runs_idemp_key_fmt_chk
    CHECK (length(trim(idempotency_key)) BETWEEN 8 AND 128 AND idempotency_key ~ '^[A-Za-z0-9._:-]+$'),
  CONSTRAINT reconciliation_runs_idemp_hash_fmt_chk
    CHECK (idempotency_payload_hash ~ '^[a-f0-9]{64}$')
);--> statement-breakpoint

CREATE UNIQUE INDEX reconciliation_runs_one_active_per_import_uidx
  ON public.reconciliation_runs USING btree (organization_id, import_record_id)
  WHERE status = 'ACTIVE';--> statement-breakpoint

CREATE INDEX reconciliation_runs_org_created_idx
  ON public.reconciliation_runs USING btree (organization_id, created_at DESC);--> statement-breakpoint

CREATE INDEX reconciliation_runs_org_import_created_idx
  ON public.reconciliation_runs USING btree (organization_id, import_record_id, run_number DESC);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. public.reconciliation_result_rows (append-only immutable evidence)
-- ---------------------------------------------------------------------------
CREATE TABLE public.reconciliation_result_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  reconciliation_run_id uuid NOT NULL,
  import_record_id uuid NOT NULL,
  import_source_row_id uuid NOT NULL,
  matched_shipment_id uuid,
  merchant_order_id uuid,
  matched_shipment_row_version integer,
  merchant_order_row_version integer,
  source_row_number integer NOT NULL,
  business_event_key char(64) NOT NULL,
  statement_ref text NOT NULL,
  consignment_ref text NOT NULL,
  merchant_shipment_status text,
  merchant_data_source text,
  merchant_route_zone text,
  courier_reported_status text NOT NULL,
  status_date date NOT NULL,
  settlement_date date NOT NULL,
  currency_code char(3) NOT NULL DEFAULT 'BDT',
  expected_cod_poisha bigint,
  expected_delivery_fee_poisha bigint,
  expected_return_fee_poisha bigint,
  expected_other_fee_poisha bigint,
  authorized_adjustment_poisha bigint,
  expected_net_poisha bigint,
  courier_reported_gross_cod_poisha bigint,
  courier_reported_delivery_fee_poisha bigint,
  courier_reported_return_fee_poisha bigint,
  courier_reported_other_fee_poisha bigint,
  courier_reported_adjustment_poisha bigint,
  courier_reported_net_settlement_poisha bigint,
  signed_variance_poisha bigint,
  classification text NOT NULL,
  reason_code text NOT NULL,
  explanation text NOT NULL,
  missing_input_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  provenance_notes jsonb NOT NULL DEFAULT '[]'::jsonb,
  rule_provider_id text NOT NULL,
  rule_version text NOT NULL,
  rule_code text,
  is_synthetic_test boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT reconciliation_result_rows_org_id_uq
    UNIQUE (organization_id, id),
  CONSTRAINT reconciliation_result_rows_org_run_source_uq
    UNIQUE (organization_id, reconciliation_run_id, import_source_row_id),
  CONSTRAINT reconciliation_result_rows_org_run_rownum_uq
    UNIQUE (organization_id, reconciliation_run_id, source_row_number),

  CONSTRAINT reconciliation_result_rows_org_run_fk
    FOREIGN KEY (organization_id, reconciliation_run_id)
    REFERENCES public.reconciliation_runs (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT reconciliation_result_rows_org_import_fk
    FOREIGN KEY (organization_id, import_record_id)
    REFERENCES public.import_records (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT reconciliation_result_rows_org_source_row_fk
    FOREIGN KEY (organization_id, import_source_row_id)
    REFERENCES public.import_source_rows (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT reconciliation_result_rows_org_shipment_fk
    FOREIGN KEY (organization_id, matched_shipment_id)
    REFERENCES public.shipments (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT reconciliation_result_rows_org_order_fk
    FOREIGN KEY (organization_id, merchant_order_id)
    REFERENCES public.orders (organization_id, id)
    ON DELETE RESTRICT,

  CONSTRAINT reconciliation_result_rows_ship_ver_chk
    CHECK (matched_shipment_row_version IS NULL OR matched_shipment_row_version >= 1),
  CONSTRAINT reconciliation_result_rows_order_ver_chk
    CHECK (merchant_order_row_version IS NULL OR merchant_order_row_version >= 1),
  CONSTRAINT reconciliation_result_rows_rownum_chk
    CHECK (source_row_number >= 2),
  CONSTRAINT reconciliation_result_rows_event_key_fmt_chk
    CHECK (business_event_key ~ '^[a-f0-9]{64}$'),
  CONSTRAINT reconciliation_result_rows_currency_bdt_chk
    CHECK (currency_code = 'BDT'),
  CONSTRAINT reconciliation_result_rows_classification_chk
    CHECK (
      classification IN (
        'MATCHED_AMOUNT',
        'POSITIVE_VARIANCE',
        'NEGATIVE_VARIANCE',
        'EXPECTED_AMOUNT_UNAVAILABLE',
        'REPORTED_AMOUNT_UNAVAILABLE',
        'REVIEW_REQUIRED'
      )
    ),
  CONSTRAINT reconciliation_result_rows_non_neg_charges_chk
    CHECK (
      (expected_cod_poisha IS NULL OR expected_cod_poisha >= 0)
      AND (expected_delivery_fee_poisha IS NULL OR expected_delivery_fee_poisha >= 0)
      AND (expected_return_fee_poisha IS NULL OR expected_return_fee_poisha >= 0)
      AND (expected_other_fee_poisha IS NULL OR expected_other_fee_poisha >= 0)
      AND (courier_reported_gross_cod_poisha IS NULL OR courier_reported_gross_cod_poisha >= 0)
      AND (courier_reported_delivery_fee_poisha IS NULL OR courier_reported_delivery_fee_poisha >= 0)
      AND (courier_reported_return_fee_poisha IS NULL OR courier_reported_return_fee_poisha >= 0)
      AND (courier_reported_other_fee_poisha IS NULL OR courier_reported_other_fee_poisha >= 0)
    ),
  CONSTRAINT reconciliation_result_rows_missing_reasons_arr_chk
    CHECK (jsonb_typeof(missing_input_reasons) = 'array'),
  CONSTRAINT reconciliation_result_rows_provenance_arr_chk
    CHECK (jsonb_typeof(provenance_notes) = 'array')
);--> statement-breakpoint

CREATE INDEX reconciliation_result_rows_org_run_row_idx
  ON public.reconciliation_result_rows USING btree (organization_id, reconciliation_run_id, source_row_number);--> statement-breakpoint

CREATE INDEX reconciliation_result_rows_org_run_class_idx
  ON public.reconciliation_result_rows USING btree (organization_id, reconciliation_run_id, classification);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. public.discrepancy_cases
-- ---------------------------------------------------------------------------
CREATE TABLE public.discrepancy_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  reconciliation_run_id uuid NOT NULL,
  reconciliation_result_row_id uuid NOT NULL,
  import_record_id uuid NOT NULL,
  import_source_row_id uuid NOT NULL,
  courier_id uuid NOT NULL,
  matched_shipment_id uuid,
  business_event_key char(64) NOT NULL,
  consignment_ref text NOT NULL,
  statement_ref text NOT NULL,
  classification text NOT NULL,
  detected_reason_category text NOT NULL,
  reason_category text NOT NULL,
  expected_net_poisha bigint,
  courier_reported_net_poisha bigint,
  signed_variance_poisha bigint,
  review_status text NOT NULL DEFAULT 'OPEN',
  latest_note text,
  assigned_reviewer_user_id uuid,
  reviewed_by_user_id uuid,
  reviewed_at timestamptz,
  reopened_at timestamptz,
  is_superseded boolean NOT NULL DEFAULT false,
  superseded_by_case_id uuid,
  superseded_at timestamptz,
  is_synthetic_test boolean NOT NULL DEFAULT true,
  eligible_for_real_settlement boolean NOT NULL DEFAULT false,
  row_version integer NOT NULL DEFAULT 1,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT discrepancy_cases_org_id_uq
    UNIQUE (organization_id, id),
  CONSTRAINT discrepancy_cases_org_run_result_uq
    UNIQUE (organization_id, reconciliation_run_id, reconciliation_result_row_id),
  CONSTRAINT discrepancy_cases_org_run_event_uq
    UNIQUE (organization_id, reconciliation_run_id, business_event_key),

  CONSTRAINT discrepancy_cases_org_run_fk
    FOREIGN KEY (organization_id, reconciliation_run_id)
    REFERENCES public.reconciliation_runs (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_result_row_fk
    FOREIGN KEY (organization_id, reconciliation_result_row_id)
    REFERENCES public.reconciliation_result_rows (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_import_fk
    FOREIGN KEY (organization_id, import_record_id)
    REFERENCES public.import_records (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_source_row_fk
    FOREIGN KEY (organization_id, import_source_row_id)
    REFERENCES public.import_source_rows (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_courier_fk
    FOREIGN KEY (organization_id, courier_id)
    REFERENCES public.couriers (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_shipment_fk
    FOREIGN KEY (organization_id, matched_shipment_id)
    REFERENCES public.shipments (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_creator_fk
    FOREIGN KEY (organization_id, created_by_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_assignee_fk
    FOREIGN KEY (organization_id, assigned_reviewer_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_reviewer_fk
    FOREIGN KEY (organization_id, reviewed_by_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_cases_org_superseded_by_fk
    FOREIGN KEY (organization_id, superseded_by_case_id)
    REFERENCES public.discrepancy_cases (organization_id, id)
    ON DELETE RESTRICT,

  CONSTRAINT discrepancy_cases_event_key_fmt_chk
    CHECK (business_event_key ~ '^[a-f0-9]{64}$'),
  CONSTRAINT discrepancy_cases_classification_chk
    CHECK (
      classification IN (
        'POSITIVE_VARIANCE',
        'NEGATIVE_VARIANCE',
        'EXPECTED_AMOUNT_UNAVAILABLE',
        'REPORTED_AMOUNT_UNAVAILABLE',
        'REVIEW_REQUIRED'
      )
    ),
  CONSTRAINT discrepancy_cases_detected_reason_chk
    CHECK (
      detected_reason_category IN (
        'COD_DIFFERENCE',
        'DELIVERY_FEE_DIFFERENCE',
        'RETURN_FEE_DIFFERENCE',
        'OTHER_FEE_DIFFERENCE',
        'ADJUSTMENT_DIFFERENCE',
        'MULTIPLE_COMPONENT_DIFFERENCES',
        'MISSING_EVIDENCE',
        'STATUS_MISMATCH',
        'UNEXPLAINED_VARIANCE',
        'OTHER_REVIEW_REASON'
      )
    ),
  CONSTRAINT discrepancy_cases_reason_chk
    CHECK (
      reason_category IN (
        'COD_DIFFERENCE',
        'DELIVERY_FEE_DIFFERENCE',
        'RETURN_FEE_DIFFERENCE',
        'OTHER_FEE_DIFFERENCE',
        'ADJUSTMENT_DIFFERENCE',
        'MULTIPLE_COMPONENT_DIFFERENCES',
        'MISSING_EVIDENCE',
        'STATUS_MISMATCH',
        'UNEXPLAINED_VARIANCE',
        'OTHER_REVIEW_REASON'
      )
    ),
  CONSTRAINT discrepancy_cases_review_status_chk
    CHECK (review_status IN ('OPEN', 'IN_REVIEW', 'REVIEWED')),
  CONSTRAINT discrepancy_cases_note_len_chk
    CHECK (latest_note IS NULL OR length(trim(latest_note)) BETWEEN 1 AND 1000),
  CONSTRAINT discrepancy_cases_synthetic_no_real_settlement_chk
    CHECK (NOT (is_synthetic_test AND eligible_for_real_settlement)),
  CONSTRAINT discrepancy_cases_row_version_chk
    CHECK (row_version >= 1),
  CONSTRAINT discrepancy_cases_superseded_chk
    CHECK (
      (is_superseded = false AND superseded_by_case_id IS NULL AND superseded_at IS NULL)
      OR (is_superseded = true AND superseded_at IS NOT NULL AND (superseded_by_case_id IS NULL OR superseded_by_case_id <> id))
    )
);--> statement-breakpoint

CREATE UNIQUE INDEX discrepancy_cases_one_active_per_event_uidx
  ON public.discrepancy_cases USING btree (organization_id, courier_id, business_event_key)
  WHERE is_superseded = false;--> statement-breakpoint

CREATE INDEX discrepancy_cases_org_status_created_idx
  ON public.discrepancy_cases USING btree (organization_id, is_superseded, review_status, created_at DESC);--> statement-breakpoint

CREATE INDEX discrepancy_cases_org_run_idx
  ON public.discrepancy_cases USING btree (organization_id, reconciliation_run_id);--> statement-breakpoint

CREATE INDEX discrepancy_cases_org_consignment_lower_idx
  ON public.discrepancy_cases USING btree (organization_id, lower(trim(consignment_ref)));--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. public.discrepancy_review_events (append-only immutable timeline)
-- ---------------------------------------------------------------------------
CREATE TABLE public.discrepancy_review_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  discrepancy_case_id uuid NOT NULL,
  reconciliation_run_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  event_type text NOT NULL,
  from_status text,
  to_status text NOT NULL,
  from_reason_category text,
  to_reason_category text NOT NULL,
  note text,
  case_row_version integer NOT NULL,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT discrepancy_review_events_org_id_uq
    UNIQUE (organization_id, id),
  CONSTRAINT discrepancy_review_events_org_case_fk
    FOREIGN KEY (organization_id, discrepancy_case_id)
    REFERENCES public.discrepancy_cases (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_review_events_org_run_fk
    FOREIGN KEY (organization_id, reconciliation_run_id)
    REFERENCES public.reconciliation_runs (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT discrepancy_review_events_org_actor_fk
    FOREIGN KEY (organization_id, actor_user_id)
    REFERENCES public.organization_memberships (organization_id, user_id)
    ON DELETE RESTRICT,

  CONSTRAINT discrepancy_review_events_type_chk
    CHECK (
      event_type IN (
        'CASE_CREATED',
        'REVIEW_STARTED',
        'NOTE_ADDED',
        'CATEGORY_UPDATED',
        'MARKED_REVIEWED',
        'REOPENED',
        'SUPERSEDED'
      )
    ),
  CONSTRAINT discrepancy_review_events_from_status_chk
    CHECK (from_status IS NULL OR from_status IN ('OPEN', 'IN_REVIEW', 'REVIEWED')),
  CONSTRAINT discrepancy_review_events_to_status_chk
    CHECK (to_status IN ('OPEN', 'IN_REVIEW', 'REVIEWED')),
  CONSTRAINT discrepancy_review_events_note_len_chk
    CHECK (note IS NULL OR length(trim(note)) BETWEEN 1 AND 1000),
  CONSTRAINT discrepancy_review_events_row_ver_chk
    CHECK (case_row_version >= 1)
);--> statement-breakpoint

CREATE INDEX discrepancy_review_events_org_case_created_idx
  ON public.discrepancy_review_events USING btree (organization_id, discrepancy_case_id, created_at ASC, id ASC);--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. ENABLE + FORCE RLS & least-privilege SELECT-only runtime grants
-- ---------------------------------------------------------------------------
ALTER TABLE public.reconciliation_runs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.reconciliation_runs FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_reconciliation_runs
  ON public.reconciliation_runs
  AS PERMISSIVE
  FOR ALL
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.reconciliation_result_rows ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.reconciliation_result_rows FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_reconciliation_result_rows
  ON public.reconciliation_result_rows
  AS PERMISSIVE
  FOR ALL
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.discrepancy_cases ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.discrepancy_cases FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_discrepancy_cases
  ON public.discrepancy_cases
  AS PERMISSIVE
  FOR ALL
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.discrepancy_review_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.discrepancy_review_events FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_discrepancy_review_events
  ON public.discrepancy_review_events
  AS PERMISSIVE
  FOR ALL
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

REVOKE ALL ON TABLE
  public.reconciliation_runs,
  public.reconciliation_result_rows,
  public.discrepancy_cases,
  public.discrepancy_review_events
FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_auth') THEN
    REVOKE ALL ON TABLE
      public.reconciliation_runs,
      public.reconciliation_result_rows,
      public.discrepancy_cases,
      public.discrepancy_review_events
    FROM clearcod_auth;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_app') THEN
    REVOKE ALL ON TABLE
      public.reconciliation_runs,
      public.reconciliation_result_rows,
      public.discrepancy_cases,
      public.discrepancy_review_events
    FROM clearcod_app;
    GRANT SELECT ON TABLE
      public.reconciliation_runs,
      public.reconciliation_result_rows,
      public.discrepancy_cases,
      public.discrepancy_review_events
    TO clearcod_app;
  END IF;
END
$$;
