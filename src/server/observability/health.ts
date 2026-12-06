import { Redis } from "@upstash/redis";

import { resolveEmailTransportPolicy, type EmailEnvSource } from "../email/transport-policy.ts";
import { resolveRateLimitConfig } from "../rate-limit/engine.ts";
import { evaluateOnlineSandboxPolicy } from "../security/online-sandbox-policy.ts";
import { logStructuredEvent } from "./logger.ts";
import { recordDependencyFailure } from "./metrics.ts";

export interface ReadinessResult {
  readonly ok: boolean;
  readonly httpStatus: 200 | 503;
  readonly body: {
    readonly status: "ready" | "not_ready";
    readonly timestamp: string;
    readonly checks: {
      readonly database: "ok" | "unavailable";
      readonly rateLimit: "ok" | "local_memory" | "unavailable";
      readonly email: "configured" | "not_configured";
    };
  };
}

export interface ReadinessProbeOverrides {
  readonly env?: EmailEnvSource;
  readonly timeoutMs?: number;
  readonly requestId?: string;
  readonly checkDatabase?: () => Promise<boolean>;
  readonly checkRedisPing?: () => Promise<boolean>;
}

async function runBoundedBooleanProbe(
  probe: () => Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<boolean>([
      probe(),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Evaluates system readiness using bounded dependency probes.
 *
 * Security & Reliability Guarantees:
 * - Never sends email during health checks (config-only check).
 * - Never exposes hostnames, database versions, credentials, or raw error strings.
 * - Fails closed (503) if the database is unreachable, or if Redis is required
 *   (configured or NODE_ENV=production) and fails PING/timeout.
 */
export async function evaluateSystemReadiness(
  options: ReadinessProbeOverrides = {},
): Promise<ReadinessResult> {
  const env = options.env ?? process.env;
  const timeoutMs = Math.min(5_000, Math.max(250, options.timeoutMs ?? 2_500));
  const isProduction = (env.NODE_ENV ?? "").trim().toLowerCase() === "production";

  // 1 & 2. Run bounded Database and Redis readiness probes concurrently
  // to avoid serializing remote TLS round-trips.
  const dbProbePromise = options.checkDatabase
    ? runBoundedBooleanProbe(options.checkDatabase, timeoutMs)
    : Promise.resolve(false);

  const redisProbePromise: Promise<"ok" | "local_memory" | "unavailable"> =
    (async () => {
      try {
        const rlConfig = resolveRateLimitConfig(env);
        if (rlConfig.mode === "memory") {
          return "local_memory";
        }
        if (rlConfig.mode === "postgres-sandbox") {
          return "ok";
        }
        if (rlConfig.upstashUrl && rlConfig.upstashToken) {
          const redisOk = await runBoundedBooleanProbe(
            options.checkRedisPing ??
              (async () => {
                const redis = new Redis({
                  url: rlConfig.upstashUrl!,
                  token: rlConfig.upstashToken!,
                  retry: { retries: 0 },
                });
                return (await redis.ping()) === "PONG";
              }),
            timeoutMs,
          );
          return redisOk ? "ok" : "unavailable";
        }
        return "unavailable";
      } catch {
        return "unavailable";
      }
    })();

  const [dbOk, rateLimitStatus] = await Promise.all([
    dbProbePromise,
    redisProbePromise,
  ]);

  if (!dbOk) {
    recordDependencyFailure("database", "READINESS_DB_UNAVAILABLE");
    logStructuredEvent({
      severity: "error",
      event: "readiness_check_failed",
      requestId: options.requestId,
      route: "/api/health/ready",
      dependency: "database",
      dependencyAvailable: false,
      errorCategory: "READINESS_DB_UNAVAILABLE",
    });
  }

  if (rateLimitStatus === "unavailable") {
    recordDependencyFailure("redis", "READINESS_REDIS_UNAVAILABLE");
    logStructuredEvent({
      severity: "error",
      event: "readiness_check_failed",
      requestId: options.requestId,
      route: "/api/health/ready",
      dependency: "redis",
      dependencyAvailable: false,
      errorCategory: "READINESS_REDIS_UNAVAILABLE",
    });
  }

  // 3. Email configuration readiness (config validation ONLY — never sends email)
  let emailStatus: "configured" | "not_configured" = "not_configured";
  try {
    const emailPolicy = resolveEmailTransportPolicy(env);
    if (emailPolicy.configured) {
      emailStatus = "configured";
    }
  } catch {
    emailStatus = "not_configured";
  }

  const isVerifiedGoogleSandbox =
    evaluateOnlineSandboxPolicy(env).enabled &&
    (env.GOOGLE_CLIENT_ID ?? "").trim().length > 10 &&
    (env.GOOGLE_CLIENT_SECRET ?? "").trim().length > 10;

  const ready =
    dbOk &&
    rateLimitStatus !== "unavailable" &&
    (!isProduction || emailStatus === "configured" || isVerifiedGoogleSandbox);

  return {
    ok: ready,
    httpStatus: ready ? 200 : 503,
    body: {
      status: ready ? "ready" : "not_ready",
      timestamp: new Date().toISOString(),
      checks: {
        database: dbOk ? "ok" : "unavailable",
        rateLimit: rateLimitStatus,
        email: emailStatus,
      },
    },
  };
}
