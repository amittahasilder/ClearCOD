import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test, { after, before, describe } from "node:test";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

import {
  resolveEmailTransportPolicy,
  type CapturedEmailRecord,
} from "../../src/server/email/transport-policy.ts";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const EXPECTED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

function readEnvMap(filePath: string): Map<string, string> {
  if (!existsSync(filePath)) {
    throw new Error(`Missing required ${filePath} for identity integration tests.`);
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
  if (!raw) throw new Error(`${label} is missing.`);
  const parsed = new URL(raw);
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(`ABORT: ${label} targets the forbidden production endpoint.`);
  }
  if (!parsed.hostname.startsWith(EXPECTED_DEV_PREFIX)) {
    throw new Error(
      `ABORT: ${label} does not target approved dev endpoint ${EXPECTED_DEV_PREFIX}.`,
    );
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error(`ABORT: ${label} must target database clearcod.`);
  }
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed;
}

function extractCookies(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

function signBetterAuthCookie(token: string, secret: string): string {
  const sig = createHmac("sha256", secret).update(token).digest("base64");
  return `better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}`;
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

async function waitForCapturedVerificationUrl(
  captureFilePath: string,
  targetEmail: string,
  timeoutMs = 5_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const matches = readCapturedEmails(captureFilePath).filter(
      (r) =>
        r.kind === "email_verification" &&
        r.to.toLowerCase() === targetEmail.toLowerCase() &&
        Boolean(r.actionUrl),
    );
    if (matches.length > 0) {
      return matches[matches.length - 1]!.actionUrl!;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `Timed out waiting for verification email for ${targetEmail}.`,
  );
}

interface VerifiedTestAccount {
  readonly authUserId: string;
  readonly email: string;
  readonly name: string;
  readonly password: string;
  readonly cookieHeader: string;
}

describe("ClearCOD Live User Identity Mapping & Least-Privilege Security Tests (dev-migration-test)", () => {
  const runHex = randomBytes(4).toString("hex");
  const baseStamp = Date.now();
  const emailA = `id-user-a-${baseStamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailB = `id-user-b-${baseStamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailUnverified = `id-unver-${baseStamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailLegacyConflict = `id-legacy-${baseStamp}-${runHex}@synthetic.clearcod.invalid`;
  const sharedStrongPassword = `ClearCod!Id${randomBytes(5).toString("hex")}8`;

  let baseUrl!: string;
  let authSecret!: string;
  let captureFilePath!: string;
  let appDbClient!: Client;
  let authDbClient!: Client;
  let ownerDbClient!: Client;

  let userA!: VerifiedTestAccount;
  let userB!: VerifiedTestAccount;
  let domainUserIdA!: string;
  let domainUserIdB!: string;
  let unverifiedAuthUserId!: string;
  let legacyDomainUserId!: string;

  async function registerAndVerifyRealAccount(
    name: string,
    email: string,
    password: string,
  ): Promise<VerifiedTestAccount> {
    await authDbClient.query(`DELETE FROM auth."rate_limit"`);

    const regRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name,
        email,
        password,
        callbackURL: "/verify-email?verified=1",
      }),
    });
    assert.equal(regRes.status, 200, `Failed to register ${email}`);
    const regJson = (await regRes.json()) as {
      user?: { id?: string; emailVerified?: boolean };
    };
    assert.ok(regJson.user?.id);
    assert.equal(regJson.user?.emailVerified, false);

    // Complete REAL email verification via captured link (never fake DB email_verified)
    const verifyUrl = await waitForCapturedVerificationUrl(
      captureFilePath,
      email,
    );
    const verifyRes = await fetch(verifyUrl, { redirect: "manual" });
    assert.equal(verifyRes.status, 302);
    assert.match(verifyRes.headers.get("location") ?? "", /verified=1/);

    const loginRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(loginRes.status, 200, `Failed to sign in verified user ${email}`);
    const cookieHeader = extractCookies(loginRes);
    assert.ok(cookieHeader.includes("session_token"));

    return {
      authUserId: regJson.user.id,
      email,
      name,
      password,
      cookieHeader,
    };
  }

  before(async () => {
    const runtimeEnv = readEnvMap(RUNTIME_ENV_FILE);
    const migrationEnv = readEnvMap(MIGRATION_ENV_FILE);

    const appUrl = parseGuardedDevUrl(
      runtimeEnv.get("DATABASE_URL") ?? "",
      "DATABASE_URL",
    );
    const authUrl = parseGuardedDevUrl(
      runtimeEnv.get("AUTH_DATABASE_URL") ?? "",
      "AUTH_DATABASE_URL",
    );
    const ownerUrl = parseGuardedDevUrl(
      migrationEnv.get("DATABASE_URL_UNPOOLED") ?? "",
      "DATABASE_URL_UNPOOLED",
    );

    authSecret = (runtimeEnv.get("BETTER_AUTH_SECRET") ?? "").trim();
    assert.ok(authSecret.length >= 32);

    const rawBaseUrl = (runtimeEnv.get("BETTER_AUTH_URL") ?? "").trim();
    const parsedBase = new URL(rawBaseUrl);
    assert.ok(
      parsedBase.hostname === "127.0.0.1" || parsedBase.hostname === "localhost",
    );
    baseUrl = parsedBase.origin;

    const emailPolicy = resolveEmailTransportPolicy({
      NODE_ENV: "development",
      EMAIL_TRANSPORT: runtimeEnv.get("EMAIL_TRANSPORT"),
      CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT: runtimeEnv.get(
        "CLEARCOD_ALLOW_TEST_EMAIL_TRANSPORT",
      ),
      EMAIL_FROM: runtimeEnv.get("EMAIL_FROM"),
      BETTER_AUTH_URL: baseUrl,
      CLEARCOD_TEST_EMAIL_CAPTURE_FILE: runtimeEnv.get(
        "CLEARCOD_TEST_EMAIL_CAPTURE_FILE",
      ),
    });
    assert.equal(emailPolicy.configured, true);
    assert.ok(emailPolicy.captureFilePath);
    captureFilePath = emailPolicy.captureFilePath;

    const healthRes = await fetch(`${baseUrl}/login`, { redirect: "manual" });
    assert.equal(healthRes.status, 200);

    appDbClient = new Client({
      connectionString: appUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });
    authDbClient = new Client({
      connectionString: authUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });
    ownerDbClient = new Client({
      connectionString: ownerUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });
    await Promise.all([
      appDbClient.connect(),
      authDbClient.connect(),
      ownerDbClient.connect(),
    ]);

    for (const [label, c] of [
      ["appDbClient", appDbClient],
      ["authDbClient", authDbClient],
      ["ownerDbClient", ownerDbClient],
    ] as const) {
      const stream = (
        c as unknown as { connection?: { stream?: Partial<TLSSocket> } }
      ).connection?.stream;
      assert.equal(Boolean(stream?.encrypted), true, `${label} TLS encrypted`);
      assert.equal(Boolean(stream?.authorized), true, `${label} TLS authorized`);
    }

    // Create two genuinely verified synthetic accounts via real registration + verification flow
    userA = await registerAndVerifyRealAccount(
      `Verified Merchant A ${runHex}`,
      emailA,
      sharedStrongPassword,
    );
    userB = await registerAndVerifyRealAccount(
      `Verified Merchant B ${runHex}`,
      emailB,
      sharedStrongPassword,
    );
  });

  after(async () => {
    // Clean up only this test run's synthetic captured email lines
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

    // Clean up synthetic legacy test user row (unreferenced) if still present
    if (ownerDbClient && legacyDomainUserId) {
      await ownerDbClient
        .query("DELETE FROM public.users WHERE id = $1 AND auth_user_id IS NULL", [
          legacyDomainUserId,
        ])
        .catch(() => {});
    }

    await Promise.all([
      appDbClient?.end().catch(() => {}),
      authDbClient?.end().catch(() => {}),
      ownerDbClient?.end().catch(() => {}),
    ]);
  });

  test("ID-1: unauthenticated mapping requests and GET requests are rejected without creating records", async () => {
    const getRes = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "GET",
      headers: { cookie: userA.cookieHeader },
    });
    assert.equal(getRes.status, 405);

    const noCookiePost = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: "{}",
    });
    assert.equal(noCookiePost.status, 401);

    const forgedCookiePost = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: "better-auth.session_token=forged.invalid.token",
      },
      body: "{}",
    });
    assert.equal(forgedCookiePost.status, 401);

    // Loading GET /account for a verified unmapped user MUST NOT create a public.users row
    const accountPageRes = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: { cookie: userA.cookieHeader },
    });
    assert.equal(accountPageRes.status, 200);
    const html = await accountPageRes.text();
    assert.ok(html.includes("Setup Required"));
    assert.ok(html.includes("Complete Profile Setup"));

    const dbCheck = await ownerDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.users WHERE auth_user_id = $1`,
      [userA.authUserId],
    );
    assert.equal(dbCheck.rows[0]?.cnt, 0);
  });

  test("ID-2: cross-origin and missing-origin mapping requests are rejected (403)", async () => {
    const badOrigin = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil-untrusted.example.com",
        cookie: userA.cookieHeader,
      },
      body: "{}",
    });
    assert.equal(badOrigin.status, 403);

    const missingOrigin = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: userA.cookieHeader,
      },
      body: "{}",
    });
    assert.equal(missingOrigin.status, 403);

    const crossSiteFetch = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        "sec-fetch-site": "cross-site",
        cookie: userA.cookieHeader,
      },
      body: "{}",
    });
    assert.equal(crossSiteFetch.status, 403);
  });

  test("ID-3: unverified users cannot create a domain identity via HTTP or DB function", async () => {
    await authDbClient.query(`DELETE FROM auth."rate_limit"`);
    const regRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name: `Unverified User ${runHex}`,
        email: emailUnverified,
        password: sharedStrongPassword,
      }),
    });
    assert.equal(regRes.status, 200);
    const regJson = (await regRes.json()) as { user?: { id?: string } };
    assert.ok(regJson.user?.id);
    unverifiedAuthUserId = regJson.user.id;

    // Simulate a pre-existing session row for this unverified user
    const simSessId = `sim-unver-id-${runHex}`;
    const simToken = `sim-unver-tok-${randomBytes(16).toString("hex")}`;
    await authDbClient.query(
      `INSERT INTO auth."session" (id, token, user_id, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 day')`,
      [simSessId, simToken, unverifiedAuthUserId],
    );

    const unverifiedCookie = signBetterAuthCookie(simToken, authSecret);
    const postRes = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: unverifiedCookie,
      },
      body: "{}",
    });
    assert.equal(postRes.status, 403);
    const errBody = (await postRes.json()) as { code?: string };
    assert.equal(errBody.code, "EMAIL_NOT_VERIFIED");

    // DB function itself MUST independently reject unverified auth user
    await assert.rejects(
      () =>
        appDbClient.query(
          `SELECT * FROM public.ensure_authenticated_user_identity($1)`,
          [unverifiedAuthUserId],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );

    const dbCount = await ownerDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.users WHERE auth_user_id = $1`,
      [unverifiedAuthUserId],
    );
    assert.equal(dbCount.rows[0]?.cnt, 0);

    await authDbClient.query(`DELETE FROM auth."session" WHERE id = $1`, [
      simSessId,
    ]);
  });

  test("ID-4: expired and revoked sessions are rejected on profile setup", async () => {
    await authDbClient.query(`DELETE FROM auth."rate_limit"`);

    // 1. Create a fresh session for userA, then revoke it via logout
    const loginLogoutRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ email: userA.email, password: userA.password }),
    });
    assert.equal(loginLogoutRes.status, 200);
    const revokedCookie = extractCookies(loginLogoutRes);

    const logoutRes = await fetch(`${baseUrl}/api/auth/sign-out`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: revokedCookie,
      },
      body: "{}",
    });
    assert.equal(logoutRes.status, 200);

    const revokedPost = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: revokedCookie,
      },
      body: "{}",
    });
    assert.equal(revokedPost.status, 401);

    // 2. Create another session for userA, then expire it in auth."session"
    const loginExpireRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ email: userA.email, password: userA.password }),
    });
    assert.equal(loginExpireRes.status, 200);
    const expiredCookie = extractCookies(loginExpireRes);
    const sessInfo = (await (
      await fetch(`${baseUrl}/api/auth/get-session`, {
        headers: { cookie: expiredCookie },
      })
    ).json()) as { session?: { id?: string } };
    assert.ok(sessInfo?.session?.id);

    await authDbClient.query(
      `UPDATE auth."session" SET expires_at = now() - interval '1 hour' WHERE id = $1`,
      [sessInfo.session.id],
    );

    const expiredPost = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: expiredCookie,
      },
      body: "{}",
    });
    assert.equal(expiredPost.status, 401);
  });

  test("ID-5 & ID-6: verified user creates own domain identity, repeated calls are idempotent, and zero org/financial records are created", async () => {
    const countBefore = await ownerDbClient.query<{
      orgs: number;
      memberships: number;
      orders: number;
      batches: number;
      receipts: number;
      audits: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM public.organizations) AS orgs,
         (SELECT count(*)::int FROM public.organization_memberships) AS memberships,
         (SELECT count(*)::int FROM public.orders) AS orders,
         (SELECT count(*)::int FROM public.settlement_batches) AS batches,
         (SELECT count(*)::int FROM public.receipts) AS receipts,
         (SELECT count(*)::int FROM public.audit_logs) AS audits`,
    );

    // First-time mapping creates the domain identity (201)
    const firstRes = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userA.cookieHeader,
      },
      body: "{}",
    });
    assert.equal(firstRes.status, 201);
    const firstJson = (await firstRes.json()) as {
      ok?: boolean;
      created?: boolean;
      profile?: { id?: string; email?: string; isActive?: boolean };
    };
    assert.equal(firstJson.ok, true);
    assert.equal(firstJson.created, true);
    assert.ok(firstJson.profile?.id);
    assert.equal(firstJson.profile?.email, userA.email);
    assert.equal(firstJson.profile?.isActive, true);
    domainUserIdA = firstJson.profile.id;

    // Repeated mapping returns the exact SAME domain user (200, created: false)
    const repeatRes = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userA.cookieHeader,
      },
      body: "{}",
    });
    assert.equal(repeatRes.status, 200);
    const repeatJson = (await repeatRes.json()) as {
      ok?: boolean;
      created?: boolean;
      profile?: { id?: string };
    };
    assert.equal(repeatJson.ok, true);
    assert.equal(repeatJson.created, false);
    assert.equal(repeatJson.profile?.id, domainUserIdA);

    // /account now renders Ready state
    const accountAfter = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: { cookie: userA.cookieHeader },
    });
    assert.equal(accountAfter.status, 200);
    const accountHtml = await accountAfter.text();
    assert.ok(accountHtml.includes("Profile Ready"));

    // Confirm ZERO organizations, memberships, or financial rows were created
    const countAfter = await ownerDbClient.query<{
      orgs: number;
      memberships: number;
      orders: number;
      batches: number;
      receipts: number;
      audits: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM public.organizations) AS orgs,
         (SELECT count(*)::int FROM public.organization_memberships) AS memberships,
         (SELECT count(*)::int FROM public.orders) AS orders,
         (SELECT count(*)::int FROM public.settlement_batches) AS batches,
         (SELECT count(*)::int FROM public.receipts) AS receipts,
         (SELECT count(*)::int FROM public.audit_logs) AS audits`,
    );
    assert.deepEqual(countAfter.rows[0], countBefore.rows[0]);
  });

  test("ID-7 & ID-8: concurrent mapping requests cannot create duplicate identities and separate users get separate identities", async () => {
    // Fire 4 simultaneous first-time mapping requests for verified User B
    const responses = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${baseUrl}/api/account/profile-setup`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: baseUrl,
            cookie: userB.cookieHeader,
          },
          body: "{}",
        }),
      ),
    );

    const payloads = await Promise.all(
      responses.map(async (r) => ({
        status: r.status,
        body: (await r.json()) as {
          ok?: boolean;
          created?: boolean;
          profile?: { id?: string; email?: string };
        },
      })),
    );

    for (const p of payloads) {
      assert.ok(
        p.status === 200 || p.status === 201,
        `Unexpected concurrent mapping status ${p.status}`,
      );
      assert.equal(p.body.ok, true);
      assert.equal(p.body.profile?.email, userB.email);
    }

    const createdCount = payloads.filter((p) => p.body.created === true).length;
    assert.equal(
      createdCount,
      1,
      `Expected exactly 1 created=true among concurrent requests, got ${createdCount}`,
    );

    const uniqueIds = new Set(payloads.map((p) => p.body.profile?.id));
    assert.equal(uniqueIds.size, 1);
    domainUserIdB = [...uniqueIds][0]!;

    // Separate verified users MUST have separate domain identities
    assert.notEqual(domainUserIdA, domainUserIdB);

    const dbCountB = await ownerDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.users WHERE auth_user_id = $1`,
      [userB.authUserId],
    );
    assert.equal(dbCountB.rows[0]?.cnt, 1);
  });

  test("ID-9: client-supplied identity fields cannot impersonate another user", async () => {
    const spoofRes = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userA.cookieHeader,
      },
      body: JSON.stringify({
        authUserId: userB.authUserId,
        userId: domainUserIdB,
        email: userB.email,
        fullName: "Impersonated Admin",
        organizationId: "00000000-0000-0000-0000-000000000001",
        role: "OWNER",
      }),
    });
    assert.equal(spoofRes.status, 200);
    const spoofJson = (await spoofRes.json()) as {
      profile?: { id?: string; email?: string };
    };
    assert.equal(spoofJson.profile?.id, domainUserIdA);
    assert.equal(spoofJson.profile?.email, userA.email);
    assert.notEqual(spoofJson.profile?.id, domainUserIdB);
  });

  test("ID-10: matching legacy unmapped email address fails closed without account takeover", async () => {
    // 1. Seed a legacy unmapped user in public.users (auth_user_id IS NULL)
    const legacyInsert = await ownerDbClient.query<{ id: string }>(
      `INSERT INTO public.users (email, full_name, auth_user_id, is_active)
       VALUES ($1, $2, NULL, true)
       RETURNING id`,
      [emailLegacyConflict, "Legacy Unmapped Synthetic Merchant"],
    );
    legacyDomainUserId = legacyInsert.rows[0]!.id;

    // 2. Register and genuinely verify a NEW auth account with the same email
    const conflictAccount = await registerAndVerifyRealAccount(
      `Attacker Same Email ${runHex}`,
      emailLegacyConflict,
      sharedStrongPassword,
    );

    // 3. Mapping MUST fail closed with 409 and NEVER claim or link the legacy record
    const conflictRes = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: conflictAccount.cookieHeader,
      },
      body: "{}",
    });
    assert.equal(conflictRes.status, 409);
    const conflictJson = (await conflictRes.json()) as {
      code?: string;
      message?: string;
    };
    assert.equal(conflictJson.code, "EMAIL_CONFLICT_UNMAPPED_DOMAIN_USER");
    assert.equal(
      (conflictJson.message ?? "").includes(legacyDomainUserId),
      false,
    );

    // Verify legacy domain user row remains completely unmapped and unaltered
    const legacyRow = await ownerDbClient.query<{
      auth_user_id: string | null;
      full_name: string;
    }>(`SELECT auth_user_id, full_name FROM public.users WHERE id = $1`, [
      legacyDomainUserId,
    ]);
    assert.equal(legacyRow.rows[0]?.auth_user_id, null);
    assert.equal(
      legacyRow.rows[0]?.full_name,
      "Legacy Unmapped Synthetic Merchant",
    );
  });

  test("ID-11 & ID-12: existing identity mapping cannot be reassigned, invalid auth IDs violate FK, and mapped auth.user cannot be deleted", async () => {
    // 1. Attempting to reassign an existing auth_user_id mapping MUST fail (23514 trigger)
    await assert.rejects(
      () =>
        ownerDbClient.query(
          `UPDATE public.users SET auth_user_id = $1 WHERE id = $2`,
          [unverifiedAuthUserId, domainUserIdA],
        ),
      (err: unknown) => (err as { code?: string })?.code === "23514",
      "Reassigning an existing auth_user_id mapping must be rejected",
    );

    // 2. Attempting to clear an existing auth_user_id mapping to NULL MUST fail (23514 trigger)
    await assert.rejects(
      () =>
        ownerDbClient.query(
          `UPDATE public.users SET auth_user_id = NULL WHERE id = $1`,
          [domainUserIdA],
        ),
      (err: unknown) => (err as { code?: string })?.code === "23514",
      "Clearing an existing auth_user_id mapping must be rejected",
    );

    // 3. Invalid auth_user_id violates FK referencing auth."user"(id) (23503)
    await assert.rejects(
      () =>
        ownerDbClient.query(
          `INSERT INTO public.users (auth_user_id, email, full_name)
           VALUES ($1, $2, $3)`,
          [
            `non-existent-auth-id-${runHex}`,
            `fk-invalid-${runHex}@synthetic.clearcod.invalid`,
            "FK Violation Check",
          ],
        ),
      (err: unknown) => (err as { code?: string })?.code === "23503",
      "Invalid auth_user_id must violate FK constraint",
    );

    // 4. Deleting a mapped auth."user" row is blocked by ON DELETE RESTRICT (PostgreSQL 23001 restrict_violation)
    await assert.rejects(
      () =>
        ownerDbClient.query(`DELETE FROM auth."user" WHERE id = $1`, [
          userA.authUserId,
        ]),
      (err: unknown) => {
        const pgErr = err as { code?: string; constraint?: string };
        return (
          pgErr?.code === "23001" &&
          pgErr?.constraint === "users_auth_user_id_user_id_fk"
        );
      },
      "Deleting a mapped auth.user must be blocked by ON DELETE RESTRICT",
    );
  });

  test("ID-13 & ID-14: strict least-privilege DB permissions, PUBLIC/unauthorized role revocation, and intact FORCE RLS", async () => {
    // 1. PUBLIC must NOT have EXECUTE privilege on either identity function
    const publicExec = await ownerDbClient.query<{
      get_pub: boolean;
      ensure_pub: boolean;
    }>(
      `SELECT
         has_function_privilege('public', 'public.get_authenticated_user_identity(text)', 'EXECUTE') AS get_pub,
         has_function_privilege('public', 'public.ensure_authenticated_user_identity(text)', 'EXECUTE') AS ensure_pub`,
    );
    assert.equal(publicExec.rows[0]?.get_pub, false);
    assert.equal(publicExec.rows[0]?.ensure_pub, false);

    // 2. clearcod_identity_definer attributes & function ownership verified
    const definerCheck = await ownerDbClient.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
      can_auth_account: boolean;
      can_auth_session: boolean;
      can_users_update: boolean;
      can_users_delete: boolean;
      can_users_password_hash: boolean;
      can_orders: boolean;
    }>(
      `SELECT
         r.rolcanlogin,
         r.rolsuper,
         r.rolbypassrls,
         has_table_privilege('clearcod_identity_definer', 'auth."account"', 'SELECT') AS can_auth_account,
         has_table_privilege('clearcod_identity_definer', 'auth."session"', 'SELECT') AS can_auth_session,
         has_table_privilege('clearcod_identity_definer', 'public.users', 'UPDATE') AS can_users_update,
         has_table_privilege('clearcod_identity_definer', 'public.users', 'DELETE') AS can_users_delete,
         has_column_privilege('clearcod_identity_definer', 'public.users', 'password_hash', 'SELECT') AS can_users_password_hash,
         has_table_privilege('clearcod_identity_definer', 'public.orders', 'SELECT') AS can_orders
       FROM pg_roles r
      WHERE r.rolname = 'clearcod_identity_definer'`,
    );
    const d = definerCheck.rows[0];
    assert.ok(d);
    assert.equal(d.rolcanlogin, false);
    assert.equal(d.rolsuper, false);
    assert.equal(d.rolbypassrls, false);
    assert.equal(d.can_auth_account, false);
    assert.equal(d.can_auth_session, false);
    assert.equal(d.can_users_update, false);
    assert.equal(d.can_users_delete, false);
    assert.equal(d.can_users_password_hash, false);
    assert.equal(d.can_orders, false);

    // 3. Unauthorized role (clearcod_auth) CANNOT execute privileged identity functions
    await assert.rejects(
      () =>
        authDbClient.query(
          `SELECT * FROM public.get_authenticated_user_identity($1)`,
          [userA.authUserId],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );
    await assert.rejects(
      () =>
        authDbClient.query(
          `SELECT * FROM public.ensure_authenticated_user_identity($1)`,
          [userA.authUserId],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );

    // 4. Runtime role clearcod_app STILL cannot directly read or mutate global public.users or auth.*
    for (const deniedQuery of [
      `SELECT id FROM public.users LIMIT 1`,
      `INSERT INTO public.users (email, full_name) VALUES ('deny@synthetic.clearcod.invalid', 'Deny')`,
      `UPDATE public.users SET full_name = 'Tamper' WHERE false`,
      `DELETE FROM public.users WHERE false`,
      `SELECT id FROM auth."user" LIMIT 1`,
      `SELECT id FROM auth."session" LIMIT 1`,
      `SELECT id FROM auth."account" LIMIT 1`,
    ]) {
      await assert.rejects(
        () => appDbClient.query(deniedQuery),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
    }

    // 5. clearcod_auth STILL cannot access any financial tables or public.users
    for (const forbidden of [
      "public.users",
      "public.organizations",
      "public.orders",
      "public.settlement_batches",
      "public.receipts",
      "public.receipt_allocations",
      "public.audit_logs",
    ]) {
      await assert.rejects(
        () => authDbClient.query(`SELECT 1 FROM ${forbidden} LIMIT 1`),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
    }

    // 6. Existing tenant isolation (FORCE RLS fail-closed) remains intact on clearcod_app
    for (const tenantTable of [
      "public.organizations",
      "public.organization_memberships",
      "public.orders",
      "public.settlement_batches",
      "public.receipts",
      "public.audit_logs",
    ]) {
      const res = await appDbClient.query(`SELECT 1 FROM ${tenantTable} LIMIT 1`);
      assert.equal(
        res.rows.length,
        0,
        `Expected fail-closed 0 rows on ${tenantTable} without app.current_org_id`,
      );
    }
  });
});
