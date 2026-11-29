-- ClearCOD Restricted Authentication Role (`clearcod_auth`) Template (Step 06A)
--
-- Isolation Invariants:
--   1. `clearcod_auth` has LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOINHERIT, NOREPLICATION, NOBYPASSRLS.
--   2. `clearcod_auth` owns ZERO schemas or tables and has ZERO privileged role memberships.
--   3. `clearcod_auth` has ZERO privileges on `public.*` (financial tables + public.users) and `drizzle.*`.
--   4. `clearcod_app` has ZERO privileges on `auth.*` and remains read-only on the 11 FORCE-RLS `public.*` tables.
--   5. Never commit real passwords; generate cryptographically at provisioning time.

-- CREATE ROLE clearcod_auth WITH
--   LOGIN
--   PASSWORD '<GENERATED_256_BIT_SECRET_NEVER_LOGGED>'
--   NOSUPERUSER
--   NOCREATEDB
--   NOCREATEROLE
--   NOINHERIT
--   NOREPLICATION
--   NOBYPASSRLS;

REVOKE ALL ON SCHEMA auth FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM PUBLIC;

REVOKE ALL ON SCHEMA public FROM clearcod_auth;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM clearcod_auth;
REVOKE ALL ON SCHEMA drizzle FROM clearcod_auth;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM clearcod_auth;

REVOKE ALL ON SCHEMA auth FROM clearcod_app;
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM clearcod_app;

GRANT CONNECT ON DATABASE clearcod TO clearcod_auth;
GRANT USAGE ON SCHEMA auth TO clearcod_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  auth."user",
  auth."session",
  auth."account",
  auth."verification",
  auth."rate_limit"
TO clearcod_auth;

ALTER DEFAULT PRIVILEGES IN SCHEMA auth REVOKE ALL ON TABLES FROM PUBLIC;
