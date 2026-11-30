import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { TLSSocket } from "node:tls";
import { Client, Pool } from "pg";

import { ACTIVE_ORG_COOKIE_NAME } from "../../src/lib/rbac/permissions.ts";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const APP_BASE_URL = "http://127.0.0.1:3001";
const CAPTURE_FILE = ".tmp-email-capture/outbox.jsonl";
const ALLOWLIST_FILE = ".tmp-email-capture/synthetic-import-allowlist.json";

const VALID_HEADER =
  "statement_ref,consignment_ref,merchant_account_ref,reported_status,status_date,settlement_date,period_start,period_end,gross_cod_bdt,delivery_fee_bdt,return_fee_bdt,other_fee_bdt,adjustment_bdt,net_settlement_bdt,currency,courier_note";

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

function makeCsvFormData(options: {
  readonly filename?: string;
  readonly mimeType?: string;
  readonly content: Uint8Array | string;
  readonly courierId: string;
  readonly adapterId: string;
  readonly extraFields?: Record<string, string>;
  readonly duplicateFile?: boolean;
}): FormData {
  const fd = new FormData();
  const bytes =
    typeof options.content === "string"
      ? new TextEncoder().encode(options.content)
      : options.content;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: options.mimeType ?? "text/csv" });
  fd.append("file", blob, options.filename ?? "synthetic-preview.csv");
  if (options.duplicateFile) {
    fd.append("file", blob, "second-file.csv");
  }
  fd.append("courierId", options.courierId);
  fd.append("adapterId", options.adapterId);
  for (const [k, v] of Object.entries(options.extraFields ?? {})) {
    fd.append(k, v);
  }
  return fd;
}

