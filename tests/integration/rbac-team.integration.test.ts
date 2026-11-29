import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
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
    throw new Error(`Missing required ${filePath} for RBAC integration tests.`);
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

function mergeCookies(baseCookie: string, response: Response): string {
  const map = new Map<string, string>();
  for (const part of baseCookie.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
  }
  for (const setCookie of response.headers.getSetCookie()) {
    const kv = setCookie.split(";")[0] ?? "";
    const idx = kv.indexOf("=");
    if (idx > 0) map.set(kv.slice(0, idx).trim(), kv.slice(idx + 1).trim());
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function signBetterAuthCookie(token: string, secret: string): string {
  const sig = createHmac("sha256", secret).update(token).digest("base64");
  return `better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}`;
}

function readCapturedEmails(captureFilePath: string): CapturedEmailRecord[] {
  if (!existsSync(captureFilePath)) return [];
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
  predicate: (r: CapturedEmailRecord) => boolean,
  skipCount = 0,
  timeoutMs = 5_000,
): Promise<CapturedEmailRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const matches = readCapturedEmails(captureFilePath).filter(predicate);
    if (matches.length > skipCount) {
      return matches[matches.length - 1]!;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for captured email.");
}

function extractTokenFromFragmentUrl(actionUrl: string): string {
  const parsed = new URL(actionUrl);
  // Confirm token is ONLY in fragment (#token=...), NEVER in query string
  assert.equal(parsed.searchParams.get("token"), null);
  assert.ok(parsed.hash.startsWith("#"));
  const hashParams = new URLSearchParams(parsed.hash.slice(1));
  const rawToken = (hashParams.get("token") ?? "").trim();
  assert.ok(rawToken.length >= 32, "Expected high-entropy raw invitation token in fragment");
  return rawToken;
}

interface TestUser {
  readonly authUserId: string;
  readonly email: string;
  readonly name: string;
  readonly cookieHeader: string;
  domainUserId?: string;
}

describe("ClearCOD Live RBAC, Team Management & Member Invitation Security Tests (dev-migration-test)", () => {
  const runHex = randomBytes(4).toString("hex");
  const stamp = Date.now();
  const pwd = `ClearCod!Rbac${randomBytes(5).toString("hex")}7`;

  const emailOwnerA = `rbac-ownera-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailOwnerB = `rbac-ownerb-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailAdmin = `rbac-admin-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailFinanceNew = `rbac-fin-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailOpsNew = `rbac-ops-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailViewer = `rbac-view-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailRevoke = `rbac-rev-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailExpire = `rbac-exp-${stamp}-${runHex}@synthetic.clearcod.invalid`;
  const emailUnverified = `rbac-unv-${stamp}-${runHex}@synthetic.clearcod.invalid`;

  let baseUrl!: string;
  let authSecret!: string;
  let captureFilePath!: string;
  let appPooledUrl!: URL;
  let appDbClient!: Client;
  let authDbClient!: Client;
  let ownerDbClient!: Client;

  let ownerA!: TestUser;
  let ownerB!: TestUser;
  let userAdmin!: TestUser;
  let userFinanceNew!: TestUser;
  let userOpsNew!: TestUser;
  let userViewer!: TestUser;

  let orgIdA!: string;
  let orgIdB!: string;
  let ownerAMembershipId!: string;
  let viewerMembershipId!: string;
  let opsMembershipId!: string;

  async function registerAndVerifyAccount(
    name: string,
    email: string,
    completeProfile = true,
  ): Promise<TestUser> {
    await authDbClient.query(`DELETE FROM auth."rate_limit"`);

    const regRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name,
        email,
        password: pwd,
        callbackURL: "/verify-email?verified=1",
      }),
    });
    assert.equal(regRes.status, 200, `Failed to register ${email}`);
    const regJson = (await regRes.json()) as {
      user?: { id?: string; emailVerified?: boolean };
    };
    assert.ok(regJson.user?.id);
    assert.equal(regJson.user?.emailVerified, false);

    const verifyRecord = await waitForCapturedEmail(
      captureFilePath,
      (r) => r.kind === "email_verification" && r.to.toLowerCase() === email.toLowerCase(),
    );
    const verifyRes = await fetch(verifyRecord.actionUrl!, { redirect: "manual" });
    assert.equal(verifyRes.status, 302);
    assert.match(verifyRes.headers.get("location") ?? "", /verified=1/);

    const loginRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ email, password: pwd }),
    });
    assert.equal(loginRes.status, 200);
    const cookieHeader = extractCookies(loginRes);

    const user: TestUser = {
      authUserId: regJson.user.id,
      email,
      name,
      cookieHeader,
    };

    if (completeProfile) {
      const mapRes = await fetch(`${baseUrl}/api/account/profile-setup`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: cookieHeader,
        },
        body: "{}",
      });
      assert.ok(mapRes.status === 200 || mapRes.status === 201);
      const mapJson = (await mapRes.json()) as { profile?: { id?: string } };
      user.domainUserId = mapJson.profile?.id;
    }

    return user;
  }

  async function onboardOrg(user: TestUser, businessName: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/organizations/onboarding`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: user.cookieHeader,
      },
      body: JSON.stringify({
        businessName,
        country: "BD",
        currency: "BDT",
        timezone: "Asia/Dhaka",
      }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { organization?: { id?: string } };
    assert.ok(body.organization?.id);
    return body.organization.id;
  }

  async function sendInviteAndCaptureToken(
    owner: TestUser,
    orgId: string,
    targetEmail: string,
    role: string,
  ): Promise<{ invitationId: string; rawToken: string }> {
    const beforeCount = readCapturedEmails(captureFilePath).filter(
      (r) => r.kind === "organization_invitation" && r.to.toLowerCase() === targetEmail.toLowerCase(),
    ).length;

    const res = await fetch(`${baseUrl}/api/team/invitations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: owner.cookieHeader,
      },
      body: JSON.stringify({
        organizationId: orgId,
        email: targetEmail,
        role,
      }),
    });
    assert.equal(res.status, 201, `Invite failed for ${targetEmail} (${role})`);
    const body = (await res.json()) as {
      invitation?: { invitationId?: string };
    };
    const invitationId = body.invitation?.invitationId ?? "";
    assert.ok(invitationId);

    const captured = await waitForCapturedEmail(
      captureFilePath,
      (r) =>
        r.kind === "organization_invitation" &&
        r.to.toLowerCase() === targetEmail.toLowerCase(),
      beforeCount,
    );
    const rawToken = extractTokenFromFragmentUrl(captured.actionUrl!);
    return { invitationId, rawToken };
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
    const parsedBase = new URL((runtimeEnv.get("BETTER_AUTH_URL") ?? "").trim());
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
    captureFilePath = emailPolicy.captureFilePath!;

    const health = await fetch(`${baseUrl}/login`, { redirect: "manual" });
    assert.equal(health.status, 200);

    appDbClient = new Client({ connectionString: appPooledUrl.toString() });
    authDbClient = new Client({ connectionString: authUrl.toString() });
    ownerDbClient = new Client({ connectionString: ownerUrl.toString() });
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

    ownerA = await registerAndVerifyAccount(`Owner Alpha ${runHex}`, emailOwnerA, true);
    ownerB = await registerAndVerifyAccount(`Owner Beta ${runHex}`, emailOwnerB, true);
    userAdmin = await registerAndVerifyAccount(`Admin Existing ${runHex}`, emailAdmin, true);
    userViewer = await registerAndVerifyAccount(`Viewer Existing ${runHex}`, emailViewer, true);

    orgIdA = await onboardOrg(ownerA, `Alpha Commerce ${runHex}`);
    orgIdB = await onboardOrg(ownerB, `Beta Logistics ${runHex}`);

    const ownMemRes = await ownerDbClient.query<{ id: string }>(
      `SELECT id FROM public.organization_memberships WHERE organization_id = $1 AND user_id = $2`,
      [orgIdA, ownerA.domainUserId],
    );
    ownerAMembershipId = ownMemRes.rows[0]!.id;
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

  test("RBAC-1: unauthenticated, unverified, GET, and cross-origin requests are rejected", async () => {
    // Unauthenticated API & page checks
    assert.equal((await fetch(`${baseUrl}/api/team`)).status, 401);
    const unauthTeamPage = await fetch(`${baseUrl}/dashboard/team`, {
      redirect: "manual",
    });
    assert.ok(unauthTeamPage.status === 307 || unauthTeamPage.status === 302);
    assert.match(unauthTeamPage.headers.get("location") ?? "", /\/login/);

    // GET disallowed on mutation/token routes (no GET side effects or query-string tokens)
    for (const path of [
      "/api/team/invitations",
      "/api/invitations/preview",
      "/api/invitations/accept",
      "/api/organizations/select",
    ]) {
      assert.equal(
        (await fetch(`${baseUrl}${path}`, { headers: { cookie: ownerA.cookieHeader } }))
          .status,
        405,
        `Expected 405 on GET ${path}`,
      );
    }

    // Cross-origin CSRF blocked on POST routes
    for (const path of [
      "/api/team/invitations",
      "/api/invitations/accept",
      "/api/organizations/select",
    ]) {
      const badOrigin = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil-untrusted.example.com",
          cookie: ownerA.cookieHeader,
        },
        body: "{}",
      });
      assert.equal(badOrigin.status, 403, `Expected 403 CSRF on ${path}`);
    }

    // Unverified user rejected
    await authDbClient.query(`DELETE FROM auth."rate_limit"`);
    const regUnv = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name: `Unv ${runHex}`,
        email: emailUnverified,
        password: pwd,
      }),
    });
    const unvJson = (await regUnv.json()) as { user?: { id?: string } };
    const simId = `rbac-unv-${runHex}`;
    const simTok = `rbac-unv-tok-${randomBytes(16).toString("hex")}`;
    await authDbClient.query(
      `INSERT INTO auth."session" (id, token, user_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`,
      [simId, simTok, unvJson.user!.id],
    );
    const unvCookie = signBetterAuthCookie(simTok, authSecret);
    assert.equal(
      (await fetch(`${baseUrl}/api/team`, { headers: { cookie: unvCookie } })).status,
      403,
    );
    await authDbClient.query(`DELETE FROM auth."session" WHERE id = $1`, [simId]);
  });

  test("RBAC-2: OWNER invitation stores SHA-256 hash only, rejects OWNER role invites, and blocks duplicate active invites", async () => {
    // Reject OWNER role invitation
    const ownerRoleInvite = await fetch(`${baseUrl}/api/team/invitations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: ownerA.cookieHeader,
      },
      body: JSON.stringify({
        organizationId: orgIdA,
        email: emailAdmin,
        role: "OWNER",
      }),
    });
    assert.equal(ownerRoleInvite.status, 400);

    // Valid OWNER invitation for ADMIN
    const { invitationId, rawToken } = await sendInviteAndCaptureToken(
      ownerA,
      orgIdA,
      emailAdmin,
      "ADMIN",
    );

    // Confirm DB stores ONLY SHA-256 hash (never raw token!)
    const dbInv = await ownerDbClient.query<{ token_hash: string }>(
      `SELECT token_hash FROM public.organization_invitations WHERE id = $1`,
      [invitationId],
    );
    const expectedHash = createHash("sha256").update(rawToken, "utf8").digest("hex");
    assert.equal(dbInv.rows[0]?.token_hash, expectedHash);
    assert.notEqual(dbInv.rows[0]?.token_hash, rawToken);

    // Duplicate pending invitation blocked (409)
    const dupRes = await fetch(`${baseUrl}/api/team/invitations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: ownerA.cookieHeader,
      },
      body: JSON.stringify({
        organizationId: orgIdA,
        email: emailAdmin,
        role: "VIEWER",
      }),
    });
    assert.equal(dupRes.status, 409);

    // Preview via POST JSON body works (and does NOT leak invitedEmail or token_hash)
    const previewRes = await fetch(`${baseUrl}/api/invitations/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ token: rawToken }),
    });
    assert.equal(previewRes.status, 200);
    const previewBody = await previewRes.text();
    assert.equal(previewBody.includes(rawToken), false);
    assert.equal(previewBody.includes(expectedHash), false);
    assert.equal(previewBody.includes(emailAdmin), false);

    // Wrong verified email cannot accept someone else's invitation (403)
    const wrongEmailAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userViewer.cookieHeader,
      },
      body: JSON.stringify({ token: rawToken }),
    });
    assert.equal(wrongEmailAccept.status, 403);

    // Existing verified & mapped userAdmin accepts invitation cleanly
    const acceptRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userAdmin.cookieHeader,
      },
      body: JSON.stringify({ token: rawToken }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptJson = (await acceptRes.json()) as {
      organizationId?: string;
      role?: string;
    };
    assert.equal(acceptJson.organizationId, orgIdA);
    assert.equal(acceptJson.role, "ADMIN");

    // Replaying the consumed invitation MUST fail (409)
    const replayRes = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userAdmin.cookieHeader,
      },
      body: JSON.stringify({ token: rawToken }),
    });
    assert.equal(replayRes.status, 409);
  });

  test("RBAC-3: resend invalidates previous token; revoked and expired invitations are rejected", async () => {
    // 1. Resend rotates token and invalidates the old token
    const first = await sendInviteAndCaptureToken(
      ownerA,
      orgIdA,
      emailViewer,
      "VIEWER",
    );

    const beforeResendCount = readCapturedEmails(captureFilePath).filter(
      (r) =>
        r.kind === "organization_invitation" &&
        r.to.toLowerCase() === emailViewer.toLowerCase(),
    ).length;

    const resendRes = await fetch(
      `${baseUrl}/api/team/invitations/${first.invitationId}/resend`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({ organizationId: orgIdA }),
      },
    );
    assert.equal(resendRes.status, 200);

    const resentMail = await waitForCapturedEmail(
      captureFilePath,
      (r) =>
        r.kind === "organization_invitation" &&
        r.to.toLowerCase() === emailViewer.toLowerCase(),
      beforeResendCount,
    );
    const rotatedToken = extractTokenFromFragmentUrl(resentMail.actionUrl!);
    assert.notEqual(rotatedToken, first.rawToken);

    // Old token MUST fail
    const oldTokenAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userViewer.cookieHeader,
      },
      body: JSON.stringify({ token: first.rawToken }),
    });
    assert.equal(oldTokenAccept.status, 400);

    // Rotated new token succeeds
    const newTokenAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userViewer.cookieHeader,
      },
      body: JSON.stringify({ token: rotatedToken }),
    });
    assert.equal(newTokenAccept.status, 200);
    const newAcceptJson = (await newTokenAccept.json()) as {
      membershipId?: string;
    };
    viewerMembershipId = newAcceptJson.membershipId!;

    // 2. Revoked invitation is rejected (410)
    const revInvite = await sendInviteAndCaptureToken(
      ownerA,
      orgIdA,
      emailRevoke,
      "VIEWER",
    );
    const revokeRes = await fetch(
      `${baseUrl}/api/team/invitations/${revInvite.invitationId}/revoke`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({ organizationId: orgIdA }),
      },
    );
    assert.equal(revokeRes.status, 200);

    const revUser = await registerAndVerifyAccount(`Revoked User ${runHex}`, emailRevoke, true);
    const acceptRevoked = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: revUser.cookieHeader,
      },
      body: JSON.stringify({ token: revInvite.rawToken }),
    });
    assert.equal(acceptRevoked.status, 410);

    // 3. Expired invitation is rejected (410)
    const expInvite = await sendInviteAndCaptureToken(
      ownerA,
      orgIdA,
      emailExpire,
      "VIEWER",
    );
    await ownerDbClient.query(
      `UPDATE public.organization_invitations SET expires_at = now() - interval '1 hour' WHERE id = $1`,
      [expInvite.invitationId],
    );
    const expUser = await registerAndVerifyAccount(`Expired User ${runHex}`, emailExpire, true);
    const acceptExpired = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: expUser.cookieHeader,
      },
      body: JSON.stringify({ token: expInvite.rawToken }),
    });
    assert.equal(acceptExpired.status, 410);
  });

  test("RBAC-4: newly registered user accepts invitation without creating own org, and concurrent acceptance creates only 1 membership", async () => {
    // Invite brand-new emails BEFORE those users even exist!
    const finInvite = await sendInviteAndCaptureToken(
      ownerA,
      orgIdA,
      emailFinanceNew,
      "FINANCE",
    );
    const opsInvite = await sendInviteAndCaptureToken(
      ownerA,
      orgIdA,
      emailOpsNew,
      "OPERATIONS",
    );

    // Register & verify Finance user WITHOUT profile setup first -> accept fails with 403 DOMAIN_IDENTITY_REQUIRED
    userFinanceNew = await registerAndVerifyAccount(
      `Finance New ${runHex}`,
      emailFinanceNew,
      false,
    );
    const beforeMapAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userFinanceNew.cookieHeader,
      },
      body: JSON.stringify({ token: finInvite.rawToken }),
    });
    assert.equal(beforeMapAccept.status, 403);

    // Complete ONLY profile setup (NO business onboarding!) -> acceptance succeeds!
    const profRes = await fetch(`${baseUrl}/api/account/profile-setup`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userFinanceNew.cookieHeader,
      },
      body: "{}",
    });
    assert.equal(profRes.status, 201);
    const profJson = (await profRes.json()) as { profile?: { id?: string } };
    userFinanceNew.domainUserId = profJson.profile?.id;

    const afterMapAccept = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userFinanceNew.cookieHeader,
      },
      body: JSON.stringify({ token: finInvite.rawToken }),
    });
    assert.equal(afterMapAccept.status, 200);
    const finJson = (await afterMapAccept.json()) as { role?: string };
    assert.equal(finJson.role, "FINANCE");

    // Register, verify & map Operations user, then fire 4 CONCURRENT accept requests for same token
    userOpsNew = await registerAndVerifyAccount(
      `Operations New ${runHex}`,
      emailOpsNew,
      true,
    );

    const raceResponses = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${baseUrl}/api/invitations/accept`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: baseUrl,
            cookie: userOpsNew.cookieHeader,
          },
          body: JSON.stringify({ token: opsInvite.rawToken }),
        }),
      ),
    );
    const raceParsed = await Promise.all(
      raceResponses.map(async (r) => ({
        status: r.status,
        body: (await r.json()) as { membershipId?: string },
      })),
    );

    const successes = raceParsed.filter((p) => p.status === 200);
    const conflicts = raceParsed.filter((p) => p.status === 409);
    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 3);
    opsMembershipId = successes[0]!.body.membershipId!;

    const dbOpsMemCount = await ownerDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.organization_memberships WHERE organization_id = $1 AND user_id = $2`,
      [orgIdA, userOpsNew.domainUserId],
    );
    assert.equal(dbOpsMemCount.rows[0]?.cnt, 1);
  });

  test("RBAC-5: all 5 roles enforce explicit permission boundaries (positive controls + strict denials)", async () => {
    // 1. OWNER: team:read (200), UI shows Invite Member
    const ownerTeam = await fetch(
      `${baseUrl}/api/team?organizationId=${encodeURIComponent(orgIdA)}`,
      { headers: { cookie: ownerA.cookieHeader } },
    );
    assert.equal(ownerTeam.status, 200);
    const ownerTeamJson = (await ownerTeam.json()) as {
      capabilities?: { canInvite?: boolean; canManageMembers?: boolean };
    };
    assert.equal(ownerTeamJson.capabilities?.canInvite, true);
    assert.equal(ownerTeamJson.capabilities?.canManageMembers, true);

    // 2. ADMIN: team:read (200 positive control!), CANNOT invite or manage members (403)
    const adminTeam = await fetch(
      `${baseUrl}/api/team?organizationId=${encodeURIComponent(orgIdA)}`,
      { headers: { cookie: userAdmin.cookieHeader } },
    );
    assert.equal(adminTeam.status, 200);
    const adminTeamJson = (await adminTeam.json()) as {
      capabilities?: { canInvite?: boolean; canManageMembers?: boolean };
    };
    assert.equal(adminTeamJson.capabilities?.canInvite, false);
    assert.equal(adminTeamJson.capabilities?.canManageMembers, false);

    const adminInviteDeny = await fetch(`${baseUrl}/api/team/invitations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userAdmin.cookieHeader,
      },
      body: JSON.stringify({
        organizationId: orgIdA,
        email: `admin-deny-${runHex}@synthetic.clearcod.invalid`,
        role: "VIEWER",
      }),
    });
    assert.equal(adminInviteDeny.status, 403);

    const adminRoleEditDeny = await fetch(
      `${baseUrl}/api/team/members/${viewerMembershipId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: userAdmin.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "CHANGE_ROLE",
          newRole: "FINANCE",
        }),
      },
    );
    assert.equal(adminRoleEditDeny.status, 403);

    // 3. FINANCE, OPERATIONS, VIEWER: workspace:read (200 positive control!), team:read & mutations (403)
    for (const [label, usr] of [
      ["FINANCE", userFinanceNew],
      ["OPERATIONS", userOpsNew],
      ["VIEWER", userViewer],
    ] as const) {
      const wsRead = await fetch(
        `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdA)}`,
        { headers: { cookie: usr.cookieHeader } },
      );
      assert.equal(wsRead.status, 200, `${label} should read authorized workspace`);

      const teamReadDeny = await fetch(
        `${baseUrl}/api/team?organizationId=${encodeURIComponent(orgIdA)}`,
        { headers: { cookie: usr.cookieHeader } },
      );
      assert.equal(teamReadDeny.status, 403, `${label} must be denied team:read`);

      const teamPage = await fetch(`${baseUrl}/dashboard/team`, {
        redirect: "manual",
        headers: { cookie: usr.cookieHeader },
      });
      assert.equal(teamPage.status, 200);
      const html = await teamPage.text();
      assert.ok(
        html.includes("Access Restricted"),
        `${label} /dashboard/team must show restricted notice without leaking team data`,
      );
      assert.equal(html.includes(emailOwnerA), false);
    }
  });

  test("RBAC-6: OWNER member role change, suspension, reactivation, OWNER protection, self-protection, and concurrent mutation serialization", async () => {
    // 1. OWNER cannot suspend or edit self (403)
    const selfSuspend = await fetch(
      `${baseUrl}/api/team/members/${ownerAMembershipId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "SUSPEND",
        }),
      },
    );
    assert.equal(selfSuspend.status, 403);

    // 2. OWNER cannot promote non-owner to OWNER (400)
    const promoteOwner = await fetch(
      `${baseUrl}/api/team/members/${viewerMembershipId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "CHANGE_ROLE",
          newRole: "OWNER",
        }),
      },
    );
    assert.equal(promoteOwner.status, 400);

    // 3. OWNER changes Viewer -> OPERATIONS (200 + audit log)
    const changeRole = await fetch(
      `${baseUrl}/api/team/members/${viewerMembershipId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "CHANGE_ROLE",
          newRole: "OPERATIONS",
        }),
      },
    );
    assert.equal(changeRole.status, 200);

    // 4. OWNER suspends userViewer -> immediate access revocation!
    const suspendRes = await fetch(
      `${baseUrl}/api/team/members/${viewerMembershipId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "SUSPEND",
        }),
      },
    );
    assert.equal(suspendRes.status, 200);

    const suspendedAccess = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdA)}`,
      { headers: { cookie: userViewer.cookieHeader } },
    );
    assert.equal(suspendedAccess.status, 403);

    // Inviting a suspended member is blocked (cannot bypass suspension via invite)
    const inviteSuspended = await fetch(`${baseUrl}/api/team/invitations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: ownerA.cookieHeader,
      },
      body: JSON.stringify({
        organizationId: orgIdA,
        email: emailViewer,
        role: "ADMIN",
      }),
    });
    assert.equal(inviteSuspended.status, 409);

    // 5. OWNER reactivates userViewer -> access restored!
    const reactivateRes = await fetch(
      `${baseUrl}/api/team/members/${viewerMembershipId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "REACTIVATE",
        }),
      },
    );
    assert.equal(reactivateRes.status, 200);

    const restoredAccess = await fetch(
      `${baseUrl}/api/organizations/current?organizationId=${encodeURIComponent(orgIdA)}`,
      { headers: { cookie: userViewer.cookieHeader } },
    );
    assert.equal(restoredAccess.status, 200);

    // 6. Concurrent conflicting membership changes on userOpsNew (CHANGE_ROLE vs SUSPEND) serialize cleanly
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/team/members/${opsMembershipId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "CHANGE_ROLE",
          newRole: "FINANCE",
        }),
      }),
      fetch(`${baseUrl}/api/team/members/${opsMembershipId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "SUSPEND",
        }),
      }),
    ]);
    // Both must either succeed in valid order (CHANGE_ROLE then SUSPEND -> [200, 200])
    // or SUSPEND wins first and CHANGE_ROLE rejects inactive member ([400, 200])
    assert.ok(
      (r1.status === 200 && r2.status === 200) ||
        (r1.status === 400 && r2.status === 200),
      `Unexpected concurrent mutation outcomes: [${r1.status}, ${r2.status}]`,
    );

    // 7. Transaction rollback atomicity: rolled-back role change leaves DB & audit log untouched
    const beforeAudits = await ownerDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.audit_logs WHERE organization_id = $1 AND entity_id = $2`,
      [orgIdA, viewerMembershipId],
    );
    await appDbClient.query("BEGIN");
    await appDbClient.query(
      `SELECT * FROM public.manage_organization_member($1, $2::uuid, $3::uuid, 'CHANGE_ROLE', 'FINANCE', $4)`,
      [ownerA.authUserId, orgIdA, viewerMembershipId, `rb-${runHex}`],
    );
    await appDbClient.query("ROLLBACK");

    const afterAudits = await ownerDbClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.audit_logs WHERE organization_id = $1 AND entity_id = $2`,
      [orgIdA, viewerMembershipId],
    );
    assert.equal(afterAudits.rows[0]?.cnt, beforeAudits.rows[0]?.cnt);
  });

  test("RBAC-7: cross-tenant team isolation, multi-workspace selector enforcement, and pooled connection isolation", async () => {
    // 1. Cross-tenant attacks: ownerA cannot view or mutate orgB team
    const crossRead = await fetch(
      `${baseUrl}/api/team?organizationId=${encodeURIComponent(orgIdB)}`,
      { headers: { cookie: ownerA.cookieHeader } },
    );
    assert.equal(crossRead.status, 403);

    const crossMemberId = (
      await ownerDbClient.query<{ id: string }>(
        `SELECT id FROM public.organization_memberships WHERE organization_id = $1 LIMIT 1`,
        [orgIdB],
      )
    ).rows[0]!.id;

    const crossMutate = await fetch(
      `${baseUrl}/api/team/members/${crossMemberId}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: baseUrl,
          cookie: ownerA.cookieHeader,
        },
        body: JSON.stringify({
          organizationId: orgIdA,
          action: "SUSPEND",
        }),
      },
    );
    assert.equal(crossMutate.status, 404);

    // 2. Multi-workspace: ownerB invites userAdmin (already ADMIN in orgA) to orgB as FINANCE
    const orgBInvite = await sendInviteAndCaptureToken(
      ownerB,
      orgIdB,
      emailAdmin,
      "FINANCE",
    );
    const acceptB = await fetch(`${baseUrl}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userAdmin.cookieHeader,
      },
      body: JSON.stringify({ token: orgBInvite.rawToken }),
    });
    assert.equal(acceptB.status, 200);

    // Without clearcod_active_org_id cookie: NEVER arbitrarily picks one -> 409 WORKSPACE_SELECTION_REQUIRED!
    const ambiguousApi = await fetch(`${baseUrl}/api/organizations/current`, {
      headers: { cookie: userAdmin.cookieHeader },
    });
    assert.equal(ambiguousApi.status, 409);
    const ambiguousJson = (await ambiguousApi.json()) as { code?: string };
    assert.equal(ambiguousJson.code, "WORKSPACE_SELECTION_REQUIRED");

    const selectorPage = await fetch(`${baseUrl}/dashboard`, {
      redirect: "manual",
      headers: { cookie: userAdmin.cookieHeader },
    });
    assert.equal(selectorPage.status, 200);
    const selectorHtml = await selectorPage.text();
    assert.ok(selectorHtml.includes("Choose a business workspace"));

    // Select orgB via POST /api/organizations/select -> role is FINANCE -> team:read denied (403)!
    const selectBRes = await fetch(`${baseUrl}/api/organizations/select`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userAdmin.cookieHeader,
      },
      body: JSON.stringify({ organizationId: orgIdB }),
    });
    assert.equal(selectBRes.status, 200);
    const cookieWithOrgB = mergeCookies(userAdmin.cookieHeader, selectBRes);

    const orgBTeamDeny = await fetch(`${baseUrl}/api/team`, {
      headers: { cookie: cookieWithOrgB },
    });
    assert.equal(orgBTeamDeny.status, 403);

    // Switch to orgA -> role is ADMIN -> team:read allowed (200)!
    const selectARes = await fetch(`${baseUrl}/api/organizations/select`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: userAdmin.cookieHeader,
      },
      body: JSON.stringify({ organizationId: orgIdA }),
    });
    assert.equal(selectARes.status, 200);
    const cookieWithOrgA = mergeCookies(userAdmin.cookieHeader, selectARes);

    const orgATeamOk = await fetch(`${baseUrl}/api/team`, {
      headers: { cookie: cookieWithOrgA },
    });
    assert.equal(orgATeamOk.status, 200);

    // Unauthorized workspace selection rejected (403)
    const selectUnauth = await fetch(`${baseUrl}/api/organizations/select`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: baseUrl,
        cookie: ownerA.cookieHeader,
      },
      body: JSON.stringify({ organizationId: orgIdB }),
    });
    assert.equal(selectUnauth.status, 403);

    // Single-slot Pool reuse isolation check on organization_invitations
    const singlePool = new Pool({ connectionString: appPooledUrl.toString(), max: 1 });
    try {
      const c1 = await singlePool.connect();
      try {
        await c1.query("BEGIN");
        await c1.query(
          "SELECT pg_catalog.set_config('app.current_org_id', $1, true)",
          [orgIdA],
        );
        const inside = await c1.query("SELECT id FROM public.organization_invitations");
        assert.ok(inside.rows.length >= 1);
        await c1.query("COMMIT");
      } finally {
        c1.release();
      }
      const c2 = await singlePool.connect();
      try {
        const afterCommit = await c2.query("SELECT id FROM public.organization_invitations");
        assert.equal(afterCommit.rows.length, 0);
      } finally {
        c2.release();
      }
    } finally {
      await singlePool.end();
    }
  });

  test("RBAC-8: least-privilege DB roles, PUBLIC/unauthorized function revocation, and financial write restrictions remain intact", async () => {
    const pubChecks = await ownerDbClient.query<{
      p1: boolean;
      p2: boolean;
      p3: boolean;
      p4: boolean;
    }>(
      `SELECT
         has_function_privilege('public', 'public.list_organization_team_members(text, uuid)', 'EXECUTE') AS p1,
         has_function_privilege('public', 'public.create_organization_invitation(text, uuid, text, text, text, timestamptz, text)', 'EXECUTE') AS p2,
         has_function_privilege('public', 'public.accept_organization_invitation(text, text, text)', 'EXECUTE') AS p3,
         has_function_privilege('public', 'public.manage_organization_member(text, uuid, uuid, text, text, text)', 'EXECUTE') AS p4`,
    );
    assert.deepEqual(pubChecks.rows[0], {
      p1: false,
      p2: false,
      p3: false,
      p4: false,
    });

    // clearcod_auth cannot execute team functions or read organization_invitations
    await assert.rejects(
      () =>
        authDbClient.query(
          `SELECT * FROM public.list_organization_team_members($1, $2::uuid)`,
          [ownerA.authUserId, orgIdA],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );
    await assert.rejects(
      () => authDbClient.query(`SELECT 1 FROM public.organization_invitations LIMIT 1`),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );

    // clearcod_team_definer has zero financial/delete/sensitive-auth privileges
    const defCheck = await ownerDbClient.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
      can_orders: boolean;
      can_receipts: boolean;
      can_batches: boolean;
      can_delete_members: boolean;
      can_delete_invites: boolean;
      can_auth_account: boolean;
      can_auth_session: boolean;
    }>(
      `SELECT
         r.rolcanlogin,
         r.rolsuper,
         r.rolbypassrls,
         has_table_privilege('clearcod_team_definer', 'public.orders', 'SELECT') AS can_orders,
         has_table_privilege('clearcod_team_definer', 'public.receipts', 'SELECT') AS can_receipts,
         has_table_privilege('clearcod_team_definer', 'public.settlement_batches', 'SELECT') AS can_batches,
         has_table_privilege('clearcod_team_definer', 'public.organization_memberships', 'DELETE') AS can_delete_members,
         has_table_privilege('clearcod_team_definer', 'public.organization_invitations', 'DELETE') AS can_delete_invites,
         has_table_privilege('clearcod_team_definer', 'auth."account"', 'SELECT') AS can_auth_account,
         has_table_privilege('clearcod_team_definer', 'auth."session"', 'SELECT') AS can_auth_session
       FROM pg_roles r
      WHERE r.rolname = 'clearcod_team_definer'`,
    );
    assert.deepEqual(defCheck.rows[0], {
      rolcanlogin: false,
      rolsuper: false,
      rolbypassrls: false,
      can_orders: false,
      can_receipts: false,
      can_batches: false,
      can_delete_members: false,
      can_delete_invites: false,
      can_auth_account: false,
      can_auth_session: false,
    });

    // clearcod_app retains zero direct write permissions on invitations, memberships, or financial tables
    for (const denied of [
      `INSERT INTO public.organization_invitations (organization_id, invited_email, role, invited_by_user_id, token_hash, expires_at) VALUES (gen_random_uuid(), 'x@y.com', 'VIEWER', gen_random_uuid(), repeat('a', 64), now() + interval '1 day')`,
      `UPDATE public.organization_memberships SET role = 'OWNER' WHERE false`,
      `DELETE FROM public.organization_memberships WHERE false`,
      `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha) VALUES (gen_random_uuid(), 'DENY', '2026-11-29', 1000)`,
      `SELECT id FROM public.users LIMIT 1`,
    ]) {
      await assert.rejects(
        () => appDbClient.query(denied),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
    }
  });
});
