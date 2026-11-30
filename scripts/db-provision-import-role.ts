import { existsSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const DEFINER_ROLE = "clearcod_import_definer";

const TRIGGER_FUNCTIONS = [
  "public.enforce_import_record_immutability()",
  "public.prevent_import_source_row_mutation()",
] as const;

const IMPORT_GATEWAY_FUNCTIONS = [
  "public.app_commit_csv_import(text, uuid, uuid, integer, boolean, text, text, text, text, text, integer, text, text, text, text, jsonb)",
] as const;

const ALL_DEFINER_FUNCTIONS = [
  ...TRIGGER_FUNCTIONS,
  ...IMPORT_GATEWAY_FUNCTIONS,
] as const;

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

    const tblCheck = await client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'import_source_rows'`,
    );
    if (tblCheck.rows.length !== 1) {
      throw new Error("ABORT: public.import_source_rows not found. Apply migration 0017 first.");
    }

    const fnCheck = await client.query<{ proname: string }>(
      `SELECT p.proname
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'enforce_import_record_immutability',
            'prevent_import_source_row_mutation',
            'app_commit_csv_import'
          )`,
    );
    if (fnCheck.rows.length !== 3) {
      throw new Error("ABORT: Import gateway functions not found. Apply migration 0018 first.");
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

      // Minimum read-only identity & authorization verification columns
      await client.query(`GRANT SELECT (id, email_verified) ON auth."user" TO ${DEFINER_ROLE}`);
      await client.query(`GRANT SELECT (id, auth_user_id, is_active) ON public.users TO ${DEFINER_ROLE}`);
      await client.query(`GRANT SELECT (id, is_active) ON public.organizations TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT SELECT (organization_id, user_id, role, status) ON public.organization_memberships TO ${DEFINER_ROLE}`,
      );

      // Minimum read + row-share lock privilege on couriers & shipments (gateway NEVER updates couriers/shipments)
      await client.query(
        `GRANT SELECT (id, organization_id, row_version, is_active, merchant_account_ref),
               UPDATE (updated_at)
          ON public.couriers TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, courier_id, consignment_id, status, row_version),
               UPDATE (updated_at)
          ON public.shipments TO ${DEFINER_ROLE}`,
      );

      // Read-only legacy settlement check (fail-closed if shipment already has legacy settlement_items)
      await client.query(
        `GRANT SELECT (id, organization_id, courier_id, external_batch_ref) ON public.settlement_batches TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, settlement_batch_id, shipment_id) ON public.settlement_items TO ${DEFINER_ROLE}`,
      );

      // Append-only INSERT + SELECT on import_records, import_source_rows, and audit_logs (NO UPDATE, NO DELETE!)
      await client.query(
        `GRANT SELECT (id, organization_id, uploaded_by_user_id, courier_id, import_type, original_filename, file_sha256, row_count, status, error_summary, created_at, processed_at, adapter_id, adapter_version, preview_fingerprint, byte_size, idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response),
               INSERT (id, organization_id, uploaded_by_user_id, courier_id, import_type, original_filename, file_sha256, row_count, status, error_summary, created_at, processed_at, adapter_id, adapter_version, preview_fingerprint, byte_size, idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response)
          ON public.import_records TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, import_record_id, courier_id, matched_shipment_id, imported_by_user_id, adapter_id, adapter_version, source_row_number, statement_ref, consignment_ref, merchant_account_ref, reported_status, status_date, settlement_date, period_start, period_end, currency_code, courier_reported_gross_cod_poisha, courier_reported_delivery_fee_poisha, courier_reported_return_fee_poisha, courier_reported_other_fee_poisha, courier_reported_adjustment_poisha, courier_reported_net_settlement_poisha, business_event_key, normalized_payload_hash, created_at),
               INSERT (id, organization_id, import_record_id, courier_id, matched_shipment_id, imported_by_user_id, adapter_id, adapter_version, source_row_number, statement_ref, consignment_ref, merchant_account_ref, reported_status, status_date, settlement_date, period_start, period_end, currency_code, courier_reported_gross_cod_poisha, courier_reported_delivery_fee_poisha, courier_reported_return_fee_poisha, courier_reported_other_fee_poisha, courier_reported_adjustment_poisha, courier_reported_net_settlement_poisha, business_event_key, normalized_payload_hash, created_at)
          ON public.import_source_rows TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id),
               INSERT (id, organization_id, actor_user_id, action, entity_type, entity_id, request_id, before_state, after_state)
          ON public.audit_logs TO ${DEFINER_ROLE}`,
      );

      // Transfer function ownership to clearcod_import_definer and lock down EXECUTE grants
      await client.query(`GRANT CREATE ON SCHEMA public TO ${DEFINER_ROLE}`);
      await client.query(`GRANT ${DEFINER_ROLE} TO CURRENT_USER`);
      for (const sig of ALL_DEFINER_FUNCTIONS) {
        await client.query(`ALTER FUNCTION ${sig} OWNER TO ${DEFINER_ROLE}`);
      }

      await client.query(`SET LOCAL ROLE ${DEFINER_ROLE}`);
      for (const sig of TRIGGER_FUNCTIONS) {
        await client.query(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, clearcod_auth, clearcod_app`);
      }
      for (const sig of IMPORT_GATEWAY_FUNCTIONS) {
        await client.query(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, clearcod_auth`);
        await client.query(`GRANT EXECUTE ON FUNCTION ${sig} TO clearcod_app`);
      }
      await client.query("RESET ROLE");

      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${DEFINER_ROLE}`);
      await client.query(`REVOKE ${DEFINER_ROLE} FROM CURRENT_USER`);

      // Re-assert clearcod_app has SELECT-only on import_records & import_source_rows (zero direct writes!)
      await client.query(
        `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.import_records, public.import_source_rows, public.audit_logs FROM clearcod_app`,
      );
      await client.query(`GRANT SELECT ON public.import_source_rows TO clearcod_app`);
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
            "enforce_import_record_immutability",
            "prevent_import_source_row_mutation",
            "app_commit_csv_import",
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
