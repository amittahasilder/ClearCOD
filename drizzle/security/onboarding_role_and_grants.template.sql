-- ClearCOD Least-Privilege Organization Onboarding Definer Role & Grants Template (Step 06C)
--
-- Purpose:
--   Provides a dedicated NOLOGIN, NOSUPERUSER, NOBYPASSRLS owner role
--   (`clearcod_org_onboarding_definer`) for the 3 narrowly scoped SECURITY DEFINER
--   organization onboarding & membership lookup functions so `clearcod_app` retains
--   strictly read-only access on all 11 FORCE-RLS tenant tables and ZERO direct
--   write permissions on `organizations`, `organization_memberships`, `audit_logs`,
--   `users`, or financial tables.
--
-- Execution Order (Repeatable Provisioning):
--   1. Apply migrations 0000..0005 as `clearcod_owner`.
--   2. Ensure `clearcod_app`, `clearcod_auth`, and `clearcod_identity_definer` are provisioned.
--   3. Execute `node scripts/db-provision-onboarding-role.ts` as `clearcod_owner`.
--
-- Security Invariants:
--   - `clearcod_org_onboarding_definer` is NOLOGIN, NOSUPERUSER, NOCREATEDB,
--     NOCREATEROLE, NOINHERIT, NOREPLICATION, NOBYPASSRLS.
--   - Role-scoped fail-closed SELECT RLS policies apply ONLY to `clearcod_org_onboarding_definer`
--     and restrict visibility strictly to `user_id = public.app_current_user_id()`.
--   - INSERTs into `organizations`, `organization_memberships`, and `audit_logs`
--     still satisfy the existing `FORCE RLS` tenant_isolation policies via
--     transaction-local `app.current_org_id`.
--   - ZERO privileges on financial tables (`couriers`, `import_records`, `orders`,
--     `shipments`, `settlement_batches`, `settlement_items`, `receipts`,
--     `receipt_allocations`), `drizzle.*`, or sensitive `auth.*` tables.
--   - `PUBLIC` and `clearcod_auth` have ZERO EXECUTE privileges on these functions.

-- CREATE ROLE clearcod_org_onboarding_definer WITH
--   NOLOGIN
--   NOSUPERUSER
--   NOCREATEDB
--   NOCREATEROLE
--   NOINHERIT
--   NOREPLICATION
--   NOBYPASSRLS;

REVOKE ALL ON SCHEMA public FROM clearcod_org_onboarding_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM clearcod_org_onboarding_definer;
REVOKE ALL ON SCHEMA auth FROM clearcod_org_onboarding_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM clearcod_org_onboarding_definer;
REVOKE ALL ON SCHEMA drizzle FROM clearcod_org_onboarding_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM clearcod_org_onboarding_definer;

GRANT USAGE ON SCHEMA public TO clearcod_org_onboarding_definer;
GRANT USAGE ON SCHEMA auth TO clearcod_org_onboarding_definer;
GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO clearcod_org_onboarding_definer;
GRANT EXECUTE ON FUNCTION public.app_current_user_id() TO clearcod_org_onboarding_definer;

GRANT SELECT (id, email_verified)
  ON auth."user"
  TO clearcod_org_onboarding_definer;

GRANT SELECT (id, auth_user_id, is_active)
  ON public.users
  TO clearcod_org_onboarding_definer;

GRANT SELECT (id, name, slug, currency_code, timezone, is_active, created_at),
      INSERT (id, name, slug, currency_code, timezone, is_active)
  ON public.organizations
  TO clearcod_org_onboarding_definer;

GRANT SELECT (id, organization_id, user_id, role, status, created_at),
      INSERT (organization_id, user_id, role, status)
  ON public.organization_memberships
  TO clearcod_org_onboarding_definer;

GRANT SELECT (id, organization_id),
      INSERT (organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state)
  ON public.audit_logs
  TO clearcod_org_onboarding_definer;

-- Fail-closed role-scoped SELECT policies strictly for clearcod_org_onboarding_definer
DROP POLICY IF EXISTS onboarding_definer_user_memberships_select ON public.organization_memberships;
CREATE POLICY onboarding_definer_user_memberships_select
  ON public.organization_memberships
  FOR SELECT
  TO clearcod_org_onboarding_definer
  USING (user_id = public.app_current_user_id());

DROP POLICY IF EXISTS onboarding_definer_member_orgs_select ON public.organizations;
CREATE POLICY onboarding_definer_member_orgs_select
  ON public.organizations
  FOR SELECT
  TO clearcod_org_onboarding_definer
  USING (
    EXISTS (
      SELECT 1
        FROM public.organization_memberships AS m
       WHERE m.organization_id = public.organizations.id
         AND m.user_id = public.app_current_user_id()
    )
  );

-- Transfer function ownership and lock EXECUTE strictly to clearcod_app
GRANT CREATE ON SCHEMA public TO clearcod_org_onboarding_definer;
GRANT clearcod_org_onboarding_definer TO CURRENT_USER;

ALTER FUNCTION public.list_authenticated_user_organizations(text)
  OWNER TO clearcod_org_onboarding_definer;
ALTER FUNCTION public.verify_authenticated_user_org_membership(text, uuid)
  OWNER TO clearcod_org_onboarding_definer;
ALTER FUNCTION public.create_initial_organization_for_user(text, text, text, text, text)
  OWNER TO clearcod_org_onboarding_definer;

SET LOCAL ROLE clearcod_org_onboarding_definer;

REVOKE ALL ON FUNCTION public.list_authenticated_user_organizations(text)
  FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.verify_authenticated_user_org_membership(text, uuid)
  FROM PUBLIC, clearcod_auth;
REVOKE ALL ON FUNCTION public.create_initial_organization_for_user(text, text, text, text, text)
  FROM PUBLIC, clearcod_auth;

GRANT EXECUTE ON FUNCTION public.list_authenticated_user_organizations(text)
  TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.verify_authenticated_user_org_membership(text, uuid)
  TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.create_initial_organization_for_user(text, text, text, text, text)
  TO clearcod_app;

RESET ROLE;

REVOKE CREATE ON SCHEMA public FROM clearcod_org_onboarding_definer;
REVOKE clearcod_org_onboarding_definer FROM CURRENT_USER;

REVOKE ALL ON FUNCTION public.app_current_user_id() FROM PUBLIC, clearcod_app, clearcod_auth;
