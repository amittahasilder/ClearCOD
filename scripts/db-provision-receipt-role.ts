import { existsSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const DEFINER_ROLE = "clearcod_receipt_definer";

const TRIGGER_FUNCTIONS = [
  "public.enforce_receipt_provenance_immutability()",
  "public.enforce_synthetic_receipt_not_allocatable()",
] as const;

const GATEWAY_FUNCTIONS = [
  "public.app_create_synthetic_receipt(text, uuid, uuid, text, date, bigint, text, text, text, text, text)",
] as const;

const ALL_DEFINER_FUNCTIONS = [...TRIGGER_FUNCTIONS, ...GATEWAY_FUNCTIONS] as const;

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
    query_timeout: 30_000,
  });

  try {
    await client.connect();

    const stream = (
      client as unknown as { connection?: { stream?: Partial<TLSSocket> } }
    ).connection?.stream;
    if (!stream?.encrypted || !stream?.authorized) {
      throw new Error("ABORT: TLS certificate/hostname verification failed.");
    }

    const fnCheck = await client.query<{ proname: string }>(
      `SELECT p.proname
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'enforce_receipt_provenance_immutability',
            'enforce_synthetic_receipt_not_allocatable',
            'app_create_synthetic_receipt'
          )`,
    );
    if (fnCheck.rows.length !== 3) {
      throw new Error("ABORT: Receipt functions not found. Apply migrations 0023 and 0024 first.");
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

      await client.query(`REVOKE ALL ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON SCHEMA auth FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON SCHEMA drizzle FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM ${DEFINER_ROLE}`);

      await client.query(`GRANT USAGE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT USAGE ON SCHEMA auth TO ${DEFINER_ROLE}`);
      await client.query(`GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO ${DEFINER_ROLE}`);

      // Minimum read-only identity & authorization verification
      await client.query(`GRANT SELECT (id, email_verified) ON auth."user" TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT SELECT (id, auth_user_id, is_active) ON public.users TO ${DEFINER_ROLE}`,
      );
      await client.query(`GRANT SELECT (id, is_active) ON public.organizations TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT SELECT (organization_id, user_id, role, status) ON public.organization_memberships TO ${DEFINER_ROLE}`,
      );

      // Courier active check + row-share lock (gateway NEVER mutates couriers)
      await client.query(
        `GRANT SELECT (id, organization_id, is_active), UPDATE (updated_at)
           ON public.couriers TO ${DEFINER_ROLE}`,
      );

      // Append-only INSERT + scoped SELECT on receipts and audit_logs
      await client.query(
        `GRANT SELECT (id, organization_id, reference, status, amount_poisha, created_at,
                       provenance_class, idempotency_key, idempotency_actor_user_id,
                       idempotency_payload_hash, idempotency_response),
                INSERT (id, organization_id, courier_id, recorded_by_user_id, reference,
                        received_date, currency_code, amount_poisha, payment_channel, status,
                        row_version, note, provenance_class, eligible_for_real_allocation,
                        transaction_ref, idempotency_key, idempotency_actor_user_id,
                        idempotency_payload_hash, idempotency_response, created_at)
           ON public.receipts TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id),
                INSERT (id, organization_id, actor_user_id, action, entity_type, entity_id,
                        request_id, before_state, after_state)
           ON public.audit_logs TO ${DEFINER_ROLE}`,
      );

      // Ownership transfer & EXECUTE lock-down
      await client.query(`GRANT CREATE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT ${DEFINER_ROLE} TO CURRENT_USER`);
      for (const sig of ALL_DEFINER_FUNCTIONS) {
        await client.query(`ALTER FUNCTION ${sig} OWNER TO ${DEFINER_ROLE}`);
      }

      await client.query(`SET LOCAL ROLE ${DEFINER_ROLE}`);
      for (const sig of TRIGGER_FUNCTIONS) {
        await client.query(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, clearcod_auth, clearcod_app`);
      }
      for (const sig of GATEWAY_FUNCTIONS) {
        await client.query(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, clearcod_auth`);
        await client.query(`GRANT EXECUTE ON FUNCTION ${sig} TO clearcod_app`);
      }
      await client.query("RESET ROLE");

      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ${DEFINER_ROLE} FROM CURRENT_USER`);

      // Re-assert clearcod_app has SELECT-only on public.receipts (zero direct writes)
      await client.query(
        `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.receipts FROM clearcod_app`,
      );
      await client.query(`GRANT SELECT ON public.receipts TO clearcod_app`);

      await client.query("COMMIT");

      const definerAttrs = await client.query(
        `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication
           FROM pg_roles WHERE rolname = $1`,
        [DEFINER_ROLE],
      );
      const fnPrivRes = await client.query(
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
            "enforce_receipt_provenance_immutability",
            "enforce_synthetic_receipt_not_allocatable",
            "app_create_synthetic_receipt",
          ],
        ],
      );

      console.log(
        JSON.stringify(
          {
            status: "SUCCESS",
            roleAction,
            endpointHost: directUrl.hostname,
            definerRole: definerAttrs.rows[0],
            functions: fnPrivRes.rows,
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
