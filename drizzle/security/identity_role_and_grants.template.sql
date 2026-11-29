-- ClearCOD Least-Privilege Identity Definer Role & Grants Template (Step 06B.2)
--
-- Purpose:
--   Provides a dedicated NOLOGIN, NOSUPERUSER, NOBYPASSRLS owner role
--   (`clearcod_identity_definer`) for the two narrowly scoped SECURITY DEFINER
--   identity mapping functions so `clearcod_app` NEVER receives direct
--   SELECT/INSERT/UPDATE/DELETE privileges on global `public.users` or ANY
--   privilege on `auth.*` tables.
--
-- Execution Order (Repeatable Provisioning):
--   1. Apply migrations 0000, 0001, 0002, 0003, 0004 as `clearcod_owner`.
--   2. Ensure `clearcod_app` and `clearcod_auth` are provisioned.
--   3. Execute `node scripts/db-provision-identity-role.ts` as `clearcod_owner`.
--
-- Security Invariants:
--   - `clearcod_identity_definer` is NOLOGIN, NOSUPERUSER, NOCREATEDB,
--     NOCREATEROLE, NOINHERIT, NOREPLICATION, NOBYPASSRLS.
--   - `clearcod_identity_definer` holds ONLY:
--       * USAGE on schema `public` and schema `auth`
--       * SELECT (id, email, name, email_verified) on `auth."user"`
--       * SELECT (id, auth_user_id, email, full_name, is_active, created_at, updated_at) on `public.users`
--       * INSERT (auth_user_id, email, full_name, is_active) on `public.users`
--   - ZERO access to `auth."account"`, `auth."session"`, `auth."verification"`,
--     `auth."rate_limit"`, `public.users.password_hash`, financial tables, or `drizzle.*`.
--   - ZERO UPDATE or DELETE on `public.users`.
--   - `PUBLIC` and `clearcod_auth` have ZERO EXECUTE privileges on identity functions.
--   - ONLY `clearcod_app` has EXECUTE on `get_authenticated_user_identity(text)`
--     and `ensure_authenticated_user_identity(text)`.

-- CREATE ROLE clearcod_identity_definer WITH
--   NOLOGIN
--   NOSUPERUSER
--   NOCREATEDB
--   NOCREATEROLE
--   NOINHERIT
--   NOREPLICATION
--   NOBYPASSRLS;

REVOKE ALL ON SCHEMA public FROM clearcod_identity_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM clearcod_identity_definer;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM clearcod_identity_definer;
REVOKE ALL ON SCHEMA auth FROM clearcod_identity_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM clearcod_identity_definer;
REVOKE ALL ON SCHEMA drizzle FROM clearcod_identity_definer;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM clearcod_identity_definer;

GRANT USAGE ON SCHEMA public TO clearcod_identity_definer;
GRANT USAGE ON SCHEMA auth TO clearcod_identity_definer;

GRANT SELECT (id, email, name, email_verified)
  ON auth."user"
  TO clearcod_identity_definer;

GRANT SELECT (id, auth_user_id, email, full_name, is_active, created_at, updated_at)
  ON public.users
  TO clearcod_identity_definer;

GRANT INSERT (auth_user_id, email, full_name, is_active)
  ON public.users
  TO clearcod_identity_definer;

-- PostgreSQL requires SET option and schema CREATE during ownership transfer;
-- both are revoked immediately within the same transaction.
GRANT CREATE ON SCHEMA public TO clearcod_identity_definer;
GRANT clearcod_identity_definer TO CURRENT_USER;

ALTER FUNCTION public.get_authenticated_user_identity(text)
  OWNER TO clearcod_identity_definer;

ALTER FUNCTION public.ensure_authenticated_user_identity(text)
  OWNER TO clearcod_identity_definer;

SET LOCAL ROLE clearcod_identity_definer;

REVOKE ALL ON FUNCTION public.get_authenticated_user_identity(text)
  FROM PUBLIC, clearcod_auth;

REVOKE ALL ON FUNCTION public.ensure_authenticated_user_identity(text)
  FROM PUBLIC, clearcod_auth;

GRANT EXECUTE ON FUNCTION public.get_authenticated_user_identity(text)
  TO clearcod_app;

GRANT EXECUTE ON FUNCTION public.ensure_authenticated_user_identity(text)
  TO clearcod_app;

RESET ROLE;

REVOKE CREATE ON SCHEMA public FROM clearcod_identity_definer;
REVOKE clearcod_identity_definer FROM CURRENT_USER;

REVOKE ALL ON FUNCTION public.prevent_user_auth_mapping_reassignment()
  FROM PUBLIC, clearcod_app, clearcod_auth;
