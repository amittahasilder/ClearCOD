import { existsSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const DEFINER_ROLE = "clearcod_settlement_definer";

const TRIGGER_FUNCTIONS = [
  "public.enforce_settlement_batch_provenance_immutability()",
  "public.enforce_settlement_item_provenance_immutability()",
  "public.enforce_synthetic_settlement_not_allocatable()",
] as const;

const GATEWAY_FUNCTIONS = [
  "public.app_create_synthetic_settlement(text, uuid, uuid, text, text)",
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
            'enforce_settlement_batch_provenance_immutability',
            'enforce_settlement_item_provenance_immutability',
            'enforce_synthetic_settlement_not_allocatable',
            'app_create_synthetic_settlement'
          )`,
    );
    if (fnCheck.rows.length !== 4) {
      throw new Error("ABORT: Settlement functions not found. Apply migrations 0021 and 0022 first.");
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

      // Minimum identity / authorization verification columns (read-only)
      await client.query(`GRANT SELECT (id, email_verified) ON auth."user" TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT SELECT (id, auth_user_id, is_active) ON public.users TO ${DEFINER_ROLE}`,
      );
      await client.query(`GRANT SELECT (id, is_active) ON public.organizations TO ${DEFINER_ROLE}`);
      await client.query(
        `GRANT SELECT (organization_id, user_id, role, status) ON public.organization_memberships TO ${DEFINER_ROLE}`,
      );

      // Read-only source evidence
      await client.query(
        `GRANT SELECT (id, organization_id, status, courier_id) ON public.import_records TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, import_record_id) ON public.import_source_rows TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, import_record_id, courier_id, run_number, status,
                       is_synthetic_test, eligible_for_real_settlement, adapter_id, rule_provider_id,
                       courier_row_version, currency_code, total_source_rows, unique_business_event_rows,
                       duplicate_skipped_count, is_complete)
           ON public.reconciliation_runs TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, reconciliation_run_id, import_source_row_id,
                       matched_shipment_id, merchant_order_id, matched_shipment_row_version,
                       merchant_order_row_version, source_row_number, business_event_key, statement_ref,
                       merchant_shipment_status, merchant_data_source, merchant_route_zone,
                       status_date, settlement_date, currency_code, expected_cod_poisha,
                       expected_delivery_fee_poisha, expected_return_fee_poisha, expected_other_fee_poisha,
                       authorized_adjustment_poisha, expected_net_poisha,
                       courier_reported_net_settlement_poisha, signed_variance_poisha, classification,
                       is_synthetic_test)
           ON public.reconciliation_result_rows TO ${DEFINER_ROLE}`,
      );

      // Row-share locks for freshness verification (the gateway NEVER mutates these tables)
      await client.query(
        `GRANT SELECT (id, organization_id, row_version), UPDATE (updated_at)
           ON public.couriers TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, status, route_zone, data_source, row_version),
                UPDATE (updated_at)
           ON public.shipments TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, row_version), UPDATE (updated_at)
           ON public.orders TO ${DEFINER_ROLE}`,
      );

      // Settlement write surface: append-only INSERT; SELECT limited to what gateway + triggers read
      await client.query(
        `GRANT SELECT (id, organization_id, courier_id, external_batch_ref, provenance_class,
                       source_reconciliation_run_id, item_count, expected_settlement_poisha,
                       courier_reported_settlement_poisha, signed_variance_poisha, created_at,
                       idempotency_key, idempotency_actor_user_id, idempotency_payload_hash,
                       idempotency_response),
                INSERT (id, organization_id, courier_id, import_record_id, external_batch_ref,
                        period_start, period_end, statement_date, currency_code,
                        courier_reported_settlement_poisha, status, notes, provenance_class,
                        eligible_for_real_settlement, source_reconciliation_run_id,
                        created_by_user_id, item_count, expected_settlement_poisha,
                        signed_variance_poisha, idempotency_key, idempotency_actor_user_id,
                        idempotency_payload_hash, idempotency_response, created_at, updated_at)
           ON public.settlement_batches TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, courier_id, business_event_key),
                INSERT (id, organization_id, settlement_batch_id, shipment_id, expected_cod_poisha,
                        expected_delivery_charge_poisha, expected_return_charge_poisha,
                        expected_other_charge_poisha, expected_adjustment_poisha,
                        courier_reported_net_poisha, provenance_class, courier_id, business_event_key,
                        reconciliation_result_row_id, import_source_row_id, expected_net_poisha,
                        signed_variance_poisha, created_at)
           ON public.settlement_items TO ${DEFINER_ROLE}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id),
                INSERT (id, organization_id, actor_user_id, action, entity_type, entity_id,
                        request_id, before_state, after_state)
           ON public.audit_logs TO ${DEFINER_ROLE}`,
      );

      // Ownership transfer and EXECUTE lock-down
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

      // Re-assert clearcod_app has SELECT-only on settlement tables (zero direct writes)
      await client.query(
        `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
           public.settlement_batches, public.settlement_items FROM clearcod_app`,
      );
      await client.query(
        `GRANT SELECT ON public.settlement_batches, public.settlement_items TO clearcod_app`,
      );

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
            "enforce_settlement_batch_provenance_immutability",
            "enforce_settlement_item_provenance_immutability",
            "enforce_synthetic_settlement_not_allocatable",
            "app_create_synthetic_settlement",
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
