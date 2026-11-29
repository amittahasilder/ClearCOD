import "server-only";

import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { betterAuthDrizzleSchema } from "@/server/db/auth-schema";

type AuthDbInstance = NodePgDatabase<typeof betterAuthDrizzleSchema>;

const DISALLOWED_SSL_MODES = new Set(["disable", "allow", "prefer"]);
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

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

  if (
    process.env.NODE_ENV !== "production" &&
    parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)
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
        max: 5,
        connectionTimeoutMillis: 15_000,
        idleTimeoutMillis: 30_000,
      });

    globalForAuthDb.__clearcodAuthPool = pool;
    globalForAuthDb.__clearcodAuthDb = drizzle(pool, {
      schema: betterAuthDrizzleSchema,
    });
  }

  return globalForAuthDb.__clearcodAuthDb;
}
