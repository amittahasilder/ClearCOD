import { Pool } from "pg";

import { recordDependencyFailure } from "../observability/metrics.ts";
import {
  RateLimitServiceUnavailableError,
  type RateLimitConsumeResult,
  type RateLimitStore,
} from "./engine.ts";

/**
 * Atomic PostgreSQL-backed distributed rate limit store for the isolated
 * online sandbox (`RATE_LIMIT_BACKEND=postgres-sandbox`).
 *
 * Security invariants:
 * - Instantiated ONLY when all 6 factors of evaluateOnlineSandboxPolicy() pass.
 * - Executes ONLY `auth.consume_sandbox_rate_limit(...)` over the least-privilege
 *   `clearcod_auth` pool with TLS `verify-full`.
 * - Bounded timeout + fail-closed 503 on DB outage or timeout. Never falls back to memory.
 */
export class PostgresSandboxRateLimitStore implements RateLimitStore {
  readonly backend = "postgres-sandbox" as const;
  private readonly pool: Pool;

  constructor(authDatabaseUrl: string) {
    this.pool = new Pool({
      connectionString: authDatabaseUrl,
      max: 4,
      idleTimeoutMillis: 15_000,
      connectionTimeoutMillis: 5_000,
    });
  }

  async consume(params: {
    readonly key: string;
    readonly limit: number;
    readonly windowMs: number;
    readonly timeoutMs: number;
  }): Promise<RateLimitConsumeResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const queryPromise = this.pool.query<{
        allowed: boolean;
        remaining: number;
        reset_at_ms: string;
      }>(
        `SELECT allowed, remaining, reset_at_ms::text AS reset_at_ms
           FROM auth.consume_sandbox_rate_limit($1, $2, $3)`,
        [params.key, params.windowMs, params.limit],
      );

      const res = await Promise.race([
        queryPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("POSTGRES_SANDBOX_RATE_LIMIT_TIMEOUT"));
          }, params.timeoutMs);
        }),
      ]);

      const row = res.rows[0];
      if (!row) {
        throw new Error("EMPTY_RATE_LIMIT_RESULT");
      }

      const now = Date.now();
      const resetAtMs = Number.parseInt(row.reset_at_ms, 10) || now + params.windowMs;
      const retryAfterSeconds = row.allowed
        ? 0
        : Math.max(1, Math.ceil((resetAtMs - now) / 1_000));

      return {
        allowed: row.allowed,
        remaining: Math.max(0, row.remaining),
        resetAtMs,
        retryAfterSeconds,
        backend: "postgres-sandbox",
      };
    } catch (err) {
      if (err instanceof RateLimitServiceUnavailableError) {
        throw err;
      }
      recordDependencyFailure("database", "POSTGRES_SANDBOX_RATE_LIMIT_ERROR");
      throw new RateLimitServiceUnavailableError(
        "Distributed sandbox rate limiting backend is unavailable. Protected operation rejected.",
      );
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
