export class ApiRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("Too many requests. Please slow down and try again shortly.");
    this.name = "ApiRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface BucketEntry {
  readonly count: number;
  readonly windowStartMs: number;
}

const MAX_BUCKETS = 10_000;
const globalBuckets = new Map<string, BucketEntry>();

export function checkApiRateLimit(options: {
  readonly scope: string;
  readonly key: string;
  readonly limit: number;
  readonly windowMs: number;
}): { readonly remaining: number; readonly resetAtMs: number } {
  const now = Date.now();
  const compositeKey = `${options.scope}:${options.key}`;
  const existing = globalBuckets.get(compositeKey);

  if (!existing || now - existing.windowStartMs >= options.windowMs) {
    if (globalBuckets.size >= MAX_BUCKETS) {
      // Evict expired entries first, then oldest entry if still full
      for (const [k, v] of globalBuckets.entries()) {
        if (now - v.windowStartMs >= options.windowMs) {
          globalBuckets.delete(k);
        }
      }
      if (globalBuckets.size >= MAX_BUCKETS) {
        const firstKey = globalBuckets.keys().next().value;
        if (firstKey !== undefined) {
          globalBuckets.delete(firstKey);
        }
      }
    }
    globalBuckets.set(compositeKey, { count: 1, windowStartMs: now });
    return {
      remaining: Math.max(0, options.limit - 1),
      resetAtMs: now + options.windowMs,
    };
  }

  if (existing.count >= options.limit) {
    const retryAfterMs = Math.max(1_000, existing.windowStartMs + options.windowMs - now);
    throw new ApiRateLimitError(Math.ceil(retryAfterMs / 1_000));
  }

  const nextCount = existing.count + 1;
  globalBuckets.set(compositeKey, {
    count: nextCount,
    windowStartMs: existing.windowStartMs,
  });
  return {
    remaining: Math.max(0, options.limit - nextCount),
    resetAtMs: existing.windowStartMs + options.windowMs,
  };
}
