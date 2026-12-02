import assert from "node:assert/strict";
import test from "node:test";

const BASE_URL = process.env.CLEARCOD_TEST_BASE_URL ?? "http://127.0.0.1:3001";

test("LIVE-RL-1: Live /api/auth/request-password-reset resists X-Forwarded-For spoofing, enforces 429 with Retry-After, and prevents account enumeration", async () => {
  const uniqueUnknownEmail = `enum-probe-${Date.now()}@clearcod-nonexistent.test`;
  const spoofedIps = Array.from(
    { length: 12 },
    (_, i) => `203.0.113.${i + 1}`,
  );

  let saw429 = false;
  let retryAfterHeader: string | null = null;

  for (const fakeIp of spoofedIps) {
    const res = await fetch(`${BASE_URL}/api/auth/request-password-reset`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: BASE_URL,
        "x-forwarded-for": fakeIp,
        "x-real-ip": fakeIp,
      },
      body: JSON.stringify({
        email: uniqueUnknownEmail,
        redirectTo: "/reset-password",
      }),
    });

    const bodyText = await res.text();
    assert.doesNotMatch(bodyText, /RESEND_API_KEY|UPSTASH_REDIS_REST_TOKEN|npg_/i);

    if (res.status === 429) {
      saw429 = true;
      retryAfterHeader = res.headers.get("retry-after") ?? res.headers.get("x-retry-after");
      break;
    }

    // Before hitting the rate limit, unknown email gets a generic 200 (no account enumeration)
    assert.equal(res.status, 200);
  }

  assert.equal(
    saw429,
    true,
    "Expected rate limit 429 despite rotating spoofed X-Forwarded-For headers",
  );
  assert.ok(
    retryAfterHeader && Number.parseInt(retryAfterHeader, 10) >= 1,
    `Expected positive Retry-After header on 429, got ${retryAfterHeader}`,
  );
});
