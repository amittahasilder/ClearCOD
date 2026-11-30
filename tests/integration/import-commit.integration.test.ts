import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { TLSSocket } from "node:tls";
import { Client, Pool } from "pg";

import { ACTIVE_ORG_COOKIE_NAME } from "../../src/lib/rbac/permissions.ts";
import {
  resolveImportPreviewSigningKey,
  signImportPreviewToken,
} from "../../src/server/services/import-preview-token.ts";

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
  readonly filename?: string;
  readonly mimeType?: string;
  readonly content: Uint8Array | string;
  readonly courierId: string;
  readonly adapterId: string;
  readonly confirmationToken?: string;
  readonly idempotencyKey?: string;
  readonly extraFields?: Record<string, string>;
}): FormData {
  const fd = new FormData();
  const bytes =
    typeof options.content === "string"
      ? new TextEncoder().encode(options.content)
      : options.content;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: options.mimeType ?? "text/csv" });
  fd.append("file", blob, options.filename ?? "synthetic-commit.csv");
  fd.append("courierId", options.courierId);
  fd.append("adapterId", options.adapterId);
  if (options.confirmationToken !== undefined) {
    fd.append("confirmationToken", options.confirmationToken);
  }
  if (options.idempotencyKey !== undefined) {
    fd.append("idempotencyKey", options.idempotencyKey);
  }
  for (const [k, v] of Object.entries(options.extraFields ?? {})) {
    fd.append(k, v);
  }
  return fd;
}

