import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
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
import {
  resolveReconciliationPreviewSigningKey,
  signReconciliationPreviewToken,
} from "../../src/server/services/reconciliation-preview-token.ts";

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

describe("ClearCOD Step 09B — Persistent Reconciliation Snapshots, Discrepancy Detection & Review Workflow Suite", () => {
  const runTag = `s09b-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;
  let appPool!: Pool;

  let orgAId = "";
  let orgBId = "";
  let courierAId = "";

  let demoImportId = "";
  let bigIntImportId = "";
  let evolvingImportId = "";
  let concurrentImportId = "";

  let evolvingDispatchedShipmentId = "";
  let staleTestShipmentId = "";

  let savedDemoRunId = "";
  let savedDemoCaseId = "";
  let demotedMembershipId = "";

  let ownerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let adminA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let demotedFinanceA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let opsA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let viewerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let suspendedA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let unverifiedJar!: CookieJar;
  let ownerB!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;

  let globalFinancialBaseline!: {
    settlementBatches: string;
    settlementItems: string;
    receipts: string;
    receiptAllocations: string;
  };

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
      body:
        options.body !== undefined ? JSON.stringify(options.body) : undefined,
      redirect: "manual",
    });

    if (options.jar) options.jar.absorb(res.headers);
    const json = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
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
    const json = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    return { res, json };
  }

  async function registerVerifyAndLogin(tag: string) {
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const email = `${tag}.${runTag}@synthetic.clearcod.invalid`;
    const password = `DiscPass!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();

    const signUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `Step09B ${tag}`, email, password },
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
    const verRes = await fetch(verifyUrl, {
      method: "GET",
      redirect: "manual",
    });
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

  async function createOrganization(
    jar: CookieJar,
    businessName: string,
  ): Promise<string> {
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
  ): Promise<string> {
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        "SELECT set_config('app.current_org_id', $1, true)",
        [orgId],
      );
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

  async function snapshotGlobalFinancialState() {
    const res = await ownerClient.query<{
      sb: string;
      si: string;
      rc: string;
      ra: string;
    }>(
      `SELECT
         (SELECT count(*)::text || ':' || COALESCE(sum(courier_reported_settlement_poisha), 0)::text FROM public.settlement_batches) AS sb,
         (SELECT count(*)::text || ':' || COALESCE(sum(expected_cod_poisha), 0)::text FROM public.settlement_items) AS si,
         (SELECT count(*)::text || ':' || COALESCE(sum(amount_poisha), 0)::text FROM public.receipts) AS rc,
         (SELECT count(*)::text || ':' || COALESCE(sum(allocated_poisha), 0)::text FROM public.receipt_allocations) AS ra`,
    );
    const r = res.rows[0]!;
    return {
      settlementBatches: r.sb,
      settlementItems: r.si,
      receipts: r.rc,
      receiptAllocations: r.ra,
    };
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
    assert.equal(
      prev.res.status,
      200,
      `Preview ${filename} failed: ${JSON.stringify(prev.json)}`,
    );
    const tok = (
      prev.json!.data as { preview: { confirmationToken: string | null } }
    ).preview.confirmationToken;
    assert.ok(tok);

    const cmt = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        filename,
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: tok,
        idempotencyKey: `s09b-imp-${idempSuffix}-${runTag}`,
      }),
      jar,
    );
    assert.equal(
      cmt.res.status,
      201,
      `Commit ${filename} failed: ${JSON.stringify(cmt.json)}`,
    );
    return (cmt.json!.data as { receipt: { importRecordId: string } }).receipt
      .importRecordId;
  }

  async function fetchPreview(jar: CookieJar, importId: string) {
    const res = await apiFetch(
      `/api/reconciliation/preview?importId=${importId}`,
      { jar },
    );
    assert.equal(
      res.res.status,
      200,
      `Preview failed: ${JSON.stringify(res.json)}`,
    );
    return (
      res.json!.data as {
        reconciliation: {
          previewToken: string;
          inputFingerprint: string;
          alreadySavedRunId: string | null;
          alreadySavedRunNumber: number | null;
          importRecord: { courier: { id: string; rowVersion: number } };
        };
      }
    ).reconciliation;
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

    globalFinancialBaseline = await snapshotGlobalFinancialState();

    mkdirSync(path.dirname(CAPTURE_FILE), { recursive: true });
    writeFileSync(CAPTURE_FILE, "", "utf8");

    ownerA = await registerVerifyAndLogin("owner-a");
    adminA = await registerVerifyAndLogin("admin-a");
    financeA = await registerVerifyAndLogin("fin-a");
    demotedFinanceA = await registerVerifyAndLogin("demfin-a");
    opsA = await registerVerifyAndLogin("ops-a");
    viewerA = await registerVerifyAndLogin("view-a");
    suspendedA = await registerVerifyAndLogin("susp-a");
    ownerB = await registerVerifyAndLogin("owner-b");

    await authClient.query(`DELETE FROM auth."rate_limit"`);
    unverifiedJar = new CookieJar();
    const unv = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar: unverifiedJar,
      body: {
        name: "Unverified S09B",
        email: `unv.${runTag}@synthetic.clearcod.invalid`,
        password: `UnvPass!${randomBytes(6).toString("hex")}9`,
      },
    });
    assert.equal(unv.res.status, 200);

    orgAId = await createOrganization(ownerA.jar, `Step09B Org A ${runTag}`);
    orgBId = await createOrganization(ownerB.jar, `Step09B Org B ${runTag}`);

    // Approve ONLY orgAId initially
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify({ allowedOrganizationIds: [orgAId] }, null, 2),
      "utf8",
    );

    await addMemberDirectly(orgAId, adminA, "ADMIN");
    await addMemberDirectly(orgAId, financeA, "FINANCE");
    demotedMembershipId = await addMemberDirectly(
      orgAId,
      demotedFinanceA,
      "FINANCE",
    );
    await addMemberDirectly(orgAId, opsA, "OPERATIONS");
    await addMemberDirectly(orgAId, viewerA, "VIEWER");
    await addMemberDirectly(orgAId, suspendedA, "ADMIN", "SUSPENDED");

    const cA = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        code: `DC_${runTag.slice(-6)}`,
        displayName: `Step09B Synthetic Courier ${runTag}`,
        merchantAccountRef: "SYNTH-09B",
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
          externalOrderRef: `ORD09B-${options.suffix}-${runTag}`,
          orderDate: "2026-11-24",
          expectedCodPoisha: options.codPoisha,
          idempotencyKey: `ord09b-${options.suffix}-${runTag}`,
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
          idempotencyKey: `shp09b-${options.suffix}-${runTag}`,
        },
      });
      assert.equal(sRes.res.status, 201);
      const shipmentId = (sRes.json!.data as { shipment: { id: string } })
        .shipment.id;

      if (options.finalStatus) {
        const body: Record<string, unknown> = {
          rowVersion: 1,
          status: options.finalStatus,
          statusDate: "2026-11-25",
        };
        if (
          options.finalStatus === "PARTIAL_DELIVERED" &&
          options.partialCodPoisha
        ) {
          body.codCollectedPoisha = options.partialCodPoisha;
        }
        const stRes = await apiFetch(`/api/shipments/${shipmentId}/status`, {
          method: "POST",
          jar: ownerA.jar,
          body,
        });
        assert.equal(stRes.res.status, 200);
      }

      return shipmentId;
    }

    // 1. Demo import: 2 MATCHED_AMOUNT + 1 POSITIVE_VARIANCE (+2000 delivery fee diff)
    await seedOrderAndShipment({
      suffix: "dm1",
      codPoisha: "180000",
      consignmentId: "00090001",
      routeZone: "DHAKA_SUBURB",
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "dm2",
      codPoisha: "120000",
      consignmentId: "00090002",
      routeZone: "DHAKA_METRO",
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "dm3",
      codPoisha: "90000",
      consignmentId: "00090003",
      routeZone: "DHAKA_METRO",
      finalStatus: "RETURNED",
    });

    const demoCsv = [
      VALID_HEADER,
      "S09B-DEMO,00090001,SYNTH-09B,DELIVERED,2026-11-25,2026-11-28,,,1800.00,100.00,0.00,0.00,,1700.00,BDT,DelivDiff20",
      "S09B-DEMO,00090002,SYNTH-09B,DELIVERED,2026-11-25,2026-11-28,,,1200.00,60.00,0.00,0.00,,1140.00,BDT,Matched",
      "S09B-DEMO,00090003,SYNTH-09B,RETURNED,2026-11-25,2026-11-28,,,0.00,0.00,30.00,0.00,,-30.00,BDT,RetMatched",
    ].join("\n");
    demoImportId = await previewAndCommitCsv(
      ownerA.jar,
      "s09b-demo.csv",
      demoCsv,
      "demo",
    );

    // 2. BigInt (>MAX_SAFE_INTEGER) + Negative variance + Null vs Zero import
    await seedOrderAndShipment({
      suffix: "bg1",
      codPoisha: "900719925474099905",
      consignmentId: "00090011",
      routeZone: "SYNTHETIC_ZERO_FEE",
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "bg2",
      codPoisha: "120000",
      consignmentId: "00090012",
      routeZone: "OUTSIDE_DHAKA",
      finalStatus: "PARTIAL_DELIVERED",
      partialCodPoisha: "95050",
    });

    const bigCsv = [
      VALID_HEADER,
      "S09B-BIG,00090011,SYNTH-09B,DELIVERED,2026-11-25,2026-11-28,,,9007199254740999.05,0.05,0.00,0.00,,9007199254740999.00,BDT,FivePoisha",
      "S09B-BIG,00090012,SYNTH-09B,PARTIAL_DELIVERED,2026-11-25,2026-11-28,,,950.50,100.00,0.00,0.00,,850.50,BDT,NegVar20",
    ].join("\n");
    bigIntImportId = await previewAndCommitCsv(
      ownerA.jar,
      "s09b-bigint.csv",
      bigCsv,
      "big",
    );

    // 3. Incomplete & evolving import: 1 matched + 1 missing fee rule + 1 DISPATCHED (will evolve to DELIVERED)
    await seedOrderAndShipment({
      suffix: "ev1",
      codPoisha: "100000",
      consignmentId: "00090021",
      routeZone: "DHAKA_METRO",
      finalStatus: "DELIVERED",
    });
    await seedOrderAndShipment({
      suffix: "ev2",
      codPoisha: "100000",
      consignmentId: "00090022",
      routeZone: "SYNTHETIC_MISSING_RULE",
      finalStatus: "DELIVERED",
    });
    evolvingDispatchedShipmentId = await seedOrderAndShipment({
      suffix: "ev3",
      codPoisha: "100000",
      consignmentId: "00090023",
      routeZone: "DHAKA_METRO",
      // stays DISPATCHED initially!
    });

    const evCsv = [
      VALID_HEADER,
      "S09B-EV,00090021,SYNTH-09B,DELIVERED,2026-11-25,2026-11-28,,,1000.00,60.00,0.00,0.00,,940.00,BDT,ValidMatch",
      "S09B-EV,00090022,SYNTH-09B,DELIVERED,2026-11-25,2026-11-28,,,1000.00,60.00,0.00,0.00,,940.00,BDT,MissingFeeRule",
      "S09B-EV,00090023,SYNTH-09B,DELIVERED,2026-11-25,2026-11-28,,,1000.00,80.00,0.00,0.00,,920.00,BDT,InitiallyDispatched",
    ].join("\n");
    evolvingImportId = await previewAndCommitCsv(
      ownerA.jar,
      "s09b-evolving.csv",
      evCsv,
      "evol",
    );

    // 4. Concurrent & stale preview test import
    staleTestShipmentId = await seedOrderAndShipment({
      suffix: "cc1",
      codPoisha: "150000",
      consignmentId: "00090031",
      routeZone: "DHAKA_SUBURB", // initially DISPATCHED -> we will move it to DELIVERED to test stale preview!
    });
    const ccCsv = [
      VALID_HEADER,
      "S09B-CC,00090031,SYNTH-09B,DELIVERED,2026-11-25,2026-11-28,,,1500.00,100.00,0.00,0.00,,1400.00,BDT,ConcRow",
    ].join("\n");
    concurrentImportId = await previewAndCommitCsv(
      ownerA.jar,
      "s09b-concurrent.csv",
      ccCsv,
      "conc",
    );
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

  test("DISC-1: GET requests & page prefetches remain strictly read-only, enforce 5-role RBAC + unverified/suspended denials, 405 methods, CSRF, and untrusted-field rejection", async () => {
    // 1. Verify GET /api/reconciliation/preview & GET /api/reconciliation/runs & GET /api/discrepancies write ZERO rows
    const prevCheck = await fetchPreview(financeA.jar, demoImportId);
    assert.equal(prevCheck.alreadySavedRunId, null);

    await ownerClient.query("BEGIN");
    await ownerClient.query(
      "SELECT set_config('app.current_org_id', $1, true)",
      [orgAId],
    );
    const preRuns = await ownerClient.query<{ cnt: string }>(
      "SELECT count(*)::text AS cnt FROM public.reconciliation_runs WHERE organization_id = $1",
      [orgAId],
    );
    await ownerClient.query("COMMIT");
    assert.equal(Number(preRuns.rows[0]!.cnt), 0);

    // 2. Unauthenticated -> 401 across all new endpoints
    assert.equal((await apiFetch("/api/reconciliation/runs")).res.status, 401);
    assert.equal((await apiFetch("/api/discrepancies")).res.status, 401);
    assert.equal(
      (
        await apiFetch("/api/reconciliation/runs", {
          method: "POST",
          body: {
            importId: demoImportId,
            previewToken: prevCheck.previewToken,
            idempotencyKey: "unauth-key-01",
          },
        })
      ).res.status,
      401,
    );

    // 3. Unverified -> 401/403
    for (const ep of ["/api/reconciliation/runs", "/api/discrepancies"]) {
      const r = await apiFetch(ep, { jar: unverifiedJar });
      assert.ok(r.res.status === 401 || r.res.status === 403);
    }

    // 4. OPERATIONS, VIEWER, and SUSPENDED denied (403) on read AND write endpoints
    for (const denied of [opsA.jar, viewerA.jar, suspendedA.jar]) {
      assert.equal(
        (await apiFetch("/api/reconciliation/runs", { jar: denied })).res.status,
        403,
      );
      assert.equal(
        (await apiFetch("/api/discrepancies", { jar: denied })).res.status,
        403,
      );
      assert.equal(
        (
          await apiFetch("/api/reconciliation/runs", {
            method: "POST",
            jar: denied,
            body: {
              importId: demoImportId,
              previewToken: prevCheck.previewToken,
              idempotencyKey: `denied-${randomBytes(4).toString("hex")}`,
            },
          })
        ).res.status,
        403,
      );
    }

    // 5. CSRF enforcement on POST /api/reconciliation/runs
    const missingOrigin = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      origin: null,
      body: {
        importId: demoImportId,
        previewToken: prevCheck.previewToken,
        idempotencyKey: "csrf-missing-01",
      },
    });
    assert.equal(missingOrigin.res.status, 403);
    assert.equal(
      (missingOrigin.json!.error as { code: string }).code,
      "INVALID_ORIGIN",
    );

    const evilOrigin = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      origin: "https://evil.attacker.invalid",
      body: {
        importId: demoImportId,
        previewToken: prevCheck.previewToken,
        idempotencyKey: "csrf-evil-01",
      },
    });
    assert.equal(evilOrigin.res.status, 403);

    // 6. Browser-submitted totals, classifications, rows, or identity spoofing rejected (400)
    for (const spoofedField of [
      { totals: { expectedNetPoisha: "999999" } },
      { classifications: ["MATCHED_AMOUNT"] },
      { rows: [] },
      { organizationId: orgBId },
    ]) {
      const badRes = await apiFetch("/api/reconciliation/runs", {
        method: "POST",
        jar: ownerA.jar,
        body: {
          importId: demoImportId,
          previewToken: prevCheck.previewToken,
          idempotencyKey: `spoof-${randomBytes(4).toString("hex")}`,
          ...spoofedField,
        },
      });
      assert.equal(badRes.res.status, 400);
    }

    // 7. Unsupported HTTP methods -> 405
    assert.equal(
      (
        await apiFetch("/api/reconciliation/runs", {
          method: "DELETE",
          jar: ownerA.jar,
        })
      ).res.status,
      405,
    );
    assert.equal(
      (
        await apiFetch("/api/discrepancies", {
          method: "POST",
          jar: ownerA.jar,
          body: {},
        })
      ).res.status,
      405,
    );
  });

  test("DISC-2: saves reconciliation snapshot, detects evidence-backed discrepancy ONLY for non-matched rows, and preserves exact 283000 vs 281000 (+2000) totals", async () => {
    const prev = await fetchPreview(financeA.jar, demoImportId);

    const saveRes = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: financeA.jar,
      headers: { "x-request-id": `req-demo-${runTag}` },
      body: {
        importId: demoImportId,
        previewToken: prev.previewToken,
        expectedInputFingerprint: prev.inputFingerprint,
        idempotencyKey: `save-demo-${runTag}`,
      },
    });
    assert.equal(
      saveRes.res.status,
      201,
      `Save failed: ${JSON.stringify(saveRes.json)}`,
    );
    assert.equal(saveRes.res.headers.get("cache-control"), "private, no-store");
    assert.equal(saveRes.res.headers.get("x-request-id"), `req-demo-${runTag}`);

    const receipt = (
      saveRes.json!.data as {
        receipt: {
          reconciliationRunId: string;
          runNumber: number;
          status: string;
          discrepancyCaseCount: number;
          idempotentReplay: boolean;
          isSyntheticTest: boolean;
          eligibleForRealSettlement: boolean;
          auditLogId: string;
        };
      }
    ).receipt;

    assert.equal(receipt.runNumber, 1);
    assert.equal(receipt.status, "ACTIVE");
    assert.equal(receipt.discrepancyCaseCount, 1); // 2 MATCHED_AMOUNT rows excluded!
    assert.equal(receipt.idempotentReplay, false);
    assert.equal(receipt.isSyntheticTest, true);
    assert.equal(receipt.eligibleForRealSettlement, false);
    assert.ok(receipt.auditLogId);

    savedDemoRunId = receipt.reconciliationRunId;

    // Inspect saved snapshot via GET /api/reconciliation/runs/[id] as ADMIN
    const detailRes = await apiFetch(
      `/api/reconciliation/runs/${savedDemoRunId}`,
      { jar: adminA.jar },
    );
    assert.equal(detailRes.res.status, 200);
    const detail = detailRes.json!.data as {
      run: {
        isSyntheticTest: boolean;
        eligibleForRealSettlement: boolean;
        isComplete: boolean;
        completeTotals: {
          expectedNetPoisha: string;
          courierReportedNetPoisha: string;
          signedVariancePoisha: string;
        } | null;
        counts: { matchedAmountCount: number; discrepancyCaseCount: number };
      };
      rows: Array<{
        consignmentRef: string;
        classification: string;
        discrepancyCaseId: string | null;
        discrepancyReasonCategory: string | null;
      }>;
    };

    assert.equal(detail.run.isSyntheticTest, true);
    assert.equal(detail.run.eligibleForRealSettlement, false);
    assert.equal(detail.run.isComplete, true);
    assert.equal(detail.run.completeTotals?.expectedNetPoisha, "283000");
    assert.equal(detail.run.completeTotals?.courierReportedNetPoisha, "281000");
    assert.equal(detail.run.completeTotals?.signedVariancePoisha, "2000");
    assert.equal(detail.run.counts.matchedAmountCount, 2);
    assert.equal(detail.run.counts.discrepancyCaseCount, 1);
    assert.equal(detail.rows.length, 3);

    const varRow = detail.rows.find((r) => r.consignmentRef === "00090001")!;
    assert.equal(varRow.classification, "POSITIVE_VARIANCE");
    assert.ok(varRow.discrepancyCaseId);
    assert.equal(varRow.discrepancyReasonCategory, "DELIVERY_FEE_DIFFERENCE");
    savedDemoCaseId = varRow.discrepancyCaseId!;

    for (const matchedRef of ["00090002", "00090003"]) {
      const mRow = detail.rows.find((r) => r.consignmentRef === matchedRef)!;
      assert.equal(mRow.classification, "MATCHED_AMOUNT");
      assert.equal(mRow.discrepancyCaseId, null);
    }

    // Preview now reports alreadySavedRunId
    const afterPrev = await fetchPreview(ownerA.jar, demoImportId);
    assert.equal(afterPrev.alreadySavedRunId, savedDemoRunId);
    assert.equal(afterPrev.alreadySavedRunNumber, 1);
  });

  test("DISC-3: enforces actor-bound idempotency replay (200), conflict on changed payload or different actor (409), and duplicate fingerprint rejection (409)", async () => {
    const prevFin = await fetchPreview(financeA.jar, demoImportId);

    // 1. Exact idempotent replay by same user (financeA) -> 200 OK + Idempotency-Replayed: true
    const replayRes = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: financeA.jar,
      body: {
        importId: demoImportId,
        previewToken: prevFin.previewToken,
        idempotencyKey: `save-demo-${runTag}`,
      },
    });
    assert.equal(replayRes.res.status, 200);
    assert.equal(replayRes.res.headers.get("idempotency-replayed"), "true");
    const replayReceipt = (
      replayRes.json!.data as {
        receipt: { reconciliationRunId: string; idempotentReplay: boolean };
      }
    ).receipt;
    assert.equal(replayReceipt.reconciliationRunId, savedDemoRunId);
    assert.equal(replayReceipt.idempotentReplay, true);

    // 2. Same idempotency key with DIFFERENT import payload by same user -> 409 IDEMPOTENCY_KEY_CONFLICT
    const prevBig = await fetchPreview(financeA.jar, bigIntImportId);
    const conflictPayload = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: financeA.jar,
      body: {
        importId: bigIntImportId,
        previewToken: prevBig.previewToken,
        idempotencyKey: `save-demo-${runTag}`,
      },
    });
    assert.equal(conflictPayload.res.status, 409);
    assert.equal(
      (conflictPayload.json!.error as { code: string }).code,
      "IDEMPOTENCY_KEY_CONFLICT",
    );

    // 3. Same idempotency key reused by DIFFERENT user (ownerA) -> 409 IDEMPOTENCY_KEY_CONFLICT
    const prevOwner = await fetchPreview(ownerA.jar, demoImportId);
    const conflictActor = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        importId: demoImportId,
        previewToken: prevOwner.previewToken,
        idempotencyKey: `save-demo-${runTag}`,
      },
    });
    assert.equal(conflictActor.res.status, 409);
    assert.equal(
      (conflictActor.json!.error as { code: string }).code,
      "IDEMPOTENCY_KEY_CONFLICT",
    );

    // 4. New idempotency key for identical inputFingerprint -> 409 DUPLICATE_RECONCILIATION_FINGERPRINT
    const dupFp = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        importId: demoImportId,
        previewToken: prevOwner.previewToken,
        idempotencyKey: `save-demo-dup-${runTag}`,
      },
    });
    assert.equal(dupFp.res.status, 409);
    assert.equal(
      (dupFp.json!.error as { code: string }).code,
      "DUPLICATE_RECONCILIATION_FINGERPRINT",
    );
  });

  test("DISC-4: preserves >MAX_SAFE_INTEGER poisha precision, null vs explicit zero, and separates complete totals from partial subtotals", async () => {
    // 1. Save >MAX_SAFE_INTEGER + negative variance snapshot
    const prevBig = await fetchPreview(ownerA.jar, bigIntImportId);
    const saveBig = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        importId: bigIntImportId,
        previewToken: prevBig.previewToken,
        idempotencyKey: `save-big-${runTag}`,
      },
    });
    assert.equal(saveBig.res.status, 201);
    const bigRunId = (
      saveBig.json!.data as { receipt: { reconciliationRunId: string } }
    ).receipt.reconciliationRunId;

    const bigDetailRes = await apiFetch(
      `/api/reconciliation/runs/${bigRunId}`,
      { jar: ownerA.jar },
    );
    assert.equal(bigDetailRes.res.status, 200);
    const bigRows = (
      bigDetailRes.json!.data as {
        rows: Array<{
          consignmentRef: string;
          independentExpected: {
            expectedDeliveryFeePoisha: string | null;
            expectedOtherFeePoisha: string | null;
            authorizedAdjustmentPoisha: string | null;
            expectedNetPoisha: string | null;
          };
          courierReported: {
            adjustmentPoisha: string | null;
          };
          signedVariancePoisha: string | null;
          discrepancyReasonCategory: string | null;
        }>;
      }
    ).rows;

    const rBig = bigRows.find((r) => r.consignmentRef === "00090011")!;
    assert.equal(rBig.independentExpected.expectedDeliveryFeePoisha, "0"); // explicit zero preserved!
    assert.equal(rBig.independentExpected.expectedOtherFeePoisha, "0");
    assert.equal(rBig.independentExpected.authorizedAdjustmentPoisha, null); // null preserved!
    assert.equal(rBig.courierReported.adjustmentPoisha, null); // null preserved!
    assert.equal(
      rBig.independentExpected.expectedNetPoisha,
      "900719925474099905",
    );
    assert.equal(rBig.signedVariancePoisha, "5");
    assert.equal(rBig.discrepancyReasonCategory, "DELIVERY_FEE_DIFFERENCE");

    const rPart = bigRows.find((r) => r.consignmentRef === "00090012")!;
    assert.equal(rPart.signedVariancePoisha, "-2000");
    assert.equal(rPart.discrepancyReasonCategory, "DELIVERY_FEE_DIFFERENCE");

    // 2. Save incomplete evolving import (Run #1: 1 matched, 1 EXPECTED_AMOUNT_UNAVAILABLE, 1 REVIEW_REQUIRED)
    const prevEv1 = await fetchPreview(adminA.jar, evolvingImportId);
    const saveEv1 = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: adminA.jar,
      body: {
        importId: evolvingImportId,
        previewToken: prevEv1.previewToken,
        idempotencyKey: `save-ev1-${runTag}`,
      },
    });
    assert.equal(saveEv1.res.status, 201);
    const evRun1Id = (
      saveEv1.json!.data as {
        receipt: { reconciliationRunId: string; discrepancyCaseCount: number };
      }
    ).receipt.reconciliationRunId;

    const evDetail1 = await apiFetch(`/api/reconciliation/runs/${evRun1Id}`, {
      jar: adminA.jar,
    });
    assert.equal(evDetail1.res.status, 200);
    const evRun1 = (
      evDetail1.json!.data as {
        run: {
          isComplete: boolean;
          completeTotals: unknown;
          partialSubtotals: {
            isPartial: boolean;
            includedRowsCount: number;
            excludedRowsCount: number;
            expectedNetPoisha: string | null;
          };
        };
        rows: Array<{
          consignmentRef: string;
          classification: string;
          missingInputReasons: string[];
          discrepancyReasonCategory: string | null;
        }>;
      }
    ).run;

    assert.equal(evRun1.isComplete, false);
    assert.equal(evRun1.completeTotals, null);
    assert.equal(evRun1.partialSubtotals.isPartial, true);
    assert.equal(evRun1.partialSubtotals.includedRowsCount, 1);
    assert.equal(evRun1.partialSubtotals.excludedRowsCount, 2);
    assert.equal(evRun1.partialSubtotals.expectedNetPoisha, "94000");

    // Verify activeOverview keeps complete runs strictly separate from partial subtotals
    const runsList = await apiFetch("/api/reconciliation/runs", {
      jar: ownerA.jar,
    });
    assert.equal(runsList.res.status, 200);
    const overview = (
      runsList.json!.data as {
        activeOverview: {
          activeRunCount: number;
          supersededRunCount: number;
          activeCompleteRunsCount: number;
          activeIncompleteRunsCount: number;
          activeCompleteRunsTotals: { signedVariancePoisha: string } | null;
          activeIncompleteRunsPartialSubtotals: {
            includedRowsCount: number;
            excludedRowsCount: number;
          } | null;
        };
      }
    ).activeOverview;

    assert.equal(overview.activeRunCount, 3);
    assert.equal(overview.supersededRunCount, 0);
    assert.equal(overview.activeCompleteRunsCount, 2); // demo (+2000) + big (-1995) -> +5
    assert.equal(overview.activeIncompleteRunsCount, 1);
    assert.equal(overview.activeCompleteRunsTotals?.signedVariancePoisha, "5");
    assert.equal(
      overview.activeIncompleteRunsPartialSubtotals?.includedRowsCount,
      1,
    );
    assert.equal(
      overview.activeIncompleteRunsPartialSubtotals?.excludedRowsCount,
      2,
    );
  });

  test("DISC-5: rejects stale preview, expired preview token, tampered token, and handles concurrent snapshot creation safely", async () => {
    // 1. Capture preview BEFORE shipment status changes
    const stalePrev = await fetchPreview(ownerA.jar, concurrentImportId);

    // 2. Transition shipment 00090031 from DISPATCHED -> DELIVERED so preview becomes stale!
    const stRes = await apiFetch(
      `/api/shipments/${staleTestShipmentId}/status`,
      {
        method: "POST",
        jar: ownerA.jar,
        body: {
          rowVersion: 1,
          status: "DELIVERED",
          statusDate: "2026-11-25",
        },
      },
    );
    assert.equal(stRes.res.status, 200);

    // 3. Saving stale preview MUST fail closed with 409 STALE_PREVIEW
    const staleSave = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        importId: concurrentImportId,
        previewToken: stalePrev.previewToken,
        idempotencyKey: `stale-save-${runTag}`,
      },
    });
    assert.equal(staleSave.res.status, 409);
    assert.equal(
      (staleSave.json!.error as { code: string }).code,
      "STALE_PREVIEW",
    );

    // 4. Expired preview token MUST fail closed with 409 PREVIEW_TOKEN_EXPIRED
    const freshPrev = await fetchPreview(ownerA.jar, concurrentImportId);
    const signingKey = resolveReconciliationPreviewSigningKey();
    const expiredToken = signReconciliationPreviewToken(
      {
        v: 1,
        sub: ownerA.domainUserId,
        org: orgAId,
        imp: concurrentImportId,
        cid: freshPrev.importRecord.courier.id,
        cv: freshPrev.importRecord.courier.rowVersion,
        aid: "SYNTHETIC_TEST_V1",
        av: "1.0.0",
        rpid: "SYNTHETIC_FEE_RULES_V1",
        rv: "1.0.0",
        ifp: freshPrev.inputFingerprint,
        iat: Math.floor(Date.now() / 1000) - 1000,
        exp: Math.floor(Date.now() / 1000) - 100,
      },
      signingKey,
    );
    const expSave = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        importId: concurrentImportId,
        previewToken: expiredToken,
        idempotencyKey: `expired-save-${runTag}`,
      },
    });
    assert.equal(expSave.res.status, 409);
    assert.equal(
      (expSave.json!.error as { code: string }).code,
      "PREVIEW_TOKEN_EXPIRED",
    );

    // 5. Tampered token -> 400 INVALID_PREVIEW_TOKEN
    const tampSave = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        importId: concurrentImportId,
        previewToken: `${freshPrev.previewToken}tampered`,
        idempotencyKey: `tamp-save-${runTag}`,
      },
    });
    assert.equal(tampSave.res.status, 400);
    assert.equal(
      (tampSave.json!.error as { code: string }).code,
      "INVALID_PREVIEW_TOKEN",
    );

    // 6. Concurrent snapshot creation:
    //    Fire 3 parallel saves: 2 sharing same idempotencyKey + 1 with distinct idempotencyKey!
    //    Exactly ONE new snapshot is persisted; same-key twin gets 200 replay, distinct-key gets 409 DUPLICATE_RECONCILIATION_FINGERPRINT!
    const freshAdminPrev = await fetchPreview(adminA.jar, concurrentImportId);
    const sharedKey = `conc-shared-${runTag}`;
    const distinctKey = `conc-distinct-${runTag}`;

    const [c1, c2, c3] = await Promise.all([
      apiFetch("/api/reconciliation/runs", {
        method: "POST",
        jar: ownerA.jar,
        body: {
          importId: concurrentImportId,
          previewToken: freshPrev.previewToken,
          idempotencyKey: sharedKey,
        },
      }),
      apiFetch("/api/reconciliation/runs", {
        method: "POST",
        jar: ownerA.jar,
        body: {
          importId: concurrentImportId,
          previewToken: freshPrev.previewToken,
          idempotencyKey: sharedKey,
        },
      }),
      apiFetch("/api/reconciliation/runs", {
        method: "POST",
        jar: adminA.jar,
        body: {
          importId: concurrentImportId,
          previewToken: freshAdminPrev.previewToken,
          idempotencyKey: distinctKey,
        },
      }),
    ]);

    const statuses = [c1.res.status, c2.res.status, c3.res.status];
    assert.equal(
      statuses.filter((s) => s === 201).length,
      1,
      `Expected exactly one 201 Created, got ${JSON.stringify(statuses)}`,
    );

    await ownerClient.query("BEGIN");
    await ownerClient.query(
      "SELECT set_config('app.current_org_id', $1, true)",
      [orgAId],
    );
    const runCnt = await ownerClient.query<{ cnt: string }>(
      "SELECT count(*)::text AS cnt FROM public.reconciliation_runs WHERE organization_id = $1 AND import_record_id = $2",
      [orgAId, concurrentImportId],
    );
    await ownerClient.query("COMMIT");
    assert.equal(Number(runCnt.rows[0]!.cnt), 1);
  });

  test("DISC-6: preserves historical snapshot & review history when inputs change and a later snapshot supersedes an earlier run without double-counting", async () => {
    // Find the STATUS_MISMATCH discrepancy case from evolvingImportId Run #1
    const q1 = await apiFetch(
      `/api/discrepancies?importId=${evolvingImportId}`,
      { jar: financeA.jar },
    );
    assert.equal(q1.res.status, 200);
    const evCases1 = (
      q1.json!.data as {
        cases: Array<{
          id: string;
          consignmentRef: string;
          classification: string;
          rowVersion: number;
        }>;
      }
    ).cases;
    assert.equal(evCases1.length, 2);
    const statusCase = evCases1.find((c) => c.consignmentRef === "00090023")!;
    assert.equal(statusCase.classification, "REVIEW_REQUIRED");

    // Start review & add a note on Run #1's case before superseding
    const rev1 = await apiFetch(`/api/discrepancies/${statusCase.id}/review`, {
      method: "POST",
      jar: financeA.jar,
      body: {
        action: "START_REVIEW",
        rowVersion: statusCase.rowVersion,
        note: "Checking merchant dispatch vs courier delivery proof.",
      },
    });
    assert.equal(rev1.res.status, 200);

    // Now transition shipment 00090023 from DISPATCHED -> DELIVERED (DHAKA_METRO delivery 6000 -> expected 94000 vs reported 92000 -> +2000 POSITIVE_VARIANCE!)
    const shpUpd = await apiFetch(
      `/api/shipments/${evolvingDispatchedShipmentId}/status`,
      {
        method: "POST",
        jar: ownerA.jar,
        body: {
          rowVersion: 1,
          status: "DELIVERED",
          statusDate: "2026-11-25",
        },
      },
    );
    assert.equal(shpUpd.res.status, 200);

    // Generate fresh preview & save Run #2
    const prev2 = await fetchPreview(financeA.jar, evolvingImportId);
    const save2 = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: financeA.jar,
      body: {
        importId: evolvingImportId,
        previewToken: prev2.previewToken,
        idempotencyKey: `save-ev2-${runTag}`,
      },
    });
    assert.equal(
      save2.res.status,
      201,
      `Superseding save failed: ${JSON.stringify(save2.json)}`,
    );
    const receipt2 = (
      save2.json!.data as {
        receipt: {
          reconciliationRunId: string;
          runNumber: number;
          supersededRunId: string | null;
        };
      }
    ).receipt;
    assert.equal(receipt2.runNumber, 2);
    assert.ok(receipt2.supersededRunId);

    // Verify Run #1 is SUPERSEDED, its historical result row still says DISPATCHED / REVIEW_REQUIRED,
    // and its superseded discrepancy case preserves full review history & rejects new mutations!
    const oldCaseDetailRes = await apiFetch(
      `/api/discrepancies/${statusCase.id}`,
      { jar: financeA.jar },
    );
    assert.equal(oldCaseDetailRes.res.status, 200);
    const oldCase = (
      oldCaseDetailRes.json!.data as {
        discrepancy: {
          isSuperseded: boolean;
          classification: string;
          rowVersion: number;
          calculationEvidence: { merchantShipmentStatus: string | null };
          reviewEvents: Array<{ eventType: string }>;
        };
      }
    ).discrepancy;
    assert.equal(oldCase.isSuperseded, true);
    assert.equal(oldCase.classification, "REVIEW_REQUIRED");
    assert.equal(oldCase.calculationEvidence.merchantShipmentStatus, "DISPATCHED");
    assert.deepEqual(
      oldCase.reviewEvents.map((e) => e.eventType),
      ["CASE_CREATED", "REVIEW_STARTED", "SUPERSEDED"],
    );

    // Mutating superseded case -> 409 DISCREPANCY_CASE_SUPERSEDED
    const mutSuperseded = await apiFetch(
      `/api/discrepancies/${statusCase.id}/review`,
      {
        method: "POST",
        jar: financeA.jar,
        body: {
          action: "ADD_NOTE",
          rowVersion: oldCase.rowVersion,
          note: "Attempted mutation on superseded case",
        },
      },
    );
    assert.equal(mutSuperseded.res.status, 409);
    assert.equal(
      (mutSuperseded.json!.error as { code: string }).code,
      "DISCREPANCY_CASE_SUPERSEDED",
    );

    // Active discrepancy queue (default includeSuperseded=false) has ZERO duplicate active cases for 00090023!
    const activeQ = await apiFetch(
      `/api/discrepancies?importId=${evolvingImportId}`,
      { jar: financeA.jar },
    );
    assert.equal(activeQ.res.status, 200);
    const activeData = activeQ.json!.data as {
      cases: Array<{ consignmentRef: string; classification: string; isSuperseded: boolean }>;
      statusCounts: { supersededCount: number; totalActiveCount: number };
    };
    assert.equal(activeData.cases.length, 2);
    assert.ok(activeData.cases.every((c) => !c.isSuperseded));
    const newCase23 = activeData.cases.find(
      (c) => c.consignmentRef === "00090023",
    )!;
    assert.equal(newCase23.classification, "POSITIVE_VARIANCE");
    assert.equal(activeData.statusCounts.supersededCount, 2);
  });

  test("DISC-7: validates full discrepancy review lifecycle (OPEN -> IN_REVIEW -> NOTE -> CATEGORY -> REVIEWED -> REOPEN -> OPEN), invalid transitions, optimistic rowVersion concurrency, and zero financial balance changes", async () => {
    // 1. Inspect initial demo case (OPEN, rowVersion = 1)
    const initRes = await apiFetch(`/api/discrepancies/${savedDemoCaseId}`, {
      jar: financeA.jar,
    });
    assert.equal(initRes.res.status, 200);
    const initCase = (
      initRes.json!.data as {
        discrepancy: {
          reviewStatus: string;
          rowVersion: number;
          expectedNetPoisha: string | null;
          courierReportedNetPoisha: string | null;
          signedVariancePoisha: string | null;
        };
      }
    ).discrepancy;
    assert.equal(initCase.reviewStatus, "OPEN");
    assert.equal(initCase.rowVersion, 1);

    // Invalid: REOPEN on OPEN case -> 409
    const badReopen = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: financeA.jar,
        body: {
          action: "REOPEN",
          rowVersion: 1,
          note: "Cannot reopen open case",
        },
      },
    );
    assert.equal(badReopen.res.status, 409);

    // Invalid: MARK_REVIEWED without meaningful note -> 400
    const missingNote = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: financeA.jar,
        body: {
          action: "MARK_REVIEWED",
          rowVersion: 1,
        },
      },
    );
    assert.equal(missingNote.res.status, 400);

    // Invalid: untrusted financial field in review body -> 400
    const untrustedBody = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: financeA.jar,
        body: {
          action: "START_REVIEW",
          rowVersion: 1,
          expectedNetPoisha: "0",
        },
      },
    );
    assert.equal(untrustedBody.res.status, 400);

    // Valid 1: START_REVIEW -> IN_REVIEW (rowVersion 2)
    const step1 = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: financeA.jar,
        body: {
          action: "START_REVIEW",
          rowVersion: 1,
          note: "Starting fee variance check.",
        },
      },
    );
    assert.equal(step1.res.status, 200);

    // Invalid: START_REVIEW again when already IN_REVIEW -> 409
    const dupStart = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: financeA.jar,
        body: {
          action: "START_REVIEW",
          rowVersion: 2,
        },
      },
    );
    assert.equal(dupStart.res.status, 409);

    // Concurrent review updates at rowVersion = 2: one winner (200), one loser (409 STALE_ROW_VERSION)
    const [concA, concB] = await Promise.all([
      apiFetch(`/api/discrepancies/${savedDemoCaseId}/review`, {
        method: "POST",
        jar: financeA.jar,
        body: {
          action: "ADD_NOTE",
          rowVersion: 2,
          note: "Concurrent reviewer A note on delivery charge.",
        },
      }),
      apiFetch(`/api/discrepancies/${savedDemoCaseId}/review`, {
        method: "POST",
        jar: adminA.jar,
        body: {
          action: "ADD_NOTE",
          rowVersion: 2,
          note: "Concurrent reviewer B note on delivery charge.",
        },
      }),
    ]);
    const concStatuses = [concA.res.status, concB.res.status].sort();
    assert.deepEqual(concStatuses, [200, 409]);
    const loser = concA.res.status === 409 ? concA : concB;
    assert.equal(
      (loser.json!.error as { code: string }).code,
      "STALE_ROW_VERSION",
    );

    // Valid 3: UPDATE_CATEGORY at rowVersion 3 -> rowVersion 4
    const step3 = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: adminA.jar,
        body: {
          action: "UPDATE_CATEGORY",
          rowVersion: 3,
          reasonCategory: "DELIVERY_FEE_DIFFERENCE",
          note: "Confirmed courier billed suburban rate +20 BDT.",
        },
      },
    );
    assert.equal(step3.res.status, 200);

    // Valid 4: MARK_REVIEWED at rowVersion 4 -> REVIEWED (rowVersion 5)
    const step4 = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: ownerA.jar,
        body: {
          action: "MARK_REVIEWED",
          rowVersion: 4,
          note: "Reviewed synthetic variance evidence; documented for courier inquiry.",
        },
      },
    );
    assert.equal(step4.res.status, 200);

    // Invalid: ADD_NOTE while REVIEWED without reopening -> 409
    const noteWhileReviewed = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: ownerA.jar,
        body: {
          action: "ADD_NOTE",
          rowVersion: 5,
          note: "Cannot add note while closed.",
        },
      },
    );
    assert.equal(noteWhileReviewed.res.status, 409);

    // Invalid: REOPEN without note -> 400
    const reopenNoNote = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: ownerA.jar,
        body: {
          action: "REOPEN",
          rowVersion: 5,
        },
      },
    );
    assert.equal(reopenNoNote.res.status, 400);

    // Valid 5: REOPEN with meaningful note -> returns to OPEN (rowVersion 6)
    const step5 = await apiFetch(
      `/api/discrepancies/${savedDemoCaseId}/review`,
      {
        method: "POST",
        jar: financeA.jar,
        body: {
          action: "REOPEN",
          rowVersion: 5,
          note: "Reopening case to attach updated synthetic statement reference.",
        },
      },
    );
    assert.equal(step5.res.status, 200);
    const finalCase = (
      step5.json!.data as {
        discrepancy: {
          reviewStatus: string;
          rowVersion: number;
          expectedNetPoisha: string | null;
          courierReportedNetPoisha: string | null;
          signedVariancePoisha: string | null;
          reviewEvents: Array<{
            eventType: string;
            caseRowVersion: number;
          }>;
        };
      }
    ).discrepancy;

    assert.equal(finalCase.reviewStatus, "OPEN");
    assert.equal(finalCase.rowVersion, 6);
    // Financial amounts 100% unchanged!
    assert.equal(finalCase.expectedNetPoisha, initCase.expectedNetPoisha);
    assert.equal(
      finalCase.courierReportedNetPoisha,
      initCase.courierReportedNetPoisha,
    );
    assert.equal(finalCase.signedVariancePoisha, initCase.signedVariancePoisha);
    assert.deepEqual(
      finalCase.reviewEvents.map((e) => e.caseRowVersion),
      [1, 2, 3, 4, 5, 6],
    );
    assert.deepEqual(
      finalCase.reviewEvents.map((e) => e.eventType),
      [
        "CASE_CREATED",
        "REVIEW_STARTED",
        "NOTE_ADDED",
        "CATEGORY_UPDATED",
        "MARKED_REVIEWED",
        "REOPENED",
      ],
    );
  });

  test("DISC-8: enforces concurrent role demotion, cross-tenant isolation, pooled RLS isolation, and synthetic production blocking", async () => {
    // 1. Demote demotedFinanceA from FINANCE -> OPERATIONS via live Team API
    const preToken = await fetchPreview(demotedFinanceA.jar, demoImportId);
    const demoteRes = await apiFetch(
      `/api/team/members/${demotedMembershipId}`,
      {
        method: "POST",
        jar: ownerA.jar,
        body: {
          organizationId: orgAId,
          action: "CHANGE_ROLE",
          newRole: "OPERATIONS",
        },
      },
    );
    assert.equal(demoteRes.res.status, 200);

    // Immediately blocked on reconciliation save, review, and reads!
    assert.equal(
      (
        await apiFetch("/api/reconciliation/runs", {
          method: "POST",
          jar: demotedFinanceA.jar,
          body: {
            importId: demoImportId,
            previewToken: preToken.previewToken,
            idempotencyKey: `demoted-save-${runTag}`,
          },
        })
      ).res.status,
      403,
    );
    assert.equal(
      (
        await apiFetch(`/api/discrepancies/${savedDemoCaseId}/review`, {
          method: "POST",
          jar: demotedFinanceA.jar,
          body: {
            action: "START_REVIEW",
            rowVersion: 6,
          },
        })
      ).res.status,
      403,
    );

    // 2. Non-allowlisted Org B blocked (403 WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT)
    const unapprovedRuns = await apiFetch("/api/reconciliation/runs", {
      jar: ownerB.jar,
    });
    assert.equal(unapprovedRuns.res.status, 403);
    assert.equal(
      (unapprovedRuns.json!.error as { code: string }).code,
      "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT",
    );

    // 3. Allowlist Org B too -> Cross-tenant access to Org A's run & case MUST return 404 / 0 rows / 403 on token!
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify({ allowedOrganizationIds: [orgAId, orgBId] }, null, 2),
      "utf8",
    );

    const orgBRuns = await apiFetch("/api/reconciliation/runs", {
      jar: ownerB.jar,
    });
    assert.equal(orgBRuns.res.status, 200);
    assert.equal(
      (orgBRuns.json!.data as { runs: unknown[] }).runs.length,
      0,
    );

    const orgBDisc = await apiFetch("/api/discrepancies", { jar: ownerB.jar });
    assert.equal(orgBDisc.res.status, 200);
    assert.equal(
      (orgBDisc.json!.data as { cases: unknown[] }).cases.length,
      0,
    );

    assert.equal(
      (
        await apiFetch(`/api/reconciliation/runs/${savedDemoRunId}`, {
          jar: ownerB.jar,
        })
      ).res.status,
      404,
    );
    assert.equal(
      (
        await apiFetch(`/api/discrepancies/${savedDemoCaseId}`, {
          jar: ownerB.jar,
        })
      ).res.status,
      404,
    );
    assert.equal(
      (
        await apiFetch(`/api/discrepancies/${savedDemoCaseId}/review`, {
          method: "POST",
          jar: ownerB.jar,
          body: { action: "START_REVIEW", rowVersion: 6 },
        })
      ).res.status,
      404,
    );

    // Cross-tenant previewToken reuse -> 403 PREVIEW_TOKEN_CONTEXT_MISMATCH
    const orgAPrev = await fetchPreview(ownerA.jar, demoImportId);
    const crossTok = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerB.jar,
      body: {
        importId: demoImportId,
        previewToken: orgAPrev.previewToken,
        idempotencyKey: `cross-tok-${runTag}`,
      },
    });
    assert.equal(crossTok.res.status, 403);

    // 4. Pooled runtime role (`clearcod_app`) RLS isolation across all 4 new tables
    const newTables = [
      "reconciliation_runs",
      "reconciliation_result_rows",
      "discrepancy_cases",
      "discrepancy_review_events",
    ] as const;

    const tasks = Array.from({ length: 12 }, async (_, idx) => {
      const c = await appPool.connect();
      try {
        await c.query("BEGIN");
        const mode = idx % 3;
        const targetOrg = mode === 0 ? orgAId : mode === 1 ? orgBId : "";
        await c.query("SELECT set_config('app.current_org_id', $1, true)", [
          targetOrg,
        ]);
        for (const tbl of newTables) {
          const r = await c.query<{ organization_id: string }>(
            `SELECT organization_id FROM public.${tbl}`,
          );
          if (mode === 0) {
            assert.ok(r.rows.length >= 1, `Expected Org A rows in ${tbl}`);
            assert.ok(r.rows.every((x) => x.organization_id === orgAId));
          } else {
            assert.equal(
              r.rows.length,
              0,
              `Expected 0 rows in ${tbl} for mode=${mode}`,
            );
          }
        }
        await c.query("COMMIT");
      } finally {
        c.release();
      }
    });
    await Promise.all(tasks);

    // 5. Production synthetic policy hard-block check
    const prodCheck = evaluateSyntheticImportPolicy({
      nodeEnv: "production",
      enableSyntheticEnvFlag: "true",
      allowedOrgIdsEnv: orgAId,
      organizationId: orgAId,
    });
    assert.equal(prodCheck.allowed, false);
    if (!prodCheck.allowed) {
      assert.equal(prodCheck.code, "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION");
    }
  });

  test("DISC-9: enforces direct SQL write restrictions on clearcod_app, database-level immutability triggers even against owner, atomic audit logs, zero temporary roles, and zero modifications to settlements/receipts/allocations", async () => {
    // 1. Direct SQL writes as clearcod_app MUST fail with 42501 permission denied
    const appClient = await appPool.connect();
    try {
      for (const sqlStmt of [
        `DELETE FROM public.reconciliation_runs WHERE id = '${savedDemoRunId}'`,
        `UPDATE public.reconciliation_result_rows SET expected_net_poisha = 0 WHERE reconciliation_run_id = '${savedDemoRunId}'`,
        `UPDATE public.discrepancy_cases SET expected_net_poisha = 0 WHERE id = '${savedDemoCaseId}'`,
        `DELETE FROM public.discrepancy_review_events WHERE discrepancy_case_id = '${savedDemoCaseId}'`,
      ]) {
        await appClient.query("BEGIN");
        await assert.rejects(
          () => appClient.query(sqlStmt),
          (err: { code?: string }) => err.code === "42501",
        );
        await appClient.query("ROLLBACK");
      }
    } finally {
      appClient.release();
    }

    // 2. Database immutability & delete-protection triggers block tampering even as clearcod_owner!
    for (const ownerStmt of [
      `DELETE FROM public.reconciliation_runs WHERE id = '${savedDemoRunId}'`,
      `DELETE FROM public.reconciliation_result_rows WHERE reconciliation_run_id = '${savedDemoRunId}'`,
      `DELETE FROM public.discrepancy_cases WHERE id = '${savedDemoCaseId}'`,
      `DELETE FROM public.discrepancy_review_events WHERE discrepancy_case_id = '${savedDemoCaseId}'`,
      `UPDATE public.reconciliation_runs SET complete_expected_net_poisha = 999 WHERE id = '${savedDemoRunId}'`,
      `UPDATE public.reconciliation_result_rows SET expected_net_poisha = 999 WHERE reconciliation_run_id = '${savedDemoRunId}'`,
      `UPDATE public.discrepancy_cases SET signed_variance_poisha = 0 WHERE id = '${savedDemoCaseId}'`,
      `UPDATE public.discrepancy_cases SET eligible_for_real_settlement = true WHERE id = '${savedDemoCaseId}'`,
      `UPDATE public.discrepancy_review_events SET note = 'tampered' WHERE discrepancy_case_id = '${savedDemoCaseId}'`,
    ]) {
      await ownerClient.query("BEGIN");
      await ownerClient.query(
        "SELECT set_config('app.current_org_id', $1, true)",
        [orgAId],
      );
      await assert.rejects(() => ownerClient.query(ownerStmt));
      await ownerClient.query("ROLLBACK");
    }

    // 3. Verify atomic audit_logs entries exist for saved runs and review transitions, and ZERO orphan logs exist for rolled-back attempts
    await ownerClient.query("BEGIN");
    await ownerClient.query(
      "SELECT set_config('app.current_org_id', $1, true)",
      [orgAId],
    );
    const auditRes = await ownerClient.query<{ action: string; cnt: string }>(
      `SELECT action, count(*)::text AS cnt
         FROM public.audit_logs
        WHERE organization_id = $1
          AND action IN ('RECONCILIATION_RUN_SAVED', 'DISCREPANCY_CASE_REVIEW_UPDATED')
        GROUP BY action`,
      [orgAId],
    );
    await ownerClient.query("COMMIT");

    const auditMap = new Map(auditRes.rows.map((r) => [r.action, Number(r.cnt)]));
    assert.equal(auditMap.get("RECONCILIATION_RUN_SAVED"), 5); // demo, big, ev1, conc, ev2
    assert.equal(auditMap.get("DISCREPANCY_CASE_REVIEW_UPDATED"), 6); // 1 on evCase + 5 on demoCase

    // 4. Verify zero temporary roles exist in pg_roles
    const rolesRes = await ownerClient.query<{ rolname: string }>(
      `SELECT rolname
         FROM pg_roles
        WHERE rolname ~* '(temp|tmp|test_role|qa_role|debug)'`,
    );
    assert.equal(
      rolesRes.rows.length,
      0,
      `Unexpected temporary roles found: ${JSON.stringify(rolesRes.rows)}`,
    );

    // 5. Verify ZERO modifications to settlement_batches, settlement_items, receipts, or receipt_allocations
    const globalFinancialAfter = await snapshotGlobalFinancialState();
    assert.deepEqual(globalFinancialAfter, globalFinancialBaseline);
  });
});
