import { existsSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const DEFINER_ROLE = "clearcod_identity_definer";

function assertSafeDevDirectUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("DATABASE_URL_UNPOOLED must use postgresql:// or postgres://.");
  }
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED targets the forbidden production endpoint.");
  }
  if (!parsed.hostname.startsWith(REQUIRED_DEV_PREFIX)) {
    throw new Error(
      `ABORT: DATABASE_URL_UNPOOLED does not target approved dev endpoint ${REQUIRED_DEV_PREFIX}.`,
    );
  }
  if (parsed.hostname.includes("-pooler.")) {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED must target the direct (unpooled) host.");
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

    // Verify migrations 0003 and 0004 are applied before provisioning the role
    const colCheck = await client.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'users'
          AND column_name = 'auth_user_id'`,
    );
    if (colCheck.rows.length !== 1) {
      throw new Error(
        "ABORT: public.users.auth_user_id not found. Apply migration 0003 first.",
      );
    }

    const fnCheck = await client.query<{ proname: string }>(
      `SELECT p.proname
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'get_authenticated_user_identity',
            'ensure_authenticated_user_identity'
          )
        ORDER BY p.proname`,
    );
    if (fnCheck.rows.length !== 2) {
      throw new Error(
        "ABORT: identity mapping functions not found. Apply migration 0004 first.",
      );
    }

    await client.query("BEGIN");
    try {
      const existingDefiner = await client.query<{ rolname: string }>(
        "SELECT rolname FROM pg_roles WHERE rolname = $1",
        [DEFINER_ROLE],
      );

      let roleAction: "CREATED" | "RECONCILED_EXISTING" = "RECONCILED_EXISTING";
      if (existingDefiner.rows.length === 0) {
        await client.query(
          `CREATE ROLE ${DEFINER_ROLE} WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
        );
        roleAction = "CREATED";
      } else {
        await client.query(
          `ALTER ROLE ${DEFINER_ROLE} WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
        );
      }

      // Reset all broad privileges on clearcod_identity_definer first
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

      // Grant ONLY minimal schema usage and column-level privileges
      await client.query(`GRANT USAGE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT USAGE ON SCHEMA auth TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT SELECT (id, email, name, email_verified) ON auth."user" TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, auth_user_id, email, full_name, is_active, created_at, updated_at) ON public.users TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT INSERT (auth_user_id, email, full_name, is_active) ON public.users TO ${DEFINER_ROLE}`,
      );

      // PostgreSQL requires SET option on target role AND CREATE on schema during
      // ownership transfer; both are immediately revoked in the same transaction.
      await client.query(`GRANT CREATE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT ${DEFINER_ROLE} TO CURRENT_USER`);
      await client.query(
        `ALTER FUNCTION public.get_authenticated_user_identity(text) OWNER TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `ALTER FUNCTION public.ensure_authenticated_user_identity(text) OWNER TO ${DEFINER_ROLE}`,
      );

      // Lock down EXECUTE strictly to clearcod_app as the function owner
      await client.query(`SET LOCAL ROLE ${DEFINER_ROLE}`);
      await client.query(
        "REVOKE ALL ON FUNCTION public.get_authenticated_user_identity(text) FROM PUBLIC, clearcod_auth",
      );
      await client.query(
        "REVOKE ALL ON FUNCTION public.ensure_authenticated_user_identity(text) FROM PUBLIC, clearcod_auth",
      );
      await client.query(
        "GRANT EXECUTE ON FUNCTION public.get_authenticated_user_identity(text) TO clearcod_app",
      );
      await client.query(
        "GRANT EXECUTE ON FUNCTION public.ensure_authenticated_user_identity(text) TO clearcod_app",
      );
      await client.query("RESET ROLE");

      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ${DEFINER_ROLE} FROM CURRENT_USER`);

      await client.query(
        "REVOKE ALL ON FUNCTION public.prevent_user_auth_mapping_reassignment() FROM PUBLIC, clearcod_app, clearcod_auth",
      );

      // Re-assert clearcod_app has zero direct access to public.users or auth.*
      await client.query("REVOKE ALL ON TABLE public.users FROM clearcod_app");
      await client.query("REVOKE ALL ON SCHEMA auth FROM clearcod_app");
      await client.query(
        "REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM clearcod_app",
      );

      await client.query("COMMIT");

      // Post-commit verification snapshot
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
              'get_authenticated_user_identity',
              'ensure_authenticated_user_identity'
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
