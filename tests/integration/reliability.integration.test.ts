import assert from "node:assert/strict";
import test from "node:test";

import { evaluateSystemReadiness } from "../../src/server/observability/health.ts";
import {
  logStructuredEvent,
  normalizeRoutePath,
  sanitizeLogString,
  type StructuredLogRecord,
} from "../../src/server/observability/logger.ts";
import {
  getMonitoringSnapshot,
  recordApiResponseMetric,
  recordDependencyFailure,
  recordFinancialGatewayError,
  registerAlertHandler,
  resetMonitoringMetrics,
  type AlertEvent,
} from "../../src/server/observability/metrics.ts";
import { evaluateSyntheticImportPolicy } from "../../src/server/services/import-preview-policy.ts";
import { evaluateLegacyAllocationReleasePolicy } from "../../src/server/services/production-release-policy.ts";

const BASE_URL = process.env.CLEARCOD_TEST_BASE_URL ?? "http://127.0.0.1:3001";

function assertMinimalPublicHealthPayload(bodyText: string): void {
  assert.doesNotMatch(bodyText, /neon\.tech|upstash\.io|ep-young-thunder|ep-billowing-glade/i);
  assert.doesNotMatch(bodyText, /postgresql|18\.7|clearcod_app|clearcod_owner/i);
  assert.doesNotMatch(bodyText, /npg_|re_[A-Za-z0-9]{10,}|BETTER_AUTH_SECRET|UPSTASH_REDIS/i);
  assert.doesNotMatch(bodyText, /at\s+\S+\s+\(.*:\d+:\d+\)/);
}

test("REL-1: Live /api/health/live and /api/health/ready return sanitized responses with no-store, request correlation, and 405 on POST", async () => {
  const safeReqId = "rel-12c1-corr-001";
  const liveRes = await fetch(`${BASE_URL}/api/health/live`, {
    headers: { "x-request-id": safeReqId },
  });
  assert.equal(liveRes.status, 200);
  assert.equal(liveRes.headers.get("x-request-id"), safeReqId);
  assert.match(liveRes.headers.get("cache-control") ?? "", /private.*no-store|no-store/i);
  const liveText = await liveRes.text();
  assertMinimalPublicHealthPayload(liveText);
  const liveJson = JSON.parse(liveText) as { status: string; timestamp: string };
  assert.equal(liveJson.status, "alive");
  assert.ok(liveJson.timestamp);

  // Unsafe request ID with CRLF/spaces must be replaced rather than echoed
  const unsafeRes = await fetch(`${BASE_URL}/api/health/live`, {
    headers: { "x-request-id": "bad id with spaces" },
  });
  assert.equal(unsafeRes.status, 200);
  assert.notEqual(unsafeRes.headers.get("x-request-id"), "bad id with spaces");

  // POST rejected with 405
  const postLive = await fetch(`${BASE_URL}/api/health/live`, { method: "POST" });
  assert.equal(postLive.status, 405);

  // Readiness probe
  const readyRes = await fetch(`${BASE_URL}/api/health/ready`);
  assert.equal(readyRes.status, 200);
  assert.match(readyRes.headers.get("cache-control") ?? "", /no-store/i);
  const readyText = await readyRes.text();
  assertMinimalPublicHealthPayload(readyText);
  const readyJson = JSON.parse(readyText) as {
    status: string;
    checks: { database: string; rateLimit: string; email: string };
  };
  assert.equal(readyJson.status, "ready");
  assert.equal(readyJson.checks.database, "ok");
  assert.ok(
    readyJson.checks.rateLimit === "ok" ||
      readyJson.checks.rateLimit === "local_memory",
  );
});

test("REL-2: Readiness fails closed (503) on DB outage, hung timeout, Redis failure, or missing production email config", async () => {
  // 1. DB down -> 503
  const dbDown = await evaluateSystemReadiness({
    env: { NODE_ENV: "development" },
    checkDatabase: async () => false,
  });
  assert.equal(dbDown.httpStatus, 503);
  assert.equal(dbDown.body.status, "not_ready");
  assert.equal(dbDown.body.checks.database, "unavailable");

  // 2. Hung DB exceeds bounded timeout -> 503
  const t0 = Date.now();
  const dbHung = await evaluateSystemReadiness({
    env: { NODE_ENV: "development" },
    timeoutMs: 250,
    checkDatabase: () => new Promise(() => {}),
  });
  const elapsed = Date.now() - t0;
  assert.equal(dbHung.httpStatus, 503);
  assert.ok(elapsed < 1_500, `Expected bounded timeout abort, took ${elapsed}ms`);

  // 3. Redis PING fails when Upstash configured -> 503
  const redisDown = await evaluateSystemReadiness({
    env: {
      NODE_ENV: "production",
      UPSTASH_REDIS_REST_URL: "https://mock.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "mock_token_0123456789abcdef",
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: "re_valid_prod_key_1234567890",
      EMAIL_FROM: "ClearCOD <no-reply@clearcod.com>",
      BETTER_AUTH_URL: "https://app.clearcod.com",
    },
    checkDatabase: async () => true,
    checkRedisPing: async () => false,
  });
  assert.equal(redisDown.httpStatus, 503);
  assert.equal(redisDown.body.checks.rateLimit, "unavailable");

  // 4. Production with unconfigured email -> 503 (without ever sending email)
  const prodEmailMissing = await evaluateSystemReadiness({
    env: {
      NODE_ENV: "production",
      UPSTASH_REDIS_REST_URL: "https://mock.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "mock_token_0123456789abcdef",
      EMAIL_TRANSPORT: "none",
    },
    checkDatabase: async () => true,
    checkRedisPing: async () => true,
  });
  assert.equal(prodEmailMissing.httpStatus, 503);
  assert.equal(prodEmailMissing.body.checks.email, "not_configured");
});

