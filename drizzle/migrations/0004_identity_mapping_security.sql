-- ClearCOD Reviewed Identity Mapping Security Migration (0004)
--
-- Security & Concurrency Controls:
--   1. Immutability trigger preventing reassignment or clearing of an existing public.users.auth_user_id.
--   2. Narrowly scoped SECURITY DEFINER lookup & provisioning functions with:
--        - Fixed trusted search_path (pg_catalog, pg_temp — pg_temp last)
--        - Fully qualified object references (auth."user", public.users)
--        - Zero dynamic SQL
--        - Recheck that auth."user" exists and email_verified IS TRUE
--        - Concurrency-safe idempotent creation by auth_user_id ONLY (never links by email)
--        - Fail-closed behavior on legacy email collisions (never claims unmapped domain records)
--   3. Immediate REVOKE ALL ... FROM PUBLIC in the same transaction as function creation.
--
-- Role Provisioning & Ownership Order:
--   After applying migrations 0003 and 0004 as clearcod_owner, run:
--     node scripts/db-provision-identity-role.ts
--   which provisions the dedicated NOLOGIN, NOSUPERUSER, NOBYPASSRLS role `clearcod_identity_definer`,
--   transfers ownership of both SECURITY DEFINER functions to `clearcod_identity_definer`, grants ONLY
--   minimal column-level privileges, and grants EXECUTE strictly to `clearcod_app`.

CREATE OR REPLACE FUNCTION public.prevent_user_auth_mapping_reassignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.auth_user_id IS NOT NULL AND NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'Existing auth_user_id identity mapping on public.users cannot be reassigned or cleared'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.prevent_user_auth_mapping_reassignment() FROM PUBLIC;--> statement-breakpoint

CREATE TRIGGER users_immutable_auth_mapping_trg
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.prevent_user_auth_mapping_reassignment();--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Read-only lookup of a verified authentication user's mapped domain identity.
-- Trusts its authorized server caller (clearcod_app) after live Better Auth
-- session verification; independently rechecks auth."user" existence &
-- email_verified status before returning minimal domain identity fields.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_authenticated_user_identity(p_auth_user_id text)
RETURNS TABLE (
  domain_user_id uuid,
  domain_email text,
  domain_full_name text,
  domain_is_active boolean,
  domain_created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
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

  RETURN QUERY
    SELECT u.id, u.email, u.full_name, u.is_active, u.created_at
      FROM public.users AS u
     WHERE u.auth_user_id = p_auth_user_id
     LIMIT 1;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.get_authenticated_user_identity(text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Idempotent, concurrency-safe creation/retrieval of a verified user's domain
-- identity in public.users strictly keyed by auth_user_id (never by email).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ensure_authenticated_user_identity(p_auth_user_id text)
RETURNS TABLE (
  domain_user_id uuid,
  domain_email text,
  domain_full_name text,
  domain_is_active boolean,
  domain_created_at timestamptz,
  was_created boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_auth_id text;
  v_auth_email text;
  v_auth_name text;
  v_email_verified boolean;
  v_user_id uuid;
  v_user_email text;
  v_user_full_name text;
  v_user_active boolean;
  v_user_created_at timestamptz;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 THEN
    RAISE EXCEPTION 'Invalid authentication user identifier'
      USING ERRCODE = '22023';
  END IF;

  SELECT a.id, lower(trim(a.email)), trim(a.name), a.email_verified
    INTO v_auth_id, v_auth_email, v_auth_name, v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Authenticated user record does not exist'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'Authenticated user email is not verified'
      USING ERRCODE = '42501';
  END IF;

  IF v_auth_email IS NULL OR length(v_auth_email) <= 3 THEN
    RAISE EXCEPTION 'Authenticated user email is invalid'
      USING ERRCODE = '22023';
  END IF;

  IF v_auth_name IS NULL OR length(v_auth_name) < 1 THEN
    v_auth_name := v_auth_email;
  END IF;

  -- 1. Fast path: already mapped by auth_user_id
  SELECT u.id, u.email, u.full_name, u.is_active, u.created_at
    INTO v_user_id, v_user_email, v_user_full_name, v_user_active, v_user_created_at
    FROM public.users AS u
   WHERE u.auth_user_id = v_auth_id
   LIMIT 1;

  IF FOUND THEN
    RETURN QUERY
      SELECT v_user_id, v_user_email, v_user_full_name, v_user_active, v_user_created_at, false;
    RETURN;
  END IF;

  -- 2. Concurrency-safe insert keyed strictly by auth_user_id (never merges by email)
  BEGIN
    INSERT INTO public.users (auth_user_id, email, full_name, is_active)
    VALUES (v_auth_id, v_auth_email, v_auth_name, true)
    ON CONFLICT (auth_user_id) DO NOTHING
    RETURNING id, email, full_name, is_active, created_at
      INTO v_user_id, v_user_email, v_user_full_name, v_user_active, v_user_created_at;

    IF FOUND THEN
      RETURN QUERY
        SELECT v_user_id, v_user_email, v_user_full_name, v_user_active, v_user_created_at, true;
      RETURN;
    END IF;
  EXCEPTION
    WHEN unique_violation THEN
      -- Either a concurrent first-time mapping for the SAME auth_user_id won the race
      -- on users_email_lower_uidx, OR a legacy unmapped public.users row already holds
      -- this email. Re-query strictly by auth_user_id below to distinguish safely.
      NULL;
  END;

  -- 3. Re-query strictly by auth_user_id (handles concurrent same-user mapping)
  SELECT u.id, u.email, u.full_name, u.is_active, u.created_at
    INTO v_user_id, v_user_email, v_user_full_name, v_user_active, v_user_created_at
    FROM public.users AS u
   WHERE u.auth_user_id = v_auth_id
   LIMIT 1;

  IF FOUND THEN
    RETURN QUERY
      SELECT v_user_id, v_user_email, v_user_full_name, v_user_active, v_user_created_at, false;
    RETURN;
  END IF;

  -- 4. Fail closed: never auto-link or claim an existing unmapped domain user by email
  RAISE EXCEPTION 'Cannot map authenticated identity: email conflicts with an existing unmapped domain user record'
    USING ERRCODE = '23505';
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.ensure_authenticated_user_identity(text) FROM PUBLIC;
