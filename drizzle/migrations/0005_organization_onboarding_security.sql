-- ClearCOD Reviewed Organization Onboarding & Membership Security Migration (0005)
--
-- Security & Multi-Tenant Controls:
--   1. Fail-closed transaction-local user context helper `public.app_current_user_id()`
--      used exclusively by role-scoped SELECT RLS policies for the NOLOGIN
--      `clearcod_org_onboarding_definer` role.
--   2. Three narrowly scoped SECURITY DEFINER functions with:
--        - Fixed trusted search_path (pg_catalog, pg_temp — pg_temp last)
--        - Fully qualified object references (`auth."user"`, `public.users`,
--          `public.organizations`, `public.organization_memberships`, `public.audit_logs`)
--        - Zero dynamic SQL
--        - Defense-in-depth recheck of verified auth account and active mapped domain user
--        - Transaction-scoped advisory lock (`pg_advisory_xact_lock`) serializing
--          concurrent onboarding attempts per user
--        - Strict FORCE RLS compliance via transaction-local `app.current_org_id`
--          and `app.current_user_id` (zero RLS disabling, zero BYPASSRLS)
--        - Atomic single-transaction creation of organization + ACTIVE OWNER membership
--          + append-only `ORGANIZATION_CREATED` audit log
--   3. Immediate REVOKE ALL ... FROM PUBLIC in the same transaction as function creation.
--
-- Role Provisioning & Ownership Order:
--   After applying migration 0005 as `clearcod_owner`, run:
--     node scripts/db-provision-onboarding-role.ts
--   to provision the NOLOGIN, NOSUPERUSER, NOBYPASSRLS role `clearcod_org_onboarding_definer`,
--   install its strictly role-scoped fail-closed SELECT policies on `organizations` and
--   `organization_memberships`, transfer ownership of the 3 onboarding/membership functions,
--   grant minimal column privileges, and grant EXECUTE strictly to `clearcod_app`.

CREATE OR REPLACE FUNCTION public.app_current_user_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  raw_user_id text;
BEGIN
  raw_user_id := NULLIF(pg_catalog.current_setting('app.current_user_id', true), '');
  IF raw_user_id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN raw_user_id::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_current_user_id() FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 1. List ONLY the authenticated, verified, mapped user's own organizations.
