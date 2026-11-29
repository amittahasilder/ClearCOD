import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import test, { after, before, describe } from "node:test";
import type { TLSSocket } from "node:tls";
import { Client, Pool } from "pg";

import { parseDbBigIntPoisha } from "../../src/server/db/poisha.ts";
import {
  ReceiptAllocationError,
  allocateReceiptToBatch,
} from "../../src/server/services/receipt-allocation.ts";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const EXPECTED_DEV_ENDPOINT_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

interface IntegrationFixture {
  readonly runId: string;
  readonly orgAId: string;
  readonly orgBId: string;
  readonly userAId: string;
  readonly userBId: string;
  readonly courierA1Id: string;
  readonly courierA2Id: string;
  readonly courierB1Id: string;
  readonly orderAId: string;
  readonly orderBId: string;
  readonly shipmentAId: string;
  readonly shipmentBId: string;
  readonly batchAMainId: string;
  readonly batchACourier2Id: string;
  readonly batchAConc1Id: string;
  readonly batchAConc2Id: string;
  readonly batchAConcBId: string;
  readonly batchARollbackId: string;
  readonly batchBMainId: string;
  readonly receiptAMainId: string;
  readonly receiptAMainRef: string;
  readonly receiptAConc1Id: string;
  readonly receiptAConcB1Id: string;
  readonly receiptAConcB2Id: string;
  readonly receiptARollbackId: string;
  readonly receiptBMainId: string;
  readonly auditLogAId: string;
}

function readEnvKey(filePath: string, keyName: string): string {
  if (!existsSync(filePath)) {
    throw new Error(
      `Missing required ${filePath} for live integration tests. Cannot run without isolated dev credentials.`,
    );
  }
  const content = readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    if (line.slice(0, eqIndex).trim() === keyName) {
      let val = line.slice(eqIndex + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!val) {
        throw new Error(`${keyName} in ${filePath} is empty.`);
      }
      return val;
    }
  }
  throw new Error(`${keyName} is not configured in ${filePath}.`);
}

function parseAndGuardDevUrl(
  rawUrl: string,
  label: string,
  expectPooler: boolean,
): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(`${label} must use postgresql:// or postgres:// protocol.`);
  }
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(
      `ABORT: ${label} targets the forbidden production endpoint (${FORBIDDEN_PROD_PREFIX}).`,
    );
  }
  if (!parsed.hostname.startsWith(EXPECTED_DEV_ENDPOINT_PREFIX)) {
    throw new Error(
      `ABORT: ${label} does not target the approved isolated development endpoint (${EXPECTED_DEV_ENDPOINT_PREFIX}).`,
    );
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error(`ABORT: ${label} must target database clearcod.`);
  }
  const isPooler = parsed.hostname.includes("-pooler.");
  if (expectPooler && !isPooler) {
    throw new Error(`ABORT: ${label} must target the pooled (-pooler) host.`);
  }
  if (!expectPooler && isPooler) {
    throw new Error(`ABORT: ${label} must target the direct (unpooled) host.`);
  }
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed;
}

function assertTlsVerified(client: Client, label: string): void {
  const stream = (
    client as unknown as { connection?: { stream?: Partial<TLSSocket> } }
  ).connection?.stream;
  assert.equal(
    Boolean(stream?.encrypted),
    true,
    `${label}: TLS socket must be encrypted`,
  );
  assert.equal(
    Boolean(stream?.authorized),
    true,
    `${label}: TLS certificate and hostname must be authorized`,
  );
}

