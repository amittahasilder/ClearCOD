import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test, { after, before, describe } from "node:test";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

import { createEmailDeliveryService } from "../../src/server/email/delivery.ts";
import {
  EmailConfigurationError,
  EmailServiceUnavailableError,
  preflightEmailDelivery,
  resolveEmailTransportPolicy,
  type CapturedEmailRecord,
} from "../../src/server/email/transport-policy.ts";

const RUNTIME_ENV_FILE = ".env.local";
const EXPECTED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

function readEnvMap(filePath: string): Map<string, string> {
  if (!existsSync(filePath)) {
    throw new Error(`Missing required ${filePath} for authentication tests.`);
  }
  const map = new Map<string, string>();
  const content = readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    map.set(key, val);
  }
  return map;
}

function parseGuardedDevUrl(raw: string, label: string): URL {
  if (!raw) throw new Error(`${label} is missing in ${RUNTIME_ENV_FILE}.`);
  const parsed = new URL(raw);
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(`ABORT: ${label} targets the production endpoint.`);
  }
  if (!parsed.hostname.startsWith(EXPECTED_DEV_PREFIX)) {
    throw new Error(
      `ABORT: ${label} does not target approved dev endpoint ${EXPECTED_DEV_PREFIX}.`,
    );
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error(`ABORT: ${label} must target clearcod database.`);
  }
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed;
}

function extractCookies(response: Response): string {
  const setCookies = response.headers.getSetCookie();
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

function signBetterAuthCookie(token: string, secret: string): string {
  const sig = createHmac("sha256", secret).update(token).digest("base64");
  return `better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}`;
}

function createSignedHs256Jwt(
  payload: Record<string, unknown>,
  secret: string,
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" }),
  ).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(`${header}.${body}`)
    .digest("base64url");
  return `${header}.${body}.${signature}`;
}

function readCapturedEmails(captureFilePath: string): CapturedEmailRecord[] {
  if (!existsSync(captureFilePath)) {
    return [];
  }
  const raw = readFileSync(captureFilePath, "utf8");
  const records: CapturedEmailRecord[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    records.push(JSON.parse(trimmed) as CapturedEmailRecord);
  }
  return records;
}

async function waitForCapturedEmail(
  captureFilePath: string,
  predicate: (record: CapturedEmailRecord) => boolean,
  timeoutMs = 5_000,
): Promise<CapturedEmailRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const matches = readCapturedEmails(captureFilePath).filter(predicate);
    if (matches.length > 0) {
      return matches[matches.length - 1]!;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for captured email in isolated test transport.");
}

