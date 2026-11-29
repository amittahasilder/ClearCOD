import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

const MIGRATION_ENV_FILE = ".env.migration.local";

// Load administrative migration credentials explicitly from .env.migration.local.
// Never fall back to .env.local so runtime and migration credentials stay strictly separated.
if (!process.env.DATABASE_URL_UNPOOLED && existsSync(MIGRATION_ENV_FILE)) {
  process.loadEnvFile(MIGRATION_ENV_FILE);
}

function getMigrationDatabaseUrl(): string {
  const raw = (process.env.DATABASE_URL_UNPOOLED ?? "").trim();
  if (raw.length === 0) {
    // Allow offline `drizzle-kit generate` without requiring a live connection string.
    return "";
  }

  // Enforce strict TLS certificate + hostname verification for migrations
  // without mutating .env.migration.local.
  try {
    const parsed = new URL(raw);
    parsed.searchParams.set("sslmode", "verify-full");
    return parsed.toString();
  } catch {
    return raw;
  }
}

export default defineConfig({
  schema: ["./src/server/db/schema.ts", "./src/server/db/auth-schema.ts"],
  out: "./drizzle/migrations",
  dialect: "postgresql",
  schemaFilter: ["public", "auth"],
  strict: true,
  verbose: true,
  dbCredentials: {
    url: getMigrationDatabaseUrl(),
  },
});