test("REL-3: Structured logger prevents log injection, redacts secrets/PII, and normalizes high-cardinality routes", () => {
  const injected = sanitizeLogString("hello\r\n{\"forged\":true}\tuser@merchant.com npg_secret12345 re_apikey_999999999999");
  assert.doesNotMatch(injected, /[\r\n\t]/);
  assert.doesNotMatch(injected, /user@merchant\.com|npg_secret12345|re_apikey_999999999999/);
  assert.match(injected, /\[REDACTED\]/);

  assert.equal(
    normalizeRoutePath("/api/orders/11111111-1111-4111-8111-111111111111/cancel?secret=123"),
    "/api/orders/:id/cancel",
  );

  const captured: StructuredLogRecord[] = [];
  logStructuredEvent(
    {
      severity: "error",
      event: "gateway_failure\nforged",
      requestId: "req-log-test-1",
      route: "/api/receipts/22222222-2222-4222-8222-222222222222",
      httpStatus: 503,
      durationMs: 42.345,
      errorCategory: "REDIS_TIMEOUT",
      dependency: "redis",
      dependencyAvailable: false,
      metadata: {
        password: "SuperSecretPassword!",
        email: "owner@merchant.com",
        connectionString: "postgresql://user:pass@host/db",
        amountPoisha: "281000",
        safeFlag: true,
      },
    },
    (rec) => captured.push(rec),
  );

  assert.equal(captured.length, 1);
  const rec = captured[0]!;
  assert.equal(rec.route, "/api/receipts/:id");
  assert.doesNotMatch(rec.event, /\n/);
  assert.equal(rec.metadata?.password, "[REDACTED]");
  assert.equal(rec.metadata?.email, "[REDACTED]");
  assert.equal(rec.metadata?.connectionString, "[REDACTED]");
  assert.equal(rec.metadata?.amountPoisha, "[REDACTED]");
  assert.equal(rec.metadata?.safeFlag, true);
});

test("REL-4: Low-cardinality monitoring hooks track 429/503, dependency failures, financial gateway errors, and emit alerts", () => {
  resetMonitoringMetrics();
  const alerts: AlertEvent[] = [];
  const unsubscribe = registerAlertHandler((ev) => alerts.push(ev));

  try {
    recordApiResponseMetric({
      route: "/api/orders/11111111-1111-4111-8111-111111111111",
      status: 200,
      durationMs: 25,
    });
    recordApiResponseMetric({
      route: "/api/orders/22222222-2222-4222-8222-222222222222",
      status: 429,
      durationMs: 5,
    });
    recordApiResponseMetric({
      route: "/api/health/ready",
      status: 503,
      durationMs: 2500,
    });
    recordDependencyFailure("redis", "UPSTASH_SDK_TIMEOUT");
    recordFinancialGatewayError("RECEIPT_OVER_ALLOCATION");

    const snap = getMonitoringSnapshot();
    assert.equal(snap.http429Count, 1);
    assert.equal(snap.http503Count, 1);
    assert.equal(snap.dependencyFailures.redis, 1);
    assert.equal(snap.financialGatewayErrors.RECEIPT_OVER_ALLOCATION, 1);
    // High-cardinality UUIDs collapsed into one normalized route bucket
    assert.equal(snap.routes["/api/orders/:id"]?.count, 2);
    assert.equal(alerts.length, 2);
  } finally {
    unsubscribe();
  }
});

test("REL-5: Production fail-closed safeguards and financial integrity guards remain enforced", () => {
  const sampleOrgId = "11111111-1111-4111-8111-111111111111";
  const synth = evaluateSyntheticImportPolicy({
    nodeEnv: "production",
    enableSyntheticEnvFlag: "true",
    allowedOrgIdsEnv: sampleOrgId,
    organizationId: sampleOrgId,
  });
  assert.equal(synth.allowed, false);

  const legacy = evaluateLegacyAllocationReleasePolicy("production");
  assert.equal(legacy.allowed, false);
});
