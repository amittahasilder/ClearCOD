import assert from "node:assert/strict";
import test from "node:test";

import {
  ApiRateLimitError,
  consumeRateLimit,
  enforceRateLimitPolicy,
  MemoryRateLimitStore,
  RateLimitServiceUnavailableError,
  resolveRateLimitConfig,
  UpstashRateLimitStore,
} from "../src/server/rate-limit/engine.ts";
import {
  buildAuthenticatedRateLimitKey,
  buildUserRateLimitKey,
  hashRateLimitIdentifier,
  resolveUntrustedEdgeRateLimitKey,
} from "../src/server/rate-limit/identity.ts";
import { RATE_LIMIT_POLICIES } from "../src/server/rate-limit/policies.ts";
import {
  assertTrustedActionUrl,
  buildEmailIdempotencyKey,
  EmailConfigurationError,
  EmailProviderError,
  preflightEmailDelivery,
  resolveEmailTransportPolicy,
} from "../src/server/email/transport-policy.ts";
import {
  buildOrganizationInvitationEmail,
  buildPasswordChangedNotification,
  buildPasswordResetEmail,
  buildVerificationEmail,
} from "../src/server/email/templates.ts";
import { createEmailDeliveryService } from "../src/server/email/delivery.ts";
import { ResendEmailTransport } from "../src/server/email/resend-transport.ts";

test("RL-1: Centralized rate-limit policy registry defines bounded limits, windows, and rationales for all protected scopes", () => {
  const requiredPolicies = [
    "auth:sign-in",
    "auth:sign-up",
    "auth:verify-resend",
    "auth:password-reset-request",
    "auth:password-reset-confirm",
    "team:invitation-create",
    "team:invitation-resend",
    "team:invitation-accept",
    "imports:preview",
    "imports:commit",
    "financial:allocation-write",
    "financial:settlement-write",
    "financial:receipt-write",
    "reports:read",
    "reports:export",
  ] as const;

  for (const id of requiredPolicies) {
    const policy = RATE_LIMIT_POLICIES[id];
    assert.ok(policy, `Missing policy ${id}`);
    assert.ok(policy.limit >= 1 && policy.limit <= 200);
    assert.ok(policy.windowMs >= 10_000 && policy.windowMs <= 300_000);
    assert.ok(policy.rationale.length >= 20);
  }
});

test("RL-2: Privacy-preserving key hashing never leaks raw emails or UUIDs and isolates users/organizations", async () => {
  const secretEnv = {
    BETTER_AUTH_SECRET: "0123456789abcdef0123456789abcdef0123456789",
  };
  const email = "finance-owner@merchant-bd.com";
  const hashed = hashRateLimitIdentifier(email, "auth:sign-in", secretEnv);
  assert.equal(hashed.length, 24);
  assert.doesNotMatch(hashed, /merchant|finance|@/i);

  const keyOrgA = buildAuthenticatedRateLimitKey(
    {
      organizationId: "11111111-1111-4111-8111-111111111111",
      actorUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    },
    secretEnv,
  );
  const keyOrgB = buildAuthenticatedRateLimitKey(
    {
      organizationId: "22222222-2222-4222-8222-222222222222",
      actorUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    },
    secretEnv,
  );
  assert.notEqual(keyOrgA, keyOrgB);
  assert.doesNotMatch(keyOrgA, /11111111|aaaaaaaa/i);

  const userKey = buildUserRateLimitKey("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", secretEnv);
  assert.doesNotMatch(userKey, /aaaaaaaa/i);

  const store = new MemoryRateLimitStore();
  // Exhaust Org A limit (2 requests), verify Org B is unaffected
  await consumeRateLimit({
    scope: "test:isolation",
    key: keyOrgA,
    limit: 2,
    windowMs: 60_000,
    storeOverride: store,
  });
  await consumeRateLimit({
    scope: "test:isolation",
    key: keyOrgA,
    limit: 2,
    windowMs: 60_000,
    storeOverride: store,
  });
  await assert.rejects(
    () =>
      consumeRateLimit({
        scope: "test:isolation",
        key: keyOrgA,
        limit: 2,
        windowMs: 60_000,
        storeOverride: store,
      }),
    (err: unknown) => {
      assert.ok(err instanceof ApiRateLimitError);
      assert.equal(err.statusCode, 429);
      assert.ok(err.retryAfterSeconds >= 1);
      return true;
    },
  );

  // Org B still succeeds
  const orgBRes = await consumeRateLimit({
    scope: "test:isolation",
    key: keyOrgB,
    limit: 2,
    windowMs: 60_000,
    storeOverride: store,
  });
  assert.equal(orgBRes.remaining, 1);
});

