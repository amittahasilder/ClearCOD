import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test, { after, before, describe } from "node:test";
import type { TLSSocket } from "node:tls";
import { Client, Pool } from "pg";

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
    throw new Error(
      `Missing required ${filePath} for organization security integration tests.`,
    );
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
  throw new Error(`Timed out waiting for verification email for ${targetEmail}.`);
}

interface VerifiedAccount {
  readonly authUserId: string;
  readonly email: string;
  readonly name: string;
  readonly password: string;
  readonly cookieHeader: string;
  domainUserId?: string;
}

describe("ClearCOD Live Organization Onboarding, Tenant Authorization & Dashboard Security Tests (dev-migration-test)", () => {
  const runHex = randomBytes(4).toString("hex");
  const stamp = Date.now();
  const emailA = `org-a-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailB = `org-b-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailC = `org-c-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailUnverified = `org-unver-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const sharedPassword = `ClearCod!Org${randomBytes(5).toString("hex")}6`;
  const sharedBusinessName = `Dhaka Synthetic Apparel ${runHex}`;

  let baseUrl!: string;
  let authSecret!: string;
  let captureFilePath!: string;
  let appPooledUrl!: URL;
  let appDbClient!: Client;
  let authDbClient!: Client;
  let ownerDbClient!: Client;

  let userA!: VerifiedAccount;
  let userB!: VerifiedAccount;
  let userC!: VerifiedAccount;
  let orgIdA!: string;
  let orgIdB!: string;

  async function registerAndVerifyRealAccount(
    name: string,
    email: string,
  ): Promise<VerifiedAccount> {
    await authDbClient.query(`DELETE FROM auth."rate_limit"`);

    const regRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name,
        email,
        password: sharedPassword,
        callbackURL: "/verify-email?verified=1",
      }),
    });
    assert.equal(regRes.status, 200, `Failed to register ${email}`);
    const regJson = (await regRes.json()) as {
      user?: { id?: string; emailVerified?: boolean };
    };
    assert.ok(regJson.user?.id);
    assert.equal(regJson.user?.emailVerified, false);

    // Genuine verification through captured link (never faking DB email_verified)
    const verifyUrl = await waitForCapturedVerificationUrl(captureFilePath, email);
    const verifyRes = await fetch(verifyUrl, { redirect: "manual" });
    assert.equal(verifyRes.status, 302);
    assert.match(verifyRes.headers.get("location") ?? "", /verified=1/);

    const loginRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ email, password: sharedPassword }),
    });
    assert.equal(loginRes.status, 200);
    const cookieHeader = extractCookies(loginRes);
    assert.ok(cookieHeader.includes("session_token"));

    return {
      authUserId: regJson.user.id,
      email,
      name,
      password: sharedPassword,
      cookieHeader,
    };
  }

  async function completeDomainProfileSetup(
    account: VerifiedAccount,
  ): Promise<string> {
    const res = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: account.cookieHeader,
      },
      body: "{}",
    });
    assert.ok(res.status === 200 || res.status === 201);
    const body = (await res.json()) as { profile?: { id?: string } };
    assert.ok(body.profile?.id);
    account.domainUserId = body.profile.id;
    return body.profile.id;
  }

  before(async () => {
    const runtimeEnv = readEnvMap(RUNTIME_ENV_FILE);
    const migrationEnv = readEnvMap(MIGRATION_ENV_FILE);

    appPooledUrl = parseGuardedDevUrl(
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

    const parsedBase = new URL((runtimeEnv.get("BETTER_AUTH_URL") ?? "").trim());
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
      connectionString: appPooledUrl.toString(),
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

    userA = await registerAndVerifyRealAccount(`Merchant Owner A ${runHex}`, emailA);
    userB = await registerAndVerifyRealAccount(`Merchant Owner B ${runHex}`, emailB);
    userC = await registerAndVerifyRealAccount(`Merchant Member C ${runHex}`, emailC);
  });

  after(async () => {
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
      appDbClient?.end().catch(() => {}),
      authDbClient?.end().catch(() => {}),
      ownerDbClient?.end().catch(() => {}),
    ]);
  });

  test("ORG-1 & ORG-2: unauthenticated, GET, and cross-origin onboarding requests are rejected without creating records", async () => {
    // Unauthenticated page routing
    for (const protectedRoute of ["/onboarding", "/dashboard"]) {
      const res = await fetch(`${baseUrl}${protectedRoute}`, {
        redirect: "manual",
      });
      assert.ok(res.status === 307 || res.status === 302);
      assert.match(res.headers.get("location") ?? "", /\/login/);
    }

    // GET on onboarding API disallowed (405)
    const getApi = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "GET",
      headers: { cookie: userA.cookieHeader },
    });
    assert.equal(getApi.status, 405);

    // Unauthenticated POST rejected (401)
    const unauthPost = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ businessName: "Unauth Business" }),
    });
    assert.equal(unauthPost.status, 401);

    // Cross-origin & missing-origin POST rejected (403)
    const badOrigin = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil-untrusted.example.com",
        cookie: userA.cookieHeader,
      },
      body: JSON.stringify({ businessName: "Cross Origin Business" }),
    });
    assert.equal(badOrigin.status, 403);

    const missingOrigin = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: userA.cookieHeader,
      },
      body: JSON.stringify({ businessName: "No Origin Business" }),
    });
    assert.equal(missingOrigin.status, 403);
  });

  test("ORG-3: unverified user is rejected from onboarding, dashboard, and DB onboarding function", async () => {
    await authDbClient.query(`DELETE FROM auth."rate_limit"`);
    const regRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name: `Unverified Org User ${runHex}`,
        email: emailUnverified,
        password: sharedPassword,
      }),
    });
    assert.equal(regRes.status, 200);
    const regJson = (await regRes.json()) as { user?: { id?: string } };
    assert.ok(regJson.user?.id);
    const unverAuthId = regJson.user.id;

    const simId = `org-unver-sess-${runHex}`;
    const simTok = `org-unver-tok-${randomBytes(16).toString("hex")}`;
    await authDbClient.query(
      `INSERT INTO auth."session" (id, token, user_id, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 day')`,
      [simId, simTok, unverAuthId],
    );
    const unverCookie = signBetterAuthCookie(simTok, authSecret);

    for (const route of ["/onboarding", "/dashboard"]) {
      const r = await fetch(`${baseUrl}${route}`, {
        redirect: "manual",
        headers: { cookie: unverCookie },
      });
      assert.ok(r.status === 307 || r.status === 302);
      assert.match(r.headers.get("location") ?? "", /\/verify-email/);
    }

    const postRes = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: unverCookie,
      },
      body: JSON.stringify({ businessName: "Should Fail Unverified" }),
    });
    assert.equal(postRes.status, 403);

    await assert.rejects(
      () =>
        appDbClient.query(
          `SELECT * FROM public.create_initial_organization_for_user($1, $2, $3, $4, $5)`,
          [unverAuthId, "Fail Unver", `fail-unver-${runHex}`, "Asia/Dhaka", "req-unver"],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );

    await authDbClient.query(`DELETE FROM auth."session" WHERE id = $1`, [simId]);
  });

  test("ORG-4 & ORG-5: missing domain identity redirects to /account and rejects onboarding; mapped user without workspace routes cleanly to /onboarding", async () => {
    // Before User A maps their domain identity:
    for (const route of ["/onboarding", "/dashboard"]) {
      const res = await fetch(`${baseUrl}${route}`, {
        redirect: "manual",
        headers: { cookie: userA.cookieHeader },
      });
      assert.ok(res.status === 307 || res.status === 302);
      assert.match(res.headers.get("location") ?? "", /\/account/);
    }

    const noIdentityPost = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userA.cookieHeader,
      },
      body: JSON.stringify({ businessName: sharedBusinessName }),
    });
    assert.equal(noIdentityPost.status, 403);
    const noIdBody = (await noIdentityPost.json()) as { code?: string };
    assert.equal(noIdBody.code, "DOMAIN_IDENTITY_REQUIRED");

    // Map domain identities for User A, User B, User C
    await completeDomainProfileSetup(userA);
    await completeDomainProfileSetup(userB);
    await completeDomainProfileSetup(userC);

    // Mapped User A with 0 workspaces: /dashboard -> /onboarding, /onboarding -> 200 (creates 0 orgs)
    const dashRes = await fetch(`${baseUrl}/dashboard`, {
      redirect: "manual",
      headers: { cookie: userA.cookieHeader },
    });
    assert.ok(dashRes.status === 307 || dashRes.status === 302);
    assert.match(dashRes.headers.get("location") ?? "", /\/onboarding/);

    const onbRes = await fetch(`${baseUrl}/onboarding`, {
      redirect: "manual",
      headers: { cookie: userA.cookieHeader },
    });
    assert.equal(onbRes.status, 200);
    const onbHtml = await onbRes.text();
    assert.ok(onbHtml.includes("Create your business workspace"));

    const memberCount = await ownerDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.organization_memberships WHERE user_id = $1`,
      [userA.domainUserId],
    );
    assert.equal(memberCount.rows[0]?.cnt, 0);
  });

  test("ORG-6: atomic onboarding creates org, OWNER membership, and audit log while ignoring spoofed fields and leaving financial tables untouched", async () => {
    const finBefore = await ownerDbClient.query<{
      orders: number;
      shipments: number;
      batches: number;
      items: number;
      receipts: number;
      allocations: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM public.orders) AS orders,
         (SELECT count(*)::int FROM public.shipments) AS shipments,
         (SELECT count(*)::int FROM public.settlement_batches) AS batches,
         (SELECT count(*)::int FROM public.settlement_items) AS items,
         (SELECT count(*)::int FROM public.receipts) AS receipts,
         (SELECT count(*)::int FROM public.receipt_allocations) AS allocations`,
    );

    // Send spoofed role/userId/organizationId fields — server MUST ignore them and assign OWNER to User A
    const createRes = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userA.cookieHeader,
      },
      body: JSON.stringify({
        businessName: sharedBusinessName,
        country: "BD",
        currency: "BDT",
        timezone: "Asia/Dhaka",
        role: "VIEWER",
        userId: userB.domainUserId,
        authUserId: userB.authUserId,
        organizationId: "00000000-0000-0000-0000-000000000001",
      }),
    });
    assert.equal(createRes.status, 201);
    const body = (await createRes.json()) as {
      ok?: boolean;
      organization?: {
        id?: string;
        name?: string;
        currencyCode?: string;
        timezone?: string;
      };
      membership?: { role?: string; status?: string };
    };
    assert.equal(body.ok, true);
    assert.ok(body.organization?.id);
    assert.equal(body.organization?.name, sharedBusinessName);
    assert.equal(body.organization?.currencyCode, "BDT");
    assert.equal(body.organization?.timezone, "Asia/Dhaka");
    assert.equal(body.membership?.role, "OWNER");
    assert.equal(body.membership?.status, "ACTIVE");
    orgIdA = body.organization.id;

    // Verify DB records: org + OWNER membership + ORGANIZATION_CREATED audit log
    const auditRes = await ownerDbClient.query<{
      action: string;
      actor_user_id: string;
      entity_id: string;
    }>(
      `SELECT action, actor_user_id, entity_id
         FROM public.audit_logs
        WHERE organization_id = $1 AND action = 'ORGANIZATION_CREATED'`,
      [orgIdA],
    );
    assert.equal(auditRes.rows.length, 1);
    assert.equal(auditRes.rows[0]?.actor_user_id, userA.domainUserId);
    assert.equal(auditRes.rows[0]?.entity_id, orgIdA);

    // Protected /dashboard renders 200 with real business name & Owner role (no synthetic demo figures)
    const dashRes = await fetch(`${baseUrl}/dashboard`, {
      redirect: "manual",
      headers: { cookie: userA.cookieHeader },
    });
    assert.equal(dashRes.status, 200);
    const dashHtml = await dashRes.text();
    assert.ok(dashHtml.includes(sharedBusinessName));
    assert.ok(dashHtml.includes("Owner"));
    assert.equal(dashHtml.includes("2,830"), false);

    // /onboarding now redirects to /dashboard (no redirect loop)
    const onbAgain = await fetch(`${baseUrl}/onboarding`, {
      redirect: "manual",
      headers: { cookie: userA.cookieHeader },
    });
    assert.ok(onbAgain.status === 307 || onbAgain.status === 302);
    assert.match(onbAgain.headers.get("location") ?? "", /\/dashboard/);

    // /account shows workspace name and /dashboard link
    const acctRes = await fetch(`${baseUrl}/account`, {
      redirect: "manual",
      headers: { cookie: userA.cookieHeader },
    });
    assert.equal(acctRes.status, 200);
    const acctHtml = await acctRes.text();
    assert.ok(acctHtml.includes(sharedBusinessName));
    assert.ok(acctHtml.includes("/dashboard"));

    // Financial tables remain completely unchanged
    const finAfter = await ownerDbClient.query<{
      orders: number;
      shipments: number;
      batches: number;
      items: number;
      receipts: number;
      allocations: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM public.orders) AS orders,
         (SELECT count(*)::int FROM public.shipments) AS shipments,
         (SELECT count(*)::int FROM public.settlement_batches) AS batches,
         (SELECT count(*)::int FROM public.settlement_items) AS items,
         (SELECT count(*)::int FROM public.receipts) AS receipts,
         (SELECT count(*)::int FROM public.receipt_allocations) AS allocations`,
    );
    assert.deepEqual(finAfter.rows[0], finBefore.rows[0]);
  });

  test("ORG-7: duplicate and concurrent onboarding are prevented and identical business names stay isolated", async () => {
    // Repeated onboarding for User A rejected (409)
    const repeatRes = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userA.cookieHeader,
      },
      body: JSON.stringify({ businessName: "Second Workspace Attempt" }),
    });
    assert.equal(repeatRes.status, 409);

    // Fire 4 concurrent onboarding requests for User B with the EXACT SAME business name as User A
    const concurrentResponses = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${baseUrl}/api/organizations/onboarding`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: baseUrl,
            cookie: userB.cookieHeader,
          },
          body: JSON.stringify({
            businessName: sharedBusinessName,
            country: "BD",
            currency: "BDT",
            timezone: "Asia/Dhaka",
          }),
        }),
      ),
    );

    const parsed = await Promise.all(
      concurrentResponses.map(async (r) => ({
        status: r.status,
        body: (await r.json()) as {
          ok?: boolean;
          code?: string;
          organization?: { id?: string };
        },
      })),
    );

    const createdList = parsed.filter((p) => p.status === 201);
    const conflictList = parsed.filter((p) => p.status === 409);
    assert.equal(
      createdList.length,
      1,
      `Expected exactly 1 created workspace under concurrency, got ${createdList.length}`,
    );
    assert.equal(conflictList.length, 3);

    orgIdB = createdList[0]!.body.organization!.id!;
    assert.notEqual(orgIdA, orgIdB, "Matching business name must never join User A's org");

    const userBMemberships = await ownerDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.organization_memberships WHERE user_id = $1`,
      [userB.domainUserId],
    );
    assert.equal(userBMemberships.rows[0]?.cnt, 1);
  });

  test("ORG-8: organization, membership, and audit log creation roll back atomically on transaction failure", async () => {
    const testSlug = `rollback-check-${runHex}`;

    await appDbClient.query("BEGIN");
    try {
      const created = await appDbClient.query<{
        organization_id: string;
        membership_id: string;
        audit_log_id: string;
      }>(
        `SELECT organization_id, membership_id, audit_log_id
           FROM public.create_initial_organization_for_user($1, $2, $3, $4, $5)`,
        [
          userC.authUserId,
          `Rollback Atomic Test ${runHex}`,
          testSlug,
          "Asia/Dhaka",
          `req-rb-${runHex}`,
        ],
      );
      assert.equal(created.rows.length, 1);
      assert.ok(created.rows[0]?.organization_id);
      assert.ok(created.rows[0]?.membership_id);
      assert.ok(created.rows[0]?.audit_log_id);

      // Force rollback to prove all 3 records disappear atomically together
      await appDbClient.query("ROLLBACK");
    } catch (err) {
      await appDbClient.query("ROLLBACK").catch(() => {});
      throw err;
    }

    const afterRb = await ownerDbClient.query<{
      orgs: number;
      memberships: number;
      audits: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM public.organizations WHERE slug = $1) AS orgs,
         (SELECT count(*)::int FROM public.organization_memberships WHERE user_id = $2) AS memberships,
         (SELECT count(*)::int FROM public.audit_logs WHERE actor_user_id = $2) AS audits`,
      [testSlug, userC.domainUserId],
    );
    assert.deepEqual(afterRb.rows[0], { orgs: 0, memberships: 0, audits: 0 });
  });

  test("ORG-9: active non-owner member cannot escalate to OWNER via onboarding and suspended membership fails closed", async () => {
    // Seed User C as an ACTIVE VIEWER inside User A's organization
    await ownerDbClient.query(
      `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
       VALUES ($1, $2, 'VIEWER', 'ACTIVE')`,
      [orgIdA, userC.domainUserId],
    );

    // Positive control: User C CAN access Org A as VIEWER, and CANNOT access Org B
    const viewerOk = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdA)}`,
      { headers: { cookie: userC.cookieHeader } },
    );
    assert.equal(viewerOk.status, 200);
    const viewerJson = (await viewerOk.json()) as {
      membership?: { role?: string };
      organization?: { id?: string };
    };
    assert.equal(viewerJson.membership?.role, "VIEWER");
    assert.equal(viewerJson.organization?.id, orgIdA);

    const viewerCrossOrg = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdB)}`,
      { headers: { cookie: userC.cookieHeader } },
    );
    assert.equal(viewerCrossOrg.status, 403);

    // Attempt privilege escalation via onboarding with spoofed role: OWNER -> blocked (409)
    const escalateRes = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userC.cookieHeader,
      },
      body: JSON.stringify({
        businessName: "Privilege Escalation Attempt",
        role: "OWNER",
      }),
    });
    assert.equal(escalateRes.status, 409);

    // Suspend User C's membership -> ALL workspace access and onboarding fail closed
    await ownerDbClient.query(
      `UPDATE public.organization_memberships
          SET status = 'SUSPENDED'
        WHERE organization_id = $1 AND user_id = $2`,
      [orgIdA, userC.domainUserId],
    );

    const suspendedApi = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdA)}`,
      { headers: { cookie: userC.cookieHeader } },
    );
    assert.equal(suspendedApi.status, 403);

    const suspendedDash = await fetch(`${baseUrl}/dashboard`, {
      redirect: "manual",
      headers: { cookie: userC.cookieHeader },
    });
    assert.ok(suspendedDash.status === 307 || suspendedDash.status === 302);
    assert.match(suspendedDash.headers.get("location") ?? "", /\/account/);

    const suspendedOnbPost = await fetch(
      `${baseUrl}/api/organizations/onboarding`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: userC.cookieHeader,
        },
        body: JSON.stringify({ businessName: "Bypass Suspended Attempt" }),
      },
    );
    assert.equal(suspendedOnbPost.status, 403);
    const suspJson = (await suspendedOnbPost.json()) as { code?: string };
    assert.equal(suspJson.code, "CONFLICTING_MEMBERSHIP");
  });

  test("ORG-10: cross-organization access is rejected and pooled tenant context never leaks across connection reuse", async () => {
    // Positive controls for User A -> Org A and User B -> Org B
    const resA = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdA)}`,
      { headers: { cookie: userA.cookieHeader } },
    );
    assert.equal(resA.status, 200);
    const jsonA = (await resA.json()) as {
      tenantScopeCheck?: {
        visibleOrganizationCount?: number;
        visibleOrganizationIds?: string[];
      };
    };
    assert.equal(jsonA.tenantScopeCheck?.visibleOrganizationCount, 1);
    assert.deepEqual(jsonA.tenantScopeCheck?.visibleOrganizationIds, [orgIdA]);

    const resB = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdB)}`,
      { headers: { cookie: userB.cookieHeader } },
    );
    assert.equal(resB.status, 200);
    const jsonB = (await resB.json()) as {
      tenantScopeCheck?: {
        visibleOrganizationCount?: number;
        visibleOrganizationIds?: string[];
      };
    };
    assert.equal(jsonB.tenantScopeCheck?.visibleOrganizationCount, 1);
    assert.deepEqual(jsonB.tenantScopeCheck?.visibleOrganizationIds, [orgIdB]);

    // Cross-organization access attempts rejected (403)
    const crossAB = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdB)}`,
      { headers: { cookie: userA.cookieHeader } },
    );
    assert.equal(crossAB.status, 403);

    const crossBA = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdA)}`,
      { headers: { cookie: userB.cookieHeader } },
    );
    assert.equal(crossBA.status, 403);

    // Single-slot Pool (max: 1) reuse test proving transaction-local set_config never leaks
    const singlePool = new Pool({
      connectionString: appPooledUrl.toString(),
      max: 1,
      connectionTimeoutMillis: 15_000,
    });
    try {
      const c1 = await singlePool.connect();
      try {
        await c1.query("BEGIN");
        await c1.query(
          "SELECT pg_catalog.set_config('app.current_org_id', $1, true)",
          [orgIdA],
        );
        const insideTx = await c1.query<{ id: string }>(
          "SELECT id FROM public.organizations",
        );
        assert.deepEqual(
          insideTx.rows.map((r) => r.id),
          [orgIdA],
        );
        await c1.query("COMMIT");
      } finally {
        c1.release();
      }

      // Reuse the exact same pooled connection without setting app.current_org_id -> MUST return 0 rows
      const c2 = await singlePool.connect();
      try {
        const afterCommit = await c2.query<{ id: string }>(
          "SELECT id FROM public.organizations",
        );
        assert.equal(afterCommit.rows.length, 0);
      } finally {
        c2.release();
      }
    } finally {
      await singlePool.end();
    }
  });

  test("ORG-11: least-privilege DB role boundaries, PUBLIC/unauthorized function revocation, and read-only clearcod_app preserved", async () => {
    // 1. PUBLIC lacks EXECUTE on all 3 onboarding/membership functions
    const pubPriv = await ownerDbClient.query<{
      list_pub: boolean;
      verify_pub: boolean;
      create_pub: boolean;
    }>(
      `SELECT
         has_function_privilege('public', 'public.list_authenticated_user_organizations(text)', 'EXECUTE') AS list_pub,
         has_function_privilege('public', 'public.verify_authenticated_user_org_membership(text, uuid)', 'EXECUTE') AS verify_pub,
         has_function_privilege('public', 'public.create_initial_organization_for_user(text, text, text, text, text)', 'EXECUTE') AS create_pub`,
    );
    assert.equal(pubPriv.rows[0]?.list_pub, false);
    assert.equal(pubPriv.rows[0]?.verify_pub, false);
    assert.equal(pubPriv.rows[0]?.create_pub, false);

    // 2. Unauthorized role clearcod_auth CANNOT execute any onboarding/membership function
    await assert.rejects(
      () =>
        authDbClient.query(
          `SELECT * FROM public.list_authenticated_user_organizations($1)`,
          [userA.authUserId],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );
    await assert.rejects(
      () =>
        authDbClient.query(
          `SELECT * FROM public.verify_authenticated_user_org_membership($1, $2::uuid)`,
          [userA.authUserId, orgIdA],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );
    await assert.rejects(
      () =>
        authDbClient.query(
          `SELECT * FROM public.create_initial_organization_for_user($1, 'Deny', 'deny-slug-1234', 'Asia/Dhaka', 'req-deny')`,
          [userA.authUserId],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );

    // 3. clearcod_org_onboarding_definer attributes & zero excess privileges
    const defCheck = await ownerDbClient.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
      can_orders: boolean;
      can_receipts: boolean;
      can_batches: boolean;
      can_auth_account: boolean;
      can_auth_session: boolean;
      can_org_update: boolean;
      can_org_delete: boolean;
      can_member_update: boolean;
      can_audit_update: boolean;
      can_users_insert: boolean;
    }>(
      `SELECT
         r.rolcanlogin,
         r.rolsuper,
         r.rolbypassrls,
         has_table_privilege('clearcod_org_onboarding_definer', 'public.orders', 'SELECT') AS can_orders,
         has_table_privilege('clearcod_org_onboarding_definer', 'public.receipts', 'SELECT') AS can_receipts,
         has_table_privilege('clearcod_org_onboarding_definer', 'public.settlement_batches', 'SELECT') AS can_batches,
         has_table_privilege('clearcod_org_onboarding_definer', 'auth."account"', 'SELECT') AS can_auth_account,
         has_table_privilege('clearcod_org_onboarding_definer', 'auth."session"', 'SELECT') AS can_auth_session,
         has_table_privilege('clearcod_org_onboarding_definer', 'public.organizations', 'UPDATE') AS can_org_update,
         has_table_privilege('clearcod_org_onboarding_definer', 'public.organizations', 'DELETE') AS can_org_delete,
         has_table_privilege('clearcod_org_onboarding_definer', 'public.organization_memberships', 'UPDATE') AS can_member_update,
         has_table_privilege('clearcod_org_onboarding_definer', 'public.audit_logs', 'UPDATE') AS can_audit_update,
         has_table_privilege('clearcod_org_onboarding_definer', 'public.users', 'INSERT') AS can_users_insert
       FROM pg_roles r
      WHERE r.rolname = 'clearcod_org_onboarding_definer'`,
    );
    const d = defCheck.rows[0];
    assert.ok(d);
    assert.equal(d.rolcanlogin, false);
    assert.equal(d.rolsuper, false);
    assert.equal(d.rolbypassrls, false);
    assert.equal(d.can_orders, false);
    assert.equal(d.can_receipts, false);
    assert.equal(d.can_batches, false);
    assert.equal(d.can_auth_account, false);
    assert.equal(d.can_auth_session, false);
    assert.equal(d.can_org_update, false);
    assert.equal(d.can_org_delete, false);
    assert.equal(d.can_member_update, false);
    assert.equal(d.can_audit_update, false);
    assert.equal(d.can_users_insert, false);

    // 4. clearcod_app retains zero direct write permissions and zero direct public.users/auth.* access
    for (const denied of [
      `INSERT INTO public.organizations (name, slug) VALUES ('Direct Deny', 'direct-deny-1')`,
      `INSERT INTO public.organization_memberships (organization_id, user_id, role) VALUES (gen_random_uuid(), gen_random_uuid(), 'OWNER')`,
      `INSERT INTO public.audit_logs (organization_id, action, entity_type) VALUES (gen_random_uuid(), 'TAMPER', 'org')`,
      `SELECT id FROM public.users LIMIT 1`,
      `SELECT id FROM auth."user" LIMIT 1`,
    ]) {
      await assert.rejects(
        () => appDbClient.query(denied),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
    }
  });
});
