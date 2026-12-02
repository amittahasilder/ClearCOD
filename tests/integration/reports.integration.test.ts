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
import { Client } from "pg";

import { ACTIVE_ORG_COOKIE_NAME } from "../../src/lib/rbac/permissions.ts";
import { evaluateSyntheticImportPolicy } from "../../src/server/services/import-preview-policy.ts";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";
const APP_BASE_URL = "http://127.0.0.1:3001";
const CAPTURE_FILE = ".tmp-email-capture/outbox.jsonl";
const ALLOWLIST_FILE = ".tmp-email-capture/synthetic-import-allowlist.json";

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
      if (!value || /Max-Age=0/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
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

function readCapturedEmails(): Array<{ to: string; text: string }> {
  if (!existsSync(CAPTURE_FILE)) return [];
  const raw = readFileSync(CAPTURE_FILE, "utf8").trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { to: string; text: string });
}

describe("ClearCOD Step 11 — Secure Financial Reports & Analytics Live Integration Suite", () => {
  const runTag = `s11-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let ownerClient!: Client;
  let authClient!: Client;

  let orgAId = "";
  let orgBId = "";
  let courierAId = "";

  let ownerA!: { jar: CookieJar; domainUserId: string; authUserId: string };
  let adminA!: { jar: CookieJar; domainUserId: string; authUserId: string };
  let financeA!: { jar: CookieJar; domainUserId: string; authUserId: string };
  let opsA!: { jar: CookieJar; domainUserId: string; authUserId: string };
  let viewerA!: { jar: CookieJar; domainUserId: string; authUserId: string };
  let suspendedA!: { jar: CookieJar; domainUserId: string; authUserId: string };
  let unverifiedJar!: CookieJar;
  let ownerB!: { jar: CookieJar; domainUserId: string; authUserId: string };

  let batchScenId = "";
  let receiptScen1Id = "";
  let receiptScen2Id = "";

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
      headers["content-type"] = "application/json";
      bodyInit = JSON.stringify(options.body);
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

  async function regUser(label: string) {
    const email = `${runTag}-${label}@clearcod.local`;
    const password = `ClearCOD!${randomBytes(6).toString("hex")}9`;
    const jar = new CookieJar();
    const su = await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: `S11 ${label}`, email, password },
    });
    assert.equal(su.res.status, 200, `Signup ${label} failed: ${su.text}`);
    const mail = readCapturedEmails()
      .filter((e) => e.to === email)
      .at(-1);
    assert.ok(mail);
    const verifyUrl = (
      mail.text.match(/https?:\/\/127\.0\.0\.1:3001[^\s"'<>]+/g) ?? []
    ).find((u) => u.includes("/api/auth/verify-email"));
    assert.ok(verifyUrl);
    const vu = new URL(verifyUrl);
    await apiFetch(`${vu.pathname}${vu.search}`, { jar });
    const si = await apiFetch("/api/auth/sign-in/email", {
      method: "POST",
      jar,
      body: { email, password },
    });
    assert.equal(si.res.status, 200);
    await apiFetch("/api/account/profile-setup", { method: "POST", jar, body: {} });
    const authUserId = (
      await authClient.query<{ id: string }>(
        `SELECT id FROM auth."user" WHERE lower(email) = lower($1)`,
        [email],
      )
    ).rows[0]!.id;
    const domainUserId = (
      await ownerClient.query<{ id: string }>(
        `SELECT id FROM public.users WHERE auth_user_id = $1`,
        [authUserId],
      )
    ).rows[0]!.id;
    return { jar, domainUserId, authUserId };
  }

  async function seedSyntheticBatch(p: {
    orgId: string;
    courierId: string;
    userId: string;
    ref: string;
    statementDate: string;
    expectedPoisha: string;
    reportedPoisha: string;
    variancePoisha: string;
  }): Promise<{ batchId: string; runId: string; importId: string }> {
    const h64 = randomBytes(32).toString("hex");
    const impId = (
      await ownerClient.query<{ id: string }>(
        `INSERT INTO public.import_records (
           organization_id, courier_id, uploaded_by_user_id,
           import_type, original_filename, file_sha256, byte_size, row_count, status
         ) VALUES ($1, $2, $3, 'SETTLEMENT_STATEMENT', $4, $5, 128, 1, 'PROCESSED') RETURNING id`,
        [p.orgId, p.courierId, p.userId, `${p.ref}.csv`, h64],
      )
    ).rows[0]!.id;
    const runId = (
      await ownerClient.query<{ id: string }>(
        `INSERT INTO public.reconciliation_runs (
           organization_id, import_record_id, courier_id, created_by_user_id,
           run_number, status, is_synthetic_test, eligible_for_real_settlement,
           adapter_id, adapter_version, rule_provider_id, rule_version,
           courier_row_version, input_fingerprint, currency_code,
           total_source_rows, unique_business_event_rows, duplicate_skipped_count,
           matched_amount_count, positive_variance_count, negative_variance_count,
           expected_unavailable_count, reported_unavailable_count, review_required_count, missing_input_count,
           reconciled_rows_count, discrepancy_case_count, is_complete,
           complete_expected_net_poisha, complete_reported_net_poisha, complete_signed_variance_poisha,
           partial_included_rows_count, partial_excluded_rows_count,
           partial_expected_net_poisha, partial_reported_net_poisha, partial_signed_variance_poisha,
           idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response
         ) VALUES (
           $1, $2, $3, $4, 1, 'ACTIVE', true, false,
           'steadfast-csv-v1', '1.0.0', 'steadfast-bd-v1', '1.0.0',
           1, $5, 'BDT', 1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, true,
           $6::bigint, $7::bigint, $8::bigint, 1, 0, $6::bigint, $7::bigint, $8::bigint,
           $9, $4, $5, '{}'::jsonb
         ) RETURNING id`,
        [
          p.orgId,
          impId,
          p.courierId,
          p.userId,
          h64,
          p.expectedPoisha,
          p.reportedPoisha,
          p.variancePoisha,
          `rr-${randomBytes(6).toString("hex")}`,
        ],
      )
    ).rows[0]!.id;
    const batchId = (
      await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, import_record_id, source_reconciliation_run_id,
           external_batch_ref, period_start, period_end, statement_date, currency_code,
           courier_reported_settlement_poisha, status, notes,
           provenance_class, eligible_for_real_settlement, created_by_user_id, item_count,
           expected_settlement_poisha, signed_variance_poisha,
           idempotency_key, idempotency_actor_user_id, idempotency_payload_hash, idempotency_response
         ) VALUES (
           $1, $2, $3, $4, $5, $6::date, $6::date, $6::date, 'BDT',
           $7::bigint, 'OPEN', 'Step 11 seeded synthetic batch',
           'SYNTHETIC_TEST', false, $8, 1, $9::bigint, $10::bigint,
           $11, $8, $12, '{}'::jsonb
         ) RETURNING id`,
        [
          p.orgId,
          p.courierId,
          impId,
          runId,
          p.ref,
          p.statementDate,
          p.reportedPoisha,
          p.userId,
          p.expectedPoisha,
          p.variancePoisha,
          `sb-${randomBytes(6).toString("hex")}`,
          h64,
        ],
      )
    ).rows[0]!.id;
    return { batchId, runId, importId: impId };
  }

  before(async () => {
    assert.ok(existsSync(RUNTIME_ENV_FILE));
    assert.ok(existsSync(MIGRATION_ENV_FILE));
    process.loadEnvFile(RUNTIME_ENV_FILE);
    process.loadEnvFile(MIGRATION_ENV_FILE);

    ownerClient = new Client({
      connectionString: assertSafeDevUrl(process.env.DATABASE_URL_UNPOOLED!, "DATABASE_URL_UNPOOLED").toString(),
    });
    authClient = new Client({
      connectionString: assertSafeDevUrl(process.env.AUTH_DATABASE_URL!, "AUTH_DATABASE_URL").toString(),
    });
    await ownerClient.connect();
    await authClient.connect();
    assertTlsVerified(ownerClient, "ownerClient");
    assertTlsVerified(authClient, "authClient");

    await authClient.query(`DELETE FROM auth."rate_limit"`);

    ownerA = await regUser("owner-a");
    adminA = await regUser("admin-a");
    financeA = await regUser("finance-a");
    opsA = await regUser("ops-a");
    viewerA = await regUser("viewer-a");
    suspendedA = await regUser("susp-a");
    ownerB = await regUser("owner-b");

    unverifiedJar = new CookieJar();
    await apiFetch("/api/auth/sign-up/email", {
      method: "POST",
      jar: unverifiedJar,
      body: {
        name: "S11 Unverified",
        email: `${runTag}-unv@clearcod.local`,
        password: `ClearCOD!${randomBytes(6).toString("hex")}9`,
      },
    });

    const orgARes = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar: ownerA.jar,
      body: { businessName: `S11 Org A ${runTag}`, country: "BD", currency: "BDT", timezone: "Asia/Dhaka" },
    });
    assert.equal(orgARes.res.status, 201);
    orgAId = String((orgARes.json?.organization as { id: string }).id);

    const orgBRes = await apiFetch("/api/organizations/onboarding", {
      method: "POST",
      jar: ownerB.jar,
      body: { businessName: `S11 Org B ${runTag}`, country: "BD", currency: "BDT", timezone: "Asia/Dhaka" },
    });
    assert.equal(orgBRes.res.status, 201);
    orgBId = String((orgBRes.json?.organization as { id: string }).id);

    // Allowlist ONLY Org A (leave Org B unapproved to verify unapproved synthetic rejection!)
    mkdirSync(path.dirname(ALLOWLIST_FILE), { recursive: true });
    const prev = existsSync(ALLOWLIST_FILE)
      ? (JSON.parse(readFileSync(ALLOWLIST_FILE, "utf8")) as { allowedOrganizationIds?: string[] })
      : {};
    writeFileSync(
      ALLOWLIST_FILE,
      JSON.stringify(
        { allowedOrganizationIds: Array.from(new Set([...(prev.allowedOrganizationIds ?? []), orgAId])) },
        null,
        2,
      ),
    );

    await ownerClient.query(
      `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
       VALUES
         ($1, $2, 'ADMIN', 'ACTIVE'),
         ($1, $3, 'FINANCE', 'ACTIVE'),
         ($1, $4, 'OPERATIONS', 'ACTIVE'),
         ($1, $5, 'VIEWER', 'ACTIVE'),
         ($1, $6, 'FINANCE', 'SUSPENDED')`,
      [orgAId, adminA.domainUserId, financeA.domainUserId, opsA.domainUserId, viewerA.domainUserId, suspendedA.domainUserId],
    );
    for (const u of [ownerA, adminA, financeA, opsA, viewerA, suspendedA]) {
      u.jar.set(ACTIVE_ORG_COOKIE_NAME, orgAId);
    }
    ownerB.jar.set(ACTIVE_ORG_COOKIE_NAME, orgBId);

    courierAId = (
      await ownerClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name, is_active)
         VALUES ($1, 'STEADFAST', 'Steadfast Courier', true) RETURNING id`,
        [orgAId],
      )
    ).rows[0]!.id;
    await ownerClient.query(
      `INSERT INTO public.couriers (organization_id, code, display_name, is_active)
       VALUES ($1, 'STEADFAST', 'Steadfast Courier', true)`,
      [orgBId],
    );

    // 1. Seed exact synthetic scenario batch (2026-11-16): expected 283000, reported 281000, variance 2000
    const scen = await seedSyntheticBatch({
      orgId: orgAId,
      courierId: courierAId,
      userId: ownerA.domainUserId,
      ref: `=CMD|' /C calc'!A0-${runTag}`, // Also tests CSV formula injection neutralization!
      statementDate: "2026-11-16",
      expectedPoisha: "283000",
      reportedPoisha: "281000",
      variancePoisha: "2000",
    });
    batchScenId = scen.batchId;

    // 2. Seed synthetic receipts (180000 and 101000) via API
    const r1 = await apiFetch("/api/receipts", {
      method: "POST",
      jar: financeA.jar,
      body: {
        courierId: courierAId,
        reference: `RCPT1-${runTag}`,
        receivedDate: "2026-11-17",
        amountPoisha: "180000",
        paymentChannel: "BANK_TRANSFER",
        note: "Partial payment",
        idempotencyKey: `s11-r1-${runTag}`,
      },
    });
    assert.equal(r1.res.status, 201);
    receiptScen1Id = String((r1.json?.data as { receipt: { receiptId: string } }).receipt.receiptId);

    const r2 = await apiFetch("/api/receipts", {
      method: "POST",
      jar: adminA.jar,
      body: {
        courierId: courierAId,
        reference: `RCPT2-${runTag}`,
        receivedDate: "2026-11-18",
        amountPoisha: "101000",
        paymentChannel: "MFS",
        note: "Final payment",
        idempotencyKey: `s11-r2-${runTag}`,
      },
    });
    assert.equal(r2.res.status, 201);
    receiptScen2Id = String((r2.json?.data as { receipt: { receiptId: string } }).receipt.receiptId);

    // Allocate 180000 -> awaiting 101000
    const a1 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: financeA.jar,
      body: {
        receiptId: receiptScen1Id,
        settlementBatchId: batchScenId,
        allocatedPoisha: "180000",
        idempotencyKey: `s11-a1-${runTag}`,
      },
    });
    assert.equal(a1.res.status, 201);

    // 3. Seed operational shipments in Org A (2 DELIVERED, 1 RETURNED) — including formula-like consignment ID
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgAId]);
      await ownerClient.query(
        `INSERT INTO public.shipments (organization_id, courier_id, consignment_id, status, dispatch_date, currency_code, cod_collected_poisha)
         VALUES
           ($1, $2, $3, 'DELIVERED', '2026-11-10', 'BDT', 100000),
           ($1, $2, $4, 'DELIVERED', '2026-11-11', 'BDT', 150000),
           ($1, $2, $5, 'RETURNED', '2026-11-12', 'BDT', 0)`,
        [orgAId, courierAId, `+SUM(A1:A2)-${runTag}`, `CN-D2-${runTag}`, `CN-R1-${runTag}`],
      );
      await ownerClient.query("COMMIT");
    } catch (e) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw e;
    }

    // 4. Seed Legacy batches in Org A:
    //    - 1 batch with MISSING expected (0 items, null expected_settlement_poisha), reported = 50000
    //    - 1 NEGATIVE batch, reported = -25000 (must be excluded from positive awaiting confirmation!)
    //    - 1 LARGE >MAX_SAFE_INTEGER batch, reported = 9007199254740993
    await ownerClient.query(
      `INSERT INTO public.settlement_batches (
         organization_id, courier_id, external_batch_ref,
         period_start, period_end, statement_date, currency_code,
         courier_reported_settlement_poisha, status, notes
       ) VALUES
         ($1, $2, $3, '2026-10-01', '2026-10-05', '2026-10-05', 'BDT', 50000, 'OPEN', 'Missing expected'),
         ($1, $2, $4, '2026-10-06', '2026-10-10', '2026-10-10', 'BDT', -25000, 'OPEN', 'Negative settlement'),
         ($1, $2, $5, '2026-10-11', '2026-10-15', '2026-10-15', 'BDT', 9007199254740993, 'OPEN', 'BigInt batch')`,
      [orgAId, courierAId, `LEG-MISS-${runTag}`, `LEG-NEG-${runTag}`, `LEG-BIG-${runTag}`],
    );

    // 5. Seed 1 active and 1 superseded discrepancy case in Org A to verify superseded exclusion
    const hSrc1 = randomBytes(32).toString("hex");
    const hSrc2 = randomBytes(32).toString("hex");
    const shipRows = (
      await ownerClient.query<{ id: string }>(
        `SELECT id FROM public.shipments WHERE organization_id = $1 ORDER BY dispatch_date ASC LIMIT 2`,
        [orgAId],
      )
    ).rows;
    const shipId = shipRows[0]!.id;
    const shipId2 = shipRows[1]!.id;
    const isr1 = (
      await ownerClient.query<{ id: string }>(
        `INSERT INTO public.import_source_rows (
           organization_id, import_record_id, courier_id, matched_shipment_id, imported_by_user_id,
           adapter_id, adapter_version, source_row_number, statement_ref, consignment_ref,
           reported_status, status_date, settlement_date, currency_code, courier_reported_gross_cod_poisha,
           courier_reported_delivery_fee_poisha, courier_reported_return_fee_poisha,
           courier_reported_net_settlement_poisha, business_event_key, normalized_payload_hash
         ) VALUES (
           $1, $2, $3, $4, $5, 'steadfast-csv-v1', '1.0.0', 2, $6, 'CN-DISC-1',
           'DELIVERED', '2026-11-12'::date, '2026-11-16'::date, 'BDT', 283000, 0, 0, 281000, $7, $8
         ) RETURNING id`,
        [orgAId, scen.importId, courierAId, shipId, ownerA.domainUserId, `ST-${runTag}`, hSrc1, hSrc2],
      )
    ).rows[0]!.id;
    const isr2 = (
      await ownerClient.query<{ id: string }>(
        `INSERT INTO public.import_source_rows (
           organization_id, import_record_id, courier_id, matched_shipment_id, imported_by_user_id,
           adapter_id, adapter_version, source_row_number, statement_ref, consignment_ref,
           reported_status, status_date, settlement_date, currency_code, courier_reported_gross_cod_poisha,
           courier_reported_delivery_fee_poisha, courier_reported_return_fee_poisha,
           courier_reported_net_settlement_poisha, business_event_key, normalized_payload_hash
         ) VALUES (
           $1, $2, $3, $4, $5, 'steadfast-csv-v1', '1.0.0', 3, $6, 'CN-DISC-SUPER',
           'DELIVERED', '2026-11-12'::date, '2026-11-16'::date, 'BDT', 283000, 0, 0, 281000, $7, $8
         ) RETURNING id`,
        [orgAId, scen.importId, courierAId, shipId2, ownerA.domainUserId, `ST-${runTag}`, hSrc2, hSrc1],
      )
    ).rows[0]!.id;
    const rrr1 = (
      await ownerClient.query<{ id: string }>(
        `INSERT INTO public.reconciliation_result_rows (
           organization_id, reconciliation_run_id, import_record_id, import_source_row_id,
           matched_shipment_id, source_row_number, business_event_key,
           statement_ref, consignment_ref, courier_reported_status, status_date, settlement_date,
           expected_net_poisha, courier_reported_net_settlement_poisha,
           signed_variance_poisha, classification, reason_code, explanation,
           missing_input_reasons, provenance_notes, rule_provider_id, rule_version, is_synthetic_test
         ) VALUES (
           $1, $2, $3, $4, $5, 2, $6, $7, 'CN-DISC-1', 'DELIVERED', '2026-11-12'::date, '2026-11-16'::date,
           283000, 281000, 2000,
           'POSITIVE_VARIANCE', 'COD_SHORTFALL', 'Test variance', '[]'::jsonb, '[]'::jsonb,
           'steadfast-bd-v1', '1.0.0', true
         ) RETURNING id`,
        [orgAId, scen.runId, scen.importId, isr1, shipId, hSrc1, `ST-${runTag}`],
      )
    ).rows[0]!.id;
    const rrr2 = (
      await ownerClient.query<{ id: string }>(
        `INSERT INTO public.reconciliation_result_rows (
           organization_id, reconciliation_run_id, import_record_id, import_source_row_id,
           matched_shipment_id, source_row_number, business_event_key,
           statement_ref, consignment_ref, courier_reported_status, status_date, settlement_date,
           expected_net_poisha, courier_reported_net_settlement_poisha,
           signed_variance_poisha, classification, reason_code, explanation,
           missing_input_reasons, provenance_notes, rule_provider_id, rule_version, is_synthetic_test
         ) VALUES (
           $1, $2, $3, $4, $5, 3, $6, $7, 'CN-DISC-SUPER', 'DELIVERED', '2026-11-12'::date, '2026-11-16'::date,
           283000, 281000, 999999,
           'POSITIVE_VARIANCE', 'COD_SHORTFALL', 'Superseded variance', '[]'::jsonb, '[]'::jsonb,
           'steadfast-bd-v1', '1.0.0', true
         ) RETURNING id`,
        [orgAId, scen.runId, scen.importId, isr2, shipId2, hSrc2, `ST-${runTag}`],
      )
    ).rows[0]!.id;
    // Active case + Superseded case (distinct reconciliation_result_row_id & import_source_row_id)
    await ownerClient.query(
      `INSERT INTO public.discrepancy_cases (
         organization_id, reconciliation_run_id, reconciliation_result_row_id,
         import_record_id, import_source_row_id, courier_id, matched_shipment_id,
         business_event_key, consignment_ref, statement_ref, classification,
         detected_reason_category, reason_category, expected_net_poisha,
         courier_reported_net_poisha, signed_variance_poisha, review_status,
         is_superseded, superseded_at, is_synthetic_test, eligible_for_real_settlement, created_by_user_id
       ) VALUES
         ($1, $2, $3, $4, $5, $6, $7, $8, 'CN-DISC-ACTIVE', $9, 'POSITIVE_VARIANCE', 'COD_DIFFERENCE', 'COD_DIFFERENCE', 283000, 281000, 2000, 'OPEN', false, null, true, false, $10),
         ($1, $2, $12, $4, $13, $6, $14, $11, 'CN-DISC-SUPER', $9, 'POSITIVE_VARIANCE', 'COD_DIFFERENCE', 'COD_DIFFERENCE', 283000, 281000, 999999, 'OPEN', true, now(), true, false, $10)`,
      [
        orgAId,
        scen.runId,
        rrr1,
        scen.importId,
        isr1,
        courierAId,
        shipId,
        hSrc1,
        `ST-${runTag}`,
        ownerA.domainUserId,
        hSrc2,
        rrr2,
        isr2,
        shipId2,
      ],
    );
  });

  after(async () => {
    if (existsSync(ALLOWLIST_FILE)) {
      try {
        const parsed = JSON.parse(readFileSync(ALLOWLIST_FILE, "utf8")) as {
          allowedOrganizationIds?: string[];
        };
        const rem = (parsed.allowedOrganizationIds ?? []).filter((x) => x !== orgAId);
        if (rem.length === 0) rmSync(ALLOWLIST_FILE, { force: true });
        else writeFileSync(ALLOWLIST_FILE, JSON.stringify({ allowedOrganizationIds: rem }, null, 2));
      } catch {}
    }
    await ownerClient?.end().catch(() => {});
    await authClient?.end().catch(() => {});
  });

  test("RPT-1: 5-role RBAC, suspended/unverified rejection, 405 guards, no-store, operational vs financial & module boundaries", async () => {
    // Unauthenticated & unverified rejected
    assert.equal((await apiFetch("/api/reports/overview")).res.status, 401);
    assert.equal((await apiFetch("/api/reports/overview", { jar: unverifiedJar })).res.status, 401);
    assert.equal((await apiFetch("/api/reports/overview", { jar: suspendedA.jar })).res.status, 403);

    // 405 on POST/PUT/PATCH/DELETE (strictly read-only)
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.equal(
        (await apiFetch("/api/reports/overview", { method: m, jar: ownerA.jar })).res.status,
        405,
      );
      assert.equal(
        (await apiFetch("/api/reports/export?report=settlements", { method: m, jar: ownerA.jar })).res.status,
        405,
      );
    }

    // OPERATIONS: denied ALL financial reports & financial CSV exports, ALLOWED operational shipments with ZERO financial fields
    for (const p of [
      "/api/reports/overview",
      "/api/reports/settlements",
      "/api/reports/couriers",
      "/api/reports/receipts",
      "/api/reports/outstanding",
      "/api/reports/discrepancies",
      "/api/reports/export?report=settlements",
      "/api/reports/export?report=receipts",
    ]) {
      const r = await apiFetch(p, { jar: opsA.jar });
      assert.equal(r.res.status, 403, `Expected OPERATIONS 403 on ${p}, got ${r.res.status}`);
    }

    const opsShip = await apiFetch("/api/reports/shipments", { jar: opsA.jar });
    assert.equal(opsShip.res.status, 200);
    assert.equal(opsShip.res.headers.get("cache-control"), "private, no-store");
    assert.ok(!opsShip.text.includes("codCollectedPoisha"), "Operational shipments report must NOT leak financial fields");
    assert.ok(!opsShip.text.includes("Poisha"), "Operational shipments report must NOT contain any poisha field");

    // VIEWER: allowed financial overview/settlements/couriers/receipts/outstanding/export, DENIED discrepancies (lacks discrepancies:read!)
    const viewerOv = await apiFetch("/api/reports/overview?provenanceClass=SYNTHETIC_TEST", { jar: viewerA.jar });
    assert.equal(viewerOv.res.status, 200);
    const vRep = (viewerOv.json?.data as { report: Record<string, unknown> }).report;
    assert.equal(vRep.discrepancyAccessGranted, false);
    assert.equal(vRep.discrepancies, null);

    const viewerDisc = await apiFetch("/api/reports/discrepancies?provenanceClass=SYNTHETIC_TEST", { jar: viewerA.jar });
    assert.equal(viewerDisc.res.status, 403);
    const viewerDiscExp = await apiFetch("/api/reports/export?report=discrepancies&provenanceClass=SYNTHETIC_TEST", { jar: viewerA.jar });
    assert.equal(viewerDiscExp.res.status, 403);

    // OWNER, ADMIN, FINANCE: allowed discrepancies report
    for (const u of [ownerA, adminA, financeA]) {
      const dRes = await apiFetch("/api/reports/discrepancies?provenanceClass=SYNTHETIC_TEST", { jar: u.jar });
      assert.equal(dRes.res.status, 200);
    }
  });

  test("RPT-2: Exact 283000/281000/180000 -> 101000 -> 0 scenario, variance stays 2000, percentage denominators", async () => {
    // Partial state (180000 allocated of 281000)
    const ov1 = await apiFetch("/api/reports/overview?provenanceClass=SYNTHETIC_TEST", { jar: financeA.jar });
    assert.equal(ov1.res.status, 200);
    const r1 = (ov1.json?.data as { report: { settlements: Record<string, unknown>; receipts: Record<string, unknown> } }).report;
    assert.equal(r1.settlements.completeExpectedSettlementPoisha, "283000");
    assert.equal(r1.settlements.courierReportedSettlementPoisha, "281000");
    assert.equal(r1.settlements.completeSignedVariancePoisha, "2000");
    assert.equal(r1.settlements.activeAllocatedToPositivePoisha, "180000");
    assert.equal(r1.settlements.awaitingConfirmationPoisha, "101000");
    assert.equal(r1.settlements.allocationProgressPercent, "64.06"); // 180000 / 281000 = 64.0569... -> 64.06%
    assert.equal(r1.receipts.recordedReceiptsPoisha, "281000");
    assert.equal(r1.receipts.activeAllocatedReceiptsPoisha, "180000");
    assert.equal(r1.receipts.unallocatedReceiptBalancePoisha, "101000");

    // Outstanding report shows 101000 awaiting
    const out1 = await apiFetch("/api/reports/outstanding?provenanceClass=SYNTHETIC_TEST", { jar: viewerA.jar });
    assert.equal(out1.res.status, 200);
    const outSum1 = (out1.json?.data as { summary: Record<string, unknown> }).summary;
    assert.equal(outSum1.outstandingBatchCount, 1);
    assert.equal(outSum1.totalAwaitingConfirmationPoisha, "101000");

    // Complete full allocation (101000 from Receipt 2)
    const a2 = await apiFetch("/api/receipt-allocations", {
      method: "POST",
      jar: adminA.jar,
      body: {
        receiptId: receiptScen2Id,
        settlementBatchId: batchScenId,
        allocatedPoisha: "101000",
        idempotencyKey: `s11-a2-${runTag}`,
      },
    });
    assert.equal(a2.res.status, 201);

    // After full allocation: allocated 281000, awaiting 0, progress 100.00%, variance STILL 2000!
    const ov2 = await apiFetch("/api/reports/overview?provenanceClass=SYNTHETIC_TEST", { jar: viewerA.jar });
    assert.equal(ov2.res.status, 200);
    const r2 = (ov2.json?.data as { report: { settlements: Record<string, unknown> } }).report;
    assert.equal(r2.settlements.activeAllocatedToPositivePoisha, "281000");
    assert.equal(r2.settlements.awaitingConfirmationPoisha, "0");
    assert.equal(r2.settlements.allocationProgressPercent, "100.00");
    assert.equal(r2.settlements.completeSignedVariancePoisha, "2000");

    const out2 = await apiFetch("/api/reports/outstanding?provenanceClass=SYNTHETIC_TEST", { jar: viewerA.jar });
    assert.equal((out2.json?.data as { summary: { outstandingBatchCount: number } }).summary.outstandingBatchCount, 0);
  });

  test("RPT-3: Missing expected vs explicit zero, negative settlement exclusion, >MAX_SAFE_INTEGER precision, no double counting", async () => {
    const legOv = await apiFetch("/api/reports/overview?provenanceClass=LEGACY_UNCLASSIFIED", { jar: ownerA.jar });
    assert.equal(legOv.res.status, 200);
    const s = (legOv.json?.data as { report: { settlements: Record<string, unknown> } }).report.settlements;

    // 3 legacy batches: +50000, -25000, +9007199254740993 (all missing expected)
    assert.equal(s.batchCount, 3);
    assert.equal(s.positiveBatchCount, 2);
    assert.equal(s.negativeBatchCount, 1);
    assert.equal(s.missingExpectedBatchCount, 3);
    assert.equal(s.isCompleteExpected, false);
    assert.equal(s.completeExpectedSettlementPoisha, null);
    // Exact NUMERIC sum: 50000 - 25000 + 9007199254740993 = 9007199254765993
    assert.equal(s.courierReportedSettlementPoisha, "9007199254765993");
    // Positive-only reported (excludes -25000!): 50000 + 9007199254740993 = 9007199254790993
    assert.equal(s.eligiblePositiveReportedPoisha, "9007199254790993");
    assert.equal(s.awaitingConfirmationPoisha, "9007199254790993");

    // Outstanding excludes the negative batch
    const legOut = await apiFetch("/api/reports/outstanding?provenanceClass=LEGACY_UNCLASSIFIED", { jar: ownerA.jar });
    const lo = (legOut.json?.data as { summary: Record<string, unknown> }).summary;
    assert.equal(lo.outstandingBatchCount, 2);
    assert.equal(lo.excludedNonPositiveBatchCount, 1);
    assert.equal(lo.totalAwaitingConfirmationPoisha, "9007199254790993");
  });

  test("RPT-4: Synthetic vs legacy isolation, cross-tenant isolation, production/unapproved rejection, superseded exclusion", async () => {
    // Org B (not in synthetic allowlist) gets 403 on SYNTHETIC_TEST
    const unappRes = await apiFetch("/api/reports/overview?provenanceClass=SYNTHETIC_TEST", { jar: ownerB.jar });
    assert.equal(unappRes.res.status, 403);

    // Org B sees ZERO Org A records on LEGACY_UNCLASSIFIED
    const orgBLeg = await apiFetch("/api/reports/overview?provenanceClass=LEGACY_UNCLASSIFIED", { jar: ownerB.jar });
    assert.equal(orgBLeg.res.status, 200);
    assert.equal(
      (orgBLeg.json?.data as { report: { settlements: { batchCount: number } } }).report.settlements.batchCount,
      0,
    );

    // Production policy fails closed
    const prod = evaluateSyntheticImportPolicy({
      organizationId: orgAId,
      nodeEnv: "production",
      enableSyntheticEnvFlag: "true",
      allowedOrgIdsEnv: orgAId,
    });
    assert.equal(prod.allowed, false);
    assert.equal(prod.statusCode, 403);

    // Superseded discrepancy case (variance 999999) MUST be excluded; only active case (2000) included!
    const discRes = await apiFetch("/api/reports/discrepancies?provenanceClass=SYNTHETIC_TEST", { jar: ownerA.jar });
    assert.equal(discRes.res.status, 200);
    const dData = discRes.json?.data as {
      summary: { activeCasesCount: number; totalSignedVariancePoisha: string };
      items: Array<{ consignmentRef: string }>;
    };
    assert.equal(dData.summary.activeCasesCount, 1);
    assert.equal(dData.summary.totalSignedVariancePoisha, "2000");
    assert.equal(dData.items[0]?.consignmentRef, "CN-DISC-ACTIVE");
  });

  test("RPT-5: Date-range boundaries, granularity, filters, search, pagination, and shipment operational shares", async () => {
    // Date filter excluding 2026-11-16
    const excl = await apiFetch(
      "/api/reports/settlements?provenanceClass=SYNTHETIC_TEST&dateFrom=2026-11-17&dateTo=2026-11-30",
      { jar: ownerA.jar },
    );
    assert.equal(excl.res.status, 200);
    assert.equal((excl.json?.data as { items: unknown[] }).items.length, 0);

    // Date filter including 2026-11-16 + weekly/monthly granularity
    const incl = await apiFetch(
      "/api/reports/overview?provenanceClass=SYNTHETIC_TEST&dateFrom=2026-11-01&dateTo=2026-11-30&granularity=monthly",
      { jar: ownerA.jar },
    );
    assert.equal(incl.res.status, 200);
    const trend = (incl.json?.data as { report: { trend: Array<{ bucketDate: string }> } }).report.trend;
    assert.equal(trend.length, 1);
    assert.equal(trend[0]?.bucketDate, "2026-11-01");

    // Operational shipments share %: 2 DELIVERED (66.67%), 1 RETURNED (33.33%)
    const shRes = await apiFetch("/api/reports/shipments?page=1&limit=2", { jar: opsA.jar });
    assert.equal(shRes.res.status, 200);
    const shData = shRes.json?.data as {
      summary: { totalShipments: number; byStatus: Array<{ status: string; sharePercent: string }> };
      items: unknown[];
    };
    assert.equal(shData.summary.totalShipments, 3);
    assert.equal(shData.items.length, 2);
    assert.equal(shData.summary.byStatus.find((s) => s.status === "DELIVERED")?.sharePercent, "66.67");
    assert.equal(shData.summary.byStatus.find((s) => s.status === "RETURNED")?.sharePercent, "33.33");
  });

  test("RPT-6: Secure CSV export, formula-injection neutralization, maxRows limit error, and ZERO DB mutations", async () => {
    const beforeCounts = await ownerClient.query<{ s: number; r: number; a: number }>(
      `SELECT
         (SELECT count(*)::int FROM public.settlement_batches WHERE organization_id = $1) AS s,
         (SELECT count(*)::int FROM public.receipts WHERE organization_id = $1) AS r,
         (SELECT count(*)::int FROM public.receipt_allocations WHERE organization_id = $1) AS a`,
      [orgAId],
    );

    // Synthetic settlements CSV export: verify formula-injection neutralization ('=CMD|...)
    const expSet = await apiFetch(
      "/api/reports/export?report=settlements&provenanceClass=SYNTHETIC_TEST",
      { jar: viewerA.jar },
    );
    assert.equal(expSet.res.status, 200);
    assert.equal(expSet.res.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.equal(expSet.res.headers.get("cache-control"), "private, no-store");
    assert.equal(expSet.res.headers.get("x-content-type-options"), "nosniff");
    assert.match(
      expSet.res.headers.get("content-disposition") ?? "",
      /^attachment; filename="clearcod-report-settlements-synthetic_test-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    assert.ok(expSet.text.includes("'=CMD|"), `Formula injection must be neutralized: ${expSet.text}`);
    assert.ok(expSet.text.includes("2830.00") && expSet.text.includes("2810.00"));

    // Operational shipments CSV export for OPERATIONS: formula neutralized ('+SUM(A1:A2)...) & ZERO financial columns
    const expShip = await apiFetch("/api/reports/export?report=shipments", { jar: opsA.jar });
    assert.equal(expShip.res.status, 200);
    assert.ok(expShip.text.includes("'+SUM(A1:A2)"), `Formula injection must be neutralized: ${expShip.text}`);
    assert.ok(!expShip.text.includes("BDT") && !expShip.text.includes("Poisha"));

    // Export size limit enforcement (3 legacy batches, maxRows=2 -> 422 EXPORT_LIMIT_EXCEEDED, never silently truncated!)
    const expOver = await apiFetch(
      "/api/reports/export?report=settlements&provenanceClass=LEGACY_UNCLASSIFIED&maxRows=2",
      { jar: ownerA.jar },
    );
    assert.equal(expOver.res.status, 422);
    assert.equal((expOver.json?.error as { code: string }).code, "EXPORT_LIMIT_EXCEEDED");

    // Verify ZERO financial DB mutations occurred during all report & export calls
    const afterCounts = await ownerClient.query<{ s: number; r: number; a: number }>(
      `SELECT
         (SELECT count(*)::int FROM public.settlement_batches WHERE organization_id = $1) AS s,
         (SELECT count(*)::int FROM public.receipts WHERE organization_id = $1) AS r,
         (SELECT count(*)::int FROM public.receipt_allocations WHERE organization_id = $1) AS a`,
      [orgAId],
    );
    assert.deepEqual(afterCounts.rows[0], beforeCounts.rows[0]);
  });
});