--    Trusts authorized server caller (`clearcod_app`) after live Better Auth
--    session validation; independently rechecks auth verification and mapping.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_authenticated_user_organizations(p_auth_user_id text)
RETURNS TABLE (
  organization_id uuid,
  organization_name text,
  organization_slug text,
  currency_code char(3),
  timezone text,
  organization_is_active boolean,
  membership_id uuid,
  membership_role text,
  membership_status text,
  membership_created_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_domain_user_id uuid;
  v_domain_is_active boolean;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 THEN
    RETURN;
  END IF;

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RETURN;
  END IF;

  SELECT u.id, u.is_active
    INTO v_domain_user_id, v_domain_is_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_domain_is_active IS NOT TRUE THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.current_user_id', v_domain_user_id::text, true);

  RETURN QUERY
    SELECT o.id,
           o.name,
           o.slug,
           o.currency_code,
           o.timezone,
           o.is_active,
           m.id,
           m.role,
           m.status,
           m.created_at
      FROM public.organization_memberships AS m
      JOIN public.organizations AS o
        ON o.id = m.organization_id
     WHERE m.user_id = v_domain_user_id
     ORDER BY m.created_at ASC;

  PERFORM pg_catalog.set_config('app.current_user_id', '', true);
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.list_authenticated_user_organizations(text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Verify active membership in a specific active organization for the
--    authenticated, verified, mapped domain user. Fails closed (0 rows) for
--    cross-organization, inactive, suspended, invited, or unverified access.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_authenticated_user_org_membership(
  p_auth_user_id text,
  p_organization_id uuid
)
RETURNS TABLE (
  domain_user_id uuid,
  organization_id uuid,
  organization_name text,
  organization_slug text,
  currency_code char(3),
  timezone text,
  membership_id uuid,
  membership_role text,
  membership_status text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_domain_user_id uuid;
  v_domain_is_active boolean;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 OR p_organization_id IS NULL THEN
    RETURN;
  END IF;

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RETURN;
  END IF;

  SELECT u.id, u.is_active
    INTO v_domain_user_id, v_domain_is_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_domain_is_active IS NOT TRUE THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.current_user_id', v_domain_user_id::text, true);

  RETURN QUERY
    SELECT v_domain_user_id,
           o.id,
           o.name,
           o.slug,
           o.currency_code,
           o.timezone,
           m.id,
           m.role,
           m.status
      FROM public.organization_memberships AS m
      JOIN public.organizations AS o
        ON o.id = m.organization_id
     WHERE m.user_id = v_domain_user_id
       AND m.organization_id = p_organization_id
       AND m.status = 'ACTIVE'
       AND o.is_active = true
     LIMIT 1;

  PERFORM pg_catalog.set_config('app.current_user_id', '', true);
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.verify_authenticated_user_org_membership(text, uuid) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Atomically create the initial business organization, ACTIVE OWNER
--    membership, and append-only `ORGANIZATION_CREATED` audit log in a single
--    transaction under existing FORCE RLS policies.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_initial_organization_for_user(
  p_auth_user_id text,
  p_business_name text,
  p_slug text,
  p_timezone text,
  p_request_id text
)
RETURNS TABLE (
  organization_id uuid,
  organization_name text,
  organization_slug text,
  currency_code char(3),
  timezone text,
  membership_id uuid,
  membership_role text,
  membership_status text,
  audit_log_id uuid,
  created_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_domain_user_id uuid;
  v_domain_is_active boolean;
  v_clean_name text;
  v_clean_slug text;
  v_clean_tz text;
  v_clean_req_id text;
  v_active_count integer;
  v_other_count integer;
  v_org_id uuid;
  v_org_created_at timestamptz;
  v_membership_id uuid;
  v_audit_id uuid;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Missing authentication identifier'
      USING ERRCODE = '22023';
  END IF;

  v_clean_name := trim(COALESCE(p_business_name, ''));
  v_clean_slug := lower(trim(COALESCE(p_slug, '')));
  v_clean_tz := trim(COALESCE(p_timezone, 'Asia/Dhaka'));
  v_clean_req_id := NULLIF(trim(COALESCE(p_request_id, '')), '');

  IF length(v_clean_name) < 2 OR length(v_clean_name) > 100 THEN
    RAISE EXCEPTION 'INVALID_BUSINESS_NAME: Business name must be between 2 and 100 characters'
      USING ERRCODE = '22023';
  END IF;

  IF length(v_clean_slug) < 3 OR length(v_clean_slug) > 80 OR v_clean_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'INVALID_SLUG: Invalid organization slug format'
      USING ERRCODE = '22023';
  END IF;

  IF length(v_clean_tz) < 3 OR length(v_clean_tz) > 64 THEN
    RAISE EXCEPTION 'INVALID_TIMEZONE: Invalid business timezone'
      USING ERRCODE = '22023';
  END IF;

  -- Defense-in-depth recheck of verified Better Auth account
  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'AUTH_USER_NOT_FOUND: Authenticated user does not exist'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Email address must be verified'
      USING ERRCODE = '42501';
  END IF;

  -- Resolve mapped domain user strictly by auth_user_id
  SELECT u.id, u.is_active
    INTO v_domain_user_id, v_domain_is_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Complete application profile setup before creating a workspace'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_domain_is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_USER_INACTIVE: Domain user account is inactive'
      USING ERRCODE = '42501';
  END IF;

  -- Serialize all concurrent onboarding attempts for this domain user cleanly within transaction
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clearcod:org-onboarding:' || v_domain_user_id::text, 0::bigint)
  );

  -- Scope user membership visibility strictly to this user under role-scoped RLS
  PERFORM pg_catalog.set_config('app.current_user_id', v_domain_user_id::text, true);

  SELECT
    count(*) FILTER (WHERE m.status = 'ACTIVE')::int,
    count(*) FILTER (WHERE m.status <> 'ACTIVE')::int
    INTO v_active_count, v_other_count
    FROM public.organization_memberships AS m
   WHERE m.user_id = v_domain_user_id;

  IF v_active_count > 0 THEN
    RAISE EXCEPTION 'ALREADY_HAS_WORKSPACE: User already belongs to an active workspace'
      USING ERRCODE = '23505';
  END IF;

  IF v_other_count > 0 THEN
    RAISE EXCEPTION 'CONFLICTING_MEMBERSHIP: User has an inactive or pending workspace membership'
      USING ERRCODE = '42501';
  END IF;

  -- Bootstrap new tenant UUID and bind transaction-local tenant context for FORCE RLS inserts
  v_org_id := pg_catalog.gen_random_uuid();
  PERFORM pg_catalog.set_config('app.current_org_id', v_org_id::text, true);

  INSERT INTO public.organizations (id, name, slug, currency_code, timezone, is_active)
  VALUES (v_org_id, v_clean_name, v_clean_slug, 'BDT', v_clean_tz, true)
  RETURNING public.organizations.created_at
    INTO v_org_created_at;

  -- Hardcode initial membership role to OWNER and status to ACTIVE (never client-controlled)
  INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
  VALUES (v_org_id, v_domain_user_id, 'OWNER', 'ACTIVE')
  RETURNING public.organization_memberships.id
    INTO v_membership_id;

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
    v_org_id,
    v_domain_user_id,
    'ORGANIZATION_CREATED',
    'organization',
    v_org_id,
    v_clean_req_id,
    NULL,
    pg_catalog.jsonb_build_object(
      'organization_id', v_org_id,
      'name', v_clean_name,
      'slug', v_clean_slug,
      'country', 'BD',
      'currency_code', 'BDT',
      'timezone', v_clean_tz,
      'initial_role', 'OWNER',
      'membership_id', v_membership_id
    )
  )
  RETURNING public.audit_logs.id
    INTO v_audit_id;

  -- Clear transaction-local context before returning to caller
  PERFORM pg_catalog.set_config('app.current_org_id', '', true);
  PERFORM pg_catalog.set_config('app.current_user_id', '', true);

  RETURN QUERY
    SELECT v_org_id,
           v_clean_name,
           v_clean_slug,
           'BDT'::char(3),
           v_clean_tz,
           v_membership_id,
           'OWNER'::text,
           'ACTIVE'::text,
           v_audit_id,
           v_org_created_at;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.create_initial_organization_for_user(text, text, text, text, text) FROM PUBLIC;
