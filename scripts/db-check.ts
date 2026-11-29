import { existsSync, readFileSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

interface ParsedConnectionMetadata {
  readonly envVarName: "DATABASE_URL" | "DATABASE_URL_UNPOOLED";
  readonly sourceFile: string;
  readonly kind: "pooled" | "direct";
  readonly sanitizedHostRegion: string;
  readonly baseEndpointKey: string;
  readonly databaseName: string;
  readonly configuredSslMode: string;
  readonly verifiedConnectionString: string;
  readonly isPoolerHost: boolean;
  readonly expectedRoleName?: string;
}

interface ConnectionCheckResult {
  readonly kind: "pooled" | "direct";
  readonly envVarName: string;
  readonly sourceFile: string;
  readonly passed: boolean;
  readonly selectOneOk: boolean;
  readonly databaseName: string | null;
  readonly expectedDatabaseName: string;
  readonly currentUserName: string | null;
  readonly serverVersion: string | null;
  readonly tlsEncrypted: boolean;
  readonly tlsAuthorized: boolean;
  readonly tlsProtocol: string | null;
  readonly tlsPeerCn: string | null;
  readonly errorSummary: string | null;
}

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const DISALLOWED_SSL_MODES = new Set(["disable", "allow", "prefer"]);

function sanitizeErrorText(rawMessage: string): string {
  return rawMessage
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[REDACTED_DATABASE_URL]")
    .replace(/password=[^\s&;]+/gi, "password=[REDACTED]");
}

function readEnvFileMap(filePath: string): Map<string, string> {
  const entries = new Map<string, string>();
  const content = readFileSync(filePath, "utf8");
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
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    entries.set(key, value);
  }
  return entries;
}

function parseAndEnforceTlsUrl(
  rawValue: string,
  envVarName: "DATABASE_URL" | "DATABASE_URL_UNPOOLED",
  sourceFile: string,
  kind: "pooled" | "direct",
  expectedRoleName?: string,
): ParsedConnectionMetadata {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    throw new Error(`${envVarName} is missing or empty in ${sourceFile}.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${envVarName} in ${sourceFile} is not a valid PostgreSQL URL.`);
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(
      `${envVarName} must use the postgresql:// or postgres:// protocol.`,
    );
  }

  const databaseName = parsed.pathname.replace(/^\//, "").trim();
  if (!parsed.hostname || databaseName.length === 0) {
    throw new Error(
      `${envVarName} must specify both a hostname and a target database name.`,
    );
  }

  const configuredSslMode = (
    parsed.searchParams.get("sslmode") ?? ""
  ).toLowerCase();
  if (DISALLOWED_SSL_MODES.has(configuredSslMode)) {
    throw new Error(
      `${envVarName} specifies insecure sslmode="${configuredSslMode}". TLS verification is mandatory.`,
    );
  }

  const strictUrl = new URL(parsed.toString());
  strictUrl.searchParams.set("sslmode", "verify-full");

  const isPoolerHost = parsed.hostname.includes("-pooler.");
  const baseEndpointKey = parsed.hostname.replace("-pooler.", ".");
  const hostLabels = parsed.hostname.split(".");
  const sanitizedHostRegion = hostLabels.slice(-4).join(".");

  return {
    envVarName,
    sourceFile,
    kind,
    sanitizedHostRegion,
    baseEndpointKey,
    databaseName,
    configuredSslMode: configuredSslMode || "(none -> enforced verify-full)",
    verifiedConnectionString: strictUrl.toString(),
    isPoolerHost,
    expectedRoleName,
  };
}

