import { existsSync, readFileSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const RUNTIME_ENV_FILE = ".env.local";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const EXPECTED_ROLE = "clearcod_app";

const ALL_APP_TABLES = [
  "users",
  "organizations",
  "organization_memberships",
  "couriers",
  "import_records",
  "import_source_rows",
  "orders",
  "shipments",
  "settlement_batches",
  "settlement_items",
  "receipts",
  "receipt_allocations",
  "reconciliation_runs",
  "reconciliation_result_rows",
  "discrepancy_cases",
  "discrepancy_review_events",
  "audit_logs",
] as const;

interface NegativeTestResult {
  readonly name: string;
  readonly blockedAsExpected: boolean;
  readonly pgCode: string | null;
  readonly message: string;
}

function readRuntimeDatabaseUrl(): string {
  if (!existsSync(RUNTIME_ENV_FILE)) {
    throw new Error(`${RUNTIME_ENV_FILE} not found.`);
  }
  const content = readFileSync(RUNTIME_ENV_FILE, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    if (key === "DATABASE_URL") {
      let val = line.slice(eqIndex + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      return val;
    }
  }
  throw new Error(`DATABASE_URL not found in ${RUNTIME_ENV_FILE}.`);
}

async function runNegativeTest(
  client: Client,
  name: string,
  sqlText: string,
): Promise<NegativeTestResult> {
  await client.query("BEGIN");
  try {
    await client.query(sqlText);
    await client.query("ROLLBACK");
    return {
      name,
      blockedAsExpected: false,
      pgCode: null,
      message: "UNEXPECTED SUCCESS: statement was permitted.",
    };
  } catch (error: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    const pgErr = error as { code?: string; message?: string };
    return {
      name,
      blockedAsExpected: true,
      pgCode: pgErr.code ?? null,
      message: (pgErr.message ?? "Permission denied").replace(
        /postgres(?:ql)?:\/\/[^\s"'`]+/gi,
        "[REDACTED]",
      ),
    };
  }
}

async function main(): Promise<void> {
  const rawUrl = readRuntimeDatabaseUrl();
  const parsed = new URL(rawUrl);
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error("ABORT: DATABASE_URL points to the production endpoint.");
  }
  parsed.searchParams.set("sslmode", "verify-full");

  const client = new Client({
    connectionString: parsed.toString(),
    connectionTimeoutMillis: 15_000,
    query_timeout: 15_000,
  });

  try {
    await client.connect();

    const stream = (
      client as unknown as { connection?: { stream?: Partial<TLSSocket> } }
    ).connection?.stream;
    const tlsInfo = {
      encrypted: Boolean(stream?.encrypted),
      authorized: Boolean(stream?.authorized),
      protocol:
        typeof stream?.getProtocol === "function" ? stream.getProtocol() : null,
    };

    const identityRes = await client.query<{
      ok: number;
      current_user_name: string;
      session_user_name: string;
      database_name: string;
    }>(
      "SELECT 1 AS ok, current_user AS current_user_name, session_user AS session_user_name, current_database() AS database_name",
    );

    const roleAttrsRes = await client.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolcanlogin: boolean;
      rolreplication: boolean;
      rolinherit: boolean;
    }>(
      `SELECT rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole,
              rolcanlogin, rolreplication, rolinherit
         FROM pg_roles
        WHERE rolname = current_user`,
    );

    const membershipsRes = await client.query<{ granted_role: string }>(
      `SELECT r.rolname AS granted_role
         FROM pg_auth_members m
         JOIN pg_roles r ON r.oid = m.roleid
         JOIN pg_roles u ON u.oid = m.member
        WHERE u.rolname = current_user
        ORDER BY r.rolname`,
    );

    const ownedTablesRes = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user`,
    );

    const tableOwnerRes = await client.query<{ tableowner: string }>(
      `SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public' LIMIT 1`,
    );
    const ownerRoleName = tableOwnerRes.rows[0]?.tableowner ?? "neondb_owner";

    // Effective privilege matrix across all 12 tables
    const privilegeMatrix = [];
    for (const tableName of ALL_APP_TABLES) {
      const fq = `public.${tableName}`;
      const pRes = await client.query<{
        can_select: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
        can_truncate: boolean;
      }>(
        `SELECT has_table_privilege(current_user, $1, 'SELECT') AS can_select,
                has_table_privilege(current_user, $1, 'INSERT') AS can_insert,
                has_table_privilege(current_user, $1, 'UPDATE') AS can_update,
                has_table_privilege(current_user, $1, 'DELETE') AS can_delete,
                has_table_privilege(current_user, $1, 'TRUNCATE') AS can_truncate`,
        [fq],
      );
      privilegeMatrix.push({ table: tableName, ...pRes.rows[0] });
    }

    const schemaCreateRes = await client.query<{ can_create_public: boolean }>(
      `SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public`,
    );

    // Safe rollback-protected negative privilege tests
    const negativeTests: NegativeTestResult[] = [
      await runNegativeTest(
        client,
        "Cannot create table in public schema",
        "CREATE TABLE public._qa_denied_table (id integer)",
      ),
      await runNegativeTest(
        client,
        "Cannot read unrestricted global users table",
        "SELECT id FROM public.users LIMIT 1",
      ),
      await runNegativeTest(
        client,
        "Cannot update audit_logs",
        "UPDATE public.audit_logs SET action = 'tampered' WHERE false",
      ),
      await runNegativeTest(
        client,
        "Cannot delete from audit_logs",
        "DELETE FROM public.audit_logs WHERE false",
      ),
      await runNegativeTest(
        client,
        "Cannot disable RLS on settlement_batches",
        "ALTER TABLE public.settlement_batches DISABLE ROW LEVEL SECURITY",
      ),
      await runNegativeTest(
        client,
        `Cannot assume owner role (${ownerRoleName})`,
        `SET ROLE "${ownerRoleName.replace(/"/g, '""')}"`,
      ),
      await runNegativeTest(
        client,
        "Cannot mutate financial orders table (INSERT denied)",
        "INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha) VALUES (gen_random_uuid(), 'DENY-1', '2026-11-28', 1000)",
      ),
      await runNegativeTest(
        client,
        "Cannot directly insert into import_source_rows (INSERT denied)",
        "INSERT INTO public.import_source_rows (organization_id, import_record_id, courier_id, matched_shipment_id, imported_by_user_id, adapter_id, adapter_version, source_row_number, statement_ref, consignment_ref, reported_status, status_date, settlement_date, courier_reported_gross_cod_poisha, courier_reported_delivery_fee_poisha, courier_reported_return_fee_poisha, courier_reported_net_settlement_poisha, business_event_key, normalized_payload_hash) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'SYNTHETIC_TEST_V1', '1.0.0', 2, 'S1', 'C1', 'DELIVERED', '2026-11-28', '2026-11-29', 1000, 60, 0, 940, repeat('a', 64), repeat('b', 64))",
      ),
      await runNegativeTest(
        client,
        "Cannot directly insert into reconciliation_runs (INSERT denied)",
        "INSERT INTO public.reconciliation_runs (organization_id, import_record_id, courier_id, created_by_user_id, run_number, adapter_id, adapter_version, rule_provider_id, rule_version, courier_row_version, input_fingerprint, total_source_rows, unique_business_event_rows, duplicate_skipped_count, matched_amount_count, positive_variance_count, negative_variance_count, expected_unavailable_count, reported_unavailable_count, review_required_count, missing_input_count, reconciled_rows_count, discrepancy_case_count, is_complete, partial_included_rows_count, partial_excluded_rows_count, idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 'SYNTHETIC_TEST_V1', '1.0.0', 'SYNTHETIC_FEE_RULES_V1', '1.0.0', 1, repeat('a', 64), 1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, false, 1, 0, 'idemp-test-1', gen_random_uuid(), repeat('b', 64), '{}'::jsonb)",
      ),
      await runNegativeTest(
        client,
        "Cannot directly update discrepancy_cases (UPDATE denied)",
        "UPDATE public.discrepancy_cases SET review_status = 'REVIEWED' WHERE false",
      ),
      await runNegativeTest(
        client,
        "Cannot directly insert into discrepancy_review_events (INSERT denied)",
        "INSERT INTO public.discrepancy_review_events (organization_id, discrepancy_case_id, reconciliation_run_id, actor_user_id, event_type, to_status, to_reason_category, case_row_version) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'NOTE_ADDED', 'OPEN', 'UNEXPLAINED_VARIANCE', 1)",
      ),
      await runNegativeTest(
        client,
        "Cannot mutate organization_memberships (INSERT denied)",
        "INSERT INTO public.organization_memberships (organization_id, user_id, role) VALUES (gen_random_uuid(), gen_random_uuid(), 'OWNER')",
      ),
      await runNegativeTest(
        client,
        "Cannot truncate financial tables",
        "TRUNCATE TABLE public.orders",
      ),
      await runNegativeTest(
        client,
        "Cannot inspect drizzle migration metadata schema",
        "SELECT id FROM drizzle.__drizzle_migrations LIMIT 1",
      ),
    ];

    const idRow = identityRes.rows[0];
    const attrs = roleAttrsRes.rows[0];
    const allChecksPassed =
      idRow?.ok === 1 &&
      idRow?.current_user_name === EXPECTED_ROLE &&
      idRow?.session_user_name === EXPECTED_ROLE &&
      tlsInfo.encrypted &&
      tlsInfo.authorized &&
      attrs?.rolsuper === false &&
      attrs?.rolbypassrls === false &&
      attrs?.rolcreatedb === false &&
      attrs?.rolcreaterole === false &&
      attrs?.rolreplication === false &&
      attrs?.rolinherit === false &&
      membershipsRes.rows.length === 0 &&
      ownedTablesRes.rows.length === 0 &&
      schemaCreateRes.rows[0]?.can_create_public === false &&
      negativeTests.every((t) => t.blockedAsExpected);

    console.log(
      JSON.stringify(
        {
          allChecksPassed,
          endpointHost: parsed.hostname,
          identity: idRow,
          tls: tlsInfo,
          roleAttributes: attrs,
          roleMemberships: membershipsRes.rows.map((r) => r.granted_role),
          ownedPublicTables: ownedTablesRes.rows.map((r) => r.tablename),
          canCreateInPublicSchema: schemaCreateRes.rows[0]?.can_create_public,
          privilegeMatrix,
          negativeTests,
        },
        null,
        2,
      ),
    );

    if (!allChecksPassed) {
      process.exitCode = 1;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

await main();
