import { existsSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const DEFINER_ROLE = "clearcod_org_onboarding_definer";

function assertSafeDevDirectUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("DATABASE_URL_UNPOOLED must use postgresql:// or postgres://.");
  }
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(
      "ABORT: DATABASE_URL_UNPOOLED targets the forbidden production endpoint.",
    );
  }
  if (!parsed.hostname.startsWith(REQUIRED_DEV_PREFIX)) {
    throw new Error(
      `ABORT: DATABASE_URL_UNPOOLED does not target approved dev endpoint ${REQUIRED_DEV_PREFIX}.`,
    );
  }
  if (parsed.hostname.includes("-pooler.")) {
    throw new Error(
      "ABORT: DATABASE_URL_UNPOOLED must target the direct (unpooled) host.",
    );
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED must target database clearcod.");
  }
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed;
}

async function main(): Promise<void> {
  if (!existsSync(MIGRATION_ENV_FILE)) {
    throw new Error(`ABORT: ${MIGRATION_ENV_FILE} is missing.`);
  }
  process.loadEnvFile(MIGRATION_ENV_FILE);

  const rawDirect = (process.env.DATABASE_URL_UNPOOLED ?? "").trim();
  if (!rawDirect) {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED is not set.");
  }

  const directUrl = assertSafeDevDirectUrl(rawDirect);

  const client = new Client({
    connectionString: directUrl.toString(),
    connectionTimeoutMillis: 15_000,
    query_timeout: 15_000,
  });

  try {
    await client.connect();

    const stream = (
      client as unknown as { connection?: { stream?: Partial<TLSSocket> } }
    ).connection?.stream;
    if (!stream?.encrypted || !stream?.authorized) {
      throw new Error("ABORT: TLS certificate/hostname verification failed.");
    }

    // Verify migration 0005 functions exist before provisioning the definer role
    const fnCheck = await client.query<{ proname: string }>(
      `SELECT p.proname
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'app_current_user_id',
            'list_authenticated_user_organizations',
            'verify_authenticated_user_org_membership',
            'create_initial_organization_for_user'
          )
        ORDER BY p.proname`,
    );
    if (fnCheck.rows.length !== 4) {
      throw new Error(
        "ABORT: onboarding security functions not found. Apply migration 0005 first.",
      );
    }

    await client.query("BEGIN");
    try {
      const existingRole = await client.query<{ rolname: string }>(
        "SELECT rolname FROM pg_roles WHERE rolname = $1",
        [DEFINER_ROLE],
      );

      let roleAction: "CREATED" | "RECONCILED_EXISTING" = "RECONCILED_EXISTING";
      if (existingRole.rows.length === 0) {
        await client.query(
          `CREATE ROLE ${DEFINER_ROLE} WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
        );
        roleAction = "CREATED";
      } else {
        await client.query(
          `ALTER ROLE ${DEFINER_ROLE} WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
        );
      }

      // Reset broad privileges on clearcod_org_onboarding_definer
      await client.query(`REVOKE ALL ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(
        `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${DEFINER_ROLE}`,
      );
      await client.query(`REVOKE ALL ON SCHEMA auth FROM ${DEFINER_ROLE}`);
      await client.query(
        `REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM ${DEFINER_ROLE}`,
      );
      await client.query(`REVOKE ALL ON SCHEMA drizzle FROM ${DEFINER_ROLE}`);
      await client.query(
        `REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM ${DEFINER_ROLE}`,
      );

      // Grant ONLY minimum schema usage, helper execute, and column-level privileges
      await client.query(`GRANT USAGE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT USAGE ON SCHEMA auth TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT EXECUTE ON FUNCTION public.app_current_user_id() TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, email_verified) ON auth."user" TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, auth_user_id, is_active) ON public.users TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, name, slug, currency_code, timezone, is_active, created_at),
               INSERT (id, name, slug, currency_code, timezone, is_active)
          ON public.organizations TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, user_id, role, status, created_at),
               INSERT (organization_id, user_id, role, status)
          ON public.organization_memberships TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id),
               INSERT (organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state)
          ON public.audit_logs TO ${DEFINER_ROLE}`,
      );

      // Install strictly role-scoped, fail-closed SELECT RLS policies for this NOLOGIN definer ONLY
      await client.query(
        "DROP POLICY IF EXISTS onboarding_definer_user_memberships_select ON public.organization_memberships",
      );
      await client.query(`
        CREATE POLICY onboarding_definer_user_memberships_select
          ON public.organization_memberships
          FOR SELECT
          TO ${DEFINER_ROLE}
          USING (user_id = public.app_current_user_id())
      `);

      await client.query(
        "DROP POLICY IF EXISTS onboarding_definer_member_orgs_select ON public.organizations",
      );
      await client.query(`
        CREATE POLICY onboarding_definer_member_orgs_select
          ON public.organizations
          FOR SELECT
          TO ${DEFINER_ROLE}
          USING (
            EXISTS (
              SELECT 1
                FROM public.organization_memberships AS m
               WHERE m.organization_id = public.organizations.id
                 AND m.user_id = public.app_current_user_id()
            )
          )
      `);

      // Transfer SECURITY DEFINER function ownership to the NOLOGIN definer role
      await client.query(`GRANT CREATE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT ${DEFINER_ROLE} TO CURRENT_USER`);
      await client.query(
        `ALTER FUNCTION public.list_authenticated_user_organizations(text) OWNER TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `ALTER FUNCTION public.verify_authenticated_user_org_membership(text, uuid) OWNER TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `ALTER FUNCTION public.create_initial_organization_for_user(text, text, text, text, text) OWNER TO ${DEFINER_ROLE}`,
      );

      await client.query(`SET LOCAL ROLE ${DEFINER_ROLE}`);
      await client.query(
        "REVOKE ALL ON FUNCTION public.list_authenticated_user_organizations(text) FROM PUBLIC, clearcod_auth",
      );
      await client.query(
        "REVOKE ALL ON FUNCTION public.verify_authenticated_user_org_membership(text, uuid) FROM PUBLIC, clearcod_auth",
      );
      await client.query(
        "REVOKE ALL ON FUNCTION public.create_initial_organization_for_user(text, text, text, text, text) FROM PUBLIC, clearcod_auth",
      );
      await client.query(
        "GRANT EXECUTE ON FUNCTION public.list_authenticated_user_organizations(text) TO clearcod_app",
      );
      await client.query(
        "GRANT EXECUTE ON FUNCTION public.verify_authenticated_user_org_membership(text, uuid) TO clearcod_app",
      );
      await client.query(
        "GRANT EXECUTE ON FUNCTION public.create_initial_organization_for_user(text, text, text, text, text) TO clearcod_app",
      );
      await client.query("RESET ROLE");

      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ${DEFINER_ROLE} FROM CURRENT_USER`);

      await client.query(
        "REVOKE ALL ON FUNCTION public.app_current_user_id() FROM PUBLIC, clearcod_app, clearcod_auth",
      );

      // Re-assert clearcod_app retains zero direct write permissions on any table
      await client.query("REVOKE ALL ON TABLE public.users FROM clearcod_app");
      await client.query(
        "REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.organizations, public.organization_memberships, public.audit_logs FROM clearcod_app",
      );

      await client.query("COMMIT");

      const definerAttrs = await client.query<{
        rolname: string;
        rolcanlogin: boolean;
        rolsuper: boolean;
        rolbypassrls: boolean;
        rolcreatedb: boolean;
        rolcreaterole: boolean;
        rolinherit: boolean;
        rolreplication: boolean;
      }>(
        `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreatedb,
                rolcreaterole, rolinherit, rolreplication
           FROM pg_roles
          WHERE rolname = $1`,
        [DEFINER_ROLE],
      );

      const fnOwners = await client.query<{
        proname: string;
        owner: string;
        secdef: boolean;
        proconfig: string[] | null;
      }>(
        `SELECT p.proname,
                pg_get_userbyid(p.proowner) AS owner,
                p.prosecdef AS secdef,
                p.proconfig
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN (
              'list_authenticated_user_organizations',
              'verify_authenticated_user_org_membership',
              'create_initial_organization_for_user'
            )
          ORDER BY p.proname`,
      );

      console.log(
        JSON.stringify(
          {
            status: "PROVISIONED",
            roleAction,
            endpointHost: directUrl.hostname,
            database: "clearcod",
            definerRole: definerAttrs.rows[0],
            functions: fnOwners.rows,
            tlsEnforced: "verify-full",
          },
          null,
          2,
        ),
      );
    } catch (txErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw txErr;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

await main();
