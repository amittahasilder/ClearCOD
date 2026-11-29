import { existsSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const DEFINER_ROLE = "clearcod_order_definer";

const TRIGGER_FN = "public.enforce_order_mutation_integrity()";
const ORDER_GATEWAY_FUNCTIONS = [
  "public.app_create_order(text, uuid, text, date, bigint, text, text, text, text, text)",
  "public.app_update_order(text, uuid, uuid, integer, text, date, bigint, boolean, text, boolean, text, boolean, text, text, text)",
  "public.app_cancel_order(text, uuid, uuid, integer, text, text)",
] as const;

const ALL_DEFINER_FUNCTIONS = [TRIGGER_FN, ...ORDER_GATEWAY_FUNCTIONS] as const;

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

    const colCheck = await client.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'orders'
          AND column_name = 'row_version'`,
    );
    if (colCheck.rows.length !== 1) {
      throw new Error("ABORT: public.orders.row_version not found. Apply migration 0013 first.");
    }

    const fnCheck = await client.query<{ proname: string }>(
      `SELECT p.proname
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN ('app_create_order', 'app_update_order', 'app_cancel_order')`,
    );
    if (fnCheck.rows.length !== 3) {
      throw new Error("ABORT: Order gateway functions not found. Apply migration 0014 first.");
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
          `ALTER ROLE ${DEFINER_ROLE} WITH NOLOGIN NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
        );
      }

      await client.query(`REVOKE ALL ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON SCHEMA auth FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON SCHEMA drizzle FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM ${DEFINER_ROLE}`);

      await client.query(`GRANT USAGE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT USAGE ON SCHEMA auth TO ${DEFINER_ROLE}`);

      await client.query(`GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO ${DEFINER_ROLE}`);
      await client.query(`GRANT EXECUTE ON FUNCTION public.set_updated_at() TO ${DEFINER_ROLE}`);

      await client.query(`GRANT SELECT (id, email_verified) ON auth."user" TO ${DEFINER_ROLE}`);
      await client.query(`GRANT SELECT (id, auth_user_id, is_active) ON public.users TO ${DEFINER_ROLE}`);
      await client.query(`GRANT SELECT (id, is_active) ON public.organizations TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT SELECT (organization_id, user_id, role, status) ON public.organization_memberships TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, import_record_id, external_order_ref, order_date, currency_code, expected_cod_poisha, order_status, customer_name, customer_phone, notes, row_version, idempotency_key, idempotency_payload_hash, idempotency_response, created_at, updated_at),
               INSERT (id, organization_id, external_order_ref, order_date, currency_code, expected_cod_poisha, order_status, customer_name, customer_phone, notes, row_version, idempotency_key, idempotency_payload_hash, idempotency_response, created_at, updated_at),
               UPDATE (external_order_ref, order_date, expected_cod_poisha, order_status, customer_name, customer_phone, notes, row_version, updated_at)
          ON public.orders TO ${DEFINER_ROLE}`,
      );
      await client.query(`GRANT SELECT (id, organization_id, order_id) ON public.shipments TO ${DEFINER_ROLE}`);
      await client.query(`GRANT SELECT (id, organization_id, shipment_id) ON public.settlement_items TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT SELECT (id, organization_id),
               INSERT (id, organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state)
          ON public.audit_logs TO ${DEFINER_ROLE}`,
      );

      await client.query(`GRANT CREATE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT ${DEFINER_ROLE} TO CURRENT_USER`);
      for (const sig of ALL_DEFINER_FUNCTIONS) {
        await client.query(`ALTER FUNCTION ${sig} OWNER TO ${DEFINER_ROLE}`);
      }

      await client.query(`SET LOCAL ROLE ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON FUNCTION ${TRIGGER_FN} FROM PUBLIC, clearcod_auth, clearcod_app`);
      for (const sig of ORDER_GATEWAY_FUNCTIONS) {
        await client.query(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, clearcod_auth`);
        await client.query(`GRANT EXECUTE ON FUNCTION ${sig} TO clearcod_app`);
      }
      await client.query("RESET ROLE");

      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ${DEFINER_ROLE} FROM CURRENT_USER`);

      // Re-assert clearcod_app retains zero direct DML on orders or any other financial table
      await client.query(
        `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.orders, public.shipments, public.audit_logs FROM clearcod_app`,
      );
      await client.query("REVOKE ALL ON TABLE public.users FROM clearcod_app");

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

      const fnPrivRes = await client.query<{
        proname: string;
        owner: string;
        secdef: boolean;
        proconfig: string[] | null;
        public_exec: boolean;
        auth_exec: boolean;
        app_exec: boolean;
      }>(
        `SELECT p.proname,
                pg_get_userbyid(p.proowner) AS owner,
                p.prosecdef AS secdef,
                p.proconfig,
                has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
                has_function_privilege('clearcod_auth', p.oid, 'EXECUTE') AS auth_exec,
                has_function_privilege('clearcod_app', p.oid, 'EXECUTE') AS app_exec
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = ANY($1::text[])
          ORDER BY p.proname`,
        [
          [
            "enforce_order_mutation_integrity",
            "app_create_order",
            "app_update_order",
            "app_cancel_order",
          ],
        ],
      );

      console.log(
        JSON.stringify(
          {
            status: "PROVISIONED",
            roleAction,
            endpointHost: directUrl.hostname,
            database: "clearcod",
            definerRole: definerAttrs.rows[0],
            functions: fnPrivRes.rows,
            tlsEnforced: "verify-full",
          },
          null,
          2,
        ),
      );
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

await main();
