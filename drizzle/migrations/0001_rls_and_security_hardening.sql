-- ClearCOD Reviewed Security & Integrity Hardening Migration (0001)
-- Adds PostgreSQL controls not emitted automatically by Drizzle Kit:
--   1. Fail-closed transaction-local tenant context helper (compatible with PgBouncer transaction pooling)
--   2. Tenant-scoped Row-Level Security (ENABLE + FORCE RLS) on all tenant tables
--   3. Append-only immutability trigger on audit_logs
--   4. Cross-courier & status integrity trigger on receipt_allocations
--   5. Automatic updated_at triggers on mutable tables
--   6. Revocation of default PUBLIC privileges

CREATE OR REPLACE FUNCTION public.app_current_org_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  raw_org_id text;
BEGIN
  raw_org_id := NULLIF(current_setting('app.current_org_id', true), '');
  IF raw_org_id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN raw_org_id::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    -- Fail closed if an invalid UUID string is placed in app.current_org_id
    RETURN NULL;
END;
$$;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Automatic updated_at maintenance on mutable tables
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;--> statement-breakpoint

CREATE TRIGGER users_set_updated_at_trg
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint

CREATE TRIGGER organizations_set_updated_at_trg
  BEFORE UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint

CREATE TRIGGER organization_memberships_set_updated_at_trg
  BEFORE UPDATE ON public.organization_memberships
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint

CREATE TRIGGER couriers_set_updated_at_trg
  BEFORE UPDATE ON public.couriers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint

CREATE TRIGGER orders_set_updated_at_trg
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint

CREATE TRIGGER shipments_set_updated_at_trg
  BEFORE UPDATE ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint

CREATE TRIGGER settlement_batches_set_updated_at_trg
  BEFORE UPDATE ON public.settlement_batches
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Append-only immutability enforcement on audit_logs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE operations are prohibited';
END;
$$;--> statement-breakpoint

CREATE TRIGGER audit_logs_immutable_trg
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Cross-courier & status integrity guard on receipt_allocations
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_receipt_allocation_integrity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_receipt_courier_id uuid;
  v_receipt_status text;
  v_batch_courier_id uuid;
  v_batch_reported_poisha bigint;
BEGIN
  IF NEW.status = 'ACTIVE' THEN
    SELECT courier_id, status
      INTO v_receipt_courier_id, v_receipt_status
      FROM public.receipts
     WHERE organization_id = NEW.organization_id
       AND id = NEW.receipt_id;

    SELECT courier_id, courier_reported_settlement_poisha
      INTO v_batch_courier_id, v_batch_reported_poisha
      FROM public.settlement_batches
     WHERE organization_id = NEW.organization_id
       AND id = NEW.settlement_batch_id;

    IF v_receipt_status IS DISTINCT FROM 'RECORDED' THEN
      RAISE EXCEPTION 'Cannot create an ACTIVE allocation from a non-RECORDED receipt';
    END IF;

    IF v_receipt_courier_id IS DISTINCT FROM v_batch_courier_id THEN
      RAISE EXCEPTION 'Receipt courier_id must match settlement_batch courier_id within the organization';
    END IF;

    IF v_batch_reported_poisha <= 0 THEN
      RAISE EXCEPTION 'Cannot allocate positive incoming cash receipt to a settlement batch with non-positive courier_reported_settlement_poisha';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

CREATE TRIGGER receipt_allocations_integrity_trg
  BEFORE INSERT OR UPDATE ON public.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_receipt_allocation_integrity();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Tenant-scoped Row-Level Security (fail-closed when app.current_org_id is unset)
-- ---------------------------------------------------------------------------
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.organizations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_organizations ON public.organizations
  USING (id = public.app_current_org_id())
  WITH CHECK (id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.organization_memberships ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.organization_memberships FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_organization_memberships ON public.organization_memberships
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.couriers ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.couriers FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_couriers ON public.couriers
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.import_records ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.import_records FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_import_records ON public.import_records
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_orders ON public.orders
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.shipments ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.shipments FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_shipments ON public.shipments
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.settlement_batches ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.settlement_batches FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_settlement_batches ON public.settlement_batches
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.settlement_items ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.settlement_items FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_settlement_items ON public.settlement_items
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.receipts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.receipts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_receipts ON public.receipts
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.receipt_allocations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.receipt_allocations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_receipt_allocations ON public.receipt_allocations
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation_audit_logs ON public.audit_logs
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Revoke overly broad PUBLIC privileges on schema tables
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