describe("ClearCOD Step 08B.1 — Live CSV Import Preview, Security, Matching & Zero-Write Suite", () => {
  const runId = `imp-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;
  let appPool!: Pool;

  let orgAId = "";
  let orgBId = "";
  let courierAId = "";
  let courierBId = "";
  let shipmentS1Id = "";
  let shipmentS2Id = "";
  let shipmentS3Id = "";

  let ownerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let adminA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeRateA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let opsA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let viewerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let suspendedA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let unverifiedJar!: CookieJar;
  let ownerB!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;

  let initialTableCountsOrgA!: Record<string, number>;

  async function apiFetch(
    urlPath: string,
    options: {
      method?: string;
      jar?: CookieJar;
      body?: unknown;
      origin?: string | null;
      headers?: Record<string, string>;
    } = {},
  ): Promise<{ res: Response; json: Record<string, unknown> | null }> {
    const hdrs: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.jar) {
      const c = options.jar.header();
      if (c) hdrs.cookie = c;
    }
    if (options.origin !== undefined) {
      if (options.origin !== null) hdrs.origin = options.origin;
    } else if (options.method && options.method !== "GET") {
      hdrs.origin = APP_BASE_URL;
    }
    if (options.body !== undefined) {
      hdrs["content-type"] = "application/json";
    }

    const res = await fetch(`${APP_BASE_URL}${urlPath}`, {
      method: options.method ?? "GET",
      headers: hdrs,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      redirect: "manual",
    });

    if (options.jar) options.jar.absorb(res.headers);
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { res, json };
  }

  async function previewPost(
    formData: FormData,
    options: {
      jar?: CookieJar;
      origin?: string | null;
    } = {},
  ): Promise<{ res: Response; json: Record<string, unknown> | null }> {
    const hdrs: Record<string, string> = {};
    if (options.jar) {
      const c = options.jar.header();
      if (c) hdrs.cookie = c;
    }
    if (options.origin !== undefined) {
      if (options.origin !== null) hdrs.origin = options.origin;
    } else {
      hdrs.origin = APP_BASE_URL;
    }

    const res = await fetch(`${APP_BASE_URL}/api/imports/preview`, {
      method: "POST",
      headers: hdrs,
      body: formData,
      redirect: "manual",
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { res, json };
  }

  async function registerVerifyAndLogin(tag: string) {
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const email = `${tag}.${runId}@synthetic.clearcod.invalid`;
    const password = `ImpPass!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();

    const signUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `Import ${tag}`, email, password },
    });
    assert.equal(signUp.res.status, 200, `Sign-up failed for ${tag}`);

    const authRow = await authClient.query<{ id: string }>(
      `SELECT id FROM auth."user" WHERE lower(email) = lower($1)`,
      [email],
    );
    const authUserId = authRow.rows[0]!.id;

    const emails = readCapturedEmails().filter(
      (e) =>
        e.to.toLowerCase() === email.toLowerCase() &&
        e.kind === "email_verification",
    );
    assert.ok(emails.length > 0, `Verification email missing for ${tag}`);
    const verifyUrl = extractUrlFromText(
      emails[emails.length - 1]!.text,
      "/api/auth/verify-email",
    );
    const verRes = await fetch(verifyUrl, { method: "GET", redirect: "manual" });
    assert.ok(verRes.status >= 200 && verRes.status < 400);

    const signIn = await apiFetch("/api/auth/sign-in/email", {
      method: "POST",
      jar,
      body: { email, password },
    });
    assert.equal(signIn.res.status, 200, `Sign-in failed for ${tag}`);

    const profRes = await apiFetch("/api/account/profile-setup", {
      method: "POST",
      jar,
      body: {},
    });
    assert.ok(profRes.res.status === 200 || profRes.res.status === 201);

    const domRow = await ownerClient.query<{ id: string }>(
      `SELECT id FROM public.users WHERE auth_user_id = $1`,
      [authUserId],
    );
    assert.ok(domRow.rows[0]?.id);

    return {
      email,
      authUserId,
      domainUserId: domRow.rows[0]!.id,
      jar,
    };
  }

  async function createOrganization(jar: CookieJar, businessName: string): Promise<string> {
    const res = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar,
      body: {
        businessName,
        country: "BD",
        currency: "BDT",
        timezone: "Asia/Dhaka",
      },
    });
    assert.equal(res.res.status, 201, `Org create failed: ${JSON.stringify(res.json)}`);
    const orgId = (res.json?.organization as { id?: string })?.id;
    assert.ok(orgId);
    jar.set(ACTIVE_ORG_COOKIE_NAME, orgId);
    return orgId;
  }

  async function addMemberDirectly(
    orgId: string,
    user: { domainUserId: string; jar: CookieJar },
    role: "ADMIN" | "FINANCE" | "OPERATIONS" | "VIEWER",
    status: "ACTIVE" | "SUSPENDED" = "ACTIVE",
  ): Promise<void> {
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      await ownerClient.query(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, $3, $4)`,
        [orgId, user.domainUserId, role, status],
      );
      await ownerClient.query("COMMIT");
      user.jar.set(ACTIVE_ORG_COOKIE_NAME, orgId);
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  async function countFinancialTables(orgId: string): Promise<Record<string, number>> {
    const tables = [
      "orders",
      "shipments",
      "settlement_batches",
      "settlement_items",
      "receipts",
      "receipt_allocations",
      "import_records",
    ] as const;

    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const counts: Record<string, number> = {};
      for (const table of tables) {
        const res = await ownerClient.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM public.${table} WHERE organization_id = $1`,
          [orgId],
        );
        counts[table] = Number(res.rows[0]!.cnt);
      }
      await ownerClient.query("COMMIT");
      return counts;
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  before(async () => {
    process.loadEnvFile(RUNTIME_ENV_FILE);
    process.loadEnvFile(MIGRATION_ENV_FILE);

    const ownerUrl = assertSafeDevUrl(
      process.env.DATABASE_URL_UNPOOLED ?? "",
      "DATABASE_URL_UNPOOLED",
    );
    const authUrl = assertSafeDevUrl(
      process.env.AUTH_DATABASE_URL ?? "",
      "AUTH_DATABASE_URL",
    );
    const appUrl = assertSafeDevUrl(
      process.env.DATABASE_URL ?? "",
      "DATABASE_URL",
    );

    ownerClient = new Client({ connectionString: ownerUrl.toString() });
    authClient = new Client({ connectionString: authUrl.toString() });
    appPool = new Pool({ connectionString: appUrl.toString(), max: 4 });

    await ownerClient.connect();
    await authClient.connect();
    assertTlsVerified(ownerClient, "ownerClient");
    assertTlsVerified(authClient, "authClient");

    const health = await fetch(`${APP_BASE_URL}/`, { redirect: "manual" });
    assert.equal(health.status, 200, `Local server must run at ${APP_BASE_URL}`);

    mkdirSync(path.dirname(CAPTURE_FILE), { recursive: true });
    writeFileSync(CAPTURE_FILE, "", "utf8");

    // 1. Register & verify users
    ownerA = await registerVerifyAndLogin("owner-a");
    adminA = await registerVerifyAndLogin("admin-a");
    financeA = await registerVerifyAndLogin("fin-a");
    financeRateA = await registerVerifyAndLogin("fin-rl-a");
    opsA = await registerVerifyAndLogin("ops-a");
    viewerA = await registerVerifyAndLogin("view-a");
    suspendedA = await registerVerifyAndLogin("susp-a");
    ownerB = await registerVerifyAndLogin("owner-b");

    // Unverified user (never clicks verification link)
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const unverifiedEmail = `unverified.${runId}@synthetic.clearcod.invalid`;
    const unverifiedPassword = `UnvPass!${randomBytes(6).toString("hex")}9`;
    unverifiedJar = new CookieJar();
    const unvSignUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar: unverifiedJar,
      body: {
        name: "Unverified User",
        email: unverifiedEmail,
        password: unverifiedPassword,
      },
    });
    assert.equal(unvSignUp.res.status, 200);

    // 2. Create organizations
    orgAId = await createOrganization(ownerA.jar, `Synthetic Approved Org A ${runId}`);
    // Intentionally put "Synthetic" in Org B's name to prove server NEVER trusts workspace names!
    orgBId = await createOrganization(ownerB.jar, `Synthetic Named Unapproved Org B ${runId}`);
    assert.notEqual(orgAId, orgBId);

    // Approve ONLY orgAId in server-side dev allowlist file
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify({ allowedOrganizationIds: [orgAId] }, null, 2),
      "utf8",
    );

    await addMemberDirectly(orgAId, adminA, "ADMIN");
    await addMemberDirectly(orgAId, financeA, "FINANCE");
    await addMemberDirectly(orgAId, financeRateA, "FINANCE");
    await addMemberDirectly(orgAId, opsA, "OPERATIONS");
    await addMemberDirectly(orgAId, viewerA, "VIEWER");
    await addMemberDirectly(orgAId, suspendedA, "ADMIN", "SUSPENDED");

    // 3. Create couriers, orders, and shipments via live APIs
    const cARes = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        code: `SYN_${runId.slice(-6)}`,
        displayName: `Synthetic Express ${runId}`,
        merchantAccountRef: "SYNTH-M01",
      },
    });
    assert.equal(cARes.res.status, 201, `Courier A create failed: ${JSON.stringify(cARes.json)}`);
    courierAId = (cARes.json!.data as { courier: { id: string } }).courier.id;

    const cBRes = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerB.jar,
      body: {
        code: `OB_${runId.slice(-6)}`,
        displayName: `Org B Express ${runId}`,
        merchantAccountRef: "SYNTH-M01",
      },
    });
    assert.equal(cBRes.res.status, 201);
    courierBId = (cBRes.json!.data as { courier: { id: string } }).courier.id;

    async function createOrderAndShipment(
      jar: CookieJar,
      courierId: string,
      suffix: string,
      codPoisha: string,
      consignmentId: string,
    ): Promise<string> {
      const oRes = await apiFetch("/api/orders", {
        method: "POST",
        jar,
        body: {
          externalOrderRef: `ORD-${suffix}-${runId}`,
          orderDate: "2026-11-24",
          expectedCodPoisha: codPoisha,
          idempotencyKey: `ord-${suffix}-${runId}`,
        },
      });
      assert.equal(oRes.res.status, 201, `Order ${suffix} failed: ${JSON.stringify(oRes.json)}`);
      const orderId = (oRes.json!.data as { order: { id: string } }).order.id;

      const sRes = await apiFetch("/api/shipments", {
        method: "POST",
        jar,
        body: {
          courierId,
          orderId,
          consignmentId,
          dispatchDate: "2026-11-24",
          idempotencyKey: `shp-${suffix}-${runId}`,
        },
      });
      assert.equal(sRes.res.status, 201, `Shipment ${consignmentId} failed: ${JSON.stringify(sRes.json)}`);
      return (sRes.json!.data as { shipment: { id: string } }).shipment.id;
    }

    shipmentS1Id = await createOrderAndShipment(ownerA.jar, courierAId, "s1", "150000", "00012345");
    shipmentS2Id = await createOrderAndShipment(ownerA.jar, courierAId, "s2", "120000", "00012346");
    shipmentS3Id = await createOrderAndShipment(ownerA.jar, courierAId, "s3", "90000", "00012347");
    const shipmentS4Id = await createOrderAndShipment(ownerA.jar, courierAId, "s4", "80000", "00012348");
    const shipmentS5Id = await createOrderAndShipment(ownerA.jar, courierAId, "s5", "80000", "00012349");

    // Org B shipment with consignment 00099999 (must NEVER be matched by Org A)
    await createOrderAndShipment(ownerB.jar, courierBId, "sb1", "50000", "00099999");

    // Seed ONE existing settlement_batch + 2 settlement_items in Org A under FORCE RLS
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const batchRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date,
           courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-15', '2026-11-22', '2026-11-23', 148000, 'OPEN')
         RETURNING id`,
        [orgAId, courierAId, "STMT-ALREADY-01"],
      );
      const batchId = batchRes.rows[0]!.id;

      for (const sId of [shipmentS4Id, shipmentS5Id]) {
        await ownerClient.query(
          `INSERT INTO public.settlement_items (
             organization_id, settlement_batch_id, shipment_id,
             expected_cod_poisha, expected_delivery_charge_poisha,
             courier_reported_net_poisha
           ) VALUES ($1, $2, $3, 80000, 6000, 74000)`,
          [orgAId, batchId, sId],
        );
      }
      await ownerClient.query("COMMIT");
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }

    // Record exact baseline table row counts for Org A BEFORE any preview API calls
    initialTableCountsOrgA = await countFinancialTables(orgAId);
  });

  after(async () => {
    try {
      if (existsSync(ALLOWLIST_FILE)) {
        rmSync(ALLOWLIST_FILE, { force: true });
      }
    } catch {
      // ignore cleanup error
    }
    await Promise.all([
      appPool?.end().catch(() => {}),
      authClient?.end().catch(() => {}),
      ownerClient?.end().catch(() => {}),
    ]);
  });

  test("IMP-1: enforces RBAC across all 5 roles, unauthenticated/unverified/suspended denials, CSRF, HTTP methods, and private no-store headers", async () => {
    const simpleCsv = [
      VALID_HEADER,
      "SYNTH-RBAC-1,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,2026-11-20,2026-11-27,1500.00,80.00,0.00,0.00,,1420.00,BDT,OK",
    ].join("\n");

    // Unauthenticated -> 401
    const unauth = await previewPost(
      makeCsvFormData({ content: simpleCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
    );
    assert.equal(unauth.res.status, 401);

    // Unverified user -> 401/403
    const unv = await previewPost(
      makeCsvFormData({ content: simpleCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: unverifiedJar },
    );
    assert.ok(unv.res.status === 401 || unv.res.status === 403);

    // Suspended member -> 403
    const susp = await previewPost(
      makeCsvFormData({ content: simpleCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: suspendedA.jar },
    );
    assert.equal(susp.res.status, 403);

    // Cross-origin CSRF -> 403 INVALID_ORIGIN
    const csrf = await previewPost(
      makeCsvFormData({ content: simpleCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar, origin: "https://evil.example" },
    );
    assert.equal(csrf.res.status, 403);
    assert.equal((csrf.json!.error as { code: string }).code, "INVALID_ORIGIN");

    // Unsupported HTTP methods -> 405
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const mRes = await apiFetch("/api/imports/preview", { method, jar: ownerA.jar });
      assert.equal(mRes.res.status, 405, `Expected 405 for ${method}`);
      assert.equal(mRes.res.headers.get("allow"), "POST");
    }

    // Wrong Content-Type (JSON instead of multipart/form-data) -> 415
    const wrongCt = await apiFetch("/api/imports/preview", {
      method: "POST",
      jar: ownerA.jar,
      body: { courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" },
    });
    assert.equal(wrongCt.res.status, 415);

    // Allowed roles: OWNER, ADMIN, FINANCE -> 200
    for (const [label, jar] of [
      ["OWNER", ownerA.jar],
      ["ADMIN", adminA.jar],
      ["FINANCE", financeA.jar],
    ] as const) {
      const res = await previewPost(
        makeCsvFormData({ content: simpleCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
        { jar },
      );
      assert.equal(res.res.status, 200, `${label} should be allowed: ${JSON.stringify(res.json)}`);
      assert.equal(res.res.headers.get("cache-control"), "private, no-store");
      assert.match(res.res.headers.get("vary") ?? "", /cookie/i);
      assert.ok(res.res.headers.get("x-request-id"));

      const preview = (res.json!.data as { preview: Record<string, unknown> }).preview;
      assert.equal(preview.previewOnly, true);
      assert.equal(preview.commitSupported, true);
      assert.equal(preview.recordsPersistedCount, 0);
    }

    // Denied roles: OPERATIONS, VIEWER -> 403
    for (const [label, jar] of [
      ["OPERATIONS", opsA.jar],
      ["VIEWER", viewerA.jar],
    ] as const) {
      const res = await previewPost(
        makeCsvFormData({ content: simpleCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
        { jar },
      );
      assert.equal(res.res.status, 403, `${label} must be denied`);
    }
  });

  test("IMP-2: enforces server-side synthetic workspace allowlist, blocks real unvalidated couriers, blocks cross-tenant courier IDOR, and rejects unexpected multipart fields", async () => {
    const simpleCsv = [
      VALID_HEADER,
      "SYNTH-POL-1,00099999,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,500.00,50.00,0.00,,,450.00,BDT,OK",
    ].join("\n");

    // Org B is NOT on server allowlist (even though its workspace name contains "Synthetic"!) -> 403
    const orgBAttempt = await previewPost(
      makeCsvFormData({ content: simpleCsv, courierId: courierBId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerB.jar },
    );
    assert.equal(orgBAttempt.res.status, 403);
    assert.equal(
      (orgBAttempt.json!.error as { code: string }).code,
      "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT",
    );

    // Unexpected spoofed multipart fields rejected -> 400
    const spoofedField = await previewPost(
      makeCsvFormData({
        content: simpleCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        extraFields: { allowSynthetic: "true" },
      }),
      { jar: ownerA.jar },
    );
    assert.equal(spoofedField.res.status, 400);

    // Multiple file parts rejected -> 400
    const multiFile = await previewPost(
      makeCsvFormData({
        content: simpleCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        duplicateFile: true,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(multiFile.res.status, 400);

    // All real unvalidated courier adapters must fail closed -> 400 ADAPTER_NOT_VALIDATED
    for (const adapterId of [
      "PATHAO_SETTLEMENT",
      "STEADFAST_SETTLEMENT",
      "REDX_SETTLEMENT",
      "PAPERFLY_SETTLEMENT",
    ]) {
      const realRes = await previewPost(
        makeCsvFormData({ content: simpleCsv, courierId: courierAId, adapterId }),
        { jar: ownerA.jar },
      );
      assert.equal(realRes.res.status, 400, `${adapterId} must be rejected`);
      assert.equal((realRes.json!.error as { code: string }).code, "ADAPTER_NOT_VALIDATED");
    }

    // Cross-tenant courier IDOR (Org A requests Org B's courierId) -> 404 COURIER_NOT_FOUND
    const idor = await previewPost(
      makeCsvFormData({ content: simpleCsv, courierId: courierBId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar },
    );
    assert.equal(idor.res.status, 404);
    assert.equal((idor.json!.error as { code: string }).code, "COURIER_NOT_FOUND");
  });

  test("IMP-3: runs live batched matching with exact >MAX_SAFE_INTEGER poisha, leading-zero consignments, missing vs zero, negative nets, live DB duplicate/conflict, formula warning, independent expected totals, and cross-tenant isolation", async () => {
    const csv = [
      VALID_HEADER,
      // Row 2: Matched S1, leading zero, missing adjustment vs explicit 0.00 return/other fees
      'SYNTH-LIVE-1,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,2026-11-20,2026-11-27,1500.00,80.00,0.00,0.00,,1420.00,BDT,"Delivered, signed ""OK"""',
      // Row 3: Exact in-file duplicate of Row 2
      'SYNTH-LIVE-1,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,2026-11-20,2026-11-27,1500.00,80.00,0.00,0.00,,1420.00,BDT,"Delivered, signed ""OK"""',
      // Row 4: Matched S2, partial delivery, negative adjustment + formula-like note
      'SYNTH-LIVE-1,00012346,SYNTH-M01,PARTIAL_DELIVERED,2026-11-25,2026-11-28,2026-11-20,2026-11-27,950.50,80.00,0.00,10.00,-15.50,845.00,BDT,"=CMD|\' /C calc\'!A0"',
      // Row 5: Matched S3, RETURNED with negative net (-60.00)
      'SYNTH-LIVE-1,00012347,SYNTH-M01,RETURNED,2026-11-26,2026-11-28,2026-11-20,2026-11-27,0.00,0.00,60.00,,,-60.00,BDT,"Returned"',
      // Row 6: Already settled in STMT-ALREADY-01 with identical 740.00 net -> DUPLICATE_EXISTING_EVENT
      'SYNTH-LIVE-1,00012348,SYNTH-M01,DELIVERED,2026-11-21,2026-11-28,,,800.00,60.00,0.00,,,740.00,BDT,"Already settled"',
      // Row 7: Already settled in STMT-ALREADY-01 with 740.00, CSV claims 700.00 -> CONFLICTING_SOURCE_DATA
      'SYNTH-LIVE-1,00012349,SYNTH-M01,DELIVERED,2026-11-21,2026-11-28,,,800.00,100.00,0.00,,,700.00,BDT,"Conflicting restatement"',
      // Row 8: Exists ONLY in Org B (00099999) -> MUST be VALID_UNMATCHED in Org A!
      'SYNTH-LIVE-1,00099999,SYNTH-M01,DELIVERED,2026-11-26,2026-11-28,,,500.00,50.00,0.00,,,450.00,BDT,"Cross tenant probe"',
      // Row 9: > Number.MAX_SAFE_INTEGER monetary precision test (9007199254740999.05 BDT)
      'SYNTH-LIVE-1,00077777,SYNTH-M01,DELIVERED,2026-11-26,2026-11-28,,,9007199254740999.05,100.00,0.00,,,9007199254740899.05,BDT,"BigInt precision"',
    ].join("\n");

    const { res, json } = await previewPost(
      makeCsvFormData({
        filename: "../../../evil-path/live-test.csv",
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: financeA.jar },
    );

    assert.equal(res.status, 200, `Live preview failed: ${JSON.stringify(json)}`);
    const preview = (json!.data as {
      preview: {
        sanitizedFilename: string;
        previewOnly: boolean;
        commitSupported: boolean;
        recordsPersistedCount: number;
        businessEventDedupeNotice: string;
        summary: {
          totalDataRows: number;
          validMatchedCount: number;
          validUnmatchedCount: number;
          duplicateInFileCount: number;
          duplicateExistingEventCount: number;
          conflictingSourceDataCount: number;
        };
        merchantExpectedTotals: {
          matchedOrdersCount: number;
          matchedOrdersExpectedCodPoisha: string | null;
          expectedNetSettlementPoisha: null;
          expectedNetSettlementBdt: null;
          feeScheduleStatus: string;
        };
        rows: Array<{
          classification: string;
          consignmentRef: string | null;
          courierReported: {
            grossCodPoisha: string | null;
            returnFeePoisha: string | null;
            adjustmentPoisha: string | null;
            netSettlementPoisha: string | null;
          };
          matchedShipment: { id: string; consignmentId: string; orderExpectedCodPoisha: string | null } | null;
          conflictingExistingBatchRef: string | null;
          issues: Array<{ code: string }>;
        }>;
      };
    }).preview;

    assert.equal(preview.sanitizedFilename, "live-test.csv");
    assert.equal(preview.previewOnly, true);
    assert.equal(preview.commitSupported, true);
    assert.equal(preview.recordsPersistedCount, 0);
    assert.match(preview.businessEventDedupeNotice, /business_event_key/i);

    assert.equal(preview.summary.totalDataRows, 8);
    assert.equal(preview.summary.validMatchedCount, 3);
    assert.equal(preview.summary.duplicateInFileCount, 1);
    assert.equal(preview.summary.duplicateExistingEventCount, 1);
    assert.equal(preview.summary.conflictingSourceDataCount, 1);
    assert.equal(preview.summary.validUnmatchedCount, 2);

    // Row 0: Matched S1
    assert.equal(preview.rows[0]!.classification, "VALID_MATCHED");
    assert.equal(preview.rows[0]!.consignmentRef, "00012345");
    assert.equal(preview.rows[0]!.matchedShipment?.id, shipmentS1Id);
    assert.equal(preview.rows[0]!.courierReported.returnFeePoisha, "0");
    assert.equal(preview.rows[0]!.courierReported.adjustmentPoisha, null);

    // Row 1: Duplicate in file
    assert.equal(preview.rows[1]!.classification, "DUPLICATE_IN_FILE");

    // Row 2: Matched S2 + formula warning
    assert.equal(preview.rows[2]!.classification, "VALID_MATCHED");
    assert.equal(preview.rows[2]!.matchedShipment?.id, shipmentS2Id);
    assert.equal(preview.rows[2]!.courierReported.adjustmentPoisha, "-1550");
    assert.ok(preview.rows[2]!.issues.some((i) => i.code === "UNTRUSTED_FORMULA_LIKE_TEXT"));

    // Row 3: Matched S3 + negative net
    assert.equal(preview.rows[3]!.classification, "VALID_MATCHED");
    assert.equal(preview.rows[3]!.matchedShipment?.id, shipmentS3Id);
    assert.equal(preview.rows[3]!.courierReported.netSettlementPoisha, "-6000");

    // Row 4: Live DB duplicate existing settlement
    assert.equal(preview.rows[4]!.classification, "DUPLICATE_EXISTING_EVENT");
    assert.equal(preview.rows[4]!.conflictingExistingBatchRef, "STMT-ALREADY-01");

    // Row 5: Live DB conflicting restatement
    assert.equal(preview.rows[5]!.classification, "CONFLICTING_SOURCE_DATA");
    assert.equal(preview.rows[5]!.conflictingExistingBatchRef, "STMT-ALREADY-01");

    // Row 6: Org B's shipment 00099999 MUST NOT match in Org A
    assert.equal(preview.rows[6]!.classification, "VALID_UNMATCHED");
    assert.equal(preview.rows[6]!.matchedShipment, null);

    // Row 7: > MAX_SAFE_INTEGER precision preserved as exact integer poisha string
    assert.equal(preview.rows[7]!.classification, "VALID_UNMATCHED");
    assert.equal(preview.rows[7]!.courierReported.grossCodPoisha, "900719925474099905");
    assert.equal(preview.rows[7]!.courierReported.netSettlementPoisha, "900719925474089905");

    // Independent merchant expected totals: matchedOrders = 3 (150000 + 120000 + 90000 = 360000), expected net = null!
    assert.equal(preview.merchantExpectedTotals.matchedOrdersCount, 3);
    assert.equal(preview.merchantExpectedTotals.matchedOrdersExpectedCodPoisha, "360000");
    assert.equal(preview.merchantExpectedTotals.feeScheduleStatus, "NOT_CONFIGURED");
    assert.equal(preview.merchantExpectedTotals.expectedNetSettlementPoisha, null);
    assert.equal(preview.merchantExpectedTotals.expectedNetSettlementBdt, null);
  });

  test("IMP-4: rejects invalid/unsupported files, binary magic bytes, UTF-16, malformed CSV, unknown headers, oversized >5 MiB file, oversized cell, and >5,000 rows without leaking internals", async () => {
    const assertNoLeak = (json: Record<string, unknown> | null) => {
      const text = JSON.stringify(json ?? {});
      assert.doesNotMatch(text, /SELECT\s+|INSERT\s+|postgres|ep-young-thunder|stack/i);
    };

    // 1. Forbidden .xlsx extension -> 400
    const xlsxRes = await previewPost(
      makeCsvFormData({
        filename: "settlement.xlsx",
        content: `${VALID_HEADER}\n`,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(xlsxRes.res.status, 400);
    assert.equal((xlsxRes.json!.error as { code: string }).code, "UNSUPPORTED_FILE_TYPE");
    assertNoLeak(xlsxRes.json);

    // 2. Disguised ZIP/XLSX magic bytes in .csv -> 400 UNSUPPORTED_BINARY_CONTENT
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const zipRes = await previewPost(
      makeCsvFormData({
        filename: "fake.csv",
        content: zipBytes,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(zipRes.res.status, 400);
    assert.equal((zipRes.json!.error as { code: string }).code, "UNSUPPORTED_BINARY_CONTENT");
    assertNoLeak(zipRes.json);

    // 3. UTF-16 LE BOM -> 400 UNSUPPORTED_ENCODING
    const utf16Res = await previewPost(
      makeCsvFormData({
        filename: "utf16.csv",
        content: new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x2c, 0x00, 0x62, 0x00]),
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(utf16Res.res.status, 400);
    assert.equal((utf16Res.json!.error as { code: string }).code, "UNSUPPORTED_ENCODING");
    assertNoLeak(utf16Res.json);

    // 4. Malformed CSV (unclosed quote) -> 400 MALFORMED_CSV
    const malRes = await previewPost(
      makeCsvFormData({
        filename: "broken.csv",
        content: `${VALID_HEADER}\n"unclosed,00012345\n`,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(malRes.res.status, 400);
    assert.equal((malRes.json!.error as { code: string }).code, "MALFORMED_CSV");
    assertNoLeak(malRes.json);

    // 5. Unknown/missing required headers -> 400 UNSUPPORTED_SOURCE_FORMAT
    const unknownHdrRes = await previewPost(
      makeCsvFormData({
        filename: "unknown.csv",
        content: "consignment_id,cod_amount,delivery_charge\n12345,1000,60\n",
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(unknownHdrRes.res.status, 400);
    assert.equal((unknownHdrRes.json!.error as { code: string }).code, "UNSUPPORTED_SOURCE_FORMAT");
    assertNoLeak(unknownHdrRes.json);

    // 6. Oversized file (> 5 MiB) -> 413 PAYLOAD_TOO_LARGE
    const oversizedBytes = new Uint8Array(5 * 1024 * 1024 + 200 * 1024);
    oversizedBytes.fill(0x61); // 'a'
    const bigFileRes = await previewPost(
      makeCsvFormData({
        filename: "huge.csv",
        content: oversizedBytes,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(bigFileRes.res.status, 413);
    assert.equal((bigFileRes.json!.error as { code: string }).code, "PAYLOAD_TOO_LARGE");
    assertNoLeak(bigFileRes.json);

    // 7. Oversized field (> 4,096 bytes) -> 413 CSV_RESOURCE_LIMIT_EXCEEDED
    const bigFieldCsv = `${VALID_HEADER}\nSYNTH-BIGF,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,"${"X".repeat(4200)}"\n`;
    const bigFieldRes = await previewPost(
      makeCsvFormData({
        filename: "big-field.csv",
        content: bigFieldCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(bigFieldRes.res.status, 413);
    assert.equal((bigFieldRes.json!.error as { code: string }).code, "CSV_RESOURCE_LIMIT_EXCEEDED");
    assertNoLeak(bigFieldRes.json);

    // 8. Oversized row count (> 5,000 data rows, well under 5 MiB) -> 413 CSV_RESOURCE_LIMIT_EXCEEDED
    const rowLines = [VALID_HEADER];
    const sampleRow =
      "S,00012345,M,DELIVERED,2026-11-24,2026-11-28,,,10,1,0,,,9,BDT,";
    for (let i = 0; i < 5001; i++) {
      rowLines.push(sampleRow);
    }
    const manyRowsRes = await previewPost(
      makeCsvFormData({
        filename: "too-many-rows.csv",
        content: rowLines.join("\n"),
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(manyRowsRes.res.status, 413);
    assert.equal((manyRowsRes.json!.error as { code: string }).code, "CSV_RESOURCE_LIMIT_EXCEEDED");
    assertNoLeak(manyRowsRes.json);
  });

  test("IMP-5: enforces per-user per-workspace preview rate limit (20 requests/min -> 429 RATE_LIMIT_EXCEEDED)", async () => {
    const tinyCsv = [
      VALID_HEADER,
      "SYNTH-RL-1,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,OK",
    ].join("\n");

    for (let i = 1; i <= 20; i++) {
      const { res } = await previewPost(
        makeCsvFormData({
          filename: `rl-${i}.csv`,
          content: tinyCsv,
          courierId: courierAId,
          adapterId: "SYNTHETIC_TEST_V1",
        }),
        { jar: financeRateA.jar },
      );
      assert.equal(res.status, 200, `Expected request ${i}/20 to succeed`);
    }

    const blocked = await previewPost(
      makeCsvFormData({
        filename: "rl-21.csv",
        content: tinyCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: financeRateA.jar },
    );
    assert.equal(blocked.res.status, 429);
    assert.equal((blocked.json!.error as { code: string }).code, "RATE_LIMIT_EXCEEDED");
    assert.ok(Number(blocked.res.headers.get("retry-after")) >= 1);
  });

  test("IMP-6: verifies SSR /dashboard/import RBAC UI boundaries and proves ZERO financial or import rows were created across all previews", async () => {
    // Allowed roles render upload preview UI with mandatory banners and NO fake confirm button
    for (const [label, jar] of [
      ["OWNER", ownerA.jar],
      ["ADMIN", adminA.jar],
      ["FINANCE", financeA.jar],
    ] as const) {
      const pageRes = await fetch(`${APP_BASE_URL}/dashboard/import`, {
        method: "GET",
        headers: { cookie: jar.header() },
        redirect: "manual",
      });
      assert.equal(pageRes.status, 200, `${label} should load /dashboard/import`);
      const html = await pageRes.text();
      assert.match(html, /Development Test Format Only/i);
      assert.match(html, /Preview only/i);
      assert.match(html, /Run Validation Preview/i);
      assert.doesNotMatch(html, />Confirm Import</i);
    }

    // Denied roles render Access Restricted with zero upload form
    for (const [label, jar] of [
      ["OPERATIONS", opsA.jar],
      ["VIEWER", viewerA.jar],
    ] as const) {
      const pageRes = await fetch(`${APP_BASE_URL}/dashboard/import`, {
        method: "GET",
        headers: { cookie: jar.header() },
        redirect: "manual",
      });
      assert.equal(pageRes.status, 200, `${label} should receive controlled Access Restricted page`);
      const html = await pageRes.text();
      assert.match(html, /Access Restricted/i);
      assert.doesNotMatch(html, /Run Validation Preview/i);
    }

    // ZERO-WRITE PROOF: compare exact financial & import table counts before vs after all previews!
    const afterTableCountsOrgA = await countFinancialTables(orgAId);
    assert.deepEqual(
      afterTableCountsOrgA,
      initialTableCountsOrgA,
      "Step 08B.1 preview MUST NOT create or mutate any rows in financial or import tables",
    );
    assert.equal(afterTableCountsOrgA.import_records, 0);
  });

  test("IMP-7: verifies pooled clearcod_app tenant isolation (0 unscoped rows) and zero direct financial/import write grants (42501)", async () => {
    const client = await appPool.connect();
    try {
      for (const table of ["shipments", "orders", "settlement_items", "import_records"]) {
        const res = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM public.${table}`,
        );
        assert.equal(
          Number(res.rows[0]!.cnt),
          0,
          `Unscoped clearcod_app read on ${table} must return 0 rows under FORCE RLS`,
        );
      }

      // Confirm clearcod_app retains zero INSERT privilege on import_records, settlement_batches
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.import_records (organization_id, uploaded_by_user_id, import_type, original_filename, file_sha256, status)
             VALUES ($1, $2, 'SETTLEMENT_STATEMENT', 'test.csv', repeat('a', 64), 'PENDING')`,
            [orgAId, ownerA.domainUserId],
          ),
        (err: { code?: string }) => err.code === "42501",
      );

      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.settlement_batches (
               organization_id, courier_id, external_batch_ref,
               period_start, period_end, statement_date,
               courier_reported_settlement_poisha
             ) VALUES ($1, $2, 'UNAUTH', '2026-11-01', '2026-11-02', '2026-11-03', 0)`,
            [orgAId, courierAId],
          ),
        (err: { code?: string }) => err.code === "42501",
      );
    } finally {
      client.release();
    }
  });
});