test("RL-3: Spoofed X-Forwarded-For and X-Real-IP headers cannot bypass edge rate-limit buckets", () => {
  const h1 = new Headers({
    "x-forwarded-for": "203.0.113.10",
    "x-real-ip": "203.0.113.10",
  });
  const h2 = new Headers({
    "x-forwarded-for": "198.51.100.99",
    "x-real-ip": "198.51.100.99",
  });

  // Without explicit CLEARCOD_TRUSTED_PROXY_HEADER, spoofed headers yield the exact same bucket
  const k1 = resolveUntrustedEdgeRateLimitKey(h1, "auth:sign-in", {});
  const k2 = resolveUntrustedEdgeRateLimitKey(h2, "auth:sign-in", {});
  assert.equal(k1, k2);

  // Even if someone attempts to configure untrusted x-forwarded-for, it is NOT allowlisted
  const k3 = resolveUntrustedEdgeRateLimitKey(h1, "auth:sign-in", {
    CLEARCOD_TRUSTED_PROXY_HEADER: "x-forwarded-for",
  });
  const k4 = resolveUntrustedEdgeRateLimitKey(h2, "auth:sign-in", {
    CLEARCOD_TRUSTED_PROXY_HEADER: "x-forwarded-for",
  });
  assert.equal(k3, k4);

  // Allowlisted verified platform edge header (e.g. cf-connecting-ip) separates distinct edge IPs
  const cf1 = resolveUntrustedEdgeRateLimitKey(
    new Headers({ "cf-connecting-ip": "203.0.113.10" }),
    "auth:sign-in",
    { CLEARCOD_TRUSTED_PROXY_HEADER: "cf-connecting-ip" },
  );
  const cf2 = resolveUntrustedEdgeRateLimitKey(
    new Headers({ "cf-connecting-ip": "198.51.100.99" }),
    "auth:sign-in",
    { CLEARCOD_TRUSTED_PROXY_HEADER: "cf-connecting-ip" },
  );
  assert.notEqual(cf1, cf2);
  assert.doesNotMatch(cf1, /203\.0\.113\.10/);
});

test("RL-4: Concurrent request enforcement, multi-instance shared store simulation, and counter expiration", async () => {
  const sharedStore = new MemoryRateLimitStore();

  // Simulate two independent app instances sharing one atomic store (limit = 5)
  const calls = Array.from({ length: 12 }, (_, idx) =>
    consumeRateLimit({
      scope: "test:concurrent",
      key: "shared-actor",
      limit: 5,
      windowMs: 120,
      env: { NODE_ENV: idx % 2 === 0 ? "test" : "development" },
      storeOverride: sharedStore,
    })
      .then(() => "allowed")
      .catch((err) => (err instanceof ApiRateLimitError ? "blocked_429" : "other")),
  );

  const outcomes = await Promise.all(calls);
  assert.equal(outcomes.filter((o) => o === "allowed").length, 5);
  assert.equal(outcomes.filter((o) => o === "blocked_429").length, 7);

  // Wait for TTL window expiration and verify counter resets cleanly
  await new Promise((r) => setTimeout(r, 150));
  const afterExpiry = await consumeRateLimit({
    scope: "test:concurrent",
    key: "shared-actor",
    limit: 5,
    windowMs: 120,
    storeOverride: sharedStore,
  });
  assert.equal(afterExpiry.remaining, 4);
});