function inspectTlsSocket(client: Client): {
  readonly encrypted: boolean;
  readonly authorized: boolean;
  readonly protocol: string | null;
  readonly peerCn: string | null;
} {
  const internalClient = client as unknown as {
    connection?: { stream?: Partial<TLSSocket> };
  };
  const stream = internalClient.connection?.stream;
  const encrypted = Boolean(stream?.encrypted);
  const authorized = Boolean(stream?.authorized);
  const protocol =
    typeof stream?.getProtocol === "function" ? stream.getProtocol() : null;
  const peerCert =
    typeof stream?.getPeerCertificate === "function"
      ? stream.getPeerCertificate()
      : null;
  const rawCn = peerCert?.subject?.CN;
  const peerCn = Array.isArray(rawCn)
    ? (rawCn[0] ?? null)
    : typeof rawCn === "string"
      ? rawCn
      : null;

  return { encrypted, authorized, protocol, peerCn };
}

async function verifyConnection(
  meta: ParsedConnectionMetadata,
): Promise<ConnectionCheckResult> {
  const client = new Client({
    connectionString: meta.verifiedConnectionString,
    connectionTimeoutMillis: 15_000,
    query_timeout: 15_000,
  });

  try {
    await client.connect();

    const tlsInfo = inspectTlsSocket(client);
    const result = await client.query<{
      ok: number;
      database_name: string;
      current_user_name: string;
      server_version: string;
    }>(
      "SELECT 1 AS ok, current_database() AS database_name, current_user AS current_user_name, current_setting('server_version') AS server_version",
    );

    const row = result.rows[0];
    const selectOneOk = row?.ok === 1;
    const databaseName = row?.database_name ?? null;
    const currentUserName = row?.current_user_name ?? null;
    const serverVersion = row?.server_version ?? null;
    const databaseMatches = databaseName === meta.databaseName;
    const roleMatches =
      !meta.expectedRoleName || currentUserName === meta.expectedRoleName;
    const tlsVerified = tlsInfo.encrypted && tlsInfo.authorized;

    const passed = selectOneOk && databaseMatches && roleMatches && tlsVerified;

    let errorSummary: string | null = null;
    if (!selectOneOk) {
      errorSummary = "SELECT 1 did not return expected value 1.";
    } else if (!databaseMatches) {
      errorSummary = `Connected database "${databaseName ?? "unknown"}" did not match expected "${meta.databaseName}".`;
    } else if (!roleMatches) {
      errorSummary = `Connected role "${currentUserName ?? "unknown"}" did not match expected restricted role "${meta.expectedRoleName}".`;
    } else if (!tlsVerified) {
      errorSummary =
        "TLS certificate and hostname verification did not succeed on the active socket.";
    }

    return {
      kind: meta.kind,
      envVarName: meta.envVarName,
      sourceFile: meta.sourceFile,
      passed,
      selectOneOk,
      databaseName,
      expectedDatabaseName: meta.databaseName,
      currentUserName,
      serverVersion,
      tlsEncrypted: tlsInfo.encrypted,
      tlsAuthorized: tlsInfo.authorized,
      tlsProtocol: tlsInfo.protocol,
      tlsPeerCn: tlsInfo.peerCn,
      errorSummary,
    };
  } catch (error: unknown) {
    const pgError = error as { code?: string; message?: string };
    const codePrefix = pgError?.code ? `[${pgError.code}] ` : "";
    const message = sanitizeErrorText(
      pgError?.message ?? "Unknown PostgreSQL connection failure.",
    );

    return {
      kind: meta.kind,
      envVarName: meta.envVarName,
      sourceFile: meta.sourceFile,
      passed: false,
      selectOneOk: false,
      databaseName: null,
      expectedDatabaseName: meta.databaseName,
      currentUserName: null,
      serverVersion: null,
      tlsEncrypted: false,
      tlsAuthorized: false,
      tlsProtocol: null,
      tlsPeerCn: null,
      errorSummary: `${codePrefix}${message}`,
    };
  } finally {
    await client.end().catch(() => {});
  }
}

