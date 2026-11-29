import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

  delete(name: string): void {
    this.cookies.delete(name);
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

describe("ClearCOD Step 07B — Live Core Business REST API & Authenticated Financial Gateway Suite", () => {
  const runId = `api-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;
  let appPool!: Pool;

  async function apiFetch(
    path: string,
    options: {
      method?: string;
      jar?: CookieJar;
      body?: unknown;
      origin?: string | null;
      headers?: Record<string, string>;
    } = {},
  ): Promise<{ res: Response; json: Record<string, unknown> | null }> {
    const hdrs: Record<string, string> = {
      ...(options.headers ?? {}),
    };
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

    const res = await fetch(`${APP_BASE_URL}${path}`, {
      method: options.method ?? "GET",
      headers: hdrs,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      redirect: "manual",
    });

    if (options.jar) {
      options.jar.absorb(res.headers);
    }

    const json = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    return { res, json };
  }

  async function registerVerifyAndLogin(
    tag: string,
    opts?: { skipVerify?: boolean; skipProfileSetup?: boolean },
  ): Promise<{
    email: string;
    password: string;
    jar: CookieJar;
    authUserId: string;
    domainUserId: string | null;
  }> {
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const email = `${tag}.${runId}@synthetic.clearcod.invalid`;
    const password = `ApiPass!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();

    const signUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `API ${tag}`, email, password },
    });
    assert.equal(signUp.res.status, 200, `Sign-up failed for ${tag}`);

    const authRow = await authClient.query<{ id: string }>(
      `SELECT id FROM auth."user" WHERE lower(email) = lower($1)`,
      [email],
    );
    const authUserId = authRow.rows[0]!.id;

    if (opts?.skipVerify) {
      return { email, password, jar, authUserId, domainUserId: null };
    }

    // Genuine email verification via captured verification link
    const emails = readCapturedEmails().filter(
      (e) => e.to.toLowerCase() === email.toLowerCase() && e.kind === "email_verification",
    );
    assert.ok(emails.length > 0, `Expected verification email for ${email}`);
    const verifyUrl = extractUrlFromText(
      emails[emails.length - 1]!.text,
      "/api/auth/verify-email",
    );
    const verRes = await fetch(verifyUrl, { redirect: "manual" });
    assert.ok(verRes.status >= 200 && verRes.status < 400);

    // Login with verified credentials
    const loginRes = await apiFetch("/api/auth/sign-in/email", {
      method: "POST",
      jar,
      body: { email, password },
    });
    assert.equal(loginRes.res.status, 200, `Login failed for ${tag}`);

    if (opts?.skipProfileSetup) {
      return { email, password, jar, authUserId, domainUserId: null };
    }

    const profRes = await apiFetch("/api/account/profile-setup", {
      method: "POST",
      jar,
      body: {},
    });
    assert.ok(
      profRes.res.status === 200 || profRes.res.status === 201,
      `Profile setup failed for ${tag}`,
    );

    const domRow = await ownerClient.query<{ id: string }>(
      `SELECT id FROM public.users WHERE auth_user_id = $1`,
      [authUserId],
    );

    return {
      email,
      password,
      jar,
      authUserId,
      domainUserId: domRow.rows[0]!.id,
    };
  }

  async function createWorkspaceViaOnboarding(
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
    assert.equal(res.res.status, 201, `Onboarding failed for ${businessName}`);
    const org = (res.json as { organization?: { id?: string } })?.organization;
    assert.ok(org?.id);
    return org.id;
  }

  async function addMemberDirectly(
    orgId: string,
    userId: string,
    role: "OWNER" | "ADMIN" | "FINANCE" | "OPERATIONS" | "VIEWER",
    status: "ACTIVE" | "SUSPENDED" = "ACTIVE",
  ): Promise<string> {
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const res = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [orgId, userId, role, status],
      );
      await ownerClient.query("COMMIT");
      return res.rows[0]!.id;
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  let ownerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let adminA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeDemoteA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeDemoteMembershipId!: string;
  let opsA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let viewerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let suspendedA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let ownerB!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let emptyOrgOwner!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;

  let orgAId!: string;
  let orgBId!: string;
  let emptyOrgId!: string;
  let courierA1Id!: string;
  let courierA2Id!: string;
  let courierB1Id!: string;

  let orderA1Id!: string;
  let orderA2Id!: string;
  let orderA3Id!: string;
  let shipmentA1Id!: string;
  let batchA1Id!: string;
  let batchA2Id!: string;
  let batchANegId!: string;
  let batchACourier2Id!: string;
  let receiptA1Id!: string;
  let receiptA2Id!: string;
  let receiptA3Id!: string;
  let receiptAConcId!: string;
  let batchAConc1Id!: string;
  let batchAConc2Id!: string;
  let receiptADemoteId!: string;
  let batchADemoteId!: string;
  let batchB1Id!: string;
  let receiptB1Id!: string;

  // Large monetary value above Number.MAX_SAFE_INTEGER (9,007,199,254,740,991)
  const LARGE_COD_POISHA = BigInt("900719925474099905");

  before(async () => {
    assert.ok(existsSync(RUNTIME_ENV_FILE), `${RUNTIME_ENV_FILE} must exist`);
    assert.ok(existsSync(MIGRATION_ENV_FILE), `${MIGRATION_ENV_FILE} must exist`);
    process.loadEnvFile(RUNTIME_ENV_FILE);
    process.loadEnvFile(MIGRATION_ENV_FILE);

    const ping = await fetch(`${APP_BASE_URL}/login`).catch(() => null);
    assert.ok(
      ping && ping.status === 200,
      `Next.js loopback server must be running at ${APP_BASE_URL} before npm.cmd run test:api.`,
    );

    const runtimeUrl = assertSafeDevUrl(process.env.DATABASE_URL ?? "", "DATABASE_URL");
    const authUrl = assertSafeDevUrl(process.env.AUTH_DATABASE_URL ?? "", "AUTH_DATABASE_URL");
    const directUrl = assertSafeDevUrl(
      process.env.DATABASE_URL_UNPOOLED ?? "",
      "DATABASE_URL_UNPOOLED",
    );

    ownerClient = new Client({ connectionString: directUrl.toString(), connectionTimeoutMillis: 15_000 });
    authClient = new Client({ connectionString: authUrl.toString(), connectionTimeoutMillis: 15_000 });
    appPool = new Pool({ connectionString: runtimeUrl.toString(), max: 2, connectionTimeoutMillis: 15_000 });

    await Promise.all([ownerClient.connect(), authClient.connect()]);
    assertTlsVerified(ownerClient, "ownerClient");
    assertTlsVerified(authClient, "authClient");

    if (existsSync(CAPTURE_FILE)) {
      writeFileSync(CAPTURE_FILE, "", "utf8");
    }

    // Create verified accounts for all 5 roles + suspended + multi-workspace + empty org + Org B
    ownerA = await registerVerifyAndLogin("owner-a");
    orgAId = await createWorkspaceViaOnboarding(ownerA.jar, `API Org A ${runId}`);

    adminA = await registerVerifyAndLogin("admin-a");
    await addMemberDirectly(orgAId, adminA.domainUserId!, "ADMIN", "ACTIVE");

    financeA = await registerVerifyAndLogin("finance-a");
    await addMemberDirectly(orgAId, financeA.domainUserId!, "FINANCE", "ACTIVE");

    financeDemoteA = await registerVerifyAndLogin("findemote-a");
    financeDemoteMembershipId = await addMemberDirectly(
      orgAId,
      financeDemoteA.domainUserId!,
      "FINANCE",
      "ACTIVE",
    );

    opsA = await registerVerifyAndLogin("ops-a");
    await addMemberDirectly(orgAId, opsA.domainUserId!, "OPERATIONS", "ACTIVE");

    viewerA = await registerVerifyAndLogin("viewer-a");
    await addMemberDirectly(orgAId, viewerA.domainUserId!, "VIEWER", "ACTIVE");

    suspendedA = await registerVerifyAndLogin("susp-a");
    await addMemberDirectly(orgAId, suspendedA.domainUserId!, "FINANCE", "SUSPENDED");

    ownerB = await registerVerifyAndLogin("owner-b");
    orgBId = await createWorkspaceViaOnboarding(ownerB.jar, `API Org B ${runId}`);

    emptyOrgOwner = await registerVerifyAndLogin("empty-org");
    emptyOrgId = await createWorkspaceViaOnboarding(
      emptyOrgOwner.jar,
      `API Empty Org ${runId}`,
    );

    // Seed Org A and Org B financial & operational records under tenant-scoped transactions
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const cA1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'Synthetic Steadfast A1') RETURNING id`,
        [orgAId, `A1-${runId}`],
      );
      courierA1Id = cA1.rows[0]!.id;

      const cA2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'Synthetic Pathao A2') RETURNING id`,
        [orgAId, `A2-${runId}`],
      );
      courierA2Id = cA2.rows[0]!.id;

      // 3 Orders (including 1 huge BIGINT > MAX_SAFE_INTEGER to verify zero float drift!)
      const o1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha, order_status)
         VALUES ($1, $2, '2026-11-10', '150000', 'FULFILLED') RETURNING id`,
        [orgAId, `ORD-A1-${runId}`],
      );
      orderA1Id = o1.rows[0]!.id;

      const o2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha, order_status)
         VALUES ($1, $2, '2026-11-12', '200000', 'OPEN') RETURNING id`,
        [orgAId, `ORD-A2-${runId}`],
      );
      orderA2Id = o2.rows[0]!.id;

      const o3 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha, order_status)
         VALUES ($1, $2, '2026-11-15', $3, 'FULFILLED') RETURNING id`,
        [orgAId, `ORD-A3-LARGE-${runId}`, LARGE_COD_POISHA.toString()],
      );
      orderA3Id = o3.rows[0]!.id;

      // 3 Shipments
      const s1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.shipments (
           organization_id, order_id, courier_id, consignment_id, status,
           dispatch_date, status_date, cod_collected_poisha, delivery_charge_poisha
         ) VALUES ($1, $2, $3, $4, 'DELIVERED', '2026-11-10', '2026-11-11', 150000, 10000) RETURNING id`,
        [orgAId, orderA1Id, courierA1Id, `CN-A1-${runId}`],
      );
      shipmentA1Id = s1.rows[0]!.id;

      const s2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.shipments (
           organization_id, order_id, courier_id, consignment_id, status,
           dispatch_date, status_date, cod_collected_poisha, delivery_charge_poisha, return_charge_poisha
         ) VALUES ($1, $2, $3, $4, 'RETURNED', '2026-11-12', '2026-11-13', 0, 0, 10000) RETURNING id`,
        [orgAId, orderA2Id, courierA1Id, `CN-A2-${runId}`],
      );

      const s3 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.shipments (
           organization_id, order_id, courier_id, consignment_id, status,
           dispatch_date, status_date, cod_collected_poisha, delivery_charge_poisha
         ) VALUES ($1, $2, $3, $4, 'DELIVERED', '2026-11-15', '2026-11-16', $5, 10000) RETURNING id`,
        [orgAId, orderA3Id, courierA1Id, `CN-A3-${runId}`, LARGE_COD_POISHA.toString()],
      );

      // Settlement batches:
      // batchA1: reported = 135,000; items expected = (150,000 - 10,000) + (0 - 10,000) = 130,000 -> variance = -5,000
      const b1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-01', '2026-11-14', '2026-11-15', 135000, 'OPEN') RETURNING id`,
        [orgAId, courierA1Id, `STMT-A1-${runId}`],
      );
      batchA1Id = b1.rows[0]!.id;

      // batchA2: large batch reported = LARGE_COD_POISHA - 10,000 = 900719925474089905
      const largeBatchReported = LARGE_COD_POISHA - BigInt(10_000);
      const b2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-15', '2026-11-20', '2026-11-21', $4, 'OPEN') RETURNING id`,
        [orgAId, courierA1Id, `STMT-A2-LARGE-${runId}`, largeBatchReported.toString()],
      );
      batchA2Id = b2.rows[0]!.id;

      // batchANeg: non-positive settlement (-5,000)
      const bNeg = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-01', '2026-11-05', '2026-11-06', -5000, 'OPEN') RETURNING id`,
        [orgAId, courierA1Id, `STMT-ANEG-${runId}`],
      );
      batchANegId = bNeg.rows[0]!.id;

      // batchACourier2: different courier (courierA2)
      const bC2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-01', '2026-11-10', '2026-11-11', 100000, 'OPEN') RETURNING id`,
        [orgAId, courierA2Id, `STMT-AC2-${runId}`],
      );
      batchACourier2Id = bC2.rows[0]!.id;

      // Settlement items (3 items across batchA1 & batchA2 to test zero double-counting with multiple allocations!)
      await ownerClient.query(
        `INSERT INTO public.settlement_items (
           organization_id, settlement_batch_id, shipment_id,
           expected_cod_poisha, expected_delivery_charge_poisha, expected_return_charge_poisha
         ) VALUES
           ($1, $2, $3, 150000, 10000, 0),
           ($1, $2, $4, 0, 0, 10000),
           ($1, $5, $6, $7, 10000, 0)`,
        [
          orgAId,
          batchA1Id,
          shipmentA1Id,
          s2.rows[0]!.id,
          batchA2Id,
          s3.rows[0]!.id,
          LARGE_COD_POISHA.toString(),
        ],
      );

      // Receipts in Org A
      const r1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.receipts (
           organization_id, courier_id, recorded_by_user_id, reference,
           received_date, amount_poisha, payment_channel, status
         ) VALUES ($1, $2, $3, $4, '2026-11-16', 100000, 'BANK_TRANSFER', 'RECORDED') RETURNING id`,
        [orgAId, courierA1Id, ownerA.domainUserId!, `RCPT-A1-${runId}`],
      );
      receiptA1Id = r1.rows[0]!.id;

      const r2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.receipts (
           organization_id, courier_id, recorded_by_user_id, reference,
           received_date, amount_poisha, payment_channel, status
         ) VALUES ($1, $2, $3, $4, '2026-11-17', 50000, 'MFS', 'RECORDED') RETURNING id`,
        [orgAId, courierA1Id, ownerA.domainUserId!, `RCPT-A2-${runId}`],
      );
      receiptA2Id = r2.rows[0]!.id;

      const r3 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.receipts (
           organization_id, courier_id, recorded_by_user_id, reference,
           received_date, amount_poisha, payment_channel, status
         ) VALUES ($1, $2, $3, $4, '2026-11-18', 200000, 'BANK_TRANSFER', 'RECORDED') RETURNING id`,
        [orgAId, courierA1Id, ownerA.domainUserId!, `RCPT-A3-${runId}`],
      );
      receiptA3Id = r3.rows[0]!.id;

      // Dedicated concurrency fixtures in Org A
      const rConc = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.receipts (
           organization_id, courier_id, recorded_by_user_id, reference,
           received_date, amount_poisha, payment_channel, status
         ) VALUES ($1, $2, $3, $4, '2026-11-19', 100000, 'BANK_TRANSFER', 'RECORDED') RETURNING id`,
        [orgAId, courierA1Id, ownerA.domainUserId!, `RCPT-CONC-${runId}`],
      );
      receiptAConcId = rConc.rows[0]!.id;

      const bConc1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-18', '2026-11-19', '2026-11-20', 100000, 'OPEN') RETURNING id`,
        [orgAId, courierA1Id, `STMT-CONC1-${runId}`],
      );
      batchAConc1Id = bConc1.rows[0]!.id;

      const bConc2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-18', '2026-11-19', '2026-11-20', 100000, 'OPEN') RETURNING id`,
        [orgAId, courierA1Id, `STMT-CONC2-${runId}`],
      );
      batchAConc2Id = bConc2.rows[0]!.id;

      // Dedicated concurrent permission-change fixtures
      const rDem = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.receipts (
           organization_id, courier_id, recorded_by_user_id, reference,
           received_date, amount_poisha, payment_channel, status
         ) VALUES ($1, $2, $3, $4, '2026-11-20', 100000, 'BANK_TRANSFER', 'RECORDED') RETURNING id`,
        [orgAId, courierA1Id, ownerA.domainUserId!, `RCPT-DEM-${runId}`],
      );
      receiptADemoteId = rDem.rows[0]!.id;

      const bDem = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-20', '2026-11-21', '2026-11-22', 100000, 'OPEN') RETURNING id`,
        [orgAId, courierA1Id, `STMT-DEM-${runId}`],
      );
      batchADemoteId = bDem.rows[0]!.id;

      // Seed Org B data
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgBId]);
      const cB1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'Synthetic OrgB Courier') RETURNING id`,
        [orgBId, `B1-${runId}`],
      );
      courierB1Id = cB1.rows[0]!.id;

      await ownerClient.query(
        `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha, order_status)
         VALUES ($1, $2, '2026-11-11', 99900, 'OPEN')`,
        [orgBId, `ORD-B1-${runId}`],
      );
      const bB1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-01', '2026-11-10', '2026-11-11', 90000, 'OPEN') RETURNING id`,
        [orgBId, courierB1Id, `STMT-B1-${runId}`],
      );
      batchB1Id = bB1.rows[0]!.id;

      const rB1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.receipts (
           organization_id, courier_id, recorded_by_user_id, reference,
           received_date, amount_poisha, payment_channel, status
         ) VALUES ($1, $2, $3, $4, '2026-11-12', 90000, 'BANK_TRANSFER', 'RECORDED') RETURNING id`,
        [orgBId, courierB1Id, ownerB.domainUserId!, `RCPT-B1-${runId}`],
      );
      receiptB1Id = rB1.rows[0]!.id;

      await ownerClient.query("COMMIT");
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });

  after(async () => {
    await Promise.all([
      appPool?.end().catch(() => {}),
      authClient?.end().catch(() => {}),
      ownerClient?.end().catch(() => {}),
    ]);
  });

  // =========================================================================
  // API-1: Session, Identity, Suspension & Multi-Workspace Enforcement
  // =========================================================================
  test("API-1: unauthenticated, unverified, expired/revoked sessions, missing identity, suspended member, and workspace selection", async () => {
    // 1. Unauthenticated across core endpoints -> 401 + Cache-Control: private, no-store
    for (const path of [
      "/api/dashboard/summary",
      "/api/orders",
      "/api/shipments",
      "/api/settlements",
      "/api/receipts",
      "/api/receipt-allocations",
    ]) {
      const { res, json } = await apiFetch(path);
      assert.equal(res.status, 401, `Expected 401 on unauthenticated ${path}`);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.ok(res.headers.get("x-request-id"));
      assert.equal(json?.ok, false);
    }

    // 2. Unverified account -> 401/403
    const unverified = await registerVerifyAndLogin("unver-api", { skipVerify: true });
    const unverRes = await apiFetch("/api/orders", { jar: unverified.jar });
    assert.ok(unverRes.res.status === 401 || unverRes.res.status === 403);

    // 3. Verified user WITHOUT mapped domain identity -> 403 DOMAIN_IDENTITY_REQUIRED
    const unmapped = await registerVerifyAndLogin("unmapped-api", { skipProfileSetup: true });
    const unmappedRes = await apiFetch("/api/orders", { jar: unmapped.jar });
    assert.equal(unmappedRes.res.status, 403);
    assert.equal((unmappedRes.json?.error as { code?: string })?.code, "DOMAIN_IDENTITY_REQUIRED");

    // 4. Suspended member -> 403
    const suspOrders = await apiFetch("/api/orders", { jar: suspendedA.jar });
    assert.equal(suspOrders.res.status, 403);
    const suspAlloc = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: suspendedA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "1000",
        idempotencyKey: `susp-key-${runId}`,
      },
    });
    assert.equal(suspAlloc.res.status, 403);

    // 5. Expired & revoked sessions -> 401
    const tempUser = await registerVerifyAndLogin("sess-exp-api");
    await addMemberDirectly(orgAId, tempUser.domainUserId!, "VIEWER", "ACTIVE");
    const okBefore = await apiFetch("/api/orders", { jar: tempUser.jar });
    assert.equal(okBefore.res.status, 200);

    await authClient.query(
      `UPDATE auth."session" SET expires_at = now() - interval '1 hour' WHERE user_id = $1`,
      [tempUser.authUserId],
    );
    const expiredRes = await apiFetch("/api/orders", { jar: tempUser.jar });
    assert.equal(expiredRes.res.status, 401);

    await authClient.query(`DELETE FROM auth."session" WHERE user_id = $1`, [
      tempUser.authUserId,
    ]);
    const revokedRes = await apiFetch("/api/orders", { jar: tempUser.jar });
    assert.equal(revokedRes.res.status, 401);

    // 6. Multi-workspace selection enforcement: missing/invalid cookie -> 409 WORKSPACE_SELECTION_REQUIRED
    const multiUser = await registerVerifyAndLogin("multi-ws-api");
    await addMemberDirectly(orgAId, multiUser.domainUserId!, "VIEWER", "ACTIVE");
    await addMemberDirectly(orgBId, multiUser.domainUserId!, "VIEWER", "ACTIVE");

    const noCookie = await apiFetch("/api/orders", { jar: multiUser.jar });
    assert.equal(noCookie.res.status, 409);
    assert.equal(
      (noCookie.json?.error as { code?: string })?.code,
      "WORKSPACE_SELECTION_REQUIRED",
    );

    // Tampered cookie pointing to unauthorized org (emptyOrgId) -> still 409
    multiUser.jar.set(ACTIVE_ORG_COOKIE_NAME, emptyOrgId);
    const tamperedCookie = await apiFetch("/api/orders", { jar: multiUser.jar });
    assert.equal(tamperedCookie.res.status, 409);

    // Explicit authorized workspace selection -> 200 and scopes strictly to orgB
    const selectB = await apiFetch("/api/organizations/select", {
      method: "POST",
      jar: multiUser.jar,
      body: { organizationId: orgBId },
    });
    assert.equal(selectB.res.status, 200);
    const orgBOrders = await apiFetch("/api/orders", { jar: multiUser.jar });
    assert.equal(orgBOrders.res.status, 200);
    const orgBItems = (orgBOrders.json?.data as { items: Array<{ externalOrderRef: string }> }).items;
    assert.equal(orgBItems.length, 1);
    assert.equal(orgBItems[0]?.externalOrderRef, `ORD-B1-${runId}`);
  });

  // =========================================================================
  // API-2: All 5 Roles Enforce Exact Read & Write Permission Boundaries
  // =========================================================================
  test("API-2: all 5 roles enforce exact read and write permission boundaries without unauthorized financial exposure", async () => {
    // 1. OPERATIONS: orders & shipments allowed; dashboard summary omits financial section; settlements/receipts/allocations 403
    const opsSummary = await apiFetch("/api/dashboard/summary", { jar: opsA.jar });
    assert.equal(opsSummary.res.status, 200);
    const opsData = opsSummary.json?.data as {
      financialAccessGranted: boolean;
      financial: unknown;
      operational: { ordersCount: number; shipmentsCount: number };
    };
    assert.equal(opsData.financialAccessGranted, false);
    assert.equal(opsData.financial, null);
    assert.equal(opsData.operational.ordersCount, 3);
    assert.equal(opsData.operational.shipmentsCount, 3);

    assert.equal((await apiFetch("/api/orders", { jar: opsA.jar })).res.status, 200);
    assert.equal((await apiFetch("/api/shipments", { jar: opsA.jar })).res.status, 200);
    assert.equal((await apiFetch("/api/settlements", { jar: opsA.jar })).res.status, 403);
    assert.equal((await apiFetch("/api/receipts", { jar: opsA.jar })).res.status, 403);
    assert.equal((await apiFetch("/api/receipt-allocations", { jar: opsA.jar })).res.status, 403);

    const opsAllocPost = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: opsA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "1000",
        idempotencyKey: `ops-denied-${runId}`,
      },
    });
    assert.equal(opsAllocPost.res.status, 403);

    // 2. VIEWER: all 6 reads (including financials) allowed; POST /api/receipt-allocations -> 403
    const viewerSummary = await apiFetch("/api/dashboard/summary", { jar: viewerA.jar });
    assert.equal(viewerSummary.res.status, 200);
    assert.equal(
      (viewerSummary.json?.data as { financialAccessGranted: boolean }).financialAccessGranted,
      true,
    );
    assert.equal((await apiFetch("/api/orders", { jar: viewerA.jar })).res.status, 200);
    assert.equal((await apiFetch("/api/shipments", { jar: viewerA.jar })).res.status, 200);
    assert.equal((await apiFetch("/api/settlements", { jar: viewerA.jar })).res.status, 200);
    assert.equal((await apiFetch("/api/receipts", { jar: viewerA.jar })).res.status, 200);
    assert.equal((await apiFetch("/api/receipt-allocations", { jar: viewerA.jar })).res.status, 200);

    const viewerAllocPost = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: viewerA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "1000",
        idempotencyKey: `viewer-denied-${runId}`,
      },
    });
    assert.equal(viewerAllocPost.res.status, 403);

    // 3. OWNER, ADMIN, FINANCE: all 6 reads allowed
    for (const user of [ownerA, adminA, financeA]) {
      assert.equal((await apiFetch("/api/dashboard/summary", { jar: user.jar })).res.status, 200);
      assert.equal((await apiFetch("/api/settlements", { jar: user.jar })).res.status, 200);
      assert.equal((await apiFetch("/api/receipts", { jar: user.jar })).res.status, 200);
      assert.equal((await apiFetch("/api/receipt-allocations", { jar: user.jar })).res.status, 200);
    }
  });

  // =========================================================================
  // API-3: Cross-Tenant Isolation, Empty States & Cache Headers
  // =========================================================================
  test("API-3: cross-tenant isolation prevents enumeration and fresh workspaces return honest null empty states", async () => {
    // 1. Org B OWNER cannot see any Org A records even by passing Org A UUIDs in query filters
    const bOrders = await apiFetch(`/api/orders?search=${encodeURIComponent(`ORD-A1-${runId}`)}`, {
      jar: ownerB.jar,
    });
    assert.equal(bOrders.res.status, 200);
    assert.equal((bOrders.json?.data as { items: unknown[] }).items.length, 0);

    const bShipmentsByOrgAOrder = await apiFetch(`/api/shipments?orderId=${orderA1Id}`, {
      jar: ownerB.jar,
    });
    assert.equal(bShipmentsByOrgAOrder.res.status, 200);
    assert.equal((bShipmentsByOrgAOrder.json?.data as { items: unknown[] }).items.length, 0);

    const bAllocsByOrgABatch = await apiFetch(
      `/api/receipt-allocations?settlementBatchId=${batchA1Id}`,
      { jar: ownerB.jar },
    );
    assert.equal(bAllocsByOrgABatch.res.status, 200);
    assert.equal((bAllocsByOrgABatch.json?.data as { items: unknown[] }).items.length, 0);

    // 2. Fresh empty workspace returns honest unavailable null financials (NEVER fake "0")
    const emptySummary = await apiFetch("/api/dashboard/summary", { jar: emptyOrgOwner.jar });
    assert.equal(emptySummary.res.status, 200);
    assert.equal(emptySummary.res.headers.get("cache-control"), "private, no-store");
    const emptyData = emptySummary.json?.data as {
      financial: {
        expectedSettlementPoisha: string | null;
        courierReportedSettlementPoisha: string | null;
        recordedReceiptsPoisha: string | null;
        signedSettlementVariancePoisha: string | null;
        awaitingConfirmationPoisha: string | null;
      };
    };
    assert.equal(emptyData.financial.expectedSettlementPoisha, null);
    assert.equal(emptyData.financial.courierReportedSettlementPoisha, null);
    assert.equal(emptyData.financial.recordedReceiptsPoisha, null);
    assert.equal(emptyData.financial.signedSettlementVariancePoisha, null);
    assert.equal(emptyData.financial.awaitingConfirmationPoisha, null);
  });

  // =========================================================================
  // API-4: Pagination, Allowlisted Sorting, Filtering, SQLi Resistance & 405
  // =========================================================================
  test("API-4: validates pagination, filters, dates, allowlisted sorts, resists SQLi, and rejects unsupported methods", async () => {
    // Deterministic pagination across 3 orders in Org A
    const page1 = await apiFetch("/api/orders?page=1&limit=2&sortBy=orderDate&sortDir=asc", {
      jar: ownerA.jar,
    });
    assert.equal(page1.res.status, 200);
    const p1Items = (page1.json?.data as { items: Array<{ externalOrderRef: string }> }).items;
    const p1Meta = (page1.json?.meta as { pagination: { total: number; totalPages: number; hasNextPage: boolean } }).pagination;
    assert.equal(p1Items.length, 2);
    assert.equal(p1Meta.total, 3);
    assert.equal(p1Meta.totalPages, 2);
    assert.equal(p1Meta.hasNextPage, true);

    const page2 = await apiFetch("/api/orders?page=2&limit=2&sortBy=orderDate&sortDir=asc", {
      jar: ownerA.jar,
    });
    assert.equal(page2.res.status, 200);
    const p2Items = (page2.json?.data as { items: Array<{ externalOrderRef: string }> }).items;
    assert.equal(p2Items.length, 1);
    assert.equal(p2Items[0]?.externalOrderRef, `ORD-A3-LARGE-${runId}`);

    // Invalid query parameters rejected with 400
    for (const badPath of [
      "/api/orders?page=0",
      "/api/orders?limit=101",
      "/api/orders?page=abc",
      "/api/orders?dateFrom=2026-02-30",
      "/api/orders?dateFrom=2026-11-20&dateTo=2026-11-10",
      "/api/orders?sortBy=password_hash",
      "/api/orders?status=HACKED",
      "/api/shipments?courierId=not-a-uuid",
      "/api/receipt-allocations?receiptId=not-a-uuid",
    ]) {
      const bad = await apiFetch(badPath, { jar: ownerA.jar });
      assert.equal(bad.res.status, 400, `Expected 400 for ${badPath}`);
      assert.equal(bad.json?.ok, false);
    }

    // SQL injection attempts in search stay safely parameterized and return 0 rows (200)
    const sqli = await apiFetch(
      `/api/orders?search=${encodeURIComponent("' OR 1=1 --")}`,
      { jar: ownerA.jar },
    );
    assert.equal(sqli.res.status, 200);
    assert.equal((sqli.json?.data as { items: unknown[] }).items.length, 0);

    // Unsupported HTTP methods -> 405
    assert.equal((await apiFetch("/api/orders", { method: "DELETE", jar: ownerA.jar })).res.status, 405);
    assert.equal((await apiFetch("/api/receipt-allocations", { method: "DELETE", jar: ownerA.jar })).res.status, 405);
  });

  // =========================================================================
  // API-5 & API-6: Authorized Allocation, Large-Precision Totals, Over-Alloc & CSRF
  // =========================================================================
  test("API-5 & API-6: exact financial totals with >MAX_SAFE_INTEGER precision, zero double-counting, CSRF, and over-allocation blocks", async () => {
    // 1. Cross-origin POST rejected with 403 INVALID_ORIGIN
    const csrfRes = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      origin: "https://evil.example",
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "40000",
        idempotencyKey: `csrf-key-${runId}`,
      },
    });
    assert.equal(csrfRes.res.status, 403);
    assert.equal((csrfRes.json?.error as { code?: string })?.code, "INVALID_ORIGIN");

    // 2. Invalid float / zero / missing idempotency key rejected with 400
    const floatRes = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: 40000,
        idempotencyKey: `float-key-${runId}`,
      },
    });
    assert.equal(floatRes.res.status, 400);

    // 3. Authorized allocations by FINANCE (40,000), ADMIN (50,000), and OWNER (60,000 on batchA2)
    //    Spoofed organizationId/userId/role in body must be completely ignored!
    const alloc1 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "40000",
        idempotencyKey: `alloc1-idem-${runId}`,
        organizationId: orgBId,
        role: "OWNER",
      },
    });
    assert.equal(alloc1.res.status, 201);
    assert.equal(alloc1.res.headers.get("cache-control"), "private, no-store");
    const a1Data = (alloc1.json?.data as { allocation: Record<string, unknown> }).allocation;
    assert.equal(a1Data.allocatedPoisha, "40000");
    assert.equal(a1Data.receiptRemainingPoisha, "60000");
    assert.equal(a1Data.batchAwaitingConfirmationPoisha, "95000");
    assert.equal(a1Data.batchStatus, "PARTIALLY_CONFIRMED");

    // Second receipt allocated by ADMIN to same batchA1 (50,000 -> total 90,000 of 135,000)
    const alloc2 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: adminA.jar,
      body: {
        receiptId: receiptA2Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "50000",
        idempotencyKey: `alloc2-idem-${runId}`,
      },
    });
    assert.equal(alloc2.res.status, 201);

    // Third allocation by OWNER from receiptA1 remaining (60,000) into large batchA2
    const alloc3 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA2Id,
        allocatedPoisha: "60000",
        idempotencyKey: `alloc3-idem-${runId}`,
      },
    });
    assert.equal(alloc3.res.status, 201);

    // 4. Over-allocation (receiptA1 now has 0 remaining) rejected with 409
    const overReceipt = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchAConc1Id,
        allocatedPoisha: "1000",
        idempotencyKey: `over-rcpt-${runId}`,
      },
    });
    assert.equal(overReceipt.res.status, 409);
    assert.equal(
      (overReceipt.json?.error as { code?: string })?.code,
      "RECEIPT_OVER_ALLOCATION",
    );

    // Over-allocation on batchA1 (45,000 remaining, trying 50,000 from receiptA3) -> 409
    const overBatch = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptA3Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "50000",
        idempotencyKey: `over-batch-${runId}`,
      },
    });
    assert.equal(overBatch.res.status, 409);
    assert.equal(
      (overBatch.json?.error as { code?: string })?.code,
      "BATCH_OVER_ALLOCATION",
    );

    // Cross-courier & non-positive batch & cross-tenant allocation rejected
    const crossCourier = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptA3Id,
        settlementBatchId: batchACourier2Id,
        allocatedPoisha: "1000",
        idempotencyKey: `xcour-${runId}`,
      },
    });
    assert.equal(crossCourier.res.status, 409);
    assert.equal((crossCourier.json?.error as { code?: string })?.code, "COURIER_MISMATCH");

    const nonPosBatch = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptA3Id,
        settlementBatchId: batchANegId,
        allocatedPoisha: "1000",
        idempotencyKey: `nonpos-${runId}`,
      },
    });
    assert.equal(nonPosBatch.res.status, 409);
    assert.equal(
      (nonPosBatch.json?.error as { code?: string })?.code,
      "BATCH_NON_POSITIVE_SETTLEMENT",
    );

    const crossTenantAlloc = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptA3Id,
        settlementBatchId: batchB1Id,
        allocatedPoisha: "1000",
        idempotencyKey: `xtenant-${runId}`,
      },
    });
    assert.equal(crossTenantAlloc.res.status, 404);

    // 5. Verify GET /api/settlements and GET /api/dashboard/summary exact bigint totals
    //    (ZERO double-counting despite 2 items + 2 allocations on batchA1, and exact >MAX_SAFE_INTEGER precision!)
    const settlementsRes = await apiFetch("/api/settlements?limit=50", { jar: ownerA.jar });
    assert.equal(settlementsRes.res.status, 200);
    const settlements = (settlementsRes.json?.data as {
      items: Array<Record<string, unknown>>;
    }).items;

    const sBatch1 = settlements.find((b) => b.id === batchA1Id)!;
    assert.equal(sBatch1.expectedSettlementPoisha, "130000"); // (150k - 10k) + (0 - 10k) — NOT doubled by 2 allocations!
    assert.equal(sBatch1.courierReportedSettlementPoisha, "135000");
    assert.equal(sBatch1.confirmedReceiptsPoisha, "90000"); // 40k + 50k — NOT doubled by 2 items!
    assert.equal(sBatch1.awaitingConfirmationPoisha, "45000");
    assert.equal(sBatch1.signedSettlementVariancePoisha, "-5000");

    const sBatch2 = settlements.find((b) => b.id === batchA2Id)!;
    const expectedLarge = (LARGE_COD_POISHA - BigInt(10_000)).toString();
    assert.equal(sBatch2.expectedSettlementPoisha, expectedLarge);
    assert.equal(sBatch2.courierReportedSettlementPoisha, expectedLarge);
    assert.equal(sBatch2.confirmedReceiptsPoisha, "60000");
    assert.equal(
      sBatch2.awaitingConfirmationPoisha,
      (LARGE_COD_POISHA - BigInt(10_000) - BigInt(60_000)).toString(),
    );

    const sBatchNeg = settlements.find((b) => b.id === batchANegId)!;
    assert.equal(sBatchNeg.awaitingConfirmationPoisha, null);

    // Verify GET /api/dashboard/summary exact totals
    const summaryRes = await apiFetch("/api/dashboard/summary", { jar: ownerA.jar });
    assert.equal(summaryRes.res.status, 200);
    const fin = (summaryRes.json?.data as { financial: Record<string, unknown> }).financial;
    const expectedSumAll = BigInt(130_000) + (LARGE_COD_POISHA - BigInt(10_000));
    assert.equal(fin.expectedSettlementPoisha, expectedSumAll.toString());
    assert.equal(fin.allocatedToSettlementsPoisha, "150000"); // 40k + 50k + 60k
    assert.equal(fin.recordedReceiptsPoisha, "550000"); // 100k + 50k + 200k + 100k + 100k
    assert.equal(fin.unallocatedReceiptBalancePoisha, "400000");
  });

  // =========================================================================
  // API-7: Durable Idempotency Replay, Conflict & Concurrent HTTP Races
  // =========================================================================
  test("API-7: durable idempotency replay, payload conflict (409), concurrent duplicate requests, and concurrent over-allocation", async () => {
    const replayKey = `alloc1-idem-${runId}`;

    // 1. Exact replay of alloc1 -> 200 OK + Idempotency-Replayed: true + exact same IDs
    const replay = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "40000",
        idempotencyKey: replayKey,
      },
    });
    assert.equal(replay.res.status, 200);
    assert.equal(replay.res.headers.get("idempotency-replayed"), "true");
    const replayAlloc = (replay.json?.data as { allocation: { allocationId: string; idempotentReplay: boolean } }).allocation;
    assert.equal(replayAlloc.idempotentReplay, true);

    // 2. Reusing same idempotency key with DIFFERENT amount -> 409 IDEMPOTENCY_KEY_CONFLICT
    const conflict = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptA1Id,
        settlementBatchId: batchA1Id,
        allocatedPoisha: "45000",
        idempotencyKey: replayKey,
      },
    });
    assert.equal(conflict.res.status, 409);
    assert.equal(
      (conflict.json?.error as { code?: string })?.code,
      "IDEMPOTENCY_KEY_CONFLICT",
    );

    // 3. Concurrent identical duplicate requests with a brand-new idempotency key -> 1 allocation created, both succeed with same ID!
    const concurrentDupKey = `conc-dup-${runId}`;
    const [dup1, dup2] = await Promise.all([
      apiFetch("/api/receipt-allocations", {
        method: "POST",
        jar: financeA.jar,
        body: {
          receiptId: receiptA3Id,
          settlementBatchId: batchA1Id,
          allocatedPoisha: "20000",
          idempotencyKey: concurrentDupKey,
        },
      }),
      apiFetch("/api/receipt-allocations", {
        method: "POST",
        jar: financeA.jar,
        body: {
          receiptId: receiptA3Id,
          settlementBatchId: batchA1Id,
          allocatedPoisha: "20000",
          idempotencyKey: concurrentDupKey,
        },
      }),
    ]);

    const dupStatuses = [dup1.res.status, dup2.res.status].sort();
    assert.deepEqual(dupStatuses, [200, 201], "One request creates (201) and concurrent identical request replays (200)");
    const id1 = (dup1.json?.data as { allocation: { allocationId: string } }).allocation.allocationId;
    const id2 = (dup2.json?.data as { allocation: { allocationId: string } }).allocation.allocationId;
    assert.equal(id1, id2, "Concurrent identical requests must return the exact same allocationId");

    // Verify exactly 1 DB allocation and 1 audit log exist for that allocationId
    const check = await appPool.connect();
    try {
      await check.query("BEGIN");
      await check.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const aCnt = await check.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.receipt_allocations WHERE id = $1",
        [id1],
      );
      const lCnt = await check.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.audit_logs WHERE entity_id = $1 AND action = 'RECEIPT_ALLOCATED'",
        [id1],
      );
      assert.equal(aCnt.rows[0]?.cnt, 1);
      assert.equal(lCnt.rows[0]?.cnt, 1);
      await check.query("COMMIT");
    } finally {
      check.release();
    }

    // 4. Concurrent over-allocation via HTTP: two BDT 700 allocations against one BDT 1,000 receipt -> exactly 1 succeeds (201), 1 fails (409)!
    const [race1, race2] = await Promise.all([
      apiFetch("/api/receipt-allocations", {
        method: "POST",
        jar: financeA.jar,
        body: {
          receiptId: receiptAConcId,
          settlementBatchId: batchAConc1Id,
          allocatedPoisha: "70000",
          idempotencyKey: `conc-over-1-${runId}`,
        },
      }),
      apiFetch("/api/receipt-allocations", {
        method: "POST",
        jar: ownerA.jar,
        body: {
          receiptId: receiptAConcId,
          settlementBatchId: batchAConc2Id,
          allocatedPoisha: "70000",
          idempotencyKey: `conc-over-2-${runId}`,
        },
      }),
    ]);

    const raceStatuses = [race1.res.status, race2.res.status].sort();
    assert.deepEqual(raceStatuses, [201, 409], "Exactly one concurrent BDT 700 allocation on BDT 1000 receipt must succeed");
  });

  // =========================================================================
  // API-8: Concurrent Permission Change, DB Privilege Boundaries & Pooled Isolation
  // =========================================================================
  test("API-8: concurrent role demotion coordinates cleanly with allocation, direct writes stay blocked, and pooled context never leaks", async () => {
    // 1. Concurrent OWNER demoting financeDemoteA (FINANCE -> VIEWER) racing financeDemoteA allocating via HTTP
    const [demoteRes, allocRes] = await Promise.all([
      apiFetch(`/api/team/members/${financeDemoteMembershipId}`, {
        method: "POST",
        jar: ownerA.jar,
        body: { action: "CHANGE_ROLE", newRole: "VIEWER" },
      }),
      apiFetch("/api/receipt-allocations", {
        method: "POST",
        jar: financeDemoteA.jar,
        body: {
          receiptId: receiptADemoteId,
          settlementBatchId: batchADemoteId,
          allocatedPoisha: "10000",
          idempotencyKey: `demote-race-${runId}`,
        },
      }),
    ]);

    assert.equal(demoteRes.res.status, 200, "Role demotion must succeed");
    assert.ok(
      allocRes.res.status === 201 || allocRes.res.status === 403,
      `Allocation racing demotion must either cleanly commit before demotion (201) or fail closed after (403); got ${allocRes.res.status}`,
    );

    // Immediately after demotion to VIEWER, any new allocation attempt MUST fail with 403!
    const afterDemote = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeDemoteA.jar,
      body: {
        receiptId: receiptADemoteId,
        settlementBatchId: batchAConc2Id,
        allocatedPoisha: "1000",
        idempotencyKey: `after-demote-${runId}`,
      },
    });
    assert.equal(afterDemote.res.status, 403);

    // 2. Direct financial table writes remain blocked for clearcod_app; clearcod_auth blocked from gateway
    const appClient = await appPool.connect();
    try {
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await appClient.query("SAVEPOINT sp_dml");
      await assert.rejects(
        () =>
          appClient.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 1000, $4)`,
            [orgAId, receiptADemoteId, batchADemoteId, ownerA.domainUserId!],
          ),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
      await appClient.query("ROLLBACK TO SAVEPOINT sp_dml");
      await appClient.query("COMMIT");
    } finally {
      appClient.release();
    }

    await assert.rejects(
      () =>
        authClient.query(
          "SELECT * FROM public.app_allocate_receipt_to_batch($1, $2, $3, $4, $5, $6, $7)",
          [ownerA.authUserId, orgAId, receiptADemoteId, batchADemoteId, "1000", "auth-blk", "auth-blk-key"],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );

    // 3. Single-slot pooled tenant context isolation check
    const singlePool = new Pool({
      connectionString: assertSafeDevUrl(process.env.DATABASE_URL ?? "", "DATABASE_URL").toString(),
      max: 1,
    });
    try {
      const c1 = await singlePool.connect();
      try {
        await c1.query("BEGIN");
        await c1.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
        const r1 = await c1.query<{ cnt: number }>("SELECT count(*)::int AS cnt FROM public.orders");
        assert.equal(r1.rows[0]?.cnt, 3);
        await c1.query("COMMIT");
      } finally {
        c1.release();
      }
      const c2 = await singlePool.connect();
      try {
        const r2 = await c2.query<{ cnt: number }>("SELECT count(*)::int AS cnt FROM public.orders");
        assert.equal(r2.rows[0]?.cnt, 0, "Pooled connection reuse must not leak tenant context");
      } finally {
        c2.release();
      }
    } finally {
      await singlePool.end().catch(() => {});
    }

    // Suppress unused variable warnings cleanly
    assert.ok(receiptB1Id);
    assert.ok(randomUUID());
  });
});
