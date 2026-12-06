import "server-only";

import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { betterAuthDrizzleSchema } from "@/server/db/auth-schema";
import { logStructuredEvent } from "@/server/observability/logger";
import { recordDependencyFailure } from "@/server/observability/metrics";

type AuthDbInstance = NodePgDatabase<typeof betterAuthDrizzleSchema>;

const DISALLOWED_SSL_MODES = new Set(["disable", "allow", "prefer"]);
const DEFAULT_FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

function getForbiddenProdPrefix(): string {
  return (
    (process.env.CLEARCOD_FORBIDDEN_PROD_HOST_PREFIX ?? "").trim().toLowerCase() ||
    DEFAULT_FORBIDDEN_PROD_PREFIX
  );
}

const globalForAuthDb = globalThis as unknown as {
  __clearcodAuthPool?: Pool;
  __clearcodAuthDb?: AuthDbInstance;
};

function buildVerifiedAuthConnectionString(): string {
  const raw = (process.env.AUTH_DATABASE_URL ?? "").trim();
  if (!raw) {
    throw new Error(
      "AUTH_DATABASE_URL is not configured. Configure the restricted clearcod_auth connection in .env.local.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("AUTH_DATABASE_URL is not a valid PostgreSQL URL.");
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("AUTH_DATABASE_URL must use postgresql:// or postgres://.");
  }

  const forbiddenProdPrefix = getForbiddenProdPrefix();
  if (
    process.env.NODE_ENV !== "production" &&
    forbiddenProdPrefix &&
    parsed.hostname.toLowerCase().startsWith(forbiddenProdPrefix)
  ) {
    throw new Error(
      "Refusing to connect authentication runtime to the production database endpoint in development mode.",
    );
  }

  const sslMode = (parsed.searchParams.get("sslmode") ?? "").toLowerCase();
  if (DISALLOWED_SSL_MODES.has(sslMode)) {
    throw new Error(
      `Insecure sslmode="${sslMode}" is not permitted for AUTH_DATABASE_URL.`,
    );
  }

  parsed.searchParams.set("sslmode", "verify-full");
  return parsed.toString();
}

export function getAuthDb(): AuthDbInstance {
  if (!globalForAuthDb.__clearcodAuthDb) {
    const pool =
      globalForAuthDb.__clearcodAuthPool ??
      new Pool({
        connectionString: buildVerifiedAuthConnectionString(),
        max: 3,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 5_000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 5_000,
        allowExitOnIdle: true,
        query_timeout: 10_000,
        statement_timeout: 10_000,
      });

    if (!globalForAuthDb.__clearcodAuthPool) {
      pool.on("error", () => {
        recordDependencyFailure("auth_database", "AUTH_PG_POOL_IDLE_CLIENT_ERROR");
        logStructuredEvent({
          severity: "error",
          event: "auth_db_pool_error",
          dependency: "auth_database",
          dependencyAvailable: false,
          errorCategory: "AUTH_PG_POOL_IDLE_CLIENT_ERROR",
        });
      });
    }

    globalForAuthDb.__clearcodAuthPool = pool;
    globalForAuthDb.__clearcodAuthDb = drizzle(pool, {
      schema: betterAuthDrizzleSchema,
    });
  }

  return globalForAuthDb.__clearcodAuthDb;
}

export async function closeAuthDbPool(): Promise<void> {
  const pool = globalForAuthDb.__clearcodAuthPool;
  globalForAuthDb.__clearcodAuthDb = undefined;
  if (!pool) return;
  globalForAuthDb.__clearcodAuthPool = undefined;
  await pool.end().catch(() => {});
}
