import { existsSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const DEFINER_ROLE = "clearcod_team_definer";

const TEAM_FUNCTIONS = [
  "public.list_organization_team_members(text, uuid)",
  "public.list_organization_invitations(text, uuid)",
  "public.create_organization_invitation(text, uuid, text, text, text, timestamptz, text)",
  "public.resend_organization_invitation(text, uuid, uuid, text, timestamptz, text)",
  "public.revoke_organization_invitation(text, uuid, uuid, text)",
  "public.preview_invitation_by_token_hash(text)",
  "public.accept_organization_invitation(text, text, text)",
  "public.manage_organization_member(text, uuid, uuid, text, text, text)",
] as const;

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

    const tblCheck = await client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'organization_invitations'`,
    );
    if (tblCheck.rows.length !== 1) {
      throw new Error(
        "ABORT: public.organization_invitations not found. Apply migration 0006 first.",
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

      // Reset broad privileges on clearcod_team_definer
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
        `GRANT EXECUTE ON FUNCTION public.app_current_invite_token_hash() TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, email, email_verified) ON auth."user" TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, auth_user_id, email, full_name, is_active) ON public.users TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, name, slug, currency_code, timezone, is_active) ON public.organizations TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, user_id, role, status, created_at, updated_at),
               INSERT (organization_id, user_id, role, status),
               UPDATE (role, status, updated_at)
          ON public.organization_memberships TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, invited_email, role, invited_by_user_id, token_hash, status, expires_at, accepted_by_user_id, accepted_at, revoked_by_user_id, revoked_at, created_at, updated_at),
               INSERT (organization_id, invited_email, role, invited_by_user_id, token_hash, status, expires_at),
               UPDATE (token_hash, expires_at, status, accepted_by_user_id, accepted_at, revoked_by_user_id, revoked_at, updated_at)
          ON public.organization_invitations TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id),
               INSERT (organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state)
          ON public.audit_logs TO ${DEFINER_ROLE}`,
      );

      // Role-scoped fail-closed SELECT policy strictly for token-hash lookup
      await client.query(
        "DROP POLICY IF EXISTS team_definer_invitation_by_token_hash ON public.organization_invitations",
      );
      await client.query(`
        CREATE POLICY team_definer_invitation_by_token_hash
          ON public.organization_invitations
          FOR SELECT
          TO ${DEFINER_ROLE}
          USING (token_hash = public.app_current_invite_token_hash())
      `);

      // Keep clearcod_app strictly SELECT-only (subject to FORCE RLS) on organization_invitations
      await client.query(
        "REVOKE ALL ON TABLE public.organization_invitations FROM PUBLIC, clearcod_auth, clearcod_app",
      );
      await client.query(
        "GRANT SELECT ON TABLE public.organization_invitations TO clearcod_app",
      );

      // Transfer SECURITY DEFINER ownership of all 8 team/invitation functions
      await client.query(`GRANT CREATE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT ${DEFINER_ROLE} TO CURRENT_USER`);
      for (const sig of TEAM_FUNCTIONS) {
        await client.query(`ALTER FUNCTION ${sig} OWNER TO ${DEFINER_ROLE}`);
      }

      await client.query(`SET LOCAL ROLE ${DEFINER_ROLE}`);
      for (const sig of TEAM_FUNCTIONS) {
        await client.query(
          `REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, clearcod_auth`,
        );
        await client.query(`GRANT EXECUTE ON FUNCTION ${sig} TO clearcod_app`);
      }
      await client.query("RESET ROLE");

      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ${DEFINER_ROLE} FROM CURRENT_USER`);

      await client.query(
        "REVOKE ALL ON FUNCTION public.app_current_invite_token_hash() FROM PUBLIC, clearcod_app, clearcod_auth",
      );

      // Re-assert clearcod_app has zero direct write privileges on any table
      await client.query("REVOKE ALL ON TABLE public.users FROM clearcod_app");
      await client.query(
        "REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.organizations, public.organization_memberships, public.organization_invitations, public.audit_logs FROM clearcod_app",
      );

      await client.query("COMMIT");

      const definerAttrs = await client.query<{
        rolname: string;
        rolcanlogin: boolean;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(
        `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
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
            AND pg_get_userbyid(p.proowner) = $1
          ORDER BY p.proname`,
        [DEFINER_ROLE],
      );

      console.log(
        JSON.stringify(
          {
            status: "PROVISIONED",
            roleAction,
            endpointHost: directUrl.hostname,
            database: "clearcod",
            definerRole: definerAttrs.rows[0],
            ownedFunctionCount: fnOwners.rows.length,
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
