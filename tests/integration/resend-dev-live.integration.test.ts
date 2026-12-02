import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import test from "node:test";

import { createEmailDeliveryService } from "../../src/server/email/delivery.ts";
import { ResendEmailTransport } from "../../src/server/email/resend-transport.ts";
import {
  buildEmailIdempotencyKey,
  EmailConfigurationError,
  EmailProviderError,
  resolveEmailTransportPolicy,
} from "../../src/server/email/transport-policy.ts";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

const LIVE_RESEND_KEY = (process.env.RESEND_API_KEY ?? "").trim();
const HAS_LIVE_RESEND = LIVE_RESEND_KEY.startsWith("re_") && LIVE_RESEND_KEY.length >= 20;
const SKIP_REASON = HAS_LIVE_RESEND
  ? false
  : "PENDING: RESEND_API_KEY is not configured in .env.local.";

const RUN_NONCE = randomBytes(6).toString("hex");
const TEST_FROM = "ClearCOD Dev <onboarding@resend.dev>";
const TEST_RECIPIENT = "delivered@resend.dev";
const DEV_BASE_URL = "http://127.0.0.1:3001";

const DEV_RESEND_ENV = {
  NODE_ENV: "development",
  EMAIL_TRANSPORT: "resend",
  RESEND_API_KEY: LIVE_RESEND_KEY,
  EMAIL_FROM: TEST_FROM,
  BETTER_AUTH_URL: DEV_BASE_URL,
  EMAIL_PROVIDER_TIMEOUT_MS: "8000",
} as const;

let firstAcceptedMessageId = "";
const sharedOperationKey = `dev-verify-${RUN_NONCE}`;

test(
  "RESEND-LIVE-1: Real Resend API accepts dev test email (onboarding@resend.dev -> delivered@resend.dev) and honestly distinguishes provider acceptance from real inbox delivery",
  { skip: SKIP_REASON },
  async () => {
    const policy = resolveEmailTransportPolicy(DEV_RESEND_ENV);
    assert.equal(policy.configured, true);
    assert.equal(policy.mode, "resend");

    const svc = createEmailDeliveryService(DEV_RESEND_ENV);
    const result = await svc.sendVerificationEmail({
      recipientName: "ClearCOD Dev Verification",
      recipientEmail: TEST_RECIPIENT,
      verificationUrl: `${DEV_BASE_URL}/verify-email?token=dev-probe-${RUN_NONCE}`,
      expiresInSeconds: 1800,
      operationKey: sharedOperationKey,
    });

    assert.equal(result.accepted, true);
    // Honest distinction: provider acceptance (even to Resend's simulated delivered@resend.dev sink)
    // is NOT claimed as confirmed real-world inbox delivery.
    assert.equal(result.delivered, false);
    assert.equal(result.deliveryStatus, "accepted_by_provider");
    assert.equal(result.transport, "resend");
    assert.ok(result.messageId.length >= 8, "Expected real Resend messageId");
    assert.ok(result.idempotencyKey?.startsWith("clearcod-email_verification-"));
    assert.doesNotMatch(result.idempotencyKey ?? "", /delivered@resend\.dev|dev-probe-/i);

    firstAcceptedMessageId = result.messageId;
  },
);

test(
  "RESEND-LIVE-2: Live Resend API enforces Idempotency-Key deduplication without creating duplicate emails",
  { skip: SKIP_REASON },
  async () => {
    assert.ok(firstAcceptedMessageId, "RESEND-LIVE-1 must have accepted a message first");

    const svc = createEmailDeliveryService(DEV_RESEND_ENV);
    const replay = await svc.sendVerificationEmail({
      recipientName: "ClearCOD Dev Verification",
      recipientEmail: TEST_RECIPIENT,
      verificationUrl: `${DEV_BASE_URL}/verify-email?token=dev-probe-${RUN_NONCE}`,
      expiresInSeconds: 1800,
      operationKey: sharedOperationKey,
    });

    assert.equal(replay.accepted, true);
    assert.equal(replay.delivered, false);
    assert.equal(replay.deliveryStatus, "accepted_by_provider");
    assert.equal(
      replay.messageId,
      firstAcceptedMessageId,
      "Expected Resend to return the exact same messageId for identical Idempotency-Key",
    );
  },
);

