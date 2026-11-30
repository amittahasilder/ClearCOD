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

describe("ClearCOD Step 07D — Live Courier & Shipment Management, RBAC & Concurrency Suite", () => {
  const runId = `shp-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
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

    const res = await fetch(`${APP_BASE_URL}${path}`, {
      method: options.method ?? "GET",
      headers: hdrs,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      redirect: "manual",
    });

    if (options.jar) options.jar.absorb(res.headers);
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { res, json };
  }

  async function registerVerifyAndLogin(tag: string) {
    await authClient.query(`DELETE FROM auth."rate_limit"`);
    const email = `${tag}.${runId}@synthetic.clearcod.invalid`;
    const password = `ShpPass!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();

    const signUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `Logistics ${tag}`, email, password },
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
      password,
      jar,
      authUserId,
      domainUserId: domRow.rows[0]!.id,
    };
  }

  async function createOrganization(jar: CookieJar, businessName: string) {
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
         VALUES ($1, $2, $3, $4) RETURNING id`,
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

  async function createOpenOrder(
    jar: CookieJar,
    refSuffix: string,
    expectedCodPoisha = "150000",
  ): Promise<string> {
    const res = await apiFetch("/api/orders", {
      method: "POST",
      jar,
      body: {
        externalOrderRef: `ORD-${refSuffix}-${runId}`,
        orderDate: "2026-11-28",
        expectedCodPoisha,
        idempotencyKey: `ord-${refSuffix}-${runId}`,
      },
    });
    assert.equal(res.res.status, 201, `Order creation failed: ${JSON.stringify(res.json)}`);
    return (res.json?.data as { order: { id: string } }).order.id;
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

  let courierA1Id = "";
  let courierB1Id = "";
  let settledShipmentId = "";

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

    const health = await fetch(`${APP_BASE_URL}/`, { redirect: "manual" });
    assert.equal(health.status, 200, `Local server must run at ${APP_BASE_URL}`);

    if (existsSync(CAPTURE_FILE)) {
      writeFileSync(CAPTURE_FILE, "", "utf8");
    }

    ownerA = await registerVerifyAndLogin("owner-a");
    adminA = await registerVerifyAndLogin("admin-a");
    opsA = await registerVerifyAndLogin("ops-a");
    opsDemoteA = await registerVerifyAndLogin("ops-dem");
    financeA = await registerVerifyAndLogin("fin-a");
    viewerA = await registerVerifyAndLogin("view-a");
    suspendedA = await registerVerifyAndLogin("susp-a");
    ownerB = await registerVerifyAndLogin("owner-b");

    orgAId = await createOrganization(ownerA.jar, `Logistics Org A ${runId}`);
    orgBId = await createOrganization(ownerB.jar, `Logistics Org B ${runId}`);

    await addMemberDirectly(orgAId, adminA, "ADMIN");
    await addMemberDirectly(orgAId, opsA, "OPERATIONS");
    opsDemoteMembershipId = await addMemberDirectly(orgAId, opsDemoteA, "OPERATIONS");
    await addMemberDirectly(orgAId, financeA, "FINANCE");
    await addMemberDirectly(orgAId, viewerA, "VIEWER");
    await addMemberDirectly(orgAId, suspendedA, "OPERATIONS", "SUSPENDED");
  });

  after(async () => {
    await Promise.all([
      appPool?.end().catch(() => {}),
      authClient?.end().catch(() => {}),
      ownerClient?.end().catch(() => {}),
    ]);
  });

  // =========================================================================
  // SHIP-1: 5-Role RBAC Matrix, Auth, CSRF, Suspension & Method Guards
  // =========================================================================
  test("SHIP-1: enforces auth, CSRF, 5-role courier/shipment RBAC matrix, suspended denial, and 405 method guards", async () => {
    // Unauthenticated -> 401
    assert.equal((await apiFetch("/api/couriers")).res.status, 401);
    assert.equal((await apiFetch("/api/shipments")).res.status, 401);

    // Cross-origin CSRF -> 403 INVALID_ORIGIN
    const csrfCourier = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      origin: "https://evil.example",
      body: { code: "EVIL", displayName: "Evil Courier" },
    });
    assert.equal(csrfCourier.res.status, 403);
    assert.equal((csrfCourier.json?.error as { code?: string })?.code, "INVALID_ORIGIN");

    // OWNER & ADMIN can create couriers
    const cOwner = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        code: `SF_${runId.slice(-6)}`,
        displayName: `Steadfast ${runId}`,
        merchantAccountRef: "M-1001",
      },
    });
    assert.equal(cOwner.res.status, 201, `OWNER create courier failed: ${JSON.stringify(cOwner.json)}`);
    courierA1Id = (cOwner.json?.data as { courier: { id: string } }).courier.id;

    const cAdmin = await apiFetch("/api/couriers", {
      method: "POST",
      jar: adminA.jar,
      body: {
        code: `PT_${runId.slice(-6)}`,
        displayName: `Pathao ${runId}`,
      },
    });
    assert.equal(cAdmin.res.status, 201);

    // OPERATIONS, FINANCE, VIEWER denied courier creation & update (403)
    for (const [label, user] of [
      ["OPERATIONS", opsA],
      ["FINANCE", financeA],
      ["VIEWER", viewerA],
    ] as const) {
      const denyCreate = await apiFetch("/api/couriers", {
        method: "POST",
        jar: user.jar,
        body: { code: `NO_${label}`, displayName: `Denied ${label}` },
      });
      assert.equal(denyCreate.res.status, 403, `${label} must not create couriers`);

      const denyPatch = await apiFetch(`/api/couriers/${courierA1Id}`, {
        method: "PATCH",
        jar: user.jar,
        body: { rowVersion: 1, isActive: false },
      });
      assert.equal(denyPatch.res.status, 403, `${label} must not modify couriers`);
    }

    // All 5 active roles can READ couriers and shipments
    for (const user of [ownerA, adminA, opsA, financeA, viewerA]) {
      assert.equal((await apiFetch("/api/couriers", { jar: user.jar })).res.status, 200);
      assert.equal((await apiFetch("/api/shipments", { jar: user.jar })).res.status, 200);
    }

    // OWNER, ADMIN, OPERATIONS can create shipments; FINANCE & VIEWER get 403
    let sampleShipmentId = "";
    for (const [label, user] of [
      ["OWNER", ownerA],
      ["ADMIN", adminA],
      ["OPERATIONS", opsA],
    ] as const) {
      const orderId = await createOpenOrder(ownerA.jar, `rbac-${label}`);
      const shipRes = await apiFetch("/api/shipments", {
        method: "POST",
        jar: user.jar,
        body: {
          orderId,
          courierId: courierA1Id,
          consignmentId: `CN-RBAC-${label}-${runId}`,
          dispatchDate: "2026-11-29",
          idempotencyKey: `ship-rbac-${label}-${runId}`,
        },
      });
      assert.equal(shipRes.res.status, 201, `${label} should create shipment: ${JSON.stringify(shipRes.json)}`);
      if (label === "OPERATIONS") {
        sampleShipmentId = (shipRes.json?.data as { shipment: { id: string } }).shipment.id;
      }
    }

    const extraOrder = await createOpenOrder(ownerA.jar, "ro-deny");
    for (const [label, user] of [
      ["FINANCE", financeA],
      ["VIEWER", viewerA],
    ] as const) {
      const denyShip = await apiFetch("/api/shipments", {
        method: "POST",
        jar: user.jar,
        body: {
          orderId: extraOrder,
          courierId: courierA1Id,
          consignmentId: `CN-DENY-${label}-${runId}`,
          dispatchDate: "2026-11-29",
          idempotencyKey: `deny-ship-${label}-${runId}`,
        },
      });
      assert.equal(denyShip.res.status, 403, `${label} must not create shipments`);

      const denyPatch = await apiFetch(`/api/shipments/${sampleShipmentId}`, {
        method: "PATCH",
        jar: user.jar,
        body: { rowVersion: 1, note: "Unauthorized" },
      });
      assert.equal(denyPatch.res.status, 403, `${label} must not edit shipments`);

      const denyStatus = await apiFetch(`/api/shipments/${sampleShipmentId}/status`, {
        method: "POST",
        jar: user.jar,
        body: { rowVersion: 1, status: "DELIVERED", statusDate: "2026-11-29" },
      });
      assert.equal(denyStatus.res.status, 403, `${label} must not transition shipments`);
    }

    // Suspended member denied reads & writes
    assert.equal((await apiFetch("/api/couriers", { jar: suspendedA.jar })).res.status, 403);
    assert.equal((await apiFetch("/api/shipments", { jar: suspendedA.jar })).res.status, 403);
    assert.equal(
      (
        await apiFetch("/api/shipments", {
          method: "POST",
          jar: suspendedA.jar,
          body: {
            orderId: extraOrder,
            courierId: courierA1Id,
            consignmentId: `CN-SUSP-${runId}`,
            dispatchDate: "2026-11-29",
            idempotencyKey: `susp-ship-${runId}`,
          },
        })
      ).res.status,
      403,
    );

    // No permanent DELETE endpoints -> 405
    assert.equal((await apiFetch("/api/couriers", { method: "DELETE", jar: ownerA.jar })).res.status, 405);
    assert.equal((await apiFetch(`/api/couriers/${courierA1Id}`, { method: "DELETE", jar: ownerA.jar })).res.status, 405);
    assert.equal((await apiFetch("/api/shipments", { method: "DELETE", jar: ownerA.jar })).res.status, 405);
    assert.equal((await apiFetch(`/api/shipments/${sampleShipmentId}`, { method: "DELETE", jar: ownerA.jar })).res.status, 405);
  });

  // =========================================================================
  // SHIP-2: Courier Duplicates, Stale Version, Deactivation & Reactivation
  // =========================================================================
  test("SHIP-2: prevents duplicate couriers, enforces optimistic locking, and blocks new shipments to inactive couriers without breaking history", async () => {
    const createRes = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        code: `RX_${runId.slice(-6)}`,
        displayName: `RedX Partner ${runId}`,
        merchantAccountRef: "RX-900",
      },
    });
    assert.equal(createRes.res.status, 201);
    const courier = (createRes.json?.data as { courier: { id: string; code: string; displayName: string; rowVersion: number } }).courier;

    // Case/trim-insensitive duplicate code -> 409
    const dupCode = await apiFetch("/api/couriers", {
      method: "POST",
      jar: adminA.jar,
      body: { code: `  ${courier.code.toLowerCase()}  `, displayName: `Unique Name ${runId}` },
    });
    assert.equal(dupCode.res.status, 409);
    assert.equal((dupCode.json?.error as { code?: string })?.code, "DUPLICATE_COURIER_CODE");

    // Case/trim-insensitive duplicate name -> 409
    const dupName = await apiFetch("/api/couriers", {
      method: "POST",
      jar: adminA.jar,
      body: { code: `UNIQ_${runId.slice(-5)}`, displayName: `  ${courier.displayName.toUpperCase()}  ` },
    });
    assert.equal(dupName.res.status, 409);
    assert.equal((dupName.json?.error as { code?: string })?.code, "DUPLICATE_COURIER_NAME");

    // Create historical shipment while courier is active
    const histOrder = await createOpenOrder(ownerA.jar, "cour-hist");
    const histShip = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: histOrder,
        courierId: courier.id,
        consignmentId: `CN-HIST-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `ship-hist-${runId}`,
      },
    });
    assert.equal(histShip.res.status, 201);
    const histShipId = (histShip.json?.data as { shipment: { id: string } }).shipment.id;

    // Deactivate courier -> rowVersion becomes 2
    const deact = await apiFetch(`/api/couriers/${courier.id}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 1, isActive: false },
    });
    assert.equal(deact.res.status, 200);
    assert.equal((deact.json?.data as { courier: { isActive: boolean; rowVersion: number } }).courier.isActive, false);
    assert.equal((deact.json?.data as { courier: { rowVersion: number } }).courier.rowVersion, 2);

    // Stale rowVersion (1) rejected -> 409 STALE_COURIER_VERSION
    const staleCourier = await apiFetch(`/api/couriers/${courier.id}`, {
      method: "PATCH",
      jar: adminA.jar,
      body: { rowVersion: 1, displayName: "Stale Name" },
    });
    assert.equal(staleCourier.res.status, 409);
    assert.equal((staleCourier.json?.error as { code?: string })?.code, "STALE_COURIER_VERSION");

    // Historical shipment remains intact & readable
    const readHist = await apiFetch(`/api/shipments/${histShipId}`, { jar: viewerA.jar });
    assert.equal(readHist.res.status, 200);
    assert.equal((readHist.json?.data as { shipment: { courierIsActive: boolean } }).shipment.courierIsActive, false);

    // New shipment to inactive courier rejected -> 409 COURIER_INACTIVE
    const nextOrder = await createOpenOrder(ownerA.jar, "cour-inact");
    const blockedShip = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: nextOrder,
        courierId: courier.id,
        consignmentId: `CN-INACT-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `ship-inact-${runId}`,
      },
    });
    assert.equal(blockedShip.res.status, 409);
    assert.equal((blockedShip.json?.error as { code?: string })?.code, "COURIER_INACTIVE");

    // Reactivate courier -> rowVersion 3, new shipment now succeeds
    const react = await apiFetch(`/api/couriers/${courier.id}`, {
      method: "PATCH",
      jar: adminA.jar,
      body: { rowVersion: 2, isActive: true },
    });
    assert.equal(react.res.status, 200);

    const allowedShip = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: nextOrder,
        courierId: courier.id,
        consignmentId: `CN-REACT-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `ship-react-${runId}`,
      },
    });
    assert.equal(allowedShip.res.status, 201);
  });

  // =========================================================================
  // SHIP-3: Order Eligibility, Single-Shipment Guard, Exact >MAX_SAFE_INTEGER COD & Mass Assignment
  // =========================================================================
  test("SHIP-3: enforces order eligibility, single-shipment MVP limit, exact >MAX_SAFE_INTEGER COD, and mass-assignment blocks", async () => {
    // 1. Large-COD OPEN order -> create shipment -> single-shipment check
    const largeOrderId = await createOpenOrder(
      ownerA.jar,
      "large-cod",
      LARGE_COD_POISHA.toString(),
    );

    const shipLarge = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      headers: { "Idempotency-Key": `ship-large-${runId}` },
      body: {
        orderId: largeOrderId,
        courierId: courierA1Id,
        consignmentId: `CN-LARGE-${runId}`,
        dispatchDate: "2026-11-29",
        routeZone: "Dhaka Metro",
        note: "High value parcel",
      },
    });
    assert.equal(shipLarge.res.status, 201);
    const largeShip = (
      shipLarge.json?.data as {
        shipment: {
          id: string;
          status: string;
          dataSource: string;
          orderExpectedCodPoisha: string;
          orderExpectedCodBdt: string;
          codCollectedPoisha: string;
        };
      }
    ).shipment;
    assert.equal(largeShip.status, "DISPATCHED");
    assert.equal(largeShip.dataSource, "MANUAL");
    assert.equal(largeShip.orderExpectedCodPoisha, LARGE_COD_POISHA.toString());
    assert.equal(largeShip.orderExpectedCodBdt, "9007199254740999.05");
    assert.equal(largeShip.codCollectedPoisha, "0");

    // Second shipment on same order -> 409 ORDER_ALREADY_HAS_SHIPMENT
    const secondShip = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: largeOrderId,
        courierId: courierA1Id,
        consignmentId: `CN-LARGE-2-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `ship-large-2-${runId}`,
      },
    });
    assert.equal(secondShip.res.status, 409);
    assert.equal(
      (secondShip.json?.error as { code?: string })?.code,
      "ORDER_ALREADY_HAS_SHIPMENT",
    );

    // Transition large shipment to DELIVERED -> derives exact >MAX_SAFE_INTEGER COD from order!
    const deliverLarge = await apiFetch(`/api/shipments/${largeShip.id}/status`, {
      method: "POST",
      jar: opsA.jar,
      body: {
        rowVersion: 1,
        status: "DELIVERED",
        statusDate: "2026-11-30",
        note: "Manually marked delivered",
      },
    });
    assert.equal(deliverLarge.res.status, 200);
    const delivered = (
      deliverLarge.json?.data as {
        shipment: { status: string; codCollectedPoisha: string; codCollectedBdt: string; rowVersion: number };
      }
    ).shipment;
    assert.equal(delivered.status, "DELIVERED");
    assert.equal(delivered.codCollectedPoisha, LARGE_COD_POISHA.toString());
    assert.equal(delivered.codCollectedBdt, "9007199254740999.05");
    assert.equal(delivered.rowVersion, 2);

    // 2. Cancelled order rejected -> 409 ORDER_CANCELLED_NOT_ELIGIBLE
    const cancelOrdId = await createOpenOrder(ownerA.jar, "canc-elig");
    const doCancel = await apiFetch(`/api/orders/${cancelOrdId}/cancel`, {
      method: "POST",
      jar: ownerA.jar,
      body: { rowVersion: 1, reason: "Cancelled before dispatch" },
    });
    assert.equal(doCancel.res.status, 200);

    const shipCancelled = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: cancelOrdId,
        courierId: courierA1Id,
        consignmentId: `CN-CANC-ORD-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `ship-canc-ord-${runId}`,
      },
    });
    assert.equal(shipCancelled.res.status, 409);
    assert.equal(
      (shipCancelled.json?.error as { code?: string })?.code,
      "ORDER_CANCELLED_NOT_ELIGIBLE",
    );

    // 3. Fulfilled order rejected -> 409 ORDER_NOT_OPEN_FOR_SHIPMENT
    const fulOrdId = await createOpenOrder(ownerA.jar, "ful-elig");
    const doFul = await apiFetch(`/api/orders/${fulOrdId}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 1, orderStatus: "FULFILLED" },
    });
    assert.equal(doFul.res.status, 200);

    const shipFulfilled = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: fulOrdId,
        courierId: courierA1Id,
        consignmentId: `CN-FUL-ORD-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `ship-ful-ord-${runId}`,
      },
    });
    assert.equal(shipFulfilled.res.status, 409);
    assert.equal(
      (shipFulfilled.json?.error as { code?: string })?.code,
      "ORDER_NOT_OPEN_FOR_SHIPMENT",
    );

    // 4. Mass assignment & client spoofing rejected (400)
    const cleanOrdId = await createOpenOrder(ownerA.jar, "spoof-ship");
    for (const spoof of [
      { codCollectedPoisha: "50000" },
      { status: "DELIVERED" },
      { dataSource: "CSV_IMPORT" },
      { organizationId: orgBId },
      { role: "OWNER" },
    ]) {
      const sp = await apiFetch("/api/shipments", {
        method: "POST",
        jar: opsA.jar,
        body: {
          orderId: cleanOrdId,
          courierId: courierA1Id,
          consignmentId: `CN-SP-${runId}`,
          dispatchDate: "2026-11-29",
          idempotencyKey: `spoof-${runId}-${randomBytes(3).toString("hex")}`,
          ...spoof,
        },
      });
      assert.equal(sp.res.status, 400);
    }

    // Non-existent order/courier -> 404
    const missingOrd = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: randomUUID(),
        courierId: courierA1Id,
        consignmentId: `CN-NOORD-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `noord-${runId}`,
      },
    });
    assert.equal(missingOrd.res.status, 404);
  });

  // =========================================================================
  // SHIP-4: Status Matrix, Optimistic Locking, Trusted COD & Event History
  // =========================================================================
  test("SHIP-4: enforces shipment status transitions, stale version checks, partial COD cap, and audit-derived history", async () => {
    const ord1 = await createOpenOrder(ownerA.jar, "tr-1", "200000");
    const s1Res = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: ord1,
        courierId: courierA1Id,
        consignmentId: `CN-TR1-${runId}`,
        dispatchDate: "2026-11-28",
        idempotencyKey: `tr1-${runId}`,
      },
    });
    assert.equal(s1Res.res.status, 201);
    const s1Id = (s1Res.json?.data as { shipment: { id: string } }).shipment.id;

    // Valid edit while DISPATCHED -> rowVersion becomes 2
    const edit1 = await apiFetch(`/api/shipments/${s1Id}`, {
      method: "PATCH",
      jar: opsA.jar,
      body: { rowVersion: 1, routeZone: "Sylhet", note: "Updated handover note" },
    });
    assert.equal(edit1.res.status, 200);
    assert.equal((edit1.json?.data as { shipment: { rowVersion: number } }).shipment.rowVersion, 2);

    // Stale rowVersion (1) rejected -> 409 STALE_SHIPMENT_VERSION
    const stale1 = await apiFetch(`/api/shipments/${s1Id}`, {
      method: "PATCH",
      jar: opsA.jar,
      body: { rowVersion: 1, note: "Stale edit" },
    });
    assert.equal(stale1.res.status, 409);
    assert.equal((stale1.json?.error as { code?: string })?.code, "STALE_SHIPMENT_VERSION");

    // Reject statusDate before dispatchDate -> 400 INVALID_STATUS_DATE
    const badDate = await apiFetch(`/api/shipments/${s1Id}/status`, {
      method: "POST",
      jar: opsA.jar,
      body: { rowVersion: 2, status: "DELIVERED", statusDate: "2026-11-27" },
    });
    assert.equal(badDate.res.status, 400);
    assert.equal((badDate.json?.error as { code?: string })?.code, "INVALID_STATUS_DATE");

    // Reject mismatched client COD override on DELIVERED -> 400 SHIPMENT_COD_OVERRIDE_FORBIDDEN
    const badOverride = await apiFetch(`/api/shipments/${s1Id}/status`, {
      method: "POST",
      jar: opsA.jar,
      body: {
        rowVersion: 2,
        status: "DELIVERED",
        statusDate: "2026-11-29",
        codCollectedPoisha: "100000",
      },
    });
    assert.equal(badOverride.res.status, 400);
    assert.equal(
      (badOverride.json?.error as { code?: string })?.code,
      "SHIPMENT_COD_OVERRIDE_FORBIDDEN",
    );

    // Reject PARTIAL_DELIVERED exceeding order expected COD (200000) -> 400
    const overPartial = await apiFetch(`/api/shipments/${s1Id}/status`, {
      method: "POST",
      jar: opsA.jar,
      body: {
        rowVersion: 2,
        status: "PARTIAL_DELIVERED",
        statusDate: "2026-11-29",
        codCollectedPoisha: "250000",
      },
    });
    assert.equal(overPartial.res.status, 400);
    assert.equal(
      (overPartial.json?.error as { code?: string })?.code,
      "SHIPMENT_COD_EXCEEDS_ORDER_EXPECTED",
    );

    // Valid PARTIAL_DELIVERED (120000 <= 200000) -> 200, rowVersion 3
    const okPartial = await apiFetch(`/api/shipments/${s1Id}/status`, {
      method: "POST",
      jar: opsA.jar,
      body: {
        rowVersion: 2,
        status: "PARTIAL_DELIVERED",
        statusDate: "2026-11-29",
        codCollectedPoisha: "120000",
        note: "1 item returned at doorstep",
      },
    });
    assert.equal(okPartial.res.status, 200);
    assert.equal((okPartial.json?.data as { shipment: { codCollectedPoisha: string } }).shipment.codCollectedPoisha, "120000");

    // Backward/cross-terminal transition PARTIAL_DELIVERED -> RETURNED blocked (409)
    const revAttempt = await apiFetch(`/api/shipments/${s1Id}/status`, {
      method: "POST",
      jar: ownerA.jar,
      body: { rowVersion: 3, status: "RETURNED", statusDate: "2026-11-30" },
    });
    assert.equal(revAttempt.res.status, 409);
    assert.equal(
      (revAttempt.json?.error as { code?: string })?.code,
      "INVALID_SHIPMENT_STATUS_TRANSITION",
    );

    // Finalized identity edit (consignmentId) blocked -> 409 SHIPMENT_FINALIZED_FIELDS_LOCKED
    const lockedId = await apiFetch(`/api/shipments/${s1Id}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 3, consignmentId: `RENAMED-${runId}` },
    });
    assert.equal(lockedId.res.status, 409);
    assert.equal(
      (lockedId.json?.error as { code?: string })?.code,
      "SHIPMENT_FINALIZED_FIELDS_LOCKED",
    );

    // Audit-derived history present in GET /api/shipments/[id]
    const detail = await apiFetch(`/api/shipments/${s1Id}`, { jar: viewerA.jar });
    assert.equal(detail.res.status, 200);
    const history = (detail.json?.data as { shipment: { history: Array<{ action: string }> } }).shipment.history;
    const actions = history.map((h) => h.action);
    assert.ok(actions.includes("SHIPMENT_CREATED"));
    assert.ok(actions.includes("SHIPMENT_UPDATED"));
    assert.ok(actions.includes("SHIPMENT_STATUS_TRANSITIONED"));

    // CANCELLED shipment is completely immutable
    const ordCan = await createOpenOrder(ownerA.jar, "tr-can", "80000");
    const sCanRes = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: ordCan,
        courierId: courierA1Id,
        consignmentId: `CN-CAN-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `trcan-${runId}`,
      },
    });
    const sCanId = (sCanRes.json?.data as { shipment: { id: string } }).shipment.id;
    const doCan = await apiFetch(`/api/shipments/${sCanId}/status`, {
      method: "POST",
      jar: opsA.jar,
      body: { rowVersion: 1, status: "CANCELLED", statusDate: "2026-11-29" },
    });
    assert.equal(doCan.res.status, 200);

    const editCancelled = await apiFetch(`/api/shipments/${sCanId}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 2, note: "Should fail" },
    });
    assert.equal(editCancelled.res.status, 409);
    assert.equal(
      (editCancelled.json?.error as { code?: string })?.code,
      "SHIPMENT_CANCELLED_IMMUTABLE",
    );
  });

  // =========================================================================
  // SHIP-5: Duplicate Consignment, Durable Idempotency & Concurrent Retries
  // =========================================================================
  test("SHIP-5: prevents duplicate consignments, replays idempotent creates cleanly, detects conflicts, and serializes concurrent creates", async () => {
    const ordId = await createOpenOrder(ownerA.jar, "idem-1");
    const idemKey = `ship-idem-${runId}`;
    const cRef = `CN-IDEM-${runId}`;

    const first = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: ordId,
        courierId: courierA1Id,
        consignmentId: cRef,
        dispatchDate: "2026-11-29",
        idempotencyKey: idemKey,
      },
    });
    assert.equal(first.res.status, 201);
    const firstData = first.json?.data as {
      shipment: { id: string };
      auditLogId: string;
      idempotentReplay: boolean;
    };

    // Exact replay -> 200 + Idempotency-Replayed: true
    const replay = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: ordId,
        courierId: courierA1Id,
        consignmentId: cRef,
        dispatchDate: "2026-11-29",
        idempotencyKey: idemKey,
      },
    });
    assert.equal(replay.res.status, 200);
    assert.equal(replay.res.headers.get("idempotency-replayed"), "true");
    const replayData = replay.json?.data as { shipment: { id: string }; auditLogId: string; idempotentReplay: boolean };
    assert.equal(replayData.idempotentReplay, true);
    assert.equal(replayData.shipment.id, firstData.shipment.id);
    assert.equal(replayData.auditLogId, firstData.auditLogId);

    // Same key + different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const conflict = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: ordId,
        courierId: courierA1Id,
        consignmentId: `CN-DIFF-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: idemKey,
      },
    });
    assert.equal(conflict.res.status, 409);
    assert.equal((conflict.json?.error as { code?: string })?.code, "IDEMPOTENCY_KEY_CONFLICT");

    // Case/trim-insensitive duplicate consignment on different order -> 409 DUPLICATE_CONSIGNMENT_ID
    const ordDupC = await createOpenOrder(ownerA.jar, "dup-cons");
    const dupCons = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: ordDupC,
        courierId: courierA1Id,
        consignmentId: `  ${cRef.toLowerCase()}  `,
        dispatchDate: "2026-11-29",
        idempotencyKey: `dup-cons-${runId}`,
      },
    });
    assert.equal(dupCons.res.status, 409);
    assert.equal((dupCons.json?.error as { code?: string })?.code, "DUPLICATE_CONSIGNMENT_ID");

    // Concurrent identical retries -> 1 shipment, 1 audit log
    const ordConc1 = await createOpenOrder(ownerA.jar, "conc-idem");
    const concKey = `conc-ship-key-${runId}`;
    const concSame = await Promise.all(
      Array.from({ length: 4 }, () =>
        apiFetch("/api/shipments", {
          method: "POST",
          jar: opsA.jar,
          body: {
            orderId: ordConc1,
            courierId: courierA1Id,
            consignmentId: `CN-CONC-SAME-${runId}`,
            dispatchDate: "2026-11-29",
            idempotencyKey: concKey,
          },
        }),
      ),
    );
    assert.equal(
      concSame.filter((r) => r.res.status === 200 || r.res.status === 201).length,
      4,
    );
    const ids = new Set(
      concSame.map((r) => (r.json?.data as { shipment: { id: string } }).shipment.id),
    );
    assert.equal(ids.size, 1);

    // Concurrent different-key requests racing the SAME order -> exactly 1 succeeds (201), others fail (409)
    const ordRace = await createOpenOrder(ownerA.jar, "conc-race-ord");
    const raceOrd = await Promise.all(
      [1, 2, 3].map((i) =>
        apiFetch("/api/shipments", {
          method: "POST",
          jar: opsA.jar,
          body: {
            orderId: ordRace,
            courierId: courierA1Id,
            consignmentId: `CN-ORDRACE-${i}-${runId}`,
            dispatchDate: "2026-11-29",
            idempotencyKey: `ordrace-${i}-${runId}`,
          },
        }),
      ),
    );
    assert.equal(raceOrd.filter((r) => r.res.status === 201).length, 1);
    assert.equal(raceOrd.filter((r) => r.res.status === 409).length, 2);
  });

  // =========================================================================
  // SHIP-6: Concurrency Races (Order Cancel, Order COD Edit, Courier Deactivate, Role Demote)
  // =========================================================================
  test("SHIP-6: serializes concurrent order cancel, order COD edit, courier deactivation, and role demotion against shipment creation", async () => {
    // Race 1: Concurrent Order Cancellation vs Shipment Creation on same OPEN order
    const ordRaceCancel = await createOpenOrder(ownerA.jar, "race-cancel", "175000");
    const [cancelRes, shipCancelRes] = await Promise.all([
      apiFetch(`/api/orders/${ordRaceCancel}/cancel`, {
        method: "POST",
        jar: ownerA.jar,
        body: { rowVersion: 1, reason: "Race cancel" },
      }),
      apiFetch("/api/shipments", {
        method: "POST",
        jar: opsA.jar,
        body: {
          orderId: ordRaceCancel,
          courierId: courierA1Id,
          consignmentId: `CN-RACE-CAN-${runId}`,
          dispatchDate: "2026-11-29",
          idempotencyKey: `race-can-${runId}`,
        },
      }),
    ]);

    const cancelWon = cancelRes.res.status === 200;
    const shipWon = shipCancelRes.res.status === 201;
    assert.notEqual(
      cancelWon && shipWon,
      true,
      "CRITICAL: Order cancellation and shipment creation MUST NEVER both succeed!",
    );
    assert.ok(cancelWon || shipWon, "Exactly one of order cancel or shipment create must succeed");

    // Verify persisted DB state is 100% consistent
    const dbCheck1 = await ownerClient.query<{ order_status: string; ship_cnt: number }>(
      `SELECT o.order_status,
              (SELECT count(*)::int FROM public.shipments s WHERE s.order_id = o.id) AS ship_cnt
         FROM public.orders o WHERE o.id = $1`,
      [ordRaceCancel],
    );
    if (cancelWon) {
      assert.equal(dbCheck1.rows[0]!.order_status, "CANCELLED");
      assert.equal(dbCheck1.rows[0]!.ship_cnt, 0);
      assert.equal(shipCancelRes.res.status, 409);
    } else {
      assert.equal(dbCheck1.rows[0]!.order_status, "OPEN");
      assert.equal(dbCheck1.rows[0]!.ship_cnt, 1);
      assert.equal(cancelRes.res.status, 409);
    }

    // Race 2: Concurrent Order COD Update vs Shipment Creation
    const ordRaceCod = await createOpenOrder(ownerA.jar, "race-cod", "100000");
    const [codEditRes, shipCodRes] = await Promise.all([
      apiFetch(`/api/orders/${ordRaceCod}`, {
        method: "PATCH",
        jar: ownerA.jar,
        body: { rowVersion: 1, expectedCodPoisha: "225000" },
      }),
      apiFetch("/api/shipments", {
        method: "POST",
        jar: opsA.jar,
        body: {
          orderId: ordRaceCod,
          courierId: courierA1Id,
          consignmentId: `CN-RACE-COD-${runId}`,
          dispatchDate: "2026-11-29",
          idempotencyKey: `race-cod-${runId}`,
        },
      }),
    ]);
    assert.equal(shipCodRes.res.status, 201, "Shipment creation should succeed in COD race");
    assert.ok(
      codEditRes.res.status === 200 || codEditRes.res.status === 409,
      `Order COD edit must cleanly either commit before shipment (200) or fail locked (409), got ${codEditRes.res.status}`,
    );
    const shipExpected = (
      shipCodRes.json?.data as { shipment: { orderExpectedCodPoisha: string } }
    ).shipment.orderExpectedCodPoisha;
    const dbOrdCod = await ownerClient.query<{ expected_cod_poisha: string }>(
      `SELECT expected_cod_poisha::text FROM public.orders WHERE id = $1`,
      [ordRaceCod],
    );
    assert.equal(
      shipExpected,
      dbOrdCod.rows[0]!.expected_cod_poisha,
      "Shipment COD snapshot must match persisted order COD without torn state",
    );

    // Race 3: Concurrent Courier Deactivation vs Shipment Creation
    const raceCourierRes = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerA.jar,
      body: { code: `RC_${runId.slice(-6)}`, displayName: `Race Courier ${runId}` },
    });
    const raceCourierId = (raceCourierRes.json?.data as { courier: { id: string } }).courier.id;
    const ordRaceCour = await createOpenOrder(ownerA.jar, "race-cour");

    const [deactRes, shipCourRes] = await Promise.all([
      apiFetch(`/api/couriers/${raceCourierId}`, {
        method: "PATCH",
        jar: ownerA.jar,
        body: { rowVersion: 1, isActive: false },
      }),
      apiFetch("/api/shipments", {
        method: "POST",
        jar: opsA.jar,
        body: {
          orderId: ordRaceCour,
          courierId: raceCourierId,
          consignmentId: `CN-RACE-CR-${runId}`,
          dispatchDate: "2026-11-29",
          idempotencyKey: `race-cour-${runId}`,
        },
      }),
    ]);
    assert.equal(deactRes.res.status, 200);
    assert.ok(
      shipCourRes.res.status === 201 || shipCourRes.res.status === 409,
      `Concurrent shipment on deactivating courier must cleanly succeed before deactivation (201) or fail COURIER_INACTIVE (409)`,
    );

    // Race 4: Concurrent Role Demotion (OPERATIONS -> VIEWER) vs Shipment Creation
    const ordRaceRole = await createOpenOrder(ownerA.jar, "race-role");
    const [demoteRes, shipRoleRes] = await Promise.all([
      apiFetch(`/api/team/members/${opsDemoteMembershipId}`, {
        method: "POST",
        jar: ownerA.jar,
        body: { action: "CHANGE_ROLE", newRole: "VIEWER" },
      }),
      apiFetch("/api/shipments", {
        method: "POST",
        jar: opsDemoteA.jar,
        body: {
          orderId: ordRaceRole,
          courierId: courierA1Id,
          consignmentId: `CN-RACE-RL-${runId}`,
          dispatchDate: "2026-11-29",
          idempotencyKey: `race-role-${runId}`,
        },
      }),
    ]);
    assert.equal(demoteRes.res.status, 200);
    assert.ok(shipRoleRes.res.status === 201 || shipRoleRes.res.status === 403);

    // Subsequent write by demoted VIEWER MUST fail 403
    const ordAfterDemote = await createOpenOrder(ownerA.jar, "after-dem");
    const postDemote = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsDemoteA.jar,
      body: {
        orderId: ordAfterDemote,
        courierId: courierA1Id,
        consignmentId: `CN-AFTER-DEM-${runId}`,
        dispatchDate: "2026-11-29",
        idempotencyKey: `after-dem-${runId}`,
      },
    });
    assert.equal(postDemote.res.status, 403);
  });

  // =========================================================================
  // SHIP-7: Settlement-Linked Protection, Cross-Tenant Isolation & SSR Pages
  // =========================================================================
  test("SHIP-7: protects settlement-linked shipments at API & DB trigger layers, enforces cross-tenant isolation, and verifies SSR role gating", async () => {
    // Create a DISPATCHED shipment, then link it to a settlement_item via ownerClient
    const ordSet = await createOpenOrder(ownerA.jar, "settled", "310000");
    const shipSetRes = await apiFetch("/api/shipments", {
      method: "POST",
      jar: opsA.jar,
      body: {
        orderId: ordSet,
        courierId: courierA1Id,
        consignmentId: `CN-SETTLED-${runId}`,
        dispatchDate: "2026-11-28",
        idempotencyKey: `settled-${runId}`,
      },
    });
    assert.equal(shipSetRes.res.status, 201);
    settledShipmentId = (shipSetRes.json?.data as { shipment: { id: string } }).shipment.id;

    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const bRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date, courier_reported_settlement_poisha, status
         ) VALUES ($1, $2, $3, '2026-11-25', '2026-11-29', '2026-11-30', 300000, 'OPEN') RETURNING id`,
        [orgAId, courierA1Id, `STMT-SHP-${runId}`],
      );
      await ownerClient.query(
        `INSERT INTO public.settlement_items (
           organization_id, settlement_batch_id, shipment_id,
           expected_cod_poisha, expected_delivery_charge_poisha, expected_return_charge_poisha
         ) VALUES ($1, $2, $3, 310000, 10000, 0)`,
        [orgAId, bRes.rows[0]!.id, settledShipmentId],
      );
      await ownerClient.query("COMMIT");
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }

    // API blocks editing consignmentId or transitioning status -> 409 SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED
    const lockedPatch = await apiFetch(`/api/shipments/${settledShipmentId}`, {
      method: "PATCH",
      jar: ownerA.jar,
      body: { rowVersion: 1, consignmentId: `CN-HACK-${runId}` },
    });
    assert.equal(lockedPatch.res.status, 409);
    assert.equal(
      (lockedPatch.json?.error as { code?: string })?.code,
      "SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED",
    );

    const lockedTrans = await apiFetch(`/api/shipments/${settledShipmentId}/status`, {
      method: "POST",
      jar: ownerA.jar,
      body: { rowVersion: 1, status: "CANCELLED", statusDate: "2026-11-29" },
    });
    assert.equal(lockedTrans.res.status, 409);
    assert.equal(
      (lockedTrans.json?.error as { code?: string })?.code,
      "SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED",
    );

    // Direct SQL update on settlement-linked shipment COD/status blocked by shipments_integrity_trg!
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () =>
          ownerClient.query(
            `UPDATE public.shipments SET cod_collected_poisha = 500 WHERE id = $1`,
            [settledShipmentId],
          ),
        /SHIPMENT_LINKED_TO_SETTLEMENT_LOCKED/,
      );
    } finally {
      await ownerClient.query("ROLLBACK");
    }

    // Operational note update on settlement-linked shipment still permitted
    const okNote = await apiFetch(`/api/shipments/${settledShipmentId}`, {
      method: "PATCH",
      jar: opsA.jar,
      body: { rowVersion: 1, note: "Verified in statement batch" },
    });
    assert.equal(okNote.res.status, 200);

    // Cross-tenant isolation: Org B cannot read/update Org A courier or shipment -> 404
    const cB = await apiFetch("/api/couriers", {
      method: "POST",
      jar: ownerB.jar,
      body: { code: `B_${runId.slice(-6)}`, displayName: `OrgB Courier ${runId}` },
    });
    assert.equal(cB.res.status, 201);
    courierB1Id = (cB.json?.data as { courier: { id: string } }).courier.id;

    assert.equal((await apiFetch(`/api/couriers/${courierA1Id}`, { jar: ownerB.jar })).res.status, 404);
    assert.equal(
      (
        await apiFetch(`/api/couriers/${courierA1Id}`, {
          method: "PATCH",
          jar: ownerB.jar,
          body: { rowVersion: 1, isActive: false },
        })
      ).res.status,
      404,
    );
    assert.equal((await apiFetch(`/api/shipments/${settledShipmentId}`, { jar: ownerB.jar })).res.status, 404);
    assert.equal(
      (
        await apiFetch("/api/shipments", {
          method: "POST",
          jar: ownerB.jar,
          body: {
            orderId: ordSet,
            courierId: courierB1Id,
            consignmentId: `CN-CROSS-${runId}`,
            dispatchDate: "2026-11-29",
            idempotencyKey: `cross-${runId}`,
          },
        })
      ).res.status,
      404,
    );

    // SSR page role gating checks
    for (const user of [ownerA, opsA, financeA, viewerA]) {
      assert.equal(
        (await fetch(`${APP_BASE_URL}/dashboard/couriers`, { headers: { cookie: user.jar.header() }, redirect: "manual" })).status,
        200,
      );
      assert.equal(
        (await fetch(`${APP_BASE_URL}/dashboard/shipments`, { headers: { cookie: user.jar.header() }, redirect: "manual" })).status,
        200,
      );
    }

    const opsNewShip = await fetch(`${APP_BASE_URL}/dashboard/shipments/new`, {
      headers: { cookie: opsA.jar.header() },
      redirect: "manual",
    });
    assert.equal(opsNewShip.status, 200);

    for (const roUser of [financeA, viewerA]) {
      const roNew = await fetch(`${APP_BASE_URL}/dashboard/shipments/new`, {
        headers: { cookie: roUser.jar.header() },
        redirect: "manual",
      });
      assert.equal(roNew.status, 200);
      const html = await roNew.text();
      assert.match(html, /Access Restricted/i);
      assert.doesNotMatch(html, /Create Shipment/i);
    }
  });

  // =========================================================================
  // SHIP-8: DB Least Privilege, No-Delete Triggers, Atomic Rollback & Pool Isolation
  // =========================================================================
  test("SHIP-8: enforces clearcod_app DML blocks, no-delete triggers, atomic rollback, definer role flags, and pooled RLS isolation", async () => {
    const appClient = await appPool.connect();
    try {
      // clearcod_app direct INSERT/UPDATE/DELETE blocked (42501)
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () =>
          appClient.query(
            `INSERT INTO public.couriers (organization_id, code, display_name) VALUES ($1, 'HACK', 'Hack')`,
            [orgAId],
          ),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");

      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () => appClient.query(`UPDATE public.shipments SET note = 'hack' WHERE id = $1`, [settledShipmentId]),
        (err: { code?: string }) => err.code === "42501",
      );
      await appClient.query("ROLLBACK");

      // Transaction rollback atomicity via app_create_shipment
      const rbOrdId = await createOpenOrder(ownerA.jar, "rb-ship");
      const rbCons = `CN-ROLLBACK-${runId}`;
      let rbShipId = "";
      let rbAuditId = "";
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      const gw = await appClient.query<{ shipment_id: string; audit_log_id: string }>(
        `SELECT shipment_id, audit_log_id
           FROM public.app_create_shipment($1, $2, $3, $4, $5, '2026-11-29'::date, NULL, '', NULL, $6)`,
        [opsA.authUserId, orgAId, rbOrdId, courierA1Id, rbCons, `rb-ship-key-${runId}`],
      );
      rbShipId = gw.rows[0]!.shipment_id;
      rbAuditId = gw.rows[0]!.audit_log_id;
      await appClient.query("ROLLBACK");

      const leftoverShip = await ownerClient.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.shipments WHERE id = $1 OR consignment_id = $2`,
        [rbShipId, rbCons],
      );
      assert.equal(leftoverShip.rows[0]!.cnt, "0");

      const leftoverAudit = await ownerClient.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.audit_logs WHERE id = $1 OR entity_id = $2`,
        [rbAuditId, rbShipId],
      );
      assert.equal(leftoverAudit.rows[0]!.cnt, "0");

      // Pooled unscoped query returns 0 rows
      const unscopedC = await appClient.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM public.couriers`);
      const unscopedS = await appClient.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM public.shipments`);
      assert.equal(unscopedC.rows[0]!.cnt, "0");
      assert.equal(unscopedS.rows[0]!.cnt, "0");
    } finally {
      appClient.release();
    }

    // Permanent DELETE blocked by couriers_no_delete_trg & shipments_no_delete_trg even as clearcod_owner
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () => ownerClient.query(`DELETE FROM public.couriers WHERE id = $1`, [courierA1Id]),
        /FINANCIAL_DELETE_FORBIDDEN/i,
      );
    } finally {
      await ownerClient.query("ROLLBACK");
    }

    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await assert.rejects(
        () => ownerClient.query(`DELETE FROM public.shipments WHERE id = $1`, [settledShipmentId]),
        /FINANCIAL_DELETE_FORBIDDEN/i,
      );
    } finally {
      await ownerClient.query("ROLLBACK");
    }

    // Verify clearcod_logistics_definer flags & function privileges
    const roleMeta = await ownerClient.query<{
      rolname: string;
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
         FROM pg_roles WHERE rolname = 'clearcod_logistics_definer'`,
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
      `SELECT p.proname,
              pg_get_userbyid(p.proowner) AS owner_name,
              p.prosecdef,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
              has_function_privilege('clearcod_auth', p.oid, 'EXECUTE') AS auth_exec,
              has_function_privilege('clearcod_app', p.oid, 'EXECUTE') AS app_exec
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'enforce_courier_mutation_integrity',
            'enforce_shipment_mutation_integrity',
            'app_create_courier',
            'app_update_courier',
            'app_set_courier_active_status',
            'app_create_shipment',
            'app_update_shipment',
            'app_transition_shipment_status'
          )
        ORDER BY p.proname`,
    );
    assert.equal(fnCheck.rows.length, 8);
    for (const fn of fnCheck.rows) {
      assert.equal(fn.owner_name, "clearcod_logistics_definer");
      assert.equal(fn.prosecdef, true);
      assert.equal(fn.public_exec, false);
      assert.equal(fn.auth_exec, false);
      if (fn.proname.startsWith("enforce_")) {
        assert.equal(fn.app_exec, false);
      } else {
        assert.equal(fn.app_exec, true);
      }
    }
  });
});
