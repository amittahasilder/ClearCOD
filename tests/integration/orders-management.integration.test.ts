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

describe("ClearCOD Step 07C — Live Orders Management API, Gateway, RBAC & Concurrency Suite", () => {
  const runId = `ord-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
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

  async function registerVerifyAndLogin(tag: string): Promise<{
    email: string;
    password: string;
    jar: CookieJar;
    authUserId: string;
    domainUserId: string;
  }> {
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const email = `${tag}.${runId}@synthetic.clearcod.invalid`;
    const password = `OrdPass!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();

    const signUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `Orders ${tag}`, email, password },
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
    assert.ok(emails.length > 0, `Expected verification email for ${email}`);
    const verifyUrl = extractUrlFromText(
      emails[emails.length - 1]!.text,
      "/api/auth/verify-email",
    );
    const verRes = await fetch(verifyUrl, { redirect: "manual" });
    assert.ok(
      verRes.status >= 200 && verRes.status < 400,
      `Email verification failed (${verRes.status})`,
    );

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
    assert.ok(
      profRes.res.status === 200 || profRes.res.status === 201,
      `Profile setup failed for ${tag}`,
    );

    const domRow = await ownerClient.query<{ id: string }>(
      `SELECT id FROM public.users WHERE auth_user_id = $1`,
      [authUserId],
    );
    assert.ok(domRow.rows[0]?.id, `Domain user mapping missing for ${tag}`);

    return {
      email,
      password,
      jar,
      authUserId,
      domainUserId: domRow.rows[0]!.id,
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
    assert.equal(
      res.res.status,
      201,
      `Org onboarding failed: ${JSON.stringify(res.json)}`,
    );
    const orgId = (res.json?.organization as { id?: string })?.id;
    assert.ok(orgId, "Expected organization id");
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

  let ownerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let adminA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let opsA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let opsDemoteA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let financeA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let viewerA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let suspendedA!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;
  let ownerB!: Awaited<ReturnType<typeof registerVerifyAndLogin>>;

  let orgAId = "";
  let orgBId = "";
  let opsDemoteMembershipId = "";

  let linkedOrderId = "";
  let linkedOrderRef = "";
  let linkedShipmentId = "";
  let linkedBatchId = "";
  let orgAOrderId = "";
  let orgAOrderRef = "";

  const LARGE_COD_POISHA = BigInt("900719925474099905");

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

    // Verify local Next.js server is reachable
    const health = await fetch(`${APP_BASE_URL}/`, { redirect: "manual" });
    assert.equal(
      health.status,
      200,
      `Local server must be running at ${APP_BASE_URL}`,
    );

    if (existsSync(CAPTURE_FILE)) {
      writeFileSync(CAPTURE_FILE, "", "utf8");
    }

    // Create Org A with all 5 roles + a demote-target OPS member + suspended OPS member, plus Org B
    ownerA = await registerVerifyAndLogin("owner-a");
    adminA = await registerVerifyAndLogin("admin-a");
    opsA = await registerVerifyAndLogin("ops-a");
    opsDemoteA = await registerVerifyAndLogin("ops-dem");
    financeA = await registerVerifyAndLogin("fin-a");
    viewerA = await registerVerifyAndLogin("view-a");
    suspendedA = await registerVerifyAndLogin("susp-a");
    ownerB = await registerVerifyAndLogin("owner-b");

    orgAId = await createOrganization(ownerA.jar, `Orders Org A ${runId}`);
    orgBId = await createOrganization(ownerB.jar, `Orders Org B ${runId}`);

    await addMemberDirectly(orgAId, adminA, "ADMIN");
    await addMemberDirectly(orgAId, opsA, "OPERATIONS");
    opsDemoteMembershipId = await addMemberDirectly(
      orgAId,
      opsDemoteA,
      "OPERATIONS",
    );
    await addMemberDirectly(orgAId, financeA, "FINANCE");
    await addMemberDirectly(orgAId, viewerA, "VIEWER");
    await addMemberDirectly(
      orgAId,
      suspendedA,
      "OPERATIONS",
      "SUSPENDED",
    );

    // Seed a synthetic shipment-linked & settlement-linked order in Org A via ownerClient
    linkedOrderRef = `ORD-LINKED-${runId}`;
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        "SELECT set_config('app.current_org_id', $1, true)",
        [orgAId],
      );

      const cRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'Synthetic Orders Courier') RETURNING id`,
        [orgAId, `OC-${runId}`],
      );
      const courierId = cRes.rows[0]!.id;

      const oRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.orders (
           organization_id, external_order_ref, order_date,
           expected_cod_poisha, order_status, customer_name, notes
         ) VALUES ($1, $2, '2026-11-25', '250000', 'OPEN', 'Linked Customer', 'Initial note')
         RETURNING id`,
        [orgAId, linkedOrderRef],
      );
      linkedOrderId = oRes.rows[0]!.id;

      const sRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.shipments (
           organization_id, order_id, courier_id, consignment_id, status,
           dispatch_date, status_date, cod_collected_poisha, delivery_charge_poisha
         ) VALUES ($1, $2, $3, $4, 'DELIVERED', '2026-11-26', '2026-11-26', 250000, 12000)
         RETURNING id`,
        [orgAId, linkedOrderId, courierId, `CN-LINK-${runId}`],
      );
      linkedShipmentId = sRes.rows[0]!.id;

      const bRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-20', '2026-11-28', '2026-11-29', 238000, 'OPEN')
         RETURNING id`,
        [orgAId, courierId, `STMT-LINK-${runId}`],
      );
      linkedBatchId = bRes.rows[0]!.id;

      await ownerClient.query(
        `INSERT INTO public.settlement_items (
           organization_id, settlement_batch_id, shipment_id,
           expected_cod_poisha, expected_delivery_charge_poisha, expected_return_charge_poisha
         ) VALUES ($1, $2, $3, 250000, 12000, 0)`,
        [orgAId, linkedBatchId, linkedShipmentId],
      );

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
  // ORD-1: Auth, CSRF, 5-Role Permission Matrix, Suspension & Method Guards
  // =========================================================================
  test("ORD-1: enforces authentication, CSRF origin checks, 5-role RBAC matrix, suspended denial, and 405 method guards", async () => {
    // 1. Unauthenticated requests -> 401
    assert.equal((await apiFetch("/api/orders")).res.status, 401);
    assert.equal(
      (
        await apiFetch("/api/orders", {
          method: "POST",
          body: {
            externalOrderRef: `UNAUTH-${runId}`,
            orderDate: "2026-11-29",
            expectedCodPoisha: "10000",
            idempotencyKey: `unauth-key-${runId}`,
          },
        })
      ).res.status,
      401,
    );
    assert.equal((await apiFetch(`/api/orders/${linkedOrderId}`)).res.status, 401);

    // 2. Cross-origin CSRF blocked -> 403 INVALID_ORIGIN
    const csrfRes = await apiFetch("/api/orders", {
      method: "POST",
      jar: opsA.jar,
      origin: "https://evil.example",
      body: {
        externalOrderRef: `CSRF-${runId}`,
        orderDate: "2026-11-29",
        expectedCodPoisha: "10000",
        idempotencyKey: `csrf-key-${runId}`,
      },
    });
    assert.equal(csrfRes.res.status, 403);
    assert.equal((csrfRes.json?.error as { code?: string })?.code, "INVALID_ORIGIN");

    // 3. All 5 active roles can READ orders (GET /api/orders & GET /api/orders/[id])
    for (const [label, user] of [
      ["OWNER", ownerA],
      ["ADMIN", adminA],
      ["OPERATIONS", opsA],
      ["FINANCE", financeA],
      ["VIEWER", viewerA],
    ] as const) {
      const list = await apiFetch("/api/orders", { jar: user.jar });
      assert.equal(list.res.status, 200, `${label} should read /api/orders`);
      const detail = await apiFetch(`/api/orders/${linkedOrderId}`, { jar: user.jar });
      assert.equal(detail.res.status, 200, `${label} should read /api/orders/[id]`);
    }

    // 4. OWNER, ADMIN, OPERATIONS can CREATE; FINANCE & VIEWER get 403
    for (const [label, user] of [
      ["OWNER", ownerA],
      ["ADMIN", adminA],
      ["OPERATIONS", opsA],
    ] as const) {
      const created = await apiFetch("/api/orders", {
        method: "POST",
        jar: user.jar,
        body: {
          externalOrderRef: `RBAC-${label}-${runId}`,
          orderDate: "2026-11-29",
          expectedCodPoisha: "125000",
          customerName: `${label} Customer`,
          idempotencyKey: `rbac-create-${label}-${runId}`,
        },
      });
      assert.equal(
        created.res.status,
        201,
        `${label} should create orders: ${JSON.stringify(created.json)}`,
      );
      if (label === "OPERATIONS") {
        orgAOrderId = (created.json?.data as { order: { id: string } }).order.id;
        orgAOrderRef = `RBAC-${label}-${runId}`;
      }
    }

    for (const [label, user] of [
      ["FINANCE", financeA],
      ["VIEWER", viewerA],
    ] as const) {
      const createDenied = await apiFetch("/api/orders", {
        method: "POST",
        jar: user.jar,
        body: {
          externalOrderRef: `DENY-${label}-${runId}`,
          orderDate: "2026-11-29",
          expectedCodPoisha: "50000",
          idempotencyKey: `deny-create-${label}-${runId}`,
        },
      });
      assert.equal(createDenied.res.status, 403, `${label} must be denied POST /api/orders`);

      const patchDenied = await apiFetch(`/api/orders/${orgAOrderId}`, {
        method: "PATCH",
        jar: user.jar,
        body: { rowVersion: 1, notes: "Unauthorized edit" },
      });
      assert.equal(patchDenied.res.status, 403, `${label} must be denied PATCH /api/orders/[id]`);

      const cancelDenied = await apiFetch(`/api/orders/${orgAOrderId}/cancel`, {
        method: "POST",
        jar: user.jar,
        body: { rowVersion: 1, reason: "Unauthorized cancel" },
      });
      assert.equal(cancelDenied.res.status, 403, `${label} must be denied POST /cancel`);
    }

    // 5. Suspended OPERATIONS member denied both reads and writes
    const suspRead = await apiFetch("/api/orders", { jar: suspendedA.jar });
    assert.equal(suspRead.res.status, 403);
    const suspWrite = await apiFetch("/api/orders", {
      method: "POST",
      jar: suspendedA.jar,
      body: {
        externalOrderRef: `SUSP-${runId}`,
        orderDate: "2026-11-29",
        expectedCodPoisha: "10000",
        idempotencyKey: `susp-create-${runId}`,
      },
    });
    assert.equal(suspWrite.res.status, 403);

    // 6. No permanent DELETE endpoints & unsupported methods -> 405
    assert.equal(
      (await apiFetch("/api/orders", { method: "DELETE", jar: ownerA.jar })).res.status,
      405,
    );
    assert.equal(
      (await apiFetch(`/api/orders/${orgAOrderId}`, { method: "DELETE", jar: ownerA.jar })).res
        .status,
      405,
    );
    assert.equal(
      (await apiFetch(`/api/orders/${orgAOrderId}/cancel`, { method: "GET", jar: ownerA.jar })).res
        .status,
      405,
    );
  });

  // =========================================================================
  // ORD-2: Precision (>MAX_SAFE_INTEGER), Validation, Mass Assignment & List
  // =========================================================================
  test("ORD-2: preserves exact >MAX_SAFE_INTEGER poisha precision, rejects invalid/mass-assignment payloads, and supports search/filter/summary", async () => {
    // 1. Create order with >MAX_SAFE_INTEGER COD poisha
    const largeRef = `ORD-LARGE-${runId}`;
    const createLarge = await apiFetch("/api/orders", {
      method: "POST",
      jar: ownerA.jar,
      headers: { "Idempotency-Key": `large-cod-${runId}` },
      body: {
        externalOrderRef: largeRef,
        orderDate: "2026-11-28",
        expectedCodPoisha: LARGE_COD_POISHA.toString(),
        customerName: "Large Precision Merchant",
        customerPhone: "+880 1711-998877",
        notes: "BigInt precision verification",
      },
    });
    assert.equal(createLarge.res.status, 201);
    const largeOrder = (
      createLarge.json?.data as {
        order: {
          id: string;
          expectedCodPoisha: string;
          expectedCodBdt: string;
          rowVersion: number;
          orderStatus: string;
        };
      }
    ).order;
    assert.equal(largeOrder.expectedCodPoisha, LARGE_COD_POISHA.toString());
    assert.equal(largeOrder.expectedCodBdt, "9007199254740999.05");
    assert.equal(largeOrder.rowVersion, 1);
    assert.equal(largeOrder.orderStatus, "OPEN");

    // Verify exact retrieval via GET /api/orders/[id] (read-only FINANCE sees write flags=false, OPERATIONS sees true)
    const getLarge = await apiFetch(`/api/orders/${largeOrder.id}`, {
      jar: financeA.jar,
    });
    assert.equal(getLarge.res.status, 200);
    const detail = (getLarge.json?.data as { order: Record<string, unknown> }).order;
    assert.equal(detail.expectedCodPoisha, LARGE_COD_POISHA.toString());
    assert.equal(detail.expectedCodBdt, "9007199254740999.05");
    assert.equal(detail.customerName, "Large Precision Merchant");
    assert.equal(detail.canEditFinancialFields, false, "FINANCE cannot edit financial fields");
    assert.equal(detail.canCancel, false, "FINANCE cannot cancel orders");
    assert.equal(detail.canEditOrder, false, "FINANCE role should see canEditOrder=false");

    const getLargeOps = await apiFetch(`/api/orders/${largeOrder.id}`, {
      jar: opsA.jar,
    });
    assert.equal(getLargeOps.res.status, 200);
    const detailOps = (getLargeOps.json?.data as { order: Record<string, unknown> }).order;
    assert.equal(detailOps.canEditOrder, true);
    assert.equal(detailOps.canEditFinancialFields, true);
    assert.equal(detailOps.canCancel, true);

    // 2. Reject invalid COD values (float, negative, decimal string, overflow) & bad date
    for (const badBody of [
      {
        externalOrderRef: `BAD-1-${runId}`,
        orderDate: "2026-11-29",
        expectedCodPoisha: 1500.5,
        idempotencyKey: `bad1-${runId}`,
      },
      {
        externalOrderRef: `BAD-2-${runId}`,
        orderDate: "2026-11-29",
        expectedCodPoisha: "-100",
        idempotencyKey: `bad2-${runId}`,
      },
      {
        externalOrderRef: `BAD-3-${runId}`,
        orderDate: "2026-11-29",
        expectedCodPoisha: "99999999999999999999999",
        idempotencyKey: `bad3-${runId}`,
      },
      {
        externalOrderRef: `BAD-4-${runId}`,
        orderDate: "2026-02-30",
        expectedCodPoisha: "10000",
        idempotencyKey: `bad4-${runId}`,
      },
    ]) {
      const r = await apiFetch("/api/orders", {
        method: "POST",
        jar: opsA.jar,
        body: badBody,
      });
      assert.equal(r.res.status, 400, `Expected 400 for invalid body`);
    }

    // 3. Reject mass assignment & client-supplied tenant/user/status spoofing
    for (const spoofed of [
      { organizationId: orgBId },
      { createdByUserId: ownerB.domainUserId },
      { orderStatus: "FULFILLED" },
      { rowVersion: 99 },
      { role: "OWNER" },
    ]) {
      const r = await apiFetch("/api/orders", {
        method: "POST",
        jar: opsA.jar,
        body: {
          externalOrderRef: `SPOOF-${runId}`,
          orderDate: "2026-11-29",
          expectedCodPoisha: "10000",
          idempotencyKey: `spoof-${runId}-${randomBytes(3).toString("hex")}`,
          ...spoofed,
        },
      });
      assert.equal(r.res.status, 400, `Expected 400 for mass-assigned ${Object.keys(spoofed)[0]}`);
    }

    // 4. List filtering, search, pagination, and summary counts
    const listRes = await apiFetch(
      `/api/orders?search=${encodeURIComponent(largeRef)}&status=OPEN&dateFrom=2026-11-28&dateTo=2026-11-28&sortBy=expectedCodPoisha&sortDir=desc`,
      { jar: opsA.jar },
    );
    assert.equal(listRes.res.status, 200);
    const listData = listRes.json?.data as {
      items: Array<{ id: string; externalOrderRef: string }>;
      summary: { totalCount: number; openCount: number; fulfilledCount: number; cancelledCount: number };
    };
    assert.equal(listData.items.length, 1);
    assert.equal(listData.items[0]!.id, largeOrder.id);
    assert.ok(listData.summary.totalCount >= 5);
    assert.equal(
      listData.summary.totalCount,
      listData.summary.openCount + listData.summary.fulfilledCount + listData.summary.cancelledCount,
    );
  });

  // =========================================================================
  // ORD-3: Optimistic Concurrency (rowVersion) & Status Lifecycle Enforcement
  // =========================================================================
  test("ORD-3: enforces rowVersion optimistic locking, valid lifecycle transitions, fulfilled locks, and cancelled immutability", async () => {
    // Create a fresh order to exercise edits -> FULFILLED
    const c1 = await apiFetch("/api/orders", {
      method: "POST",
      jar: opsA.jar,
      body: {
        externalOrderRef: `LIFE-FUL-${runId}`,
        orderDate: "2026-11-27",
        expectedCodPoisha: "180000",
        customerName: "Original Name",
        notes: "Initial",
        idempotencyKey: `life-ful-${runId}`,
      },
    });
    assert.equal(c1.res.status, 201);
    const order1 = (c1.json?.data as { order: { id: string; rowVersion: number } }).order;
    assert.equal(order1.rowVersion, 1);

    // 1. Valid PATCH while OPEN (edits COD + customerName + notes -> rowVersion becomes 2)
    const p1 = await apiFetch(`/api/orders/${order1.id}`, {
      method: "PATCH",
      jar: adminA.jar,
      body: {
        rowVersion: 1,
        expectedCodPoisha: "195000",
        customerName: "Updated Name",
        notes: "Confirmed price",
      },
    });
    assert.equal(p1.res.status, 200);
    const updated1 = (
      p1.json?.data as { order: { rowVersion: number; expectedCodPoisha: string; customerName: string } }
    ).order;
    assert.equal(updated1.rowVersion, 2);
    assert.equal(updated1.expectedCodPoisha, "195000");
    assert.equal(updated1.customerName, "Updated Name");

    // 2. Stale rowVersion (1) rejected -> 409 STALE_ORDER_VERSION
    const stale = await apiFetch(`/api/orders/${order1.id}`, {
      method: "PATCH",
      jar: opsA.jar,
      body: { rowVersion: 1, notes: "Stale overwrite attempt" },
    });
    assert.equal(stale.res.status, 409);
    assert.equal((stale.json?.error as { code?: string })?.code, "STALE_ORDER_VERSION");

    // 3. Transition OPEN -> FULFILLED (rowVersion 2 -> 3)
    const fulfill = await apiFetch(`/api/orders/${order1.id}`, {
      method: "PATCH",
      jar: opsA.jar,
      body: { rowVersion: 2, orderStatus: "FULFILLED" },
    });
    assert.equal(fulfill.res.status, 200);
    const fulfilledOrder = (
      fulfill.json?.data as { order: { orderStatus: string; rowVersion: number } }
    ).order;
    assert.equal(fulfilledOrder.orderStatus, "FULFILLED");
    assert.equal(fulfilledOrder.rowVersion, 3);

    // 4. Editing COD on FULFILLED order blocked -> 409 ORDER_FULFILLED_FIELDS_LOCKED
    const codOnFulfilled = await apiFetch(`/api/orders/${order1.id}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 3, expectedCodPoisha: "200000" },
    });
    assert.equal(codOnFulfilled.res.status, 409);
    assert.equal(
      (codOnFulfilled.json?.error as { code?: string })?.code,
      "ORDER_FULFILLED_FIELDS_LOCKED",
    );

    // 5. Invalid transition FULFILLED -> OPEN blocked -> 409 INVALID_ORDER_STATUS_TRANSITION
    const reopenFulfilled = await apiFetch(`/api/orders/${order1.id}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 3, orderStatus: "OPEN" },
    });
    assert.equal(reopenFulfilled.res.status, 409);
    assert.equal(
      (reopenFulfilled.json?.error as { code?: string })?.code,
      "INVALID_ORDER_STATUS_TRANSITION",
    );

    // 6. Cancelling FULFILLED order blocked -> 409 INVALID_ORDER_STATUS_TRANSITION
    const cancelFulfilled = await apiFetch(`/api/orders/${order1.id}/cancel`, {
      method: "POST",
      jar: ownerA.jar,
      body: { rowVersion: 3, reason: "Cannot cancel fulfilled" },
    });
    assert.equal(cancelFulfilled.res.status, 409);
    assert.equal(
      (cancelFulfilled.json?.error as { code?: string })?.code,
      "INVALID_ORDER_STATUS_TRANSITION",
    );

    // 7. Operational notes update on FULFILLED order is still permitted (rowVersion 3 -> 4)
    const noteOnFulfilled = await apiFetch(`/api/orders/${order1.id}`, {
      method: "PATCH",
      jar: opsA.jar,
      body: { rowVersion: 3, notes: "Post-fulfillment memo" },
    });
    assert.equal(noteOnFulfilled.res.status, 200);
    assert.equal(
      (noteOnFulfilled.json?.data as { order: { rowVersion: number } }).order.rowVersion,
      4,
    );

    // 8. Create second order and cancel it (OPEN -> CANCELLED)
    const c2 = await apiFetch("/api/orders", {
      method: "POST",
      jar: opsA.jar,
      body: {
        externalOrderRef: `LIFE-CAN-${runId}`,
        orderDate: "2026-11-27",
        expectedCodPoisha: "75000",
        idempotencyKey: `life-can-${runId}`,
      },
    });
    assert.equal(c2.res.status, 201);
    const order2Id = (c2.json?.data as { order: { id: string } }).order.id;

    // Stale cancel version rejected
    const staleCancel = await apiFetch(`/api/orders/${order2Id}/cancel`, {
      method: "POST",
      jar: opsA.jar,
      body: { rowVersion: 9, reason: "Wrong version" },
    });
    assert.equal(staleCancel.res.status, 409);
    assert.equal((staleCancel.json?.error as { code?: string })?.code, "STALE_ORDER_VERSION");

    // Valid cancel succeeds -> rowVersion becomes 2, orderStatus = CANCELLED
    const doCancel = await apiFetch(`/api/orders/${order2Id}/cancel`, {
      method: "POST",
      jar: opsA.jar,
      body: { rowVersion: 1, reason: "Buyer changed mind" },
    });
    assert.equal(doCancel.res.status, 200);
    const cancelData = (
      doCancel.json?.data as {
        cancellation: {
          orderId: string;
          orderStatus: string;
          rowVersion: number;
          auditLogId: string;
        };
      }
    ).cancellation;
    assert.equal(cancelData.orderId, order2Id);
    assert.equal(cancelData.orderStatus, "CANCELLED");
    assert.equal(cancelData.rowVersion, 2);
    assert.ok(cancelData.auditLogId);

    // Editing or reopening CANCELLED order blocked -> 409 ORDER_CANCELLED_IMMUTABLE
    const editCancelled = await apiFetch(`/api/orders/${order2Id}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 2, notes: "Should fail" },
    });
    assert.equal(editCancelled.res.status, 409);
    assert.equal(
      (editCancelled.json?.error as { code?: string })?.code,
      "ORDER_CANCELLED_IMMUTABLE",
    );

    const reopenCancelled = await apiFetch(`/api/orders/${order2Id}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 2, orderStatus: "OPEN" },
    });
    assert.equal(reopenCancelled.res.status, 409);
  });

  // =========================================================================
  // ORD-4: Duplicate Ref Prevention, Durable Idempotency & Concurrent Races
  // =========================================================================
  test("ORD-4: blocks case-insensitive duplicate refs, replays idempotent creates cleanly, detects conflicts, and handles concurrent races", async () => {
    const dupRef = `ORD-DUP-${runId}`;
    const idemKey = `idem-dup-${runId}`;

    // 1. First create -> 201
    const first = await apiFetch("/api/orders", {
      method: "POST",
      jar: opsA.jar,
      body: {
        externalOrderRef: dupRef,
        orderDate: "2026-11-29",
        expectedCodPoisha: "140000",
        customerName: "Idem Customer",
        idempotencyKey: idemKey,
      },
    });
    assert.equal(first.res.status, 201);
    const firstData = first.json?.data as {
      order: { id: string };
      auditLogId: string;
      idempotentReplay: boolean;
    };
    assert.equal(firstData.idempotentReplay, false);

    // 2. Exact replay with same idempotencyKey -> 200 + Idempotency-Replayed: true + exact same IDs
    const replay = await apiFetch("/api/orders", {
      method: "POST",
      jar: opsA.jar,
      body: {
        externalOrderRef: dupRef,
        orderDate: "2026-11-29",
        expectedCodPoisha: "140000",
        customerName: "Idem Customer",
        idempotencyKey: idemKey,
      },
    });
    assert.equal(replay.res.status, 200);
    assert.equal(replay.res.headers.get("idempotency-replayed"), "true");
    const replayData = replay.json?.data as {
      order: { id: string };
      auditLogId: string;
      idempotentReplay: boolean;
    };
    assert.equal(replayData.idempotentReplay, true);
    assert.equal(replayData.order.id, firstData.order.id);
    assert.equal(replayData.auditLogId, firstData.auditLogId);

    // 3. Same idempotencyKey with different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const conflict = await apiFetch("/api/orders", {
      method: "POST",
      jar: opsA.jar,
      body: {
        externalOrderRef: dupRef,
        orderDate: "2026-11-29",
        expectedCodPoisha: "999999",
        customerName: "Idem Customer",
        idempotencyKey: idemKey,
      },
    });
    assert.equal(conflict.res.status, 409);
    assert.equal(
      (conflict.json?.error as { code?: string })?.code,
      "IDEMPOTENCY_KEY_CONFLICT",
    );

    // 4. Case-insensitive + whitespace duplicate ref with DIFFERENT idempotency key -> 409 DUPLICATE_ORDER_REF
    const caseDup = await apiFetch("/api/orders", {
      method: "POST",
      jar: adminA.jar,
      body: {
        externalOrderRef: `  ${dupRef.toLowerCase()}  `,
        orderDate: "2026-11-29",
        expectedCodPoisha: "140000",
        idempotencyKey: `idem-dup-diff-${runId}`,
      },
    });
    assert.equal(caseDup.res.status, 409);
    assert.equal((caseDup.json?.error as { code?: string })?.code, "DUPLICATE_ORDER_REF");

    // 5. Concurrent identical create requests with same idempotencyKey -> 1 order, 1 audit log
    const concSameKey = `conc-same-${runId}`;
    const concSameRef = `ORD-CONC-SAME-${runId}`;
    const sameResults = await Promise.all(
      Array.from({ length: 4 }, () =>
        apiFetch("/api/orders", {
          method: "POST",
          jar: opsA.jar,
          body: {
            externalOrderRef: concSameRef,
            orderDate: "2026-11-29",
            expectedCodPoisha: "88000",
            idempotencyKey: concSameKey,
          },
        }),
      ),
    );
    const okSame = sameResults.filter((r) => r.res.status === 201 || r.res.status === 200);
    assert.equal(okSame.length, 4, "All identical idempotent concurrent retries should succeed");
    const uniqueIds = new Set(
      okSame.map((r) => (r.json?.data as { order: { id: string } }).order.id),
    );
    assert.equal(uniqueIds.size, 1, "Concurrent identical retries must produce exactly 1 order");

    const concOrderId = [...uniqueIds][0]!;
    const auditCount = await ownerClient.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.audit_logs
       WHERE organization_id = $1 AND entity_id = $2 AND action = 'ORDER_CREATED'`,
      [orgAId, concOrderId],
    );
    assert.equal(auditCount.rows[0]!.cnt, "1", "Must emit exactly 1 ORDER_CREATED audit row");

    // 6. Concurrent different-key requests racing the SAME externalOrderRef -> exactly 1 succeeds (201), others fail (409)
    const raceRef = `ORD-RACE-REF-${runId}`;
    const raceResults = await Promise.all(
      [1, 2, 3].map((idx) =>
        apiFetch("/api/orders", {
          method: "POST",
          jar: ownerA.jar,
          body: {
            externalOrderRef: idx % 2 === 0 ? raceRef.toLowerCase() : raceRef,
            orderDate: "2026-11-29",
            expectedCodPoisha: "55000",
            idempotencyKey: `conc-race-${idx}-${runId}`,
          },
        }),
      ),
    );
    const raceCreated = raceResults.filter((r) => r.res.status === 201);
    const raceRejected = raceResults.filter((r) => r.res.status === 409);
    assert.equal(raceCreated.length, 1, "Exactly one racing duplicate-ref create may succeed");
    assert.equal(raceRejected.length, 2, "Other racing duplicate-ref creates must return 409");
  });

  // =========================================================================
  // ORD-5: Protection of Orders Linked to Shipments & Settlement Records
  // =========================================================================
  test("ORD-5: protects shipment-linked and settlement-linked orders at both API and DB trigger layers", async () => {
    // 1. Detail view reports linkedShipmentsCount = 1, canEditFinancialFields = false, canCancel = false
    const detailRes = await apiFetch(`/api/orders/${linkedOrderId}`, {
      jar: opsA.jar,
    });
    assert.equal(detailRes.res.status, 200);
    const detail = (
      detailRes.json?.data as {
        order: {
          linkedShipmentsCount: number;
          canEditFinancialFields: boolean;
          canCancel: boolean;
          rowVersion: number;
          linkedShipments: Array<{ id: string; consignmentId: string }>;
        };
      }
    ).order;
    assert.equal(detail.linkedShipmentsCount, 1);
    assert.equal(detail.canEditFinancialFields, false);
    assert.equal(detail.canCancel, false);
    assert.equal(detail.linkedShipments.length, 1);
    assert.equal(detail.linkedShipments[0]!.id, linkedShipmentId);

    // 2. Editing expectedCodPoisha, externalOrderRef, or orderDate on linked order -> 409 ORDER_LINKED_TO_SHIPMENT_LOCKED
    for (const patchBody of [
      { rowVersion: detail.rowVersion, expectedCodPoisha: "300000" },
      { rowVersion: detail.rowVersion, externalOrderRef: `RENAMED-${runId}` },
      { rowVersion: detail.rowVersion, orderDate: "2026-11-20" },
    ]) {
      const blocked = await apiFetch(`/api/orders/${linkedOrderId}`, {
        method: "PATCH",
        jar: ownerA.jar,
        body: patchBody,
      });
      assert.equal(blocked.res.status, 409);
      assert.equal(
        (blocked.json?.error as { code?: string })?.code,
        "ORDER_LINKED_TO_SHIPMENT_LOCKED",
      );
    }

    // 3. Cancelling shipment-linked order -> 409 ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS
    const cancelBlocked = await apiFetch(`/api/orders/${linkedOrderId}/cancel`, {
      method: "POST",
      jar: ownerA.jar,
      body: { rowVersion: detail.rowVersion, reason: "Should be blocked" },
    });
    assert.equal(cancelBlocked.res.status, 409);
    assert.equal(
      (cancelBlocked.json?.error as { code?: string })?.code,
      "ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS",
    );

    // 4. Direct SQL bypass attempt (even as clearcod_owner inside a rolled-back tx) blocked by orders_integrity_trg!
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        "SELECT set_config('app.current_org_id', $1, true)",
        [orgAId],
      );
      await assert.rejects(
        () =>
          ownerClient.query(
            `UPDATE public.orders SET expected_cod_poisha = 999999 WHERE id = $1`,
            [linkedOrderId],
          ),
        /ORDER_LINKED_TO_SHIPMENT_LOCKED/,
      );
    } finally {
      await ownerClient.query("ROLLBACK");
    }

    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        "SELECT set_config('app.current_org_id', $1, true)",
        [orgAId],
      );
      await assert.rejects(
        () =>
          ownerClient.query(
            `UPDATE public.orders SET order_status = 'CANCELLED' WHERE id = $1`,
            [linkedOrderId],
          ),
        /ORDER_CANCELLATION_BLOCKED_BY_SHIPMENTS/,
      );
    } finally {
      await ownerClient.query("ROLLBACK");
    }

    // 5. Operational metadata edit & OPEN -> FULFILLED on shipment-linked order still allowed
    const opsEdit = await apiFetch(`/api/orders/${linkedOrderId}`, {
      method: "PATCH",
      jar: opsA.jar,
      body: {
        rowVersion: detail.rowVersion,
        notes: "Courier dispatched cleanly",
        orderStatus: "FULFILLED",
      },
    });
    assert.equal(opsEdit.res.status, 200);
    const afterOps = (
      opsEdit.json?.data as { order: { orderStatus: string; notes: string; rowVersion: number } }
    ).order;
    assert.equal(afterOps.orderStatus, "FULFILLED");
    assert.equal(afterOps.notes, "Courier dispatched cleanly");
    assert.equal(afterOps.rowVersion, detail.rowVersion + 1);
  });

  // =========================================================================
  // ORD-6: Cross-Tenant Isolation & SSR Page Role Gating
  // =========================================================================
  test("ORD-6: enforces strict cross-tenant isolation across reads/writes and verifies SSR role gating on Orders pages", async () => {
    // 1. Org B cannot read, update, or cancel Org A's order -> 404
    const crossRead = await apiFetch(`/api/orders/${orgAOrderId}`, { jar: ownerB.jar });
    assert.equal(crossRead.res.status, 404);

    const crossPatch = await apiFetch(`/api/orders/${orgAOrderId}`, {
      method: "PATCH",
      jar: ownerB.jar,
      body: { rowVersion: 1, notes: "Cross-tenant tamper" },
    });
    assert.equal(crossPatch.res.status, 404);

    const crossCancel = await apiFetch(`/api/orders/${orgAOrderId}/cancel`, {
      method: "POST",
      jar: ownerB.jar,
      body: { rowVersion: 1, reason: "Cross-tenant cancel" },
    });
    assert.equal(crossCancel.res.status, 404);

    // 2. Org B can use the exact same externalOrderRef as Org A (tenant-scoped uniqueness)
    const orgBCreate = await apiFetch("/api/orders", {
      method: "POST",
      jar: ownerB.jar,
      body: {
        externalOrderRef: orgAOrderRef,
        orderDate: "2026-11-29",
        expectedCodPoisha: "45000",
        idempotencyKey: `orgb-same-ref-${runId}`,
      },
    });
    assert.equal(orgBCreate.res.status, 201);

    // Org B's list contains ONLY Org B's order and zero Org A orders
    const orgBList = await apiFetch("/api/orders", { jar: ownerB.jar });
    assert.equal(orgBList.res.status, 200);
    const orgBItems = (orgBList.json?.data as { items: Array<{ id: string }> }).items;
    assert.equal(orgBItems.length, 1);
    assert.notEqual(orgBItems[0]!.id, orgAOrderId);

    // 3. SSR page checks:
    // - /dashboard/orders accessible to all 5 active roles (200)
    for (const user of [ownerA, opsA, financeA, viewerA]) {
      const pageRes = await fetch(`${APP_BASE_URL}/dashboard/orders`, {
        headers: { cookie: user.jar.header() },
        redirect: "manual",
      });
      assert.equal(pageRes.status, 200, "Authenticated org member should view /dashboard/orders");
    }

    // - /dashboard/orders/new & /edit allowed for OPERATIONS (200), redirected for FINANCE & VIEWER (307)
    const opsNew = await fetch(`${APP_BASE_URL}/dashboard/orders/new`, {
      headers: { cookie: opsA.jar.header() },
      redirect: "manual",
    });
    assert.equal(opsNew.status, 200);

    const opsEditPage = await fetch(
      `${APP_BASE_URL}/dashboard/orders/${orgAOrderId}/edit`,
      {
        headers: { cookie: opsA.jar.header() },
        redirect: "manual",
      },
    );
    assert.equal(opsEditPage.status, 200);

    for (const roUser of [financeA, viewerA]) {
      const roNew = await fetch(`${APP_BASE_URL}/dashboard/orders/new`, {
        headers: { cookie: roUser.jar.header() },
        redirect: "manual",
      });
      assert.equal(roNew.status, 200);
      const roNewHtml = await roNew.text();
      assert.match(roNewHtml, /Access Restricted/i, "Read-only role must see Access Restricted on /new");
      assert.doesNotMatch(roNewHtml, /Create Order/i, "Read-only role must not receive order creation form");

      const roEdit = await fetch(
        `${APP_BASE_URL}/dashboard/orders/${orgAOrderId}/edit`,
        {
          headers: { cookie: roUser.jar.header() },
          redirect: "manual",
        },
      );
      assert.equal(roEdit.status, 200);
      const roEditHtml = await roEdit.text();
      assert.match(roEditHtml, /Access Restricted/i, "Read-only role must see Access Restricted on /edit");
      assert.doesNotMatch(roEditHtml, /Save Changes/i, "Read-only role must not receive order edit form");
    }
  });

  // =========================================================================
  // ORD-7: Concurrent Role Demotion, Audit Completeness & Rollback Atomicity
  // =========================================================================
  test("ORD-7: serializes concurrent permission demotion against order creation, writes atomic audit logs, and leaves zero partial state on rollback", async () => {
    // 1. Race OWNER demoting opsDemoteA (OPERATIONS -> VIEWER) against opsDemoteA creating an order
    const raceRef = `ORD-DEMOTE-RACE-${runId}`;
    const [demoteRes, createRes] = await Promise.all([
      apiFetch(`/api/team/members/${opsDemoteMembershipId}`, {
        method: "POST",
        jar: ownerA.jar,
        body: { action: "CHANGE_ROLE", newRole: "VIEWER" },
      }),
      apiFetch("/api/orders", {
        method: "POST",
        jar: opsDemoteA.jar,
        body: {
          externalOrderRef: raceRef,
          orderDate: "2026-11-29",
          expectedCodPoisha: "33000",
          idempotencyKey: `demote-race-${runId}`,
        },
      }),
    ]);

    assert.equal(demoteRes.res.status, 200, "Role demotion must succeed");
    assert.ok(
      createRes.res.status === 201 || createRes.res.status === 403,
      `Concurrent order create must cleanly either commit before demotion (201) or be denied (403), got ${createRes.res.status}`,
    );

    // After demotion completes, subsequent order writes by opsDemoteA MUST fail with 403
    const afterDemote = await apiFetch("/api/orders", {
      method: "POST",
      jar: opsDemoteA.jar,
      body: {
        externalOrderRef: `ORD-AFTER-DEMOTE-${runId}`,
        orderDate: "2026-11-29",
        expectedCodPoisha: "33000",
        idempotencyKey: `after-demote-${runId}`,
      },
    });
    assert.equal(afterDemote.res.status, 403, "Demoted VIEWER must be blocked from creating orders");

    // 2. Verify atomic ORDER_CREATED, ORDER_UPDATED, ORDER_CANCELLED audit logs exist in Org A
    const auditActions = await ownerClient.query<{ action: string; cnt: string }>(
      `SELECT action, count(*)::text AS cnt
       FROM public.audit_logs
       WHERE organization_id = $1
         AND action IN ('ORDER_CREATED', 'ORDER_UPDATED', 'ORDER_CANCELLED')
       GROUP BY action`,
      [orgAId],
    );
    const actionMap = new Map(auditActions.rows.map((r) => [r.action, Number(r.cnt)]));
    assert.ok((actionMap.get("ORDER_CREATED") ?? 0) >= 1, "Expected ORDER_CREATED audit logs");
    assert.ok((actionMap.get("ORDER_UPDATED") ?? 0) >= 1, "Expected ORDER_UPDATED audit logs");
    assert.ok((actionMap.get("ORDER_CANCELLED") ?? 0) >= 1, "Expected ORDER_CANCELLED audit logs");

    // 3. Transaction rollback leaves zero partial order or audit log
    const rollbackRef = `ORD-ROLLBACK-${runId}`;
    const rollbackKey = `rollback-key-${runId}`;
    let rolledBackOrderId = "";
    let rolledBackAuditId = "";
    const client = await appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const gw = await client.query<{ order_id: string; audit_log_id: string }>(
        `SELECT order_id, audit_log_id
         FROM public.app_create_order($1, $2, $3, '2026-11-29'::date, 10000::bigint, NULL, NULL, '', NULL, $4)`,
        [opsA.authUserId, orgAId, rollbackRef, rollbackKey],
      );
      assert.ok(gw.rows[0]?.order_id);
      assert.ok(gw.rows[0]?.audit_log_id);
      rolledBackOrderId = gw.rows[0]!.order_id;
      rolledBackAuditId = gw.rows[0]!.audit_log_id;
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }

    const leftoverOrder = await ownerClient.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.orders WHERE organization_id = $1 AND (id = $2 OR external_order_ref = $3)`,
      [orgAId, rolledBackOrderId, rollbackRef],
    );
    assert.equal(leftoverOrder.rows[0]!.cnt, "0", "Rolled-back order must not persist");

    const leftoverAudit = await ownerClient.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.audit_logs
       WHERE organization_id = $1 AND (id = $2 OR entity_id = $3)`,
      [orgAId, rolledBackAuditId, rolledBackOrderId],
    );
    assert.equal(leftoverAudit.rows[0]!.cnt, "0", "Rolled-back audit log must not persist");
  });

  // =========================================================================
  // ORD-8: Least-Privilege DB Security, No-Delete Trigger & Pool Isolation
  // =========================================================================
  test("ORD-8: enforces clearcod_app direct DML blocks, orders_no_delete_trg, definer role flags, and pooled RLS isolation", async () => {
    // 1. clearcod_app CANNOT directly INSERT, UPDATE, or DELETE public.orders (42501)
    const appClient = await appPool.connect();
    try {
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);

      await assert.rejects(
        () =>
          appClient.query(
            `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha)
             VALUES ($1, $2, '2026-11-29', 1000)`,
            [orgAId, `DIRECT-INS-${runId}`],
          ),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");

      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () =>
          appClient.query(`UPDATE public.orders SET notes = 'hacked' WHERE id = $1`, [
            orgAOrderId,
          ]),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");

      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () => appClient.query(`DELETE FROM public.orders WHERE id = $1`, [orgAOrderId]),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");

      // Pooled connection without tenant context leaks 0 rows
      const noCtx = await appClient.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.orders`,
      );
      assert.equal(noCtx.rows[0]!.cnt, "0", "Unscoped pooled query must return 0 rows");
    } finally {
      appClient.release();
    }

    // 2. Permanent DELETE on public.orders blocked by orders_no_delete_trg even as clearcod_owner!
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () => ownerClient.query(`DELETE FROM public.orders WHERE id = $1`, [orgAOrderId]),
        /FINANCIAL_DELETE_FORBIDDEN/i,
      );
    } finally {
      await ownerClient.query("ROLLBACK");
    }

    // 3. Verify clearcod_order_definer flags & function ownership + privilege revocations
    const roleMeta = await ownerClient.query<{
      rolname: string;
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
       FROM pg_roles
       WHERE rolname = 'clearcod_order_definer'`,
    );
    assert.equal(roleMeta.rows.length, 1);
    assert.equal(roleMeta.rows[0]!.rolcanlogin, false);
    assert.equal(roleMeta.rows[0]!.rolsuper, false);
    assert.equal(roleMeta.rows[0]!.rolbypassrls, false);

    const fnCheck = await ownerClient.query<{
      proname: string;
      owner_name: string;
      prosecdef: boolean;
      public_exec: boolean;
      auth_exec: boolean;
      app_exec: boolean;
    }>(
      `SELECT
         p.proname,
         pg_get_userbyid(p.proowner) AS owner_name,
         p.prosecdef,
         has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
         has_function_privilege('clearcod_auth', p.oid, 'EXECUTE') AS auth_exec,
         has_function_privilege('clearcod_app', p.oid, 'EXECUTE') AS app_exec
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN (
           'app_create_order',
           'app_update_order',
           'app_cancel_order',
           'enforce_order_mutation_integrity'
         )
       ORDER BY p.proname`,
    );
    assert.equal(fnCheck.rows.length, 4);
    for (const fn of fnCheck.rows) {
      assert.equal(fn.owner_name, "clearcod_order_definer", `${fn.proname} owner mismatch`);
      assert.equal(fn.prosecdef, true, `${fn.proname} must be SECURITY DEFINER`);
      assert.equal(fn.public_exec, false, `PUBLIC must not execute ${fn.proname}`);
      assert.equal(fn.auth_exec, false, `clearcod_auth must not execute ${fn.proname}`);
      if (fn.proname === "enforce_order_mutation_integrity") {
        assert.equal(fn.app_exec, false, "clearcod_app must not execute trigger function directly");
      } else {
        assert.equal(fn.app_exec, true, `clearcod_app must execute ${fn.proname}`);
      }
    }

    // Also verify non-existent UUID returns clean 404
    const missing = await apiFetch(`/api/orders/${randomUUID()}`, { jar: ownerA.jar });
    assert.equal(missing.res.status, 404);
  });
});