describe("ClearCOD Live Authentication, Email Verification & Password Recovery Tests (dev-migration-test)", () => {
  const runHex = randomBytes(4).toString("hex");
  const syntheticEmail = `auth-qa-${Date.now()}-${runHex}@synthetic.clearcod.invalid`;
  const syntheticName = `Synthetic QA User ${runHex}`;
  const initialPassword = `ClearCod!Init${randomBytes(5).toString("hex")}9`;
  const resetPassword1 = `ClearCod!Reset1${randomBytes(5).toString("hex")}7`;
  const concurrentPwdA = `ClearCod!RaceA${randomBytes(5).toString("hex")}3`;
  const concurrentPwdB = `ClearCod!RaceB${randomBytes(5).toString("hex")}5`;
  const unverifiedCheckEmail = `auth-unver-${Date.now()}-${runHex}@synthetic.clearcod.invalid`;
  const unknownEmail = `auth-unknown-${Date.now()}-${runHex}@synthetic.clearcod.invalid`;

  let baseUrl!: string;
  let authSecret!: string;
  let captureFilePath!: string;
  let authDbClient!: Client;
  let appDbClient!: Client;
  let registeredUserId: string | null = null;
  let capturedVerificationUrl: string | null = null;

  before(async () => {
    const env = readEnvMap(RUNTIME_ENV_FILE);
    const authDbUrl = parseGuardedDevUrl(
      env.get("AUTH_DATABASE_URL") ?? "",
      "AUTH_DATABASE_URL",
    );
    const appDbUrl = parseGuardedDevUrl(
      env.get("DATABASE_URL") ?? "",
      "DATABASE_URL",
    );

    authSecret = (env.get("BETTER_AUTH_SECRET") ?? "").trim();
    assert.ok(authSecret.length >= 32, "BETTER_AUTH_SECRET must be >= 32 chars");

    const rawBaseUrl = (env.get("BETTER_AUTH_URL") ?? "").trim();
    assert.ok(rawBaseUrl, "BETTER_AUTH_URL is missing in .env.local.");
    const parsedBase = new URL(rawBaseUrl);
    assert.ok(
      parsedBase.hostname === "127.0.0.1" || parsedBase.hostname === "localhost",
      "BETTER_AUTH_URL must point to a local loopback address",
    );
    baseUrl = parsedBase.origin;

    const emailPolicy = resolveEmailTransportPolicy({
      NODE_ENV: "development",
      EMAIL_TRANSPORT: env.get("EMAIL_TRANSPORT"),
      CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT: env.get(
        "CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT",
      ),
      EMAIL_FROM: env.get("EMAIL_FROM"),
      BETTER_AUTH_URL: baseUrl,
      CLEARCOD_TEST_EMAIL_CAPTURE_FILE: env.get(
        "CLEARCOD_TEST_EMAIL_CAPTURE_FILE",
      ),
    });
    assert.equal(emailPolicy.configured, true);
    assert.equal(emailPolicy.mode, "test-capture");
    assert.ok(emailPolicy.captureFilePath);
    captureFilePath = emailPolicy.captureFilePath;

    // Confirm local server is reachable before executing HTTP auth checks
    let healthRes: Response;
    try {
      healthRes = await fetch(`${baseUrl}/login`, { redirect: "manual" });
    } catch {
      throw new Error(
        `Local Next.js server is not reachable at ${baseUrl}. Start the loopback dev server before running npm.cmd run test:auth.`,
      );
    }
    assert.equal(healthRes.status, 200, `Expected 200 on ${baseUrl}/login`);

    for (const uiRoute of [
      "/register",
      "/verify-email",
      "/forgot-password",
      "/reset-password",
    ]) {
      const uiRes = await fetch(`${baseUrl}${uiRoute}`, { redirect: "manual" });
      assert.equal(uiRes.status, 200, `Expected 200 on ${baseUrl}${uiRoute}`);
    }

    authDbClient = new Client({
      connectionString: authDbUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });
    appDbClient = new Client({
      connectionString: appDbUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });
    await Promise.all([authDbClient.connect(), appDbClient.connect()]);

    for (const [label, c] of [
      ["authDbClient", authDbClient],
      ["appDbClient", appDbClient],
    ] as const) {
      const stream = (
        c as unknown as { connection?: { stream?: Partial<TLSSocket> } }
      ).connection?.stream;
      assert.equal(Boolean(stream?.encrypted), true, `${label} TLS encrypted`);
      assert.equal(Boolean(stream?.authorized), true, `${label} TLS authorized`);
    }

    // Clear loopback rate-limit buckets for this clean integration run
    await authDbClient.query(`DELETE FROM auth."rate_limit"`);
  });

  after(async () => {
    // Strip synthetic emails from this run out of the local capture file
    if (captureFilePath && existsSync(captureFilePath)) {
      const remaining = readCapturedEmails(captureFilePath).filter(
        (r) => !r.to.includes(runHex),
      );
      writeFileSync(
        captureFilePath,
        remaining.map((r) => JSON.stringify(r)).join("\n") +
          (remaining.length ? "\n" : ""),
        "utf8",
      );
    }

    await Promise.all([
      authDbClient?.end().catch(() => {}),
      appDbClient?.end().catch(() => {}),
    ]);
  });

  test("AUTH-ROLE-1: clearcod_auth is strictly isolated from public financial tables and clearcod_app cannot read auth tables", async () => {
    const authWho = await authDbClient.query<{
      u: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT current_user AS u, rolsuper, rolbypassrls
         FROM pg_roles WHERE rolname = current_user`,
    );
    assert.equal(authWho.rows[0]?.u, "clearcod_auth");
    assert.equal(authWho.rows[0]?.rolsuper, false);
    assert.equal(authWho.rows[0]?.rolbypassrls, false);

    const memberships = await authDbClient.query(
      `SELECT r.rolname
         FROM pg_auth_members m
         JOIN pg_roles r ON r.oid = m.roleid
         JOIN pg_roles u ON u.oid = m.member
        WHERE u.rolname = 'clearcod_auth'`,
    );
    assert.equal(memberships.rows.length, 0);

    const owned = await authDbClient.query(
      "SELECT tablename FROM pg_tables WHERE tableowner = 'clearcod_auth'",
    );
    assert.equal(owned.rows.length, 0);

    for (const forbidden of [
      "public.users",
      "public.organizations",
      "public.orders",
      "public.shipments",
      "public.settlement_batches",
      "public.receipts",
      "public.receipt_allocations",
      "public.audit_logs",
      "drizzle.__drizzle_migrations",
    ]) {
      await assert.rejects(
        () => authDbClient.query(`SELECT 1 FROM ${forbidden} LIMIT 1`),
        (err: unknown) => (err as { code?: string })?.code === "42501",
        `clearcod_auth must be denied access to ${forbidden}`,
      );
    }

    for (const authTable of [
      'auth."user"',
      'auth."session"',
      'auth."account"',
      'auth."verification"',
      'auth."rate_limit"',
    ]) {
      await assert.rejects(
        () => appDbClient.query(`SELECT 1 FROM ${authTable} LIMIT 1`),
        (err: unknown) => (err as { code?: string })?.code === "42501",
        `clearcod_app must be denied access to ${authTable}`,
      );
    }
  });

  test("AUTH-EMAIL-POLICY-1: test email transport cannot be enabled in production and missing config fails closed (503)", async () => {
    assert.throws(
      () =>
        resolveEmailTransportPolicy({
          NODE_ENV: "production",
          EMAIL_TRANSPORT: "test-capture",
          CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT: "true",
          BETTER_AUTH_URL: baseUrl,
        }),
      EmailConfigurationError,
    );

    const prodPreflight = preflightEmailDelivery("/api/auth/request-password-reset", {
      NODE_ENV: "production",
      EMAIL_TRANSPORT: "test-capture",
      CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT: "true",
      BETTER_AUTH_URL: baseUrl,
    });
    assert.equal(prodPreflight.ok, false);
    if (!prodPreflight.ok) {
      assert.equal(prodPreflight.status, 503);
    }

    const missingEnv = {
      NODE_ENV: "development",
      EMAIL_TRANSPORT: "none",
      BETTER_AUTH_URL: baseUrl,
    };
    for (const endpoint of [
      "/api/auth/sign-up/email",
      "/api/auth/send-verification-email",
      "/api/auth/request-password-reset",
    ]) {
      const check = preflightEmailDelivery(endpoint, missingEnv);
      assert.equal(check.ok, false);
      if (!check.ok) {
        assert.equal(check.status, 503);
        assert.equal(check.code, "EMAIL_SERVICE_UNAVAILABLE");
      }
    }

    const unconfiguredService = createEmailDeliveryService(missingEnv);
    await assert.rejects(
      () =>
        unconfiguredService.sendPasswordResetEmail({
          recipientName: syntheticName,
          recipientEmail: syntheticEmail,
          resetUrl: `${baseUrl}/api/auth/reset-password/example?callbackURL=%2Freset-password`,
          expiresInSeconds: 1800,
        }),
      EmailServiceUnavailableError,
    );
  });

  test("AUTH-REG-1: rejects invalid email and weak passwords on registration", async () => {
    const badEmailRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
      },
      body: JSON.stringify({
        name: syntheticName,
        email: "invalid-email-format",
        password: initialPassword,
      }),
    });
    assert.equal(badEmailRes.status, 400);

    const weakPwdRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
      },
      body: JSON.stringify({
        name: syntheticName,
        email: `weak-${runHex}@synthetic.clearcod.invalid`,
        password: "weakpassword",
      }),
    });
    assert.equal(weakPwdRes.status, 400);
  });

  test("AUTH-REG-2: registration creates an unverified account without auto-session, hashes password, and captures verification email", async () => {
    const res = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
      },
      body: JSON.stringify({
        name: syntheticName,
        email: syntheticEmail,
        password: initialPassword,
        callbackURL: "/verify-email?verified=1",
      }),
    });
    assert.equal(res.status, 200);

    // Must NOT create an unverified session cookie
    const sessionCookies = res.headers
      .getSetCookie()
      .filter((c) => c.toLowerCase().includes("session_token"));
    assert.equal(sessionCookies.length, 0);

    const body = (await res.json()) as {
      token?: string | null;
      user?: { id?: string; email?: string; emailVerified?: boolean };
    };
    assert.equal(body.token, null);
    assert.equal(body.user?.email, syntheticEmail);
    assert.equal(body.user?.emailVerified, false);
    assert.ok(body.user?.id);
    registeredUserId = body.user.id;

    // Verify stored password in auth.account is salted scrypt hash (never plaintext)
    const acctRes = await authDbClient.query<{ password: string | null }>(
      `SELECT password FROM auth."account" WHERE user_id = $1 AND provider_id = 'credential'`,
      [registeredUserId],
    );
    assert.equal(acctRes.rows.length, 1);
    const storedHash = acctRes.rows[0]?.password ?? "";
    assert.ok(storedHash.length > 40);
    assert.notEqual(storedHash, initialPassword);
    assert.equal(storedHash.includes(initialPassword), false);
    assert.ok(storedHash.includes(":"));

    // Verify isolated test transport captured the verification email
    const captured = await waitForCapturedEmail(
      captureFilePath,
      (r) => r.kind === "email_verification" && r.to === syntheticEmail,
    );
    assert.ok(captured.actionUrl);
    assert.ok(captured.actionUrl.startsWith(`${baseUrl}/api/auth/verify-email?`));
    capturedVerificationUrl = captured.actionUrl;
  });

  test("AUTH-REG-3: duplicate registration prevents enumeration without creating a second account or session", async () => {
    const beforeCapturedCount = readCapturedEmails(captureFilePath).filter(
      (r) => r.kind === "email_verification" && r.to === syntheticEmail,
    ).length;

    const dupRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
      },
      body: JSON.stringify({
        name: syntheticName,
        email: syntheticEmail,
        password: initialPassword,
      }),
    });
    // Better Auth returns generic anti-enumeration response with token: null and no session cookie
    assert.ok(
      dupRes.status === 200 || dupRes.status === 400 || dupRes.status === 422,
      `Unexpected duplicate registration status ${dupRes.status}`,
    );
    const sessionCookies = dupRes.headers
      .getSetCookie()
      .filter((c) => c.toLowerCase().includes("session_token"));
    assert.equal(sessionCookies.length, 0);

    const countRes = await authDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM auth."user" WHERE lower(email) = lower($1)`,
      [syntheticEmail],
    );
    assert.equal(countRes.rows[0]?.cnt, 1);

    const afterCapturedCount = readCapturedEmails(captureFilePath).filter(
      (r) => r.kind === "email_verification" && r.to === syntheticEmail,
    ).length;
    assert.equal(afterCapturedCount, beforeCapturedCount);
  });

  test("AUTH-VERIFY-1: unverified user cannot log in and previously created unverified sessions cannot access /account", async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
      },
      body: JSON.stringify({
        email: syntheticEmail,
        password: initialPassword,
      }),
    });
    assert.equal(loginRes.status, 403);
    const errBody = (await loginRes.json()) as { code?: string };
    assert.equal(errBody.code, "EMAIL_NOT_VERIFIED");
    const sessionCookies = loginRes.headers
      .getSetCookie()
      .filter((c) => c.toLowerCase().includes("session_token"));
    assert.equal(sessionCookies.length, 0);

    // Simulate a previously created session row in auth."session" for this unverified user
    assert.ok(registeredUserId);
    const preExistingSessionId = `pre-unver-sess-${runHex}`;
    const preExistingToken = `pre-unver-tok-${randomBytes(16).toString("hex")}`;
    await authDbClient.query(
      `INSERT INTO auth."session" (id, token, user_id, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 day')`,
      [preExistingSessionId, preExistingToken, registeredUserId],
    );

    const signedCookie = signBetterAuthCookie(preExistingToken, authSecret);

    // Confirm Better Auth recognizes the raw session row as unverified
    const sessApi = await fetch(`${baseUrl}/api/auth/get-session`, {
      headers: { cookie: signedCookie },
    });
    const sessJson = (await sessApi.json()) as {
      user?: { emailVerified?: boolean };
    };
    assert.equal(sessJson?.user?.emailVerified, false);

    // Protected /account MUST reject the unverified session with a 307 redirect to /verify-email
    const accountRes = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: { cookie: signedCookie },
    });
    assert.ok(
      accountRes.status === 307 || accountRes.status === 302,
      `Expected redirect on /account for unverified session, got ${accountRes.status}`,
    );
    assert.match(accountRes.headers.get("location") ?? "", /\/verify-email/);

    // Clean up simulated pre-existing session
    await authDbClient.query(`DELETE FROM auth."session" WHERE id = $1`, [
      preExistingSessionId,
    ]);
  });

  test("AUTH-VERIFY-2: invalid and expired verification tokens are rejected and leave account unverified", async () => {
    // Register a separate unverified account to test expired/invalid tokens cleanly
    const regRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name: `Unverified Check ${runHex}`,
        email: unverifiedCheckEmail,
        password: initialPassword,
      }),
    });
    assert.equal(regRes.status, 200);
    const regBody = (await regRes.json()) as { user?: { id?: string } };
    assert.ok(regBody.user?.id);

    // 1. Invalid token without callbackURL returns 401
    const invalidApiRes = await fetch(
      `${baseUrl}/api/auth/verify-email?token=not-a-valid-jwt-token`,
      { redirect: "manual" },
    );
    assert.equal(invalidApiRes.status, 401);

    // 2. Invalid token with callbackURL redirects with ?error=INVALID_TOKEN
    const invalidCbRes = await fetch(
      `${baseUrl}/api/auth/verify-email?token=not-a-valid-jwt-token&callbackURL=${encodeURIComponent("/verify-email?verified=1")}`,
      { redirect: "manual" },
    );
    assert.equal(invalidCbRes.status, 302);
    assert.match(invalidCbRes.headers.get("location") ?? "", /error=INVALID_TOKEN/);

    // 3. Expired HS256 JWT token signed with server secret is rejected with TOKEN_EXPIRED
    const expiredJwt = createSignedHs256Jwt(
      {
        email: unverifiedCheckEmail,
        userId: regBody.user.id,
        iat: Math.floor(Date.now() / 1000) - 7200,
        exp: Math.floor(Date.now() / 1000) - 3600,
      },
      authSecret,
    );

    const expiredApiRes = await fetch(
      `${baseUrl}/api/auth/verify-email?token=${encodeURIComponent(expiredJwt)}`,
      { redirect: "manual" },
    );
    assert.equal(expiredApiRes.status, 401);
    const expiredJson = (await expiredApiRes.json()) as { code?: string };
    assert.equal(expiredJson.code, "TOKEN_EXPIRED");

    const expiredCbRes = await fetch(
      `${baseUrl}/api/auth/verify-email?token=${encodeURIComponent(expiredJwt)}&callbackURL=${encodeURIComponent("/verify-email?verified=1")}`,
      { redirect: "manual" },
    );
    assert.equal(expiredCbRes.status, 302);
    assert.match(expiredCbRes.headers.get("location") ?? "", /error=TOKEN_EXPIRED/);

    // Account MUST remain unverified in DB
    const dbUser = await authDbClient.query<{ email_verified: boolean }>(
      `SELECT email_verified FROM auth."user" WHERE id = $1`,
      [regBody.user.id],
    );
    assert.equal(dbUser.rows[0]?.email_verified, false);
  });

  test("AUTH-VERIFY-3: valid captured verification link verifies only the intended account", async () => {
    assert.ok(capturedVerificationUrl);
    assert.ok(registeredUserId);

    const verifyRes = await fetch(capturedVerificationUrl, {
      redirect: "manual",
    });
    assert.equal(verifyRes.status, 302);
    const location = verifyRes.headers.get("location") ?? "";
    assert.match(location, /\/verify-email\?verified=1/);
    assert.equal(location.includes("error="), false);

    // Intended account is now verified; the separate unverified account remains unverified
    const verifiedCheck = await authDbClient.query<{
      email: string;
      email_verified: boolean;
    }>(
      `SELECT email, email_verified FROM auth."user" WHERE email IN ($1, $2)`,
      [syntheticEmail, unverifiedCheckEmail],
    );
    const byEmail = new Map(
      verifiedCheck.rows.map((r) => [r.email, r.email_verified]),
    );
    assert.equal(byEmail.get(syntheticEmail), true);
    assert.equal(byEmail.get(unverifiedCheckEmail), false);
  });

  test("AUTH-VERIFY-4: resend verification email enforces database-backed rate limits (429)", async () => {
    await authDbClient.query(
      `DELETE FROM auth."rate_limit" WHERE key LIKE '%send-verification-email%'`,
    );

    const statuses: number[] = [];
    let retryAfterHeader: string | null = null;
    for (let i = 0; i < 4; i++) {
      const res = await fetch(`${baseUrl}/api/auth/send-verification-email`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
        },
        body: JSON.stringify({
          email: unverifiedCheckEmail,
          callbackURL: "/verify-email?verified=1",
        }),
      });
      statuses.push(res.status);
      if (res.status === 429) {
        retryAfterHeader = res.headers.get("x-retry-after");
      }
    }

    assert.deepEqual(statuses.slice(0, 3), [200, 200, 200]);
    assert.equal(statuses[3], 429);
    assert.ok(retryAfterHeader && Number(retryAfterHeader) > 0);
  });

  test("AUTH-LOGIN-1: rejects wrong password with generic 401 response and sets no session cookie", async () => {
    const res = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
      },
      body: JSON.stringify({
        email: syntheticEmail,
        password: "WrongPassword999!",
      }),
    });
    assert.equal(res.status, 401);
    const sessionCookies = res.headers
      .getSetCookie()
      .filter((c) => c.toLowerCase().includes("session_token"));
    assert.equal(sessionCookies.length, 0);
  });

  test("AUTH-CSRF-1: rejects untrusted Origin headers and untrusted callback/redirect destinations", async () => {
    const badOrigin = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil-untrusted.example.com",
      },
      body: JSON.stringify({
        email: syntheticEmail,
        password: initialPassword,
      }),
    });
    assert.equal(badOrigin.status, 403);

    // Untrusted callbackURL on sign-up
    const badSignUpCb = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name: "Callback Guard Test",
        email: `cb-guard-${runHex}@synthetic.clearcod.invalid`,
        password: initialPassword,
        callbackURL: "https://evil-untrusted.example.com/steal",
      }),
    });
    assert.equal(badSignUpCb.status, 403);

    // Untrusted protocol-relative callbackURL on send-verification-email
    const badVerifyResendCb = await fetch(
      `${baseUrl}/api/auth/send-verification-email`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl },
        body: JSON.stringify({
          email: unverifiedCheckEmail,
          callbackURL: "//evil-untrusted.example.com/steal",
        }),
      },
    );
    assert.equal(badVerifyResendCb.status, 403);

    // Untrusted callbackURL on GET /verify-email
    const badVerifyGetCb = await fetch(
      `${baseUrl}/api/auth/verify-email?token=abc&callbackURL=${encodeURIComponent("https://evil-untrusted.example.com")}`,
      { redirect: "manual" },
    );
    assert.equal(badVerifyGetCb.status, 403);

    // Untrusted redirectTo on request-password-reset
    const badResetRedirect = await fetch(
      `${baseUrl}/api/auth/request-password-reset`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl },
        body: JSON.stringify({
          email: syntheticEmail,
          redirectTo: "https://evil-untrusted.example.com/reset",
        }),
      },
    );
    assert.equal(badResetRedirect.status, 403);

    // Untrusted callbackURL on GET /reset-password/:token
    const badResetCallback = await fetch(
      `${baseUrl}/api/auth/reset-password/some-token?callbackURL=${encodeURIComponent("//evil-untrusted.example.com/reset")}`,
      { redirect: "manual" },
    );
    assert.equal(badResetCallback.status, 403);
  });

  test("AUTH-PROTECT-1: unauthenticated and forged-cookie requests to /account are redirected to /login", async () => {
    const noCookieRes = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
    });
    assert.ok(noCookieRes.status === 307 || noCookieRes.status === 302);
    assert.match(noCookieRes.headers.get("location") ?? "", /\/login/);

    const forgedCookieRes = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: {
        cookie: "better-auth.session_token=forged.invalid.token.value",
      },
    });
    assert.ok(forgedCookieRes.status === 307 || forgedCookieRes.status === 302);
    assert.match(forgedCookieRes.headers.get("location") ?? "", /\/login/);

    const forgedSessionApi = await fetch(`${baseUrl}/api/auth/get-session`, {
      headers: {
        cookie: "better-auth.session_token=forged.invalid.token.value",
      },
    });
    assert.equal(await forgedSessionApi.json(), null);
  });

  test("AUTH-LOGIN-2 & AUTH-LOGOUT-1: verified user login persists session, renders /account, rejects expired session, and logout invalidates session", async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        password: initialPassword,
      }),
    });
    assert.equal(loginRes.status, 200);
    const setCookies = loginRes.headers.getSetCookie();
    const sessionSetCookie = setCookies.find((c) =>
      c.toLowerCase().includes("session_token"),
    );
    assert.ok(sessionSetCookie);
    assert.match(sessionSetCookie, /HttpOnly/i);
    assert.match(sessionSetCookie, /SameSite=Lax/i);

    const cookieHeader = extractCookies(loginRes);
    const sessRes = await fetch(`${baseUrl}/api/auth/get-session`, {
      headers: { cookie: cookieHeader },
    });
    assert.equal(sessRes.status, 200);
    const sessData = (await sessRes.json()) as {
      user?: { email?: string; emailVerified?: boolean };
      session?: { id?: string };
    };
    assert.equal(sessData?.user?.email, syntheticEmail);
    assert.equal(sessData?.user?.emailVerified, true);
    assert.ok(sessData?.session?.id);

    const accountRes = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: { cookie: cookieHeader },
    });
    assert.equal(accountRes.status, 200);
    const accountHtml = await accountRes.text();
    assert.ok(accountHtml.includes(syntheticEmail));
    assert.ok(accountHtml.includes("Verified"));

    // Logout invalidates the session in DB
    const logoutRes = await fetch(`${baseUrl}/api/auth/sign-out`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: cookieHeader,
      },
      body: "{}",
    });
    assert.equal(logoutRes.status, 200);

    const afterLogoutApi = await fetch(`${baseUrl}/api/auth/get-session`, {
      headers: { cookie: cookieHeader },
    });
    assert.equal(await afterLogoutApi.json(), null);

    const afterLogoutAccount = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: { cookie: cookieHeader },
    });
    assert.ok(
      afterLogoutAccount.status === 307 || afterLogoutAccount.status === 302,
    );

    // Expire a live session directly in DB and confirm rejection
    const login2 = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        password: initialPassword,
      }),
    });
    assert.equal(login2.status, 200);
    const cookie2 = extractCookies(login2);
    const sess2 = (await (
      await fetch(`${baseUrl}/api/auth/get-session`, {
        headers: { cookie: cookie2 },
      })
    ).json()) as { session?: { id?: string } };
    assert.ok(sess2?.session?.id);

    await authDbClient.query(
      `UPDATE auth."session" SET expires_at = now() - interval '1 hour' WHERE id = $1`,
      [sess2.session.id],
    );

    const expiredApi = await fetch(`${baseUrl}/api/auth/get-session`, {
      headers: { cookie: cookie2 },
    });
    assert.equal(await expiredApi.json(), null);

    const expiredAccount = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: { cookie: cookie2 },
    });
    assert.ok(
      expiredAccount.status === 307 || expiredAccount.status === 302,
    );
  });

  test("AUTH-RESET-1: password reset returns identical generic response for unknown and known emails without emailing unknown accounts", async () => {
    const unknownRes = await fetch(
      `${baseUrl}/api/auth/request-password-reset`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl },
        body: JSON.stringify({
          email: unknownEmail,
          redirectTo: "/reset-password",
        }),
      },
    );
    assert.equal(unknownRes.status, 200);
    const unknownJson = (await unknownRes.json()) as {
      status?: boolean;
      message?: string;
    };

    const knownRes = await fetch(`${baseUrl}/api/auth/request-password-reset`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        redirectTo: "/reset-password",
      }),
    });
    assert.equal(knownRes.status, 200);
    const knownJson = (await knownRes.json()) as {
      status?: boolean;
      message?: string;
    };

    assert.deepEqual(unknownJson, knownJson);

    // Known account receives reset email; unknown account receives zero emails
    const capturedReset = await waitForCapturedEmail(
      captureFilePath,
      (r) => r.kind === "password_reset" && r.to === syntheticEmail,
    );
    assert.ok(capturedReset.actionUrl);
    assert.ok(
      capturedReset.actionUrl.startsWith(`${baseUrl}/api/auth/reset-password/`),
    );

    const unknownEmailsCaptured = readCapturedEmails(captureFilePath).filter(
      (r) => r.to === unknownEmail,
    );
    assert.equal(unknownEmailsCaptured.length, 0);
  });

  test("AUTH-RESET-2: rejects invalid reset tokens, expired reset tokens, and weak new passwords", async () => {
    // 1. Weak password rejected by server-side validation
    const weakReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        token: "non-existent-token",
        newPassword: "weak",
      }),
    });
    assert.equal(weakReset.status, 400);

    // 2. Invalid token rejected
    const invalidReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        token: "invalid-reset-token-value",
        newPassword: resetPassword1,
      }),
    });
    assert.equal(invalidReset.status, 400);

    // 3. Expire the captured reset token in auth."verification" and confirm rejection
    const latestReset = await waitForCapturedEmail(
      captureFilePath,
      (r) => r.kind === "password_reset" && r.to === syntheticEmail,
    );
    const resetCallbackUrl = new URL(latestReset.actionUrl!);
    const expiredToken = resetCallbackUrl.pathname.split("/").pop()!;
    assert.ok(expiredToken);

    await authDbClient.query(
      `UPDATE auth."verification"
          SET expires_at = now() - interval '15 minutes'
        WHERE identifier = $1`,
      [`reset-password:${expiredToken}`],
    );

    const expiredCallbackRes = await fetch(latestReset.actionUrl!, {
      redirect: "manual",
    });
    assert.equal(expiredCallbackRes.status, 302);
    assert.match(
      expiredCallbackRes.headers.get("location") ?? "",
      /error=INVALID_TOKEN/,
    );

    const expiredSubmitRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        token: expiredToken,
        newPassword: resetPassword1,
      }),
    });
    assert.equal(expiredSubmitRes.status, 400);
  });

  test("AUTH-RESET-3: successful password reset revokes all existing sessions, invalidates old password, enables new password, and blocks token reuse", async () => {
    assert.ok(registeredUserId);

    // Create TWO separate active sessions before resetting password
    const loginA = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        password: initialPassword,
      }),
    });
    const loginB = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        password: initialPassword,
      }),
    });
    assert.equal(loginA.status, 200);
    assert.equal(loginB.status, 200);
    const cookieA = extractCookies(loginA);
    const cookieB = extractCookies(loginB);

    const activeSessionsBefore = await authDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM auth."session" WHERE user_id = $1 AND expires_at > now()`,
      [registeredUserId],
    );
    assert.ok((activeSessionsBefore.rows[0]?.cnt ?? 0) >= 2);

    const beforeResetCount = readCapturedEmails(captureFilePath).filter(
      (r) => r.kind === "password_reset" && r.to === syntheticEmail,
    ).length;

    // Request a fresh password reset token
    const reqRes = await fetch(`${baseUrl}/api/auth/request-password-reset`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        redirectTo: "/reset-password",
      }),
    });
    assert.equal(reqRes.status, 200);

    let freshResetRecord!: CapturedEmailRecord;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const all = readCapturedEmails(captureFilePath).filter(
        (r) => r.kind === "password_reset" && r.to === syntheticEmail,
      );
      if (all.length > beforeResetCount) {
        freshResetRecord = all[all.length - 1]!;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(freshResetRecord?.actionUrl);

    // Follow official callback endpoint -> redirects to /reset-password?token=...
    const cbRes = await fetch(freshResetRecord.actionUrl, {
      redirect: "manual",
    });
    assert.equal(cbRes.status, 302);
    const cbLocation = cbRes.headers.get("location") ?? "";
    const parsedLocation = new URL(cbLocation, baseUrl);
    assert.equal(parsedLocation.pathname, "/reset-password");
    const validToken = parsedLocation.searchParams.get("token");
    assert.ok(validToken);

    // Submit the password reset
    const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        token: validToken,
        newPassword: resetPassword1,
      }),
    });
    assert.equal(resetRes.status, 200);

    // 1. ALL existing sessions must be revoked in DB and rejected by API + /account
    const remainingSessions = await authDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM auth."session" WHERE user_id = $1`,
      [registeredUserId],
    );
    assert.equal(remainingSessions.rows[0]?.cnt, 0);

    for (const oldCookie of [cookieA, cookieB]) {
      const apiCheck = await fetch(`${baseUrl}/api/auth/get-session`, {
        headers: { cookie: oldCookie },
      });
      assert.equal(await apiCheck.json(), null);

      const pageCheck = await fetch(`${baseUrl}/account`, {
        redirect: "manual",
        headers: { cookie: oldCookie },
      });
      assert.ok(pageCheck.status === 307 || pageCheck.status === 302);
    }

    // 2. Used reset token cannot be reused
    const reuseRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        token: validToken,
        newPassword: concurrentPwdA,
      }),
    });
    assert.equal(reuseRes.status, 400);

    // 3. Old password is rejected
    const oldPwdLogin = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        password: initialPassword,
      }),
    });
    assert.equal(oldPwdLogin.status, 401);

    // 4. New password works and grants access to /account
    const newPwdLogin = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        password: resetPassword1,
      }),
    });
    assert.equal(newPwdLogin.status, 200);
    const newCookie = extractCookies(newPwdLogin);
    const newAccountRes = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: { cookie: newCookie },
    });
    assert.equal(newAccountRes.status, 200);

    // 5. Security notification email was captured
    const notifyRecord = await waitForCapturedEmail(
      captureFilePath,
      (r) => r.kind === "password_changed" && r.to === syntheticEmail,
    );
    assert.equal(notifyRecord.kind, "password_changed");
  });

  test("AUTH-RESET-4: concurrent password reset attempts with the same token cannot both succeed", async () => {
    await authDbClient.query(
      `DELETE FROM auth."rate_limit" WHERE key LIKE '%request-password-reset%' OR key LIKE '%reset-password%' OR key LIKE '%sign-in/email%'`,
    );

    const beforeCount = readCapturedEmails(captureFilePath).filter(
      (r) => r.kind === "password_reset" && r.to === syntheticEmail,
    ).length;

    const reqRes = await fetch(`${baseUrl}/api/auth/request-password-reset`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        redirectTo: "/reset-password",
      }),
    });
    assert.equal(reqRes.status, 200);

    let raceRecord!: CapturedEmailRecord;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const all = readCapturedEmails(captureFilePath).filter(
        (r) => r.kind === "password_reset" && r.to === syntheticEmail,
      );
      if (all.length > beforeCount) {
        raceRecord = all[all.length - 1]!;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(raceRecord?.actionUrl);

    const cbRes = await fetch(raceRecord.actionUrl, { redirect: "manual" });
    const parsedLocation = new URL(cbRes.headers.get("location") ?? "", baseUrl);
    const sharedToken = parsedLocation.searchParams.get("token");
    assert.ok(sharedToken);

    // Fire TWO simultaneous reset attempts with the exact same single-use token
    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/auth/reset-password`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl },
        body: JSON.stringify({
          token: sharedToken,
          newPassword: concurrentPwdA,
        }),
      }),
      fetch(`${baseUrl}/api/auth/reset-password`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl },
        body: JSON.stringify({
          token: sharedToken,
          newPassword: concurrentPwdB,
        }),
      }),
    ]);

    const sortedStatuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(
      sortedStatuses,
      [200, 400],
      `Expected exactly one 200 and one 400 under concurrent token redemption, got [${resA.status}, ${resB.status}]`,
    );

    const winningPassword =
      resA.status === 200 ? concurrentPwdA : concurrentPwdB;
    const losingPassword =
      resA.status === 200 ? concurrentPwdB : concurrentPwdA;

    const winLogin = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        password: winningPassword,
      }),
    });
    assert.equal(winLogin.status, 200);

    const loseLogin = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        email: syntheticEmail,
        password: losingPassword,
      }),
    });
    assert.equal(loseLogin.status, 401);
  });

  test("AUTH-RATE-1: database-backed rate limiting persists counters in auth.rate_limit", async () => {
    const rlRes = await authDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM auth."rate_limit"`,
    );
    assert.ok(
      (rlRes.rows[0]?.cnt ?? 0) >= 1,
      "Expected auth.rate_limit to record database-backed rate-limit entries",
    );
  });
});
