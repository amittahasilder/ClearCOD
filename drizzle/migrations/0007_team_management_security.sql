-- ClearCOD Reviewed Team Management, Member Invitations & RBAC Security Migration (0007)
--
-- Security & Concurrency Controls:
--   1. FORCE RLS (`tenant_isolation_organization_invitations`) and `updated_at`
--      trigger on `public.organization_invitations`.
--   2. Fail-closed transaction-local helper `public.app_current_invite_token_hash()`
--      used exclusively by a role-scoped SELECT RLS policy for `clearcod_team_definer`.
--   3. Eight narrowly scoped SECURITY DEFINER functions with:
--        - Fixed trusted search_path (pg_catalog, pg_temp — pg_temp last)
--        - Fully qualified object references across `auth` and `public` schemas
--        - Zero dynamic SQL
--        - Defense-in-depth recheck of verified auth user, active mapped domain user,
--          active organization, and actor RBAC role inside every mutation transaction
--        - Consistent per-organization transaction-scoped advisory lock
--          (`clearcod:org-team:<org_id>`) serializing all conflicting team/invitation
--          mutations without deadlocks
--        - Strict OWNER protection (cannot invite OWNER, promote to OWNER, edit/suspend OWNER)
--        - Append-only audit events atomic with every state mutation (zero raw tokens logged)
--   4. Immediate REVOKE ALL ... FROM PUBLIC in the same transaction as creation.
--
-- Role Provisioning & Ownership Order:
--   After applying migrations 0006 and 0007 as `clearcod_owner`, run:
--     node scripts/db-provision-team-role.ts
--   to provision the NOLOGIN, NOSUPERUSER, NOBYPASSRLS role `clearcod_team_definer`,
--   install its role-scoped fail-closed invitation lookup policy, transfer ownership
--   of all 8 functions, grant minimal column privileges, and grant EXECUTE strictly
--   to `clearcod_app`.

CREATE TRIGGER organization_invitations_set_updated_at_trg
  BEFORE UPDATE ON public.organization_invitations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint

ALTER TABLE public.organization_invitations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.organization_invitations FORCE ROW LEVEL SECURITY;--> statement-breakpoint

CREATE POLICY tenant_isolation_organization_invitations
  ON public.organization_invitations
  USING (organization_id = public.app_current_org_id())
  WITH CHECK (organization_id = public.app_current_org_id());--> statement-breakpoint

