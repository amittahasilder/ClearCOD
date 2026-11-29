-- ClearCOD Least-Privilege Runtime Role & Grants Template (Revised Step 05B.4A)
--
-- Security Audit Corrections Applied:
--   1. Removed unrestricted SELECT/INSERT/UPDATE on global `public.users` (0 privileges granted).
--   2. Removed INSERT/UPDATE on `organizations` and `organization_memberships` (no org/membership admin).
--   3. Restricted Step 05B.4A grants on the 11 tenant-scoped tables to SELECT ONLY (subject to FORCE RLS).
--      Write privileges will be added narrowly per audited service use-case in later milestones.
--   4. Explicitly revoked PUBLIC privileges on database `clearcod`, schema `public`, and schema `drizzle`.
--   5. Enforced LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOINHERIT, NOREPLICATION, NOBYPASSRLS.
--   6. Never embed real passwords in tracked SQL; generate cryptographically at provisioning time.

-- Provisioning step (executed via scripts/db-provision-app-role.ts with locally generated secret):
-- CREATE ROLE clearcod_app WITH
--   LOGIN
--   PASSWORD '<GENERATED_256_BIT_SECRET_NEVER_LOGGED>'
--   NOSUPERUSER
--   NOCREATEDB
--   NOCREATEROLE
--   NOINHERIT
--   NOREPLICATION
--   NOBYPASSRLS;

-- Revoke broad PUBLIC defaults
REVOKE ALL ON DATABASE clearcod FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA drizzle FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM PUBLIC;

-- Minimal connection & schema usage for clearcod_app (NO CREATE on schema)
GRANT CONNECT ON DATABASE clearcod TO clearcod_app;
GRANT USAGE ON SCHEMA public TO clearcod_app;
GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO clearcod_app;

-- Ensure zero access to global users table and Drizzle migration metadata
REVOKE ALL ON TABLE public.users FROM clearcod_app;
REVOKE ALL ON SCHEMA drizzle FROM clearcod_app;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM clearcod_app;

-- Minimum tenant-scoped READ access for Step 05B.4A (all 11 tables enforce FORCE ROW LEVEL SECURITY)
GRANT SELECT ON
  public.organizations,
  public.organization_memberships,
  public.couriers,
  public.import_records,
  public.orders,
  public.shipments,
  public.settlement_batches,
  public.settlement_items,
  public.receipts,
  public.receipt_allocations,
  public.audit_logs
TO clearcod_app;

-- Lock down future tables/functions created by the owner/migrator role
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC;
