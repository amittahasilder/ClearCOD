import { existsSync } from "node:fs";
import { Client } from "pg";

const ENV_FILE_PATH = ".env.migration.local";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const EXPECTED_TABLES = [
  "users",
  "organizations",
  "organization_memberships",
  "organization_invitations",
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

async function main(): Promise<void> {
  if (!existsSync(ENV_FILE_PATH)) {
    throw new Error(`${ENV_FILE_PATH} not found.`);
  }
  process.loadEnvFile(ENV_FILE_PATH);

  const rawDirect = (process.env.DATABASE_URL_UNPOOLED ?? "").trim();
  if (!rawDirect) {
    throw new Error("DATABASE_URL_UNPOOLED is missing.");
  }

  const parsed = new URL(rawDirect);
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(
      "ABORT: DATABASE_URL_UNPOOLED points to the production endpoint.",
    );
  }
  parsed.searchParams.set("sslmode", "verify-full");

  const client = new Client({
    connectionString: parsed.toString(),
    connectionTimeoutMillis: 15_000,
    query_timeout: 15_000,
  });

  try {
    await client.connect();

    const dbInfo = await client.query<{
      database_name: string;
      server_version: string;
      current_user_name: string;
    }>(
      "SELECT current_database() AS database_name, current_setting('server_version') AS server_version, current_user AS current_user_name",
    );

    const tablesRes = await client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        ORDER BY table_name`,
    );

    const pkRes = await client.query<{ table_name: string; constraint_name: string }>(
      `SELECT table_name, constraint_name
         FROM information_schema.table_constraints
        WHERE table_schema = 'public' AND constraint_type = 'PRIMARY KEY'
        ORDER BY table_name`,
    );

    const fkRes = await client.query<{
      table_name: string;
      constraint_name: string;
      definition: string;
    }>(
      `SELECT c.relname AS table_name,
              con.conname AS constraint_name,
              pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND con.contype = 'f'
        ORDER BY c.relname, con.conname`,
    );

    const uniqueRes = await client.query<{
      table_name: string;
      constraint_name: string;
      definition: string;
    }>(
      `SELECT c.relname AS table_name,
              con.conname AS constraint_name,
              pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND con.contype = 'u'
        ORDER BY c.relname, con.conname`,
    );

    const checkRes = await client.query<{
      table_name: string;
      constraint_name: string;
    }>(
      `SELECT c.relname AS table_name, con.conname AS constraint_name
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND con.contype = 'c'
        ORDER BY c.relname, con.conname`,
    );

    const bigintRes = await client.query<{
      table_name: string;
      column_name: string;
      is_nullable: string;
    }>(
      `SELECT table_name, column_name, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type = 'bigint'
        ORDER BY table_name, column_name`,
    );

    const indexRes = await client.query<{
      tablename: string;
      indexname: string;
    }>(
      `SELECT tablename, indexname
         FROM pg_indexes
        WHERE schemaname = 'public'
        ORDER BY tablename, indexname`,
    );

    const rlsTablesRes = await client.query<{
      table_name: string;
      rls_enabled: boolean;
      rls_forced: boolean;
    }>(
      `SELECT c.relname AS table_name,
              c.relrowsecurity AS rls_enabled,
              c.relforcerowsecurity AS rls_forced
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY c.relname`,
    );

    const policiesRes = await client.query<{
      tablename: string;
      policyname: string;
      cmd: string;
    }>(
      `SELECT tablename, policyname, cmd
         FROM pg_policies
        WHERE schemaname = 'public'
        ORDER BY tablename, policyname`,
    );

    const triggersRes = await client.query<{
      table_name: string;
      trigger_name: string;
      event_manipulation: string;
      action_timing: string;
    }>(
      `SELECT event_object_table AS table_name,
              trigger_name,
              string_agg(event_manipulation, ',' ORDER BY event_manipulation) AS event_manipulation,
              action_timing
         FROM information_schema.triggers
        WHERE trigger_schema = 'public'
        GROUP BY event_object_table, trigger_name, action_timing
        ORDER BY event_object_table, trigger_name`,
    );

    const migTableExistsRes = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM information_schema.tables
          WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations'
       ) AS exists`,
    );

    let migrationHistory: Array<{
      id: number;
      hash: string;
      created_at: string;
    }> = [];
    if (migTableExistsRes.rows[0]?.exists) {
      const histRes = await client.query<{
        id: number;
        hash: string;
        created_at: string;
      }>(
        "SELECT id, hash, created_at::text AS created_at FROM drizzle.__drizzle_migrations ORDER BY id",
      );
      migrationHistory = histRes.rows;
    }

    const actualTables = tablesRes.rows.map((r) => r.table_name);
    const missingTables = EXPECTED_TABLES.filter(
      (t) => !actualTables.includes(t),
    );
    const unexpectedTables = actualTables.filter(
      (t) => !(EXPECTED_TABLES as readonly string[]).includes(t),
    );

    const compositeTenantFks = fkRes.rows.filter((fk) =>
      fk.definition.includes("FOREIGN KEY (organization_id,"),
    );
    const cascadeFks = fkRes.rows.filter((fk) =>
      /ON DELETE CASCADE/i.test(fk.definition),
    );

    console.log(
      JSON.stringify(
        {
          endpointHost: parsed.hostname,
          database: dbInfo.rows[0]?.database_name,
          serverVersion: dbInfo.rows[0]?.server_version,
          actualTableCount: actualTables.length,
          actualTables,
          missingTables,
          unexpectedTables,
          primaryKeyCount: pkRes.rows.length,
          foreignKeyCount: fkRes.rows.length,
          compositeTenantFkCount: compositeTenantFks.length,
          cascadeDeleteFkCount: cascadeFks.length,
          uniqueConstraintCount: uniqueRes.rows.length,
          checkConstraintCount: checkRes.rows.length,
          bigintColumnCount: bigintRes.rows.length,
          bigintColumns: bigintRes.rows,
          indexCount: indexRes.rows.length,
          rlsStatus: rlsTablesRes.rows,
          rlsPolicyCount: policiesRes.rows.length,
          rlsPolicies: policiesRes.rows,
          triggerCount: triggersRes.rows.length,
          triggers: triggersRes.rows,
          migrationHistoryCount: migrationHistory.length,
          migrationHistory,
        },
        null,
        2,
      ),
    );
  } finally {
    await client.end().catch(() => {});
  }
}

await main();