describe("ClearCOD Live PostgreSQL RLS & Financial Concurrency Integration Suite (dev-migration-test)", () => {
  const shortHex = randomBytes(4).toString("hex");
  const runId = `it-${Date.now()}-${shortHex}`;
  const tempWriterRole = `clearcod_it_writer_${shortHex}`;

  let runtimePooledUrl!: URL;
  let adminDirectUrl!: URL;
  let tempWriterDirectUrl!: URL;
  let adminClient!: Client;
  let appPool!: Pool;
  let fixture!: IntegrationFixture;
  let tempRoleCreated = false;

  before(async () => {
    runtimePooledUrl = parseAndGuardDevUrl(
      readEnvKey(RUNTIME_ENV_FILE, "DATABASE_URL"),
      "DATABASE_URL (.env.local)",
      true,
    );
    adminDirectUrl = parseAndGuardDevUrl(
      readEnvKey(MIGRATION_ENV_FILE, "DATABASE_URL_UNPOOLED"),
      "DATABASE_URL_UNPOOLED (.env.migration.local)",
      false,
    );

    assert.equal(
      runtimePooledUrl.username,
      "clearcod_app",
      "Runtime DATABASE_URL must authenticate as restricted role clearcod_app",
    );
    assert.equal(
      runtimePooledUrl.hostname.replace("-pooler.", "."),
      adminDirectUrl.hostname,
      "Runtime and migration URLs must target the exact same dev endpoint",
    );

    adminClient = new Client({
      connectionString: adminDirectUrl.toString(),
      connectionTimeoutMillis: 15_000,
      query_timeout: 20_000,
    });
    await adminClient.connect();
    assertTlsVerified(adminClient, "adminClient");

    // 1. Create synthetic two-organization fixtures WITHOUT ever disabling RLS
    await adminClient.query("BEGIN");
    try {
      const userARes = await adminClient.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name)
         VALUES ($1, $2) RETURNING id`,
        [`it-user-a-${runId}@synthetic.clearcod.invalid`, `TEST User A (${runId})`],
      );
      const userBRes = await adminClient.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name)
         VALUES ($1, $2) RETURNING id`,
        [`it-user-b-${runId}@synthetic.clearcod.invalid`, `TEST User B (${runId})`],
      );
      const userAId = userARes.rows[0].id;
      const userBId = userBRes.rows[0].id;

      // Pre-generate org UUIDs so tenant-scoped FORCE RLS WITH CHECK passes via set_config
      const orgIdsRes = await adminClient.query<{ a: string; b: string }>(
        "SELECT gen_random_uuid() AS a, gen_random_uuid() AS b",
      );
      const orgAId = orgIdsRes.rows[0].a;
      const orgBId = orgIdsRes.rows[0].b;

      // --- Populate TEST Organization A ---
      await adminClient.query("SELECT set_config('app.current_org_id', $1, true)", [
        orgAId,
      ]);

      await adminClient.query(
        `INSERT INTO public.organizations (id, name, slug, currency_code, timezone)
         VALUES ($1, $2, $3, 'BDT', 'Asia/Dhaka')`,
        [orgAId, `TEST Organization A (${runId})`, `test-org-a-${runId}`],
      );

      await adminClient.query(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, 'OWNER', 'ACTIVE')`,
        [orgAId, userAId],
      );

      const courierA1Res = await adminClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'TEST Courier A1') RETURNING id`,
        [orgAId, `CA1-${shortHex}`],
      );
      const courierA2Res = await adminClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'TEST Courier A2') RETURNING id`,
        [orgAId, `CA2-${shortHex}`],
      );
      const courierA1Id = courierA1Res.rows[0].id;
      const courierA2Id = courierA2Res.rows[0].id;

      const orderARes = await adminClient.query<{ id: string }>(
        `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha)
         VALUES ($1, $2, '2026-11-20', 300000) RETURNING id`,
        [orgAId, `ORD-A-${runId}`],
      );
      const orderAId = orderARes.rows[0].id;

      const shipmentARes = await adminClient.query<{ id: string }>(
        `INSERT INTO public.shipments (
           organization_id, order_id, courier_id, consignment_id, status,
           dispatch_date, status_date, cod_collected_poisha, delivery_charge_poisha
         )
         VALUES ($1, $2, $3, $4, 'DELIVERED', '2026-11-20', '2026-11-22', 300000, 14000)
         RETURNING id`,
        [orgAId, orderAId, courierA1Id, `CN-A-${runId}`],
      );
      const shipmentAId = shipmentARes.rows[0].id;

      const insertBatch = async (
        orgId: string,
        courierId: string,
        ref: string,
        reportedPoisha: number,
      ): Promise<string> => {
        const res = await adminClient.query<{ id: string }>(
          `INSERT INTO public.settlement_batches (
             organization_id, courier_id, external_batch_ref,
             period_start, period_end, statement_date,
             courier_reported_settlement_poisha, status
           )
           VALUES ($1, $2, $3, '2026-11-18', '2026-11-24', '2026-11-24', $4, 'OPEN')
           RETURNING id`,
          [orgId, courierId, ref, reportedPoisha],
        );
        return res.rows[0].id;
      };

      const insertReceipt = async (
        orgId: string,
        courierId: string,
        userId: string,
        ref: string,
        amountPoisha: number,
      ): Promise<string> => {
        const res = await adminClient.query<{ id: string }>(
          `INSERT INTO public.receipts (
             organization_id, courier_id, recorded_by_user_id, reference,
             received_date, amount_poisha, payment_channel, status, note
           )
           VALUES ($1, $2, $3, $4, '2026-11-25', $5, 'BANK_TRANSFER', 'RECORDED', 'Synthetic integration test fixture')
           RETURNING id`,
          [orgId, courierId, userId, ref, amountPoisha],
        );
        return res.rows[0].id;
      };

      const batchAMainId = await insertBatch(
        orgAId,
        courierA1Id,
        `BATCH-A-MAIN-${runId}`,
        281_000,
      );
      const batchACourier2Id = await insertBatch(
        orgAId,
        courierA2Id,
        `BATCH-A-C2-${runId}`,
        150_000,
      );
      const batchAConc1Id = await insertBatch(
        orgAId,
        courierA1Id,
        `BATCH-A-CONC1-${runId}`,
        100_000,
      );
      const batchAConc2Id = await insertBatch(
        orgAId,
        courierA1Id,
        `BATCH-A-CONC2-${runId}`,
        100_000,
      );
      const batchAConcBId = await insertBatch(
        orgAId,
        courierA1Id,
        `BATCH-A-CONCB-${runId}`,
        100_000,
      );
      const batchARollbackId = await insertBatch(
        orgAId,
        courierA1Id,
        `BATCH-A-RB-${runId}`,
        100_000,
      );

      const receiptAMainRef = `RCPT-A-MAIN-${runId}`;
      const receiptAMainId = await insertReceipt(
        orgAId,
        courierA1Id,
        userAId,
        receiptAMainRef,
        180_000,
      );
      const receiptAConc1Id = await insertReceipt(
        orgAId,
        courierA1Id,
        userAId,
        `RCPT-A-CONC1-${runId}`,
        100_000,
      );
      const receiptAConcB1Id = await insertReceipt(
        orgAId,
        courierA1Id,
        userAId,
        `RCPT-A-CONCB1-${runId}`,
        100_000,
      );
      const receiptAConcB2Id = await insertReceipt(
        orgAId,
        courierA1Id,
        userAId,
        `RCPT-A-CONCB2-${runId}`,
        100_000,
      );
      const receiptARollbackId = await insertReceipt(
        orgAId,
        courierA1Id,
        userAId,
        `RCPT-A-RB-${runId}`,
        100_000,
      );

      const auditARes = await adminClient.query<{ id: string }>(
        `INSERT INTO public.audit_logs (
           organization_id, actor_user_id, action, entity_type, entity_id, request_id, after_state
         )
         VALUES ($1, $2, 'FIXTURE_SEEDED', 'settlement_batch', $3, $4, '{"synthetic":true}'::jsonb)
         RETURNING id`,
        [orgAId, userAId, batchAMainId, `seed-${runId}`],
      );
      const auditLogAId = auditARes.rows[0].id;

      // --- Populate TEST Organization B ---
      await adminClient.query("SELECT set_config('app.current_org_id', $1, true)", [
        orgBId,
      ]);

      await adminClient.query(
        `INSERT INTO public.organizations (id, name, slug, currency_code, timezone)
         VALUES ($1, $2, $3, 'BDT', 'Asia/Dhaka')`,
        [orgBId, `TEST Organization B (${runId})`, `test-org-b-${runId}`],
      );

      await adminClient.query(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, 'OWNER', 'ACTIVE')`,
        [orgBId, userBId],
      );

      const courierB1Res = await adminClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'TEST Courier B1') RETURNING id`,
        [orgBId, `CB1-${shortHex}`],
      );
      const courierB1Id = courierB1Res.rows[0].id;

      const orderBRes = await adminClient.query<{ id: string }>(
        `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha)
         VALUES ($1, $2, '2026-11-20', 200000) RETURNING id`,
        [orgBId, `ORD-B-${runId}`],
      );
      const orderBId = orderBRes.rows[0].id;

      const shipmentBRes = await adminClient.query<{ id: string }>(
        `INSERT INTO public.shipments (
           organization_id, order_id, courier_id, consignment_id, status,
           dispatch_date, status_date, cod_collected_poisha, delivery_charge_poisha
         )
         VALUES ($1, $2, $3, $4, 'DELIVERED', '2026-11-20', '2026-11-22', 200000, 8000)
         RETURNING id`,
        [orgBId, orderBId, courierB1Id, `CN-B-${runId}`],
      );
      const shipmentBId = shipmentBRes.rows[0].id;

      const batchBMainId = await insertBatch(
        orgBId,
        courierB1Id,
        `BATCH-B-MAIN-${runId}`,
        192_000,
      );
      const receiptBMainId = await insertReceipt(
        orgBId,
        courierB1Id,
        userBId,
        `RCPT-B-MAIN-${runId}`,
        120_000,
      );

      await adminClient.query("COMMIT");

      fixture = {
        runId,
        orgAId,
        orgBId,
        userAId,
        userBId,
        courierA1Id,
        courierA2Id,
        courierB1Id,
        orderAId,
        orderBId,
        shipmentAId,
        shipmentBId,
        batchAMainId,
        batchACourier2Id,
        batchAConc1Id,
        batchAConc2Id,
        batchAConcBId,
        batchARollbackId,
        batchBMainId,
        receiptAMainId,
        receiptAMainRef,
        receiptAConc1Id,
        receiptAConcB1Id,
        receiptAConcB2Id,
        receiptARollbackId,
        receiptBMainId,
        auditLogAId,
      };
    } catch (err) {
      await adminClient.query("ROLLBACK").catch(() => {});
      throw err;
    }

    // 2. Provision temporary non-owner NOBYPASSRLS writer role for controlled write & concurrency tests
    const tempPassword = randomBytes(32).toString("base64url");
    assert.match(tempPassword, /^[A-Za-z0-9_-]{43}$/);

    await adminClient.query("BEGIN");
    try {
      await adminClient.query(
        `CREATE ROLE ${tempWriterRole} WITH LOGIN PASSWORD '${tempPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
      );
      await adminClient.query(
        `GRANT CONNECT ON DATABASE clearcod TO ${tempWriterRole}`,
      );
      await adminClient.query(
        `GRANT USAGE ON SCHEMA public TO ${tempWriterRole}`,
      );
      await adminClient.query(
        `GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO ${tempWriterRole}`,
      );
      await adminClient.query(`
        GRANT SELECT ON
          public.organizations,
          public.organization_memberships,
          public.couriers,
          public.import_records,
          public.shipments,
          public.settlement_items
        TO ${tempWriterRole}
      `);
      await adminClient.query(`
        GRANT SELECT, INSERT, UPDATE ON
          public.orders,
          public.settlement_batches,
          public.receipts,
          public.receipt_allocations
        TO ${tempWriterRole}
      `);
      await adminClient.query(
        `GRANT SELECT, INSERT ON public.audit_logs TO ${tempWriterRole}`,
      );
      await adminClient.query("COMMIT");
      tempRoleCreated = true;
    } catch (err) {
      await adminClient.query("ROLLBACK").catch(() => {});
      throw err;
    }

    tempWriterDirectUrl = new URL(adminDirectUrl.toString());
    tempWriterDirectUrl.username = tempWriterRole;
    tempWriterDirectUrl.password = tempPassword;
    tempWriterDirectUrl.searchParams.set("sslmode", "verify-full");

    // Single-slot pool for clearcod_app so pooled connection reuse tests share one exact backend socket
    appPool = new Pool({
      connectionString: runtimePooledUrl.toString(),
      max: 1,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 10_000,
    });
  });

  after(async () => {
    if (appPool) {
      await appPool.end().catch(() => {});
    }

    if (adminClient && tempRoleCreated) {
      try {
        await adminClient.query(
          `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${tempWriterRole}`,
        );
        await adminClient.query(
          `REVOKE ALL ON FUNCTION public.app_current_org_id() FROM ${tempWriterRole}`,
        );
        await adminClient.query(
          `REVOKE ALL ON SCHEMA public FROM ${tempWriterRole}`,
        );
        await adminClient.query(
          `REVOKE ALL ON DATABASE clearcod FROM ${tempWriterRole}`,
        );
        await adminClient.query(`DROP ROLE IF EXISTS ${tempWriterRole}`);

        const checkGone = await adminClient.query<{ cnt: number }>(
          "SELECT count(*)::int AS cnt FROM pg_roles WHERE rolname = $1",
          [tempWriterRole],
        );
        assert.equal(
          checkGone.rows[0]?.cnt,
          0,
          "Temporary writer role must be cleanly removed after tests",
        );
      } finally {
        await adminClient.end().catch(() => {});
      }
    } else if (adminClient) {
      await adminClient.end().catch(() => {});
    }
  });

  async function withTempWriterClient<T>(
    fn: (client: Client) => Promise<T>,
  ): Promise<T> {
    const client = new Client({
      connectionString: tempWriterDirectUrl.toString(),
      connectionTimeoutMillis: 15_000,
      query_timeout: 20_000,
    });
    await client.connect();
    try {
      assertTlsVerified(client, "tempWriterClient");
      return await fn(client);
    } finally {
      await client.end().catch(() => {});
    }
  }

  // =========================================================================
  // GROUP 1: Functional RLS Tests (Actual clearcod_app Pooled Credentials)
  // =========================================================================
  test("RLS-1: missing tenant context fails closed (0 rows returned despite seeded orgs)", async () => {
    const client = await appPool.connect();
    try {
      const who = await client.query<{ u: string }>("SELECT current_user AS u");
      assert.equal(who.rows[0]?.u, "clearcod_app");

      for (const table of [
        "organizations",
        "orders",
        "shipments",
        "settlement_batches",
        "receipts",
        "audit_logs",
      ]) {
        const res = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM public.${table}`,
        );
        assert.equal(
          res.rows[0]?.cnt,
          0,
          `Expected 0 rows from ${table} when app.current_org_id is unset`,
        );
      }
    } finally {
      client.release();
    }
  });

  test("RLS-2: invalid or empty tenant context fails closed without leaking data", async () => {
    const client = await appPool.connect();
    try {
      for (const badValue of ["not-a-uuid", "", "   ", "' OR 1=1 --"]) {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_org_id', $1, true)", [
          badValue,
        ]);
        const res = await client.query<{ cnt: number }>(
          "SELECT count(*)::int AS cnt FROM public.orders",
        );
        assert.equal(res.rows[0]?.cnt, 0);
        await client.query("COMMIT");
      }
    } finally {
      client.release();
    }
  });

  test("RLS-3: Org A reads its own known records and cannot read Org B records (even by direct ID)", async () => {
    const client = await appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);

      const ownOrder = await client.query<{ id: string }>(
        "SELECT id FROM public.orders WHERE id = $1",
        [fixture.orderAId],
      );
      assert.equal(ownOrder.rows.length, 1);

      const ownShipment = await client.query<{ id: string }>(
        "SELECT id FROM public.shipments WHERE id = $1",
        [fixture.shipmentAId],
      );
      assert.equal(ownShipment.rows.length, 1);

      const ownBatch = await client.query<{ id: string }>(
        "SELECT id FROM public.settlement_batches WHERE id = $1",
        [fixture.batchAMainId],
      );
      assert.equal(ownBatch.rows.length, 1);

      const ownReceipt = await client.query<{ id: string }>(
        "SELECT id FROM public.receipts WHERE id = $1",
        [fixture.receiptAMainId],
      );
      assert.equal(ownReceipt.rows.length, 1);

      const ownAudit = await client.query<{ id: string }>(
        "SELECT id FROM public.audit_logs WHERE id = $1",
        [fixture.auditLogAId],
      );
      assert.equal(ownAudit.rows.length, 1);

      // Direct cross-tenant ID probes must return 0 rows
      const orgBOrder = await client.query(
        "SELECT id FROM public.orders WHERE id = $1",
        [fixture.orderBId],
      );
      const orgBBatch = await client.query(
        "SELECT id FROM public.settlement_batches WHERE id = $1",
        [fixture.batchBMainId],
      );
      const orgBReceipt = await client.query(
        "SELECT id FROM public.receipts WHERE id = $1",
        [fixture.receiptBMainId],
      );
      assert.equal(orgBOrder.rows.length, 0);
      assert.equal(orgBBatch.rows.length, 0);
      assert.equal(orgBReceipt.rows.length, 0);

      await client.query("COMMIT");
    } finally {
      client.release();
    }
  });

  test("RLS-4: Org B reads its own known records and cannot read Org A records (even by direct ID)", async () => {
    const client = await appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgBId,
      ]);

      const ownOrder = await client.query<{ id: string }>(
        "SELECT id FROM public.orders WHERE id = $1",
        [fixture.orderBId],
      );
      const ownBatch = await client.query<{ id: string }>(
        "SELECT id FROM public.settlement_batches WHERE id = $1",
        [fixture.batchBMainId],
      );
      const ownReceipt = await client.query<{ id: string }>(
        "SELECT id FROM public.receipts WHERE id = $1",
        [fixture.receiptBMainId],
      );
      assert.equal(ownOrder.rows.length, 1);
      assert.equal(ownBatch.rows.length, 1);
      assert.equal(ownReceipt.rows.length, 1);

      const orgAOrder = await client.query(
        "SELECT id FROM public.orders WHERE id = $1",
        [fixture.orderAId],
      );
      const orgABatch = await client.query(
        "SELECT id FROM public.settlement_batches WHERE id = $1",
        [fixture.batchAMainId],
      );
      const orgAAudit = await client.query(
        "SELECT id FROM public.audit_logs WHERE id = $1",
        [fixture.auditLogAId],
      );
      assert.equal(orgAOrder.rows.length, 0);
      assert.equal(orgABatch.rows.length, 0);
      assert.equal(orgAAudit.rows.length, 0);

      await client.query("COMMIT");
    } finally {
      client.release();
    }
  });

  test("RLS-5: global users table remains inaccessible to clearcod_app even with active tenant context", async () => {
    const client = await appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);
      await assert.rejects(
        () => client.query("SELECT id, email FROM public.users LIMIT 1"),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  test("RLS-6: transaction-local set_config does not leak across COMMIT, ROLLBACK, or pooled connection reuse", async () => {
    // 1. Set Org A inside Tx 1 and COMMIT
    const c1 = await appPool.connect();
    try {
      await c1.query("BEGIN");
      await c1.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);
      const seenA = await c1.query("SELECT id FROM public.orders WHERE id = $1", [
        fixture.orderAId,
      ]);
      assert.equal(seenA.rows.length, 1);
      await c1.query("COMMIT");
    } finally {
      c1.release();
    }

    // 2. Immediately reuse the single pooled connection with NO tenant context -> must return 0
    const c2 = await appPool.connect();
    try {
      const afterCommit = await c2.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.orders",
      );
      assert.equal(afterCommit.rows[0]?.cnt, 0);

      // 3. Set Org B inside Tx 2 and ROLLBACK
      await c2.query("BEGIN");
      await c2.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgBId,
      ]);
      const seenB = await c2.query("SELECT id FROM public.orders WHERE id = $1", [
        fixture.orderBId,
      ]);
      assert.equal(seenB.rows.length, 1);
      await c2.query("ROLLBACK");
    } finally {
      c2.release();
    }

    // 4. Reuse pool again with NO context -> must still return 0
    const c3 = await appPool.connect();
    try {
      const afterRollback = await c3.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.orders",
      );
      assert.equal(afterRollback.rows[0]?.cnt, 0);
    } finally {
      c3.release();
    }
  });

  // =========================================================================
  // GROUP 2: Controlled Write & Constraint Security Tests (Temp NOBYPASSRLS Role)
  // =========================================================================
  test("WRITE-1 (Positive Control): valid same-tenant INSERT and UPDATE succeed as controlled writer", async () => {
    await withTempWriterClient(async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha)
         VALUES ($1, $2, '2026-11-26', 150000) RETURNING id`,
        [fixture.orgAId, `ORD-POS-${runId}`],
      );
      assert.equal(inserted.rows.length, 1);

      const updated = await client.query(
        `UPDATE public.orders SET order_status = 'FULFILLED' WHERE id = $1`,
        [inserted.rows[0].id],
      );
      assert.equal(updated.rowCount, 1);

      await client.query("ROLLBACK");
    });
  });

  test("WRITE-2: cross-tenant INSERT is rejected by RLS and cross-tenant UPDATE affects 0 rows", async () => {
    await withTempWriterClient(async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);

      // Cross-tenant INSERT with Org B's organization_id while context is Org A -> RLS 42501
      await client.query("SAVEPOINT sp_xinsert");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.orders (organization_id, external_order_ref, order_date, expected_cod_poisha)
             VALUES ($1, $2, '2026-11-26', 50000)`,
            [fixture.orgBId, `ORD-XFAIL-${runId}`],
          ),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_xinsert");

      // Cross-tenant UPDATE targeting Org B's known order ID -> 0 rows affected
      const upd = await client.query(
        `UPDATE public.orders SET order_status = 'CANCELLED' WHERE id = $1`,
        [fixture.orderBId],
      );
      assert.equal(upd.rowCount, 0);

      await client.query("ROLLBACK");
    });
  });

  test("WRITE-3: cross-tenant composite FK, cross-courier allocation, duplicates, and financial CHECKs are rejected", async () => {
    await withTempWriterClient(async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);

      // 1. Direct cross-tenant composite FK violation (Org A receipt referencing Org B courier) -> 23503
      await client.query("SAVEPOINT sp_fk_courier");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipts (
               organization_id, courier_id, recorded_by_user_id, reference,
               received_date, amount_poisha, payment_channel
             ) VALUES ($1, $2, $3, $4, '2026-11-26', 10000, 'BANK_TRANSFER')`,
            [
              fixture.orgAId,
              fixture.courierB1Id,
              fixture.userAId,
              `RCPT-XFK-${runId}`,
            ],
          ),
        (err: unknown) =>
          (err as { code?: string; constraint?: string })?.code === "23503" &&
          (err as { constraint?: string })?.constraint === "receipts_org_courier_fk",
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_fk_courier");

      // 1b. Cross-tenant receipt_allocations (Org A receipt -> Org B batch) -> blocked by integrity trigger (P0001) before FK
      await client.query("SAVEPOINT sp_fk_alloc");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 10000, $4)`,
            [
              fixture.orgAId,
              fixture.receiptAMainId,
              fixture.batchBMainId,
              fixture.userAId,
            ],
          ),
        (err: unknown) => {
          const code = (err as { code?: string })?.code;
          return code === "P0001" || code === "23503";
        },
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_fk_alloc");

      // 2. Cross-courier allocation within Org A (COURIER-A1 receipt -> COURIER-A2 batch) -> trigger P0001
      await client.query("SAVEPOINT sp_xcourier");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 10000, $4)`,
            [
              fixture.orgAId,
              fixture.receiptAMainId,
              fixture.batchACourier2Id,
              fixture.userAId,
            ],
          ),
        (err: unknown) =>
          (err as { code?: string; message?: string })?.code === "P0001" &&
          /courier_id must match/i.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_xcourier");

      // 3. Duplicate receipt reference (case-insensitive + whitespace) -> 23505
      await client.query("SAVEPOINT sp_duprec");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipts (
               organization_id, courier_id, recorded_by_user_id, reference,
               received_date, amount_poisha, payment_channel
             ) VALUES ($1, $2, $3, $4, '2026-11-26', 10000, 'BANK_TRANSFER')`,
            [
              fixture.orgAId,
              fixture.courierA1Id,
              fixture.userAId,
              `  ${fixture.receiptAMainRef.toLowerCase()}  `,
            ],
          ),
        (err: unknown) => (err as { code?: string })?.code === "23505",
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_duprec");

      // 4. Duplicate active receipt allocation -> first succeeds, second fails with 23505
      await client.query("SAVEPOINT sp_dupalloc");
      await client.query(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 10000, $4)`,
        [
          fixture.orgAId,
          fixture.receiptAMainId,
          fixture.batchAMainId,
          fixture.userAId,
        ],
      );
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 5000, $4)`,
            [
              fixture.orgAId,
              fixture.receiptAMainId,
              fixture.batchAMainId,
              fixture.userAId,
            ],
          ),
        (err: unknown) => (err as { code?: string })?.code === "23505",
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_dupalloc");

      // 5. Financial CHECK constraints reject invalid values -> 23514
      await client.query("SAVEPOINT sp_chk1");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipts (
               organization_id, courier_id, recorded_by_user_id, reference,
               received_date, amount_poisha, payment_channel
             ) VALUES ($1, $2, $3, $4, '2026-11-26', 0, 'BANK_TRANSFER')`,
            [
              fixture.orgAId,
              fixture.courierA1Id,
              fixture.userAId,
              `RCPT-ZERO-${runId}`,
            ],
          ),
        (err: unknown) => (err as { code?: string })?.code === "23514",
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_chk1");

      await client.query("SAVEPOINT sp_chk2");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.orders (
               organization_id, external_order_ref, order_date, currency_code, expected_cod_poisha
             ) VALUES ($1, $2, '2026-11-26', 'BDT', -100)`,
            [fixture.orgAId, `ORD-NEG-${runId}`],
          ),
        (err: unknown) => (err as { code?: string })?.code === "23514",
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_chk2");

      await client.query("ROLLBACK");
    });
  });

  // =========================================================================
  // GROUP 3: Financial Concurrency & Rollback Integration Tests
  // =========================================================================
  test("CONC-A: two concurrent BDT 700 allocations from one BDT 1000 receipt -> at most one succeeds, total <= BDT 1000", async () => {
    const client1 = new Client({
      connectionString: tempWriterDirectUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });
    const client2 = new Client({
      connectionString: tempWriterDirectUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });

    await Promise.all([client1.connect(), client2.connect()]);
    try {
      assertTlsVerified(client1, "concA-client1");
      assertTlsVerified(client2, "concA-client2");

      // Deterministic start coordination + brief hold after acquiring FOR UPDATE lock
      let releaseFirstLock!: () => void;
      const firstLockHeld = new Promise<void>((resolve) => {
        releaseFirstLock = resolve;
      });
      let firstLocked = false;

      const makeHook = () => async () => {
        if (!firstLocked) {
          firstLocked = true;
          setTimeout(releaseFirstLock, 250);
          await firstLockHeld;
        }
      };

      const [res1, res2] = await Promise.allSettled([
        allocateReceiptToBatch(
          client1,
          {
            organizationId: fixture.orgAId,
            receiptId: fixture.receiptAConc1Id,
            settlementBatchId: fixture.batchAConc1Id,
            allocatedPoisha: BigInt(70_000), // BDT 700
            allocatedByUserId: fixture.userAId,
            requestId: `concA-1-${runId}`,
          },
          { afterLocksAcquiredHook: makeHook() },
        ),
        allocateReceiptToBatch(
          client2,
          {
            organizationId: fixture.orgAId,
            receiptId: fixture.receiptAConc1Id,
            settlementBatchId: fixture.batchAConc2Id,
            allocatedPoisha: BigInt(70_000), // BDT 700
            allocatedByUserId: fixture.userAId,
            requestId: `concA-2-${runId}`,
          },
          { afterLocksAcquiredHook: makeHook() },
        ),
      ]);

      const succeeded = [res1, res2].filter((r) => r.status === "fulfilled");
      const failed = [res1, res2].filter((r) => r.status === "rejected");

      assert.equal(succeeded.length, 1, "Exactly one concurrent receipt allocation must succeed");
      assert.equal(failed.length, 1, "Exactly one concurrent receipt allocation must be rejected");
      assert.equal(
        (failed[0] as PromiseRejectedResult).reason instanceof ReceiptAllocationError &&
          ((failed[0] as PromiseRejectedResult).reason as ReceiptAllocationError).code,
        "RECEIPT_OVER_ALLOCATION",
      );

      // Verify committed DB state directly via clearcod_app
      const reader = await appPool.connect();
      try {
        await reader.query("BEGIN");
        await reader.query("SELECT set_config('app.current_org_id', $1, true)", [
          fixture.orgAId,
        ]);
        const sumRes = await reader.query<{ cnt: number; total: string }>(
          `SELECT count(*)::int AS cnt, COALESCE(SUM(allocated_poisha), 0)::text AS total
             FROM public.receipt_allocations
            WHERE receipt_id = $1 AND status = 'ACTIVE'`,
          [fixture.receiptAConc1Id],
        );
        assert.equal(sumRes.rows[0]?.cnt, 1);
        assert.equal(
          parseDbBigIntPoisha(sumRes.rows[0]?.total ?? "0"),
          BigInt(70_000),
        );
        await reader.query("COMMIT");
      } finally {
        reader.release();
      }
    } finally {
      await Promise.all([
        client1.end().catch(() => {}),
        client2.end().catch(() => {}),
      ]);
    }
  });

  test("CONC-B: two independent receipts concurrently allocating BDT 700 each to one BDT 1000 batch -> at most one succeeds", async () => {
    const client1 = new Client({
      connectionString: tempWriterDirectUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });
    const client2 = new Client({
      connectionString: tempWriterDirectUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });

    await Promise.all([client1.connect(), client2.connect()]);
    try {
      assertTlsVerified(client1, "concB-client1");
      assertTlsVerified(client2, "concB-client2");

      let releaseFirstLock!: () => void;
      const firstLockHeld = new Promise<void>((resolve) => {
        releaseFirstLock = resolve;
      });
      let firstLocked = false;

      const makeHook = () => async () => {
        if (!firstLocked) {
          firstLocked = true;
          setTimeout(releaseFirstLock, 250);
          await firstLockHeld;
        }
      };

      const [res1, res2] = await Promise.allSettled([
        allocateReceiptToBatch(
          client1,
          {
            organizationId: fixture.orgAId,
            receiptId: fixture.receiptAConcB1Id,
            settlementBatchId: fixture.batchAConcBId,
            allocatedPoisha: BigInt(70_000), // BDT 700
            allocatedByUserId: fixture.userAId,
            requestId: `concB-1-${runId}`,
          },
          { afterLocksAcquiredHook: makeHook() },
        ),
        allocateReceiptToBatch(
          client2,
          {
            organizationId: fixture.orgAId,
            receiptId: fixture.receiptAConcB2Id,
            settlementBatchId: fixture.batchAConcBId,
            allocatedPoisha: BigInt(70_000), // BDT 700
            allocatedByUserId: fixture.userAId,
            requestId: `concB-2-${runId}`,
          },
          { afterLocksAcquiredHook: makeHook() },
        ),
      ]);

      const succeeded = [res1, res2].filter((r) => r.status === "fulfilled");
      const failed = [res1, res2].filter((r) => r.status === "rejected");

      assert.equal(succeeded.length, 1, "Exactly one concurrent batch allocation must succeed");
      assert.equal(failed.length, 1, "Exactly one concurrent batch allocation must be rejected");
      assert.equal(
        (failed[0] as PromiseRejectedResult).reason instanceof ReceiptAllocationError &&
          ((failed[0] as PromiseRejectedResult).reason as ReceiptAllocationError).code,
        "BATCH_OVER_ALLOCATION",
      );

      // Verify committed DB state directly via clearcod_app
      const reader = await appPool.connect();
      try {
        await reader.query("BEGIN");
        await reader.query("SELECT set_config('app.current_org_id', $1, true)", [
          fixture.orgAId,
        ]);
        const sumRes = await reader.query<{ cnt: number; total: string }>(
          `SELECT count(*)::int AS cnt, COALESCE(SUM(allocated_poisha), 0)::text AS total
             FROM public.receipt_allocations
            WHERE settlement_batch_id = $1 AND status = 'ACTIVE'`,
          [fixture.batchAConcBId],
        );
        assert.equal(sumRes.rows[0]?.cnt, 1);
        assert.equal(
          parseDbBigIntPoisha(sumRes.rows[0]?.total ?? "0"),
          BigInt(70_000),
        );
        await reader.query("COMMIT");
      } finally {
        reader.release();
      }
    } finally {
      await Promise.all([
        client1.end().catch(() => {}),
        client2.end().catch(() => {}),
      ]);
    }
  });

  test("CONC-C (Rollback): intentional failure before COMMIT leaves zero partial allocation, zero batch change, and zero audit record", async () => {
    const failedRequestId = `rollback-req-${runId}`;

    await withTempWriterClient(async (client) => {
      await assert.rejects(
        () =>
          allocateReceiptToBatch(
            client,
            {
              organizationId: fixture.orgAId,
              receiptId: fixture.receiptARollbackId,
              settlementBatchId: fixture.batchARollbackId,
              allocatedPoisha: BigInt(50_000),
              allocatedByUserId: fixture.userAId,
              requestId: failedRequestId,
            },
            {
              beforeCommitHook: async () => {
                throw new Error("INTENTIONAL_PRE_COMMIT_FAILURE");
              },
            },
          ),
        /INTENTIONAL_PRE_COMMIT_FAILURE/,
      );
    });

    // Verify zero partial state via clearcod_app
    const reader = await appPool.connect();
    try {
      await reader.query("BEGIN");
      await reader.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);

      const allocRes = await reader.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.receipt_allocations WHERE settlement_batch_id = $1`,
        [fixture.batchARollbackId],
      );
      assert.equal(allocRes.rows[0]?.cnt, 0);

      const batchRes = await reader.query<{ status: string; row_version: number }>(
        `SELECT status, row_version FROM public.settlement_batches WHERE id = $1`,
        [fixture.batchARollbackId],
      );
      assert.equal(batchRes.rows[0]?.status, "OPEN");
      assert.equal(batchRes.rows[0]?.row_version, 1);

      const auditRes = await reader.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.audit_logs WHERE request_id = $1`,
        [failedRequestId],
      );
      assert.equal(auditRes.rows[0]?.cnt, 0);

      await reader.query("COMMIT");
    } finally {
      reader.release();
    }
  });

  // =========================================================================
  // GROUP 4: Audit Log Security & Immutability Trigger Verification
  // =========================================================================
  test("AUDIT-1: clearcod_app cannot UPDATE/DELETE audit_logs, and database immutability trigger blocks even owner mutation", async () => {
    // 1. Runtime role clearcod_app blocked by privileges (42501)
    const appClient = await appPool.connect();
    try {
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);
      await appClient.query("SAVEPOINT sp_app_upd");
      await assert.rejects(
        () =>
          appClient.query(
            "UPDATE public.audit_logs SET action = 'TAMPERED' WHERE id = $1",
            [fixture.auditLogAId],
          ),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
      await appClient.query("ROLLBACK TO SAVEPOINT sp_app_upd");

      await appClient.query("SAVEPOINT sp_app_del");
      await assert.rejects(
        () =>
          appClient.query("DELETE FROM public.audit_logs WHERE id = $1", [
            fixture.auditLogAId,
          ]),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
      await appClient.query("ROLLBACK TO SAVEPOINT sp_app_del");
      await appClient.query("ROLLBACK");
    } finally {
      appClient.release();
    }

    // 2. Owner mutation blocked by audit_logs_immutable_trg (P0001) inside rollback-protected transaction
    await adminClient.query("BEGIN");
    try {
      await adminClient.query("SELECT set_config('app.current_org_id', $1, true)", [
        fixture.orgAId,
      ]);

      await adminClient.query("SAVEPOINT sp_owner_upd");
      await assert.rejects(
        () =>
          adminClient.query(
            "UPDATE public.audit_logs SET action = 'TAMPERED' WHERE id = $1",
            [fixture.auditLogAId],
          ),
        (err: unknown) =>
          (err as { code?: string; message?: string })?.code === "P0001" &&
          /append-only/i.test((err as { message?: string })?.message ?? ""),
      );
      await adminClient.query("ROLLBACK TO SAVEPOINT sp_owner_upd");

      await adminClient.query("SAVEPOINT sp_owner_del");
      await assert.rejects(
        () =>
          adminClient.query("DELETE FROM public.audit_logs WHERE id = $1", [
            fixture.auditLogAId,
          ]),
        (err: unknown) =>
          (err as { code?: string; message?: string })?.code === "P0001" &&
          /append-only/i.test((err as { message?: string })?.message ?? ""),
      );
      await adminClient.query("ROLLBACK TO SAVEPOINT sp_owner_del");
    } finally {
      await adminClient.query("ROLLBACK");
    }
  });
});
