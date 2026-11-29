import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const TARGET_AUTH_ROLE = "clearcod_auth";
const DEFAULT_LOOPBACK_AUTH_URL = "http://127.0.0.1:3001";

function parseEnvFile(filePath: string): {
  readonly map: Map<string, string>;
  readonly rawLines: string[];
} {
  const map = new Map<string, string>();
  const rawLines: string[] = [];
  if (!existsSync(filePath)) {
    return { map, rawLines };
  }
  const content = readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      rawLines.push(rawLine);
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    let val = trimmed.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    map.set(key, val);
    rawLines.push(rawLine);
  }
  return { map, rawLines };
}

function assertSafeDevUrl(rawUrl: string, label: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(`${label} must use postgresql:// or postgres:// protocol.`);
  }
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(`ABORT: ${label} targets the forbidden production endpoint.`);
  }
  if (!parsed.hostname.startsWith(REQUIRED_DEV_PREFIX)) {
    throw new Error(
      `ABORT: ${label} does not target the approved ${REQUIRED_DEV_PREFIX} development endpoint.`,
    );
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error(`ABORT: ${label} must target database clearcod.`);
  }
  return parsed;
}

async function main(): Promise<void> {
  if (!existsSync(RUNTIME_ENV_FILE) || !existsSync(MIGRATION_ENV_FILE)) {
    throw new Error(
      `ABORT: Both ${RUNTIME_ENV_FILE} and ${MIGRATION_ENV_FILE} must exist.`,
    );
  }

  const runtimeParsed = parseEnvFile(RUNTIME_ENV_FILE);
  const migrationParsed = parseEnvFile(MIGRATION_ENV_FILE);

  const rawPooled = runtimeParsed.map.get("DATABASE_URL") ?? "";
  const rawDirect = migrationParsed.map.get("DATABASE_URL_UNPOOLED") ?? "";
  if (!rawPooled || !rawDirect) {
    throw new Error(
      "ABORT: DATABASE_URL (.env.local) and DATABASE_URL_UNPOOLED (.env.migration.local) must be configured.",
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
      throw new Error("ABORT: Owner TLS verification failed.");
    }

    // Verify `auth` schema and all 5 Better Auth tables exist before granting privileges
    const authTablesRes = await ownerClient.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'auth' AND table_type = 'BASE TABLE'
        ORDER BY table_name`,
    );
    const foundTables = authTablesRes.rows.map((r) => r.table_name);
    for (const required of [
      "account",
      "rate_limit",
      "session",
      "user",
      "verification",
    ]) {
      if (!foundTables.includes(required)) {
        throw new Error(
          `ABORT: auth.${required} table not found. Apply migration 0002 first.`,
        );
      }
    }

    const existingRoleRes = await ownerClient.query<{ rolname: string }>(
      "SELECT rolname FROM pg_roles WHERE rolname = $1",
      [TARGET_AUTH_ROLE],
    );
    if (existingRoleRes.rows.length > 0) {
      console.error(
        JSON.stringify(
          {
            status: "STOPPED_ROLE_ALREADY_EXISTS",
            role: TARGET_AUTH_ROLE,
            message:
              "clearcod_auth already exists; refusing to silently reset credentials.",
          },
          null,
          2,
        ),
      );
      process.exitCode = 1;
      return;
    }

    const authDbPassword = randomBytes(32).toString("base64url");
    const betterAuthSecret =
      runtimeParsed.map.get("BETTER_AUTH_SECRET") ||
      randomBytes(32).toString("base64url");
    const betterAuthUrl =
      runtimeParsed.map.get("BETTER_AUTH_URL") || DEFAULT_LOOPBACK_AUTH_URL;

    if (!/^[A-Za-z0-9_-]{43}$/.test(authDbPassword)) {
      throw new Error("Unexpected auth DB password format.");
    }

    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        `CREATE ROLE ${TARGET_AUTH_ROLE} WITH LOGIN PASSWORD '${authDbPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
      );

      // Lock down `auth` schema from PUBLIC and `clearcod_app`
      await ownerClient.query("REVOKE ALL ON SCHEMA auth FROM PUBLIC");
      await ownerClient.query("REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM PUBLIC");
      await ownerClient.query("REVOKE ALL ON SCHEMA auth FROM clearcod_app");
      await ownerClient.query(
        "REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM clearcod_app",
      );

      // Explicitly ensure ZERO access for clearcod_auth on `public` and `drizzle` schemas
      await ownerClient.query(
        `REVOKE ALL ON SCHEMA public FROM ${TARGET_AUTH_ROLE}`,
      );
      await ownerClient.query(
        `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${TARGET_AUTH_ROLE}`,
      );
      await ownerClient.query(
        `REVOKE ALL ON SCHEMA drizzle FROM ${TARGET_AUTH_ROLE}`,
      );
      await ownerClient.query(
        `REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM ${TARGET_AUTH_ROLE}`,
      );

      // Grant ONLY required auth schema & table privileges to clearcod_auth
      await ownerClient.query(
        `GRANT CONNECT ON DATABASE clearcod TO ${TARGET_AUTH_ROLE}`,
      );
      await ownerClient.query(
        `GRANT USAGE ON SCHEMA auth TO ${TARGET_AUTH_ROLE}`,
      );
      await ownerClient.query(`
        GRANT SELECT, INSERT, UPDATE, DELETE ON
          auth."user",
          auth."session",
          auth."account",
          auth."verification",
          auth."rate_limit"
        TO ${TARGET_AUTH_ROLE}
      `);

      await ownerClient.query(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA auth REVOKE ALL ON TABLES FROM PUBLIC",
      );

      await ownerClient.query("COMMIT");
    } catch (txErr: unknown) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw txErr;
    }

    // Write AUTH_DATABASE_URL, BETTER_AUTH_SECRET, and BETTER_AUTH_URL into Git-ignored .env.local
    const authPooledUrl = new URL(pooledUrl.toString());
    authPooledUrl.username = TARGET_AUTH_ROLE;
    authPooledUrl.password = authDbPassword;
    authPooledUrl.searchParams.set("sslmode", "verify-full");

    const managedKeys = new Set([
      "DATABASE_URL",
      "AUTH_DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "BETTER_AUTH_URL",
      "DATABASE_URL_UNPOOLED",
    ]);
    const preservedOtherLines = runtimeParsed.rawLines.filter((line) => {
      const idx = line.indexOf("=");
      if (idx <= 0) return true;
      return !managedKeys.has(line.slice(0, idx).trim());
    });

    const nextRuntimeLines = [
      ...preservedOtherLines,
      `DATABASE_URL=${pooledUrl.toString()}`,
      `AUTH_DATABASE_URL=${authPooledUrl.toString()}`,
      `BETTER_AUTH_SECRET=${betterAuthSecret}`,
      `BETTER_AUTH_URL=${betterAuthUrl}`,
    ];

    writeFileSync(RUNTIME_ENV_FILE, `${nextRuntimeLines.join("\n")}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });

    console.log(
      JSON.stringify(
        {
          status: "PROVISIONED",
          role: TARGET_AUTH_ROLE,
          endpointHost: directUrl.hostname,
          database: "clearcod",
          authTablesVerified: foundTables,
          betterAuthUrl,
          runtimeEnvFile: RUNTIME_ENV_FILE,
          tlsEnforced: "verify-full",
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
