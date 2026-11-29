-- ClearCOD Reviewed Orders Management Write Gateway & Integrity Migration (0014)
--
-- Security, Lifecycle & Concurrency Protections:
--   1. No permanent order deletion (`orders_no_delete_trg` BEFORE DELETE).
--   2. Database-level order mutation integrity trigger (`orders_integrity_trg` BEFORE UPDATE):
--        - Enforces fail-closed `app.current_org_id = NEW.organization_id`
--        - Protects `organization_id` and stored idempotency metadata as immutable
--        - Blocks invalid status transitions (FULFILLED cannot revert/cancel; CANCELLED is terminal)
--        - Blocks changing `external_order_ref`, `order_date`, `expected_cod_poisha`, or
--          cancelling an order when any linked `public.shipments` exist — protecting
--          shipments, settlements, and financial reconciliation even against direct SQL edits
--   3. Three narrowly scoped SECURITY DEFINER gateway functions owned by `clearcod_order_definer`
--      (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, fixed `search_path = pg_catalog, pg_temp`,
--      zero dynamic SQL):
--        - `public.app_create_order(...)` — durable SHA-256 idempotency, case-insensitive
--          tenant ref uniqueness, `OWNER`/`ADMIN`/`OPERATIONS` RBAC, atomic `ORDER_CREATED` audit
--        - `public.app_update_order(...)` — optimistic concurrency (`row_version`), shipment
--          lock checks, valid status transitions, atomic `ORDER_UPDATED` audit
--        - `public.app_cancel_order(...)` — optimistic concurrency (`row_version`), `OPEN`-only,
--          zero linked shipments/settlements check, atomic `ORDER_CANCELLED` audit
--   4. Locking Protocol (Deadlock-Free with Team & Future Step 07D Shipment Services):
--        1) `clearcod:order-idemp:<org>:<key>` (advisory lock on create only)
--        2) `clearcod:org-team:<org>` (SHARED advisory lock — serializes with exclusive team edits)
--        3) `public.orders` row (`FOR UPDATE` — future Step 07D shipment creation MUST lock parent
--           order row before inserting into `public.shipments`)

