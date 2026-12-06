import "server-only";

import { Pool } from "pg";

import { logStructuredEvent } from "@/server/observability/logger";
import { recordDependencyFailure } from "@/server/observability/metrics";

const DISALLOWED_SSL_MODES = new Set(["disable", "allow", "prefer"]);
const DEFAULT_FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

function getForbiddenProdPrefix(): string {
  return (
    (process.env.CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX ?? "").trim().toLowerCase() ||
    DEFAULT_FORBIDDEN_PROD_PREFIX
  );
}

const globalForAppDb = globalThis as unknown as {
  __clearcodAppPool?: Pool;
};

function buildVerifiedAppConnectionString(): string {
  const raw = (process.env.DATABASE_URL ?? "").trim();
  if (!raw) {
    throw new Error(
      "DATABASE_URL is not configured. Configure the restricted clearcod_app connection in .env.local.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("DATABASE_URL is not a valid PostgreSQL URL.");
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("DATABASE_URL must use postgresql:// or postgres://.");
  }

  const forbiddenProdPrefix = getForbiddenProdPrefix();
  if (
    process.env.NODE_ENV !== "production" &&
    forbiddenProdPrefix &&
    parsed.hostname.toLowerCase().startsWith(forbiddenProdPrefix)
  ) {
    throw new Error(
      "Refusing to connect application runtime to the production database endpoint in development mode.",
    );
  }

  const sslMode = (parsed.searchParams.get("sslmode") ?? "").toLowerCase();
  if (DISALLOWED_SSL_MODES.has(sslMode)) {
    throw new Error(
      `Insecure sslmode="${sslMode}" is not permitted for DATABASE_URL.`,
    );
  }

  parsed.searchParams.set("sslmode", "verify-full");
  return parsed.toString();
}

/**
 * Returns the shared runtime PostgreSQL pool authenticated strictly as the
 * least-privilege `clearcod_app` role (never `clearcod_owner`).
 */
export function getAppDbPool(): Pool {
  if (!globalForAppDb.__clearcodAppPool) {
    const pool = new Pool({
      connectionString: buildVerifiedAppConnectionString(),
      max: 3,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 5_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 5_000,
      allowExitOnIdle: true,
      query_timeout: 10_000,
      statement_timeout: 10_000,
    });
    pool.on("error", () => {
      recordDependencyFailure("database", "PG_POOL_IDLE_CLIENT_ERROR");
      logStructuredEvent({
        severity: "error",
        event: "db_pool_error",
        dependency: "database",
        dependencyAvailable: false,
        errorCategory: "PG_POOL_IDLE_CLIENT_ERROR",
      });
    });
    globalForAppDb.__clearcodAppPool = pool;
  }

  return globalForAppDb.__clearcodAppPool;
}

export async function closeAppDbPool(): Promise<void> {
  const pool = globalForAppDb.__clearcodAppPool;
  if (!pool) return;
  globalForAppDb.__clearcodAppPool = undefined;
  await pool.end().catch(() => {});
}