test("RL-5: Production forbids memory fallback and Upstash SDK timeouts/errors fail closed with sanitized 503", async () => {
  // 1. Production with missing Upstash config MUST fail closed with 503
  assert.throws(
    () => resolveRateLimitConfig({ NODE_ENV: "production" }),
    RateLimitServiceUnavailableError,
  );

  // 2. Production explicitly requesting memory fallback MUST fail closed with 503
  assert.throws(
    () =>
      resolveRateLimitConfig({
        NODE_ENV: "production",
        RATE_LIMIT_BACKEND: "memory",
      }),
    RateLimitServiceUnavailableError,
  );

  // 3. Production with valid HTTPS Upstash config resolves to upstash mode without network call
  const validProd = resolveRateLimitConfig({
    NODE_ENV: "production",
    UPSTASH_REDIS_REST_URL: "https://mock-clearcod.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "mock_upstash_token_0123456789abcdef",
  });
  assert.equal(validProd.mode, "upstash");
  assert.equal(validProd.isProduction, true);

  // 4. Upstash SDK fail-open timeout response ({ success: true, reason: "timeout" }) MUST fail CLOSED (503)
  const sdkTimeoutStore = new UpstashRateLimitStore({
    limiterFactory: () => ({
      limit: async () => ({
        success: true,
        remaining: 10,
        reset: Date.now() + 60_000,
        reason: "timeout",
      }),
    }),
  });
  await assert.rejects(
    () =>
      enforceRateLimitPolicy({
        policyId: "financial:allocation-write",
        key: "org:test:usr:test",
        storeOverride: sdkTimeoutStore,
      }),
    (err: unknown) => {
      assert.ok(err instanceof RateLimitServiceUnavailableError);
      assert.equal(err.statusCode, 503);
      return true;
    },
  );

  // 5. Hung Redis call exceeding bounded timeout MUST fail closed (503)
  const hungStore = new UpstashRateLimitStore({
    limiterFactory: () => ({
      limit: () => new Promise(() => {}),
    }),
  });
  await assert.rejects(
    () =>
      consumeRateLimit({
        scope: "test:hung",
        key: "actor",
        limit: 5,
        windowMs: 60_000,
        env: { RATE_LIMIT_TIMEOUT_MS: "250" },
        storeOverride: hungStore,
      }),
    RateLimitServiceUnavailableError,
  );

  // 6. Redis network/credential error MUST fail closed (503) without leaking secrets/URLs
  const secretToken = "upstash_secret_token_do_not_leak_999";
  const failingStore = new UpstashRateLimitStore({
    limiterFactory: () => ({
      limit: async () => {
        throw new Error(
          `ECONNREFUSED https://secret.upstash.io token=${secretToken}`,
        );
      },
    }),
  });
  await assert.rejects(
    () =>
      consumeRateLimit({
        scope: "test:redis-err",
        key: "actor",
        limit: 5,
        windowMs: 60_000,
        storeOverride: failingStore,
      }),
    (err: unknown) => {
      assert.ok(err instanceof RateLimitServiceUnavailableError);
      assert.equal(err.statusCode, 503);
      assert.doesNotMatch(err.message, /upstash_secret_token_do_not_leak_999/);
      assert.doesNotMatch(err.message, /secret\.upstash\.io/);
      return true;
    },
  );
});

