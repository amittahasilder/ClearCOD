import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const TARGET_ROLE = "clearcod_app";

function parseEnvLines(content: string): {
  readonly map: Map<string, string>;
  readonly preservedOtherLines: string[];
} {
  const map = new Map<string, string>();
  const preservedOtherLines: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      preservedOtherLines.push(rawLine);
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    map.set(key, value);
    if (key !== "DATABASE_URL" && key !== "DATABASE_URL_UNPOOLED") {
      preservedOtherLines.push(rawLine);
    }
  }

  return { map, preservedOtherLines };
}

function assertSafeDevUrl(rawUrl: string, label: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(`${label} must use postgresql:// or postgres:// protocol.`);
  }
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(`ABORT: ${label} targets the production endpoint.`);
  }
  if (!parsed.hostname.startsWith(REQUIRED_DEV_PREFIX)) {
    throw new Error(
      `ABORT: ${label} does not target the verified ${REQUIRED_DEV_PREFIX} development endpoint.`,
    );
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error(`ABORT: ${label} does not target the clearcod database.`);
  }
  return parsed;
}

async function main(): Promise<void> {
  if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) {
    throw new Error(
      "ABORT: Inherited DATABASE_URL or DATABASE_URL_UNPOOLED environment variables detected.",
    );
  }

  if (!existsSync(RUNTIME_ENV_FILE)) {
    throw new Error(`ABORT: ${RUNTIME_ENV_FILE} does not exist.`);
  }

  const runtimeParsed = parseEnvLines(readFileSync(RUNTIME_ENV_FILE, "utf8"));
  const migrationParsed = existsSync(MIGRATION_ENV_FILE)
    ? parseEnvLines(readFileSync(MIGRATION_ENV_FILE, "utf8"))
    : { map: new Map<string, string>(), preservedOtherLines: [] };

  const rawPooled = runtimeParsed.map.get("DATABASE_URL") ?? "";
  const rawDirect =
    migrationParsed.map.get("DATABASE_URL_UNPOOLED") ||
    runtimeParsed.map.get("DATABASE_URL_UNPOOLED") ||
    "";

  if (!rawPooled || !rawDirect) {
    throw new Error(
      "ABORT: Both DATABASE_URL and DATABASE_URL_UNPOOLED must be configured before provisioning.",
    );
  }

  const pooledUrl = assertSafeDevUrl(rawPooled, "DATABASE_URL");
  const directUrl = assertSafeDevUrl(rawDirect, "DATABASE_URL_UNPOOLED");

  if (!pooledUrl.hostname.includes("-pooler.")) {
    throw new Error("ABORT: DATABASE_URL must target the pooled (-pooler) host.");
  }
  if (directUrl.hostname.includes("-pooler.")) {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED must target the direct host.");
  }
  if (pooledUrl.hostname.replace("-pooler.", ".") !== directUrl.hostname) {
    throw new Error("ABORT: Pooled and direct URLs target different endpoints.");
  }

  const strictOwnerDirectUrl = new URL(directUrl.toString());
  strictOwnerDirectUrl.searchParams.set("sslmode", "verify-full");

  const ownerClient = new Client({
    connectionString: strictOwnerDirectUrl.toString(),
    connectionTimeoutMillis: 15_000,
    query_timeout: 15_000,
  });

  try {
    await ownerClient.connect();

    const stream = (
      ownerClient as unknown as { connection?: { stream?: Partial<TLSSocket> } }
    ).connection?.stream;
    if (!stream?.encrypted || !stream?.authorized) {
      throw new Error("ABORT: Owner TLS certificate/hostname verification failed.");
    }

    // 1. Inspect whether clearcod_app already exists BEFORE taking any action
    const existingRoleRes = await ownerClient.query<{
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
        WHERE rolname = $1`,
      [TARGET_ROLE],
    );

    if (existingRoleRes.rows.length > 0) {
      console.error(
        JSON.stringify(
          {
            status: "STOPPED_ROLE_ALREADY_EXISTS",
            message:
              "clearcod_app already exists; refusing to silently reset credentials or alter an existing role.",
            existingRole: existingRoleRes.rows[0],
          },
          null,
          2,
        ),
      );
      process.exitCode = 1;
      return;
    }

    // 2. Generate 256-bit cryptographically strong URL-safe password in memory (never logged)
    const generatedPassword = randomBytes(32).toString("base64url");
    if (!/^[A-Za-z0-9_-]{43}$/.test(generatedPassword)) {
      throw new Error("Unexpected password entropy format.");
    }

    // 3. Create restricted role + minimum grants atomically
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        `CREATE ROLE ${TARGET_ROLE} WITH LOGIN PASSWORD '${generatedPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
      );

      // Tighten PUBLIC grants
      await ownerClient.query("REVOKE ALL ON DATABASE clearcod FROM PUBLIC");
      await ownerClient.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
      await ownerClient.query("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC");
      await ownerClient.query(
        "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC",
      );
      await ownerClient.query("REVOKE ALL ON SCHEMA drizzle FROM PUBLIC");
      await ownerClient.query("REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM PUBLIC");

      // Minimal connection, schema usage, and fail-closed tenant helper execute
      await ownerClient.query(`GRANT CONNECT ON DATABASE clearcod TO ${TARGET_ROLE}`);
      await ownerClient.query(`GRANT USAGE ON SCHEMA public TO ${TARGET_ROLE}`);
      await ownerClient.query(
        `GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO ${TARGET_ROLE}`,
      );

      // Explicitly ensure zero access to global users table and drizzle migration schema
      await ownerClient.query(`REVOKE ALL ON TABLE public.users FROM ${TARGET_ROLE}`);
      await ownerClient.query(`REVOKE ALL ON SCHEMA drizzle FROM ${TARGET_ROLE}`);
      await ownerClient.query(
        `REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM ${TARGET_ROLE}`,
      );

      // Step 05B.4A minimum permissions: tenant-scoped SELECT ONLY on the 11 FORCE-RLS tables
      await ownerClient.query(`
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
        TO ${TARGET_ROLE}
      `);

      await ownerClient.query(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC",
      );
      await ownerClient.query(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC",
      );

      await ownerClient.query("COMMIT");
    } catch (txError: unknown) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw txError;
    }

    // 4. Separate credentials cleanly into Git-ignored env files without printing secrets
    const restrictedPooledUrl = new URL(pooledUrl.toString());
    restrictedPooledUrl.username = TARGET_ROLE;
    restrictedPooledUrl.password = generatedPassword;
    restrictedPooledUrl.searchParams.set("sslmode", "verify-full");

    const migrationLines = [
      ...migrationParsed.preservedOtherLines,
      `DATABASE_URL_UNPOOLED=${strictOwnerDirectUrl.toString()}`,
    ];
    writeFileSync(
      MIGRATION_ENV_FILE,
      `${migrationLines.join("\n")}\n`,
      { encoding: "utf8", mode: 0o600 },
    );

    const runtimeLines = [
      ...runtimeParsed.preservedOtherLines,
      `DATABASE_URL=${restrictedPooledUrl.toString()}`,
    ];
    writeFileSync(
      RUNTIME_ENV_FILE,
      `${runtimeLines.join("\n")}\n`,
      { encoding: "utf8", mode: 0o600 },
    );

    console.log(
      JSON.stringify(
        {
          status: "PROVISIONED",
          role: TARGET_ROLE,
          endpointHost: directUrl.hostname,
          database: "clearcod",
          runtimeEnvFile: RUNTIME_ENV_FILE,
          migrationEnvFile: MIGRATION_ENV_FILE,
          tlsEnforced: "verify-full",
          preservedRuntimeNonDbLines: runtimeParsed.preservedOtherLines.length,
        },
        null,
        2,
      ),
    );
  } finally {
    await ownerClient.end().catch(() => {});
  }
}

await main();
