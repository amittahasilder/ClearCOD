import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

import {
  hashRateLimitIdentifier,
  type RateLimitEnvSource,
} from "./identity.ts";
import {
  RATE_LIMIT_POLICIES,
  type RateLimitPolicyId,
} from "./policies.ts";
import { recordDependencyFailure } from "../observability/metrics.ts";
import { evaluateOnlineSandboxPolicy } from "../security/online-sandbox-policy.ts";
import { PostgresSandboxRateLimitStore } from "./postgres-sandbox-store.ts";

export class ApiRateLimitError extends Error {
  readonly statusCode = 429;
  readonly code = "RATE_LIMIT_EXCEEDED";
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("Too many requests. Please slow down and try again shortly.");
    this.name = "ApiRateLimitError";
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

export class RateLimitServiceUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = "RATE_LIMIT_SERVICE_UNAVAILABLE";

  constructor(
    message = "Rate limiting protection is temporarily unavailable. Please try again shortly.",
  ) {
    super(message);
    this.name = "RateLimitServiceUnavailableError";
  }
}

export interface RateLimitConsumeResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly resetAtMs: number;
  readonly retryAfterSeconds: number;
  readonly backend: "upstash" | "postgres-sandbox" | "memory" | "custom";
}

export interface RateLimitStore {
  readonly backend: "upstash" | "postgres-sandbox" | "memory" | "custom";
  consume(params: {
    readonly key: string;
    readonly limit: number;
    readonly windowMs: number;
    readonly timeoutMs: number;
  }): Promise<RateLimitConsumeResult>;
}

export type RateLimitBackendMode = "upstash" | "postgres-sandbox" | "memory";

export interface ResolvedRateLimitConfig {
  readonly mode: RateLimitBackendMode;
  readonly isProduction: boolean;
  readonly upstashUrl?: string;
  readonly upstashToken?: string;
  readonly authDatabaseUrl?: string;
  readonly timeoutMs: number;
}

const DEFAULT_TIMEOUT_MS = 2_000;
const MIN_TIMEOUT_MS = 250;
const MAX_TIMEOUT_MS = 10_000;

function parseBoundedTimeoutMs(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return DEFAULT_TIMEOUT_MS;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, parsed));
}

function isValidHttpsUpstashUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Pure fail-closed configuration resolver for the distributed rate limiter.
 *
 * Security invariants:
 * - In NODE_ENV=production, Upstash Redis MUST be configured with a valid HTTPS
 *   REST URL and token. Memory fallback is strictly forbidden.
 * - Outside production (development/test), explicit local memory mode is allowed
 *   unless Upstash credentials are configured or RATE_LIMIT_BACKEND=upstash is requested.
 */
