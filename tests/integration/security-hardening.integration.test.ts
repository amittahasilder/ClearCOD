import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { buildGlobalSecurityHeaders } from "../../src/lib/security/http-headers.ts";
import { evaluateSyntheticImportPolicy } from "../../src/server/services/import-preview-policy.ts";
import { evaluateLegacyAllocationReleasePolicy } from "../../src/server/services/production-release-policy.ts";
import { sanitizeCsvCell } from "../../src/lib/reconciliation/csv-export.ts";

function loadEnvValue(filePath: string, key: string): string | undefined {
  if (!existsSync(filePath)) return undefined;
  for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    if (k !== key) continue;
    let v = line.slice(eq + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    return v;
  }
  return undefined;
}

const BASE_URL = process.env.CLEARCOD_TEST_BASE_URL ?? "http://127.0.0.1:3001";

function assertNoSecretOrStackLeak(bodyText: string): void {
  assert.doesNotMatch(bodyText, /npg_[A-Za-z0-9_-]+/);
  assert.doesNotMatch(bodyText, /postgres(ql)?:\/\//i);
  assert.doesNotMatch(bodyText, /at\s+\S+\s+\(.*:\d+:\d+\)/);
  assert.doesNotMatch(bodyText, /BETTER_AUTH_SECRET/i);
  assert.doesNotMatch(bodyText, /DATABASE_URL/i);
}

test("Step 12A.1: Production vs development security header builder enforces CSP, HSTS, and disables unsafe-eval in prod", () => {
  const prodHeaders = new Map(
    buildGlobalSecurityHeaders("production").map((h) => [h.key, h.value]),
  );
  assert.equal(prodHeaders.get("X-Frame-Options"), "DENY");
  assert.equal(prodHeaders.get("X-Content-Type-Options"), "nosniff");
  assert.equal(
    prodHeaders.get("Referrer-Policy"),
    "strict-origin-when-cross-origin",
  );
  assert.equal(prodHeaders.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.match(
    prodHeaders.get("Strict-Transport-Security") ?? "",
    /max-age=63072000; includeSubDomains; preload/,
  );

  const prodCsp = prodHeaders.get("Content-Security-Policy") ?? "";
  assert.match(prodCsp, /default-src 'self'/);
  assert.match(prodCsp, /frame-ancestors 'none'/);
  assert.match(prodCsp, /object-src 'none'/);
  assert.match(prodCsp, /upgrade-insecure-requests/);
  assert.doesNotMatch(prodCsp, /unsafe-eval/);

  const devHeaders = new Map(
    buildGlobalSecurityHeaders("development").map((h) => [h.key, h.value]),
  );
  assert.equal(devHeaders.has("Strict-Transport-Security"), false);
  assert.match(
    devHeaders.get("Content-Security-Policy") ?? "",
    /frame-ancestors 'none'/,
  );
});

test("Step 12A.2: Production fail-closed release guards block both synthetic workflows and legacy receipt allocation", () => {
  const sampleOrgId = "11111111-1111-4111-8111-111111111111";

  const syntheticProd = evaluateSyntheticImportPolicy({
    nodeEnv: "production",
    enableSyntheticEnvFlag: "true",
    allowedOrgIdsEnv: sampleOrgId,
    allowlistFileOrgIds: [sampleOrgId],
    organizationId: sampleOrgId,
  });
  assert.equal(syntheticProd.allowed, false);
  if (!syntheticProd.allowed) {
    assert.equal(syntheticProd.code, "SYNTHETIC_IMPORT_DISABLED_IN_PRODUCTION");
    assert.equal(syntheticProd.statusCode, 403);
  }

  const legacyProd = evaluateLegacyAllocationReleasePolicy("production");
  assert.equal(legacyProd.allowed, false);
  if (!legacyProd.allowed) {
    assert.equal(legacyProd.code, "LEGACY_ALLOCATION_DISABLED_IN_PRODUCTION");
    assert.equal(legacyProd.statusCode, 403);
  }

  assert.equal(evaluateLegacyAllocationReleasePolicy("development").allowed, true);
  assert.equal(evaluateLegacyAllocationReleasePolicy("test").allowed, true);
});

test("Step 12A.3: CSV formula injection neutralization protects spreadsheet exports", () => {
  const dangerous = [
    "=SUM(A1:A10)",
    "+1+1",
    "-2+3",
    "@HYPERLINK(\"http://evil.example\")",
    "\t=cmd|' /C calc'!A0",
  ];
  for (const cell of dangerous) {
    const safe = sanitizeCsvCell(cell);
    const unquoted = safe.startsWith('"') ? safe.slice(1) : safe;
    assert.ok(
      unquoted.startsWith("'"),
      `Expected formula payload ${JSON.stringify(cell)} to be neutralized with leading quote, got ${JSON.stringify(safe)}`,
    );
  }
  assert.equal(sanitizeCsvCell("ORD-1001"), "ORD-1001");
  assert.equal(sanitizeCsvCell("1250.50"), "1250.50");
});

test("Step 12A.4: Live HTTP responses enforce security headers, suppress X-Powered-By, and set private no-store on auth & financial APIs", async () => {
  const homeRes = await fetch(`${BASE_URL}/`, { redirect: "manual" });
  assert.equal(homeRes.status, 200);
  assert.equal(homeRes.headers.get("x-powered-by"), null);
  assert.equal(homeRes.headers.get("x-frame-options"), "DENY");
  assert.equal(homeRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    homeRes.headers.get("referrer-policy"),
    "strict-origin-when-cross-origin",
  );
  assert.match(homeRes.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.match(homeRes.headers.get("permissions-policy") ?? "", /camera=\(\)/);

  const authRes = await fetch(`${BASE_URL}/api/auth/get-session`, {
    redirect: "manual",
  });
  assert.equal(authRes.headers.get("x-powered-by"), null);
  const authCacheControl = authRes.headers.get("cache-control") ?? "";
  assert.match(authCacheControl, /private/i);
  assert.match(authCacheControl, /no-store/i);
  assertNoSecretOrStackLeak(await authRes.text());

  const apiRes = await fetch(`${BASE_URL}/api/reports/overview`, {
    redirect: "manual",
  });
  assert.equal(apiRes.status, 401);
  const apiCacheControl = apiRes.headers.get("cache-control") ?? "";
  assert.match(apiCacheControl, /private/i);
  assert.match(apiCacheControl, /no-store/i);
  assertNoSecretOrStackLeak(await apiRes.text());
});

test("Step 12A.5: Live HTTP unauthenticated, cross-origin CSRF, open-redirect, and malicious input probes fail closed without leakage", async () => {
  const protectedEndpoints = [
    "/api/orders",
    "/api/shipments",
    "/api/settlements",
    "/api/receipts",
    "/api/receipt-allocations",
    "/api/reports/overview",
    "/api/reports/export?report=settlements",
  ];

  for (const endpoint of protectedEndpoints) {
    const res = await fetch(`${BASE_URL}${endpoint}`, { redirect: "manual" });
    assert.equal(
      res.status,
      401,
      `Expected 401 for unauthenticated GET ${endpoint}, got ${res.status}`,
    );
    assertNoSecretOrStackLeak(await res.text());
  }

  // Open redirect / untrusted callback rejection
  const evilRedirectRes = await fetch(
    `${BASE_URL}/api/auth/get-session?callbackURL=${encodeURIComponent("https://evil.example/steal")}`,
    { redirect: "manual" },
  );
  assert.equal(evilRedirectRes.status, 403);
  assertNoSecretOrStackLeak(await evilRedirectRes.text());

  // Cross-origin CSRF rejection on financial/operational mutations
  const mutationEndpoints = [
    "/api/orders",
    "/api/settlements",
    "/api/receipts",
    "/api/receipt-allocations",
  ];
  for (const endpoint of mutationEndpoints) {
    const res = await fetch(`${BASE_URL}${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({
        probe: "<script>alert(1)</script>' OR 1=1 --",
      }),
    });
    assert.equal(
      res.status,
      403,
      `Expected 403 INVALID_ORIGIN for cross-origin POST ${endpoint}, got ${res.status}`,
    );
    const body = await res.text();
    assert.match(body, /INVALID_ORIGIN/);
    assertNoSecretOrStackLeak(body);
  }
});

test("Step 12A.6: Live PostgreSQL security posture — RLS/FORCE RLS, SECURITY DEFINER hardening, least privilege, provenance isolation, and role count", async () => {
  const directUrl =
    process.env.DATABASE_URL_UNPOOLED ??
    loadEnvValue(".env.migration.local", "DATABASE_URL_UNPOOLED");
  assert.ok(directUrl, "DATABASE_URL_UNPOOLED must be configured");
  assert.match(directUrl, /ep-young-thunder-bi5ywtn5/i);
  assert.doesNotMatch(directUrl, /ep-billowing-glade/i);

  const client = new Client({
    connectionString: directUrl,
    ssl: { rejectUnauthorized: true },
  });
  await client.connect();
  try {
    // 1. RLS + FORCE RLS on all 17 tenant-scoped public tables (public.users is global identity map)
    const rlsRes = await client.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname
    `);
    assert.equal(rlsRes.rows.length, 18);
    const nonRls = rlsRes.rows
      .filter((r) => !r.relrowsecurity || !r.relforcerowsecurity)
      .map((r) => r.relname);
    assert.deepEqual(nonRls, ["users"]);

    // 2. All SECURITY DEFINER functions owned by dedicated NOLOGIN NOSUPERUSER NOBYPASSRLS roles with pinned search_path and zero PUBLIC/clearcod_auth execute
    const secdefRes = await client.query<{
      proname: string;
      owner_name: string;
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
      proconfig: string[] | null;
      public_exec: boolean;
      auth_exec: boolean;
    }>(`
      SELECT
        p.proname,
        pg_get_userbyid(p.proowner) AS owner_name,
        r.rolcanlogin,
        r.rolsuper,
        r.rolbypassrls,
        p.proconfig,
        has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
        has_function_privilege('clearcod_auth', p.oid, 'EXECUTE') AS auth_exec
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_roles r ON r.oid = p.proowner
      WHERE n.nspname = 'public' AND p.prosecdef = true
    `);
    assert.ok(secdefRes.rows.length >= 52);
    for (const fn of secdefRes.rows) {
      assert.equal(fn.rolcanlogin, false, `${fn.proname} owner must be NOLOGIN`);
      assert.equal(fn.rolsuper, false, `${fn.proname} owner must be NOSUPERUSER`);
      assert.equal(fn.rolbypassrls, false, `${fn.proname} owner must be NOBYPASSRLS`);
      assert.ok(
        (fn.proconfig ?? []).some((c) => c.startsWith("search_path=")),
        `${fn.proname} must have pinned search_path`,
      );
      assert.equal(fn.public_exec, false, `${fn.proname} must revoke PUBLIC EXECUTE`);
      assert.equal(fn.auth_exec, false, `${fn.proname} must revoke clearcod_auth EXECUTE`);
    }

    // 3. clearcod_app has ZERO direct DML on core financial & operational tables
    const dmlRes = await client.query<{ table_name: string; privilege_type: string }>(`
      SELECT table_name, privilege_type
      FROM information_schema.role_table_grants
      WHERE grantee = 'clearcod_app'
        AND table_schema = 'public'
        AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
        AND table_name IN (
          'orders', 'shipments', 'settlement_batches', 'settlement_items',
          'receipts', 'receipt_allocations', 'audit_logs', 'reconciliation_runs'
        )
    `);
    assert.deepEqual(dmlRes.rows, []);

    // 4. Zero rows marked eligible_for_real_*
    const provRes = await client.query<{
      real_batches: number;
      real_receipts: number;
      real_runs: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM public.settlement_batches WHERE eligible_for_real_settlement = true) AS real_batches,
        (SELECT count(*)::int FROM public.receipts WHERE eligible_for_real_allocation = true) AS real_receipts,
        (SELECT count(*)::int FROM public.reconciliation_runs WHERE eligible_for_real_settlement = true) AS real_runs
    `);
    assert.deepEqual(provRes.rows[0], {
      real_batches: 0,
      real_receipts: 0,
      real_runs: 0,
    });

    // 5. Permanent database roles = 13, temporary roles = 0
    const rolesRes = await client.query<{ rolname: string }>(`
      SELECT rolname FROM pg_roles
      WHERE rolname LIKE 'clearcod%'
      ORDER BY rolname
    `);
    assert.equal(rolesRes.rows.length, 13);
    const tempRoles = rolesRes.rows.filter((r) => /temp|tmp|test/i.test(r.rolname));
    assert.deepEqual(tempRoles, []);
  } finally {
    await client.end();
  }
});
