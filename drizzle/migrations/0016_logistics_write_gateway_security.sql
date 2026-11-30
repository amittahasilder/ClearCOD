-- ClearCOD Reviewed Courier & Shipment Write Gateway & Integrity Migration (0016)
--
-- Security, Lifecycle & Concurrency Protections:
--   1. No permanent deletion of couriers (`couriers_no_delete_trg`) or shipments (`shipments_no_delete_trg`).
--   2. Database-level integrity triggers:
--        - `couriers_integrity_trg` (BEFORE UPDATE): tenant context check + immutable organization_id
--        - `shipments_integrity_trg` (BEFORE INSERT OR UPDATE):
--            * Blocks creating shipments for CANCELLED orders or INACTIVE couriers even via direct SQL
--            * Blocks cod_collected_poisha exceeding linked order.expected_cod_poisha
--            * Protects organization_id, order_id, courier_id, data_source, and idempotency metadata as immutable
--            * Enforces explicit shipment lifecycle (DISPATCHED -> DELIVERED | PARTIAL_DELIVERED | RETURNED | CANCELLED; terminal states cannot revert)
--            * Locks financial/identity fields once linked to settlement_items (SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED)
--   3. Six narrowly scoped SECURITY DEFINER gateway functions owned by `clearcod_logistics_definer`
--      (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, fixed `search_path = pg_catalog, pg_temp`, zero dynamic SQL):
--        - `public.app_create_courier(...)` (OWNER/ADMIN)
--        - `public.app_update_courier(...)` (OWNER/ADMIN)
--        - `public.app_set_courier_active_status(...)` (OWNER/ADMIN)
--        - `public.app_create_shipment(...)` (OWNER/ADMIN/OPERATIONS, durable idempotency, FOR UPDATE on orders & couriers)
--        - `public.app_update_shipment(...)` (OWNER/ADMIN/OPERATIONS, optimistic row_version)
--        - `public.app_transition_shipment_status(...)` (OWNER/ADMIN/OPERATIONS, trusted COD derivation from order)
--   4. Deterministic Deadlock-Free Lock Order:
--        1) `clearcod:shipment-idemp:<org>:<key>` (exclusive advisory lock on shipment create)
--        2) `clearcod:org-team:<org>` (SHARED advisory lock — serializes with exclusive team role edits)
--        3) `public.orders` row (`FOR UPDATE` — blocks concurrent order cancel & COD edits)
--        4) `public.couriers` row (`FOR UPDATE` — blocks concurrent courier deactivation)
--        5) `public.shipments` row (`FOR UPDATE`)

-- ---------------------------------------------------------------------------
-- 1. Block permanent deletion of couriers and shipments
-- ---------------------------------------------------------------------------
CREATE TRIGGER couriers_no_delete_trg
  BEFORE DELETE ON public.couriers
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

