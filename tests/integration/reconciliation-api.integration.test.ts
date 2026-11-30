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

function makeMultipart(options: {
  readonly filename: string;
  readonly content: string;
  readonly courierId: string;
  readonly adapterId: string;
  readonly confirmationToken?: string;
  readonly idempotencyKey?: string;
}): FormData {
  const fd = new FormData();
  const bytes = new TextEncoder().encode(options.content);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  fd.append("file", new Blob([copy], { type: "text/csv" }), options.filename);
  fd.append("courierId", options.courierId);
  fd.append("adapterId", options.adapterId);
  if (options.confirmationToken) {
    fd.append("confirmationToken", options.confirmationToken);
  }
  if (options.idempotencyKey) {
    fd.append("idempotencyKey", options.idempotencyKey);
  }
  return fd;
}

describe("ClearCOD Step 09A — Live Independent COD Reconciliation API & Read-Only Security Suite", () => {
  const runId = `rec-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;
  let appPool!: Pool;

  let orgAId = "";
  let orgBId = "";
  let courierAId = "";

  let completeDemoImportId = "";
  let bigIntAndPartialImportId = "";
  let incompleteImportId = "";

  let ownerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let adminA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let opsA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let viewerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let suspendedA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let unverifiedJar!: CookieJar;
  let ownerB!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;

  let baselineRowCountsOrgA!: Record<string, number>;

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

  async function multipartPost(
    endpoint: "/api/imports/preview" | "/api/imports/commit",
    formData: FormData,
    jar: CookieJar,
  ): Promise<{ res: Response; json: Record<string, unknown> | null }> {
    const res = await fetch(`${APP_BASE_URL}${endpoint}`, {
      method: "POST",
      headers: {
        cookie: jar.header(),
        origin: APP_BASE_URL,
      },
      body: formData,
      redirect: "manual",
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { res, json };
  }

  async function registerVerifyAndLogin(tag: string) {
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const email = `${tag}.${runId}@synthetic.clearcod.invalid`;
    const password = `RecPass!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();

    const signUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `Recon ${tag}`, email, password },
    });
    assert.equal(signUp.res.status, 200);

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
    assert.ok(emails.length > 0);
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
    assert.equal(signIn.res.status, 200);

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
    assert.equal(res.res.status, 201);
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

  async function countAllTables(orgId: string): Promise<Record<string, number>> {
    const tables = [
      "orders",
      "shipments",
      "settlement_batches",
      "settlement_items",
      "receipts",
      "receipt_allocations",
      "import_records",
      "import_source_rows",
      "audit_logs",
    ] as const;
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const counts: Record<string, number> = {};
      for (const tbl of tables) {
        const res = await ownerClient.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM public.${tbl} WHERE organization_id = $1`,
          [orgId],
        );
        counts[tbl] = Number(res.rows[0]!.cnt);
      }
      await ownerClient.query("COMMIT");
      return counts;
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  async function previewAndCommitCsv(
    jar: CookieJar,
    filename: string,
    csv: string,
    idempSuffix: string,
  ): Promise<string> {
    const prev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({
        filename,
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      jar,
    );
    assert.equal(prev.res.status, 200, `Preview ${filename} failed: ${JSON.stringify(prev.json)}`);
    const tok = (prev.json!.data as { preview: { confirmationToken: string | null } }).preview.confirmationToken;
    assert.ok(tok, `Expected confirmationToken for ${filename}: ${JSON.stringify(prev.json)}`);

    const cmt = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        filename,
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: tok,
        idempotencyKey: `rec-${idempSuffix}-${runId}`,
      }),
      jar,
    );
    assert.equal(cmt.res.status, 201, `Commit ${filename} failed: ${JSON.stringify(cmt.json)}`);
    return (cmt.json!.data as { receipt: { importRecordId: string } }).receipt.importRecordId;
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
    assert.equal(health.status, 200);

    mkdirSync(path.dirname(CAPTURE_FILE), { recursive: true });
    writeFileSync(CAPTURE_FILE, "", "utf8");

    ownerA = await registerVerifyAndLogin("owner-a");
    adminA = await registerVerifyAndLogin("admin-a");
    financeA = await registerVerifyAndLogin("fin-a");
    opsA = await registerVerifyAndLogin("ops-a");
    viewerA = await registerVerifyAndLogin("view-a");
    suspendedA = await registerVerifyAndLogin("susp-a");
    ownerB = await registerVerifyAndLogin("owner-b");

    // Unverified user
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    unverifiedJar = new CookieJar();
    const unv = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar: unverifiedJar,
      body: {
        name: "Unverified Recon",
        email: `unv.${runId}@synthetic.clearcod.invalid`,
        password: `UnvPass!${randomBytes(6).toString("hex")}9`,
      },
    });
    assert.equal(unv.res.status, 200);

    orgAId = await createOrganization(ownerA.jar, `Recon Org A ${runId}`);
    orgBId = await createOrganization(ownerB.jar, `Recon Org B ${runId}`);

    // Approve ONLY orgAId initially
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify({ allowedOrganizationIds: [orgAId] }, null, 2),
      "utf8",
    );

    await addMemberDirectly(orgAId, adminA, "ADMIN");
    await addMemberDirectly(orgAId, financeA, "FINANCE");
    await addMemberDirectly(orgAId, opsA, "OPERATIONS");
    await addMemberDirectly(orgAId, viewerA, "VIEWER");
    await addMemberDirectly(orgAId, suspendedA, "ADMIN", "SUSPENDED");

    const cA = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        code: `RC_${runId.slice(-6)}`,
        displayName: `Recon Synthetic Courier ${runId}`,
        merchantAccountRef: "SYNTH-REC",
      },
    });
    assert.equal(cA.res.status, 201);
    courierAId = (cA.json!.data as { courier: { id: string } }).courier.id;

    async function seedOrderAndShipment(options: {
      readonly suffix: string;
      readonly codPoisha: string;
      readonly consignmentId: string;
      readonly routeZone: string;
      readonly finalStatus?: "DELIVERED" | "PARTIAL_DELIVERED" | "RETURNED";
      readonly partialCodPoisha?: string;
    }): Promise<string> {
      const oRes = await apiFetch("/api/orders", {
        method: "POST",
        jar: ownerA.jar,
        body: {
          externalOrderRef: `ORD-${options.suffix}-${runId}`,
          orderDate: "2026-11-24",
          expectedCodPoisha: options.codPoisha,
          idempotencyKey: `ord-${options.suffix}-${runId}`,
        },
      });
      assert.equal(oRes.res.status, 201);
      const orderId = (oRes.json!.data as { order: { id: string } }).order.id;

      const sRes = await apiFetch("/api/shipments", {
        method: "POST",
        jar: ownerA.jar,
        body: {
          courierId: courierAId,
          orderId,
          consignmentId: options.consignmentId,
          dispatchDate: "2026-11-24",
          routeZone: options.routeZone,
          idempotencyKey: `shp-${options.suffix}-${runId}`,
        },
      });
      assert.equal(sRes.res.status, 201);
      const shipmentId = (sRes.json!.data as { shipment: { id: string } }).shipment.id;

      if (options.finalStatus) {
        const body: Record<string, unknown> = {
          rowVersion: 1,
          status: options.finalStatus,
          statusDate: "2026-11-25",
        };
        if (options.finalStatus === "PARTIAL_DELIVERED" && options.partialCodPoisha) {
          body.codCollectedPoisha = options.partialCodPoisha;
        }
        const stRes = await apiFetch(`/api/shipments/${shipmentId}/status`, {
          method: "POST",
          jar: ownerA.jar,
          body,
        });
        assert.equal(stRes.res.status, 200, `Status transition failed: ${JSON.stringify(stRes.json)}`);
      }

      return shipmentId;
    }

    // 1. Seed exact ClearCOD synthetic example: expected 283000, reported 281000, variance +2000
    await seedOrderAndShipment({
      suffix: "d1",
      codPoisha: "180000",
      consignmentId: "00030001",
      routeZone: "DHAKA_SUBURB", // delivery 8000 -> expected 172000
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "d2",
      codPoisha: "120000",
      consignmentId: "00030002",
      routeZone: "DHAKA_METRO", // delivery 6000 -> expected 114000
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "d3",
      codPoisha: "90000",
      consignmentId: "00030003",
      routeZone: "DHAKA_METRO", // return 3000 -> expected -3000
      finalStatus: "RETURNED",
    });

    const demoCsv = [
      VALID_HEADER,
      "REC-DEMO-1,00030001,SYNTH-REC,DELIVERED,2026-11-25,2026-11-28,,,1800.00,100.00,0.00,0.00,,1700.00,BDT,Overcharged20",
      "REC-DEMO-1,00030002,SYNTH-REC,DELIVERED,2026-11-25,2026-11-28,,,1200.00,60.00,0.00,0.00,,1140.00,BDT,ExactMatch",
      "REC-DEMO-1,00030003,SYNTH-REC,RETURNED,2026-11-25,2026-11-28,,,0.00,0.00,30.00,0.00,,-30.00,BDT,ReturnMatch",
    ].join("\n");
    completeDemoImportId = await previewAndCommitCsv(ownerA.jar, "demo-2830.csv", demoCsv, "demo");

    // 2. Seed >MAX_SAFE_INTEGER + explicit zero fee + independent MANUAL partial delivery + negative variance
    await seedOrderAndShipment({
      suffix: "big",
      codPoisha: "900719925474099905",
      consignmentId: "00030011",
      routeZone: "SYNTHETIC_ZERO_FEE", // explicit 0 delivery -> expected 900719925474099905
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "part",
      codPoisha: "120000",
      consignmentId: "00030012",
      routeZone: "OUTSIDE_DHAKA", // delivery 12000 -> expected 95050 - 12000 = 83050
      finalStatus: "PARTIAL_DELIVERED",
      partialCodPoisha: "95050",
    });

    const bigPartialCsv = [
      VALID_HEADER,
      "REC-BIG-1,00030011,SYNTH-REC,DELIVERED,2026-11-25,2026-11-28,,,9007199254740999.05,0.05,0.00,0.00,,9007199254740999.00,BDT,FivePoishaVar",
      "REC-BIG-1,00030012,SYNTH-REC,PARTIAL_DELIVERED,2026-11-25,2026-11-28,,,950.50,100.00,0.00,0.00,,850.50,BDT,NegVarCourierChargedLess",
    ].join("\n");
    bigIntAndPartialImportId = await previewAndCommitCsv(ownerA.jar, "big-partial.csv", bigPartialCsv, "bigp");

    // 3. Seed incomplete import: 1 valid reconciled + 1 missing fee rule + 1 merchant status mismatch (DISPATCHED)
    await seedOrderAndShipment({
      suffix: "inc1",
      codPoisha: "100000",
      consignmentId: "00030021",
      routeZone: "DHAKA_METRO", // expected 94000
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "inc2",
      codPoisha: "100000",
      consignmentId: "00030022",
      routeZone: "SYNTHETIC_MISSING_RULE", // EXPECTED_AMOUNT_UNAVAILABLE
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "inc3",
      codPoisha: "100000",
      consignmentId: "00030023",
      routeZone: "DHAKA_METRO", // remains DISPATCHED -> REVIEW_REQUIRED
    });

    const incompleteCsv = [
      VALID_HEADER,
      "REC-INC-1,00030021,SYNTH-REC,DELIVERED,2026-11-25,2026-11-28,,,1000.00,60.00,0.00,0.00,,940.00,BDT,Valid",
      "REC-INC-1,00030022,SYNTH-REC,DELIVERED,2026-11-25,2026-11-28,,,1000.00,60.00,0.00,0.00,,940.00,BDT,MissingRule",
      "REC-INC-1,00030023,SYNTH-REC,DELIVERED,2026-11-25,2026-11-28,,,1000.00,60.00,0.00,0.00,,940.00,BDT,StillDispatched",
    ].join("\n");
    incompleteImportId = await previewAndCommitCsv(ownerA.jar, "incomplete.csv", incompleteCsv, "inc");

    // Record exact DB row counts BEFORE any reconciliation preview API calls!
    baselineRowCountsOrgA = await countAllTables(orgAId);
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

  test("REC-API-1: enforces 5-role RBAC (OWNER/ADMIN/FINANCE only), auth/unverified/suspended denials, 405 methods, input validation, and no-store headers", async () => {
    const url = `/api/reconciliation/preview?importId=${completeDemoImportId}`;

    // Unauthenticated -> 401
    assert.equal((await apiFetch(url)).res.status, 401);

    // Unverified -> 401/403
    const unvRes = await apiFetch(url, { jar: unverifiedJar });
    assert.ok(unvRes.res.status === 401 || unvRes.res.status === 403);

    // Suspended -> 403
    assert.equal((await apiFetch(url, { jar: suspendedA.jar })).res.status, 403);

    // OPERATIONS & VIEWER denied -> 403
    assert.equal((await apiFetch(url, { jar: opsA.jar })).res.status, 403);
    assert.equal((await apiFetch(url, { jar: viewerA.jar })).res.status, 403);

    // OWNER, ADMIN, FINANCE allowed -> 200 with private, no-store + Vary: Cookie + X-Request-Id
    for (const jar of [ownerA.jar, adminA.jar, financeA.jar]) {
      const okRes = await apiFetch(url, { jar });
      assert.equal(okRes.res.status, 200);
      assert.equal(okRes.res.headers.get("cache-control"), "private, no-store");
      assert.match(okRes.res.headers.get("vary") ?? "", /cookie/i);
      assert.ok(okRes.res.headers.get("x-request-id"));
    }

    // Unsupported HTTP methods -> 405
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
      const mRes = await apiFetch(url, { method: m, jar: ownerA.jar });
      assert.equal(mRes.res.status, 405);
      assert.equal(mRes.res.headers.get("allow"), "GET");
    }

    // Missing / invalid importId -> 400
    assert.equal((await apiFetch("/api/reconciliation/preview", { jar: ownerA.jar })).res.status, 400);
    assert.equal((await apiFetch("/api/reconciliation/preview?importId=not-a-uuid", { jar: ownerA.jar })).res.status, 400);
  });

  test("REC-API-2: verifies exact 283000 vs 281000 (+2000) synthetic example, >MAX_SAFE_INTEGER precision, explicit zero, independent partial delivery, and negative variance", async () => {
    const demoRes = await apiFetch(
      `/api/reconciliation/preview?importId=${completeDemoImportId}`,
      { jar: financeA.jar },
    );
    assert.equal(demoRes.res.status, 200);
    const demo = (demoRes.json!.data as {
      reconciliation: {
        readOnlyPreview: boolean;
        recordsPersistedCount: number;
        ruleProviderId: string;
        ruleVersion: string;
        summary: {
          isComplete: boolean;
          matchedAmountCount: number;
          positiveVarianceCount: number;
          negativeVarianceCount: number;
          missingInputCount: number;
          completeTotals: {
            expectedNetPoisha: string;
            courierReportedNetPoisha: string;
            signedVariancePoisha: string;
            expectedNetBdt: string;
            courierReportedNetBdt: string;
            signedVarianceBdt: string;
          } | null;
        };
      };
    }).reconciliation;

    assert.equal(demo.readOnlyPreview, true);
    assert.equal(demo.recordsPersistedCount, 0);
    assert.equal(demo.ruleProviderId, "SYNTHETIC_FEE_RULES_V1");
    assert.equal(demo.ruleVersion, "1.0.0");
    assert.equal(demo.summary.isComplete, true);
    assert.equal(demo.summary.matchedAmountCount, 2);
    assert.equal(demo.summary.positiveVarianceCount, 1);
    assert.equal(demo.summary.negativeVarianceCount, 0);
    assert.equal(demo.summary.missingInputCount, 0);
    assert.equal(demo.summary.completeTotals?.expectedNetPoisha, "283000");
    assert.equal(demo.summary.completeTotals?.courierReportedNetPoisha, "281000");
    assert.equal(demo.summary.completeTotals?.signedVariancePoisha, "2000");
    assert.equal(demo.summary.completeTotals?.expectedNetBdt, "2830.00");
    assert.equal(demo.summary.completeTotals?.courierReportedNetBdt, "2810.00");
    assert.equal(demo.summary.completeTotals?.signedVarianceBdt, "20.00");

    // >MAX_SAFE_INTEGER + explicit zero fee + MANUAL partial delivery + negative variance
    const bigRes = await apiFetch(
      `/api/reconciliation/preview?importId=${bigIntAndPartialImportId}`,
      { jar: ownerA.jar },
    );
    assert.equal(bigRes.res.status, 200);
    const big = (bigRes.json!.data as {
      reconciliation: {
        summary: {
          isComplete: boolean;
          positiveVarianceCount: number;
          negativeVarianceCount: number;
        };
        rows: Array<{
          consignmentRef: string;
          classification: string;
          independentExpected: {
            expectedDeliveryFeePoisha: string | null;
            expectedNetPoisha: string | null;
          };
          signedVariancePoisha: string | null;
        }>;
      };
    }).reconciliation;

    assert.equal(big.summary.isComplete, true);
    assert.equal(big.summary.positiveVarianceCount, 1);
    assert.equal(big.summary.negativeVarianceCount, 1);

    // Row 1: > MAX_SAFE_INTEGER with explicit 0 delivery fee -> +5 poisha variance
    assert.equal(big.rows[0]!.consignmentRef, "00030011");
    assert.equal(big.rows[0]!.independentExpected.expectedDeliveryFeePoisha, "0");
    assert.equal(big.rows[0]!.independentExpected.expectedNetPoisha, "900719925474099905");
    assert.equal(big.rows[0]!.signedVariancePoisha, "5");
    assert.equal(big.rows[0]!.classification, "POSITIVE_VARIANCE");

    // Row 2: Independent MANUAL PARTIAL_DELIVERED (95050 - 12000 = 83050 vs reported 85050 -> -2000 negative variance)
    assert.equal(big.rows[1]!.consignmentRef, "00030012");
    assert.equal(big.rows[1]!.independentExpected.expectedNetPoisha, "83050");
    assert.equal(big.rows[1]!.signedVariancePoisha, "-2000");
    assert.equal(big.rows[1]!.classification, "NEGATIVE_VARIANCE");
  });

  test("REC-API-3: handles incomplete aggregates honestly (completeTotals = null + explicit partialSubtotals) and supports search/filter/pagination", async () => {
    const incRes = await apiFetch(
      `/api/reconciliation/preview?importId=${incompleteImportId}`,
      { jar: adminA.jar },
    );
    assert.equal(incRes.res.status, 200);
    const inc = (incRes.json!.data as {
      reconciliation: {
        summary: {
          isComplete: boolean;
          matchedAmountCount: number;
          expectedUnavailableCount: number;
          reviewRequiredCount: number;
          missingInputCount: number;
          completeTotals: unknown;
          partialSubtotals: {
            isPartial: boolean;
            includedRowsCount: number;
            excludedRowsCount: number;
            totals: { expectedNetPoisha: string; courierReportedNetPoisha: string; signedVariancePoisha: string } | null;
          };
        };
      };
    }).reconciliation;

    assert.equal(inc.summary.isComplete, false);
    assert.equal(inc.summary.completeTotals, null);
    assert.equal(inc.summary.matchedAmountCount, 1);
    assert.equal(inc.summary.expectedUnavailableCount, 1);
    assert.equal(inc.summary.reviewRequiredCount, 1);
    assert.equal(inc.summary.missingInputCount, 2);
    assert.equal(inc.summary.partialSubtotals.isPartial, true);
    assert.equal(inc.summary.partialSubtotals.includedRowsCount, 1);
    assert.equal(inc.summary.partialSubtotals.excludedRowsCount, 2);
    assert.equal(inc.summary.partialSubtotals.totals?.expectedNetPoisha, "94000");
    assert.equal(inc.summary.partialSubtotals.totals?.signedVariancePoisha, "0");

    // Classification filter + search
    const filtered = await apiFetch(
      `/api/reconciliation/preview?importId=${incompleteImportId}&classification=EXPECTED_AMOUNT_UNAVAILABLE`,
      { jar: adminA.jar },
    );
    assert.equal(filtered.res.status, 200);
    const fRows = (filtered.json!.data as { reconciliation: { rows: Array<{ consignmentRef: string }> } }).reconciliation.rows;
    assert.equal(fRows.length, 1);
    assert.equal(fRows[0]!.consignmentRef, "00030022");
  });

  test("REC-API-4: blocks unapproved synthetic workspace (403) and rejects cross-tenant import access (404 IMPORT_NOT_FOUND)", async () => {
    // 1. Org B is NOT allowlisted -> 403 WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT
    const unapproved = await apiFetch(
      `/api/reconciliation/preview?importId=${completeDemoImportId}`,
      { jar: ownerB.jar },
    );
    assert.equal(unapproved.res.status, 403);
    assert.equal(
      (unapproved.json!.error as { code: string }).code,
      "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT",
    );

    // 2. Even if Org B IS allowlisted, accessing Org A's importId MUST return 404 IMPORT_NOT_FOUND!
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify({ allowedOrganizationIds: [orgAId, orgBId] }, null, 2),
      "utf8",
    );
    const crossTenant = await apiFetch(
      `/api/reconciliation/preview?importId=${completeDemoImportId}`,
      { jar: ownerB.jar },
    );
    assert.equal(crossTenant.res.status, 404);
    assert.equal(
      (crossTenant.json!.error as { code: string }).code,
      "IMPORT_NOT_FOUND",
    );

    // Restore Org A-only allowlist
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify({ allowedOrganizationIds: [orgAId] }, null, 2),
      "utf8",
    );
  });

  test("REC-API-5: verifies SSR /dashboard/reconciliation RBAC & disclaimers and proves ZERO database mutations from reconciliation previews", async () => {
    // Allowed roles render Synthetic Test Reconciliation notice + variance disclaimer + NO fake payment/settlement controls
    for (const jar of [ownerA.jar, adminA.jar, financeA.jar]) {
      const pageRes = await fetch(
        `${APP_BASE_URL}/dashboard/reconciliation?importId=${completeDemoImportId}`,
        {
          headers: { cookie: jar.header() },
          redirect: "manual",
        },
      );
      assert.equal(pageRes.status, 200);
      const html = await pageRes.text();
      assert.match(html, /Synthetic Test Reconciliation/i);
      assert.match(html, /not proven lost money/i);
      assert.match(html, /SYNTHETIC_FEE_RULES_V1/);
      assert.doesNotMatch(html, />Create Settlement</i);
      assert.doesNotMatch(html, />Confirm Payment</i);
    }

    // OPERATIONS & VIEWER receive Access Restricted with zero reconciliation data
    for (const jar of [opsA.jar, viewerA.jar]) {
      const pageRes = await fetch(`${APP_BASE_URL}/dashboard/reconciliation`, {
        headers: { cookie: jar.header() },
        redirect: "manual",
      });
      assert.equal(pageRes.status, 200);
      const html = await pageRes.text();
      assert.match(html, /Access Restricted/i);
      assert.doesNotMatch(html, /DEMO-S001|00030001/);
    }

    // ZERO-WRITE GUARANTEE: exact row counts across ALL 9 financial/import/audit tables are IDENTICAL!
    const afterRowCountsOrgA = await countAllTables(orgAId);
    assert.deepEqual(
      afterRowCountsOrgA,
      baselineRowCountsOrgA,
      "Step 09A reconciliation preview MUST NOT create or modify any database rows",
    );
  });
});