export function resolveRateLimitConfig(
  env: RateLimitEnvSource = process.env,
): ResolvedRateLimitConfig {
  const isProduction = (env.NODE_ENV ?? "").trim().toLowerCase() === "production";
  const requestedBackend = (env.RATE_LIMIT_BACKEND ?? "").trim().toLowerCase();
  const upstashUrl = (env.UPSTASH_REDIS_REST_URL ?? "").trim();
  const upstashToken = (env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  const timeoutMs = parseBoundedTimeoutMs(env.RATE_LIMIT_TIMEOUT_MS);

  const hasValidUpstash =
    isValidHttpsUpstashUrl(upstashUrl) && upstashToken.length >= 16;

  if (isProduction) {
    if (requestedBackend === "memory") {
      throw new RateLimitServiceUnavailableError(
        "In-memory rate limiting is forbidden in production. Configure Upstash Redis.",
      );
    }
    if (requestedBackend === "postgres-sandbox") {
      const sandboxPolicy = evaluateOnlineSandboxPolicy(env);
      const authDatabaseUrl = (env.AUTH_DATABASE_URL ?? "").trim();
      if (!sandboxPolicy.enabled || !authDatabaseUrl) {
        throw new RateLimitServiceUnavailableError(
          "PostgreSQL sandbox rate limiting requires all multi-factor isolated sandbox checks to pass.",
        );
      }
      return {
        mode: "postgres-sandbox",
        isProduction: true,
        authDatabaseUrl,
        timeoutMs,
      };
    }
    if (!hasValidUpstash) {
      throw new RateLimitServiceUnavailableError(
        "Distributed rate limiting is not configured for production.",
      );
    }
    return {
      mode: "upstash",
      isProduction: true,
      upstashUrl,
      upstashToken,
      timeoutMs,
    };
  }

  if (requestedBackend === "upstash") {
    if (!hasValidUpstash) {
      throw new RateLimitServiceUnavailableError(
        "Upstash Redis rate limiting was requested but UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are invalid or missing.",
      );
    }
    return {
      mode: "upstash",
      isProduction: false,
      upstashUrl,
      upstashToken,
      timeoutMs,
    };
  }

  if (requestedBackend === "memory" || !hasValidUpstash) {
    return {
      mode: "memory",
      isProduction: false,
      timeoutMs,
    };
  }

  return {
    mode: "upstash",
    isProduction: false,
    upstashUrl,
    upstashToken,
    timeoutMs,
  };
}

interface MemoryBucketEntry {
  readonly count: number;
  readonly windowStartMs: number;
}

const MAX_MEMORY_BUCKETS = 10_000;

/**
 * Explicit local development & test in-memory store.
 * NEVER instantiated in NODE_ENV=production.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  readonly backend = "memory" as const;
  private readonly buckets = new Map<string, MemoryBucketEntry>();

  clear(): void {
    this.buckets.clear();
  }

  async consume(params: {
    readonly key: string;
    readonly limit: number;
    readonly windowMs: number;
    readonly timeoutMs: number;
  }): Promise<RateLimitConsumeResult> {
    const now = Date.now();
    const existing = this.buckets.get(params.key);

    if (!existing || now - existing.windowStartMs >= params.windowMs) {
      if (this.buckets.size >= MAX_MEMORY_BUCKETS) {
        for (const [k, v] of this.buckets.entries()) {
          if (now - v.windowStartMs >= params.windowMs) {
            this.buckets.delete(k);
          }
        }
        if (this.buckets.size >= MAX_MEMORY_BUCKETS) {
          const firstKey = this.buckets.keys().next().value;
          if (firstKey !== undefined) {
            this.buckets.delete(firstKey);
          }
        }
      }
      this.buckets.set(params.key, { count: 1, windowStartMs: now });
      return {
        allowed: true,
        remaining: Math.max(0, params.limit - 1),
        resetAtMs: now + params.windowMs,
        retryAfterSeconds: 0,
        backend: "memory",
      };
    }

    const resetAtMs = existing.windowStartMs + params.windowMs;
    if (existing.count >= params.limit) {
      const retryAfterMs = Math.max(1_000, resetAtMs - now);
      return {
        allowed: false,
        remaining: 0,
        resetAtMs,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
        backend: "memory",
      };
    }

    const nextCount = existing.count + 1;
    this.buckets.set(params.key, {
      count: nextCount,
      windowStartMs: existing.windowStartMs,
    });
    return {
      allowed: true,
      remaining: Math.max(0, params.limit - nextCount),
      resetAtMs,
      retryAfterSeconds: 0,
      backend: "memory",
    };
  }
}

export interface UpstashLimitResponseLike {
  readonly success: boolean;
  readonly remaining: number;
  readonly reset: number;
  readonly reason?: string;
}

export interface UpstashLimiterLike {
  limit(identifier: string): Promise<UpstashLimitResponseLike>;
}

export type UpstashLimiterFactory = (
  limit: number,
  windowMs: number,
  timeoutMs: number,
) => UpstashLimiterLike;

/**
 * Distributed Upstash Redis rate-limit store with explicit fail-closed
 * handling for SDK timeouts (`reason === "timeout"`), network timeouts,
 * and provider errors.
 */
export class UpstashRateLimitStore implements RateLimitStore {
  readonly backend = "upstash" as const;
  private readonly limiters = new Map<string, UpstashLimiterLike>();
  private readonly factory: UpstashLimiterFactory;

  constructor(options: {
    readonly url?: string;
    readonly token?: string;
    readonly limiterFactory?: UpstashLimiterFactory;
  }) {
    if (options.limiterFactory) {
      this.factory = options.limiterFactory;
    } else {
      if (!options.url || !options.token) {
        throw new RateLimitServiceUnavailableError(
          "Upstash Redis credentials are required.",
        );
      }
      const redis = new Redis({
        url: options.url,
        token: options.token,
        retry: { retries: 0 },
      });
      this.factory = (limit, windowMs, timeoutMs) =>
        new Ratelimit({
          redis,
          limiter: Ratelimit.slidingWindow(limit, `${windowMs} ms`),
          prefix: "clearcod:rl",
          timeout: timeoutMs,
          analytics: false,
        });
    }
  }

  private getLimiter(
    limit: number,
    windowMs: number,
    timeoutMs: number,
  ): UpstashLimiterLike {
    const cacheKey = `${limit}:${windowMs}:${timeoutMs}`;
    let limiter = this.limiters.get(cacheKey);
    if (!limiter) {
      limiter = this.factory(limit, windowMs, timeoutMs);
      this.limiters.set(cacheKey, limiter);
    }
    return limiter;
  }

  async consume(params: {
    readonly key: string;
    readonly limit: number;
    readonly windowMs: number;
    readonly timeoutMs: number;
  }): Promise<RateLimitConsumeResult> {
    const limiter = this.getLimiter(
      params.limit,
      params.windowMs,
      params.timeoutMs,
    );

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race<UpstashLimitResponseLike>([
        limiter.limit(params.key),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("UPSTASH_RATE_LIMIT_TIMEOUT"));
          }, params.timeoutMs);
        }),
      ]);

      // CRITICAL: @upstash/ratelimit fails OPEN on SDK timeout by returning
      // { success: true, reason: "timeout" }. We MUST fail CLOSED here.
      if (result.reason === "timeout") {
        recordDependencyFailure("redis", "UPSTASH_SDK_TIMEOUT");
        throw new RateLimitServiceUnavailableError(
          "Distributed rate limiter timed out. Protected operation rejected.",
        );
      }

      const now = Date.now();
      const resetAtMs =
        typeof result.reset === "number" && result.reset > now
          ? result.reset
          : now + params.windowMs;
      const retryAfterSeconds = result.success
        ? 0
        : Math.max(1, Math.ceil((resetAtMs - now) / 1_000));

      return {
        allowed: result.success,
        remaining: Math.max(0, result.remaining),
        resetAtMs,
        retryAfterSeconds,
        backend: "upstash",
      };
    } catch (err) {
      if (err instanceof RateLimitServiceUnavailableError) {
        throw err;
      }
      recordDependencyFailure("redis", "UPSTASH_NETWORK_OR_TIMEOUT_ERROR");
      // Sanitize all Redis/network errors — never leak URLs, tokens, or stack details.
      throw new RateLimitServiceUnavailableError(
        "Distributed rate limiting backend is unavailable. Protected operation rejected.",
      );
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

const globalForRateLimit = globalThis as unknown as {
  __clearcodMemoryRateLimitStore?: MemoryRateLimitStore;
  __clearcodUpstashStores?: Map<string, UpstashRateLimitStore>;
  __clearcodPgSandboxStores?: Map<string, PostgresSandboxRateLimitStore>;
};

function getCachedPgSandboxStore(
  authDatabaseUrl: string,
): PostgresSandboxRateLimitStore {
  if (!globalForRateLimit.__clearcodPgSandboxStores) {
    globalForRateLimit.__clearcodPgSandboxStores = new Map();
  }
  const cacheKey = hashRateLimitIdentifier(authDatabaseUrl, "pg-sandbox-rl");
  let store = globalForRateLimit.__clearcodPgSandboxStores.get(cacheKey);
  if (!store) {
    store = new PostgresSandboxRateLimitStore(authDatabaseUrl);
    globalForRateLimit.__clearcodPgSandboxStores.set(cacheKey, store);
  }
  return store;
}

export function getDefaultMemoryRateLimitStore(): MemoryRateLimitStore {
  if (!globalForRateLimit.__clearcodMemoryRateLimitStore) {
    globalForRateLimit.__clearcodMemoryRateLimitStore =
      new MemoryRateLimitStore();
  }
  return globalForRateLimit.__clearcodMemoryRateLimitStore;
}

function getCachedUpstashStore(
  url: string,
  token: string,
): UpstashRateLimitStore {
  if (!globalForRateLimit.__clearcodUpstashStores) {
    globalForRateLimit.__clearcodUpstashStores = new Map();
  }
  const cacheKey = hashRateLimitIdentifier(`${url}:${token}`, "upstash-client");
  let store = globalForRateLimit.__clearcodUpstashStores.get(cacheKey);
  if (!store) {
    store = new UpstashRateLimitStore({ url, token });
    globalForRateLimit.__clearcodUpstashStores.set(cacheKey, store);
  }
  return store;
}

export async function consumeRateLimit(options: {
  readonly scope: string;
  readonly key: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly env?: RateLimitEnvSource;
  readonly storeOverride?: RateLimitStore;
}): Promise<{
  readonly remaining: number;
  readonly resetAtMs: number;
  readonly backend: "upstash" | "postgres-sandbox" | "memory" | "custom";
}> {
  const env = options.env ?? process.env;
  const config = options.storeOverride
    ? { timeoutMs: parseBoundedTimeoutMs(env.RATE_LIMIT_TIMEOUT_MS) }
    : resolveRateLimitConfig(env);

  const resolved = config as ResolvedRateLimitConfig;
  const store: RateLimitStore =
    options.storeOverride ??
    (resolved.mode === "upstash"
      ? getCachedUpstashStore(resolved.upstashUrl!, resolved.upstashToken!)
      : resolved.mode === "postgres-sandbox"
        ? getCachedPgSandboxStore(resolved.authDatabaseUrl!)
        : getDefaultMemoryRateLimitStore());

  // Always hash raw scope/key inputs so no PII or raw identifiers ever enter Redis.
  const hashedKey = `${options.scope}:${hashRateLimitIdentifier(options.key, options.scope, env)}`;

  const res = await store.consume({
    key: hashedKey,
    limit: options.limit,
    windowMs: options.windowMs,
    timeoutMs: config.timeoutMs,
  });

  if (!res.allowed) {
    throw new ApiRateLimitError(res.retryAfterSeconds);
  }

  return {
    remaining: res.remaining,
    resetAtMs: res.resetAtMs,
    backend: res.backend,
  };
}

export async function enforceRateLimitPolicy(options: {
  readonly policyId: RateLimitPolicyId;
  readonly key: string;
  readonly env?: RateLimitEnvSource;
  readonly storeOverride?: RateLimitStore;
}): Promise<{
  readonly remaining: number;
  readonly resetAtMs: number;
  readonly backend: "upstash" | "postgres-sandbox" | "memory" | "custom";
}> {
  const policy = RATE_LIMIT_POLICIES[options.policyId];
  return consumeRateLimit({
    scope: policy.id,
    key: options.key,
    limit: policy.limit,
    windowMs: policy.windowMs,
    env: options.env,
    storeOverride: options.storeOverride,
  });
}
