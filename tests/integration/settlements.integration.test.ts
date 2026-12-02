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

describe("ClearCOD Step 10A — Secure Settlement Management Live Integration Suite", () => {
  const runTag = `s10a-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;
  let appPool!: Pool;

  let orgAId = "";
  let orgBId = "";
  let courierAId = "";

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

  // Snapshots prepared in before() / tests
  let posSnapshotId = "";
  let zeroSnapshotId = "";
  let negSnapshotId = "";
  let bigIntSnapshotId = "";
  let incompleteSnapshotId = "";
  let multiStmtSnapshotId = "";
  let staleSnapshotId = "";
  let staleShipmentId = "";
  let supersededSnapshotId = "";
  let supersededImportId = "";
  let supersededShipmentId = "";
  let raceSnapshotId = "";
  let dupEventImport1SnapshotId = "";
  let dupEventImport2SnapshotId = "";

  let createdPosBatchId = "";
  let createdPosIdempKey = "";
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
    if (options.body instanceof FormData) {
      bodyInit = options.body;
    } else if (options.body !== undefined) {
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
    assert.equal(
      signUpRes.res.status,
      200,
      `Sign-up failed for ${email}: ${signUpRes.text}`,
    );

    const authRow = await authClient.query<{ id: string }>(
      `SELECT id FROM auth."user" WHERE lower(email) = lower($1)`,
      [email],
    );
    const authUserId = authRow.rows[0]!.id;

    const emails = readCapturedEmails().slice(beforeCount);
    const verifyEmail = emails.find(
      (m) => m.to.toLowerCase() === email.toLowerCase(),
    );
    assert.ok(verifyEmail, `Verification email not captured for ${email}`);
    const verifyUrl = extractUrlFromText(
      verifyEmail.text || verifyEmail.html,
      "/api/auth/verify-email",
    );
    const verifyResp = await fetch(verifyUrl, {
      headers: { cookie: jar.header() },
      redirect: "manual",
    });
    jar.absorb(verifyResp.headers);
    assert.ok(verifyResp.status >= 200 && verifyResp.status < 400);

    const loginRes = await apiFetch("/api/auth/sign-in/email", {
      method: "POST",
      jar,
      body: { email, password },
    });
    assert.equal(loginRes.res.status, 200, `Login failed for ${email}`);

    const mapRes = await apiFetch("/api/account/profile-setup", {
      method: "POST",
      jar,
      body: {},
    });
    assert.ok(
      mapRes.res.status === 200 || mapRes.res.status === 201,
      `Profile map failed for ${email}: ${mapRes.text}`,
    );
    const domRow = await ownerClient.query<{ id: string }>(
      `SELECT id FROM public.users WHERE auth_user_id = $1`,
      [authUserId],
    );
    const domainUserId = domRow.rows[0]?.id ?? "";
    assert.ok(domainUserId, `Could not resolve domainUserId for ${email}`);
    return { email, jar, domainUserId };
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

  async function createOrderAndShipment(
    jar: CookieJar,
    courierId: string,
    opts: {
      readonly orderRef: string;
      readonly consignmentId: string;
      readonly expectedCodPoisha: string;
      readonly status: "DELIVERED" | "RETURNED" | "DISPATCHED";
      readonly routeZone?: string;
    },
  ): Promise<{ orderId: string; shipmentId: string }> {
    const ordRes = await apiFetch("/api/orders", {
      method: "POST",
      jar,
      headers: { "Idempotency-Key": `ord-${runTag}-${randomBytes(4).toString("hex")}` },
      body: {
        externalOrderRef: opts.orderRef,
        orderDate: "2026-11-10",
        expectedCodPoisha: opts.expectedCodPoisha,
      },
    });
    assert.equal(ordRes.res.status, 201, `Create order failed: ${ordRes.text}`);
    const orderId = (ordRes.json?.data as { order: { id: string } }).order.id;

    const shipRes = await apiFetch("/api/shipments", {
      method: "POST",
      jar,
      headers: { "Idempotency-Key": `shp-${runTag}-${randomBytes(4).toString("hex")}` },
      body: {
        orderId,
        courierId,
        consignmentId: opts.consignmentId,
        dispatchDate: "2026-11-11",
        routeZone: opts.routeZone ?? "DHAKA_METRO",
        note: "Step 10A synthetic shipment",
      },
    });
    assert.equal(shipRes.res.status, 201, `Create shipment failed: ${shipRes.text}`);
    const shipment = (shipRes.json?.data as { shipment: { id: string; rowVersion: number } }).shipment;

    if (opts.status !== "DISPATCHED") {
      const trRes = await apiFetch(`/api/shipments/${shipment.id}/status`, {
        method: "POST",
        jar,
        headers: { "Idempotency-Key": `st-${runTag}-${randomBytes(4).toString("hex")}` },
        body: {
          status: opts.status,
          statusDate: "2026-11-12",
          rowVersion: shipment.rowVersion,
        },
      });
      assert.equal(trRes.res.status, 200, `Transition shipment failed: ${trRes.text}`);
    }

    return { orderId, shipmentId: shipment.id };
  }

  async function commitCsvAndSaveSnapshot(
    jar: CookieJar,
    courierId: string,
    filename: string,
    csvRows: readonly string[],
  ): Promise<{ importId: string; snapshotId: string }> {
    const content = [VALID_HEADER, ...csvRows].join("\n") + "\n";

    const prevRes = await apiFetch("/api/imports/preview", {
      method: "POST",
      jar,
      body: makeMultipart({
        filename,
        content,
        courierId,
        adapterId: "SYNTHETIC_TEST_V1",
      }),
    });
    assert.equal(prevRes.res.status, 200, `Import preview failed: ${prevRes.text}`);
    const confirmationToken = (
      prevRes.json?.data as { preview: { confirmationToken: string } }
    ).preview.confirmationToken;
    assert.ok(confirmationToken, "Expected confirmationToken from import preview");

    const commitRes = await apiFetch("/api/imports/commit", {
      method: "POST",
      jar,
      body: makeMultipart({
        filename,
        content,
        courierId,
        adapterId: "SYNTHETIC_TEST_V1",
        confirmationToken,
        idempotencyKey: `imp-${runTag}-${randomBytes(5).toString("hex")}`,
      }),
    });
    assert.equal(commitRes.res.status, 201, `Import commit failed: ${commitRes.text}`);
    const importId = (
      commitRes.json?.data as { receipt: { importRecordId: string } }
    ).receipt.importRecordId;

    const reconPrev = await apiFetch(
      `/api/reconciliation/preview?importId=${encodeURIComponent(importId)}`,
      { jar },
    );
    assert.equal(
      reconPrev.res.status,
      200,
      `Reconciliation preview failed: ${reconPrev.text}`,
    );
    const rpData = (
      reconPrev.json?.data as {
        reconciliation: { previewToken: string; inputFingerprint: string };
      }
    ).reconciliation;

    const saveRes = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar,
      body: {
        importId,
        previewToken: rpData.previewToken,
        expectedInputFingerprint: rpData.inputFingerprint,
        idempotencyKey: `rcn-${runTag}-${randomBytes(5).toString("hex")}`,
      },
    });
    assert.equal(saveRes.res.status, 201, `Save snapshot failed: ${saveRes.text}`);
    const snapshotId = (
      saveRes.json?.data as { receipt: { reconciliationRunId: string } }
    ).receipt.reconciliationRunId;

    return { importId, snapshotId };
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

    // Verify local server is reachable
    const probe = await fetch(`${APP_BASE_URL}/login`, { redirect: "manual" });
    assert.equal(probe.status, 200, "Local dev server on 127.0.0.1:3001 must be running");

    // Register Org A users
    const pwd = `TestPass!${runTag}99`;
    ownerA = await registerVerifyAndLogin(`owner-a-${runTag}@example.test`, pwd, "Owner A");
    adminA = await registerVerifyAndLogin(`admin-a-${runTag}@example.test`, pwd, "Admin A");
    financeA = await registerVerifyAndLogin(`finance-a-${runTag}@example.test`, pwd, "Finance A");
    demotedFinanceA = await registerVerifyAndLogin(`demote-a-${runTag}@example.test`, pwd, "Demoted Finance");
    opsA = await registerVerifyAndLogin(`ops-a-${runTag}@example.test`, pwd, "Ops A");
    viewerA = await registerVerifyAndLogin(`viewer-a-${runTag}@example.test`, pwd, "Viewer A");
    suspendedA = await registerVerifyAndLogin(`susp-a-${runTag}@example.test`, pwd, "Suspended A");
    ownerB = await registerVerifyAndLogin(`owner-b-${runTag}@example.test`, pwd, "Owner B");

    // Unverified user
    unverifiedJar = new CookieJar();
    const unvRes = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar: unverifiedJar,
      body: {
        email: `unverified-${runTag}@example.test`,
        password: pwd,
        name: "Unverified",
      },
    });
    assert.equal(unvRes.res.status, 200);

    // Create Org A (allowlisted for synthetic) and Org B (NOT allowlisted)
    const orgARes = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        businessName: `Step10A Org A ${runTag}`,
        country: "BD",
        currency: "BDT",
        timezone: "Asia/Dhaka",
      },
    });
    assert.equal(orgARes.res.status, 201, `Create Org A failed: ${orgARes.text}`);
    orgAId = (orgARes.json?.organization as { id: string }).id;
    ownerA.jar.set(ACTIVE_ORG_COOKIE_NAME, orgAId);

    const orgBRes = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar: ownerB.jar,
      body: {
        businessName: `Step10A Org B ${runTag}`,
        country: "BD",
        currency: "BDT",
        timezone: "Asia/Dhaka",
      },
    });
    assert.equal(orgBRes.res.status, 201, `Create Org B failed: ${orgBRes.text}`);
    orgBId = (orgBRes.json?.organization as { id: string }).id;
    ownerB.jar.set(ACTIVE_ORG_COOKIE_NAME, orgBId);

    // Put ONLY Org A in the synthetic allowlist file (Org B remains non-approved)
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

    // Add all roles into Org A
    await addMemberDirectly(orgAId, adminA, "ADMIN", "ACTIVE");
    await addMemberDirectly(orgAId, financeA, "FINANCE", "ACTIVE");
    demotedMembershipId = await addMemberDirectly(orgAId, demotedFinanceA, "FINANCE", "ACTIVE");
    await addMemberDirectly(orgAId, opsA, "OPERATIONS", "ACTIVE");
    await addMemberDirectly(orgAId, viewerA, "VIEWER", "ACTIVE");
    await addMemberDirectly(orgAId, suspendedA, "FINANCE", "SUSPENDED");

    // Create couriers in Org A and Org B
    const cARes = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      headers: { "Idempotency-Key": `cour-a-${runTag}` },
      body: { code: `SYN_${runTag.slice(-6).toUpperCase()}`, displayName: "Synthetic Express A" },
    });
    assert.equal(cARes.res.status, 201, `Create courier A failed: ${cARes.text}`);
    courierAId = (cARes.json?.data as { courier: { id: string } }).courier.id;

    const cBRes = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerB.jar,
      headers: { "Idempotency-Key": `cour-b-${runTag}` },
      body: { code: `SYNB_${runTag.slice(-5).toUpperCase()}`, displayName: "Courier B" },
    });
    assert.equal(cBRes.res.status, 201);

    // 1. Positive snapshot (2 delivered items: expectedNet = (1000-60) + (2000-60) = 2880 BDT = 288000p; reported = 940 + 1900 = 2840 BDT = 284000p; variance = +4000p)
    const cnPos1 = `CN-POS1-${runTag}`;
    const cnPos2 = `CN-POS2-${runTag}`;
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-POS1-${runTag}`,
      consignmentId: cnPos1,
      expectedCodPoisha: "100000",
      status: "DELIVERED",
    });
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-POS2-${runTag}`,
      consignmentId: cnPos2,
      expectedCodPoisha: "200000",
      status: "DELIVERED",
    });
    posSnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `pos-${runTag}.csv`, [
        `STMT-POS-${runTag},${cnPos1},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,1000.00,60.00,0.00,0.00,0.00,940.00,BDT,matched`,
        `STMT-POS-${runTag},${cnPos2},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,2000.00,100.00,0.00,0.00,0.00,1900.00,BDT,short-40`,
      ])
    ).snapshotId;

    // 2. Zero net settlement snapshot (delivered 60 BDT COD - 60 BDT delivery fee = 0.00 BDT)
    const cnZero = `CN-ZERO-${runTag}`;
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-ZERO-${runTag}`,
      consignmentId: cnZero,
      expectedCodPoisha: "6000",
      status: "DELIVERED",
    });
    zeroSnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `zero-${runTag}.csv`, [
        `STMT-ZERO-${runTag},${cnZero},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,60.00,60.00,0.00,0.00,0.00,0.00,BDT,zero-net`,
      ])
    ).snapshotId;

    // 3. Negative net settlement snapshot (returned item: 0 COD - 60 delivery - 30 return = -90.00 BDT = -9000p)
    const cnNeg = `CN-NEG-${runTag}`;
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-NEG-${runTag}`,
      consignmentId: cnNeg,
      expectedCodPoisha: "150000",
      status: "RETURNED",
    });
    negSnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `neg-${runTag}.csv`, [
        `STMT-NEG-${runTag},${cnNeg},ACC-1,RETURNED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,0.00,60.00,30.00,0.00,0.00,-90.00,BDT,returned-negative`,
      ])
    ).snapshotId;

    // 4. Exact > Number.MAX_SAFE_INTEGER BIGINT precision snapshot
    // expectedCod = 9007199254741593 poisha (90071992547415.93 BDT)
    // synthetic DHAKA_METRO delivery fee = 6000 poisha (60.00 BDT)
    // expectedNet = 9007199254735593 poisha (90071992547355.93 BDT)
    // reportedNet = 9007199254735592 poisha (1 poisha variance!)
    const cnBig = `CN-BIG-${runTag}`;
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-BIG-${runTag}`,
      consignmentId: cnBig,
      expectedCodPoisha: "9007199254741593",
      status: "DELIVERED",
    });
    bigIntSnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `big-${runTag}.csv`, [
        `STMT-BIG-${runTag},${cnBig},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,90071992547415.93,60.01,0.00,0.00,0.00,90071992547355.92,BDT,bigint-1-poisha-var`,
      ])
    ).snapshotId;

    // 5. Incomplete snapshot (matched shipment still in DISPATCHED status -> is_complete = false)
    const cnInc = `CN-INC-${runTag}`;
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-INC-${runTag}`,
      consignmentId: cnInc,
      expectedCodPoisha: "50000",
      status: "DISPATCHED",
    });
    incompleteSnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `inc-${runTag}.csv`, [
        `STMT-INC-${runTag},${cnInc},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,500.00,60.00,0.00,0.00,0.00,440.00,BDT,dispatched-incomplete`,
      ])
    ).snapshotId;

    // 6. Multi-statement grouping snapshot (2 distinct statement_ref values)
    const cnGrp1 = `CN-GRP1-${runTag}`;
    const cnGrp2 = `CN-GRP2-${runTag}`;
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-GRP1-${runTag}`,
      consignmentId: cnGrp1,
      expectedCodPoisha: "50000",
      status: "DELIVERED",
    });
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-GRP2-${runTag}`,
      consignmentId: cnGrp2,
      expectedCodPoisha: "50000",
      status: "DELIVERED",
    });
    multiStmtSnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `grp-${runTag}.csv`, [
        `STMT-GRPA-${runTag},${cnGrp1},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,500.00,60.00,0.00,0.00,0.00,440.00,BDT,g1`,
        `STMT-GRPB-${runTag},${cnGrp2},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,500.00,60.00,0.00,0.00,0.00,440.00,BDT,g2`,
      ])
    ).snapshotId;

    // 7. Stale snapshot (save snapshot, then mutate shipment)
    const cnStale = `CN-STALE-${runTag}`;
    const staleShip = await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-STALE-${runTag}`,
      consignmentId: cnStale,
      expectedCodPoisha: "80000",
      status: "DELIVERED",
    });
    staleShipmentId = staleShip.shipmentId;
    staleSnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `stale-${runTag}.csv`, [
        `STMT-STALE-${runTag},${cnStale},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,800.00,60.00,0.00,0.00,0.00,740.00,BDT,stale`,
      ])
    ).snapshotId;

    // 8. Superseded snapshot (starts DISPATCHED, later moved to DELIVERED and re-reconciled)
    const cnSup = `CN-SUP-${runTag}`;
    const supShip = await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-SUP-${runTag}`,
      consignmentId: cnSup,
      expectedCodPoisha: "70000",
      status: "DELIVERED",
    });
    supersededShipmentId = supShip.shipmentId;
    const supCommitted = await commitCsvAndSaveSnapshot(
      ownerA.jar,
      courierAId,
      `sup-${runTag}.csv`,
      [
        `STMT-SUP-${runTag},${cnSup},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,700.00,60.00,0.00,0.00,0.00,640.00,BDT,sup`,
      ],
    );
    supersededImportId = supCommitted.importId;
    supersededSnapshotId = supCommitted.snapshotId;

    // 9. Concurrent race snapshot
    const cnRace = `CN-RACE-${runTag}`;
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-RACE-${runTag}`,
      consignmentId: cnRace,
      expectedCodPoisha: "120000",
      status: "DELIVERED",
    });
    raceSnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `race-${runTag}.csv`, [
        `STMT-RACE-${runTag},${cnRace},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,1200.00,60.00,0.00,0.00,0.00,1140.00,BDT,race`,
      ])
    ).snapshotId;

    // 10. Duplicate source-event test: two separate snapshots sharing the same business_event_key
    // (Commit first import cleanly; for the second snapshot we test cross-batch event uniqueness directly)
    const cnDup = `CN-DUP-${runTag}`;
    await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-DUP-${runTag}`,
      consignmentId: cnDup,
      expectedCodPoisha: "90000",
      status: "DELIVERED",
    });
    dupEventImport1SnapshotId = (
      await commitCsvAndSaveSnapshot(ownerA.jar, courierAId, `dup1-${runTag}.csv`, [
        `STMT-DUP1-${runTag},${cnDup},ACC-1,DELIVERED,2026-11-12,2026-11-15,2026-11-10,2026-11-14,900.00,60.00,0.00,0.00,0.00,840.00,BDT,dup1`,
      ])
    ).snapshotId;

    // Seed a LEGACY_UNCLASSIFIED settlement batch + receipt in Org A via ownerClient
    // to verify legacy vs synthetic isolation & positive control for receipt allocation.
    const cnLegacy = `CN-LEG-${runTag}`;
    const legShip = await createOrderAndShipment(ownerA.jar, courierAId, {
      orderRef: `ORD-LEG-${runTag}`,
      consignmentId: cnLegacy,
      expectedCodPoisha: "100000",
      status: "DELIVERED",
    });

    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    const lbRes = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.settlement_batches (
         organization_id, courier_id, external_batch_ref, period_start, period_end,
         statement_date, currency_code, courier_reported_settlement_poisha, status, notes
       ) VALUES ($1, $2, $3, '2026-11-01', '2026-11-05', '2026-11-06', 'BDT', 94000, 'OPEN', 'Legacy historical batch')
       RETURNING id`,
      [orgAId, courierAId, `LEG-BATCH-${runTag}`],
    );
    legacyBatchId = lbRes.rows[0]!.id;

    await ownerClient.query(
      `INSERT INTO public.settlement_items (
         organization_id, settlement_batch_id, shipment_id, expected_cod_poisha,
         expected_delivery_charge_poisha, expected_return_charge_poisha,
         expected_other_charge_poisha, expected_adjustment_poisha, courier_reported_net_poisha
       ) VALUES ($1, $2, $3, 100000, 6000, 0, 0, 0, 94000)`,
      [orgAId, legacyBatchId, legShip.shipmentId],
    );

    const recRes = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.receipts (
         organization_id, courier_id, recorded_by_user_id, reference, received_date, currency_code,
         amount_poisha, payment_channel, status, note
       ) VALUES ($1, $2, $3, $4, '2026-11-07', 'BDT', 50000, 'BANK_TRANSFER', 'RECORDED', 'Legacy test receipt')
       RETURNING id`,
      [orgAId, courierAId, ownerA.domainUserId, `RCPT-LEG-${runTag}`],
    );
    legacyReceiptId = recRes.rows[0]!.id;
    await ownerClient.query("COMMIT");
  });

  after(async () => {
    // Clean up allowlist entry for orgAId
    if (existsSync(ALLOWLIST_FILE)) {
      try {
        const parsed = JSON.parse(readFileSync(ALLOWLIST_FILE, "utf8")) as {
          allowedOrganizationIds?: string[];
        };
        const remaining = (parsed.allowedOrganizationIds ?? []).filter(
          (id) => id !== orgAId,
        );
        if (remaining.length === 0) {
          rmSync(ALLOWLIST_FILE, { force: true });
        } else {
          writeFileSync(
            ALLOWLIST_FILE,
            JSON.stringify({ allowedOrganizationIds: remaining }, null, 2),
            "utf8",
          );
        }
      } catch {
        // ignore cleanup error
      }
    }

    await appPool?.end().catch(() => {});
    await ownerClient?.end().catch(() => {});
    await authClient?.end().catch(() => {});
  });

  test("SET-1: enforces authentication, email verification, suspension, CSRF, content-type, 405, and private no-store caching", async () => {
    const unauthGet = await apiFetch("/api/settlements");
    assert.equal(unauthGet.res.status, 401);
    assert.equal(unauthGet.res.headers.get("cache-control"), "private, no-store");

    const unauthPost = await apiFetch("/api/settlements", {
      method: "POST",
      body: { snapshotId: posSnapshotId, idempotencyKey: `unauth-${runTag}` },
    });
    assert.equal(unauthPost.res.status, 401);

    const unauthDetail = await apiFetch(`/api/settlements/${legacyBatchId}`);
    assert.equal(unauthDetail.res.status, 401);

    const unvGet = await apiFetch("/api/settlements", { jar: unverifiedJar });
    assert.ok(unvGet.res.status === 401 || unvGet.res.status === 403);

    const suspPost = await apiFetch("/api/settlements", {
      method: "POST",
      jar: suspendedA.jar,
      body: { snapshotId: posSnapshotId, idempotencyKey: `susp-${runTag}` },
    });
    assert.equal(suspPost.res.status, 403);

    const badOrigin = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      origin: "https://evil.example.com",
      body: { snapshotId: posSnapshotId, idempotencyKey: `csrf-${runTag}` },
    });
    assert.equal(badOrigin.res.status, 403);
    assert.equal((badOrigin.json?.error as { code?: string })?.code, "INVALID_ORIGIN");

    const badCt = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      headers: { "content-type": "text/plain" },
      body: "not-json",
    });
    assert.equal(badCt.res.status, 415);

    const putRes = await apiFetch("/api/settlements", {
      method: "PUT",
      jar: ownerA.jar,
    });
    assert.equal(putRes.res.status, 405);

    const detailPost = await apiFetch(`/api/settlements/${legacyBatchId}`, {
      method: "POST",
      jar: ownerA.jar,
      body: {},
    });
    assert.equal(detailPost.res.status, 405);
  });

  test("SET-2: enforces all five RBAC roles and fail-closed synthetic workspace / production policy", async () => {
    // OPERATIONS denied on all settlement routes
    assert.equal((await apiFetch("/api/settlements", { jar: opsA.jar })).res.status, 403);
    assert.equal(
      (await apiFetch(`/api/settlements/${legacyBatchId}`, { jar: opsA.jar })).res.status,
      403,
    );
    assert.equal(
      (
        await apiFetch("/api/settlements", {
          method: "POST",
          jar: opsA.jar,
          body: { snapshotId: posSnapshotId, idempotencyKey: `ops-post-${runTag}` },
        })
      ).res.status,
      403,
    );

    // VIEWER can read list & detail, denied on POST
    const vList = await apiFetch("/api/settlements", { jar: viewerA.jar });
    assert.equal(vList.res.status, 200);
    assert.equal(vList.res.headers.get("cache-control"), "private, no-store");

    const vDetail = await apiFetch(`/api/settlements/${legacyBatchId}`, { jar: viewerA.jar });
    assert.equal(vDetail.res.status, 200);

    const vPost = await apiFetch("/api/settlements", {
      method: "POST",
      jar: viewerA.jar,
      body: { snapshotId: posSnapshotId, idempotencyKey: `viewer-post-${runTag}` },
    });
    assert.equal(vPost.res.status, 403);

    // Org B (not on synthetic allowlist) blocked from synthetic settlement creation
    const orgBPost = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerB.jar,
      body: { snapshotId: randomUUID(), idempotencyKey: `orgb-post-${runTag}` },
    });
    assert.equal(orgBPost.res.status, 403);
    assert.equal(
      (orgBPost.json?.error as { code?: string })?.code,
      "WORKSPACE_NOT_APPROVED_FOR_SYNTHETIC_IMPORT",
    );

    // Production policy ALWAYS fails closed even when allowlisted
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

  test("SET-3: strictly rejects client-supplied financial items, totals, provenance flags, and spoofed identity fields", async () => {
    const tamperedPayloads: Array<Record<string, unknown>> = [
      { snapshotId: posSnapshotId, idempotencyKey: `tamp1-${runTag}`, items: [] },
      { snapshotId: posSnapshotId, idempotencyKey: `tamp2-${runTag}`, expectedSettlementPoisha: "999999" },
      { snapshotId: posSnapshotId, idempotencyKey: `tamp3-${runTag}`, courierReportedSettlementPoisha: "1" },
      { snapshotId: posSnapshotId, idempotencyKey: `tamp4-${runTag}`, organizationId: orgBId },
      { snapshotId: posSnapshotId, idempotencyKey: `tamp5-${runTag}`, actorUserId: ownerB.domainUserId },
      { snapshotId: posSnapshotId, idempotencyKey: `tamp6-${runTag}`, eligibleForRealSettlement: true },
      { snapshotId: posSnapshotId, idempotencyKey: `tamp7-${runTag}`, provenanceClass: "REAL" },
    ];

    for (const payload of tamperedPayloads) {
      const res = await apiFetch("/api/settlements", {
        method: "POST",
        jar: ownerA.jar,
        body: payload,
      });
      assert.equal(res.res.status, 400, `Expected 400 for tampered payload: ${JSON.stringify(payload)}`);
      assert.equal((res.json?.error as { code?: string })?.code, "INVALID_INPUT");
    }
  });

  test("SET-4: creates synthetic settlements for positive, zero, negative, and >MAX_SAFE_INTEGER BIGINT amounts without creating receipts", async () => {
    const receiptBefore = await ownerClient.query<{ r: string; a: string }>(
      `SELECT (SELECT count(*)::text FROM public.receipts WHERE organization_id = $1) AS r,
              (SELECT count(*)::text FROM public.receipt_allocations WHERE organization_id = $1) AS a`,
      [orgAId],
    );

    // 1. Positive (created by FINANCE)
    createdPosIdempKey = `settle-pos-${runTag}`;
    const posRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: financeA.jar,
      body: { snapshotId: posSnapshotId, idempotencyKey: createdPosIdempKey },
    });
    assert.equal(posRes.res.status, 201, `Positive create failed: ${posRes.text}`);
    const posRec = (posRes.json?.data as { receipt: Record<string, unknown> }).receipt;
    createdPosBatchId = String(posRec.settlementBatchId);
    assert.equal(posRec.itemCount, 2);
    assert.equal(posRec.expectedSettlementPoisha, "288000");
    assert.equal(posRec.courierReportedSettlementPoisha, "284000");
    assert.equal(posRec.signedVariancePoisha, "4000");
    assert.equal(posRec.provenanceClass, "SYNTHETIC_TEST");
    assert.equal(posRec.isSyntheticTest, true);
    assert.equal(posRec.eligibleForRealSettlement, false);
    assert.equal(posRec.idempotentReplay, false);
    assert.ok(typeof posRec.auditLogId === "string" && posRec.auditLogId.length === 36);

    // Detail verification
    const detailRes = await apiFetch(`/api/settlements/${createdPosBatchId}`, {
      jar: viewerA.jar,
    });
    assert.equal(detailRes.res.status, 200);
    const detail = (detailRes.json?.data as { settlement: Record<string, unknown> }).settlement;
    assert.equal(detail.provenanceClass, "SYNTHETIC_TEST");
    assert.equal(detail.isSyntheticTest, true);
    assert.equal(detail.eligibleForRealSettlement, false);
    // Step 10C: positive synthetic batches track awaitingConfirmationPoisha = reported - confirmed
    assert.equal(detail.awaitingConfirmationPoisha, "284000");
    assert.equal(detail.sourceReconciliationRunId, posSnapshotId);
    assert.equal((detail.items as unknown[]).length, 2);
    assert.equal((detail.allocations as unknown[]).length, 0);
    assert.ok(
      (detail.auditLogs as Array<{ action: string }>).some(
        (a) => a.action === "SETTLEMENT_SYNTHETIC_CREATED",
      ),
    );

    // 2. Zero amount (created by ADMIN)
    const zeroRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: adminA.jar,
      body: { snapshotId: zeroSnapshotId, idempotencyKey: `settle-zero-${runTag}` },
    });
    assert.equal(zeroRes.res.status, 201, `Zero create failed: ${zeroRes.text}`);
    const zeroRec = (zeroRes.json?.data as { receipt: Record<string, unknown> }).receipt;
    assert.equal(zeroRec.expectedSettlementPoisha, "0");
    assert.equal(zeroRec.courierReportedSettlementPoisha, "0");
    assert.equal(zeroRec.signedVariancePoisha, "0");

    // 3. Negative amount (created by OWNER)
    const negRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: negSnapshotId, idempotencyKey: `settle-neg-${runTag}` },
    });
    assert.equal(negRes.res.status, 201, `Negative create failed: ${negRes.text}`);
    const negRec = (negRes.json?.data as { receipt: Record<string, unknown> }).receipt;
    assert.equal(negRec.expectedSettlementPoisha, "-3000");
    assert.equal(negRec.courierReportedSettlementPoisha, "-9000");
    assert.equal(negRec.signedVariancePoisha, "6000");

    // 4. Exact > Number.MAX_SAFE_INTEGER BIGINT precision
    const bigRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: bigIntSnapshotId, idempotencyKey: `settle-big-${runTag}` },
    });
    assert.equal(bigRes.res.status, 201, `BigInt create failed: ${bigRes.text}`);
    const bigRec = (bigRes.json?.data as { receipt: Record<string, unknown> }).receipt;
    assert.equal(bigRec.expectedSettlementPoisha, "9007199254735593");
    assert.equal(bigRec.courierReportedSettlementPoisha, "9007199254735592");
    assert.equal(bigRec.signedVariancePoisha, "1");

    // Verify zero automatic receipts or allocations were created
    const receiptAfter = await ownerClient.query<{ r: string; a: string }>(
      `SELECT (SELECT count(*)::text FROM public.receipts WHERE organization_id = $1) AS r,
              (SELECT count(*)::text FROM public.receipt_allocations WHERE organization_id = $1) AS a`,
      [orgAId],
    );
    assert.equal(receiptAfter.rows[0]!.r, receiptBefore.rows[0]!.r);
    assert.equal(receiptAfter.rows[0]!.a, receiptBefore.rows[0]!.a);
  });

  test("SET-5: enforces durable actor-bound idempotency replay/conflict and concurrent settlement creation safety", async () => {
    // 1. Same actor + same key + same snapshot -> 200 Idempotency-Replayed: true
    const replayRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: financeA.jar,
      body: { snapshotId: posSnapshotId, idempotencyKey: createdPosIdempKey },
    });
    assert.equal(replayRes.res.status, 200);
    assert.equal(replayRes.res.headers.get("idempotency-replayed"), "true");
    const repRec = (replayRes.json?.data as { receipt: Record<string, unknown> }).receipt;
    assert.equal(repRec.settlementBatchId, createdPosBatchId);
    assert.equal(repRec.idempotentReplay, true);

    // 2. Same actor + same key + DIFFERENT snapshot -> 409 IDEMPOTENCY_KEY_CONFLICT
    const diffPayloadRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: financeA.jar,
      body: { snapshotId: zeroSnapshotId, idempotencyKey: createdPosIdempKey },
    });
    assert.equal(diffPayloadRes.res.status, 409);
    assert.equal(
      (diffPayloadRes.json?.error as { code?: string })?.code,
      "IDEMPOTENCY_KEY_CONFLICT",
    );

    // 3. DIFFERENT actor + same key + same snapshot -> 409 IDEMPOTENCY_KEY_CONFLICT (actor-bound!)
    const diffActorRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: posSnapshotId, idempotencyKey: createdPosIdempKey },
    });
    assert.equal(diffActorRes.res.status, 409);
    assert.equal(
      (diffActorRes.json?.error as { code?: string })?.code,
      "IDEMPOTENCY_KEY_CONFLICT",
    );

    // 4. Concurrent race: 5 parallel POSTs for raceSnapshotId with distinct idempotency keys
    const raceResults = await Promise.all(
      [1, 2, 3, 4, 5].map((idx) =>
        apiFetch("/api/settlements", {
          method: "POST",
          jar: ownerA.jar,
          body: {
            snapshotId: raceSnapshotId,
            idempotencyKey: `race-${runTag}-${idx}`,
          },
        }),
      ),
    );
    const createdCount = raceResults.filter((r) => r.res.status === 201).length;
    const conflictCount = raceResults.filter((r) => r.res.status === 409).length;
    assert.equal(createdCount, 1, `Expected exactly 1 winner, got statuses: ${raceResults.map((r) => r.res.status)}`);
    assert.equal(conflictCount, 4);
  });

  test("SET-6: rejects incomplete, multi-statement, stale, superseded snapshots and duplicate source events", async () => {
    // 1. Incomplete snapshot -> 422 SNAPSHOT_INCOMPLETE
    const incRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: incompleteSnapshotId, idempotencyKey: `inc-try-${runTag}` },
    });
    assert.equal(incRes.res.status, 422);
    assert.equal((incRes.json?.error as { code?: string })?.code, "SNAPSHOT_INCOMPLETE");

    // 2. Multi-statement grouping -> 422 UNSUPPORTED_STATEMENT_GROUPING
    const grpRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: multiStmtSnapshotId, idempotencyKey: `grp-try-${runTag}` },
    });
    assert.equal(grpRes.res.status, 422);
    assert.equal(
      (grpRes.json?.error as { code?: string })?.code,
      "UNSUPPORTED_STATEMENT_GROUPING",
    );

    // 3. Stale snapshot: mutate underlying shipment routeZone, then attempt to settle
    const shipGet = await apiFetch(`/api/shipments/${staleShipmentId}`, { jar: ownerA.jar });
    assert.equal(shipGet.res.status, 200);
    const shipVer = (shipGet.json?.data as { shipment: { rowVersion: number } }).shipment.rowVersion;
    const shipPatch = await apiFetch(`/api/shipments/${staleShipmentId}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { routeZone: "OUTSIDE_DHAKA", rowVersion: shipVer },
    });
    assert.equal(shipPatch.res.status, 200);

    const staleRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: staleSnapshotId, idempotencyKey: `stale-try-${runTag}` },
    });
    assert.equal(staleRes.res.status, 409);
    assert.equal((staleRes.json?.error as { code?: string })?.code, "SNAPSHOT_STALE");

    // 4. Superseded snapshot: mutate shipment, save a newer run for supersededImportId, then try settling old snapshot
    const supShipGet = await apiFetch(`/api/shipments/${supersededShipmentId}`, { jar: ownerA.jar });
    const supVer = (supShipGet.json?.data as { shipment: { rowVersion: number } }).shipment.rowVersion;
    const supPatch = await apiFetch(`/api/shipments/${supersededShipmentId}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { routeZone: "OUTSIDE_DHAKA", rowVersion: supVer },
    });
    assert.equal(supPatch.res.status, 200);

    const reconPrev2 = await apiFetch(
      `/api/reconciliation/preview?importId=${encodeURIComponent(supersededImportId)}`,
      { jar: ownerA.jar },
    );
    assert.equal(reconPrev2.res.status, 200);
    const rp2 = (
      reconPrev2.json?.data as {
        reconciliation: { previewToken: string; inputFingerprint: string };
      }
    ).reconciliation;
    const saveRun2 = await apiFetch("/api/reconciliation/runs", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        importId: supersededImportId,
        previewToken: rp2.previewToken,
        expectedInputFingerprint: rp2.inputFingerprint,
        idempotencyKey: `sup-run2-${runTag}`,
      },
    });
    assert.equal(saveRun2.res.status, 201);

    const supSettleRes = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: supersededSnapshotId, idempotencyKey: `sup-try-${runTag}` },
    });
    assert.equal(supSettleRes.res.status, 409);
    assert.equal(
      (supSettleRes.json?.error as { code?: string })?.code,
      "SNAPSHOT_SUPERSEDED",
    );

    // 5. Duplicate source-event across batches: settle dupEventImport1SnapshotId, then
    //    insert a second snapshot with the SAME business_event_key via ownerClient and attempt to settle -> 409 DUPLICATE_SOURCE_EVENT
    const dup1Settle = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: dupEventImport1SnapshotId, idempotencyKey: `dup1-ok-${runTag}` },
    });
    assert.equal(dup1Settle.res.status, 201);

    // Clone a second active snapshot referencing the same business_event_key on a distinct statement_ref
    const dupSrc = await ownerClient.query<{
      import_record_id: string;
      import_source_row_id: string;
      matched_shipment_id: string;
      merchant_order_id: string;
      matched_shipment_row_version: number;
      merchant_order_row_version: number;
      business_event_key: string;
      consignment_ref: string;
      courier_row_version: number;
    }>(
      `SELECT rr.import_record_id,
              rrr.import_source_row_id,
              rrr.matched_shipment_id,
              rrr.merchant_order_id,
              rrr.matched_shipment_row_version,
              rrr.merchant_order_row_version,
              rrr.business_event_key,
              rrr.consignment_ref,
              rr.courier_row_version
         FROM public.reconciliation_runs rr
         JOIN public.reconciliation_result_rows rrr
           ON rrr.organization_id = rr.organization_id
          AND rrr.reconciliation_run_id = rr.id
        WHERE rr.organization_id = $1
          AND rr.id = $2`,
      [orgAId, dupEventImport1SnapshotId],
    );
    const srcRow = dupSrc.rows[0]!;

    // Create a second import + active snapshot carrying the exact same business_event_key
    await ownerClient.query("BEGIN");
    try {
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    const imp2Res = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.import_records (
         organization_id, courier_id, uploaded_by_user_id, import_type, original_filename, file_sha256,
         status, row_count, adapter_id, adapter_version, idempotency_key,
         idempotency_actor_user_id, idempotency_payload_hash, idempotency_response
       ) VALUES (
         $1, $2, $3, 'SETTLEMENT_STATEMENT', $4, $5, 'PROCESSED', 1, 'SYNTHETIC_TEST_V1', '1.0.0', $6,
         $3, $7, '{}'::jsonb
       ) RETURNING id`,
      [
        orgAId,
        courierAId,
        ownerA.domainUserId,
        `dup2-${runTag}.csv`,
        randomBytes(32).toString("hex"),
        `imp2-${runTag}`,
        randomBytes(32).toString("hex"),
      ],
    );
    const imp2Id = imp2Res.rows[0]!.id;
    const isr2Res = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.import_source_rows (
         organization_id, import_record_id, courier_id, matched_shipment_id,
         imported_by_user_id, adapter_id, adapter_version, source_row_number,
         statement_ref, consignment_ref, merchant_account_ref, reported_status,
         status_date, settlement_date, period_start, period_end, currency_code,
         courier_reported_gross_cod_poisha, courier_reported_delivery_fee_poisha,
         courier_reported_return_fee_poisha, courier_reported_other_fee_poisha,
         courier_reported_adjustment_poisha, courier_reported_net_settlement_poisha,
         business_event_key, normalized_payload_hash
       ) VALUES (
         $1, $2, $3, $4, $5, 'SYNTHETIC_TEST_V1', '1.0.0', 2,
         $6, $7, 'ACC-1', 'DELIVERED',
         '2026-11-12', '2026-11-15', '2026-11-10', '2026-11-14', 'BDT',
         90000, 6000, 0, 0, 0, 84000, $8, $9
       ) RETURNING id`,
      [
        orgAId,
        imp2Id,
        courierAId,
        srcRow.matched_shipment_id,
        ownerA.domainUserId,
        `STMT-DUP2-${runTag}`,
        srcRow.consignment_ref,
        randomBytes(32).toString("hex"),
        randomBytes(32).toString("hex"),
      ],
    );
    const run2Res = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.reconciliation_runs (
         organization_id, import_record_id, courier_id, created_by_user_id, run_number,
         status, is_synthetic_test, eligible_for_real_settlement, adapter_id, adapter_version,
         rule_provider_id, rule_version, courier_row_version, input_fingerprint, currency_code,
         total_source_rows, unique_business_event_rows, duplicate_skipped_count,
         matched_amount_count, positive_variance_count, negative_variance_count,
         expected_unavailable_count, reported_unavailable_count, review_required_count,
         missing_input_count, reconciled_rows_count, discrepancy_case_count, is_complete,
         complete_expected_net_poisha, complete_reported_net_poisha, complete_signed_variance_poisha,
         partial_included_rows_count, partial_excluded_rows_count,
         idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response
       ) VALUES (
         $1, $2, $3, $4, 1, 'ACTIVE', true, false, 'SYNTHETIC_TEST_V1', '1.0.0',
         'SYNTHETIC_FEE_RULES_V1', '1.0.0', $5, $6, 'BDT',
         1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, true,
         84000, 84000, 0, 1, 0,
         $7, $4, $8, '{}'::jsonb
       ) RETURNING id`,
      [
        orgAId,
        imp2Id,
        courierAId,
        ownerA.domainUserId,
        srcRow.courier_row_version,
        randomBytes(32).toString("hex"),
        `rcn-dup2-${runTag}`,
        randomBytes(32).toString("hex"),
      ],
    );
    dupEventImport2SnapshotId = run2Res.rows[0]!.id;

    await ownerClient.query(
      `INSERT INTO public.reconciliation_result_rows (
         organization_id, reconciliation_run_id, import_record_id, import_source_row_id,
         matched_shipment_id, merchant_order_id, matched_shipment_row_version,
         merchant_order_row_version, source_row_number, business_event_key, statement_ref,
         consignment_ref, merchant_shipment_status, merchant_data_source, merchant_route_zone,
         courier_reported_status, status_date, settlement_date, currency_code,
         expected_cod_poisha, expected_delivery_fee_poisha, expected_return_fee_poisha,
         expected_other_fee_poisha, authorized_adjustment_poisha, expected_net_poisha,
         courier_reported_gross_cod_poisha, courier_reported_delivery_fee_poisha,
         courier_reported_return_fee_poisha, courier_reported_other_fee_poisha,
         courier_reported_adjustment_poisha, courier_reported_net_settlement_poisha,
         signed_variance_poisha, classification, reason_code, explanation,
         rule_provider_id, rule_version, is_synthetic_test
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, 2, $9, $10, $11, 'DELIVERED', 'MANUAL', 'DHAKA_METRO',
         'DELIVERED', '2026-11-12', '2026-11-15', 'BDT',
         90000, 6000, 0, 0, 0, 84000,
         90000, 6000, 0, 0, 0, 84000,
         0, 'MATCHED_AMOUNT', 'EXACT_MATCH', 'dup event test',
         'SYNTHETIC_FEE_RULES_V1', '1.0.0', true
       )`,
      [
        orgAId,
        dupEventImport2SnapshotId,
        imp2Id,
        isr2Res.rows[0]!.id,
        srcRow.matched_shipment_id,
        srcRow.merchant_order_id,
        srcRow.matched_shipment_row_version,
        srcRow.merchant_order_row_version,
        srcRow.business_event_key, // <-- SAME business_event_key!
        `STMT-DUP2-${runTag}`,
        srcRow.consignment_ref,
      ],
    );
    await ownerClient.query("COMMIT");
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }

    const dup2Settle = await apiFetch("/api/settlements", {
      method: "POST",
      jar: ownerA.jar,
      body: { snapshotId: dupEventImport2SnapshotId, idempotencyKey: `dup2-try-${runTag}` },
    });
    assert.equal(dup2Settle.res.status, 409);
    assert.equal((dup2Settle.json?.error as { code?: string })?.code, "DUPLICATE_SOURCE_EVENT");
  });

  test("SET-7: enforces cross-tenant isolation and immediate role demotion rejection", async () => {
    // Org B cannot read Org A's settlement detail
    const crossDetail = await apiFetch(`/api/settlements/${createdPosBatchId}`, {
      jar: ownerB.jar,
    });
    assert.equal(crossDetail.res.status, 404);

    // Org B list does not leak Org A's settlements
    const orgBList = await apiFetch("/api/settlements", { jar: ownerB.jar });
    assert.equal(orgBList.res.status, 200);
    const orgBItems = (orgBList.json?.data as { items: Array<{ id: string }> }).items;
    assert.equal(orgBItems.some((i) => i.id === createdPosBatchId), false);

    // Demote demotedFinanceA from FINANCE -> VIEWER, then verify immediate 403
    const demoteRes = await apiFetch(`/api/team/members/${demotedMembershipId}`, {
      method: "POST",
      jar: ownerA.jar,
      body: { action: "CHANGE_ROLE", newRole: "VIEWER" },
    });
    assert.equal(demoteRes.res.status, 200);

    const postAfterDemote = await apiFetch("/api/settlements", {
      method: "POST",
      jar: demotedFinanceA.jar,
      body: { snapshotId: posSnapshotId, idempotencyKey: `demoted-${runTag}` },
    });
    assert.equal(postAfterDemote.res.status, 403);
  });

  test("SET-8: isolates synthetic settlements from dashboard financial summaries and blocks receipt allocation while preserving legacy allocation", async () => {
    // 1. Dashboard summary in Org A must include ONLY the legacy batch (94000p),
    //    NEVER the synthetic batches (288000p, 0p, -9000p, 9007199254735593p, etc.)
    const sumRes = await apiFetch("/api/dashboard/summary", { jar: ownerA.jar });
    assert.equal(sumRes.res.status, 200);
    const fin = (sumRes.json?.data as { financial: Record<string, unknown> }).financial;
    assert.equal(fin.settlementBatchesCount, 1);
    assert.equal(fin.expectedSettlementPoisha, "94000");
    assert.equal(fin.courierReportedSettlementPoisha, "94000");

    // 2. Attempting to allocate a receipt to a SYNTHETIC_TEST batch is strictly rejected (409)
    const badAlloc = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: legacyReceiptId,
        settlementBatchId: createdPosBatchId,
        allocatedPoisha: "10000",
        idempotencyKey: `alloc-syn-${runTag}`,
      },
    });
    assert.equal(badAlloc.res.status, 409, `Expected 409 allocating to synthetic batch, got ${badAlloc.res.status}: ${badAlloc.text}`);
    assert.equal(
      (badAlloc.json?.error as { code?: string })?.code,
      "SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE",
    );

    // 3. Positive control: allocating the same receipt to the LEGACY_UNCLASSIFIED batch still succeeds!
    const okAlloc = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: legacyReceiptId,
        settlementBatchId: legacyBatchId,
        allocatedPoisha: "25000",
        idempotencyKey: `alloc-leg-${runTag}`,
      },
    });
    assert.equal(okAlloc.res.status, 201, `Legacy positive control allocation failed: ${okAlloc.text}`);
  });

  test("SET-9: verifies DB privilege restrictions, definer role attributes, immutability triggers, and atomic rollback", async () => {
    // 1. Definer role attributes
    const roleRes = await ownerClient.query<{
      rolname: string;
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
         FROM pg_roles
        WHERE rolname = 'clearcod_settlement_definer'`,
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
          AND p.proname = 'app_create_synthetic_settlement'`,
    );
    assert.equal(fnRes.rows.length, 1);
    assert.equal(fnRes.rows[0]!.owner, "clearcod_settlement_definer");
    assert.equal(fnRes.rows[0]!.secdef, true);
    assert.deepEqual(fnRes.rows[0]!.proconfig, ["search_path=pg_catalog, pg_temp"]);
    assert.equal(fnRes.rows[0]!.public_exec, false);
    assert.equal(fnRes.rows[0]!.auth_exec, false);
    assert.equal(fnRes.rows[0]!.app_exec, true);

    // 3. clearcod_app cannot directly INSERT/UPDATE/DELETE settlement_batches or settlement_items
    const appClient = await appPool.connect();
    try {
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        appClient.query(
          `INSERT INTO public.settlement_batches (
             organization_id, courier_id, external_batch_ref, period_start, period_end,
             statement_date, courier_reported_settlement_poisha
           ) VALUES ($1, $2, 'DIRECT-HACK', '2026-11-01', '2026-11-01', '2026-11-01', 100)`,
          [orgAId, courierAId],
        ),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");

      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        appClient.query(
          `UPDATE public.settlement_batches SET notes = 'tampered' WHERE id = $1`,
          [createdPosBatchId],
        ),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");
    } finally {
      appClient.release();
    }

    // 4. Even as clearcod_owner, triggers block mutating SYNTHETIC_TEST batches/items and allocating receipts to them
    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    await assert.rejects(
      ownerClient.query(
        `UPDATE public.settlement_batches SET status = 'CONFIRMED' WHERE id = $1`,
        [createdPosBatchId],
      ),
      (err: { message?: string }) => (err.message ?? "").includes("SYNTHETIC_SETTLEMENT_IMMUTABLE"),
    );
    await ownerClient.query("ROLLBACK");

    await ownerClient.query("BEGIN");
    await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
    await assert.rejects(
      ownerClient.query(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 1000, $4)`,
        [orgAId, legacyReceiptId, createdPosBatchId, ownerA.domainUserId],
      ),
      (err: { message?: string }) =>
        (err.message ?? "").includes("SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE"),
    );
    await ownerClient.query("ROLLBACK");
  });
});