REVOKE ALL ON TABLE public.organization_invitations FROM PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.app_current_invite_token_hash()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  raw_hash text;
BEGIN
  raw_hash := NULLIF(pg_catalog.current_setting('app.current_invite_token_hash', true), '');
  IF raw_hash IS NULL OR length(raw_hash) <> 64 THEN
    RETURN NULL;
  END IF;
  RETURN raw_hash;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.app_current_invite_token_hash() FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 1. List team members for an authorized workspace (OWNER or ADMIN only).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_organization_team_members(
  p_auth_user_id text,
  p_organization_id uuid
)
RETURNS TABLE (
  membership_id uuid,
  user_id uuid,
  full_name text,
  email text,
  role text,
  status text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_actor_role text;
  v_org_active boolean;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Invalid parameters' USING ERRCODE = '42501';
  END IF;

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active mapped profile required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('app.current_org_id', p_organization_id::text, true);

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF NOT FOUND OR v_org_active IS NOT TRUE THEN
    PERFORM pg_catalog.set_config('app.current_org_id', '', true);
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT m.role
    INTO v_actor_role
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id
     AND m.status = 'ACTIVE';

  IF NOT FOUND OR v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    PERFORM pg_catalog.set_config('app.current_org_id', '', true);
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: team:read permission required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT m.id,
           u.id,
           u.full_name,
           u.email,
           m.role,
           m.status,
           m.created_at,
           m.updated_at
      FROM public.organization_memberships AS m
      JOIN public.users AS u
        ON u.id = m.user_id
     WHERE m.organization_id = p_organization_id
     ORDER BY
       CASE m.role
         WHEN 'OWNER' THEN 1
         WHEN 'ADMIN' THEN 2
         WHEN 'FINANCE' THEN 3
         WHEN 'OPERATIONS' THEN 4
         ELSE 5
       END ASC,
       m.created_at ASC;

  PERFORM pg_catalog.set_config('app.current_org_id', '', true);
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.list_organization_team_members(text, uuid) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. List organization invitations (OWNER or ADMIN only; never exposes token_hash).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_organization_invitations(
  p_auth_user_id text,
  p_organization_id uuid
)
RETURNS TABLE (
  invitation_id uuid,
  invited_email text,
  role text,
  status text,
  invited_by_name text,
  expires_at timestamptz,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_actor_role text;
  v_org_active boolean;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Invalid parameters' USING ERRCODE = '42501';
  END IF;

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active mapped profile required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('app.current_org_id', p_organization_id::text, true);

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF NOT FOUND OR v_org_active IS NOT TRUE THEN
    PERFORM pg_catalog.set_config('app.current_org_id', '', true);
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Organization unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT m.role
    INTO v_actor_role
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id
     AND m.status = 'ACTIVE';

  IF NOT FOUND OR v_actor_role NOT IN ('OWNER', 'ADMIN') THEN
    PERFORM pg_catalog.set_config('app.current_org_id', '', true);
    RAISE EXCEPTION 'INSUFFICIENT_PERMISSION: team:read permission required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT i.id,
           i.invited_email,
           i.role,
           CASE
             WHEN i.status = 'PENDING' AND i.expires_at <= now() THEN 'EXPIRED'::text
             ELSE i.status
           END,
           inviter.full_name,
           i.expires_at,
           i.accepted_at,
           i.revoked_at,
           i.created_at
      FROM public.organization_invitations AS i
      JOIN public.users AS inviter
        ON inviter.id = i.invited_by_user_id
     WHERE i.organization_id = p_organization_id
     ORDER BY i.created_at DESC;

  PERFORM pg_catalog.set_config('app.current_org_id', '', true);
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.list_organization_invitations(text, uuid) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Create non-owner invitation (OWNER only, atomic with audit log).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_organization_invitation(
  p_auth_user_id text,
  p_organization_id uuid,
  p_invited_email text,
  p_role text,
  p_token_hash text,
  p_expires_at timestamptz,
  p_request_id text
)
RETURNS TABLE (
  invitation_id uuid,
  organization_name text,
  invited_email text,
  role text,
  status text,
  expires_at timestamptz,
  audit_log_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_actor_role text;
  v_org_name text;
  v_org_active boolean;
  v_clean_email text;
  v_clean_role text;
  v_clean_req_id text;
  v_existing_member_status text;
  v_inv_id uuid;
  v_audit_id uuid;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: Missing required parameters' USING ERRCODE = '22023';
  END IF;

  v_clean_email := lower(trim(COALESCE(p_invited_email, '')));
  v_clean_role := upper(trim(COALESCE(p_role, '')));
  v_clean_req_id := NULLIF(trim(COALESCE(p_request_id, '')), '');

  IF length(v_clean_email) <= 3 OR position('@' in v_clean_email) <= 1 THEN
    RAISE EXCEPTION 'INVALID_EMAIL: Enter a valid email address' USING ERRCODE = '22023';
  END IF;

  IF v_clean_role = 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_INVITATION_FORBIDDEN: Invitations cannot assign OWNER role' USING ERRCODE = '22023';
  END IF;

  IF v_clean_role NOT IN ('ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER') THEN
    RAISE EXCEPTION 'INVALID_ROLE: Unsupported invitation role' USING ERRCODE = '22023';
  END IF;

  IF p_token_hash IS NULL OR length(p_token_hash) <> 64 THEN
    RAISE EXCEPTION 'INVALID_TOKEN_HASH: Expected 64-char SHA-256 hex digest' USING ERRCODE = '22023';
  END IF;

  IF p_expires_at IS NULL OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'INVALID_EXPIRY: Expiration must be in the future' USING ERRCODE = '22023';
  END IF;

  -- Serialize all team/invitation mutations for this organization
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clearcod:org-team:' || p_organization_id::text, 0::bigint)
  );

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active mapped profile required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('app.current_org_id', p_organization_id::text, true);

  SELECT o.name, o.is_active
    INTO v_org_name, v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF NOT FOUND OR v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization not found' USING ERRCODE = '42501';
  END IF;

  SELECT m.role
    INTO v_actor_role
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id
     AND m.status = 'ACTIVE';

  IF NOT FOUND OR v_actor_role <> 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_REQUIRED: Only workspace OWNER may invite team members' USING ERRCODE = '42501';
  END IF;

  -- Reject inviting an email that already has an ACTIVE or SUSPENDED membership in this org
  SELECT m.status
    INTO v_existing_member_status
    FROM public.organization_memberships AS m
    JOIN public.users AS u
      ON u.id = m.user_id
   WHERE m.organization_id = p_organization_id
     AND lower(u.email) = v_clean_email
   LIMIT 1;

  IF FOUND THEN
    IF v_existing_member_status = 'ACTIVE' THEN
      RAISE EXCEPTION 'ALREADY_ORGANIZATION_MEMBER: This email already belongs to an active workspace member'
        USING ERRCODE = '23505';
    ELSIF v_existing_member_status = 'SUSPENDED' THEN
      RAISE EXCEPTION 'MEMBER_CURRENTLY_SUSPENDED: Reactivate the suspended member instead of sending a new invitation'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Mark stale expired PENDING invitations for this org+email as EXPIRED
  UPDATE public.organization_invitations AS i
     SET status = 'EXPIRED'
   WHERE i.organization_id = p_organization_id
     AND lower(i.invited_email) = v_clean_email
     AND i.status = 'PENDING'
     AND i.expires_at <= now();

  -- Block duplicate active pending invitation
  IF EXISTS (
    SELECT 1
      FROM public.organization_invitations AS i
     WHERE i.organization_id = p_organization_id
       AND lower(i.invited_email) = v_clean_email
       AND i.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_PENDING_INVITATION: An active pending invitation already exists for this email'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.organization_invitations (
    organization_id,
    invited_email,
    role,
    invited_by_user_id,
    token_hash,
    status,
    expires_at
  )
  VALUES (
    p_organization_id,
    v_clean_email,
    v_clean_role,
    v_actor_user_id,
    p_token_hash,
    'PENDING',
    p_expires_at
  )
  RETURNING public.organization_invitations.id
    INTO v_inv_id;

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
    p_organization_id,
    v_actor_user_id,
    'MEMBER_INVITED',
    'organization_invitation',
    v_inv_id,
    v_clean_req_id,
    NULL,
    pg_catalog.jsonb_build_object(
      'invitation_id', v_inv_id,
      'invited_email', v_clean_email,
      'role', v_clean_role,
      'status', 'PENDING',
      'expires_at', p_expires_at
    )
  )
  RETURNING public.audit_logs.id
    INTO v_audit_id;

  PERFORM pg_catalog.set_config('app.current_org_id', '', true);

  RETURN QUERY
    SELECT v_inv_id,
           v_org_name,
           v_clean_email,
           v_clean_role,
           'PENDING'::text,
           p_expires_at,
           v_audit_id;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.create_organization_invitation(text, uuid, text, text, text, timestamptz, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Resend pending invitation (OWNER only; rotates token_hash & invalidates old token).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resend_organization_invitation(
  p_auth_user_id text,
  p_organization_id uuid,
  p_invitation_id uuid,
  p_new_token_hash text,
  p_new_expires_at timestamptz,
  p_request_id text
)
RETURNS TABLE (
  invitation_id uuid,
  organization_name text,
  invited_email text,
  role text,
  status text,
  expires_at timestamptz,
  audit_log_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_actor_role text;
  v_org_name text;
  v_org_active boolean;
  v_inv_email text;
  v_inv_role text;
  v_inv_status text;
  v_prev_expires_at timestamptz;
  v_audit_id uuid;
  v_clean_req_id text;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 OR p_organization_id IS NULL OR p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: Missing required parameters' USING ERRCODE = '22023';
  END IF;

  IF p_new_token_hash IS NULL OR length(p_new_token_hash) <> 64 THEN
    RAISE EXCEPTION 'INVALID_TOKEN_HASH: Expected 64-char SHA-256 hex digest' USING ERRCODE = '22023';
  END IF;

  IF p_new_expires_at IS NULL OR p_new_expires_at <= now() THEN
    RAISE EXCEPTION 'INVALID_EXPIRY: Expiration must be in the future' USING ERRCODE = '22023';
  END IF;

  v_clean_req_id := NULLIF(trim(COALESCE(p_request_id, '')), '');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clearcod:org-team:' || p_organization_id::text, 0::bigint)
  );

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active mapped profile required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('app.current_org_id', p_organization_id::text, true);

  SELECT o.name, o.is_active
    INTO v_org_name, v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF NOT FOUND OR v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization not found' USING ERRCODE = '42501';
  END IF;

  SELECT m.role
    INTO v_actor_role
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id
     AND m.status = 'ACTIVE';

  IF NOT FOUND OR v_actor_role <> 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_REQUIRED: Only workspace OWNER may resend invitations' USING ERRCODE = '42501';
  END IF;

  SELECT i.invited_email, i.role, i.status, i.expires_at
    INTO v_inv_email, v_inv_role, v_inv_status, v_prev_expires_at
    FROM public.organization_invitations AS i
   WHERE i.id = p_invitation_id
     AND i.organization_id = p_organization_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Invitation not found in this workspace' USING ERRCODE = 'P0002';
  END IF;

  IF v_inv_status <> 'PENDING' THEN
    RAISE EXCEPTION 'INVITATION_NOT_PENDING: Only pending invitations can be resent' USING ERRCODE = '42501';
  END IF;

  -- Rotate token_hash to immediately invalidate the previous invitation token
  UPDATE public.organization_invitations AS i
     SET token_hash = p_new_token_hash,
         expires_at = p_new_expires_at
   WHERE i.id = p_invitation_id
     AND i.organization_id = p_organization_id
     AND i.status = 'PENDING';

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
    p_organization_id,
    v_actor_user_id,
    'MEMBER_INVITATION_RESENT',
    'organization_invitation',
    p_invitation_id,
    v_clean_req_id,
    pg_catalog.jsonb_build_object('expires_at', v_prev_expires_at, 'status', v_inv_status),
    pg_catalog.jsonb_build_object('expires_at', p_new_expires_at, 'status', 'PENDING', 'token_rotated', true)
  )
  RETURNING public.audit_logs.id
    INTO v_audit_id;

  PERFORM pg_catalog.set_config('app.current_org_id', '', true);

  RETURN QUERY
    SELECT p_invitation_id,
           v_org_name,
           v_inv_email,
           v_inv_role,
           'PENDING'::text,
           p_new_expires_at,
           v_audit_id;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.resend_organization_invitation(text, uuid, uuid, text, timestamptz, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. Revoke pending invitation (OWNER only, atomic with audit log).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revoke_organization_invitation(
  p_auth_user_id text,
  p_organization_id uuid,
  p_invitation_id uuid,
  p_request_id text
)
RETURNS TABLE (
  invitation_id uuid,
  invited_email text,
  status text,
  revoked_at timestamptz,
  audit_log_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_actor_role text;
  v_org_active boolean;
  v_inv_email text;
  v_inv_status text;
  v_revoked_at timestamptz;
  v_audit_id uuid;
  v_clean_req_id text;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 OR p_organization_id IS NULL OR p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: Missing required parameters' USING ERRCODE = '22023';
  END IF;

  v_clean_req_id := NULLIF(trim(COALESCE(p_request_id, '')), '');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clearcod:org-team:' || p_organization_id::text, 0::bigint)
  );

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active mapped profile required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('app.current_org_id', p_organization_id::text, true);

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF NOT FOUND OR v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization not found' USING ERRCODE = '42501';
  END IF;

  SELECT m.role
    INTO v_actor_role
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id
     AND m.status = 'ACTIVE';

  IF NOT FOUND OR v_actor_role <> 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_REQUIRED: Only workspace OWNER may revoke invitations' USING ERRCODE = '42501';
  END IF;

  SELECT i.invited_email, i.status
    INTO v_inv_email, v_inv_status
    FROM public.organization_invitations AS i
   WHERE i.id = p_invitation_id
     AND i.organization_id = p_organization_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND: Invitation not found in this workspace' USING ERRCODE = 'P0002';
  END IF;

  IF v_inv_status <> 'PENDING' THEN
    RAISE EXCEPTION 'INVITATION_NOT_PENDING: Only pending invitations can be revoked' USING ERRCODE = '42501';
  END IF;

  v_revoked_at := now();

  UPDATE public.organization_invitations AS i
     SET status = 'REVOKED',
         revoked_by_user_id = v_actor_user_id,
         revoked_at = v_revoked_at
   WHERE i.id = p_invitation_id
     AND i.organization_id = p_organization_id
     AND i.status = 'PENDING';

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
    p_organization_id,
    v_actor_user_id,
    'MEMBER_INVITATION_REVOKED',
    'organization_invitation',
    p_invitation_id,
    v_clean_req_id,
    pg_catalog.jsonb_build_object('status', v_inv_status, 'invited_email', v_inv_email),
    pg_catalog.jsonb_build_object('status', 'REVOKED', 'revoked_at', v_revoked_at)
  )
  RETURNING public.audit_logs.id
    INTO v_audit_id;

  PERFORM pg_catalog.set_config('app.current_org_id', '', true);

  RETURN QUERY
    SELECT p_invitation_id,
           v_inv_email,
           'REVOKED'::text,
           v_revoked_at,
           v_audit_id;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.revoke_organization_invitation(text, uuid, uuid, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 6. Read-only invitation metadata preview by token hash (never consumes token,
--    never exposes token_hash or invited_email to unauthenticated callers).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.preview_invitation_by_token_hash(p_token_hash text)
RETURNS TABLE (
  organization_name text,
  role text,
  status text,
  is_expired boolean,
  expires_at timestamptz,
  organization_is_active boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org_id uuid;
  v_role text;
  v_status text;
  v_expires_at timestamptz;
  v_org_name text;
  v_org_active boolean;
BEGIN
  IF p_token_hash IS NULL OR length(p_token_hash) <> 64 THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.current_invite_token_hash', p_token_hash, true);

  SELECT i.organization_id, i.role, i.status, i.expires_at
    INTO v_org_id, v_role, v_status, v_expires_at
    FROM public.organization_invitations AS i
   WHERE i.token_hash = p_token_hash
   LIMIT 1;

  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.current_invite_token_hash', '', true);
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.current_org_id', v_org_id::text, true);

  SELECT o.name, o.is_active
    INTO v_org_name, v_org_active
    FROM public.organizations AS o
   WHERE o.id = v_org_id;

  PERFORM pg_catalog.set_config('app.current_org_id', '', true);
  PERFORM pg_catalog.set_config('app.current_invite_token_hash', '', true);

  IF NOT FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT v_org_name,
           v_role,
           CASE
             WHEN v_status = 'PENDING' AND v_expires_at <= now() THEN 'EXPIRED'::text
             ELSE v_status
           END,
           (v_expires_at <= now()),
           v_expires_at,
           v_org_active;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.preview_invitation_by_token_hash(text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 7. Atomically accept a single-use invitation for a verified, mapped user.
--    Matches verified auth email strictly; never overwrites ACTIVE role;
--    never auto-reactivates SUSPENDED membership; serializes concurrency.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accept_organization_invitation(
  p_auth_user_id text,
  p_token_hash text,
  p_request_id text
)
RETURNS TABLE (
  organization_id uuid,
  organization_name text,
  membership_id uuid,
  role text,
  status text,
  audit_log_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_auth_email text;
  v_email_verified boolean;
  v_domain_user_id uuid;
  v_domain_active boolean;
  v_inv_id uuid;
  v_inv_org_id uuid;
  v_inv_email text;
  v_inv_role text;
  v_inv_status text;
  v_inv_expires_at timestamptz;
  v_org_name text;
  v_org_active boolean;
  v_existing_membership_id uuid;
  v_existing_membership_status text;
  v_membership_id uuid;
  v_audit_id uuid;
  v_clean_req_id text;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Missing authentication identifier' USING ERRCODE = '42501';
  END IF;

  IF p_token_hash IS NULL OR length(p_token_hash) <> 64 THEN
    RAISE EXCEPTION 'INVITATION_INVALID: Invalid invitation token' USING ERRCODE = 'P0002';
  END IF;

  v_clean_req_id := NULLIF(trim(COALESCE(p_request_id, '')), '');

  SELECT lower(trim(a.email)), a.email_verified
    INTO v_auth_email, v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Authenticated account not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verify your email address before accepting an invitation'
      USING ERRCODE = '42501';
  END IF;

  -- Strictly derive mapped domain identity by auth_user_id (never link by email)
  SELECT u.id, u.is_active
    INTO v_domain_user_id, v_domain_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Complete application profile setup before accepting an invitation'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_domain_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_USER_INACTIVE: Application profile is inactive' USING ERRCODE = '42501';
  END IF;

  -- Locate invitation organization via token hash under role-scoped RLS
  PERFORM pg_catalog.set_config('app.current_invite_token_hash', p_token_hash, true);

  SELECT i.id, i.organization_id
    INTO v_inv_id, v_inv_org_id
    FROM public.organization_invitations AS i
   WHERE i.token_hash = p_token_hash
   LIMIT 1;

  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.current_invite_token_hash', '', true);
    RAISE EXCEPTION 'INVITATION_INVALID: Invitation link is invalid' USING ERRCODE = 'P0002';
  END IF;

  -- Acquire per-org advisory lock to serialize concurrent acceptances and role changes
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clearcod:org-team:' || v_inv_org_id::text, 0::bigint)
  );

  PERFORM pg_catalog.set_config('app.current_org_id', v_inv_org_id::text, true);

  -- Re-read invitation under lock to guarantee single-use atomicity
  SELECT i.invited_email, i.role, i.status, i.expires_at
    INTO v_inv_email, v_inv_role, v_inv_status, v_inv_expires_at
    FROM public.organization_invitations AS i
   WHERE i.id = v_inv_id
     AND i.organization_id = v_inv_org_id;

  SELECT o.name, o.is_active
    INTO v_org_name, v_org_active
    FROM public.organizations AS o
   WHERE o.id = v_inv_org_id;

  IF NOT FOUND OR v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'ORGANIZATION_INACTIVE: Target workspace is not active' USING ERRCODE = '42501';
  END IF;

  IF v_inv_status = 'ACCEPTED' THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_USED: This invitation has already been accepted' USING ERRCODE = '23505';
  END IF;

  IF v_inv_status = 'REVOKED' THEN
    RAISE EXCEPTION 'INVITATION_REVOKED: This invitation has been revoked' USING ERRCODE = '42501';
  END IF;

  IF v_inv_status = 'EXPIRED' OR v_inv_expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED: This invitation has expired' USING ERRCODE = '42501';
  END IF;

  IF lower(trim(v_inv_email)) <> v_auth_email THEN
    RAISE EXCEPTION 'INVITATION_EMAIL_MISMATCH: Signed-in verified email does not match the invited email address'
      USING ERRCODE = '42501';
  END IF;

  IF v_inv_role NOT IN ('ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER') THEN
    RAISE EXCEPTION 'INVALID_ROLE: Invitations cannot assign OWNER role' USING ERRCODE = '42501';
  END IF;

  -- Check existing membership for this user in this organization
  SELECT m.id, m.status
    INTO v_existing_membership_id, v_existing_membership_status
    FROM public.organization_memberships AS m
   WHERE m.organization_id = v_inv_org_id
     AND m.user_id = v_domain_user_id;

  IF FOUND THEN
    IF v_existing_membership_status = 'ACTIVE' THEN
      RAISE EXCEPTION 'ALREADY_ACTIVE_MEMBER: You are already an active member of this workspace'
        USING ERRCODE = '23505';
    ELSIF v_existing_membership_status = 'SUSPENDED' THEN
      RAISE EXCEPTION 'MEMBERSHIP_SUSPENDED: Your membership in this workspace is suspended and cannot be reactivated via invitation'
        USING ERRCODE = '42501';
    ELSE
      -- Activate pre-existing INVITED membership record
      UPDATE public.organization_memberships AS m
         SET role = v_inv_role,
             status = 'ACTIVE'
       WHERE m.id = v_existing_membership_id
         AND m.organization_id = v_inv_org_id
       RETURNING m.id INTO v_membership_id;
    END IF;
  ELSE
    INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
    VALUES (v_inv_org_id, v_domain_user_id, v_inv_role, 'ACTIVE')
    RETURNING public.organization_memberships.id
      INTO v_membership_id;
  END IF;

  -- Atomically consume the single-use invitation
  UPDATE public.organization_invitations AS i
     SET status = 'ACCEPTED',
         accepted_by_user_id = v_domain_user_id,
         accepted_at = now()
   WHERE i.id = v_inv_id
     AND i.organization_id = v_inv_org_id
     AND i.status = 'PENDING';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_USED: Invitation was already consumed' USING ERRCODE = '23505';
  END IF;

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
    v_inv_org_id,
    v_domain_user_id,
    'MEMBER_INVITATION_ACCEPTED',
    'organization_membership',
    v_membership_id,
    v_clean_req_id,
    pg_catalog.jsonb_build_object('invitation_id', v_inv_id, 'status', 'PENDING'),
    pg_catalog.jsonb_build_object(
      'invitation_id', v_inv_id,
      'membership_id', v_membership_id,
      'user_id', v_domain_user_id,
      'role', v_inv_role,
      'status', 'ACTIVE'
    )
  )
  RETURNING public.audit_logs.id
    INTO v_audit_id;

  PERFORM pg_catalog.set_config('app.current_org_id', '', true);
  PERFORM pg_catalog.set_config('app.current_invite_token_hash', '', true);

  RETURN QUERY
    SELECT v_inv_org_id,
           v_org_name,
           v_membership_id,
           v_inv_role,
           'ACTIVE'::text,
           v_audit_id;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.accept_organization_invitation(text, text, text) FROM PUBLIC;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 8. OWNER-only non-owner member management: CHANGE_ROLE, SUSPEND, REACTIVATE.
--    Protects OWNER memberships, last-owner invariant, prevents self-mutation,
--    blocks cross-org member IDs, and writes atomic audit logs.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.manage_organization_member(
  p_auth_user_id text,
  p_organization_id uuid,
  p_target_membership_id uuid,
  p_action text,
  p_new_role text,
  p_request_id text
)
RETURNS TABLE (
  membership_id uuid,
  user_id uuid,
  role text,
  status text,
  audit_log_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_email_verified boolean;
  v_actor_user_id uuid;
  v_actor_active boolean;
  v_actor_role text;
  v_org_active boolean;
  v_clean_action text;
  v_clean_role text;
  v_clean_req_id text;
  v_target_user_id uuid;
  v_target_user_active boolean;
  v_target_role text;
  v_target_status text;
  v_owner_count integer;
  v_next_role text;
  v_next_status text;
  v_audit_action text;
  v_audit_id uuid;
BEGIN
  IF p_auth_user_id IS NULL OR length(trim(p_auth_user_id)) = 0 OR p_organization_id IS NULL OR p_target_membership_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: Missing required parameters' USING ERRCODE = '22023';
  END IF;

  v_clean_action := upper(trim(COALESCE(p_action, '')));
  v_clean_role := upper(trim(COALESCE(p_new_role, '')));
  v_clean_req_id := NULLIF(trim(COALESCE(p_request_id, '')), '');

  IF v_clean_action NOT IN ('CHANGE_ROLE', 'SUSPEND', 'REACTIVATE') THEN
    RAISE EXCEPTION 'INVALID_ACTION: Unsupported member management action' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clearcod:org-team:' || p_organization_id::text, 0::bigint)
  );

  SELECT a.email_verified
    INTO v_email_verified
    FROM auth."user" AS a
   WHERE a.id = p_auth_user_id;

  IF NOT FOUND OR v_email_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.is_active
    INTO v_actor_user_id, v_actor_active
    FROM public.users AS u
   WHERE u.auth_user_id = p_auth_user_id
   LIMIT 1;

  IF NOT FOUND OR v_actor_active IS NOT TRUE THEN
    RAISE EXCEPTION 'DOMAIN_IDENTITY_MISSING: Active mapped profile required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('app.current_org_id', p_organization_id::text, true);

  SELECT o.is_active
    INTO v_org_active
    FROM public.organizations AS o
   WHERE o.id = p_organization_id;

  IF NOT FOUND OR v_org_active IS NOT TRUE THEN
    RAISE EXCEPTION 'FORBIDDEN_ORGANIZATION: Active organization not found' USING ERRCODE = '42501';
  END IF;

  SELECT m.role
    INTO v_actor_role
    FROM public.organization_memberships AS m
   WHERE m.organization_id = p_organization_id
     AND m.user_id = v_actor_user_id
     AND m.status = 'ACTIVE';

  IF NOT FOUND OR v_actor_role <> 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_REQUIRED: Only workspace OWNER may manage team members' USING ERRCODE = '42501';
  END IF;

  -- Target membership must strictly belong to p_organization_id
  SELECT m.user_id, m.role, m.status, u.is_active
    INTO v_target_user_id, v_target_role, v_target_status, v_target_user_active
    FROM public.organization_memberships AS m
    JOIN public.users AS u
      ON u.id = m.user_id
   WHERE m.id = p_target_membership_id
     AND m.organization_id = p_organization_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TARGET_MEMBER_NOT_FOUND: Member not found in this workspace' USING ERRCODE = 'P0002';
  END IF;

  -- Prevent self-mutation and protect all OWNER memberships (including last-owner invariant)
  IF v_target_user_id = v_actor_user_id THEN
    RAISE EXCEPTION 'SELF_MUTATION_FORBIDDEN: You cannot modify your own membership role or status'
      USING ERRCODE = '42501';
  END IF;

  IF v_target_role = 'OWNER' THEN
    RAISE EXCEPTION 'OWNER_PROTECTED: Existing OWNER memberships cannot be modified or suspended'
      USING ERRCODE = '42501';
  END IF;

  v_next_role := v_target_role;
  v_next_status := v_target_status;

  IF v_clean_action = 'CHANGE_ROLE' THEN
    IF v_clean_role = 'OWNER' THEN
      RAISE EXCEPTION 'OWNER_PROMOTION_FORBIDDEN: OWNER role cannot be assigned through member role editing'
        USING ERRCODE = '22023';
    END IF;
    IF v_clean_role NOT IN ('ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER') THEN
      RAISE EXCEPTION 'INVALID_ROLE: Unsupported target role' USING ERRCODE = '22023';
    END IF;
    IF v_target_status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'MEMBER_NOT_ACTIVE: Only active members can have their role changed'
        USING ERRCODE = '42501';
    END IF;
    IF v_target_role = v_clean_role THEN
      RAISE EXCEPTION 'ROLE_UNCHANGED: Member already holds the selected role' USING ERRCODE = '22023';
    END IF;
    v_next_role := v_clean_role;
    v_audit_action := 'MEMBER_ROLE_CHANGED';
  ELSIF v_clean_action = 'SUSPEND' THEN
    IF v_target_status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'MEMBER_NOT_ACTIVE: Only active members can be suspended' USING ERRCODE = '42501';
    END IF;
    SELECT count(*)::int
      INTO v_owner_count
      FROM public.organization_memberships AS m
     WHERE m.organization_id = p_organization_id
       AND m.role = 'OWNER'
       AND m.status = 'ACTIVE';
    IF v_owner_count < 1 THEN
      RAISE EXCEPTION 'LAST_OWNER_PROTECTED: Workspace must retain at least one active OWNER'
        USING ERRCODE = '42501';
    END IF;
    v_next_status := 'SUSPENDED';
    v_audit_action := 'MEMBER_SUSPENDED';
  ELSIF v_clean_action = 'REACTIVATE' THEN
    IF v_target_status <> 'SUSPENDED' THEN
      RAISE EXCEPTION 'MEMBER_NOT_SUSPENDED: Only suspended members can be reactivated' USING ERRCODE = '42501';
    END IF;
    IF v_target_user_active IS NOT TRUE THEN
      RAISE EXCEPTION 'TARGET_USER_INACTIVE: Target user profile is inactive and cannot be reactivated'
        USING ERRCODE = '42501';
    END IF;
    v_next_status := 'ACTIVE';
    v_audit_action := 'MEMBER_REACTIVATED';
  END IF;

  UPDATE public.organization_memberships AS m
     SET role = v_next_role,
         status = v_next_status
   WHERE m.id = p_target_membership_id
     AND m.organization_id = p_organization_id;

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
    p_organization_id,
    v_actor_user_id,
    v_audit_action,
    'organization_membership',
    p_target_membership_id,
    v_clean_req_id,
    pg_catalog.jsonb_build_object(
      'membership_id', p_target_membership_id,
      'user_id', v_target_user_id,
      'role', v_target_role,
      'status', v_target_status
    ),
    pg_catalog.jsonb_build_object(
      'membership_id', p_target_membership_id,
      'user_id', v_target_user_id,
      'role', v_next_role,
      'status', v_next_status
    )
  )
  RETURNING public.audit_logs.id
    INTO v_audit_id;

  PERFORM pg_catalog.set_config('app.current_org_id', '', true);

  RETURN QUERY
    SELECT p_target_membership_id,
           v_target_user_id,
           v_next_role,
           v_next_status,
           v_audit_id;
END;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.manage_organization_member(text, uuid, uuid, text, text, text) FROM PUBLIC;
