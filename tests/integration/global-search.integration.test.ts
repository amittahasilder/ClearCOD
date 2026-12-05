import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";

import { ACTIVE_ORG_COOKIE_NAME } from "../../src/lib/rbac/permissions.ts";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const APP_BASE_URL = "http://127.0.0.1:3001";
const CAPTURE_FILE = ".tmp-email-capture/outbox.jsonl";

function parseEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(filePath)) return out;
  for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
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
    out[key] = val;
  }
  return out;
}

class CookieJar {
  private readonly cookies = new Map<string, string>();
  absorb(headers: Headers): void {
    const setCookies =
      typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const first = raw.split(";")[0]?.trim() ?? "";
      const eq = first.indexOf("=");
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const val = first.slice(eq + 1).trim();
      if (!val || /Max-Age=0/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, val);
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

async function apiFetch(
  jar: CookieJar | null,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const headers = new Headers(init.headers);
  headers.set("origin", APP_BASE_URL);
  if (jar) {
    const c = jar.header();
    if (c) headers.set("cookie", c);
  }
  const res = await fetch(`${APP_BASE_URL}${path}`, {
    ...init,
    headers,
    redirect: "manual",
  });
  jar?.absorb(res.headers);
  let json: Record<string, unknown> | null = null;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function registerAndLogin(
  ownerPool: Pool,
  prefix: string,
): Promise<{ jar: CookieJar; email: string; domainUserId: string; authUserId: string }> {
  const email = `${prefix}-${randomBytes(4).toString("hex")}@example.com`;
  const password = `ClearCOD!${randomBytes(6).toString("hex")}9`;
  const jar = new CookieJar();

  if (existsSync(CAPTURE_FILE)) writeFileSync(CAPTURE_FILE, "", "utf8");

  const regRes = await apiFetch(jar, "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: `QA ${prefix}`, email, password }),
  });
  assert.equal(regRes.status, 200, `Registration failed for ${email}`);

  // Mark email verified directly on isolated dev DB to avoid brittle email capture race
  const userRow = await ownerPool.query<{ id: string }>(
    `UPDATE auth."user" SET email_verified = true WHERE lower(email) = lower($1) RETURNING id`,
    [email],
  );
  assert.equal(userRow.rows.length, 1);
  const authUserId = userRow.rows[0]!.id;

  const loginRes = await apiFetch(jar, "/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginRes.status, 200, `Login failed for ${email}`);

  const profileRes = await apiFetch(jar, "/api/account/profile-setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.ok(profileRes.status === 200 || profileRes.status === 201);
  const domainUser = await ownerPool.query<{ id: string }>(
    `SELECT id FROM public.users WHERE auth_user_id = $1`,
    [authUserId],
  );
  assert.equal(domainUser.rows.length, 1);

  return { jar, email, domainUserId: domainUser.rows[0]!.id, authUserId };
}

describe("Live Global Search (/api/search) — 5 RBAC Roles, Cross-Tenant Isolation & Validation", () => {
  let ownerPool!: Pool;
  const createdOrgIds: string[] = [];
  const createdDomainUserIds: string[] = [];
  const createdAuthUserIds: string[] = [];

  const uniqueToken = `GSRCH-${randomBytes(4).toString("hex").toUpperCase()}`;
  const orderRef = `${uniqueToken}-ORD-01`;
  const consignmentId = `${uniqueToken}-CN-01`;
  const courierCode = `${uniqueToken}-CR`;
  const batchRef = `${uniqueToken}-BATCH-01`;
  const receiptRef = `${uniqueToken}-RCPT-01`;

  let orgAId = "";
  let orgBId = "";
  let ownerA!: CookieJar;
  let adminA!: CookieJar;
  let financeA!: CookieJar;
  let opsA!: CookieJar;
  let viewerA!: CookieJar;
  let ownerB!: CookieJar;

  before(async () => {
    const runtimeEnv = parseEnvFile(RUNTIME_ENV_FILE);
    const migEnv = parseEnvFile(MIGRATION_ENV_FILE);
    const ownerUrl = migEnv.DATABASE_URL_UNPOOLED || runtimeEnv.DATABASE_URL_UNPOOLED;
    assert.ok(ownerUrl, "Missing DATABASE_URL_UNPOOLED");
    assert.ok(ownerUrl.includes(REQUIRED_DEV_PREFIX), "Must run on isolated dev DB");
    assert.ok(!ownerUrl.includes(FORBIDDEN_PROD_PREFIX), "Production DB forbidden");

    ownerPool = new Pool({ connectionString: ownerUrl, max: 3 });
    await ownerPool.query(`DELETE FROM auth.rate_limit`);

    // Create Tenant A Owner + 4 role members, and Tenant B Owner
    const uOwnerA = await registerAndLogin(ownerPool, "gs-owner-a");
    const uAdminA = await registerAndLogin(ownerPool, "gs-admin-a");
    const uFinanceA = await registerAndLogin(ownerPool, "gs-finance-a");
    const uOpsA = await registerAndLogin(ownerPool, "gs-ops-a");
    const uViewerA = await registerAndLogin(ownerPool, "gs-viewer-a");
    const uOwnerB = await registerAndLogin(ownerPool, "gs-owner-b");

    for (const u of [uOwnerA, uAdminA, uFinanceA, uOpsA, uViewerA, uOwnerB]) {
      createdDomainUserIds.push(u.domainUserId);
      createdAuthUserIds.push(u.authUserId);
    }

    ownerA = uOwnerA.jar;
    adminA = uAdminA.jar;
    financeA = uFinanceA.jar;
    opsA = uOpsA.jar;
    viewerA = uViewerA.jar;
    ownerB = uOwnerB.jar;

    // Onboard Org A and Org B
    const onbA = await apiFetch(ownerA, "/api/organizations/onboarding", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ businessName: `Search Org A ${uniqueToken}` }),
    });
    assert.equal(onbA.status, 201, `Org A onboarding failed: ${JSON.stringify(onbA.json)}`);
    orgAId =
      ((onbA.json?.organization as { id?: string } | undefined)?.id ??
        (onbA.json?.data as { organization?: { id?: string } } | undefined)?.organization?.id) ||
      "";
    assert.ok(orgAId, `Missing orgAId in ${JSON.stringify(onbA.json)}`);
    createdOrgIds.push(orgAId);

    const onbB = await apiFetch(ownerB, "/api/organizations/onboarding", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ businessName: `Search Org B ${uniqueToken}` }),
    });
    assert.equal(onbB.status, 201, `Org B onboarding failed: ${JSON.stringify(onbB.json)}`);
    orgBId =
      ((onbB.json?.organization as { id?: string } | undefined)?.id ??
        (onbB.json?.data as { organization?: { id?: string } } | undefined)?.organization?.id) ||
      "";
    assert.ok(orgBId, `Missing orgBId in ${JSON.stringify(onbB.json)}`);
    createdOrgIds.push(orgBId);

    // Add ADMIN, FINANCE, OPERATIONS, VIEWER memberships to Org A
    const roleMembers = [
      { userId: uAdminA.domainUserId, role: "ADMIN", jar: adminA },
      { userId: uFinanceA.domainUserId, role: "FINANCE", jar: financeA },
      { userId: uOpsA.domainUserId, role: "OPERATIONS", jar: opsA },
      { userId: uViewerA.domainUserId, role: "VIEWER", jar: viewerA },
    ];
    for (const m of roleMembers) {
      await ownerPool.query(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, $3, 'ACTIVE')`,
        [orgAId, m.userId, m.role],
      );
      m.jar.set(ACTIVE_ORG_COOKIE_NAME, orgAId);
    }
    ownerA.set(ACTIVE_ORG_COOKIE_NAME, orgAId);
    ownerB.set(ACTIVE_ORG_COOKIE_NAME, orgBId);

    // Seed Org A records via real authenticated REST APIs (exercises full RLS + SECURITY DEFINER gateways)
    const cRes = await apiFetch(ownerA, "/api/couriers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: courierCode,
        displayName: `Courier ${uniqueToken}`,
      }),
    });
    assert.equal(cRes.status, 201, `Courier seed failed: ${JSON.stringify(cRes.json)}`);
    const cData = cRes.json?.data as { id?: string; courier?: { id?: string } } | undefined;
    const courierId = cData?.courier?.id ?? cData?.id ?? "";
    assert.ok(courierId, `Missing courierId in ${JSON.stringify(cRes.json)}`);

    const oRes = await apiFetch(ownerA, "/api/orders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": `gs-ord-${randomBytes(6).toString("hex")}`,
      },
      body: JSON.stringify({
        externalOrderRef: orderRef,
        orderDate: "2026-12-01",
        expectedCodPoisha: "250000",
        customerName: `Customer ${uniqueToken}`,
      }),
    });
    assert.equal(oRes.status, 201, `Order seed failed: ${JSON.stringify(oRes.json)}`);
    const oData = oRes.json?.data as { id?: string; order?: { id?: string } } | undefined;
    const orderId = oData?.order?.id ?? oData?.id ?? "";
    assert.ok(orderId, `Missing orderId in ${JSON.stringify(oRes.json)}`);

    const sRes = await apiFetch(ownerA, "/api/shipments", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": `gs-shp-${randomBytes(6).toString("hex")}`,
      },
      body: JSON.stringify({
        orderId,
        courierId,
        consignmentId,
        dispatchDate: "2026-12-01",
      }),
    });
    assert.equal(sRes.status, 201, `Shipment seed failed: ${JSON.stringify(sRes.json)}`);

    // Seed synthetic settlement_batches & receipts rows directly on isolated dev DB
    const batchId = randomUUID();
    const receiptId = randomUUID();
    await ownerPool.query(
      `INSERT INTO public.settlement_batches (id, organization_id, courier_id, external_batch_ref, period_start, period_end, statement_date, currency_code, courier_reported_settlement_poisha, status)
       VALUES ($1, $2, $3, $4, '2026-12-01', '2026-12-02', '2026-12-02', 'BDT', 240000, 'OPEN')`,
      [batchId, orgAId, courierId, batchRef],
    );
    await ownerPool.query(
      `INSERT INTO public.receipts (id, organization_id, courier_id, recorded_by_user_id, reference, received_date, currency_code, amount_poisha, payment_channel, status)
       VALUES ($1, $2, $3, $4, $5, '2026-12-02', 'BDT', 240000, 'BANK_TRANSFER', 'RECORDED')`,
      [receiptId, orgAId, courierId, uOwnerA.domainUserId, receiptRef],
    );
  });

  after(async () => {
    if (ownerPool) {
      for (const orgId of createdOrgIds) {
        await ownerPool.query(`DELETE FROM public.receipts WHERE organization_id = $1`, [orgId]).catch(() => {});
        await ownerPool.query(`DELETE FROM public.settlement_batches WHERE organization_id = $1`, [orgId]).catch(() => {});
        await ownerPool.query(`DELETE FROM public.shipments WHERE organization_id = $1`, [orgId]).catch(() => {});
        await ownerPool.query(`DELETE FROM public.orders WHERE organization_id = $1`, [orgId]).catch(() => {});
        await ownerPool.query(`DELETE FROM public.couriers WHERE organization_id = $1`, [orgId]).catch(() => {});
        await ownerPool.query(`DELETE FROM public.organization_memberships WHERE organization_id = $1`, [orgId]).catch(() => {});
        await ownerPool.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => {});
      }
      for (const uid of createdDomainUserIds) {
        await ownerPool.query(`DELETE FROM public.users WHERE id = $1`, [uid]).catch(() => {});
      }
      for (const aid of createdAuthUserIds) {
        await ownerPool.query(`DELETE FROM auth."session" WHERE user_id = $1`, [aid]).catch(() => {});
        await ownerPool.query(`DELETE FROM auth."account" WHERE user_id = $1`, [aid]).catch(() => {});
        await ownerPool.query(`DELETE FROM auth."user" WHERE id = $1`, [aid]).catch(() => {});
      }
      await ownerPool.end();
    }
  });

  test("GS-1: Unauthenticated requests fail closed with 401 and POST returns 405", async () => {
    const unauth = await apiFetch(null, `/api/search?q=${encodeURIComponent(uniqueToken)}`);
    assert.equal(unauth.status, 401);

    const postRes = await apiFetch(ownerA, "/api/search", { method: "POST" });
    assert.equal(postRes.status, 405);
  });

  test("GS-2: OWNER, ADMIN, and FINANCE in Tenant A receive authorized operational and financial search results", async () => {
    for (const [roleName, jar] of [
      ["OWNER", ownerA],
      ["ADMIN", adminA],
      ["FINANCE", financeA],
    ] as const) {
      const res = await apiFetch(jar, `/api/search?q=${encodeURIComponent(uniqueToken)}`);
      assert.equal(res.status, 200, `${roleName} search failed`);
      const data = res.json?.data as {
        role: string;
        searchedScopes: string[];
        results: Array<{ entityType: string; title: string }>;
      };
      assert.equal(data.role, roleName);
      const types = new Set(data.results.map((r) => r.entityType));
      assert.ok(types.has("order"), `${roleName} should see order`);
      assert.ok(types.has("shipment"), `${roleName} should see shipment`);
      assert.ok(types.has("courier"), `${roleName} should see courier`);
      assert.ok(types.has("settlement"), `${roleName} should see settlement`);
      assert.ok(types.has("receipt"), `${roleName} should see receipt`);
    }
  });

  test("GS-3: OPERATIONS role is strictly blocked from unauthorized financial search scopes (settlements, receipts, discrepancies)", async () => {
    const res = await apiFetch(opsA, `/api/search?q=${encodeURIComponent(uniqueToken)}`);
    assert.equal(res.status, 200);
    const data = res.json?.data as {
      role: string;
      searchedScopes: string[];
      results: Array<{ entityType: string; title: string }>;
    };
    assert.equal(data.role, "OPERATIONS");
    assert.equal(data.searchedScopes.includes("settlement"), false);
    assert.equal(data.searchedScopes.includes("receipt"), false);
    assert.equal(data.searchedScopes.includes("discrepancy"), false);

    const types = new Set(data.results.map((r) => r.entityType));
    assert.ok(types.has("order"));
    assert.ok(types.has("shipment"));
    assert.ok(types.has("courier"));
    assert.equal(types.has("settlement"), false);
    assert.equal(types.has("receipt"), false);
    assert.equal(types.has("discrepancy"), false);
  });

  test("GS-4: VIEWER role receives only read-authorized scopes and excludes restricted discrepancy scope", async () => {
    const res = await apiFetch(viewerA, `/api/search?q=${encodeURIComponent(uniqueToken)}`);
    assert.equal(res.status, 200);
    const data = res.json?.data as {
      role: string;
      searchedScopes: string[];
      results: Array<{ entityType: string }>;
    };
    assert.equal(data.role, "VIEWER");
    assert.equal(data.searchedScopes.includes("discrepancy"), false);
    assert.equal(data.results.some((r) => r.entityType === "discrepancy"), false);
  });

  test("GS-5: Tenant B OWNER cannot discover ANY Tenant A records (zero cross-tenant leakage)", async () => {
    for (const q of [uniqueToken, orderRef, consignmentId, courierCode, batchRef, receiptRef]) {
      const res = await apiFetch(ownerB, `/api/search?q=${encodeURIComponent(q)}`);
      assert.equal(res.status, 200);
      const data = res.json?.data as { results: unknown[] };
      assert.equal(
        data.results.length,
        0,
        `Cross-tenant leakage detected for query ${q}`,
      );
    }
  });

  test("GS-6: Input validation rejects short queries (<2 chars) safely and escapes SQL LIKE wildcards", async () => {
    const shortRes = await apiFetch(ownerA, "/api/search?q=A");
    assert.equal(shortRes.status, 200);
    assert.equal((shortRes.json?.data as { results: unknown[] }).results.length, 0);

    // SQL wildcard injection attempt ("%%") must be escaped literally and NOT dump all rows
    const wildRes = await apiFetch(ownerA, "/api/search?q=%25%25");
    assert.equal(wildRes.status, 200);
    assert.equal((wildRes.json?.data as { results: unknown[] }).results.length, 0);

    // Overlong query (>80 chars) is safely truncated
    const longQ = "X".repeat(200);
    const longRes = await apiFetch(ownerA, `/api/search?q=${longQ}`);
    assert.equal(longRes.status, 200);
    assert.equal((longRes.json?.data as { query: string }).query.length, 80);
  });
});
