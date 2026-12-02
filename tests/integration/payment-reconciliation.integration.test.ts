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
import { allocateSyntheticReceiptViaSecureGateway } from "../../src/server/services/receipt-allocation.ts";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const APP_BASE_URL = "http://127.0.0.1:3001";
const CAPTURE_FILE = ".tmp-email-capture/outbox.jsonl";
const ALLOWLIST_FILE = ".tmp-email-capture/synthetic-import-allowlist.json";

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

describe("ClearCOD Step 10C — Secure Receipt Allocation & Payment Reconciliation Live Integration Suite", () => {
  const runTag = `s10c-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;
  let appPool!: Pool;

  let orgAId = "";
  let orgBId = "";
  let courierA1Id = "";
  let courierA2Id = "";
  let courierBId = "";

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

  // Seeded records for Step 10C tests
  let batchScenarioId = ""; // expected 283000, reported 281000, variance 2000
  let batchMulti1Id = ""; // positive 100000
  let batchMulti2Id = ""; // positive 100000
  let batchZeroId = ""; // reported 0
  let batchNegId = ""; // reported -50000
  let batchBigIntId = ""; // reported 9007199254740993 (> MAX_SAFE_INTEGER)
  let batchRaceId = ""; // positive 100000
  let batchOrgBId = ""; // Org B positive synthetic
  let legacyBatchId = "";
  let legacyReceiptId = "";

  let receiptScenario1Id = ""; // 180000
  let receiptScenario2Id = ""; // 101000
  let receiptMultiId = ""; // 150000 (allocated to batchMulti1 + batchMulti2)
  let receiptCourier2Id = ""; // 50000 on courierA2
  let receiptBigIntId = ""; // 9007199254740993
  let receiptRaceId = ""; // 100000
  let receiptOrgBId = ""; // Org B synthetic receipt

  let createdAllocationId = "";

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
    if (options.body !== undefined) {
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
    label: string,
  ): Promise<{
    email: string;
    authUserId: string;
    domainUserId: string;
    jar: CookieJar;
  }> {
    const email = `${runTag}-${label}@clearcod.local`;
    const password = `ClearCOD!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();

    const signUp = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `S10C ${label}`, email, password },
    });
    assert.equal(signUp.res.status, 200, `Signup ${label} failed: ${signUp.text}`);

    const emails = readCapturedEmails().filter((e) => e.to === email);
    const verifyEmail = emails.at(-1);
    assert.ok(verifyEmail, `Missing verification email for ${email}`);
    const verifyUrl = new URL(extractUrlFromText(verifyEmail.text, "/api/auth/verify-email"));
    const verifyRes = await apiFetch(`${verifyUrl.pathname}${verifyUrl.search}`, { jar });
    assert.ok(verifyRes.res.status === 200 || verifyRes.res.status === 302);

    const signIn = await apiFetch("/api/auth/sign-in/email", {
      method: "POST",
      jar,
      body: { email, password },
    });
    assert.equal(signIn.res.status, 200, `Sign-in ${label} failed: ${signIn.text}`);

    const mapRes = await apiFetch("/api/account/profile-setup", {
      method: "POST",
      jar,
      body: {},
    });
    assert.ok(
      mapRes.res.status === 200 || mapRes.res.status === 201,
      `Profile setup ${label} failed: ${mapRes.text}`,
    );

    const authRow = await authClient.query<{ id: string }>(
      `SELECT id FROM auth."user" WHERE lower(email) = lower($1)`,
      [email],
    );
    const authUserId = authRow.rows[0]!.id;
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

  async function seedSyntheticBatch(params: {
    orgId: string;
    courierId: string;
    creatorUserId: string;
    ref: string;
    expectedPoisha: string;
    reportedPoisha: string;
    variancePoisha: string;
    seedItem?: boolean;
  }): Promise<string> {
    const hash64 = randomBytes(32).toString("hex");
    const impRes = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.import_records (
         organization_id, courier_id, uploaded_by_user_id,
         import_type, original_filename, file_sha256, byte_size,
         row_count, status
       )
       VALUES (
         $1, $2, $3,
         'SETTLEMENT_STATEMENT', $4, $5, 128,
         1, 'PROCESSED'
       )
       RETURNING id`,
      [params.orgId, params.courierId, params.creatorUserId, `${params.ref}.csv`, hash64],
    );
    const importRecordId = impRes.rows[0]!.id;

    const runIdempKey = `seed-rr-${randomBytes(6).toString("hex")}`;
    const runRes = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.reconciliation_runs (
         organization_id, import_record_id, courier_id, created_by_user_id,
         run_number, status, is_synthetic_test, eligible_for_real_settlement,
         adapter_id, adapter_version, rule_provider_id, rule_version,
         courier_row_version, input_fingerprint, currency_code,
         total_source_rows, unique_business_event_rows, duplicate_skipped_count,
         matched_amount_count, positive_variance_count, negative_variance_count,
         expected_unavailable_count, reported_unavailable_count,
         review_required_count, missing_input_count,
         reconciled_rows_count, discrepancy_case_count, is_complete,
         complete_expected_net_poisha, complete_reported_net_poisha, complete_signed_variance_poisha,
         partial_included_rows_count, partial_excluded_rows_count,
         partial_expected_net_poisha, partial_reported_net_poisha, partial_signed_variance_poisha,
         idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response
       )
       VALUES (
         $1, $2, $3, $4,
         1, 'ACTIVE', true, false,
         'steadfast-csv-v1', '1.0.0', 'steadfast-bd-v1', '1.0.0',
         1, $5, 'BDT',
         1, 1, 0,
         1, 0, 0,
         0, 0,
         0, 0,
         1, 0, true,
         $6::bigint, $7::bigint, $8::bigint,
         1, 0,
         $6::bigint, $7::bigint, $8::bigint,
         $9, $4, $5, '{}'::jsonb
       )
       RETURNING id`,
      [
        params.orgId,
        importRecordId,
        params.courierId,
        params.creatorUserId,
        hash64,
        params.expectedPoisha,
        params.reportedPoisha,
        params.variancePoisha,
        runIdempKey,
      ],
    );
    const runId = runRes.rows[0]!.id;

    const idempKey = `seed-sb-${randomBytes(6).toString("hex")}`;
    const res = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.settlement_batches (
         organization_id, courier_id, import_record_id, source_reconciliation_run_id,
         external_batch_ref,
         period_start, period_end, statement_date, currency_code,
         courier_reported_settlement_poisha, status, notes,
         provenance_class, eligible_for_real_settlement,
         created_by_user_id, item_count,
         expected_settlement_poisha, signed_variance_poisha,
         idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response
       )
       VALUES (
         $1, $2, $3, $4,
         $5,
         '2026-11-01'::date, '2026-11-15'::date, '2026-11-16'::date, 'BDT',
         $6::bigint, 'OPEN', 'Step 10C seeded synthetic batch',
         'SYNTHETIC_TEST', false,
         $7, 1,
         $8::bigint, $9::bigint,
         $10, $7, $11, '{}'::jsonb
       )
       RETURNING id`,
      [
        params.orgId,
        params.courierId,
        importRecordId,
        runId,
        params.ref,
        params.reportedPoisha,
        params.creatorUserId,
        params.expectedPoisha,
        params.variancePoisha,
        idempKey,
        hash64,
      ],
    );
    const batchId = res.rows[0]!.id;

    if (params.seedItem) {
      await ownerClient.query("BEGIN");
      try {
        await ownerClient.query(
          `SELECT set_config('app.current_org_id', $1, true)`,
          [params.orgId],
        );
        const shipRes = await ownerClient.query<{ id: string }>(
          `INSERT INTO public.shipments (
             organization_id, courier_id, consignment_id, status,
             dispatch_date, currency_code, cod_collected_poisha,
             delivery_charge_poisha, return_charge_poisha, other_charge_poisha, adjustment_poisha
           )
           VALUES (
             $1, $2, $3, 'DELIVERED',
             '2026-11-10'::date, 'BDT', $4::bigint,
             0, 0, 0, 0
           )
           RETURNING id`,
          [params.orgId, params.courierId, `CN-${params.ref}`, params.expectedPoisha],
        );
        await ownerClient.query(
          `INSERT INTO public.settlement_items (
             organization_id, settlement_batch_id, shipment_id,
             expected_cod_poisha, expected_delivery_charge_poisha,
             expected_return_charge_poisha, expected_other_charge_poisha,
             expected_adjustment_poisha, courier_reported_net_poisha,
             provenance_class, courier_id, business_event_key,
             expected_net_poisha, signed_variance_poisha
           )
           VALUES (
             $1, $2, $3,
             $4::bigint, 0, 0, 0, 0, $5::bigint,
             'SYNTHETIC_TEST', $6, $7,
             $4::bigint, $8::bigint
           )`,
          [
            params.orgId,
            batchId,
            shipRes.rows[0]!.id,
            params.expectedPoisha,
            params.reportedPoisha,
            params.courierId,
            randomBytes(32).toString("hex"),
            params.variancePoisha,
          ],
        );
        await ownerClient.query("COMMIT");
      } catch (err) {
        await ownerClient.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }
    return batchId;
  }

  async function seedSyntheticReceipt(params: {
    orgId: string;
    courierId: string;
    recorderUserId: string;
    ref: string;
    amountPoisha: string;
  }): Promise<string> {
    const idempKey = `seed-rc-${randomBytes(6).toString("hex")}`;
    const hash64 = randomBytes(32).toString("hex");
    const res = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.receipts (
         organization_id, courier_id, recorded_by_user_id,
         reference, received_date, currency_code, amount_poisha,
         payment_channel, status, note,
         provenance_class, eligible_for_real_allocation,
         idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response
       )
       VALUES (
         $1, $2, $3,
         $4, '2026-11-17'::date, 'BDT', $5::bigint,
         'BANK_TRANSFER', 'RECORDED', 'Step 10C seeded synthetic receipt',
         'SYNTHETIC_TEST', false,
         $6, $3, $7, '{}'::jsonb
       )
       RETURNING id`,
      [
        params.orgId,
        params.courierId,
        params.recorderUserId,
        params.ref,
        params.amountPoisha,
        idempKey,
        hash64,
      ],
    );
    return res.rows[0]!.id;
  }

  before(async () => {
    assert.ok(existsSync(RUNTIME_ENV_FILE), ".env.local required");
    assert.ok(existsSync(MIGRATION_ENV_FILE), ".env.migration.local required");
    process.loadEnvFile(RUNTIME_ENV_FILE);
    process.loadEnvFile(MIGRATION_ENV_FILE);

    const directUrl = assertSafeDevUrl(process.env.DATABASE_URL_UNPOOLED!, "DATABASE_URL_UNPOOLED");
    const appUrl = assertSafeDevUrl(process.env.DATABASE_URL!, "DATABASE_URL");
    const authUrl = assertSafeDevUrl(process.env.AUTH_DATABASE_URL!, "AUTH_DATABASE_URL");

    ownerClient = new Client({ connectionString: directUrl.toString() });
    authClient = new Client({ connectionString: authUrl.toString() });
    appPool = new Pool({ connectionString: appUrl.toString(), max: 8 });
    await ownerClient.connect();
    await authClient.connect();
    assertTlsVerified(ownerClient, "ownerClient");
    assertTlsVerified(authClient, "authClient");

    const ping = await fetch(`${APP_BASE_URL}/api/auth/ok`).catch(() => null);
    assert.ok(ping && ping.status === 200, "Local ClearCOD server must be running on 127.0.0.1:3001");

    await authClient.query(`DELETE FROM auth."rate_limit"`);

    // Register & verify users
    ownerA = await registerVerifyAndLogin("owner-a");
    adminA = await registerVerifyAndLogin("admin-a");
    financeA = await registerVerifyAndLogin("finance-a");
    demotedFinanceA = await registerVerifyAndLogin("demoted-fin");
    opsA = await registerVerifyAndLogin("ops-a");
    viewerA = await registerVerifyAndLogin("viewer-a");
    suspendedA = await registerVerifyAndLogin("suspended-a");
    ownerB = await registerVerifyAndLogin("owner-b");

    // Unverified user
    unverifiedJar = new CookieJar();
    const unvEmail = `${runTag}-unverified@clearcod.local`;
    const unvPass = `ClearCOD!${randomBytes(6).toString("hex")}9`;
    await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar: unverifiedJar,
      body: { name: "S10C Unverified", email: unvEmail, password: unvPass },
    });

    // Create Org A and Org B
    const orgARes = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar: ownerA.jar,
      body: { businessName: `S10C Org A ${runTag}`, country: "BD", currency: "BDT", timezone: "Asia/Dhaka" },
    });
    assert.equal(orgARes.res.status, 201, `Create Org A failed: ${orgARes.text}`);
    orgAId = String((orgARes.json?.organization as { id: string }).id);

    const orgBRes = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar: ownerB.jar,
      body: { businessName: `S10C Org B ${runTag}`, country: "BD", currency: "BDT", timezone: "Asia/Dhaka" },
    });
    assert.equal(orgBRes.res.status, 201, `Create Org B failed: ${orgBRes.text}`);
    orgBId = String((orgBRes.json?.organization as { id: string }).id);

    // Allowlist Org A & Org B for synthetic dev operations
    mkdirSync(path.dirname(ALLOWLIST_FILE), { recursive: true });
    const existing = existsSync(ALLOWLIST_FILE)
      ? (JSON.parse(readFileSync(ALLOWLIST_FILE, "utf8")) as { allowedOrganizationIds?: string[] })
      : {};
    const ids = Array.from(new Set([...(existing.allowedOrganizationIds ?? []), orgAId, orgBId]));
    writeFileSync(ALLOWLIST_FILE, JSON.stringify({ allowedOrganizationIds: ids }, null, 2));

    // Add memberships to Org A
    const memberships: Array<{ userId: string; role: string; status: string }> = [
      { userId: adminA.domainUserId, role: "ADMIN", status: "ACTIVE" },
      { userId: financeA.domainUserId, role: "FINANCE", status: "ACTIVE" },
      { userId: demotedFinanceA.domainUserId, role: "FINANCE", status: "ACTIVE" },
      { userId: opsA.domainUserId, role: "OPERATIONS", status: "ACTIVE" },
      { userId: viewerA.domainUserId, role: "VIEWER", status: "ACTIVE" },
      { userId: suspendedA.domainUserId, role: "FINANCE", status: "SUSPENDED" },
    ];
    for (const m of memberships) {
      const mRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [orgAId, m.userId, m.role, m.status],
      );
      if (m.userId === demotedFinanceA.domainUserId) {
        demotedMembershipId = mRes.rows[0]!.id;
      }
    }

    for (const u of [ownerA, adminA, financeA, demotedFinanceA, opsA, viewerA, suspendedA]) {
      u.jar.set(ACTIVE_ORG_COOKIE_NAME, orgAId);
    }
    ownerB.jar.set(ACTIVE_ORG_COOKIE_NAME, orgBId);

    // Seed couriers
    const c1 = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.couriers (organization_id, code, display_name, is_active)
       VALUES ($1, 'STEADFAST', 'Steadfast Courier', true) RETURNING id`,
      [orgAId],
    );
    courierA1Id = c1.rows[0]!.id;

    const c2 = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.couriers (organization_id, code, display_name, is_active)
       VALUES ($1, 'PATHAO', 'Pathao Courier', true) RETURNING id`,
      [orgAId],
    );
    courierA2Id = c2.rows[0]!.id;

    const cb = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.couriers (organization_id, code, display_name, is_active)
       VALUES ($1, 'STEADFAST', 'Steadfast Courier', true) RETURNING id`,
      [orgBId],
    );
    courierBId = cb.rows[0]!.id;

    // Seed synthetic settlement batches in Org A & Org B
    batchScenarioId = await seedSyntheticBatch({
      orgId: orgAId,
      courierId: courierA1Id,
      creatorUserId: ownerA.domainUserId,
      ref: `SYN-SCEN-${runTag}`,
      expectedPoisha: "283000",
      reportedPoisha: "281000",
      variancePoisha: "2000",
    });
    batchMulti1Id = await seedSyntheticBatch({
      orgId: orgAId,
      courierId: courierA1Id,
      creatorUserId: ownerA.domainUserId,
      ref: `SYN-M1-${runTag}`,
      expectedPoisha: "100000",
      reportedPoisha: "100000",
      variancePoisha: "0",
    });
    batchMulti2Id = await seedSyntheticBatch({
      orgId: orgAId,
      courierId: courierA1Id,
      creatorUserId: ownerA.domainUserId,
      ref: `SYN-M2-${runTag}`,
      expectedPoisha: "100000",
      reportedPoisha: "100000",
      variancePoisha: "0",
    });
    batchZeroId = await seedSyntheticBatch({
      orgId: orgAId,
      courierId: courierA1Id,
      creatorUserId: ownerA.domainUserId,
      ref: `SYN-ZERO-${runTag}`,
      expectedPoisha: "0",
      reportedPoisha: "0",
      variancePoisha: "0",
    });
    batchNegId = await seedSyntheticBatch({
      orgId: orgAId,
      courierId: courierA1Id,
      creatorUserId: ownerA.domainUserId,
      ref: `SYN-NEG-${runTag}`,
      expectedPoisha: "-50000",
      reportedPoisha: "-50000",
      variancePoisha: "0",
    });
    batchBigIntId = await seedSyntheticBatch({
      orgId: orgAId,
      courierId: courierA1Id,
      creatorUserId: ownerA.domainUserId,
      ref: `SYN-BIG-${runTag}`,
      expectedPoisha: "9007199254740993",
      reportedPoisha: "9007199254740993",
      variancePoisha: "0",
    });
    batchRaceId = await seedSyntheticBatch({
      orgId: orgAId,
      courierId: courierA1Id,
      creatorUserId: ownerA.domainUserId,
      ref: `SYN-RACE-${runTag}`,
      expectedPoisha: "100000",
      reportedPoisha: "100000",
      variancePoisha: "0",
    });
    batchOrgBId = await seedSyntheticBatch({
      orgId: orgBId,
      courierId: courierBId,
      creatorUserId: ownerB.domainUserId,
      ref: `SYN-ORGB-${runTag}`,
      expectedPoisha: "100000",
      reportedPoisha: "100000",
      variancePoisha: "0",
    });

    // Seed synthetic receipts
    receiptScenario1Id = await seedSyntheticReceipt({
      orgId: orgAId,
      courierId: courierA1Id,
      recorderUserId: financeA.domainUserId,
      ref: `SYN-RCPT1-${runTag}`,
      amountPoisha: "180000",
    });
    receiptScenario2Id = await seedSyntheticReceipt({
      orgId: orgAId,
      courierId: courierA1Id,
      recorderUserId: adminA.domainUserId,
      ref: `SYN-RCPT2-${runTag}`,
      amountPoisha: "101000",
    });
    receiptMultiId = await seedSyntheticReceipt({
      orgId: orgAId,
      courierId: courierA1Id,
      recorderUserId: ownerA.domainUserId,
      ref: `SYN-RMULTI-${runTag}`,
      amountPoisha: "150000",
    });
    receiptCourier2Id = await seedSyntheticReceipt({
      orgId: orgAId,
      courierId: courierA2Id,
      recorderUserId: ownerA.domainUserId,
      ref: `SYN-RC2-${runTag}`,
      amountPoisha: "50000",
    });
    receiptBigIntId = await seedSyntheticReceipt({
      orgId: orgAId,
      courierId: courierA1Id,
      recorderUserId: ownerA.domainUserId,
      ref: `SYN-RBIG-${runTag}`,
      amountPoisha: "9007199254740993",
    });
    receiptRaceId = await seedSyntheticReceipt({
      orgId: orgAId,
      courierId: courierA1Id,
      recorderUserId: ownerA.domainUserId,
      ref: `SYN-RRACE-${runTag}`,
      amountPoisha: "100000",
    });
    receiptOrgBId = await seedSyntheticReceipt({
      orgId: orgBId,
      courierId: courierBId,
      recorderUserId: ownerB.domainUserId,
      ref: `SYN-RORGB-${runTag}`,
      amountPoisha: "100000",
    });

    // Seed legacy batch + legacy receipt in Org A for mixed-provenance & regression checks
    const legB = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.settlement_batches (
         organization_id, courier_id, external_batch_ref,
         period_start, period_end, statement_date, currency_code,
         courier_reported_settlement_poisha, status, notes
       )
       VALUES (
         $1, $2, $3,
         '2026-10-01'::date, '2026-10-15'::date, '2026-10-16'::date, 'BDT',
         50000, 'OPEN', 'Legacy regression batch'
       ) RETURNING id`,
      [orgAId, courierA1Id, `LEG-B-${runTag}`],
    );
    legacyBatchId = legB.rows[0]!.id;

    const legR = await ownerClient.query<{ id: string }>(
      `INSERT INTO public.receipts (
         organization_id, courier_id, recorded_by_user_id,
         reference, received_date, currency_code, amount_poisha,
         payment_channel, status, note
       )
       VALUES (
         $1, $2, $3,
         $4, '2026-10-17'::date, 'BDT', 50000,
         'BANK_TRANSFER', 'RECORDED', 'Legacy regression receipt'
       ) RETURNING id`,
      [orgAId, courierA1Id, ownerA.domainUserId, `LEG-R-${runTag}`],
    );
    legacyReceiptId = legR.rows[0]!.id;
  });

  after(async () => {
    // Cleanup seeded test data cleanly (disable immutability triggers ONLY inside teardown tx on dev DB? No — DELETE is allowed for owner on test org teardown except append-only audit_logs!)
    // Clean up allowlist entry
    if (existsSync(ALLOWLIST_FILE)) {
      try {
        const parsed = JSON.parse(readFileSync(ALLOWLIST_FILE, "utf8")) as {
          allowedOrganizationIds?: string[];
        };
        const remaining = (parsed.allowedOrganizationIds ?? []).filter(
          (id) => id !== orgAId && id !== orgBId,
        );
        if (remaining.length === 0) {
          rmSync(ALLOWLIST_FILE, { force: true });
        } else {
          writeFileSync(
            ALLOWLIST_FILE,
            JSON.stringify({ allowedOrganizationIds: remaining }, null, 2),
          );
        }
      } catch {
        // ignore
      }
    }
    await appPool?.end().catch(() => {});
    await ownerClient?.end().catch(() => {});
    await authClient?.end().catch(() => {});
  });

  test("PR-1: Auth, RBAC (all 5 roles + suspended + unverified), CSRF, 405, headers, and synthetic policy fail-closed", async () => {
    // Unauthenticated
    const unauthGet = await apiFetch("/api/receipt-allocations");
    assert.equal(unauthGet.res.status, 401);
    const unauthPost = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      body: {
        receiptId: receiptScenario1Id,
        settlementBatchId: batchScenarioId,
        allocatedPoisha: "1000",
        idempotencyKey: `unauth-${runTag}`,
      },
    });
    assert.equal(unauthPost.res.status, 401);

    // Unverified
    const unvRes = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: unverifiedJar,
      body: {
        receiptId: receiptScenario1Id,
        settlementBatchId: batchScenarioId,
        allocatedPoisha: "1000",
        idempotencyKey: `unv-${runTag}`,
      },
    });
    assert.equal(unvRes.res.status, 401);

    // CSRF cross-origin rejected
    const csrfRes = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      origin: "https://evil.example.com",
      body: {
        receiptId: receiptScenario1Id,
        settlementBatchId: batchScenarioId,
        allocatedPoisha: "1000",
        idempotencyKey: `csrf-${runTag}`,
      },
    });
    assert.equal(csrfRes.res.status, 403);

    // Method not allowed
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const mRes = await apiFetch("/api/receipt-allocations", {
        method,
        jar: ownerA.jar,
      });
      assert.equal(mRes.res.status, 405);
    }

    // RBAC: OPERATIONS denied GET and POST; VIEWER allowed GET, denied POST; SUSPENDED denied POST
    const opsGet = await apiFetch("/api/receipt-allocations", { jar: opsA.jar });
    assert.equal(opsGet.res.status, 403);
    const opsPost = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: opsA.jar,
      body: {
        receiptId: receiptScenario1Id,
        settlementBatchId: batchScenarioId,
        allocatedPoisha: "1000",
        idempotencyKey: `ops-${runTag}`,
      },
    });
    assert.equal(opsPost.res.status, 403);

    const viewerGet = await apiFetch("/api/receipt-allocations", { jar: viewerA.jar });
    assert.equal(viewerGet.res.status, 200);
    assert.equal(viewerGet.res.headers.get("cache-control"), "private, no-store");
    const viewerPost = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: viewerA.jar,
      body: {
        receiptId: receiptScenario1Id,
        settlementBatchId: batchScenarioId,
        allocatedPoisha: "1000",
        idempotencyKey: `viewer-${runTag}`,
      },
    });
    assert.equal(viewerPost.res.status, 403);

    const suspPost = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: suspendedA.jar,
      body: {
        receiptId: receiptScenario1Id,
        settlementBatchId: batchScenarioId,
        allocatedPoisha: "1000",
        idempotencyKey: `susp-${runTag}`,
      },
    });
    assert.equal(suspPost.res.status, 403);

    // Synthetic policy fail-closed unit checks (production + unapproved workspace)
    const prodPolicy = evaluateSyntheticImportPolicy({
      organizationId: orgAId,
      nodeEnv: "production",
      enableSyntheticEnvFlag: "true",
      allowedOrgIdsEnv: orgAId,
    });
    assert.equal(prodPolicy.allowed, false);
    assert.equal(prodPolicy.statusCode, 403);

    const unapprovedPolicy = evaluateSyntheticImportPolicy({
      organizationId: randomUUID(),
      nodeEnv: "development",
      enableSyntheticEnvFlag: "true",
      allowedOrgIdsEnv: orgAId,
    });
    assert.equal(unapprovedPolicy.allowed, false);
    assert.equal(unapprovedPolicy.statusCode, 403);
  });

  test("PR-2: Exact 283000/281000/180000 -> 101000 -> 0 scenario, signed variance unchanged (2000), API reads & audit logs", async () => {
    // Verify initial batch detail before allocation
    const beforeDetail = await apiFetch(`/api/settlements/${batchScenarioId}`, {
      jar: viewerA.jar,
    });
    assert.equal(beforeDetail.res.status, 200);
    const b0 = (beforeDetail.json?.data as { settlement: Record<string, unknown> }).settlement;
    assert.equal(b0.expectedSettlementPoisha, "283000");
    assert.equal(b0.courierReportedSettlementPoisha, "281000");
    assert.equal(b0.signedSettlementVariancePoisha, "2000");
    assert.equal(b0.confirmedReceiptsPoisha, "0");
    assert.equal(b0.awaitingConfirmationPoisha, "281000");
    assert.equal(b0.status, "OPEN");

    // Partial allocation #1: FINANCE allocates 180000 from receiptScenario1Id
    const alloc1 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptScenario1Id,
        settlementBatchId: batchScenarioId,
        allocatedPoisha: "180000",
        idempotencyKey: `scen-alloc1-${runTag}`,
      },
    });
    assert.equal(alloc1.res.status, 201, `Alloc 1 failed: ${alloc1.text}`);
    assert.equal(alloc1.res.headers.get("cache-control"), "private, no-store");
    const a1 = (alloc1.json?.data as { allocation: Record<string, unknown> }).allocation;
    createdAllocationId = String(a1.allocationId);
    assert.equal(a1.provenanceClass, "SYNTHETIC_TEST");
    assert.equal(a1.isSyntheticTest, true);
    assert.equal(a1.allocatedPoisha, "180000");
    assert.equal(a1.receiptRemainingPoisha, "0");
    assert.equal(a1.batchTotalAllocatedPoisha, "180000");
    assert.equal(a1.batchAwaitingConfirmationPoisha, "101000");
    assert.equal(a1.batchStatus, "PARTIALLY_CONFIRMED");
    assert.equal(a1.idempotentReplay, false);

    // Final allocation #2: ADMIN allocates 101000 from receiptScenario2Id
    const alloc2 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: adminA.jar,
      body: {
        receiptId: receiptScenario2Id,
        settlementBatchId: batchScenarioId,
        allocatedPoisha: "101000",
        idempotencyKey: `scen-alloc2-${runTag}`,
      },
    });
    assert.equal(alloc2.res.status, 201, `Alloc 2 failed: ${alloc2.text}`);
    const a2 = (alloc2.json?.data as { allocation: Record<string, unknown> }).allocation;
    assert.equal(a2.batchTotalAllocatedPoisha, "281000");
    assert.equal(a2.batchAwaitingConfirmationPoisha, "0");
    assert.equal(a2.batchStatus, "CONFIRMED");

    // Verify settlement detail: signed variance MUST remain 2000!
    const afterDetail = await apiFetch(`/api/settlements/${batchScenarioId}`, {
      jar: viewerA.jar,
    });
    assert.equal(afterDetail.res.status, 200);
    const b2 = (afterDetail.json?.data as { settlement: Record<string, unknown> }).settlement;
    assert.equal(b2.expectedSettlementPoisha, "283000");
    assert.equal(b2.courierReportedSettlementPoisha, "281000");
    assert.equal(b2.signedSettlementVariancePoisha, "2000");
    assert.equal(b2.confirmedReceiptsPoisha, "281000");
    assert.equal(b2.awaitingConfirmationPoisha, "0");
    assert.equal(b2.status, "CONFIRMED");
    assert.equal((b2.allocations as unknown[]).length, 2);
    assert.ok(
      (b2.auditLogs as Array<{ action: string }>).some(
        (x) => x.action === "SYNTHETIC_RECEIPT_ALLOCATED",
      ),
    );

    // Verify receipt detail
    const recDetail = await apiFetch(`/api/receipts/${receiptScenario1Id}`, {
      jar: viewerA.jar,
    });
    assert.equal(recDetail.res.status, 200);
    const rd = (recDetail.json?.data as { receipt: Record<string, unknown> }).receipt;
    assert.equal(rd.allocatedPoisha, "180000");
    assert.equal(rd.unallocatedPoisha, "0");
    assert.equal((rd.allocations as unknown[]).length, 1);

    // Verify GET /api/receipt-allocations?provenanceClass=SYNTHETIC_TEST
    const listRes = await apiFetch(
      `/api/receipt-allocations?provenanceClass=SYNTHETIC_TEST&settlementBatchId=${batchScenarioId}`,
      { jar: viewerA.jar },
    );
    assert.equal(listRes.res.status, 200);
    const items = (listRes.json?.data as { items: Array<Record<string, unknown>> }).items;
    assert.equal(items.length, 2);
    assert.ok(items.every((i) => i.provenanceClass === "SYNTHETIC_TEST" && i.isSyntheticTest === true));
  });

  test("PR-3: 1 receipt -> multi-settlement, duplicate pair rejection, receipt & batch over-allocation", async () => {
    // OWNER allocates 80000 from receiptMultiId (150000) to batchMulti1Id (100000)
    const m1 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptMultiId,
        settlementBatchId: batchMulti1Id,
        allocatedPoisha: "80000",
        idempotencyKey: `multi1-${runTag}`,
      },
    });
    assert.equal(m1.res.status, 201, `Multi 1 failed: ${m1.text}`);

    // Duplicate active pair rejected (409)
    const dup = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptMultiId,
        settlementBatchId: batchMulti1Id,
        allocatedPoisha: "1000",
        idempotencyKey: `multi-dup-${runTag}`,
      },
    });
    assert.equal(dup.res.status, 409);
    assert.equal((dup.json?.error as { code: string }).code, "DUPLICATE_ACTIVE_ALLOCATION");

    // Receipt over-allocation rejected (remaining is 70000, trying 80000)
    const overRec = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptMultiId,
        settlementBatchId: batchMulti2Id,
        allocatedPoisha: "80000",
        idempotencyKey: `over-rec-${runTag}`,
      },
    });
    assert.equal(overRec.res.status, 409);
    assert.equal((overRec.json?.error as { code: string }).code, "RECEIPT_OVER_ALLOCATION");

    // Valid allocation of remaining 70000 to batchMulti2Id (100000)
    const m2 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptMultiId,
        settlementBatchId: batchMulti2Id,
        allocatedPoisha: "70000",
        idempotencyKey: `multi2-${runTag}`,
      },
    });
    assert.equal(m2.res.status, 201);
    const m2Data = (m2.json?.data as { allocation: Record<string, unknown> }).allocation;
    assert.equal(m2Data.receiptRemainingPoisha, "0");
    assert.equal(m2Data.batchAwaitingConfirmationPoisha, "30000");

    // Batch over-allocation rejected (batchMulti2 has 30000 awaiting, trying 40000 from receiptRaceId)
    const overBatch = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptRaceId,
        settlementBatchId: batchMulti2Id,
        allocatedPoisha: "40000",
        idempotencyKey: `over-batch-${runTag}`,
      },
    });
    assert.equal(overBatch.res.status, 409);
    assert.equal((overBatch.json?.error as { code: string }).code, "BATCH_OVER_ALLOCATION");
  });

  test("PR-4: Mixed-provenance isolation and zero/negative settlement rejection", async () => {
    // Synthetic receipt -> Legacy batch MUST be rejected
    const mix1 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptRaceId,
        settlementBatchId: legacyBatchId,
        allocatedPoisha: "1000",
        idempotencyKey: `mix1-${runTag}`,
      },
    });
    assert.equal(mix1.res.status, 409);
    assert.equal((mix1.json?.error as { code: string }).code, "SYNTHETIC_RECEIPT_NOT_ALLOCATABLE");

    // Legacy receipt -> Synthetic batch MUST be rejected
    const mix2 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: legacyReceiptId,
        settlementBatchId: batchMulti2Id,
        allocatedPoisha: "1000",
        idempotencyKey: `mix2-${runTag}`,
      },
    });
    assert.equal(mix2.res.status, 409);
    assert.equal((mix2.json?.error as { code: string }).code, "SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE");

    // Zero settlement rejected & awaitingConfirmationPoisha === null
    const zeroDetail = await apiFetch(`/api/settlements/${batchZeroId}`, { jar: viewerA.jar });
    assert.equal(
      (zeroDetail.json?.data as { settlement: Record<string, unknown> }).settlement.awaitingConfirmationPoisha,
      null,
    );
    const allocZero = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptRaceId,
        settlementBatchId: batchZeroId,
        allocatedPoisha: "1000",
        idempotencyKey: `zero-${runTag}`,
      },
    });
    assert.equal(allocZero.res.status, 409);
    assert.equal((allocZero.json?.error as { code: string }).code, "BATCH_NON_POSITIVE_SETTLEMENT");

    // Negative settlement rejected & awaitingConfirmationPoisha === null
    const negDetail = await apiFetch(`/api/settlements/${batchNegId}`, { jar: viewerA.jar });
    assert.equal(
      (negDetail.json?.data as { settlement: Record<string, unknown> }).settlement.awaitingConfirmationPoisha,
      null,
    );
    const allocNeg = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptRaceId,
        settlementBatchId: batchNegId,
        allocatedPoisha: "1000",
        idempotencyKey: `neg-${runTag}`,
      },
    });
    assert.equal(allocNeg.res.status, 409);
    assert.equal((allocNeg.json?.error as { code: string }).code, "BATCH_NON_POSITIVE_SETTLEMENT");
  });

  test("PR-5: Cross-tenant, cross-courier, malformed/overflow, and > MAX_SAFE_INTEGER BIGINT precision", async () => {
    // Cross-tenant (Org A user using Org B receipt/batch) -> 404
    const crossTenant = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptOrgBId,
        settlementBatchId: batchOrgBId,
        allocatedPoisha: "1000",
        idempotencyKey: `xt-${runTag}`,
      },
    });
    assert.equal(crossTenant.res.status, 404);

    // Cross-courier -> 409 COURIER_MISMATCH
    const crossCourier = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptCourier2Id,
        settlementBatchId: batchMulti2Id,
        allocatedPoisha: "1000",
        idempotencyKey: `xc-${runTag}`,
      },
    });
    assert.equal(crossCourier.res.status, 409);
    assert.equal((crossCourier.json?.error as { code: string }).code, "COURIER_MISMATCH");

    // Malformed / zero / negative / overflow amounts -> 400
    for (const bad of ["0", "-500", "12.34", "9223372036854775808", "abc"]) {
      const badRes = await apiFetch("/api/receipt-allocations", {
        method: "POST",
        jar: ownerA.jar,
        body: {
          receiptId: receiptRaceId,
          settlementBatchId: batchRaceId,
          allocatedPoisha: bad,
          idempotencyKey: `bad-${randomUUID().slice(0, 8)}`,
        },
      });
      assert.equal(badRes.res.status, 400, `Expected 400 for amount ${bad}, got ${badRes.res.status}`);
    }

    // > MAX_SAFE_INTEGER exact BIGINT poisha precision (9007199254740993)
    const bigRes = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: ownerA.jar,
      body: {
        receiptId: receiptBigIntId,
        settlementBatchId: batchBigIntId,
        allocatedPoisha: "9007199254740993",
        idempotencyKey: `bigint-${runTag}`,
      },
    });
    assert.equal(bigRes.res.status, 201, `BigInt alloc failed: ${bigRes.text}`);
    const bigAlloc = (bigRes.json?.data as { allocation: Record<string, unknown> }).allocation;
    assert.equal(bigAlloc.allocatedPoisha, "9007199254740993");
    assert.equal(bigAlloc.allocatedBdt, "90071992547409.93");
    assert.equal(bigAlloc.batchAwaitingConfirmationPoisha, "0");
    assert.equal(bigAlloc.receiptRemainingPoisha, "0");
    assert.equal(bigAlloc.batchStatus, "CONFIRMED");
  });

  test("PR-6: Idempotency replay & conflict, plus concurrent allocation race protection", async () => {
    const idempKey = `idemp-race-${runTag}`;

    // Concurrent race: 2 simultaneous requests of 70000 against receiptRaceId (100000) and batchRaceId (100000)
    // One uses idempKey, one uses a distinct key -> exactly 1 succeeds (201), 1 fails (409)
    const [r1, r2] = await Promise.all([
      apiFetch("/api/receipt-allocations", {
        method: "POST",
        jar: ownerA.jar,
        body: {
          receiptId: receiptRaceId,
          settlementBatchId: batchRaceId,
          allocatedPoisha: "70000",
          idempotencyKey: idempKey,
        },
      }),
      apiFetch("/api/receipt-allocations", {
        method: "POST",
        jar: adminA.jar,
        body: {
          receiptId: receiptRaceId,
          settlementBatchId: batchRaceId,
          allocatedPoisha: "70000",
          idempotencyKey: `race-other-${runTag}`,
        },
      }),
    ]);

    const statuses = [r1.res.status, r2.res.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409], `Expected [201, 409] in race, got ${JSON.stringify(statuses)}`);

    const winnerKey = r1.res.status === 201 ? idempKey : `race-other-${runTag}`;
    const winnerJar = r1.res.status === 201 ? ownerA.jar : adminA.jar;
    const winnerAllocId = String(
      ((r1.res.status === 201 ? r1 : r2).json?.data as { allocation: { allocationId: string } })
        .allocation.allocationId,
    );

    // Idempotent replay: same key + same payload -> 200 with Idempotency-Replayed: true
    const replay = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: winnerJar,
      body: {
        receiptId: receiptRaceId,
        settlementBatchId: batchRaceId,
        allocatedPoisha: "70000",
        idempotencyKey: winnerKey,
      },
    });
    assert.equal(replay.res.status, 200);
    assert.equal(replay.res.headers.get("idempotency-replayed"), "true");
    const replayData = (replay.json?.data as { allocation: Record<string, unknown> }).allocation;
    assert.equal(replayData.allocationId, winnerAllocId);
    assert.equal(replayData.idempotentReplay, true);

    // Idempotency conflict: same key + different amount -> 409 IDEMPOTENCY_KEY_CONFLICT
    const conflict = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: winnerJar,
      body: {
        receiptId: receiptRaceId,
        settlementBatchId: batchRaceId,
        allocatedPoisha: "60000",
        idempotencyKey: winnerKey,
      },
    });
    assert.equal(conflict.res.status, 409);
    assert.equal((conflict.json?.error as { code: string }).code, "IDEMPOTENCY_KEY_CONFLICT");
  });

  test("PR-7: Role demotion, direct SQL bypass blocks (app & owner), immutability, and atomic rollback", async () => {
    // 1. Demote demotedFinanceA from FINANCE -> VIEWER via DB and verify immediate 403
    await ownerClient.query(
      `UPDATE public.organization_memberships SET role = 'VIEWER' WHERE id = $1`,
      [demotedMembershipId],
    );
    const demotedRes = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: demotedFinanceA.jar,
      body: {
        receiptId: receiptRaceId,
        settlementBatchId: batchMulti2Id,
        allocatedPoisha: "1000",
        idempotencyKey: `demoted-${runTag}`,
      },
    });
    assert.equal(demotedRes.res.status, 403);

    // 2. Direct DML by clearcod_app MUST fail with 42501
    const appClient = await appPool.connect();
    try {
      await assert.rejects(
        () =>
          appClient.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id,
               allocated_poisha, allocated_by_user_id, status, provenance_class
             ) VALUES ($1, $2, $3, 1000, $4, 'ACTIVE', 'SYNTHETIC_TEST')`,
            [orgAId, receiptRaceId, batchMulti2Id, ownerA.domainUserId],
          ),
        (err: { code?: string }) => err.code === "42501",
      );
    } finally {
      appClient.release();
    }

    // 3. Direct SQL INSERT by clearcod_owner WITHOUT gateway context MUST fail
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        `SELECT set_config('app.current_org_id', $1, true)`,
        [orgAId],
      );
      await assert.rejects(
        () =>
          ownerClient.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id,
               allocated_poisha, allocated_by_user_id, status, provenance_class
             ) VALUES ($1, $2, $3, 1000, $4, 'ACTIVE', 'SYNTHETIC_TEST')`,
            [orgAId, receiptRaceId, batchMulti2Id, ownerA.domainUserId],
          ),
        (err: { message?: string }) =>
          Boolean(
            err.message?.includes("SYNTHETIC_SETTLEMENT_NOT_ALLOCATABLE") ||
              err.message?.includes("SYNTHETIC_RECEIPT_NOT_ALLOCATABLE"),
          ),
      );
    } finally {
      await ownerClient.query("ROLLBACK").catch(() => {});
    }

    // 4. Direct UPDATE on synthetic allocation MUST fail (SYNTHETIC_ALLOCATION_IMMUTABLE)
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        `SELECT set_config('app.current_org_id', $1, true)`,
        [orgAId],
      );
      await assert.rejects(
        () =>
          ownerClient.query(
            `UPDATE public.receipt_allocations SET status = 'REVERSED', reversed_at = now() WHERE id = $1`,
            [createdAllocationId],
          ),
        (err: { message?: string }) => Boolean(err.message?.includes("SYNTHETIC_ALLOCATION_IMMUTABLE")),
      );
    } finally {
      await ownerClient.query("ROLLBACK").catch(() => {});
    }

    // 5. Atomic pre-commit rollback check via allocateSyntheticReceiptViaSecureGateway
    const countBefore = await ownerClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.receipt_allocations WHERE organization_id = $1 AND receipt_id = $2 AND settlement_batch_id = $3`,
      [orgAId, receiptRaceId, batchMulti2Id],
    );
    const rbClient = await appPool.connect();
    try {
      await assert.rejects(
        () =>
          allocateSyntheticReceiptViaSecureGateway(
            rbClient,
            {
              authUserId: ownerA.authUserId,
              organizationId: orgAId,
              actorRole: "OWNER",
              receiptId: receiptRaceId,
              settlementBatchId: batchMulti2Id,
              allocatedPoisha: BigInt(10000),
              idempotencyKey: `rb-${runTag}`,
            },
            {
              beforeCommitHook: async () => {
                throw new Error("INTENTIONAL_PRE_COMMIT_FAILURE");
              },
            },
          ),
        /INTENTIONAL_PRE_COMMIT_FAILURE/,
      );
    } finally {
      rbClient.release();
    }
    const countAfter = await ownerClient.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM public.receipt_allocations WHERE organization_id = $1 AND receipt_id = $2 AND settlement_batch_id = $3`,
      [orgAId, receiptRaceId, batchMulti2Id],
    );
    assert.equal(countAfter.rows[0]!.cnt, countBefore.rows[0]!.cnt);
  });

  test("PR-8: Dashboard summary strict isolation & legacy allocation positive control", async () => {
    // Dashboard summary MUST exclude all SYNTHETIC_TEST settlements, receipts, and allocations
    const sumBefore = await apiFetch("/api/dashboard/summary", { jar: viewerA.jar });
    assert.equal(sumBefore.res.status, 200);
    const finBefore = (
      sumBefore.json?.data as {
        financial: Record<string, unknown>;
      }
    ).financial;
    // Only the 1 legacy batch (50000) and 1 legacy receipt (50000) should appear; 0 allocations so far
    assert.equal(finBefore.settlementBatchesCount, 1);
    assert.equal(finBefore.recordedReceiptsCount, 1);
    assert.equal(finBefore.activeAllocationsCount, 0);
    assert.equal(finBefore.allocatedToSettlementsPoisha, "0");
    assert.equal(finBefore.awaitingConfirmationPoisha, "50000");

    // Legacy positive control: LEGACY_UNCLASSIFIED receipt -> LEGACY_UNCLASSIFIED batch still succeeds
    const legAlloc = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: legacyReceiptId,
        settlementBatchId: legacyBatchId,
        allocatedPoisha: "20000",
        idempotencyKey: `leg-ctrl-${runTag}`,
      },
    });
    assert.equal(legAlloc.res.status, 201, `Legacy alloc failed: ${legAlloc.text}`);
    const legData = (legAlloc.json?.data as { allocation: Record<string, unknown> }).allocation;
    assert.equal(legData.provenanceClass, "LEGACY_UNCLASSIFIED");
    assert.equal(legData.isSyntheticTest, false);
    assert.equal(legData.batchStatus, "PARTIALLY_CONFIRMED");

    // Dashboard summary reflects ONLY the 20000 legacy allocation (still zero synthetic leakage)
    const sumAfter = await apiFetch("/api/dashboard/summary", { jar: viewerA.jar });
    assert.equal(sumAfter.res.status, 200);
    const finAfter = (
      sumAfter.json?.data as {
        financial: Record<string, unknown>;
      }
    ).financial;
    assert.equal(finAfter.activeAllocationsCount, 1);
    assert.equal(finAfter.allocatedToSettlementsPoisha, "20000");
    assert.equal(finAfter.awaitingConfirmationPoisha, "30000");
  });
});