describe("ClearCOD Step 08B.2 — Live Atomic CSV Import, Tamper-Proof Preview, Idempotency, Concurrency & History Suite", () => {
  const runId = `cmt-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;
  let appPool!: Pool;

  let orgAId = "";
  let orgBId = "";
  let courierAId = "";
  let courierAStaleId = "";
  let courierBId = "";

  let s1Id = "";
  let s2Id = "";
  let s3Id = "";
  let sStaleId = "";
  let sLegacyId = "";
  let sConcIdentId = "";
  let sConcOverlapId = "";
  let sConcDemoteId = "";
  let sRollbackId = "";

  let ownerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let adminA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeDemoteA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeDemoteMembershipId = "";
  let financeReplayDemoteA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeReplayDemoteMembershipId = "";
  let opsA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let viewerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let suspendedA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let unverifiedJar!: CookieJar;
  let ownerB!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;

  let committedImportRecordId = "";
  let committedAuditLogId = "";
  let committedIdempKey = "";
  let committedCsv = "";
  let committedToken = "";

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
    options: {
      jar?: CookieJar;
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
    } else {
      hdrs.origin = APP_BASE_URL;
    }

    const res = await fetch(`${APP_BASE_URL}${endpoint}`, {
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
    const password = `CmtPass!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();

    const signUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `Commit ${tag}`, email, password },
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
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const res = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [orgId, user.domainUserId, role, status],
      );
      await ownerClient.query("COMMIT");
      user.jar.set(ACTIVE_ORG_COOKIE_NAME, orgId);
      return res.rows[0]!.id;
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  async function snapshotFinancialState(orgId: string): Promise<Record<string, unknown>> {
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const orders = await ownerClient.query(
        `SELECT id, order_status, expected_cod_poisha::text, row_version FROM public.orders WHERE organization_id = $1 ORDER BY id`,
        [orgId],
      );
      const shipments = await ownerClient.query(
        `SELECT id, status, cod_collected_poisha::text, row_version FROM public.shipments WHERE organization_id = $1 ORDER BY id`,
        [orgId],
      );
      const batches = await ownerClient.query(
        `SELECT id, status, courier_reported_settlement_poisha::text FROM public.settlement_batches WHERE organization_id = $1 ORDER BY id`,
        [orgId],
      );
      const items = await ownerClient.query(
        `SELECT id, expected_cod_poisha::text FROM public.settlement_items WHERE organization_id = $1 ORDER BY id`,
        [orgId],
      );
      const receipts = await ownerClient.query(
        `SELECT id, amount_poisha::text FROM public.receipts WHERE organization_id = $1 ORDER BY id`,
        [orgId],
      );
      const allocs = await ownerClient.query(
        `SELECT id, allocated_poisha::text FROM public.receipt_allocations WHERE organization_id = $1 ORDER BY id`,
        [orgId],
      );
      await ownerClient.query("COMMIT");
      return {
        orders: orders.rows,
        shipments: shipments.rows,
        batches: batches.rows,
        items: items.rows,
        receipts: receipts.rows,
        allocs: allocs.rows,
      };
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
    appPool = new Pool({ connectionString: appUrl.toString(), max: 6 });

    await ownerClient.connect();
    await authClient.connect();
    assertTlsVerified(ownerClient, "ownerClient");
    assertTlsVerified(authClient, "authClient");

    const health = await fetch(`${APP_BASE_URL}/`, { redirect: "manual" });
    assert.equal(health.status, 200, `Local server must run at ${APP_BASE_URL}`);

    mkdirSync(path.dirname(CAPTURE_FILE), { recursive: true });
    writeFileSync(CAPTURE_FILE, "", "utf8");

    ownerA = await registerVerifyAndLogin("owner-a");
    adminA = await registerVerifyAndLogin("admin-a");
    financeA = await registerVerifyAndLogin("fin-a");
    financeDemoteA = await registerVerifyAndLogin("fin-dem-a");
    financeReplayDemoteA = await registerVerifyAndLogin("fin-rdem-a");
    opsA = await registerVerifyAndLogin("ops-a");
    viewerA = await registerVerifyAndLogin("view-a");
    suspendedA = await registerVerifyAndLogin("susp-a");
    ownerB = await registerVerifyAndLogin("owner-b");

    // Unverified user
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    unverifiedJar = new CookieJar();
    const unvSignUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar: unverifiedJar,
      body: {
        name: "Unverified Commit User",
        email: `unv.${runId}@synthetic.clearcod.invalid`,
        password: `UnvPass!${randomBytes(6).toString("hex")}9`,
      },
    });
    assert.equal(unvSignUp.res.status, 200);

    orgAId = await createOrganization(ownerA.jar, `Atomic Import Org A ${runId}`);
    orgBId = await createOrganization(ownerB.jar, `Synthetic Unapproved Org B ${runId}`);
    assert.notEqual(orgAId, orgBId);

    // Server-side dev allowlist approves ONLY orgAId!
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify({ allowedOrganizationIds: [orgAId] }, null, 2),
      "utf8",
    );

    await addMemberDirectly(orgAId, adminA, "ADMIN");
    await addMemberDirectly(orgAId, financeA, "FINANCE");
    financeDemoteMembershipId = await addMemberDirectly(orgAId, financeDemoteA, "FINANCE");
    financeReplayDemoteMembershipId = await addMemberDirectly(orgAId, financeReplayDemoteA, "FINANCE");
    await addMemberDirectly(orgAId, opsA, "OPERATIONS");
    await addMemberDirectly(orgAId, viewerA, "VIEWER");
    await addMemberDirectly(orgAId, suspendedA, "ADMIN", "SUSPENDED");

    // Couriers
    const cA = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        code: `CA_${runId.slice(-6)}`,
        displayName: `Commit Courier A ${runId}`,
        merchantAccountRef: "SYNTH-M01",
      },
    });
    assert.equal(cA.res.status, 201);
    courierAId = (cA.json!.data as { courier: { id: string } }).courier.id;

    const cAStale = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        code: `CS_${runId.slice(-6)}`,
        displayName: `Stale Courier Test ${runId}`,
        merchantAccountRef: "SYNTH-STALE",
      },
    });
    assert.equal(cAStale.res.status, 201);
    courierAStaleId = (cAStale.json!.data as { courier: { id: string } }).courier.id;

    const cB = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerB.jar,
      body: {
        code: `CB_${runId.slice(-6)}`,
        displayName: `Commit Courier B ${runId}`,
        merchantAccountRef: "SYNTH-M01",
      },
    });
    assert.equal(cB.res.status, 201);
    courierBId = (cB.json!.data as { courier: { id: string } }).courier.id;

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

    s1Id = await createOrderAndShipment(ownerA.jar, courierAId, "s1", "900719925474099905", "00012345");
    s2Id = await createOrderAndShipment(ownerA.jar, courierAId, "s2", "120000", "00012346");
    s3Id = await createOrderAndShipment(ownerA.jar, courierAId, "s3", "90000", "00012347");
    sStaleId = await createOrderAndShipment(ownerA.jar, courierAStaleId, "stale", "100000", "00020001");
    sLegacyId = await createOrderAndShipment(ownerA.jar, courierAId, "legacy", "80000", "00020002");
    sConcIdentId = await createOrderAndShipment(ownerA.jar, courierAId, "cident", "100000", "00022201");
    sConcOverlapId = await createOrderAndShipment(ownerA.jar, courierAId, "coverlap", "100000", "00022202");
    sConcDemoteId = await createOrderAndShipment(ownerA.jar, courierAId, "cdemote", "100000", "00022203");
    sRollbackId = await createOrderAndShipment(ownerA.jar, courierAId, "rollback", "100000", "00022204");
    await createOrderAndShipment(ownerA.jar, courierAId, "rdem", "100000", "00022205");

    // Seed legacy settlement_item on sLegacyId (no business_event_key -> must fail closed!)
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const bRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date,
           courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, 'LEGACY-BATCH-01', '2026-11-10', '2026-11-15', '2026-11-16', 74000, 'OPEN')
         RETURNING id`,
        [orgAId, courierAId],
      );
      await ownerClient.query(
        `INSERT INTO public.settlement_items (
           organization_id, settlement_batch_id, shipment_id,
           expected_cod_poisha, expected_delivery_charge_poisha, courier_reported_net_poisha
         ) VALUES ($1, $2, $3, 80000, 6000, 74000)`,
        [orgAId, bRes.rows[0]!.id, sLegacyId],
      );
      await ownerClient.query("COMMIT");
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }

    assert.ok(s1Id && s2Id && s3Id && sStaleId && sConcIdentId && sConcOverlapId && sConcDemoteId && sRollbackId);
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

  test("CMT-1: enforces 5-role RBAC, auth/unverified/suspended denials, CSRF, 405 methods, strict allowlist, upload bounds, and unapproved org rejection", async () => {
    const csv = [
      VALID_HEADER,
      "SYNTH-RBAC,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,OK",
    ].join("\n");

    const prevRes = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: csv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar },
    );
    assert.equal(prevRes.res.status, 200);
    const token = (prevRes.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;
    assert.ok(token);

    // Unauthenticated -> 401
    assert.equal(
      (
        await multipartPost(
          "/api/imports/commit",
          makeMultipart({
            content: csv,
            courierId: courierAId,
            adapterId: "SYNTHETIC_TEST_V1",
            confirmationToken: token,
            idempotencyKey: `unauth-${runId}`,
          }),
        )
      ).res.status,
      401,
    );
    assert.equal((await apiFetch("/api/imports")).res.status, 401);

    // Unverified -> 401/403
    const unvRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: token,
        idempotencyKey: `unver-${runId}`,
      }),
      { jar: unverifiedJar },
    );
    assert.ok(unvRes.res.status === 401 || unvRes.res.status === 403);

    // Suspended -> 403
    assert.equal(
      (
        await multipartPost(
          "/api/imports/commit",
          makeMultipart({
            content: csv,
            courierId: courierAId,
            adapterId: "SYNTHETIC_TEST_V1",
            confirmationToken: token,
            idempotencyKey: `susp-${runId}`,
          }),
          { jar: suspendedA.jar },
        )
      ).res.status,
      403,
    );

    // OPERATIONS & VIEWER denied commit AND history -> 403
    for (const jar of [opsA.jar, viewerA.jar]) {
      assert.equal(
        (
          await multipartPost(
            "/api/imports/commit",
            makeMultipart({
              content: csv,
              courierId: courierAId,
              adapterId: "SYNTHETIC_TEST_V1",
              confirmationToken: token,
              idempotencyKey: `deny-${runId}`,
            }),
            { jar },
          )
        ).res.status,
        403,
      );
      assert.equal((await apiFetch("/api/imports", { jar })).res.status, 403);
    }

    // OWNER, ADMIN, FINANCE allowed history read -> 200
    for (const jar of [ownerA.jar, adminA.jar, financeA.jar]) {
      const h = await apiFetch("/api/imports", { jar });
      assert.equal(h.res.status, 200);
      assert.equal(h.res.headers.get("cache-control"), "private, no-store");
    }

    // Cross-origin CSRF -> 403 INVALID_ORIGIN
    const csrf = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: token,
        idempotencyKey: `csrf-${runId}`,
      }),
      { jar: ownerA.jar, origin: "https://evil.example" },
    );
    assert.equal(csrf.res.status, 403);
    assert.equal((csrf.json!.error as { code: string }).code, "INVALID_ORIGIN");

    // Unsupported HTTP methods -> 405
    for (const m of ["GET", "PUT", "PATCH", "DELETE"]) {
      assert.equal((await apiFetch("/api/imports/commit", { method: m, jar: ownerA.jar })).res.status, 405);
    }
    assert.equal((await apiFetch("/api/imports", { method: "DELETE", jar: ownerA.jar })).res.status, 405);

    // Unexpected spoofed multipart field (normalizedRows) -> 400
    const spoofed = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: token,
        idempotencyKey: `spoof-${runId}`,
        extraFields: { normalizedRows: "[]" },
      }),
      { jar: ownerA.jar },
    );
    assert.equal(spoofed.res.status, 400);

    // Oversized > 5 MiB upload -> 413 PAYLOAD_TOO_LARGE
    const bigBytes = new Uint8Array(5 * 1024 * 1024 + 200 * 1024);
    bigBytes.fill(0x61);
    const bigRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: bigBytes,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: token,
        idempotencyKey: `big-${runId}`,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(bigRes.res.status, 413);

    // Unapproved Org B cannot commit even with valid signed token format -> 403
    const key = resolveImportPreviewSigningKey();
    const now = Math.floor(Date.now() / 1000);
    const orgBToken = signImportPreviewToken(
      {
        v: 1,
        sub: ownerB.domainUserId,
        org: orgBId,
        cid: courierBId,
        cv: 1,
        ca: true,
        cmr: "SYNTH-M01",
        aid: "SYNTHETIC_TEST_V1",
        av: "1.0.0",
        fsha: "a".repeat(64),
        pfp: "b".repeat(64),
        rc: 1,
        ss: "c".repeat(64),
        es: "d".repeat(64),
        iat: now,
        exp: now + 900,
      },
      key,
    );
    const orgBCommit = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierBId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: orgBToken,
        idempotencyKey: `orgb-${runId}`,
      }),
      { jar: ownerB.jar },
    );
    assert.equal(orgBCommit.res.status, 403);
    assert.equal(
      (orgBCommit.json!.error as { code: string }).code,
      "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT",
    );
  });

  test("CMT-2: rejects invalid, tampered, expired, cross-user, cross-org preview tokens and modified files after preview", async () => {
    const csv = [
      VALID_HEADER,
      "SYNTH-TOK,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,TokenCheck",
    ].join("\n");

    const prevRes = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: csv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar },
    );
    assert.equal(prevRes.res.status, 200);
    const preview = (prevRes.json!.data as { preview: { confirmationToken: string; fileSha256: string; previewFingerprint: string } }).preview;
    const validToken = preview.confirmationToken;
    assert.ok(validToken);

    // 1. Malformed token -> 400 INVALID_CONFIRMATION_TOKEN
    const badTok = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: "not-a-valid-token",
        idempotencyKey: `badtok-${runId}`,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(badTok.res.status, 400);
    assert.equal((badTok.json!.error as { code: string }).code, "INVALID_CONFIRMATION_TOKEN");

    // 2. Tampered signature -> 400 INVALID_CONFIRMATION_TOKEN
    const tamperedTok = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: `${validToken.slice(0, -2)}ZZ`,
        idempotencyKey: `tamptok-${runId}`,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(tamperedTok.res.status, 400);
    assert.equal((tamperedTok.json!.error as { code: string }).code, "INVALID_CONFIRMATION_TOKEN");

    // 3. Expired token -> 400 PREVIEW_TOKEN_EXPIRED
    const signingKey = resolveImportPreviewSigningKey();
    const expiredIat = Math.floor(Date.now() / 1000) - 2000;
    const expiredToken = signImportPreviewToken(
      {
        v: 1,
        sub: ownerA.domainUserId,
        org: orgAId,
        cid: courierAId,
        cv: 1,
        ca: true,
        cmr: "SYNTH-M01",
        aid: "SYNTHETIC_TEST_V1",
        av: "1.0.0",
        fsha: preview.fileSha256,
        pfp: preview.previewFingerprint,
        rc: 1,
        ss: "a".repeat(64),
        es: "b".repeat(64),
        iat: expiredIat,
        exp: expiredIat + 900,
      },
      signingKey,
    );
    const expRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: expiredToken,
        idempotencyKey: `exptok-${runId}`,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(expRes.res.status, 400);
    assert.equal((expRes.json!.error as { code: string }).code, "PREVIEW_TOKEN_EXPIRED");

    // 4. Reuse of ownerA's token by adminA (different user in same org) -> 403 PREVIEW_TOKEN_CONTEXT_MISMATCH
    const otherUserRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: validToken,
        idempotencyKey: `otherusr-${runId}`,
      }),
      { jar: adminA.jar },
    );
    assert.equal(otherUserRes.res.status, 403);
    assert.equal((otherUserRes.json!.error as { code: string }).code, "PREVIEW_TOKEN_CONTEXT_MISMATCH");

    // 5. Reuse of Org A's token by Org B -> 403 PREVIEW_TOKEN_CONTEXT_MISMATCH
    const otherOrgRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: csv,
        courierId: courierBId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: validToken,
        idempotencyKey: `otherorg-${runId}`,
      }),
      { jar: ownerB.jar },
    );
    assert.equal(otherOrgRes.res.status, 403);
    assert.equal((otherOrgRes.json!.error as { code: string }).code, "PREVIEW_TOKEN_CONTEXT_MISMATCH");

    // 6. Modified CSV file after preview -> 400 PREVIEW_FILE_MISMATCH
    const modifiedCsv = csv.replace("TokenCheck", "TamperedAfterPreview");
    const modRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: modifiedCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: validToken,
        idempotencyKey: `modfile-${runId}`,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(modRes.res.status, 400);
    assert.equal((modRes.json!.error as { code: string }).code, "PREVIEW_FILE_MISMATCH");
  });

  test("CMT-3: enforces all-or-nothing blocking, legacy settlement fail-closed, and stale shipment/courier detection", async () => {
    // 1. All-or-nothing: 1 matched + 1 unmatched row -> preview is ineligible & issues NO token
    const mixedCsv = [
      VALID_HEADER,
      "SYNTH-MIX,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,OK",
      "SYNTH-MIX,99999999,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,500.00,50.00,0.00,,,450.00,BDT,Unmatched",
    ].join("\n");
    const mixPrev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: mixedCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar },
    );
    assert.equal(mixPrev.res.status, 200);
    const mixDto = (mixPrev.json!.data as { preview: { commitEligible: boolean; confirmationToken: string | null } }).preview;
    assert.equal(mixDto.commitEligible, false);
    assert.equal(mixDto.confirmationToken, null);

    // 2. Legacy settlement_items (no business_event_key) -> fail closed!
    const legacyCsv = [
      VALID_HEADER,
      "SYNTH-LEG,00020002,SYNTH-M01,DELIVERED,2026-11-15,2026-11-16,,,800.00,60.00,0.00,,,740.00,BDT,Legacy",
    ].join("\n");
    const legPrev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: legacyCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar },
    );
    assert.equal(legPrev.res.status, 200);
    const legDto = (legPrev.json!.data as { preview: { commitEligible: boolean; confirmationToken: string | null } }).preview;
    assert.equal(legDto.commitEligible, false);
    assert.equal(legDto.confirmationToken, null);

    // 3. Stale shipment state after preview -> 409 STALE_PREVIEW
    const staleCsv = [
      VALID_HEADER,
      "SYNTH-STALE,00020001,SYNTH-STALE,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,Fresh",
    ].join("\n");
    const stalePrev1 = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: staleCsv, courierId: courierAStaleId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar },
    );
    assert.equal(stalePrev1.res.status, 200);
    const staleTok1 = (stalePrev1.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;
    assert.ok(staleTok1);

    // Mutate shipment sStaleId (bumps rowVersion 1 -> 2)
    const patchShip = await apiFetch(`/api/shipments/${sStaleId}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 1, note: "Mutated after preview" },
    });
    assert.equal(patchShip.res.status, 200);

    const staleCommit1 = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: staleCsv,
        courierId: courierAStaleId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: staleTok1,
        idempotencyKey: `stale-ship-${runId}`,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(staleCommit1.res.status, 409);
    assert.equal((staleCommit1.json!.error as { code: string }).code, "STALE_PREVIEW");

    // 4. Stale courier state after preview -> 409 STALE_PREVIEW
    const stalePrev2 = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: staleCsv, courierId: courierAStaleId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar },
    );
    assert.equal(stalePrev2.res.status, 200);
    const staleTok2 = (stalePrev2.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;
    assert.ok(staleTok2);

    const patchCour = await apiFetch(`/api/couriers/${courierAStaleId}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 1, displayName: `Renamed Stale Courier ${runId}` },
    });
    assert.equal(patchCour.res.status, 200);

    const staleCommit2 = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: staleCsv,
        courierId: courierAStaleId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: staleTok2,
        idempotencyKey: `stale-cour-${runId}`,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(staleCommit2.res.status, 409);
    assert.equal((staleCommit2.json!.error as { code: string }).code, "STALE_PREVIEW");
  });

  test("CMT-4: commits synthetic CSV atomically preserving >MAX_SAFE_INTEGER poisha, null vs zero, negative net, audit log, and zero mutations to existing financial tables", async () => {
    const beforeFinancial = await snapshotFinancialState(orgAId);

    committedCsv = [
      VALID_HEADER,
      // Row 2: >MAX_SAFE_INTEGER COD & net, other_fee & adjustment MISSING (null!)
      'SYNTH-CMT-1,00012345,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,2026-11-20,2026-11-27,9007199254740999.05,100.00,0.00,,,9007199254740899.05,BDT,"BigInt precision"',
      // Row 3: Explicit 0.00 other_fee vs null, signed -15.50 adjustment
      'SYNTH-CMT-1,00012346,SYNTH-M01,PARTIAL_DELIVERED,2026-11-25,2026-11-28,2026-11-20,2026-11-27,950.50,80.00,0.00,0.00,-15.50,855.00,BDT,"Explicit zero fee"',
      // Row 4: Negative net settlement (-60.00)
      'SYNTH-CMT-1,00012347,SYNTH-M01,RETURNED,2026-11-26,2026-11-28,2026-11-20,2026-11-27,0.00,0.00,60.00,,,-60.00,BDT,"Negative net"',
    ].join("\n");

    const prevRes = await multipartPost(
      "/api/imports/preview",
      makeMultipart({
        filename: "primary-commit.csv",
        content: committedCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(prevRes.res.status, 200);
    const prevDto = (prevRes.json!.data as { preview: { commitEligible: boolean; confirmationToken: string } }).preview;
    assert.equal(prevDto.commitEligible, true);
    committedToken = prevDto.confirmationToken;
    committedIdempKey = `primary-commit-${runId}`;

    const commitRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        filename: "primary-commit.csv",
        content: committedCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: committedToken,
        idempotencyKey: committedIdempKey,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(commitRes.res.status, 201, `Commit failed: ${JSON.stringify(commitRes.json)}`);
    const receipt = (commitRes.json!.data as {
      receipt: {
        importRecordId: string;
        auditLogId: string;
        rowCount: number;
        idempotentReplay: boolean;
      };
    }).receipt;
    assert.equal(receipt.rowCount, 3);
    assert.equal(receipt.idempotentReplay, false);
    committedImportRecordId = receipt.importRecordId;
    committedAuditLogId = receipt.auditLogId;

    // Verify stored rows via GET /api/imports/:id and GET /api/imports/:id/rows
    const detailRes = await apiFetch(`/api/imports/${committedImportRecordId}`, {
      jar: financeA.jar,
    });
    assert.equal(detailRes.res.status, 200);

    const rowsRes = await apiFetch(`/api/imports/${committedImportRecordId}/rows`, {
      jar: financeA.jar,
    });
    assert.equal(rowsRes.res.status, 200);
    const rows = (rowsRes.json!.data as {
      rows: Array<{
        sourceRowNumber: number;
        consignmentRef: string;
        courierReported: {
          grossCodPoisha: string | null;
          otherFeePoisha: string | null;
          adjustmentPoisha: string | null;
          netSettlementPoisha: string | null;
        };
        matchedShipmentId: string;
      }>;
    }).rows;
    assert.equal(rows.length, 3);

    // Row 2: > MAX_SAFE_INTEGER & null other_fee/adjustment preserved
    assert.equal(rows[0]!.consignmentRef, "00012345");
    assert.equal(rows[0]!.matchedShipmentId, s1Id);
    assert.equal(rows[0]!.courierReported.grossCodPoisha, "900719925474099905");
    assert.equal(rows[0]!.courierReported.netSettlementPoisha, "900719925474089905");
    assert.equal(rows[0]!.courierReported.otherFeePoisha, null);
    assert.equal(rows[0]!.courierReported.adjustmentPoisha, null);

    // Row 3: explicit zero other_fee ("0") vs null
    assert.equal(rows[1]!.consignmentRef, "00012346");
    assert.equal(rows[1]!.matchedShipmentId, s2Id);
    assert.equal(rows[1]!.courierReported.otherFeePoisha, "0");
    assert.equal(rows[1]!.courierReported.adjustmentPoisha, "-1550");

    // Row 4: negative reported net ("-6000")
    assert.equal(rows[2]!.consignmentRef, "00012347");
    assert.equal(rows[2]!.matchedShipmentId, s3Id);
    assert.equal(rows[2]!.courierReported.netSettlementPoisha, "-6000");

    // Verify atomic audit log in DB
    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    const auditRes = await ownerClient.query<{ action: string; entity_id: string }>(
      `SELECT action, entity_id FROM public.audit_logs WHERE organization_id = $1 AND id = $2`,
      [orgAId, committedAuditLogId],
    );
    await ownerClient.query("COMMIT");
    assert.equal(auditRes.rows.length, 1);
    assert.equal(auditRes.rows[0]!.action, "CSV_IMPORT_COMMITTED");
    assert.equal(auditRes.rows[0]!.entity_id, committedImportRecordId);

    // ZERO changes to orders, shipments, settlement_batches, settlement_items, receipts, receipt_allocations!
    const afterFinancial = await snapshotFinancialState(orgAId);
    assert.deepEqual(afterFinancial, beforeFinancial);
  });

  test("CMT-5: enforces exact-file SHA-256 duplicate prevention, cross-file business-event uniqueness (reordered/CRLF/renamed), and conflicting source data rejection", async () => {
    // 1. Exact same file with new idempotency key -> 409 DUPLICATE_FILE_SHA256
    const dupFileRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        filename: "primary-commit.csv",
        content: committedCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: committedToken,
        idempotencyKey: `dup-file-${runId}`,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(dupFileRes.res.status, 409);
    assert.equal((dupFileRes.json!.error as { code: string }).code, "DUPLICATE_FILE_SHA256");

    // 2. Reordered rows + CRLF + different filename (different file SHA-256, same business events!)
    const reorderedLines = committedCsv.split("\n");
    const reorderedCsv = [
      reorderedLines[0]!,
      reorderedLines[3]!,
      reorderedLines[2]!,
      reorderedLines[1]!,
    ].join("\r\n");
    const reorderedPrev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({
        filename: "renamed-reordered.csv",
        content: reorderedCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(reorderedPrev.res.status, 200);
    const reordDto = (reorderedPrev.json!.data as {
      preview: {
        commitEligible: boolean;
        confirmationToken: string | null;
        summary: { duplicateExistingEventCount: number };
      };
    }).preview;
    assert.equal(reordDto.commitEligible, false);
    assert.equal(reordDto.confirmationToken, null);
    assert.equal(reordDto.summary.duplicateExistingEventCount, 3);

    // 3. Conflicting financial values for previously imported business event -> CONFLICTING_SOURCE_DATA
    const conflictingCsv = [
      VALID_HEADER,
      'SYNTH-CMT-1,00012346,SYNTH-M01,PARTIAL_DELIVERED,2026-11-25,2026-11-28,2026-11-20,2026-11-27,950.50,120.00,0.00,0.00,-15.50,815.00,BDT,"Changed fee!"',
    ].join("\n");
    const confPrev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({
        filename: "conflicting.csv",
        content: conflictingCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
      { jar: ownerA.jar },
    );
    assert.equal(confPrev.res.status, 200);
    const confDto = (confPrev.json!.data as {
      preview: {
        commitEligible: boolean;
        confirmationToken: string | null;
        summary: { conflictingSourceDataCount: number };
      };
    }).preview;
    assert.equal(confDto.commitEligible, false);
    assert.equal(confDto.confirmationToken, null);
    assert.equal(confDto.summary.conflictingSourceDataCount, 1);
  });

  test("CMT-6: enforces durable idempotency replay (200), payload conflict (409), and requires live authorization on replay", async () => {
    // 1. Exact replay with same idempotencyKey + same file + same user -> 200 + Idempotency-Replayed: true
    const replayRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        filename: "primary-commit.csv",
        content: committedCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: committedToken,
        idempotencyKey: committedIdempKey,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(replayRes.res.status, 200);
    assert.equal(replayRes.res.headers.get("idempotency-replayed"), "true");
    const replayReceipt = (replayRes.json!.data as {
      receipt: { importRecordId: string; auditLogId: string; idempotentReplay: boolean };
    }).receipt;
    assert.equal(replayReceipt.importRecordId, committedImportRecordId);
    assert.equal(replayReceipt.auditLogId, committedAuditLogId);
    assert.equal(replayReceipt.idempotentReplay, true);

    // 2. Same idempotencyKey with DIFFERENT CSV payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const diffCsv = [
      VALID_HEADER,
      "SYNTH-DIFF,00022205,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,Different",
    ].join("\n");
    const diffPrev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: diffCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: ownerA.jar },
    );
    const diffTok = (diffPrev.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;
    const conflictRes = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: diffCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: diffTok,
        idempotencyKey: committedIdempKey,
      }),
      { jar: ownerA.jar },
    );
    assert.equal(conflictRes.res.status, 409);
    assert.equal((conflictRes.json!.error as { code: string }).code, "IDEMPOTENCY_KEY_CONFLICT");

    // 3. Replay MUST still require live authorization!
    // Have financeReplayDemoteA commit 00022205, then demote to OPERATIONS -> replay must return 403!
    const rdemPrev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: diffCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: financeReplayDemoteA.jar },
    );
    assert.equal(rdemPrev.res.status, 200);
    const rdemTok = (rdemPrev.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;
    const rdemKey = `rdem-key-${runId}`;

    const rdemCommit = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: diffCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: rdemTok,
        idempotencyKey: rdemKey,
      }),
      { jar: financeReplayDemoteA.jar },
    );
    assert.equal(rdemCommit.res.status, 201);

    // Demote financeReplayDemoteA -> OPERATIONS
    const demoteRes = await apiFetch(
      `/api/team/members/${financeReplayDemoteMembershipId}`,
      {
        method: "POST",
        jar: ownerA.jar,
        body: { action: "CHANGE_ROLE", newRole: "OPERATIONS" },
      },
    );
    assert.equal(demoteRes.res.status, 200);

    // Replay attempt after demotion MUST be denied (403)
    const deniedReplay = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: diffCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: rdemTok,
        idempotencyKey: rdemKey,
      }),
      { jar: financeReplayDemoteA.jar },
    );
    assert.equal(deniedReplay.res.status, 403);
  });

  test("CMT-7: serializes concurrent identical imports, concurrent overlapping files, and concurrent membership demotion", async () => {
    // 1. Concurrent identical imports (same idempotencyKey) -> 1 created (201) + 1 replay (200), 1 DB record
    const identCsv = [
      VALID_HEADER,
      "SYNTH-CONC-1,00022201,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,IdentRace",
    ].join("\n");
    const identPrev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: identCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: adminA.jar },
    );
    assert.equal(identPrev.res.status, 200);
    const identTok = (identPrev.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;
    const identKey = `conc-ident-${runId}`;

    const [r1, r2] = await Promise.all([
      multipartPost(
        "/api/imports/commit",
        makeMultipart({
          content: identCsv,
          courierId: courierAId,
          adapterId: "SYNTHETIC_TEST_V1",
          confirmationToken: identTok,
          idempotencyKey: identKey,
        }),
        { jar: adminA.jar },
      ),
      multipartPost(
        "/api/imports/commit",
        makeMultipart({
          content: identCsv,
          courierId: courierAId,
          adapterId: "SYNTHETIC_TEST_V1",
          confirmationToken: identTok,
          idempotencyKey: identKey,
        }),
        { jar: adminA.jar },
      ),
    ]);
    const statuses = [r1.res.status, r2.res.status].sort();
    assert.deepEqual(statuses, [200, 201], `Expected [200, 201], got ${JSON.stringify(statuses)}`);
    const id1 = (r1.json!.data as { receipt: { importRecordId: string } }).receipt.importRecordId;
    const id2 = (r2.json!.data as { receipt: { importRecordId: string } }).receipt.importRecordId;
    assert.equal(id1, id2);

    // 2. Concurrent overlapping files (different file SHA-256, different idempotency keys, SAME consignment 00022202!)
    const ovCsvA = [
      VALID_HEADER,
      "SYNTH-OV-1,00022202,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,OverlapFileA",
    ].join("\n");
    const ovCsvB = [
      VALID_HEADER,
      "SYNTH-OV-1,00022202,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,OverlapFileB",
    ].join("\n");
    const [ovPrevA, ovPrevB] = await Promise.all([
      multipartPost(
        "/api/imports/preview",
        makeMultipart({ filename: "ov-a.csv", content: ovCsvA, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
        { jar: ownerA.jar },
      ),
      multipartPost(
        "/api/imports/preview",
        makeMultipart({ filename: "ov-b.csv", content: ovCsvB, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
        { jar: financeA.jar },
      ),
    ]);
    const ovTokA = (ovPrevA.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;
    const ovTokB = (ovPrevB.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;

    const [ovResA, ovResB] = await Promise.all([
      multipartPost(
        "/api/imports/commit",
        makeMultipart({
          filename: "ov-a.csv",
          content: ovCsvA,
          courierId: courierAId,
          adapterId: "SYNTHETIC_TEST_V1",
          confirmationToken: ovTokA,
          idempotencyKey: `conc-ov-a-${runId}`,
        }),
        { jar: ownerA.jar },
      ),
      multipartPost(
        "/api/imports/commit",
        makeMultipart({
          filename: "ov-b.csv",
          content: ovCsvB,
          courierId: courierAId,
          adapterId: "SYNTHETIC_TEST_V1",
          confirmationToken: ovTokB,
          idempotencyKey: `conc-ov-b-${runId}`,
        }),
        { jar: financeA.jar },
      ),
    ]);
    const ovStatuses = [ovResA.res.status, ovResB.res.status].sort();
    assert.deepEqual(ovStatuses, [201, 409], `Expected [201, 409] on overlapping imports, got ${JSON.stringify(ovStatuses)}`);

    // Verify strictly 1 import_source_rows row exists for sConcOverlapId
    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    const ovCount = await ownerClient.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.import_source_rows WHERE organization_id = $1 AND matched_shipment_id = $2`,
      [orgAId, sConcOverlapId],
    );
    await ownerClient.query("COMMIT");
    assert.equal(Number(ovCount.rows[0]!.cnt), 1);

    // 3. Concurrent membership demotion vs commit
    const demCsv = [
      VALID_HEADER,
      "SYNTH-DEM-1,00022203,SYNTH-M01,DELIVERED,2026-11-24,2026-11-28,,,1000.00,60.00,0.00,,,940.00,BDT,DemoteRace",
    ].join("\n");
    const demPrev = await multipartPost(
      "/api/imports/preview",
      makeMultipart({ content: demCsv, courierId: courierAId, adapterId: "SYNTHETIC_TEST_V1" }),
      { jar: financeDemoteA.jar },
    );
    const demTok = (demPrev.json!.data as { preview: { confirmationToken: string } }).preview.confirmationToken;

    const [demCommitRes, demRoleRes] = await Promise.all([
      multipartPost(
        "/api/imports/commit",
        makeMultipart({
          content: demCsv,
          courierId: courierAId,
          adapterId: "SYNTHETIC_TEST_V1",
          confirmationToken: demTok,
          idempotencyKey: `conc-dem-${runId}`,
        }),
        { jar: financeDemoteA.jar },
      ),
      apiFetch(`/api/team/members/${financeDemoteMembershipId}`, {
        method: "POST",
        jar: ownerA.jar,
        body: { action: "CHANGE_ROLE", newRole: "OPERATIONS" },
      }),
    ]);
    assert.equal(demRoleRes.res.status, 200);
    assert.ok(
      demCommitRes.res.status === 201 || demCommitRes.res.status === 403,
      `Expected clean 201 or 403 during concurrent demotion, got ${demCommitRes.res.status}`,
    );

    // Subsequent commit after demotion MUST fail 403
    const postDem = await multipartPost(
      "/api/imports/commit",
      makeMultipart({
        content: demCsv,
        courierId: courierAId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken: demTok,
        idempotencyKey: `post-dem-${runId}`,
      }),
      { jar: financeDemoteA.jar },
    );
    assert.equal(postDem.res.status, 403);
  });

  test("CMT-8: verifies atomic rollback on failure, immutability triggers, direct SQL blocks, unauthorized gateway denials, definer role flags, and pooled RLS isolation", async () => {
    // 1. Intentional rollback after app_commit_csv_import leaves ZERO rows in import_records, import_source_rows, and audit_logs
    const appClient = await appPool.connect();
    try {
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const rbRows = [
        {
          matchedShipmentId: sRollbackId,
          expectedShipmentRowVersion: 1,
          expectedShipmentStatus: "DISPATCHED",
          sourceRowNumber: 2,
          statementRef: "SYNTH-RB-1",
          consignmentRef: "00022204",
          merchantAccountRef: "SYNTH-M01",
          reportedStatus: "DELIVERED",
          statusDate: "2026-11-24",
          settlementDate: "2026-11-28",
          periodStart: null,
          periodEnd: null,
          grossCodPoisha: "100000",
          deliveryFeePoisha: "6000",
          returnFeePoisha: "0",
          otherFeePoisha: null,
          adjustmentPoisha: null,
          netSettlementPoisha: "94000",
          businessEventKey: "f".repeat(64),
          normalizedPayloadHash: "e".repeat(64),
        },
      ];
      const rbRes = await appClient.query<{ import_record_id: string; audit_log_id: string }>(
        `SELECT import_record_id, audit_log_id FROM public.app_commit_csv_import(
           $1, $2, $3, 1, true, 'SYNTH-M01', 'SYNTHETIC_TEST_V1', '1.0.0',
           'rollback.csv', $4, 128, $5, $6, $7, 'req-rb', $8::jsonb
         )`,
        [
          ownerA.authUserId,
          orgAId,
          courierAId,
          "1".repeat(64),
          "2".repeat(64),
          `rb-key-${runId}`,
          "3".repeat(64),
          JSON.stringify(rbRows),
        ],
      );
      const rolledBackImportId = rbRes.rows[0]!.import_record_id;
      const rolledBackAuditId = rbRes.rows[0]!.audit_log_id;
      // Intentional failure -> ROLLBACK!
      await appClient.query("ROLLBACK");

      await ownerClient.query("BEGIN");
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const irCnt = await ownerClient.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.import_records WHERE id = $1`,
        [rolledBackImportId],
      );
      const isrCnt = await ownerClient.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.import_source_rows WHERE import_record_id = $1`,
        [rolledBackImportId],
      );
      const audCnt = await ownerClient.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.audit_logs WHERE id = $1`,
        [rolledBackAuditId],
      );
      await ownerClient.query("COMMIT");
      assert.equal(Number(irCnt.rows[0]!.cnt), 0);
      assert.equal(Number(isrCnt.rows[0]!.cnt), 0);
      assert.equal(Number(audCnt.rows[0]!.cnt), 0);

      // 2. Unauthorized gateway execution (OPERATIONS role or wrong tenant context) -> 42501
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () =>
          appClient.query(
            `SELECT * FROM public.app_commit_csv_import(
               $1, $2, $3, 1, true, 'SYNTH-M01', 'SYNTHETIC_TEST_V1', '1.0.0',
               'ops.csv', $4, 128, $5, $6, $7, 'req-ops', $8::jsonb
             )`,
            [
              opsA.authUserId,
              orgAId,
              courierAId,
              "4".repeat(64),
              "5".repeat(64),
              `ops-gw-${runId}`,
              "6".repeat(64),
              JSON.stringify(rbRows),
            ],
          ),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");

      // 3. Direct DML as clearcod_app on import_records and import_source_rows -> 42501
      await assert.rejects(
        () => appClient.query(`DELETE FROM public.import_source_rows WHERE false`),
        (err: { code?: string }) => err.code === "42501",
      );
      await assert.rejects(
        () => appClient.query(`UPDATE public.import_source_rows SET statement_ref = 'X' WHERE false`),
        (err: { code?: string }) => err.code === "42501",
      );

      // 4. Pooled unscoped tenant isolation on import_source_rows -> 0 rows
      const unscoped = await appClient.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.import_source_rows`,
      );
      assert.equal(Number(unscoped.rows[0]!.cnt), 0);
    } finally {
      appClient.release();
    }

    // 5. Immutability & delete protection triggers block even table owner!
    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    await assert.rejects(
      () =>
        ownerClient.query(
          `UPDATE public.import_source_rows SET statement_ref = 'TAMPERED' WHERE import_record_id = $1`,
          [committedImportRecordId],
        ),
      (err: { message?: string }) => /IMPORT_SOURCE_ROW_IMMUTABLE/.test(err.message ?? ""),
    );
    await ownerClient.query("ROLLBACK");

    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    await assert.rejects(
      () =>
        ownerClient.query(
          `DELETE FROM public.import_source_rows WHERE import_record_id = $1`,
          [committedImportRecordId],
        ),
      (err: { code?: string }) => err.code === "P0001",
    );
    await ownerClient.query("ROLLBACK");

    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    await assert.rejects(
      () =>
        ownerClient.query(
          `UPDATE public.import_records SET original_filename = 'TAMPERED.csv' WHERE id = $1`,
          [committedImportRecordId],
        ),
      (err: { message?: string }) => /IMPORT_RECORD_COMMITTED_IMMUTABLE/.test(err.message ?? ""),
    );
    await ownerClient.query("ROLLBACK");

    // 6. Verify clearcod_import_definer attributes & PUBLIC/clearcod_auth revocation
    const roleCheck = await ownerClient.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'clearcod_import_definer'`,
    );
    assert.equal(roleCheck.rows.length, 1);
    assert.equal(roleCheck.rows[0]!.rolcanlogin, false);
    assert.equal(roleCheck.rows[0]!.rolsuper, false);
    assert.equal(roleCheck.rows[0]!.rolbypassrls, false);

    const privCheck = await ownerClient.query<{
      public_exec: boolean;
      auth_exec: boolean;
      app_exec: boolean;
    }>(
      `SELECT has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
              has_function_privilege('clearcod_auth', p.oid, 'EXECUTE') AS auth_exec,
              has_function_privilege('clearcod_app', p.oid, 'EXECUTE') AS app_exec
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'app_commit_csv_import'`,
    );
    assert.equal(privCheck.rows[0]!.public_exec, false);
    assert.equal(privCheck.rows[0]!.auth_exec, false);
    assert.equal(privCheck.rows[0]!.app_exec, true);
  });

  test("CMT-9: enforces cross-tenant import history/row isolation and SSR RBAC gating on /dashboard/import/history pages", async () => {
    // Org B sees 0 of Org A's imports and gets 404 on direct Org A import ID & rows
    const orgBList = await apiFetch("/api/imports", { jar: ownerB.jar });
    assert.equal(orgBList.res.status, 200);
    assert.equal((orgBList.json!.data as { imports: unknown[] }).imports.length, 0);

    const orgBDetail = await apiFetch(`/api/imports/${committedImportRecordId}`, {
      jar: ownerB.jar,
    });
    assert.equal(orgBDetail.res.status, 404);

    const orgBRows = await apiFetch(`/api/imports/${committedImportRecordId}/rows`, {
      jar: ownerB.jar,
    });
    assert.equal(orgBRows.res.status, 404);

    // SSR /dashboard/import/history & /dashboard/import/history/:id for OWNER/ADMIN/FINANCE
    for (const jar of [ownerA.jar, adminA.jar, financeA.jar]) {
      const hPage = await fetch(`${APP_BASE_URL}/dashboard/import/history`, {
        headers: { cookie: jar.header() },
        redirect: "manual",
      });
      assert.equal(hPage.status, 200);
      const hHtml = await hPage.text();
      assert.match(hHtml, /Development test format only/i);
      assert.match(hHtml, /not independently verified settlements/i);
      assert.match(hHtml, /primary-commit\.csv/i);

      const dPage = await fetch(
        `${APP_BASE_URL}/dashboard/import/history/${committedImportRecordId}`,
        {
          headers: { cookie: jar.header() },
          redirect: "manual",
        },
      );
      assert.equal(dPage.status, 200);
      const dHtml = await dPage.text();
      assert.match(dHtml, /00012345/);
      assert.match(dHtml, /Development test format only/i);
    }

    // SSR /dashboard/import/history for OPERATIONS & VIEWER -> Access Restricted, zero records leaked
    for (const jar of [opsA.jar, viewerA.jar]) {
      const hPage = await fetch(`${APP_BASE_URL}/dashboard/import/history`, {
        headers: { cookie: jar.header() },
        redirect: "manual",
      });
      assert.equal(hPage.status, 200);
      const hHtml = await hPage.text();
      assert.match(hHtml, /Access Restricted/i);
      assert.doesNotMatch(hHtml, /primary-commit\.csv/i);
    }

    // Cross-tenant SSR detail page for Org B -> Import Record Not Found
    const crossPage = await fetch(
      `${APP_BASE_URL}/dashboard/import/history/${committedImportRecordId}`,
      {
        headers: { cookie: ownerB.jar.header() },
        redirect: "manual",
      },
    );
    assert.equal(crossPage.status, 200);
    const crossHtml = await crossPage.text();
    assert.match(crossHtml, /Import Record Not Found/i);
    assert.doesNotMatch(crossHtml, /00012345/);
  });
});
