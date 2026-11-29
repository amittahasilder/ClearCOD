-- ClearCOD Least-Privilege Team Management & Invitation Definer Role Template (Step 06D)
--
-- Purpose:
--   Dedicated NOLOGIN, NOSUPERUSER, NOBYPASSRLS owner role (`clearcod_team_definer`)
--   for the 8 narrowly scoped SECURITY DEFINER team management & invitation functions.
--   `clearcod_app` retains strictly READ-ONLY access across all 12 FORCE-RLS tenant
--   tables (including `organization_invitations`), ZERO direct privileges on
--   `public.users` or `auth.*`, and ZERO financial write permissions.
--
-- Execution Order:
--   1. Apply migrations 0000..0007 as `clearcod_owner`.
--   2. Execute `node scripts/db-provision-team-role.ts` as `clearcod_owner`.

-- CREATE ROLE clearcod_team_definer WITH
--   NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

REVOKE ALL ON SCHEMA public FROM clearcod_team_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM clearcod_team_definer;
REVOKE ALL ON SCHEMA auth FROM clearcod_team_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM clearcod_team_definer;
REVOKE ALL ON SCHEMA drizzle FROM clearcod_team_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM clearcod_team_definer;

GRANT USAGE ON SCHEMA public TO clearcod_team_definer;
GRANT USAGE ON SCHEMA auth TO clearcod_team_definer;
GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO clearcod_team_definer;
GRANT EXECUTE ON FUNCTION public.app_current_invite_token_hash() TO clearcod_team_definer;

GRANT SELECT (id, email, email_verified)
  ON auth."user"
  TO clearcod_team_definer;

GRANT SELECT (id, auth_user_id, email, full_name, is_active)
  ON public.users
  TO clearcod_team_definer;

GRANT SELECT (id, name, slug, currency_code, timezone, is_active)
  ON public.organizations
  TO clearcod_team_definer;

GRANT SELECT (id, organization_id, user_id, role, status, created_at, updated_at),
      INSERT (organization_id, user_id, role, status),
      UPDATE (role, status, updated_at)
  ON public.organization_memberships
  TO clearcod_team_definer;

GRANT SELECT (id, organization_id, invited_email, role, invited_by_user_id, token_hash, status, expires_at, accepted_by_user_id, accepted_at, revoked_by_user_id, revoked_at, created_at, updated_at),
      INSERT (organization_id, invited_email, role, invited_by_user_id, token_hash, status, expires_at),
      UPDATE (token_hash, expires_at, status, accepted_by_user_id, accepted_at, revoked_by_user_id, revoked_at, updated_at)
  ON public.organization_invitations
  TO clearcod_team_definer;

GRANT SELECT (id, organization_id),
      INSERT (organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state)
  ON public.audit_logs
  TO clearcod_team_definer;

-- Role-scoped fail-closed SELECT policy for invitation token-hash lookup ONLY
DROP POLICY IF EXISTS team_definer_invitation_by_token_hash ON public.organization_invitations;
CREATE POLICY team_definer_invitation_by_token_hash
  ON public.organization_invitations
  FOR SELECT
  TO clearcod_team_definer
  USING (token_hash = public.app_current_invite_token_hash());

-- Grant read-only SELECT (subject to FORCE RLS) on organization_invitations to clearcod_app
REVOKE ALL ON TABLE public.organization_invitations FROM PUBLIC, clearcod_auth, clearcod_app;
GRANT SELECT ON TABLE public.organization_invitations TO clearcod_app;

-- Transfer function ownership and lock EXECUTE strictly to clearcod_app
GRANT CREATE ON SCHEMA public TO clearcod_team_definer;
GRANT clearcod_team_definer TO CURRENT_USER;

ALTER FUNCTION public.list_organization_team_members(text, uuid) OWNER TO clearcod_team_definer;
ALTER FUNCTION public.list_organization_invitations(text, uuid) OWNER TO clearcod_team_definer;
ALTER FUNCTION public.create_organization_invitation(text, uuid, text, text, text, timestamptz, text) OWNER TO clearcod_team_definer;
ALTER FUNCTION public.resend_organization_invitation(text, uuid, uuid, text, timestamptz, text) OWNER TO clearcod_team_definer;
ALTER FUNCTION public.revoke_organization_invitation(text, uuid, uuid, text) OWNER TO clearcod_team_definer;
ALTER FUNCTION public.preview_invitation_by_token_hash(text) OWNER TO clearcod_team_definer;
ALTER FUNCTION public.accept_organization_invitation(text, text, text) OWNER TO clearcod_team_definer;
ALTER FUNCTION public.manage_organization_member(text, uuid, uuid, text, text, text) OWNER TO clearcod_team_definer;

SET LOCAL ROLE clearcod_team_definer;

REVOKE ALL ON FUNCTION public.list_organization_team_members(text, uuid) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.list_organization_invitations(text, uuid) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.create_organization_invitation(text, uuid, text, text, text, timestamptz, text) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.resend_organization_invitation(text, uuid, uuid, text, timestamptz, text) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.revoke_organization_invitation(text, uuid, uuid, text) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.preview_invitation_by_token_hash(text) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.accept_organization_invitation(text, text, text) FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.manage_organization_member(text, uuid, uuid, text, text, text) FROM PUBLIC, clearcod_auth;

GRANT EXECUTE ON FUNCTION public.list_organization_team_members(text, uuid) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.list_organization_invitations(text, uuid) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.create_organization_invitation(text, uuid, text, text, text, timestamptz, text) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.resend_organization_invitation(text, uuid, uuid, text, timestamptz, text) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.revoke_organization_invitation(text, uuid, uuid, text) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.preview_invitation_by_token_hash(text) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.accept_organization_invitation(text, text, text) TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.manage_organization_member(text, uuid, uuid, text, text, text) TO clearcod_app;

RESET ROLE;

REVOKE CREATE ON SCHEMA public FROM clearcod_team_definer;
REVOKE clearcod_team_definer FROM CURRENT_USER;

REVOKE ALL ON FUNCTION public.app_current_invite_token_hash() FROM PUBLIC, clearcod_app, clearcod_auth;