CREATE TRIGGER shipments_no_delete_trg
  BEFORE DELETE ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Database-level courier mutation integrity trigger
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_courier_mutation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'COURIER_ORG_IMMUTABLE: Courier organization_id cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_courier_mutation_integrity() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER couriers_integrity_trg
  BEFORE UPDATE ON public.couriers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_courier_mutation_integrity();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Database-level shipment insert/update integrity trigger
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_shipment_mutation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_order_status text;
  v_order_expected_cod bigint;
  v_courier_active boolean;
  v_settlement_item_count bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT c.is_active
      INTO v_courier_active
      FROM public.couriers AS c
     WHERE c.organization_id = NEW.organization_id
       AND c.id = NEW.courier_id;

    IF v_courier_active IS NULL THEN
      RAISE EXCEPTION 'COURIER_NOT_FOUND: Target courier does not exist in this organization'
        USING ERRCODE = 'P0001';
    END IF;

    IF NOT v_courier_active THEN
      RAISE EXCEPTION 'COURIER_INACTIVE: New shipments cannot be assigned to an inactive courier'
        USING ERRCODE = 'P0001';
    END IF;

    IF NEW.order_id IS NOT NULL THEN
      SELECT o.order_status, o.expected_cod_poisha
        INTO v_order_status, v_order_expected_cod
        FROM public.orders AS o
       WHERE o.organization_id = NEW.organization_id
         AND o.id = NEW.order_id;

      IF v_order_status IS NULL THEN
        RAISE EXCEPTION 'ORDER_NOT_FOUND: Linked order does not exist in this organization'
          USING ERRCODE = 'P0001';
      END IF;

      IF v_order_status = 'CANCELLED' THEN
        RAISE EXCEPTION 'ORDER_CANCELLED_NOT_ELIGIBLE: Cancelled orders cannot have shipments created'
          USING ERRCODE = 'P0001';
      END IF;

      IF NEW.cod_collected_poisha > v_order_expected_cod THEN
        RAISE EXCEPTION 'SHIPMENT_COD_EXCEEDS_ORDER_EXPECTED: Collected COD cannot exceed linked order expected COD'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE protections
  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'SHIPMENT_ORG_IMMUTABLE: Shipment organization_id cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'SHIPMENT_ORDER_IMMUTABLE: Linked order cannot be reassigned after shipment creation'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.courier_id IS DISTINCT FROM OLD.courier_id THEN
    RAISE EXCEPTION 'SHIPMENT_COURIER_IMMUTABLE: Assigned courier cannot be changed after shipment creation'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.data_source IS DISTINCT FROM OLD.data_source THEN
    RAISE EXCEPTION 'SHIPMENT_PROVENANCE_IMMUTABLE: Shipment data_source cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_payload_hash IS DISTINCT FROM OLD.idempotency_payload_hash
     OR NEW.idempotency_response IS DISTINCT FROM OLD.idempotency_response THEN
    RAISE EXCEPTION 'SHIPMENT_IDEMPOTENCY_IMMUTABLE: Shipment idempotency metadata cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'SHIPMENT_CANCELLED_IMMUTABLE: Cancelled shipments are terminal historical records and cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status <> 'DISPATCHED'
       OR NEW.status NOT IN ('DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED') THEN
      RAISE EXCEPTION 'INVALID_SHIPMENT_STATUS_TRANSITION: Shipment cannot transition from % to %', OLD.status, NEW.status
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Terminal delivered/returned states lock identity, dates, and financial columns
  IF OLD.status IN ('DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED') THEN
    IF NEW.consignment_id IS DISTINCT FROM OLD.consignment_id
       OR NEW.dispatch_date IS DISTINCT FROM OLD.dispatch_date
       OR NEW.status_date IS DISTINCT FROM OLD.status_date
       OR NEW.cod_collected_poisha IS DISTINCT FROM OLD.cod_collected_poisha
       OR NEW.delivery_charge_poisha IS DISTINCT FROM OLD.delivery_charge_poisha
       OR NEW.return_charge_poisha IS DISTINCT FROM OLD.return_charge_poisha
       OR NEW.other_charge_poisha IS DISTINCT FROM OLD.other_charge_poisha
       OR NEW.adjustment_poisha IS DISTINCT FROM OLD.adjustment_poisha THEN
      RAISE EXCEPTION 'SHIPMENT_FINALIZED_FIELDS_LOCKED: Finalized shipment identity, dates, and monetary fields cannot be edited'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Settlement-linked shipment protection
  IF NEW.consignment_id IS DISTINCT FROM OLD.consignment_id
     OR NEW.dispatch_date IS DISTINCT FROM OLD.dispatch_date
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.status_date IS DISTINCT FROM OLD.status_date
     OR NEW.cod_collected_poisha IS DISTINCT FROM OLD.cod_collected_poisha
     OR NEW.delivery_charge_poisha IS DISTINCT FROM OLD.delivery_charge_poisha
     OR NEW.return_charge_poisha IS DISTINCT FROM OLD.return_charge_poisha
     OR NEW.other_charge_poisha IS DISTINCT FROM OLD.other_charge_poisha
     OR NEW.adjustment_poisha IS DISTINCT FROM OLD.adjustment_poisha THEN
    SELECT count(*)::bigint
      INTO v_settlement_item_count
      FROM public.settlement_items AS si
     WHERE si.organization_id = NEW.organization_id
       AND si.shipment_id = NEW.id;

    IF v_settlement_item_count > 0 THEN
      RAISE EXCEPTION 'SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED: Shipment identity, status, and financial inputs are locked because settlement records depend on it'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.order_id IS NOT NULL AND NEW.cod_collected_poisha IS DISTINCT FROM OLD.cod_collected_poisha THEN
    SELECT o.expected_cod_poisha
      INTO v_order_expected_cod
      FROM public.orders AS o
     WHERE o.organization_id = NEW.organization_id
       AND o.id = NEW.order_id;

    IF v_order_expected_cod IS NOT NULL AND NEW.cod_collected_poisha > v_order_expected_cod THEN
      RAISE EXCEPTION 'SHIPMENT_COD_EXCEEDS_ORDER_EXPECTED: Collected COD cannot exceed linked order expected COD'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_shipment_mutation_integrity() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER shipments_integrity_trg
  BEFORE INSERT OR UPDATE ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_shipment_mutation_integrity();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Narrowly Scoped Gateway: Create Courier (OWNER / ADMIN)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_create_courier(
  p_auth_user_id text,
  p_organization_id uuid,
  p_code text,
  p_display_name text,
  p_merchant_account_ref text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS TABLE (
  courier_id uuid,
  audit_log_id uuid,
  code text,
  display_name text,
  merchant_account_ref text,
  is_active boolean,
  row_version integer,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_org_id uuid;
  v_code text;
  v_display_name text;
  v_merchant_ref text;
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_membership_status text;
  v_courier_id uuid;
  v_audit_log_id uuid;
  v_now timestamptz;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required actor and organization identifiers are missing'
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

  v_code := upper(trim(COALESCE(p_code, '')));
  IF length(v_code) < 2 OR length(v_code) > 40 OR v_code !~ '^[A-Z0-9][A-Z0-9_-]*$' THEN
    RAISE EXCEPTION 'INVALID_COURIER_CODE: Courier code must be 2-40 uppercase alphanumeric, underscore, or hyphen characters'
      USING ERRCODE = '22023';
  END IF;

  v_display_name := trim(COALESCE(p_display_name, ''));
  IF length(v_display_name) < 2 OR length(v_display_name) > 80 THEN
    RAISE EXCEPTION 'INVALID_COURIER_NAME: Courier display name must be 2 to 80 characters'
      USING ERRCODE = '22023';
  END IF;

  v_merchant_ref := NULLIF(trim(COALESCE(p_merchant_account_ref, '')), '');
  IF v_merchant_ref IS NOT NULL AND length(v_merchant_ref) > 80 THEN
    RAISE EXCEPTION 'INVALID_MERCHANT_REF: Merchant account reference must be 80 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  -- Lock 2: Shared org-team permission lock
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  SELECT u.email_verified INTO v_email_verified FROM auth."user" AS u WHERE u.id = p_auth_user_id;
  IF v_email_verified IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified email is required' USING ERRCODE = '42501';
  END IF;

  SELECT du.id, du.is_active INTO v_actor_user_id, v_actor_active
    FROM public.users AS du WHERE du.auth_user_id = p_auth_user_id;
  IF v_actor_user_id IS NULL OR v_actor_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active domain identity is required' USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active INTO v_org_active FROM public.organizations AS o WHERE o.id = p_organization_id;
  IF v_org_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization is inactive or inaccessible' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status INTO v_actor_role, v_actor_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id AND m.user_id = v_actor_user_id;

  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active membership is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_membership_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot manage couriers' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: Only OWNER and ADMIN roles may manage courier profiles'
      USING ERRCODE = '42501';
  END IF;

  v_now := pg_catalog.now();

  INSERT INTO public.couriers (
    organization_id,
    code,
    display_name,
    merchant_account_ref,
    is_active,
    row_version,
    created_at,
    updated_at
  ) VALUES (
    p_organization_id,
    v_code,
    v_display_name,
    v_merchant_ref,
    true,
    1,
    v_now,
    v_now
  )
  RETURNING public.couriers.id INTO v_courier_id;

  INSERT INTO public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    request_id,
    before_state,
    after_state
  ) VALUES (
    p_organization_id,
    v_actor_user_id,
    'COURIER_CREATED',
    'courier',
    v_courier_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    NULL,
    pg_catalog.jsonb_build_object(
      'courierId', v_courier_id,
      'code', v_code,
      'displayName', v_display_name,
      'merchantAccountRef', v_merchant_ref,
      'isActive', true,
      'rowVersion', 1
    )
  )
  RETURNING public.audit_logs.id INTO v_audit_log_id;

  RETURN QUERY SELECT
    v_courier_id,
    v_audit_log_id,
    v_code,
    v_display_name,
    v_merchant_ref,
    true,
    1,
    v_now,
    v_now;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_create_courier(text, uuid, text, text, text, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. Narrowly Scoped Gateway: Update Courier Profile (OWNER / ADMIN)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_update_courier(
  p_auth_user_id text,
  p_organization_id uuid,
  p_courier_id uuid,
  p_expected_row_version integer,
  p_code text DEFAULT NULL,
  p_display_name text DEFAULT NULL,
  p_merchant_ref_set boolean DEFAULT false,
  p_merchant_account_ref text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS TABLE (
  courier_id uuid,
  audit_log_id uuid,
  code text,
  display_name text,
  merchant_account_ref text,
  is_active boolean,
  row_version integer,
  created_at timestamptz,
  updated_at timestamptz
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
  v_cur record;
  v_next_code text;
  v_next_name text;
  v_next_ref text;
  v_next_version integer;
  v_now timestamptz;
  v_audit_log_id uuid;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_courier_id IS NULL
     OR p_expected_row_version IS NULL OR p_expected_row_version < 1 THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required courier update identifiers are missing'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  SELECT u.email_verified INTO v_email_verified FROM auth."user" AS u WHERE u.id = p_auth_user_id;
  IF v_email_verified IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified email is required' USING ERRCODE = '42501';
  END IF;

  SELECT du.id, du.is_active INTO v_actor_user_id, v_actor_active
    FROM public.users AS du WHERE du.auth_user_id = p_auth_user_id;
  IF v_actor_user_id IS NULL OR v_actor_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active domain identity is required' USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active INTO v_org_active FROM public.organizations AS o WHERE o.id = p_organization_id;
  IF v_org_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization is inactive or inaccessible' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status INTO v_actor_role, v_actor_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id AND m.user_id = v_actor_user_id;

  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active membership is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_membership_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot manage couriers' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: Only OWNER and ADMIN roles may manage courier profiles'
      USING ERRCODE = '42501';
  END IF;

  SELECT c.id, c.code, c.display_name, c.merchant_account_ref, c.is_active, c.row_version, c.created_at, c.updated_at
    INTO v_cur
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = p_courier_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_NOT_FOUND: Courier profile not found in this organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_cur.row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_COURIER_VERSION: Courier profile was modified by another session'
      USING ERRCODE = 'P0001';
  END IF;

  v_next_code := CASE WHEN p_code IS NOT NULL THEN upper(trim(p_code)) ELSE v_cur.code END;
  IF length(v_next_code) < 2 OR length(v_next_code) > 40 OR v_next_code !~ '^[A-Z0-9][A-Z0-9_-]*$' THEN
    RAISE EXCEPTION 'INVALID_COURIER_CODE: Courier code must be 2-40 uppercase alphanumeric, underscore, or hyphen characters'
      USING ERRCODE = '22023';
  END IF;

  v_next_name := CASE WHEN p_display_name IS NOT NULL THEN trim(p_display_name) ELSE v_cur.display_name END;
  IF length(v_next_name) < 2 OR length(v_next_name) > 80 THEN
    RAISE EXCEPTION 'INVALID_COURIER_NAME: Courier display name must be 2 to 80 characters'
      USING ERRCODE = '22023';
  END IF;

  v_next_ref := CASE WHEN p_merchant_ref_set THEN NULLIF(trim(COALESCE(p_merchant_account_ref, '')), '') ELSE v_cur.merchant_account_ref END;
  IF v_next_ref IS NOT NULL AND length(v_next_ref) > 80 THEN
    RAISE EXCEPTION 'INVALID_MERCHANT_REF: Merchant account reference must be 80 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_next_version := v_cur.row_version + 1;
  v_now := pg_catalog.now();

  UPDATE public.couriers
     SET code = v_next_code,
         display_name = v_next_name,
         merchant_account_ref = v_next_ref,
         row_version = v_next_version,
         updated_at = v_now
   WHERE public.couriers.organization_id = p_organization_id
     AND public.couriers.id = p_courier_id;

  INSERT INTO public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    request_id,
    before_state,
    after_state
  ) VALUES (
    p_organization_id,
    v_actor_user_id,
    'COURIER_UPDATED',
    'courier',
    p_courier_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    pg_catalog.jsonb_build_object(
      'code', v_cur.code,
      'displayName', v_cur.display_name,
      'merchantAccountRef', v_cur.merchant_account_ref,
      'isActive', v_cur.is_active,
      'rowVersion', v_cur.row_version
    ),
    pg_catalog.jsonb_build_object(
      'code', v_next_code,
      'displayName', v_next_name,
      'merchantAccountRef', v_next_ref,
      'isActive', v_cur.is_active,
      'rowVersion', v_next_version
    )
  )
  RETURNING public.audit_logs.id INTO v_audit_log_id;

  RETURN QUERY SELECT
    p_courier_id,
    v_audit_log_id,
    v_next_code,
    v_next_name,
    v_next_ref,
    v_cur.is_active,
    v_next_version,
    v_cur.created_at,
    v_now;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_update_courier(text, uuid, uuid, integer, text, text, boolean, text, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 6. Narrowly Scoped Gateway: Activate / Deactivate Courier (OWNER / ADMIN)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_set_courier_active_status(
  p_auth_user_id text,
  p_organization_id uuid,
  p_courier_id uuid,
  p_expected_row_version integer,
  p_is_active boolean,
  p_request_id text DEFAULT NULL
)
RETURNS TABLE (
  courier_id uuid,
  audit_log_id uuid,
  code text,
  display_name text,
  merchant_account_ref text,
  is_active boolean,
  row_version integer,
  created_at timestamptz,
  updated_at timestamptz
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
  v_cur record;
  v_next_version integer;
  v_now timestamptz;
  v_audit_log_id uuid;
  v_action text;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_courier_id IS NULL
     OR p_expected_row_version IS NULL OR p_expected_row_version < 1
     OR p_is_active IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required courier status parameters are missing'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  SELECT u.email_verified INTO v_email_verified FROM auth."user" AS u WHERE u.id = p_auth_user_id;
  IF v_email_verified IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified email is required' USING ERRCODE = '42501';
  END IF;

  SELECT du.id, du.is_active INTO v_actor_user_id, v_actor_active
    FROM public.users AS du WHERE du.auth_user_id = p_auth_user_id;
  IF v_actor_user_id IS NULL OR v_actor_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active domain identity is required' USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active INTO v_org_active FROM public.organizations AS o WHERE o.id = p_organization_id;
  IF v_org_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization is inactive or inaccessible' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status INTO v_actor_role, v_actor_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id AND m.user_id = v_actor_user_id;

  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active membership is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_membership_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot manage couriers' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: Only OWNER and ADMIN roles may manage courier profiles'
      USING ERRCODE = '42501';
  END IF;

  -- Lock courier row FOR UPDATE to serialize against concurrent app_create_shipment
  SELECT c.id, c.code, c.display_name, c.merchant_account_ref, c.is_active, c.row_version, c.created_at, c.updated_at
    INTO v_cur
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = p_courier_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_NOT_FOUND: Courier profile not found in this organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_cur.row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_COURIER_VERSION: Courier profile was modified by another session'
      USING ERRCODE = 'P0001';
  END IF;

  v_next_version := v_cur.row_version + 1;
  v_now := pg_catalog.now();
  v_action := CASE WHEN p_is_active THEN 'COURIER_ACTIVATED' ELSE 'COURIER_DEACTIVATED' END;

  UPDATE public.couriers
     SET is_active = p_is_active,
         row_version = v_next_version,
         updated_at = v_now
   WHERE public.couriers.organization_id = p_organization_id
     AND public.couriers.id = p_courier_id;

  INSERT INTO public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    request_id,
    before_state,
    after_state
  ) VALUES (
    p_organization_id,
    v_actor_user_id,
    v_action,
    'courier',
    p_courier_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    pg_catalog.jsonb_build_object('isActive', v_cur.is_active, 'rowVersion', v_cur.row_version),
    pg_catalog.jsonb_build_object('isActive', p_is_active, 'rowVersion', v_next_version)
  )
  RETURNING public.audit_logs.id INTO v_audit_log_id;

  RETURN QUERY SELECT
    p_courier_id,
    v_audit_log_id,
    v_cur.code,
    v_cur.display_name,
    v_cur.merchant_account_ref,
    p_is_active,
    v_next_version,
    v_cur.created_at,
    v_now;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_set_courier_active_status(text, uuid, uuid, integer, boolean, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 7. Narrowly Scoped Gateway: Create Shipment (Idempotent + FOR UPDATE Order & Courier)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_create_shipment(
  p_auth_user_id text,
  p_organization_id uuid,
  p_order_id uuid,
  p_courier_id uuid,
  p_consignment_id text,
  p_dispatch_date date,
  p_route_zone text DEFAULT NULL,
  p_note text DEFAULT '',
  p_request_id text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS TABLE (
  shipment_id uuid,
  audit_log_id uuid,
  order_id uuid,
  order_external_ref text,
  order_expected_cod_poisha bigint,
  courier_id uuid,
  courier_code text,
  courier_display_name text,
  consignment_id text,
  status text,
  dispatch_date date,
  status_date date,
  route_zone text,
  currency_code text,
  cod_collected_poisha bigint,
  data_source text,
  note text,
  row_version integer,
  created_at timestamptz,
  updated_at timestamptz,
  idempotent_replay boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_org_id uuid;
  v_consignment text;
  v_route_zone text;
  v_note text;
  v_idemp_key text;
  v_payload_hash text;
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_org_active boolean;
  v_actor_role text;
  v_actor_membership_status text;
  v_existing_hash text;
  v_existing_resp jsonb;
  v_ord record;
  v_cour record;
  v_existing_order_ship_cnt bigint;
  v_shipment_id uuid;
  v_audit_log_id uuid;
  v_now timestamptz;
  v_snapshot jsonb;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_order_id IS NULL OR p_courier_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required actor, organization, order, and courier identifiers are missing'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  v_consignment := trim(COALESCE(p_consignment_id, ''));
  IF length(v_consignment) < 1 OR length(v_consignment) > 80 THEN
    RAISE EXCEPTION 'INVALID_CONSIGNMENT_ID: Consignment reference must be 1 to 80 characters'
      USING ERRCODE = '22023';
  END IF;

  IF p_dispatch_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_DISPATCH_DATE: Shipment dispatch date is required'
      USING ERRCODE = '22023';
  END IF;

  v_route_zone := NULLIF(trim(COALESCE(p_route_zone, '')), '');
  IF v_route_zone IS NOT NULL AND length(v_route_zone) > 80 THEN
    RAISE EXCEPTION 'INVALID_ROUTE_ZONE: Route zone must be 80 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_note := trim(COALESCE(p_note, ''));
  IF length(v_note) > 500 THEN
    RAISE EXCEPTION 'INVALID_SHIPMENT_NOTE: Note must be 500 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_idemp_key := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  IF v_idemp_key IS NOT NULL THEN
    IF length(v_idemp_key) < 8 OR length(v_idemp_key) > 128 OR v_idemp_key !~ '^[A-Za-z0-9._:-]+$' THEN
      RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: Idempotency key must be 8-128 safe characters'
        USING ERRCODE = '22023';
    END IF;
    v_payload_hash := pg_catalog.encode(
      pg_catalog.sha256(
        (
          p_order_id::text || '|' ||
          p_courier_id::text || '|' ||
          lower(v_consignment) || '|' ||
          p_dispatch_date::text || '|' ||
          COALESCE(v_route_zone, '') || '|' ||
          v_note
        )::bytea
      ),
      'hex'
    );

    -- Lock 1: Serialize concurrent retries sharing the same idempotency key
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('clearcod:shipment-idemp:' || p_organization_id::text || ':' || v_idemp_key)
    );
  END IF;

  -- Lock 2: Shared org-team permission lock
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  SELECT u.email_verified INTO v_email_verified FROM auth."user" AS u WHERE u.id = p_auth_user_id;
  IF v_email_verified IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified email is required' USING ERRCODE = '42501';
  END IF;

  SELECT du.id, du.is_active INTO v_actor_user_id, v_actor_active
    FROM public.users AS du WHERE du.auth_user_id = p_auth_user_id;
  IF v_actor_user_id IS NULL OR v_actor_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active domain identity is required' USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active INTO v_org_active FROM public.organizations AS o WHERE o.id = p_organization_id;
  IF v_org_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization is inactive or inaccessible' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status INTO v_actor_role, v_actor_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id AND m.user_id = v_actor_user_id;

  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active membership is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_membership_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot manage shipments' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role NOT IN ('OWNER', 'ADMIN', 'OPERATIONS') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: Only OWNER, ADMIN, and OPERATIONS roles may create shipments'
      USING ERRCODE = '42501';
  END IF;

  -- Durable idempotency check
  IF v_idemp_key IS NOT NULL THEN
    SELECT s.idempotency_payload_hash, s.idempotency_response
      INTO v_existing_hash, v_existing_resp
      FROM public.shipments AS s
     WHERE s.organization_id = p_organization_id
       AND s.idempotency_key = v_idemp_key;

    IF FOUND THEN
      IF v_existing_hash IS DISTINCT FROM v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: This idempotency key was already used with a different shipment payload'
          USING ERRCODE = 'P0001';
      END IF;

      RETURN QUERY SELECT
        (v_existing_resp->>'shipmentId')::uuid,
        (v_existing_resp->>'auditLogId')::uuid,
        (v_existing_resp->>'orderId')::uuid,
        (v_existing_resp->>'orderExternalRef')::text,
        (v_existing_resp->>'orderExpectedCodPoisha')::bigint,
        (v_existing_resp->>'courierId')::uuid,
        (v_existing_resp->>'courierCode')::text,
        (v_existing_resp->>'courierDisplayName')::text,
        (v_existing_resp->>'consignmentId')::text,
        (v_existing_resp->>'status')::text,
        (v_existing_resp->>'dispatchDate')::date,
        NULLIF(v_existing_resp->>'statusDate', '')::date,
        NULLIF(v_existing_resp->>'routeZone', '')::text,
        (v_existing_resp->>'currencyCode')::text,
        (v_existing_resp->>'codCollectedPoisha')::bigint,
        (v_existing_resp->>'dataSource')::text,
        COALESCE(v_existing_resp->>'note', '')::text,
        (v_existing_resp->>'rowVersion')::integer,
        (v_existing_resp->>'createdAt')::timestamptz,
        (v_existing_resp->>'updatedAt')::timestamptz,
        true;
      RETURN;
    END IF;
  END IF;

  -- Lock 3: Acquire FOR UPDATE lock on parent order BEFORE checking eligibility or inserting shipment.
  -- This strictly serializes against concurrent app_cancel_order and app_update_order (COD/ref/date edits).
  SELECT o.id, o.external_order_ref, o.order_status, o.expected_cod_poisha
    INTO v_ord
    FROM public.orders AS o
   WHERE o.organization_id = p_organization_id
     AND o.id = p_order_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: Target order does not exist in this organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_ord.order_status = 'CANCELLED' THEN
    RAISE EXCEPTION 'ORDER_CANCELLED_NOT_ELIGIBLE: Cancelled orders cannot have shipments created'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_ord.order_status <> 'OPEN' THEN
    RAISE EXCEPTION 'ORDER_NOT_OPEN_FOR_SHIPMENT: Only OPEN orders are eligible for new manual shipment dispatch'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::bigint
    INTO v_existing_order_ship_cnt
    FROM public.shipments AS s
   WHERE s.organization_id = p_organization_id
     AND s.order_id = p_order_id;

  IF v_existing_order_ship_cnt > 0 THEN
    RAISE EXCEPTION 'ORDER_ALREADY_HAS_SHIPMENT: This order already has a linked shipment (MVP supports one shipment per order)'
      USING ERRCODE = 'P0001';
  END IF;

  -- Lock 4: Acquire FOR UPDATE lock on parent courier to serialize against concurrent deactivation
  SELECT c.id, c.code, c.display_name, c.is_active
    INTO v_cour
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = p_courier_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_NOT_FOUND: Target courier does not exist in this organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_cour.is_active THEN
    RAISE EXCEPTION 'COURIER_INACTIVE: New shipments cannot be assigned to an inactive courier'
      USING ERRCODE = 'P0001';
  END IF;

  v_now := pg_catalog.now();
  v_shipment_id := pg_catalog.gen_random_uuid();
  v_audit_log_id := pg_catalog.gen_random_uuid();

  v_snapshot := pg_catalog.jsonb_build_object(
    'shipmentId', v_shipment_id,
    'auditLogId', v_audit_log_id,
    'orderId', p_order_id,
    'orderExternalRef', v_ord.external_order_ref,
    'orderExpectedCodPoisha', v_ord.expected_cod_poisha::text,
    'courierId', p_courier_id,
    'courierCode', v_cour.code,
    'courierDisplayName', v_cour.display_name,
    'consignmentId', v_consignment,
    'status', 'DISPATCHED',
    'dispatchDate', p_dispatch_date::text,
    'statusDate', NULL,
    'routeZone', v_route_zone,
    'currencyCode', 'BDT',
    'codCollectedPoisha', '0',
    'dataSource', 'MANUAL',
    'note', v_note,
    'rowVersion', 1,
    'createdAt', v_now,
    'updatedAt', v_now
  );

  INSERT INTO public.shipments (
    id,
    organization_id,
    order_id,
    courier_id,
    consignment_id,
    status,
    dispatch_date,
    status_date,
    route_zone,
    currency_code,
    cod_collected_poisha,
    delivery_charge_poisha,
    return_charge_poisha,
    other_charge_poisha,
    adjustment_poisha,
    note,
    data_source,
    row_version,
    idempotency_key,
    idempotency_payload_hash,
    idempotency_response,
    created_at,
    updated_at
  ) VALUES (
    v_shipment_id,
    p_organization_id,
    p_order_id,
    p_courier_id,
    v_consignment,
    'DISPATCHED',
    p_dispatch_date,
    NULL,
    v_route_zone,
    'BDT',
    0,
    0,
    0,
    0,
    0,
    v_note,
    'MANUAL',
    1,
    v_idemp_key,
    v_payload_hash,
    CASE WHEN v_idemp_key IS NOT NULL THEN v_snapshot ELSE NULL END,
    v_now,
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
    v_audit_log_id,
    p_organization_id,
    v_actor_user_id,
    'SHIPMENT_CREATED',
    'shipment',
    v_shipment_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    NULL,
    v_snapshot
  );

  RETURN QUERY SELECT
    v_shipment_id,
    v_audit_log_id,
    p_order_id,
    v_ord.external_order_ref,
    v_ord.expected_cod_poisha,
    p_courier_id,
    v_cour.code,
    v_cour.display_name,
    v_consignment,
    'DISPATCHED'::text,
    p_dispatch_date,
    NULL::date,
    v_route_zone,
    'BDT'::text,
    0::bigint,
    'MANUAL'::text,
    v_note,
    1,
    v_now,
    v_now,
    false;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_create_shipment(text, uuid, uuid, uuid, text, date, text, text, text, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 8. Narrowly Scoped Gateway: Update Eligible Shipment Fields (OWNER / ADMIN / OPERATIONS)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_update_shipment(
  p_auth_user_id text,
  p_organization_id uuid,
  p_shipment_id uuid,
  p_expected_row_version integer,
  p_consignment_id text DEFAULT NULL,
  p_dispatch_date date DEFAULT NULL,
  p_route_zone_set boolean DEFAULT false,
  p_route_zone text DEFAULT NULL,
  p_note_set boolean DEFAULT false,
  p_note text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS TABLE (
  shipment_id uuid,
  audit_log_id uuid,
  order_id uuid,
  order_external_ref text,
  order_expected_cod_poisha bigint,
  courier_id uuid,
  courier_code text,
  courier_display_name text,
  consignment_id text,
  status text,
  dispatch_date date,
  status_date date,
  route_zone text,
  currency_code text,
  cod_collected_poisha bigint,
  data_source text,
  note text,
  row_version integer,
  created_at timestamptz,
  updated_at timestamptz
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
  v_cur record;
  v_ord_ref text;
  v_ord_cod bigint;
  v_cour_code text;
  v_cour_name text;
  v_next_consignment text;
  v_next_dispatch_date date;
  v_next_route_zone text;
  v_next_note text;
  v_next_version integer;
  v_now timestamptz;
  v_audit_log_id uuid;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_shipment_id IS NULL
     OR p_expected_row_version IS NULL OR p_expected_row_version < 1 THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required shipment update identifiers are missing'
      USING ERRCODE = '22023';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  SELECT u.email_verified INTO v_email_verified FROM auth."user" AS u WHERE u.id = p_auth_user_id;
  IF v_email_verified IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified email is required' USING ERRCODE = '42501';
  END IF;

  SELECT du.id, du.is_active INTO v_actor_user_id, v_actor_active
    FROM public.users AS du WHERE du.auth_user_id = p_auth_user_id;
  IF v_actor_user_id IS NULL OR v_actor_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active domain identity is required' USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active INTO v_org_active FROM public.organizations AS o WHERE o.id = p_organization_id;
  IF v_org_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization is inactive or inaccessible' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status INTO v_actor_role, v_actor_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id AND m.user_id = v_actor_user_id;

  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active membership is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_membership_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot manage shipments' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role NOT IN ('OWNER', 'ADMIN', 'OPERATIONS') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: Only OWNER, ADMIN, and OPERATIONS roles may update shipments'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.id, s.order_id, s.courier_id, s.consignment_id, s.status, s.dispatch_date, s.status_date,
         s.route_zone, s.currency_code, s.cod_collected_poisha, s.data_source, s.note, s.row_version,
         s.created_at, s.updated_at
    INTO v_cur
    FROM public.shipments AS s
   WHERE s.organization_id = p_organization_id
     AND s.id = p_shipment_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHIPMENT_NOT_FOUND: Shipment not found in this organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_cur.row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_SHIPMENT_VERSION: Shipment was modified by another session'
      USING ERRCODE = 'P0001';
  END IF;

  v_next_consignment := CASE WHEN p_consignment_id IS NOT NULL THEN trim(p_consignment_id) ELSE v_cur.consignment_id END;
  IF length(v_next_consignment) < 1 OR length(v_next_consignment) > 80 THEN
    RAISE EXCEPTION 'INVALID_CONSIGNMENT_ID: Consignment reference must be 1 to 80 characters'
      USING ERRCODE = '22023';
  END IF;

  v_next_dispatch_date := COALESCE(p_dispatch_date, v_cur.dispatch_date);
  v_next_route_zone := CASE WHEN p_route_zone_set THEN NULLIF(trim(COALESCE(p_route_zone, '')), '') ELSE v_cur.route_zone END;
  IF v_next_route_zone IS NOT NULL AND length(v_next_route_zone) > 80 THEN
    RAISE EXCEPTION 'INVALID_ROUTE_ZONE: Route zone must be 80 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_next_note := CASE WHEN p_note_set THEN trim(COALESCE(p_note, '')) ELSE v_cur.note END;
  IF length(v_next_note) > 500 THEN
    RAISE EXCEPTION 'INVALID_SHIPMENT_NOTE: Note must be 500 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_next_version := v_cur.row_version + 1;
  v_now := pg_catalog.now();

  -- shipments_integrity_trg enforces CANCELLED immutability, finalized-state locks, and settlement-item locks
  UPDATE public.shipments
     SET consignment_id = v_next_consignment,
         dispatch_date = v_next_dispatch_date,
         route_zone = v_next_route_zone,
         note = v_next_note,
         row_version = v_next_version,
         updated_at = v_now
   WHERE public.shipments.organization_id = p_organization_id
     AND public.shipments.id = p_shipment_id;

  IF v_cur.order_id IS NOT NULL THEN
    SELECT o.external_order_ref, o.expected_cod_poisha
      INTO v_ord_ref, v_ord_cod
      FROM public.orders AS o
     WHERE o.organization_id = p_organization_id
       AND o.id = v_cur.order_id;
  END IF;

  SELECT c.code, c.display_name
    INTO v_cour_code, v_cour_name
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = v_cur.courier_id;

  INSERT INTO public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    request_id,
    before_state,
    after_state
  ) VALUES (
    p_organization_id,
    v_actor_user_id,
    'SHIPMENT_UPDATED',
    'shipment',
    p_shipment_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    pg_catalog.jsonb_build_object(
      'consignmentId', v_cur.consignment_id,
      'dispatchDate', v_cur.dispatch_date::text,
      'routeZone', v_cur.route_zone,
      'note', v_cur.note,
      'rowVersion', v_cur.row_version
    ),
    pg_catalog.jsonb_build_object(
      'consignmentId', v_next_consignment,
      'dispatchDate', v_next_dispatch_date::text,
      'routeZone', v_next_route_zone,
      'note', v_next_note,
      'rowVersion', v_next_version
    )
  )
  RETURNING public.audit_logs.id INTO v_audit_log_id;

  RETURN QUERY SELECT
    p_shipment_id,
    v_audit_log_id,
    v_cur.order_id,
    v_ord_ref,
    v_ord_cod,
    v_cur.courier_id,
    v_cour_code,
    v_cour_name,
    v_next_consignment,
    v_cur.status,
    v_next_dispatch_date,
    v_cur.status_date,
    v_next_route_zone,
    trim(v_cur.currency_code)::text,
    v_cur.cod_collected_poisha,
    v_cur.data_source,
    v_next_note,
    v_next_version,
    v_cur.created_at,
    v_now;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_update_shipment(text, uuid, uuid, integer, text, date, boolean, text, boolean, text, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 9. Narrowly Scoped Gateway: Transition Shipment Status (OWNER / ADMIN / OPERATIONS)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_transition_shipment_status(
  p_auth_user_id text,
  p_organization_id uuid,
  p_shipment_id uuid,
  p_expected_row_version integer,
  p_new_status text,
  p_status_date date,
  p_cod_collected_poisha bigint DEFAULT NULL,
  p_note text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS TABLE (
  shipment_id uuid,
  audit_log_id uuid,
  order_id uuid,
  order_external_ref text,
  order_expected_cod_poisha bigint,
  courier_id uuid,
  courier_code text,
  courier_display_name text,
  consignment_id text,
  status text,
  dispatch_date date,
  status_date date,
  route_zone text,
  currency_code text,
  cod_collected_poisha bigint,
  data_source text,
  note text,
  row_version integer,
  created_at timestamptz,
  updated_at timestamptz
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
  v_linked_order_id uuid;
  v_ord_ref text;
  v_ord_cod bigint;
  v_cur record;
  v_cour_code text;
  v_cour_name text;
  v_next_cod bigint;
  v_next_note text;
  v_next_version integer;
  v_now timestamptz;
  v_audit_log_id uuid;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL OR p_shipment_id IS NULL
     OR p_expected_row_version IS NULL OR p_expected_row_version < 1
     OR p_new_status IS NULL OR p_status_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required shipment status transition parameters are missing'
      USING ERRCODE = '22023';
  END IF;

  IF p_new_status NOT IN ('DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED') THEN
    RAISE EXCEPTION 'INVALID_SHIPMENT_STATUS_TRANSITION: Target status % is not a valid transition destination', p_new_status
      USING ERRCODE = 'P0001';
  END IF;

  v_ctx_org_id := public.app_current_org_id();
  IF v_ctx_org_id IS NULL OR v_ctx_org_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match target organization'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtext('clearcod:org-team:' || p_organization_id::text)
  );

  SELECT u.email_verified INTO v_email_verified FROM auth."user" AS u WHERE u.id = p_auth_user_id;
  IF v_email_verified IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified email is required' USING ERRCODE = '42501';
  END IF;

  SELECT du.id, du.is_active INTO v_actor_user_id, v_actor_active
    FROM public.users AS du WHERE du.auth_user_id = p_auth_user_id;
  IF v_actor_user_id IS NULL OR v_actor_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active domain identity is required' USING ERRCODE = '42501';
  END IF;

  SELECT o.is_active INTO v_org_active FROM public.organizations AS o WHERE o.id = p_organization_id;
  IF v_org_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization is inactive or inaccessible' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.status INTO v_actor_role, v_actor_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id AND m.user_id = v_actor_user_id;

  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active membership is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_membership_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot manage shipments' USING ERRCODE = '42501';
  END IF;
  IF v_actor_role NOT IN ('OWNER', 'ADMIN', 'OPERATIONS') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: Only OWNER, ADMIN, and OPERATIONS roles may transition shipment status'
      USING ERRCODE = '42501';
  END IF;

  -- Preserve deterministic lock order: org-team -> orders (if linked) -> shipments
  SELECT s.order_id
    INTO v_linked_order_id
    FROM public.shipments AS s
   WHERE s.organization_id = p_organization_id
     AND s.id = p_shipment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHIPMENT_NOT_FOUND: Shipment not found in this organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_linked_order_id IS NOT NULL THEN
    SELECT o.external_order_ref, o.expected_cod_poisha
      INTO v_ord_ref, v_ord_cod
      FROM public.orders AS o
     WHERE o.organization_id = p_organization_id
       AND o.id = v_linked_order_id
       FOR UPDATE;
  END IF;

  SELECT s.id, s.order_id, s.courier_id, s.consignment_id, s.status, s.dispatch_date, s.status_date,
         s.route_zone, s.currency_code, s.cod_collected_poisha, s.data_source, s.note, s.row_version,
         s.created_at, s.updated_at
    INTO v_cur
    FROM public.shipments AS s
   WHERE s.organization_id = p_organization_id
     AND s.id = p_shipment_id
     FOR UPDATE;

  IF v_cur.row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_SHIPMENT_VERSION: Shipment was modified by another session'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_cur.status <> 'DISPATCHED' THEN
    RAISE EXCEPTION 'INVALID_SHIPMENT_STATUS_TRANSITION: Shipment in status % cannot transition to %', v_cur.status, p_new_status
      USING ERRCODE = 'P0001';
  END IF;

  IF p_status_date < v_cur.dispatch_date THEN
    RAISE EXCEPTION 'INVALID_STATUS_DATE: Delivery or return status date cannot precede dispatch date'
      USING ERRCODE = '22023';
  END IF;

  -- Derive monetary COD basis from trusted order data (never unrestricted client override)
  IF p_new_status = 'DELIVERED' THEN
    IF v_ord_cod IS NULL THEN
      RAISE EXCEPTION 'ORDER_NOT_FOUND: Linked order is required to derive delivered COD amount'
        USING ERRCODE = 'P0001';
    END IF;
    IF p_cod_collected_poisha IS NOT NULL AND p_cod_collected_poisha IS DISTINCT FROM v_ord_cod THEN
      RAISE EXCEPTION 'SHIPMENT_COD_OVERRIDE_FORBIDDEN: Full DELIVERED status derives exact COD from the linked order; use PARTIAL_DELIVERED for partial collection'
        USING ERRCODE = 'P0001';
    END IF;
    v_next_cod := v_ord_cod;
  ELSIF p_new_status = 'PARTIAL_DELIVERED' THEN
    IF p_cod_collected_poisha IS NULL OR p_cod_collected_poisha < 0 THEN
      RAISE EXCEPTION 'INVALID_PARTIAL_COD: Partial delivery requires a non-negative integer codCollectedPoisha'
        USING ERRCODE = '22023';
    END IF;
    IF v_ord_cod IS NOT NULL AND p_cod_collected_poisha > v_ord_cod THEN
      RAISE EXCEPTION 'SHIPMENT_COD_EXCEEDS_ORDER_EXPECTED: Partial collected COD cannot exceed linked order expected COD'
        USING ERRCODE = 'P0001';
    END IF;
    v_next_cod := p_cod_collected_poisha;
  ELSE
    -- RETURNED or CANCELLED
    IF p_cod_collected_poisha IS NOT NULL AND p_cod_collected_poisha <> 0 THEN
      RAISE EXCEPTION 'INVALID_RETURN_COD: RETURNED or CANCELLED shipments cannot record positive collected COD'
        USING ERRCODE = '22023';
    END IF;
    v_next_cod := 0;
  END IF;

  v_next_note := CASE
    WHEN p_note IS NOT NULL AND length(trim(p_note)) > 0 THEN trim(p_note)
    ELSE v_cur.note
  END;
  IF length(v_next_note) > 500 THEN
    RAISE EXCEPTION 'INVALID_SHIPMENT_NOTE: Note must be 500 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_next_version := v_cur.row_version + 1;
  v_now := pg_catalog.now();

  UPDATE public.shipments
     SET status = p_new_status,
         status_date = p_status_date,
         cod_collected_poisha = v_next_cod,
         note = v_next_note,
         row_version = v_next_version,
         updated_at = v_now
   WHERE public.shipments.organization_id = p_organization_id
     AND public.shipments.id = p_shipment_id;

  SELECT c.code, c.display_name
    INTO v_cour_code, v_cour_name
    FROM public.couriers AS c
   WHERE c.organization_id = p_organization_id
     AND c.id = v_cur.courier_id;

  INSERT INTO public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    request_id,
    before_state,
    after_state
  ) VALUES (
    p_organization_id,
    v_actor_user_id,
    'SHIPMENT_STATUS_TRANSITIONED',
    'shipment',
    p_shipment_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    pg_catalog.jsonb_build_object(
      'status', v_cur.status,
      'statusDate', v_cur.status_date,
      'codCollectedPoisha', v_cur.cod_collected_poisha::text,
      'rowVersion', v_cur.row_version
    ),
    pg_catalog.jsonb_build_object(
      'fromStatus', v_cur.status,
      'toStatus', p_new_status,
      'status', p_new_status,
      'statusDate', p_status_date::text,
      'codCollectedPoisha', v_next_cod::text,
      'orderExpectedCodPoisha', COALESCE(v_ord_cod::text, NULL),
      'dataSource', v_cur.data_source,
      'paymentProofNotice', 'MANUAL_STATUS_NOT_MERCHANT_PAYMENT_PROOF',
      'note', v_next_note,
      'rowVersion', v_next_version
    )
  )
  RETURNING public.audit_logs.id INTO v_audit_log_id;

  RETURN QUERY SELECT
    p_shipment_id,
    v_audit_log_id,
    v_cur.order_id,
    v_ord_ref,
    v_ord_cod,
    v_cur.courier_id,
    v_cour_code,
    v_cour_name,
    v_cur.consignment_id,
    p_new_status,
    v_cur.dispatch_date,
    p_status_date,
    v_cur.route_zone,
    trim(v_cur.currency_code)::text,
    v_next_cod,
    v_cur.data_source,
    v_next_note,
    v_next_version,
    v_cur.created_at,
    v_now;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_transition_shipment_status(text, uuid, uuid, integer, text, date, bigint, text, text) FROM PUBLIC;