test(
  "RESEND-LIVE-3: Live Resend invalid API key fails closed with sanitized 503 EmailProviderError and leaks zero credentials",
  { skip: SKIP_REASON },
  async () => {
    const fakeKey = "re_invalid_clearcod_probe_do_not_leak_000000";
    const badTransport = new ResendEmailTransport({
      apiKey: fakeKey,
      timeoutMs: 8_000,
      maxRetries: 2,
      retryBaseDelayMs: 50,
    });

    await assert.rejects(
      () =>
        badTransport.send({
          kind: "email_verification",
          from: TEST_FROM,
          to: TEST_RECIPIENT,
          subject: "ClearCOD Invalid Key Sanitization Test",
          text: "Test",
          html: "<p>Test</p>",
          idempotencyKey: buildEmailIdempotencyKey({
            kind: "email_verification",
            recipientEmail: TEST_RECIPIENT,
            operationKey: `invalid-key-${RUN_NONCE}`,
          }),
        }),
      (err: unknown) => {
        assert.ok(err instanceof EmailProviderError);
        assert.equal(err.statusCode, 503);
        assert.equal(err.retryable, false);
        assert.doesNotMatch(err.message, /re_invalid_clearcod_probe_do_not_leak_000000/);
        return true;
      },
    );
  },
);

test(
  "RESEND-LIVE-4: Bounded timeout aborts slow provider calls with sanitized 503 EmailProviderError",
  async () => {
    const hungTransport = new ResendEmailTransport({
      timeoutMs: 150,
      maxRetries: 0,
      clientOverride: {
        send: () => new Promise(() => {}),
      },
    });

    await assert.rejects(
      () =>
        hungTransport.send({
          kind: "password_reset",
          from: TEST_FROM,
          to: TEST_RECIPIENT,
          subject: "Timeout Test",
          text: "Timeout Test",
          html: "<p>Timeout Test</p>",
        }),
      (err: unknown) => {
        assert.ok(err instanceof EmailProviderError);
        assert.equal(err.statusCode, 503);
        assert.equal(err.retryable, true);
        return true;
      },
    );
  },
);

test(
  "RESEND-LIVE-5: Production policy still rejects onboarding@resend.dev, .local, loopback URLs, and test-capture even with live RESEND_API_KEY",
  { skip: SKIP_REASON },
  () => {
    // 1. onboarding@resend.dev MUST be rejected in production
    assert.throws(
      () =>
        resolveEmailTransportPolicy({
          NODE_ENV: "production",
          EMAIL_TRANSPORT: "resend",
          RESEND_API_KEY: LIVE_RESEND_KEY,
          EMAIL_FROM: "ClearCOD <onboarding@resend.dev>",
          BETTER_AUTH_URL: "https://app.clearcod.com",
        }),
      EmailConfigurationError,
    );

    // 2. .local sender MUST be rejected in production
    assert.throws(
      () =>
        resolveEmailTransportPolicy({
          NODE_ENV: "production",
          EMAIL_TRANSPORT: "resend",
          RESEND_API_KEY: LIVE_RESEND_KEY,
          EMAIL_FROM: "ClearCOD <no-reply@clearcod.local>",
          BETTER_AUTH_URL: "https://app.clearcod.com",
        }),
      EmailConfigurationError,
    );

    // 3. HTTP / loopback BETTER_AUTH_URL MUST be rejected in production
    assert.throws(
      () =>
        resolveEmailTransportPolicy({
          NODE_ENV: "production",
          EMAIL_TRANSPORT: "resend",
          RESEND_API_KEY: LIVE_RESEND_KEY,
          EMAIL_FROM: "ClearCOD <no-reply@clearcod.com>",
          BETTER_AUTH_URL: "http://127.0.0.1:3001",
        }),
      EmailConfigurationError,
    );

    // 4. test-capture MUST be rejected in production
    assert.throws(
      () =>
        resolveEmailTransportPolicy({
          NODE_ENV: "production",
          EMAIL_TRANSPORT: "test-capture",
          CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT: "true",
          BETTER_AUTH_URL: "http://127.0.0.1:3001",
        }),
      EmailConfigurationError,
    );
  },
);

test(
  "RESEND-PROD-DOMAIN-CHECK: Custom domain SPF/DKIM/DMARC verification and real production inbox delivery",
  {
    skip: "PENDING: Custom domain verification (SPF/DKIM/DMARC) and real production inbox delivery are not yet provisioned.",
  },
  async () => {
    assert.fail("Should remain skipped until custom domain is verified");
  },
);
