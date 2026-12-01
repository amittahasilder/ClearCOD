import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { TLSSocket } from "node:tls";
import { Client, Pool } from "pg";

import { ACTIVE_ORG_COOKIE_NAME } from "../../src/lib/rbac/permissions.ts";
import { evaluateSyntheticImportPolicy } from "../../src/server/services/import-preview-policy.ts";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const APP_BASE_URL = "http://127.0.0.1:3001";
const CAPTURE_FILE = ".tmp-email-capture/outbox.jsonl";
const ALLOWLIST_FILE = ".tmp-email-capture/synthetic-import-allowlist.json";

interface CapturedEmail {
  readonly kind: string;
  readonly to: string;
  readonly html: string;
  readonly text: string;
}

class CookieJar {
  private readonly cookies = new Map<string, string>();

  absorb(headers: Headers): void {
    const setCookies =
      typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const firstPart = raw.split(";")[0]?.trim() ?? "";
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx <= 0) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const value = firstPart.slice(eqIdx + 1).trim();
      if (!value || /Max-Age=0/i.test(raw)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  set(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  header(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

function assertSafeDevUrl(rawUrl: string, label: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(`ABORT: ${label} targets forbidden production endpoint.`);
  }
  if (!parsed.hostname.startsWith(REQUIRED_DEV_PREFIX)) {
    throw new Error(`ABORT: ${label} does not target approved dev endpoint.`);
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error(`ABORT: ${label} must target database clearcod.`);
  }
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed;
}

function assertTlsVerified(client: Client, label: string): void {
  const stream = (
    client as unknown as { connection?: { stream?: Partial<TLSSocket> } }
  ).connection?.stream;
  assert.equal(stream?.encrypted, true, `${label}: TLS must be encrypted`);
  assert.equal(stream?.authorized, true, `${label}: TLS must be verified`);
}

function readCapturedEmails(): CapturedEmail[] {
  if (!existsSync(CAPTURE_FILE)) return [];
  const raw = readFileSync(CAPTURE_FILE, "utf8").trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CapturedEmail);
}

function extractUrlFromText(text: string, pathFragment: string): string {
  const match = text.match(/https?:\/\/127\.0\.0\.1:3001[^\s"'<>]+/g) ?? [];
  const found = match.find((u) => u.includes(pathFragment));
  assert.ok(found, `Expected captured email link containing ${pathFragment}`);
  return found;
}

describe("ClearCOD Step 10B — Secure Merchant Receipt Management Live Integration Suite", () => {
  const runTag = `s10b-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;
  let appPool!: Pool;

  let orgAId = "";
  let orgBId = "";
  let courierAId = "";
  let courierBId = "";

  let ownerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let adminA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let demotedFinanceA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let opsA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let viewerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let suspendedA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let unverifiedJar!: CookieJar;
  let ownerB!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;

  let demotedMembershipId = "";
  let createdReceiptId = "";
  let createdReceiptRef = "";
  let createdIdempKey = "";
  let legacyBatchId = "";
  let legacyReceiptId = "";

  async function apiFetch(
    urlPath: string,
    options: {
      method?: string;
      jar?: CookieJar;
      body?: unknown;
      origin?: string | null;
      headers?: Record<string, string>;
    } = {},
  ): Promise<{ res: Response; json: Record<string, unknown> | null; text: string }> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.jar) {
      const c = options.jar.header();
      if (c) headers.cookie = c;
    }
    const method = options.method ?? "GET";
    if (options.origin !== null && method !== "GET" && method !== "HEAD") {
      headers.origin = options.origin ?? APP_BASE_URL;
    }

    let bodyInit: BodyInit | undefined;
    if (options.body !== undefined) {
      if (!headers["content-type"] && !headers["Content-Type"]) {
        headers["content-type"] = "application/json";
      }
      bodyInit =
        typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body);
    }

    const res = await fetch(`${APP_BASE_URL}${urlPath}`, {
      method,
      headers,
      body: bodyInit,
      redirect: "manual",
    });
    if (options.jar) options.jar.absorb(res.headers);
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { res, json, text };
  }

  async function registerVerifyAndLogin(
    email: string,
    password: string,
    name: string,
  ): Promise<{ email: string; jar: CookieJar; domainUserId: string }> {
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const jar = new CookieJar();
    const beforeCount = readCapturedEmails().length;

    const signUpRes = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { email, password, name },
    });
    assert.equal(signUpRes.res.status, 200, `Sign-up failed: ${signUpRes.text}`);

    const authRow = await authClient.query<{ id: string }>(
      `SELECT id FROM auth."user" WHERE lower(email) = lower($1)`,
      [email],
    );
    const authUserId = authRow.rows[0]!.id;

    const emails = readCapturedEmails().slice(beforeCount);
    const verifyEmail = emails.find(
      (m) => m.to.toLowerCase() === email.toLowerCase(),
    );
    assert.ok(verifyEmail);
    const verifyUrl = extractUrlFromText(
      verifyEmail.text || verifyEmail.html,
      "/api/auth/verify-email",
    );
    const verifyResp = await fetch(verifyUrl, {
      headers: { cookie: jar.header() },
      redirect: "manual",
    });
    jar.absorb(verifyResp.headers);

    const loginRes = await apiFetch("/api/auth/sign-in/email", {
      method: "POST",
      jar,
      body: { email, password },
    });
    assert.equal(loginRes.res.status, 200);

    const mapRes = await apiFetch("/api/account/profile-setup", {
      method: "POST",
      jar,
      body: {},
    });
    assert.ok(mapRes.res.status === 200 || mapRes.res.status === 201);

    const domRow = await ownerClient.query<{ id: string }>(
      `SELECT id FROM public.users WHERE auth_user_id = $1`,
      [authUserId],
    );
    return { email, jar, domainUserId: domRow.rows[0]!.id };
  }

  async function addMemberDirectly(
    orgId: string,
    user: { domainUserId: string; jar: CookieJar },
    role: "ADMIN" | "FINANCE" | "OPERATIONS" | "VIEWER",
    status: "ACTIVE" | "SUSPENDED" = "ACTIVE",
  ): Promise<string> {
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const ins = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [orgId, user.domainUserId, role, status],
      );
      await ownerClient.query("COMMIT");
      user.jar.set(ACTIVE_ORG_COOKIE_NAME, orgId);
      return ins.rows[0]!.id;
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  before(async () => {
    process.loadEnvFile(RUNTIME_ENV_FILE);
    process.loadEnvFile(MIGRATION_ENV_FILE);

    const appUrl = assertSafeDevUrl(process.env.DATABASE_URL ?? "", "DATABASE_URL");
    const authUrl = assertSafeDevUrl(process.env.AUTH_DATABASE_URL ?? "", "AUTH_DATABASE_URL");
    const ownerUrl = assertSafeDevUrl(process.env.DATABASE_URL_UNPOOLED ?? "", "DATABASE_URL_UNPOOLED");

    ownerClient = new Client({ connectionString: ownerUrl.toString() });
    authClient = new Client({ connectionString: authUrl.toString() });
    appPool = new Pool({ connectionString: appUrl.toString(), max: 4 });

    await ownerClient.connect();
    await authClient.connect();
    assertTlsVerified(ownerClient, "clearcod_owner");
    assertTlsVerified(authClient, "clearcod_auth");

    const probe = await fetch(`${APP_BASE_URL}/login`, { redirect: "manual" });
    assert.equal(probe.status, 200);

    const pwd = `RcptPass!${runTag}99`;
    ownerA = await registerVerifyAndLogin(`owner-a-${runTag}@example.test`, pwd, "Owner A");
    adminA = await registerVerifyAndLogin(`admin-a-${runTag}@example.test`, pwd, "Admin A");
    financeA = await registerVerifyAndLogin(`finance-a-${runTag}@example.test`, pwd, "Finance A");
    demotedFinanceA = await registerVerifyAndLogin(`demote-a-${runTag}@example.test`, pwd, "Demoted Finance");
    opsA = await registerVerifyAndLogin(`ops-a-${runTag}@example.test`, pwd, "Ops A");
    viewerA = await registerVerifyAndLogin(`viewer-a-${runTag}@example.test`, pwd, "Viewer A");
    suspendedA = await registerVerifyAndLogin(`susp-a-${runTag}@example.test`, pwd, "Suspended A");
    ownerB = await registerVerifyAndLogin(`owner-b-${runTag}@example.test`, pwd, "Owner B");

    unverifiedJar = new CookieJar();
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const unvRes = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar: unverifiedJar,
      body: { email: `unv-${runTag}@example.test`, password: pwd, name: "Unverified" },
    });
    assert.equal(unvRes.res.status, 200);

    const orgARes = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar: ownerA.jar,
      body: { businessName: `Step10B Org A ${runTag}`, country: "BD", currency: "BDT", timezone: "Asia/Dhaka" },
    });
    assert.equal(orgARes.res.status, 201);
    orgAId = (orgARes.json?.organization as { id: string }).id;
    ownerA.jar.set(ACTIVE_ORG_COOKIE_NAME, orgAId);

    const orgBRes = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar: ownerB.jar,
      body: { businessName: `Step10B Org B ${runTag}`, country: "BD", currency: "BDT", timezone: "Asia/Dhaka" },
    });
    assert.equal(orgBRes.res.status, 201);
    orgBId = (orgBRes.json?.organization as { id: string }).id;
    ownerB.jar.set(ACTIVE_ORG_COOKIE_NAME, orgBId);

    // Put ONLY Org A in synthetic allowlist
    mkdirSync(path.dirname(ALLOWLIST_FILE), { recursive: true });
    let existingAllowed: string[] = [];
    if (existsSync(ALLOWLIST_FILE)) {
      try {
        const parsed = JSON.parse(readFileSync(ALLOWLIST_FILE, "utf8")) as {
          allowedOrganizationIds?: string[];
        };
        if (Array.isArray(parsed.allowedOrganizationIds)) {
          existingAllowed = parsed.allowedOrganizationIds;
        }
      } catch {
        existingAllowed = [];
      }
    }
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify(
        { allowedOrganizationIds: Array.from(new Set([...existingAllowed, orgAId])) },
        null,
        2,
      ),
      "utf8",
    );

    await addMemberDirectly(orgAId, adminA, "ADMIN", "ACTIVE");
    await addMemberDirectly(orgAId, financeA, "FINANCE", "ACTIVE");
    demotedMembershipId = await addMemberDirectly(orgAId, demotedFinanceA, "FINANCE", "ACTIVE");
    await addMemberDirectly(orgAId, opsA, "OPERATIONS", "ACTIVE");
    await addMemberDirectly(orgAId, viewerA, "VIEWER", "ACTIVE");
    await addMemberDirectly(orgAId, suspendedA, "FINANCE", "SUSPENDED");

    const cARes = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      headers: { "Idempotency-Key": `cour-a-${runTag}` },
      body: { code: `R10B_${runTag.slice(-5).toUpperCase()}`, displayName: "Receipt Express A" },
    });
    assert.equal(cARes.res.status, 201);
    courierAId = (cARes.json?.data as { courier: { id: string } }).courier.id;

    const cBRes = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerB.jar,
      headers: { "Idempotency-Key": `cour-b-${runTag}` },
      body: { code: `R10BB_${runTag.slice(-4).toUpperCase()}`, displayName: "Receipt Express B" },
    });
    assert.equal(cBRes.res.status, 201);
    courierBId = (cBRes.json?.data as { courier: { id: string } }).courier.id;

    // Seed a LEGACY_UNCLASSIFIED settlement batch + receipt in Org A
    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    const lbRes = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.settlement_batches (
         organization_id, courier_id, external_batch_ref, period_start, period_end,
         statement_date, currency_code, courier_reported_settlement_poisha, status, notes
       ) VALUES ($1, $2, $3, '2026-11-01', '2026-11-05', '2026-11-06', 'BDT', 100000, 'OPEN', 'Legacy batch')
       RETURNING id`,
      [orgAId, courierAId, `LEG-B-${runTag}`],
    );
    legacyBatchId = lbRes.rows[0]!.id;

    const lrRes = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.receipts (
         organization_id, courier_id, recorded_by_user_id, reference, received_date, currency_code,
         amount_poisha, payment_channel, status, note
       ) VALUES ($1, $2, $3, $4, '2026-11-07', 'BDT', 40000, 'BANK_TRANSFER', 'RECORDED', 'Legacy receipt')
       RETURNING id`,
      [orgAId, courierAId, ownerA.domainUserId, `LEG-R-${runTag}`],
    );
    legacyReceiptId = lrRes.rows[0]!.id;
    await ownerClient.query("COMMIT");
  });

  after(async () => {
    if (existsSync(ALLOWLIST_FILE)) {
      try {
        const parsed = JSON.parse(readFileSync(ALLOWLIST_FILE, "utf8")) as {
          allowedOrganizationIds?: string[];
        };
        const remaining = (parsed.allowedOrganizationIds ?? []).filter((id) => id !== orgAId);
        if (remaining.length === 0) rmSync(ALLOWLIST_FILE, { force: true });
        else writeFileSync(ALLOWLIST_FILE, JSON.stringify({ allowedOrganizationIds: remaining }, null, 2));
      } catch {
        // ignore
      }
    }
    await appPool?.end().catch(() => {});
    await ownerClient?.end().catch(() => {});
    await authClient?.end().catch(() => {});
  });

  test("RCPT-1: enforces auth, unverified, suspended, CSRF, content-type, 405, and private no-store caching", async () => {
    const unauthGet = await apiFetch("/api/receipts");
    assert.equal(unauthGet.res.status, 401);
    assert.equal(unauthGet.res.headers.get("cache-control"), "private, no-store");

    const unauthPost = await apiFetch("/api/receipts", {
      method: "POST",
      body: {
        courierId: courierAId,
        reference: `UNAUTH-${runTag}`,
        receivedDate: "2026-11-15",
        amountBdt: "100.00",
        paymentChannel: "BANK_TRANSFER",
        idempotencyKey: `unauth-${runTag}`,
      },
    });
    assert.equal(unauthPost.res.status, 401);

    const unvGet = await apiFetch("/api/receipts", { jar: unverifiedJar });
    assert.ok(unvGet.res.status === 401 || unvGet.res.status === 403);

    const suspPost = await apiFetch("/api/receipts", {
      method: "POST",
      jar: suspendedA.jar,
      body: {
        courierId: courierAId,
        reference: `SUSP-${runTag}`,
        receivedDate: "2026-11-15",
        amountBdt: "100.00",
        paymentChannel: "BANK_TRANSFER",
        idempotencyKey: `susp-${runTag}`,
      },
    });
    assert.equal(suspPost.res.status, 403);

    const csrfBad = await apiFetch("/api/receipts", {
      method: "POST",
      jar: ownerA.jar,
      origin: "https://attacker.invalid",
      body: {
        courierId: courierAId,
        reference: `CSRF-${runTag}`,
        receivedDate: "2026-11-15",
        amountBdt: "100.00",
        paymentChannel: "BANK_TRANSFER",
        idempotencyKey: `csrf-${runTag}`,
      },
    });
    assert.equal(csrfBad.res.status, 403);
    assert.equal((csrfBad.json?.error as { code?: string })?.code, "INVALID_ORIGIN");

    const badCt = await apiFetch("/api/receipts", {
      method: "POST",
      jar: ownerA.jar,
      headers: { "content-type": "text/plain" },
      body: "plain",
    });
    assert.equal(badCt.res.status, 415);

    assert.equal((await apiFetch("/api/receipts", { method: "DELETE", jar: ownerA.jar })).res.status, 405);
    assert.equal((await apiFetch(`/api/receipts/${legacyReceiptId}`, { method: "PATCH", jar: ownerA.jar, body: {} })).res.status, 405);
  });

  test("RCPT-2: enforces all five RBAC roles, unapproved workspace rejection, and fail-closed production policy", async () => {
    // OPERATIONS denied on all receipt routes
    assert.equal((await apiFetch("/api/receipts", { jar: opsA.jar })).res.status, 403);
    assert.equal((await apiFetch(`/api/receipts/${legacyReceiptId}`, { jar: opsA.jar })).res.status, 403);
    assert.equal(
      (
        await apiFetch("/api/receipts", {
          method: "POST",
          jar: opsA.jar,
          body: {
            courierId: courierAId,
            reference: `OPS-${runTag}`,
            receivedDate: "2026-11-15",
            amountBdt: "100.00",
            paymentChannel: "MFS",
            idempotencyKey: `ops-${runTag}`,
          },
        })
      ).res.status,
      403,
    );

    // VIEWER read-only
    assert.equal((await apiFetch("/api/receipts", { jar: viewerA.jar })).res.status, 200);
    assert.equal((await apiFetch(`/api/receipts/${legacyReceiptId}`, { jar: viewerA.jar })).res.status, 200);
    assert.equal(
      (
        await apiFetch("/api/receipts", {
          method: "POST",
          jar: viewerA.jar,
          body: {
            courierId: courierAId,
            reference: `VWR-${runTag}`,
            receivedDate: "2026-11-15",
            amountBdt: "100.00",
            paymentChannel: "MFS",
            idempotencyKey: `vwr-${runTag}`,
          },
        })
      ).res.status,
      403,
    );

    // Unapproved workspace (Org B) rejected on POST
    const orgBPost = await apiFetch("/api/receipts", {
      method: "POST",
      jar: ownerB.jar,
      body: {
        courierId: courierBId,
        reference: `ORGB-${runTag}`,
        receivedDate: "2026-11-15",
        amountBdt: "100.00",
        paymentChannel: "BANK_TRANSFER",
        idempotencyKey: `orgb-${runTag}`,
      },
    });
    assert.equal(orgBPost.res.status, 403);
    assert.equal((orgBPost.json?.error as { code?: string })?.code, "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT");

    // Production policy always fails closed
    const prod = evaluateSyntheticImportPolicy({
      nodeEnv: "production",
      enableSyntheticEnvFlag: "true",
      allowedOrgIdsEnv: orgAId,
      organizationId: orgAId,
    });
    assert.equal(prod.allowed, false);
  });

  test("RCPT-3: rejects client identity/provenance spoofing and zero, negative, malformed, float, and overflowing amounts", async () => {
    const badPayloads: Array<Record<string, unknown>> = [
      // Identity / provenance / status spoofing
      { courierId: courierAId, reference: `SP1-${runTag}`, receivedDate: "2026-11-15", amountBdt: "100.00", paymentChannel: "MFS", idempotencyKey: `sp1-${runTag}`, organizationId: orgBId },
      { courierId: courierAId, reference: `SP2-${runTag}`, receivedDate: "2026-11-15", amountBdt: "100.00", paymentChannel: "MFS", idempotencyKey: `sp2-${runTag}`, recordedByUserId: ownerB.domainUserId },
      { courierId: courierAId, reference: `SP3-${runTag}`, receivedDate: "2026-11-15", amountBdt: "100.00", paymentChannel: "MFS", idempotencyKey: `sp3-${runTag}`, provenanceClass: "REAL" },
      { courierId: courierAId, reference: `SP4-${runTag}`, receivedDate: "2026-11-15", amountBdt: "100.00", paymentChannel: "MFS", idempotencyKey: `sp4-${runTag}`, eligibleForRealAllocation: true },
      { courierId: courierAId, reference: `SP5-${runTag}`, receivedDate: "2026-11-15", amountBdt: "100.00", paymentChannel: "MFS", idempotencyKey: `sp5-${runTag}`, allocatedPoisha: "5000" },
      // Zero, negative, malformed, 3 decimals, float number, BIGINT overflow
      { courierId: courierAId, reference: `AM1-${runTag}`, receivedDate: "2026-11-15", amountBdt: "0.00", paymentChannel: "MFS", idempotencyKey: `am1-${runTag}` },
      { courierId: courierAId, reference: `AM2-${runTag}`, receivedDate: "2026-11-15", amountBdt: "-50.00", paymentChannel: "MFS", idempotencyKey: `am2-${runTag}` },
      { courierId: courierAId, reference: `AM3-${runTag}`, receivedDate: "2026-11-15", amountBdt: "12.345", paymentChannel: "MFS", idempotencyKey: `am3-${runTag}` },
      { courierId: courierAId, reference: `AM4-${runTag}`, receivedDate: "2026-11-15", amountBdt: "abc", paymentChannel: "MFS", idempotencyKey: `am4-${runTag}` },
      { courierId: courierAId, reference: `AM5-${runTag}`, receivedDate: "2026-11-15", amountBdt: 150.5, paymentChannel: "MFS", idempotencyKey: `am5-${runTag}` },
      { courierId: courierAId, reference: `AM6-${runTag}`, receivedDate: "2026-11-15", amountBdt: "92233720368547759.00", paymentChannel: "MFS", idempotencyKey: `am6-${runTag}` },
    ];

    for (const p of badPayloads) {
      const res = await apiFetch("/api/receipts", { method: "POST", jar: ownerA.jar, body: p });
      assert.equal(res.res.status, 400, `Expected 400 for ${JSON.stringify(p)}, got ${res.res.status}`);
    }
  });

  test("RCPT-4: creates synthetic receipts (BANK_TRANSFER, MFS, >MAX_SAFE_INTEGER precision) with atomic audit logs and zero unintended mutations", async () => {
    const baseline = await ownerClient.query<{ sb: string; ra: string }>(
      `SELECT (SELECT count(*)::text FROM public.settlement_batches WHERE organization_id = $1) AS sb,
              (SELECT count(*)::text FROM public.receipt_allocations WHERE organization_id = $1) AS ra`,
      [orgAId],
    );

    // 1. FINANCE records a BANK_TRANSFER synthetic receipt
    createdReceiptRef = `SYNTH-RCPT-1-${runTag}`;
    createdIdempKey = `rcpt-1-${runTag}`;
    const r1 = await apiFetch("/api/receipts", {
      method: "POST",
      jar: financeA.jar,
      body: {
        courierId: courierAId,
        reference: createdReceiptRef,
        receivedDate: "2026-11-15",
        amountBdt: "2500.75",
        paymentChannel: "BANK_TRANSFER",
        transactionRef: `TRX-${runTag}`,
        note: "Synthetic bank payout test",
        idempotencyKey: createdIdempKey,
      },
    });
    assert.equal(r1.res.status, 201, `Create receipt 1 failed: ${r1.text}`);
    const rec1 = (r1.json?.data as { receipt: Record<string, unknown> }).receipt;
    createdReceiptId = String(rec1.receiptId);
    assert.equal(rec1.amountPoisha, "250075");
    assert.equal(rec1.amountBdt, "2500.75");
    assert.equal(rec1.provenanceClass, "SYNTHETIC_TEST");
    assert.equal(rec1.isSyntheticTest, true);
    assert.equal(rec1.eligibleForRealAllocation, false);
    assert.equal(rec1.idempotentReplay, false);

    // Detail endpoint check (as VIEWER)
    const det = await apiFetch(`/api/receipts/${createdReceiptId}`, { jar: viewerA.jar });
    assert.equal(det.res.status, 200);
    const dObj = (det.json?.data as { receipt: Record<string, unknown> }).receipt;
    assert.equal(dObj.provenanceClass, "SYNTHETIC_TEST");
    assert.equal(dObj.transactionRef, `TRX-${runTag}`);
    assert.equal(dObj.allocatedPoisha, "0");
    assert.equal(dObj.unallocatedPoisha, "250075");
    assert.ok(
      (dObj.auditLogs as Array<{ action: string }>).some(
        (a) => a.action === "RECEIPT_SYNTHETIC_CREATED",
      ),
    );

    // 2. ADMIN records an MFS synthetic receipt above Number.MAX_SAFE_INTEGER
    const bigBdt = "9007199254740999.05";
    const rBig = await apiFetch("/api/receipts", {
      method: "POST",
      jar: adminA.jar,
      body: {
        courierId: courierAId,
        reference: `SYNTH-BIG-${runTag}`,
        receivedDate: "2026-11-16",
        amountBdt: bigBdt,
        paymentChannel: "MFS",
        idempotencyKey: `rcpt-big-${runTag}`,
      },
    });
    assert.equal(rBig.res.status, 201, `BigInt receipt failed: ${rBig.text}`);
    const recBig = (rBig.json?.data as { receipt: Record<string, unknown> }).receipt;
    assert.equal(recBig.amountPoisha, "900719925474099905");
    assert.equal(recBig.amountBdt, bigBdt);

    // Verify zero unintended settlement or allocation mutations
    const afterCounts = await ownerClient.query<{ sb: string; ra: string }>(
      `SELECT (SELECT count(*)::text FROM public.settlement_batches WHERE organization_id = $1) AS sb,
              (SELECT count(*)::text FROM public.receipt_allocations WHERE organization_id = $1) AS ra`,
      [orgAId],
    );
    assert.equal(afterCounts.rows[0]!.sb, baseline.rows[0]!.sb);
    assert.equal(afterCounts.rows[0]!.ra, baseline.rows[0]!.ra);
  });

  test("RCPT-5: enforces duplicate reference prevention, actor-bound idempotency replay/conflict, and concurrent duplicate races", async () => {
    // 1. Exact replay (same actor + same key + same payload) -> 200 Idempotency-Replayed: true
    const replay = await apiFetch("/api/receipts", {
      method: "POST",
      jar: financeA.jar,
      body: {
        courierId: courierAId,
        reference: createdReceiptRef,
        receivedDate: "2026-11-15",
        amountBdt: "2500.75",
        paymentChannel: "BANK_TRANSFER",
        transactionRef: `TRX-${runTag}`,
        note: "Synthetic bank payout test",
        idempotencyKey: createdIdempKey,
      },
    });
    assert.equal(replay.res.status, 200);
    assert.equal(replay.res.headers.get("idempotency-replayed"), "true");
    assert.equal(
      (replay.json?.data as { receipt: { receiptId: string } }).receipt.receiptId,
      createdReceiptId,
    );

    // 2. Same key + different amount -> 409 IDEMPOTENCY_KEY_CONFLICT
    const diffAmt = await apiFetch("/api/receipts", {
      method: "POST",
      jar: financeA.jar,
      body: {
        courierId: courierAId,
        reference: createdReceiptRef,
        receivedDate: "2026-11-15",
        amountBdt: "9999.00",
        paymentChannel: "BANK_TRANSFER",
        idempotencyKey: createdIdempKey,
      },
    });
    assert.equal(diffAmt.res.status, 409);
    assert.equal((diffAmt.json?.error as { code?: string })?.code, "IDEMPOTENCY_KEY_CONFLICT");

    // 3. Same key + different actor -> 409 IDEMPOTENCY_KEY_CONFLICT
    const diffActor = await apiFetch("/api/receipts", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        courierId: courierAId,
        reference: createdReceiptRef,
        receivedDate: "2026-11-15",
        amountBdt: "2500.75",
        paymentChannel: "BANK_TRANSFER",
        transactionRef: `TRX-${runTag}`,
        note: "Synthetic bank payout test",
        idempotencyKey: createdIdempKey,
      },
    });
    assert.equal(diffActor.res.status, 409);
    assert.equal((diffActor.json?.error as { code?: string })?.code, "IDEMPOTENCY_KEY_CONFLICT");

    // 4. Duplicate reference (case-insensitive) with new key -> 409 DUPLICATE_RECEIPT_REFERENCE
    const dupRef = await apiFetch("/api/receipts", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        courierId: courierAId,
        reference: `  ${createdReceiptRef.toLowerCase()}  `,
        receivedDate: "2026-11-15",
        amountBdt: "100.00",
        paymentChannel: "CASH",
        idempotencyKey: `dup-ref-${runTag}`,
      },
    });
    assert.equal(dupRef.res.status, 409);
    assert.equal((dupRef.json?.error as { code?: string })?.code, "DUPLICATE_RECEIPT_REFERENCE");

    // 5. 5-way concurrent duplicate reference race -> exactly 1 winner (201) and 4 conflicts (409)
    const raceRef = `RACE-RCPT-${runTag}`;
    const raceResults = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        apiFetch("/api/receipts", {
          method: "POST",
          jar: ownerA.jar,
          body: {
            courierId: courierAId,
            reference: raceRef,
            receivedDate: "2026-11-17",
            amountBdt: "500.00",
            paymentChannel: "BANK_TRANSFER",
            idempotencyKey: `race-rcpt-${runTag}-${i}`,
          },
        }),
      ),
    );
    assert.equal(raceResults.filter((r) => r.res.status === 201).length, 1);
    assert.equal(raceResults.filter((r) => r.res.status === 409).length, 4);
  });

  test("RCPT-6: enforces cross-tenant courier/receipt isolation and immediate post-demotion rejection", async () => {
    // Org A cannot record receipt against Org B's courier -> 404 COURIER_NOT_FOUND
    const crossCourier = await apiFetch("/api/receipts", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        courierId: courierBId,
        reference: `CROSS-C-${runTag}`,
        receivedDate: "2026-11-15",
        amountBdt: "100.00",
        paymentChannel: "BANK_TRANSFER",
        idempotencyKey: `cross-c-${runTag}`,
      },
    });
    assert.equal(crossCourier.res.status, 404);
    assert.equal((crossCourier.json?.error as { code?: string })?.code, "COURIER_NOT_FOUND");

    // Org B cannot read Org A's receipt detail -> 404
    const crossDetail = await apiFetch(`/api/receipts/${createdReceiptId}`, { jar: ownerB.jar });
    assert.equal(crossDetail.res.status, 404);

    // Demote demotedFinanceA FINANCE -> VIEWER, verify immediate 403
    const demote = await apiFetch(`/api/team/members/${demotedMembershipId}`, {
      method: "POST",
      jar: ownerA.jar,
      body: { action: "CHANGE_ROLE", newRole: "VIEWER" },
    });
    assert.equal(demote.res.status, 200);

    const postAfterDemote = await apiFetch("/api/receipts", {
      method: "POST",
      jar: demotedFinanceA.jar,
      body: {
        courierId: courierAId,
        reference: `DEM-${runTag}`,
        receivedDate: "2026-11-15",
        amountBdt: "100.00",
        paymentChannel: "MFS",
        idempotencyKey: `dem-${runTag}`,
      },
    });
    assert.equal(postAfterDemote.res.status, 403);
  });

  test("RCPT-7: excludes synthetic receipts from dashboard summary, blocks synthetic receipt allocation, and preserves legacy allocation", async () => {
    // 1. Dashboard summary in Org A must include ONLY the legacy receipt (40000p),
    //    NEVER the synthetic receipts (250075p, 900719925474099905p, 50000p)
    const sumRes = await apiFetch("/api/dashboard/summary", { jar: ownerA.jar });
    assert.equal(sumRes.res.status, 200);
    const fin = (sumRes.json?.data as { financial: Record<string, unknown> }).financial;
    assert.equal(fin.recordedReceiptsCount, 1);
    assert.equal(fin.recordedReceiptsPoisha, "40000");

    // 2. Attempting to allocate a SYNTHETIC_TEST receipt to a legacy batch is strictly blocked (409)
    const badAlloc = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: createdReceiptId,
        settlementBatchId: legacyBatchId,
        allocatedPoisha: "10000",
        idempotencyKey: `alloc-syn-r-${runTag}`,
      },
    });
    assert.equal(badAlloc.res.status, 409, `Expected 409, got ${badAlloc.res.status}: ${badAlloc.text}`);
    assert.equal((badAlloc.json?.error as { code?: string })?.code, "SYNTHETIC_RECEIPT_NOT_ALLOCATABLE");

    // 3. Positive control: legacy receipt -> legacy batch allocation still succeeds (201)
    const okAlloc = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: legacyReceiptId,
        settlementBatchId: legacyBatchId,
        allocatedPoisha: "15000",
        idempotencyKey: `alloc-leg-r-${runTag}`,
      },
    });
    assert.equal(okAlloc.res.status, 201, `Legacy positive control failed: ${okAlloc.text}`);
  });

  test("RCPT-8: verifies DB privilege restrictions, definer role flags, immutability & allocation-block triggers", async () => {
    // 1. Definer role attributes
    const roleRes = await ownerClient.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolcanlogin, rolsuper, rolbypassrls
         FROM pg_roles
        WHERE rolname = 'clearcod_receipt_definer'`,
    );
    assert.equal(roleRes.rows.length, 1);
    assert.equal(roleRes.rows[0]!.rolcanlogin, false);
    assert.equal(roleRes.rows[0]!.rolsuper, false);
    assert.equal(roleRes.rows[0]!.rolbypassrls, false);

    // 2. Function grants & search_path
    const fnRes = await ownerClient.query<{
      owner: string;
      secdef: boolean;
      proconfig: string[] | null;
      public_exec: boolean;
      auth_exec: boolean;
      app_exec: boolean;
    }>(
      `SELECT pg_get_userbyid(p.proowner) AS owner,
              p.prosecdef AS secdef,
              p.proconfig,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
              has_function_privilege('clearcod_auth', p.oid, 'EXECUTE') AS auth_exec,
              has_function_privilege('clearcod_app', p.oid, 'EXECUTE') AS app_exec
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'app_create_synthetic_receipt'`,
    );
    assert.equal(fnRes.rows.length, 1);
    assert.equal(fnRes.rows[0]!.owner, "clearcod_receipt_definer");
    assert.equal(fnRes.rows[0]!.secdef, true);
    assert.deepEqual(fnRes.rows[0]!.proconfig, ["search_path=pg_catalog, pg_temp"]);
    assert.equal(fnRes.rows[0]!.public_exec, false);
    assert.equal(fnRes.rows[0]!.auth_exec, false);
    assert.equal(fnRes.rows[0]!.app_exec, true);

    // 3. clearcod_app cannot directly INSERT/UPDATE/DELETE public.receipts
    const appClient = await appPool.connect();
    try {
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        appClient.query(
          `INSERT INTO public.receipts (
             organization_id, courier_id, recorded_by_user_id, reference, received_date,
             amount_poisha, payment_channel
           ) VALUES ($1, $2, $3, 'DIRECT-HACK', '2026-11-15', 100, 'CASH')`,
          [orgAId, courierAId, ownerA.domainUserId],
        ),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");

      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        appClient.query(`UPDATE public.receipts SET amount_poisha = 1 WHERE id = $1`, [createdReceiptId]),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");
    } finally {
      appClient.release();
    }

    // 4. Even as clearcod_owner, triggers block mutating/reversing SYNTHETIC_TEST receipts and allocating them
    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    await assert.rejects(
      ownerClient.query(
        `UPDATE public.receipts SET amount_poisha = 999 WHERE id = $1`,
        [createdReceiptId],
      ),
      (err: { message?: string }) => (err.message ?? "").includes("SYNTHETIC_RECEIPT_IMMUTABLE"),
    );
    await ownerClient.query("ROLLBACK");

    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    await assert.rejects(
      ownerClient.query(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 1000, $4)`,
        [orgAId, createdReceiptId, legacyBatchId, ownerA.domainUserId],
      ),
      (err: { message?: string }) =>
        (err.message ?? "").includes("SYNTHETIC_RECEIPT_NOT_ALLOCATABLE"),
    );
    await ownerClient.query("ROLLBACK");

    // 5. Legacy record remains LEGACY_UNCLASSIFIED (never relabeled real)
    const legRow = await ownerClient.query<{ provenance_class: string; eligible_for_real_allocation: boolean }>(
      `SELECT provenance_class, eligible_for_real_allocation FROM public.receipts WHERE id = $1`,
      [legacyReceiptId],
    );
    assert.equal(legRow.rows[0]!.provenance_class, "LEGACY_UNCLASSIFIED");
    assert.equal(legRow.rows[0]!.eligible_for_real_allocation, false);

    // 6. Unknown courier UUID triggers clean rollback with zero partial rows
    const bogusRef = `ROLLBACK-${runTag}`;
    const bogus = await apiFetch("/api/receipts", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        courierId: randomUUID(),
        reference: bogusRef,
        receivedDate: "2026-11-15",
        amountBdt: "100.00",
        paymentChannel: "CASH",
        idempotencyKey: `rb-${runTag}`,
      },
    });
    assert.equal(bogus.res.status, 404);
    const checkRb = await ownerClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.receipts WHERE organization_id = $1 AND reference = $2`,
      [orgAId, bogusRef],
    );
    assert.equal(checkRb.rows[0]!.cnt, 0);
  });
});