-- ---------------------------------------------------------------------------
-- 1. Block permanent deletion of orders
-- ---------------------------------------------------------------------------
CREATE TRIGGER orders_no_delete_trg
  BEFORE DELETE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.prevent_financial_record_deletion();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Database-level order mutation & shipment-link integrity trigger
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_order_mutation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_shipment_count bigint;
BEGIN
  IF public.app_current_org_id() IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: Active tenant context must match organization_id'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'ORDER_ORG_IMMUTABLE: Order organization_id cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.idempotency_payload_hash IS DISTINCT FROM OLD.idempotency_payload_hash
     OR NEW.idempotency_response IS DISTINCT FROM OLD.idempotency_response THEN
    RAISE EXCEPTION 'ORDER_IDEMPOTENCY_IMMUTABLE: Order idempotency metadata cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  -- Terminal CANCELLED immutability
  IF OLD.order_status = 'CANCELLED' THEN
    RAISE EXCEPTION 'ORDER_CANCELLED_IMMUTABLE: Cancelled orders are terminal historical records and cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  -- FULFILLED status transition & financial lock protection
  IF OLD.order_status = 'FULFILLED' THEN
    IF NEW.order_status IS DISTINCT FROM 'FULFILLED' THEN
      RAISE EXCEPTION 'INVALID_ORDER_STATUS_TRANSITION: Fulfilled orders cannot transition to %', NEW.order_status
        USING ERRCODE = 'P0001';
    END IF;
    IF NEW.external_order_ref IS DISTINCT FROM OLD.external_order_ref
       OR NEW.order_date IS DISTINCT FROM OLD.order_date
       OR NEW.expected_cod_poisha IS DISTINCT FROM OLD.expected_cod_poisha THEN
      RAISE EXCEPTION 'ORDER_FULFILLED_FIELDS_LOCKED: Core order reference, date, and COD amount cannot be changed once fulfilled'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Shipment-linked financial & cancellation lock protection
  IF NEW.order_status = 'CANCELLED'
     OR NEW.external_order_ref IS DISTINCT FROM OLD.external_order_ref
     OR NEW.order_date IS DISTINCT FROM OLD.order_date
     OR NEW.expected_cod_poisha IS DISTINCT FROM OLD.expected_cod_poisha THEN
    SELECT count(*)::bigint
      INTO v_shipment_count
      FROM public.shipments AS s
     WHERE s.organization_id = NEW.organization_id
       AND s.order_id = NEW.id;

    IF v_shipment_count > 0 THEN
      IF NEW.order_status = 'CANCELLED' THEN
        RAISE EXCEPTION 'ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS: Orders linked to shipments cannot be cancelled'
          USING ERRCODE = 'P0001';
      END IF;
      RAISE EXCEPTION 'ORDER_LINKED_TO_SHIPMENT_LOCKED: Order reference, date, and expected COD amount cannot be modified after shipment linkage'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.enforce_order_mutation_integrity() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER orders_integrity_trg
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.enforce_order_mutation_integrity();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Narrowly Scoped Gateway: Create Order (Idempotent + Audited)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_create_order(
  p_auth_user_id text,
  p_organization_id uuid,
  p_external_order_ref text,
  p_order_date date,
  p_expected_cod_poisha bigint,
  p_customer_name text DEFAULT NULL,
  p_customer_phone text DEFAULT NULL,
  p_notes text DEFAULT '',
  p_request_id text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS TABLE (
  order_id uuid,
  audit_log_id uuid,
  external_order_ref text,
  order_date date,
  currency_code text,
  expected_cod_poisha bigint,
  order_status text,
  customer_name text,
  customer_phone text,
  notes text,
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
  v_ref text;
  v_customer_name text;
  v_customer_phone text;
  v_notes text;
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
  v_existing_order_id uuid;
  v_order_id uuid;
  v_audit_log_id uuid;
  v_now timestamptz;
  v_response_snapshot jsonb;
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

  v_ref := trim(COALESCE(p_external_order_ref, ''));
  IF length(v_ref) < 1 OR length(v_ref) > 80 THEN
    RAISE EXCEPTION 'INVALID_ORDER_REF: Order reference must be 1 to 80 characters'
      USING ERRCODE = '22023';
  END IF;

  IF p_order_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_ORDER_DATE: Order date is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_expected_cod_poisha IS NULL OR p_expected_cod_poisha < 0 THEN
    RAISE EXCEPTION 'INVALID_COD_AMOUNT: Expected COD amount must be a non-negative integer in poisha'
      USING ERRCODE = '22023';
  END IF;

  v_customer_name := NULLIF(trim(COALESCE(p_customer_name, '')), '');
  IF v_customer_name IS NOT NULL AND length(v_customer_name) > 120 THEN
    RAISE EXCEPTION 'INVALID_CUSTOMER_NAME: Customer name must be 120 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_customer_phone := NULLIF(trim(COALESCE(p_customer_phone, '')), '');
  IF v_customer_phone IS NOT NULL AND (length(v_customer_phone) < 6 OR length(v_customer_phone) > 32) THEN
    RAISE EXCEPTION 'INVALID_CUSTOMER_PHONE: Customer phone must be 6 to 32 characters'
      USING ERRCODE = '22023';
  END IF;

  v_notes := trim(COALESCE(p_notes, ''));
  IF length(v_notes) > 500 THEN
    RAISE EXCEPTION 'INVALID_ORDER_NOTES: Notes must be 500 characters or fewer'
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
          lower(v_ref) || '|' ||
          p_order_date::text || '|' ||
          p_expected_cod_poisha::text || '|' ||
          COALESCE(v_customer_name, '') || '|' ||
          COALESCE(v_customer_phone, '') || '|' ||
          v_notes
        )::bytea
      ),
      'hex'
    );

    -- Global Lock Order Step 1: serialize identical idempotency keys per organization
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('clearcod:order-idemp:' || p_organization_id::text || ':' || v_idemp_key)
    );
  END IF;

  -- Global Lock Order Step 2: coordinate with concurrent team role/status changes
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
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot manage orders'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_membership_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization membership is required'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_role NOT IN ('OWNER', 'ADMIN', 'OPERATIONS') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: orders:write permission is required'
      USING ERRCODE = '42501';
  END IF;

  -- Durable idempotency lookup AFTER authorization
  IF v_idemp_key IS NOT NULL THEN
    SELECT o.idempotency_payload_hash, o.idempotency_response
      INTO v_existing_hash, v_existing_resp
      FROM public.orders AS o
     WHERE o.organization_id = p_organization_id
       AND o.idempotency_key = v_idemp_key
     LIMIT 1;

    IF FOUND THEN
      IF v_existing_hash IS DISTINCT FROM v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: Idempotency key was already used with a different order payload'
          USING ERRCODE = '23505';
      END IF;

      IF v_existing_resp IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: Stored idempotency record is incomplete'
          USING ERRCODE = '23505';
      END IF;

      RETURN QUERY
        SELECT
          (v_existing_resp ->> 'orderId')::uuid,
          (v_existing_resp ->> 'auditLogId')::uuid,
          (v_existing_resp ->> 'externalOrderRef')::text,
          (v_existing_resp ->> 'orderDate')::date,
          (v_existing_resp ->> 'currencyCode')::text,
          (v_existing_resp ->> 'expectedCodPoisha')::bigint,
          (v_existing_resp ->> 'orderStatus')::text,
          NULLIF(v_existing_resp ->> 'customerName', '')::text,
          NULLIF(v_existing_resp ->> 'customerPhone', '')::text,
          COALESCE(v_existing_resp ->> 'notes', '')::text,
          (v_existing_resp ->> 'rowVersion')::integer,
          (v_existing_resp ->> 'createdAt')::timestamptz,
          (v_existing_resp ->> 'updatedAt')::timestamptz,
          true;
      RETURN;
    END IF;
  END IF;

  -- Check tenant-scoped case-insensitive duplicate order reference
  SELECT o.id
    INTO v_existing_order_id
    FROM public.orders AS o
   WHERE o.organization_id = p_organization_id
     AND lower(trim(o.external_order_ref)) = lower(v_ref)
   LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'DUPLICATE_ORDER_REF: An order with this reference already exists in your organization'
      USING ERRCODE = '23505';
  END IF;

  v_order_id := pg_catalog.gen_random_uuid();
  v_audit_log_id := pg_catalog.gen_random_uuid();
  v_now := now();

  IF v_idemp_key IS NOT NULL THEN
    v_response_snapshot := pg_catalog.jsonb_build_object(
      'orderId', v_order_id::text,
      'auditLogId', v_audit_log_id::text,
      'externalOrderRef', v_ref,
      'orderDate', p_order_date::text,
      'currencyCode', 'BDT',
      'expectedCodPoisha', p_expected_cod_poisha::text,
      'orderStatus', 'OPEN',
      'customerName', v_customer_name,
      'customerPhone', v_customer_phone,
      'notes', v_notes,
      'rowVersion', 1,
      'createdAt', v_now::text,
      'updatedAt', v_now::text
    );
  END IF;

  INSERT INTO public.orders (
    id,
    organization_id,
    external_order_ref,
    order_date,
    currency_code,
    expected_cod_poisha,
    order_status,
    customer_name,
    customer_phone,
    notes,
    row_version,
    idempotency_key,
    idempotency_payload_hash,
    idempotency_response,
    created_at,
    updated_at
  )
  VALUES (
    v_order_id,
    p_organization_id,
    v_ref,
    p_order_date,
    'BDT',
    p_expected_cod_poisha,
    'OPEN',
    v_customer_name,
    v_customer_phone,
    v_notes,
    1,
    v_idemp_key,
    v_payload_hash,
    v_response_snapshot,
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
  )
  VALUES (
    v_audit_log_id,
    p_organization_id,
    v_actor_user_id,
    'ORDER_CREATED',
    'order',
    v_order_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    NULL,
    pg_catalog.jsonb_build_object(
      'actorRole', v_actor_role,
      'externalOrderRef', v_ref,
      'orderDate', p_order_date::text,
      'expectedCodPoisha', p_expected_cod_poisha::text,
      'orderStatus', 'OPEN',
      'rowVersion', 1
    )
  );

  RETURN QUERY
    SELECT
      v_order_id,
      v_audit_log_id,
      v_ref,
      p_order_date,
      'BDT'::text,
      p_expected_cod_poisha,
      'OPEN'::text,
      v_customer_name,
      v_customer_phone,
      v_notes,
      1,
      v_now,
      v_now,
      false;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_create_order(text, uuid, text, date, bigint, text, text, text, text, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Narrowly Scoped Gateway: Update Order (Optimistic Concurrency + Shipment Lock)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_update_order(
  p_auth_user_id text,
  p_organization_id uuid,
  p_order_id uuid,
  p_expected_row_version integer,
  p_external_order_ref text DEFAULT NULL,
  p_order_date date DEFAULT NULL,
  p_expected_cod_poisha bigint DEFAULT NULL,
  p_customer_name_set boolean DEFAULT false,
  p_customer_name text DEFAULT NULL,
  p_customer_phone_set boolean DEFAULT false,
  p_customer_phone text DEFAULT NULL,
  p_notes_set boolean DEFAULT false,
  p_notes text DEFAULT NULL,
  p_order_status text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS TABLE (
  order_id uuid,
  audit_log_id uuid,
  external_order_ref text,
  order_date date,
  currency_code text,
  expected_cod_poisha bigint,
  order_status text,
  customer_name text,
  customer_phone text,
  notes text,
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
  v_cur public.orders%ROWTYPE;
  v_next_ref text;
  v_next_date date;
  v_next_cod bigint;
  v_next_customer_name text;
  v_next_customer_phone text;
  v_next_notes text;
  v_next_status text;
  v_shipment_count bigint;
  v_settlement_item_count bigint;
  v_dup_id uuid;
  v_audit_log_id uuid;
  v_action text;
  v_updated_at timestamptz;
BEGIN
  IF p_auth_user_id IS NULL
     OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL
     OR p_order_id IS NULL
     OR p_expected_row_version IS NULL
     OR p_expected_row_version < 1 THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required order update parameters are missing or invalid'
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

  -- Coordinate with concurrent team role/status changes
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
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot manage orders'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_membership_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization membership is required'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_role NOT IN ('OWNER', 'ADMIN', 'OPERATIONS') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: orders:write permission is required'
      USING ERRCODE = '42501';
  END IF;

  -- Lock target order row FIRST (matches future Step 07D shipment creation lock order)
  SELECT *
    INTO v_cur
    FROM public.orders AS o
   WHERE o.organization_id = p_organization_id
     AND o.id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: Order not found within the active organization'
      USING ERRCODE = 'P0001';
  END IF;

  -- Optimistic concurrency check
  IF v_cur.row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_ORDER_VERSION: Order was modified by another user; reload and retry'
      USING ERRCODE = '40001';
  END IF;

  IF v_cur.order_status = 'CANCELLED' THEN
    RAISE EXCEPTION 'ORDER_CANCELLED_IMMUTABLE: Cancelled orders cannot be modified'
      USING ERRCODE = 'P0001';
  END IF;

  v_next_ref := CASE
    WHEN p_external_order_ref IS NOT NULL THEN trim(p_external_order_ref)
    ELSE v_cur.external_order_ref
  END;
  IF length(v_next_ref) < 1 OR length(v_next_ref) > 80 THEN
    RAISE EXCEPTION 'INVALID_ORDER_REF: Order reference must be 1 to 80 characters'
      USING ERRCODE = '22023';
  END IF;

  v_next_date := COALESCE(p_order_date, v_cur.order_date);

  v_next_cod := COALESCE(p_expected_cod_poisha, v_cur.expected_cod_poisha);
  IF v_next_cod < 0 THEN
    RAISE EXCEPTION 'INVALID_COD_AMOUNT: Expected COD amount must be a non-negative integer in poisha'
      USING ERRCODE = '22023';
  END IF;

  v_next_customer_name := CASE
    WHEN p_customer_name_set THEN NULLIF(trim(COALESCE(p_customer_name, '')), '')
    ELSE v_cur.customer_name
  END;
  IF v_next_customer_name IS NOT NULL AND length(v_next_customer_name) > 120 THEN
    RAISE EXCEPTION 'INVALID_CUSTOMER_NAME: Customer name must be 120 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_next_customer_phone := CASE
    WHEN p_customer_phone_set THEN NULLIF(trim(COALESCE(p_customer_phone, '')), '')
    ELSE v_cur.customer_phone
  END;
  IF v_next_customer_phone IS NOT NULL AND (length(v_next_customer_phone) < 6 OR length(v_next_customer_phone) > 32) THEN
    RAISE EXCEPTION 'INVALID_CUSTOMER_PHONE: Customer phone must be 6 to 32 characters'
      USING ERRCODE = '22023';
  END IF;

  v_next_notes := CASE
    WHEN p_notes_set THEN trim(COALESCE(p_notes, ''))
    ELSE v_cur.notes
  END;
  IF length(v_next_notes) > 500 THEN
    RAISE EXCEPTION 'INVALID_ORDER_NOTES: Notes must be 500 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

  v_next_status := COALESCE(p_order_status, v_cur.order_status);
  IF v_next_status NOT IN ('OPEN', 'FULFILLED', 'CANCELLED') THEN
    RAISE EXCEPTION 'INVALID_ORDER_STATUS: Unsupported order status'
      USING ERRCODE = '22023';
  END IF;

  -- Status transition & FULFILLED lock enforcement
  IF v_cur.order_status = 'FULFILLED' THEN
    IF v_next_status IS DISTINCT FROM 'FULFILLED' THEN
      RAISE EXCEPTION 'INVALID_ORDER_STATUS_TRANSITION: Fulfilled orders cannot transition to %', v_next_status
        USING ERRCODE = 'P0001';
    END IF;
    IF v_next_ref IS DISTINCT FROM v_cur.external_order_ref
       OR v_next_date IS DISTINCT FROM v_cur.order_date
       OR v_next_cod IS DISTINCT FROM v_cur.expected_cod_poisha THEN
      RAISE EXCEPTION 'ORDER_FULFILLED_FIELDS_LOCKED: Reference, date, and COD amount cannot be changed once fulfilled'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Check linked shipments and settlement items under order row lock
  SELECT count(*)::bigint
    INTO v_shipment_count
    FROM public.shipments AS s
   WHERE s.organization_id = p_organization_id
     AND s.order_id = p_order_id;

  SELECT count(*)::bigint
    INTO v_settlement_item_count
    FROM public.settlement_items AS si
    JOIN public.shipments AS s
      ON s.organization_id = si.organization_id
     AND s.id = si.shipment_id
   WHERE si.organization_id = p_organization_id
     AND s.order_id = p_order_id;

  IF (v_shipment_count > 0 OR v_settlement_item_count > 0) THEN
    IF v_next_status = 'CANCELLED' THEN
      RAISE EXCEPTION 'ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS: Orders linked to shipments or settlements cannot be cancelled'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_next_ref IS DISTINCT FROM v_cur.external_order_ref
       OR v_next_date IS DISTINCT FROM v_cur.order_date
       OR v_next_cod IS DISTINCT FROM v_cur.expected_cod_poisha THEN
      RAISE EXCEPTION 'ORDER_LINKED_TO_SHIPMENT_LOCKED: Order reference, date, and expected COD amount cannot be modified after shipment linkage'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Duplicate reference check if ref changed
  IF lower(v_next_ref) IS DISTINCT FROM lower(trim(v_cur.external_order_ref)) THEN
    SELECT o.id
      INTO v_dup_id
      FROM public.orders AS o
     WHERE o.organization_id = p_organization_id
       AND lower(trim(o.external_order_ref)) = lower(v_next_ref)
       AND o.id <> p_order_id
     LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'DUPLICATE_ORDER_REF: Another order with this reference already exists in your organization'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  UPDATE public.orders AS o
     SET external_order_ref = v_next_ref,
         order_date = v_next_date,
         expected_cod_poisha = v_next_cod,
         customer_name = v_next_customer_name,
         customer_phone = v_next_customer_phone,
         notes = v_next_notes,
         order_status = v_next_status,
         row_version = v_cur.row_version + 1
   WHERE o.organization_id = p_organization_id
     AND o.id = p_order_id
   RETURNING o.updated_at INTO v_updated_at;

  v_action := CASE
    WHEN v_next_status = 'CANCELLED' AND v_cur.order_status <> 'CANCELLED' THEN 'ORDER_CANCELLED'
    WHEN v_next_status IS DISTINCT FROM v_cur.order_status THEN 'ORDER_STATUS_CHANGED'
    ELSE 'ORDER_UPDATED'
  END;

  v_audit_log_id := pg_catalog.gen_random_uuid();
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
    v_action,
    'order',
    p_order_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    pg_catalog.jsonb_build_object(
      'actorRole', v_actor_role,
      'externalOrderRef', v_cur.external_order_ref,
      'orderDate', v_cur.order_date::text,
      'expectedCodPoisha', v_cur.expected_cod_poisha::text,
      'orderStatus', v_cur.order_status,
      'rowVersion', v_cur.row_version
    ),
    pg_catalog.jsonb_build_object(
      'actorRole', v_actor_role,
      'externalOrderRef', v_next_ref,
      'orderDate', v_next_date::text,
      'expectedCodPoisha', v_next_cod::text,
      'orderStatus', v_next_status,
      'rowVersion', v_cur.row_version + 1
    )
  );

  RETURN QUERY
    SELECT
      p_order_id,
      v_audit_log_id,
      v_next_ref,
      v_next_date,
      trim(v_cur.currency_code)::text,
      v_next_cod,
      v_next_status,
      v_next_customer_name,
      v_next_customer_phone,
      v_next_notes,
      v_cur.row_version + 1,
      v_cur.created_at,
      v_updated_at;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_update_order(text, uuid, uuid, integer, text, date, bigint, boolean, text, boolean, text, boolean, text, text, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. Narrowly Scoped Gateway: Cancel Order (OPEN + Unlinked Only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_cancel_order(
  p_auth_user_id text,
  p_organization_id uuid,
  p_order_id uuid,
  p_expected_row_version integer,
  p_reason text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS TABLE (
  order_id uuid,
  audit_log_id uuid,
  external_order_ref text,
  order_status text,
  row_version integer,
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
  v_cur public.orders%ROWTYPE;
  v_shipment_count bigint;
  v_settlement_item_count bigint;
  v_reason text;
  v_audit_log_id uuid;
  v_updated_at timestamptz;
BEGIN
  IF p_auth_user_id IS NULL
     OR length(trim(p_auth_user_id)) = 0
     OR p_organization_id IS NULL
     OR p_order_id IS NULL
     OR p_expected_row_version IS NULL
     OR p_expected_row_version < 1 THEN
    RAISE EXCEPTION 'INVALID_PARAMETERS: Required cancellation parameters are missing or invalid'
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

  v_reason := NULLIF(trim(COALESCE(p_reason, '')), '');
  IF v_reason IS NOT NULL AND length(v_reason) > 240 THEN
    RAISE EXCEPTION 'INVALID_CANCEL_REASON: Cancellation reason must be 240 characters or fewer'
      USING ERRCODE = '22023';
  END IF;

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
    RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Suspended members cannot cancel orders'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_membership_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization membership is required'
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_role NOT IN ('OWNER', 'ADMIN', 'OPERATIONS') THEN
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: orders:write permission is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_cur
    FROM public.orders AS o
   WHERE o.organization_id = p_organization_id
     AND o.id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: Order not found within the active organization'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_cur.row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'STALE_ORDER_VERSION: Order was modified by another user; reload and retry'
      USING ERRCODE = '40001';
  END IF;

  IF v_cur.order_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'INVALID_ORDER_STATUS_TRANSITION: Only OPEN orders can be cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::bigint
    INTO v_shipment_count
    FROM public.shipments AS s
   WHERE s.organization_id = p_organization_id
     AND s.order_id = p_order_id;

  SELECT count(*)::bigint
    INTO v_settlement_item_count
    FROM public.settlement_items AS si
    JOIN public.shipments AS s
      ON s.organization_id = si.organization_id
     AND s.id = si.shipment_id
   WHERE si.organization_id = p_organization_id
     AND s.order_id = p_order_id;

  IF v_shipment_count > 0 OR v_settlement_item_count > 0 THEN
    RAISE EXCEPTION 'ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS: Orders linked to shipments or settlements cannot be cancelled'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.orders AS o
     SET order_status = 'CANCELLED',
         row_version = v_cur.row_version + 1
   WHERE o.organization_id = p_organization_id
     AND o.id = p_order_id
   RETURNING o.updated_at INTO v_updated_at;

  v_audit_log_id := pg_catalog.gen_random_uuid();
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
    'ORDER_CANCELLED',
    'order',
    p_order_id,
    NULLIF(trim(COALESCE(p_request_id, '')), ''),
    pg_catalog.jsonb_build_object(
      'actorRole', v_actor_role,
      'externalOrderRef', v_cur.external_order_ref,
      'orderStatus', v_cur.order_status,
      'rowVersion', v_cur.row_version
    ),
    pg_catalog.jsonb_build_object(
      'actorRole', v_actor_role,
      'externalOrderRef', v_cur.external_order_ref,
      'orderStatus', 'CANCELLED',
      'rowVersion', v_cur.row_version + 1,
      'reason', v_reason
    )
  );

  RETURN QUERY
    SELECT
      p_order_id,
      v_audit_log_id,
      v_cur.external_order_ref,
      'CANCELLED'::text,
      v_cur.row_version + 1,
      v_updated_at;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_cancel_order(text, uuid, uuid, integer, text, text) FROM PUBLIC;
