import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Client } from "pg";

/**
 * Automated Isolated Neon Sandbox Provisioner (clearcod-online-sandbox).
 *
 * Reads `SANDBOX_OWNER_DATABASE_URL` from Git-ignored `.env.sandbox.local`.
 * Hard-blocks development (`ep-young-thunder-bi5ywtn5`) and production
 * (`ep-billowing-glade`) endpoints, enforces `sslmode=verify-full` and
 * database `clearcod`, applies all 29 forward-only migrations (0000-0028),
 * provisions least-privilege `clearcod_app` & `clearcod_auth` roles with
 * freshly generated passwords, and writes the sanitized sandbox URLs back to
 * `.env.sandbox.local` without printing any credentials to stdout.
 */

const SANDBOX_ENV_FILE = ".env.sandbox.local";
const FORBIDDEN_HOSTS = ["ep-young-thunder-bi5ywtn5", "ep-billowing-glade"];

function parseEnv(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(filePath)) return out;
  for (const raw of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function generateStrongPassword(): string {
  return randomBytes(24).toString("base64url");
}

function buildPooledUrl(
  ownerUrl: URL,
  username: string,
  password: string,
): { url: string; pooledHost: string } {
  const copy = new URL(ownerUrl.toString());
  const parts = copy.hostname.split(".");
  if (parts[0] && !parts[0].endsWith("-pooler")) {
    parts[0] = `${parts[0]}-pooler`;
  }
  copy.hostname = parts.join(".");
  copy.username = username;
  copy.password = password;
  copy.searchParams.set("sslmode", "verify-full");
  return { url: copy.toString(), pooledHost: copy.hostname };
}

async function main() {
  if (!existsSync(SANDBOX_ENV_FILE)) {
    throw new Error(
      `Missing ${SANDBOX_ENV_FILE}. Add SANDBOX_OWNER_DATABASE_URL=<unpooled-neon-owner-url-for-clearcod-online-sandbox> first.`,
    );
  }

  const env = parseEnv(SANDBOX_ENV_FILE);
  const rawOwnerUrl = (env.SANDBOX_OWNER_DATABASE_URL ?? "").trim();
  if (!rawOwnerUrl) {
    throw new Error(`SANDBOX_OWNER_DATABASE_URL is empty in ${SANDBOX_ENV_FILE}.`);
  }

  const parsed = new URL(rawOwnerUrl);
  const host = parsed.hostname.toLowerCase();
  for (const forbidden of FORBIDDEN_HOSTS) {
    if (host.includes(forbidden)) {
      throw new Error(`HARD BLOCKED: Host matches forbidden prefix "${forbidden}".`);
    }
  }
  if (parsed.pathname.replace(/^\/+/, "") !== "clearcod") {
    throw new Error(`Expected database "clearcod", got "${parsed.pathname}".`);
  }
  if ((parsed.searchParams.get("sslmode") ?? "").toLowerCase() !== "verify-full") {
    throw new Error("SANDBOX_OWNER_DATABASE_URL must use sslmode=verify-full.");
  }

  // 1. Verify connectivity and apply all 29 Drizzle SQL migrations
  const ownerClient = new Client({ connectionString: rawOwnerUrl });
  await ownerClient.connect();
  const idRes = await ownerClient.query<{ db: string; usr: string }>(
    `SELECT current_database() AS db, current_user AS usr`,
  );
  if (idRes.rows[0]?.db !== "clearcod") {
    await ownerClient.end();
    throw new Error("Connected database identity mismatch.");
  }

  // Provision fresh least-privilege roles with freshly rotated passwords
  const appPassword = generateStrongPassword();
  const authPassword = generateStrongPassword();

  await ownerClient.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_app') THEN
        CREATE ROLE clearcod_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clearcod_auth') THEN
        CREATE ROLE clearcod_auth LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
      END IF;
    END $$;
  `);
  await ownerClient.query(
    `ALTER ROLE clearcod_app WITH PASSWORD '${appPassword.replace(/'/g, "''")}'`,
  );
  await ownerClient.query(
    `ALTER ROLE clearcod_auth WITH PASSWORD '${authPassword.replace(/'/g, "''")}'`,
  );
  await ownerClient.end();

  // Run Drizzle forward-only migrations (0000 - 0028) against the isolated sandbox DB
  execFileSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["drizzle-kit", "migrate"],
    {
      env: { ...process.env, DATABASE_URL_UNPOOLED: rawOwnerUrl },
      stdio: "inherit",
      shell: process.platform === "win32",
    },
  );

  // Build pooled least-privilege URLs & verify both connect over TLS verify-full
  const appConn = buildPooledUrl(parsed, "clearcod_app", appPassword);
  const authConn = buildPooledUrl(parsed, "clearcod_auth", authPassword);

  for (const [label, connStr] of [
    ["clearcod_app", appConn.url],
    ["clearcod_auth", authConn.url],
  ] as const) {
    const c = new Client({ connectionString: connStr });
    await c.connect();
    await c.query("SELECT 1");
    await c.end();
    console.log(`Verified ${label} pooled TLS verify-full connection.`);
  }

  const hostPrefix = appConn.pooledHost.split("-pooler")[0] ?? appConn.pooledHost;
  const outputEnv = [
    `# Generated isolated sandbox credentials (Git-ignored; NEVER commit)`,
    `SANDBOX_OWNER_DATABASE_URL=${rawOwnerUrl}`,
    `DATABASE_URL=${appConn.url}`,
    `AUTH_DATABASE_URL=${authConn.url}`,
    `CLEARCOD_SANDBOX_EXACT_POOLED_HOST=${appConn.pooledHost}`,
    `CLEARCOD_SANDBOX_DB_HOST_PREFIX=${hostPrefix}`,
    ``,
  ].join("\n");
  writeFileSync(SANDBOX_ENV_FILE, outputEnv, "utf8");

  console.log(
    JSON.stringify(
      {
        ok: true,
        database: "clearcod",
        exactPooledHost: appConn.pooledHost,
        hostPrefix,
        rolesProvisioned: ["clearcod_app", "clearcod_auth"],
        migrationsApplied: "0000-0028",
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error("SANDBOX PROVISIONING FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
