import "server-only";

import { Pool } from "pg";

const DISALLOWED_SSL_MODES = new Set(["disable", "allow", "prefer"]);
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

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

  if (
    process.env.NODE_ENV !== "production" &&
    parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)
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
    globalForAppDb.__clearcodAppPool = new Pool({
      connectionString: buildVerifiedAppConnectionString(),
      max: 5,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
    });
  }

  return globalForAppDb.__clearcodAppPool;
}