async function main(): Promise<void> {
  if (!existsSync(RUNTIME_ENV_FILE)) {
    console.error(`[db:check] FAIL: ${RUNTIME_ENV_FILE} was not found.`);
    process.exitCode = 1;
    return;
  }

  if (!existsSync(MIGRATION_ENV_FILE)) {
    console.error(
      `[db:check] FAIL: ${MIGRATION_ENV_FILE} was not found. Administrative migration credentials must be separated into ${MIGRATION_ENV_FILE}.`,
    );
    process.exitCode = 1;
    return;
  }

  const runtimeEnv = readEnvFileMap(RUNTIME_ENV_FILE);
  const migrationEnv = readEnvFileMap(MIGRATION_ENV_FILE);

  if ((runtimeEnv.get("DATABASE_URL_UNPOOLED") ?? "").trim().length > 0) {
    console.error(
      `[db:check] FAIL: ${RUNTIME_ENV_FILE} must not contain administrative DATABASE_URL_UNPOOLED credentials.`,
    );
    process.exitCode = 1;
    return;
  }

  let pooledMeta: ParsedConnectionMetadata;
  let directMeta: ParsedConnectionMetadata;

  try {
    pooledMeta = parseAndEnforceTlsUrl(
      runtimeEnv.get("DATABASE_URL") ?? "",
      "DATABASE_URL",
      RUNTIME_ENV_FILE,
      "pooled",
      "clearcod_app",
    );
    directMeta = parseAndEnforceTlsUrl(
      migrationEnv.get("DATABASE_URL_UNPOOLED") ?? "",
      "DATABASE_URL_UNPOOLED",
      MIGRATION_ENV_FILE,
      "direct",
    );
  } catch (error: unknown) {
    const message =
      error instanceof Error
        ? sanitizeErrorText(error.message)
        : "Environment URL validation failed.";
    console.error(`[db:check] FAIL: ${message}`);
    process.exitCode = 1;
    return;
  }

  if (!pooledMeta.isPoolerHost) {
    console.error(
      "[db:check] FAIL: DATABASE_URL does not appear to target a pooled (-pooler) endpoint.",
    );
    process.exitCode = 1;
    return;
  }

  if (directMeta.isPoolerHost) {
    console.error(
      "[db:check] FAIL: DATABASE_URL_UNPOOLED should target a direct (non-pooler) endpoint.",
    );
    process.exitCode = 1;
    return;
  }

  if (
    pooledMeta.baseEndpointKey !== directMeta.baseEndpointKey ||
    pooledMeta.databaseName !== directMeta.databaseName
  ) {
    console.error(
      "[db:check] FAIL: Runtime and migration URLs do not target the same database endpoint and database name.",
    );
    process.exitCode = 1;
    return;
  }

  console.log("ClearCOD PostgreSQL Connection Check (Sanitized Output)");
  console.log(`- Target database: ${pooledMeta.databaseName}`);
  console.log(`- Host region suffix: ${pooledMeta.sanitizedHostRegion}`);
  console.log(
    `- Credential separation: VERIFIED (runtime=${RUNTIME_ENV_FILE}, migration=${MIGRATION_ENV_FILE})`,
  );
  console.log(
    `- Endpoint alignment: MATCH (pooled & direct target same endpoint and database)`,
  );

  const results = [
    await verifyConnection(pooledMeta),
    await verifyConnection(directMeta),
  ];

  for (const res of results) {
    const status = res.passed ? "PASS" : "FAIL";
    console.log(
      `\n[${res.kind.toUpperCase()} — ${res.envVarName} (${res.sourceFile})] ${status}`,
    );
    if (res.passed) {
      console.log(`  - SELECT 1: OK`);
      console.log(`  - Database verified: ${res.databaseName}`);
      console.log(`  - Active role: ${res.currentUserName}`);
      console.log(`  - PostgreSQL version: ${res.serverVersion}`);
      console.log(
        `  - TLS verification: encrypted=${res.tlsEncrypted}, authorized=${res.tlsAuthorized}, protocol=${res.tlsProtocol ?? "unknown"}, peerCN=${res.tlsPeerCn ?? "unknown"}`,
      );
    } else {
      console.error(`  - Error: ${res.errorSummary}`);
    }
  }

  if (!results.every((res) => res.passed)) {
    process.exitCode = 1;
  }
}

await main();
