import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import test from "node:test";
import { Redis } from "@upstash/redis";

import {
  ApiRateLimitError,
  consumeRateLimit,
  RateLimitServiceUnavailableError,
  resolveRateLimitConfig,
  UpstashRateLimitStore,
} from "../../src/server/rate-limit/engine.ts";
import { buildAuthenticatedRateLimitKey } from "../../src/server/rate-limit/identity.ts";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

const RUN_NONCE = randomBytes(6).toString("hex");
const HAS_UPSTASH =
  Boolean((process.env.UPSTASH_REDIS_REST_URL ?? "").trim()) &&
  Boolean((process.env.UPSTASH_REDIS_REST_TOKEN ?? "").trim());

const SKIP_REASON = HAS_UPSTASH
  ? false
  : "PENDING: UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are not configured in .env.local.";

test(
  "UPSTASH-LIVE-1: Resolves Upstash config and verifies live HTTPS PING -> PONG",
  { skip: SKIP_REASON },
  async () => {
    const cfg = resolveRateLimitConfig(process.env);
    assert.equal(cfg.mode, "upstash");
    assert.ok(cfg.upstashUrl?.startsWith("https://"));
    assert.ok((cfg.upstashToken?.length ?? 0) >= 16);

    const redis = new Redis({
      url: cfg.upstashUrl!,
      token: cfg.upstashToken!,
      retry: { retries: 0 },
    });
    const pong = await redis.ping();
    assert.equal(pong, "PONG");
  },
);

test(
  "UPSTASH-LIVE-2: Atomic counters & concurrency enforcement return exact 429 with Retry-After on live Upstash Redis",
  { skip: SKIP_REASON },
  async () => {
    const scope = `live-test:conc:${RUN_NONCE}`;
    const key = `actor-${RUN_NONCE}`;

    const calls = Array.from({ length: 12 }, () =>
      consumeRateLimit({
        scope,
        key,
        limit: 5,
        windowMs: 5_000,
      })
        .then((res) => ({ status: "allowed" as const, backend: res.backend }))
        .catch((err: unknown) => {
          if (err instanceof ApiRateLimitError) {
            return {
              status: "blocked_429" as const,
              retryAfterSeconds: err.retryAfterSeconds,
            };
          }
          throw err;
        }),
    );

    const outcomes = await Promise.all(calls);
    const allowed = outcomes.filter((o) => o.status === "allowed");
    const blocked = outcomes.filter((o) => o.status === "blocked_429");

    assert.equal(allowed.length, 5);
    assert.equal(blocked.length, 7);
    for (const a of allowed) {
      assert.equal(a.backend, "upstash");
    }
    for (const b of blocked) {
      assert.ok(b.retryAfterSeconds >= 1);
    }
  },
);

test(
  "UPSTASH-LIVE-3: Tenant and user isolation enforced on live Upstash Redis with privacy-preserving keys",
  { skip: SKIP_REASON },
  async () => {
    const scope = `live-test:tenant:${RUN_NONCE}`;
    const orgAKey = buildAuthenticatedRateLimitKey({
      organizationId: "11111111-1111-4111-8111-111111111111",
      actorUserId: `user-a-${RUN_NONCE}`,
    });
    const orgBKey = buildAuthenticatedRateLimitKey({
      organizationId: "22222222-2222-4222-8222-222222222222",
      actorUserId: `user-a-${RUN_NONCE}`,
    });

    const r1 = await consumeRateLimit({ scope, key: orgAKey, limit: 2, windowMs: 5_000 });
    assert.equal(r1.backend, "upstash");
    await consumeRateLimit({ scope, key: orgAKey, limit: 2, windowMs: 5_000 });

    await assert.rejects(
      () => consumeRateLimit({ scope, key: orgAKey, limit: 2, windowMs: 5_000 }),
      ApiRateLimitError,
    );

    // Org B must remain completely unaffected
    const rB = await consumeRateLimit({ scope, key: orgBKey, limit: 2, windowMs: 5_000 });
    assert.equal(rB.backend, "upstash");
    assert.equal(rB.remaining, 1);
  },
);

test(
  "UPSTASH-LIVE-4: Sliding-window TTL counter expiration resets cleanly on live Upstash Redis",
  { skip: SKIP_REASON },
  async () => {
    const scope = `live-test:ttl:${RUN_NONCE}`;
    const key = `ttl-actor-${RUN_NONCE}`;

    // Fire 3 requests concurrently so they land inside the same 3s window
    const burst = await Promise.all(
      Array.from({ length: 3 }, () =>
        consumeRateLimit({ scope, key, limit: 2, windowMs: 3_000 })
          .then(() => "allowed")
          .catch((err) => (err instanceof ApiRateLimitError ? "blocked" : "other")),
      ),
    );
    assert.equal(burst.filter((x) => x === "allowed").length, 2);
    assert.equal(burst.filter((x) => x === "blocked").length, 1);

    // Wait for Redis TTL window to expire (no FLUSHDB/FLUSHALL ever used)
    await new Promise((r) => setTimeout(r, 3_400));

    const afterExpiry = await consumeRateLimit({
      scope,
      key,
      limit: 2,
      windowMs: 3_000,
    });
    assert.equal(afterExpiry.backend, "upstash");
    assert.equal(afterExpiry.remaining, 1);
  },
);

test(
  "UPSTASH-LIVE-5: Connection failure and timeout return sanitized 503 without unsafe fallback",
  { skip: SKIP_REASON },
  async () => {
    const fakeSecretToken = "upstash_fake_secret_token_never_leak_777";
    const unreachableStore = new UpstashRateLimitStore({
      url: "https://unreachable-clearcod-invalid.upstash.io",
      token: fakeSecretToken,
    });

    await assert.rejects(
      () =>
        consumeRateLimit({
          scope: `live-test:failclosed:${RUN_NONCE}`,
          key: "actor",
          limit: 5,
          windowMs: 60_000,
          env: { RATE_LIMIT_TIMEOUT_MS: "500" },
          storeOverride: unreachableStore,
        }),
      (err: unknown) => {
        assert.ok(err instanceof RateLimitServiceUnavailableError);
        assert.equal(err.statusCode, 503);
        assert.doesNotMatch(err.message, /upstash_fake_secret_token_never_leak_777/);
        assert.doesNotMatch(err.message, /unreachable-clearcod-invalid/);
        return true;
      },
    );
  },
);