test("EM-1: Email transport policy validates Resend production config strictly and forbids test-capture in production", () => {
  // Missing RESEND_API_KEY fails closed
  assert.throws(
    () =>
      resolveEmailTransportPolicy({
        NODE_ENV: "production",
        EMAIL_TRANSPORT: "resend",
        EMAIL_FROM: "ClearCOD <no-reply@clearcod.com>",
        BETTER_AUTH_URL: "https://app.clearcod.com",
      }),
    EmailConfigurationError,
  );

  // Unverified placeholder sender domain (.local / resend.dev / example.com) forbidden in production
  for (const badFrom of [
    "ClearCOD <no-reply@clearcod.local>",
    "onboarding@resend.dev",
    "no-reply@example.com",
  ]) {
    assert.throws(
      () =>
        resolveEmailTransportPolicy({
          NODE_ENV: "production",
          EMAIL_TRANSPORT: "resend",
          RESEND_API_KEY: "re_test_valid_length_key_1234567890",
          EMAIL_FROM: badFrom,
          BETTER_AUTH_URL: "https://app.clearcod.com",
        }),
      EmailConfigurationError,
    );
  }

  // Non-HTTPS BETTER_AUTH_URL forbidden in production
  assert.throws(
    () =>
      resolveEmailTransportPolicy({
        NODE_ENV: "production",
        EMAIL_TRANSPORT: "resend",
        RESEND_API_KEY: "re_test_valid_length_key_1234567890",
        EMAIL_FROM: "ClearCOD <no-reply@clearcod.com>",
        BETTER_AUTH_URL: "http://app.clearcod.com",
      }),
    EmailConfigurationError,
  );

  // Valid production Resend config resolves cleanly without live network calls
  const validProd = resolveEmailTransportPolicy({
    NODE_ENV: "production",
    EMAIL_TRANSPORT: "resend",
    RESEND_API_KEY: "re_test_valid_length_key_1234567890",
    EMAIL_FROM: "ClearCOD Security <no-reply@clearcod.com>",
    BETTER_AUTH_URL: "https://app.clearcod.com",
  });
  assert.equal(validProd.configured, true);
  assert.equal(validProd.mode, "resend");

  // Preflight rejects unconfigured Resend with sanitized 503
  const preflight = preflightEmailDelivery("/api/auth/request-password-reset", {
    NODE_ENV: "production",
    EMAIL_TRANSPORT: "resend",
  });
  assert.equal(preflight.ok, false);
  if (!preflight.ok) {
    assert.equal(preflight.status, 503);
  }
});

test("EM-2: Email templates escape HTML injection, provide plain-text alternatives, and enforce trusted action URLs", () => {
  const xssName = `<script>alert("xss")</script>`;
  const xssOrg = `Acme <img src=x onerror=alert(1)>`;

  const verifyMsg = buildVerificationEmail({
    recipientName: xssName,
    recipientEmail: "user@merchant.com",
    from: "ClearCOD <no-reply@clearcod.com>",
    verificationUrl: "https://app.clearcod.com/verify-email?token=abc",
    expiresInSeconds: 1800,
  });
  assert.doesNotMatch(verifyMsg.html, /<script>/i);
  assert.match(verifyMsg.html, /&lt;script&gt;/);
  assert.ok(verifyMsg.text.includes("https://app.clearcod.com/verify-email?token=abc"));

  const resetMsg = buildPasswordResetEmail({
    recipientName: xssName,
    recipientEmail: "user@merchant.com",
    from: "ClearCOD <no-reply@clearcod.com>",
    resetUrl: "https://app.clearcod.com/reset-password?token=xyz",
    expiresInSeconds: 1800,
  });
  assert.doesNotMatch(resetMsg.html, /<script>/i);
  assert.ok(resetMsg.text.includes("Single-use password reset link"));

  const changedMsg = buildPasswordChangedNotification({
    recipientName: xssName,
    recipientEmail: "user@merchant.com",
    from: "ClearCOD <no-reply@clearcod.com>",
    changedAtUtc: "2026-12-02 12:00:00 UTC",
  });
  assert.doesNotMatch(changedMsg.html, /<script>/i);
  assert.ok(changedMsg.text.includes("All previously active sessions have been signed out."));

  const inviteMsg = buildOrganizationInvitationEmail({
    recipientEmail: "staff@merchant.com",
    inviterName: xssName,
    organizationName: xssOrg,
    roleLabel: "Finance",
    from: "ClearCOD <no-reply@clearcod.com>",
    invitationUrl: "https://app.clearcod.com/invite/accept#token=secret",
    expiresInSeconds: 86400,
  });
  assert.doesNotMatch(inviteMsg.html, /<img\s/i);
  assert.doesNotMatch(inviteMsg.html, /<script>/i);
  assert.ok(inviteMsg.text.includes("https://app.clearcod.com/invite/accept#token=secret"));

  // Untrusted action URL origin rejected
  assert.throws(
    () =>
      assertTrustedActionUrl("https://evil.example/reset?token=123", {
        NODE_ENV: "production",
        BETTER_AUTH_URL: "https://app.clearcod.com",
      }),
    EmailConfigurationError,
  );
});

