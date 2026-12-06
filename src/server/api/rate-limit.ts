import {
  ApiRateLimitError,
  RateLimitServiceUnavailableError,
  consumeRateLimit,
  enforceRateLimitPolicy,
} from "@/server/rate-limit/engine";
import {
  buildAuthenticatedRateLimitKey,
  buildUserRateLimitKey,
  resolveUntrustedEdgeRateLimitKey,
} from "@/server/rate-limit/identity";
import {
  RATE_LIMIT_POLICIES,
  type RateLimitPolicyId,
} from "@/server/rate-limit/policies";

export {
  ApiRateLimitError,
  RateLimitServiceUnavailableError,
  RATE_LIMIT_POLICIES,
  buildAuthenticatedRateLimitKey,
  buildUserRateLimitKey,
  enforceRateLimitPolicy,
  resolveUntrustedEdgeRateLimitKey,
  type RateLimitPolicyId,
};

/**
 * Distributed-ready API rate limiter.
 *
 * - In production (NODE_ENV=production): uses Upstash Redis and fails closed
 *   with 503 RateLimitServiceUnavailableError if Redis is unconfigured,
 *   unreachable, or times out. Never silently falls back to memory.
 * - In local development/test: uses Upstash when configured, or explicit
 *   in-memory store when local.
 */
export async function checkApiRateLimit(options: {
  readonly scope: string;
  readonly key: string;
  readonly limit: number;
  readonly windowMs: number;
}): Promise<{
  readonly remaining: number;
  readonly resetAtMs: number;
  readonly backend: "upstash" | "postgres-sandbox" | "memory" | "custom";
}> {
  return consumeRateLimit(options);
}