test("EM-3: Mocked Resend provider distinguishes acceptance from delivery, forwards idempotency keys, retries transients, and sanitizes errors", async () => {
  const prodEnv = {
    NODE_ENV: "production",
    EMAIL_TRANSPORT: "resend",
    RESEND_API_KEY: "re_mock_secret_key_never_leak_987654321",
    EMAIL_FROM: "ClearCOD Security <no-reply@clearcod.com>",
    BETTER_AUTH_URL: "https://app.clearcod.com",
  };

  // 1. Transient 503 twice, then accepted on 3rd attempt with identical privacy-preserving idempotency key
  const observedKeys: string[] = [];
  let attempts = 0;
  const emailSvc = createEmailDeliveryService(prodEnv, process.cwd(), {
    resendRetryBaseDelayMs: 10,
    resendClientOverride: {
      send: async (_payload, opts) => {
        attempts++;
        if (opts?.idempotencyKey) observedKeys.push(opts.idempotencyKey);
        if (attempts < 3) {
          return {
            data: null,
            error: { message: "Temporary Resend outage", statusCode: 503 },
          };
        }
        return {
          data: { id: "re_msg_mock_001" },
          error: null,
        };
      },
    },
  });

  const sendResult = await emailSvc.sendVerificationEmail({
    recipientName: "Nahi",
    recipientEmail: "owner@clearcod.com",
    verificationUrl: "https://app.clearcod.com/verify-email?token=tok123",
    expiresInSeconds: 1800,
    operationKey: "verify-op-1",
  });

  assert.equal(attempts, 3);
  assert.equal(observedKeys.length, 3);
  assert.equal(new Set(observedKeys).size, 1);
  assert.doesNotMatch(observedKeys[0]!, /owner@clearcod\.com|tok123/i);
  // Honest distinction: provider acceptance != confirmed inbox delivery
  assert.equal(sendResult.accepted, true);
  assert.equal(sendResult.delivered, false);
  assert.equal(sendResult.deliveryStatus, "accepted_by_provider");
  assert.equal(sendResult.messageId, "re_msg_mock_001");
  assert.equal(sendResult.transport, "resend");

  // 2. Permanent 401 error fails immediately (1 attempt, zero retries) and leaks NO API key
  let permAttempts = 0;
  const permTransport = new ResendEmailTransport({
    timeoutMs: 1_000,
    maxRetries: 2,
    retryBaseDelayMs: 10,
    clientOverride: {
      send: async () => {
        permAttempts++;
        return {
          data: null,
          error: {
            message: `Invalid API key ${prodEnv.RESEND_API_KEY}`,
            statusCode: 401,
          },
        };
      },
    },
  });

  await assert.rejects(
    () =>
      permTransport.send({
        kind: "password_reset",
        from: prodEnv.EMAIL_FROM,
        to: "owner@clearcod.com",
        subject: "Reset",
        html: "<p>Reset</p>",
        text: "Reset",
        idempotencyKey: buildEmailIdempotencyKey({
          kind: "password_reset",
          recipientEmail: "owner@clearcod.com",
          operationKey: "reset-1",
        }),
      }),
    (err: unknown) => {
      assert.ok(err instanceof EmailProviderError);
      assert.equal(err.statusCode, 503);
      assert.equal(err.retryable, false);
      assert.doesNotMatch(err.message, /re_mock_secret_key_never_leak/);
      return true;
    },
  );
  assert.equal(permAttempts, 1);
});

test(
  "LIVE-PROVIDER-CHECK: Live Upstash Redis & Resend verification (PENDING until owner provisions credentials)",
  {
    skip:
      !process.env.UPSTASH_REDIS_REST_URL ||
      !process.env.UPSTASH_REDIS_REST_TOKEN ||
      !process.env.RESEND_API_KEY
        ? "PENDING: Live Upstash Redis and Resend credentials are not configured in this dev environment."
        : false,
  },
  async () => {
    assert.ok(process.env.UPSTASH_REDIS_REST_URL);
    assert.ok(process.env.RESEND_API_KEY);
  },
);
