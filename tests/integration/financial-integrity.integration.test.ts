import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import type { TLSSocket } from "node:tls";
import { Client, Pool } from "pg";

import { parseDbBigIntPoisha } from "../../src/server/db/poisha.ts";
import {
  allocateReceiptViaSecureGateway,
  ReceiptAllocationError,
  withFinancialConcurrencyRetry,
} from "../../src/server/services/receipt-allocation.ts";

const RUNTIME_ENV_FILE = ".env.local";
const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

interface SeededOrg {
  orgId: string;
  courier1Id: string;
  courier2Id: string;
  ownerAuthId: string;
  ownerUserId: string;
  adminAuthId: string;
  adminUserId: string;
  financeAuthId: string;
  financeUserId: string;
  opsAuthId: string;
  opsUserId: string;
  viewerAuthId: string;
  viewerUserId: string;
  suspendedAuthId: string;
  suspendedUserId: string;
  unverifiedAuthId: string;
  unverifiedUserId: string;
}

function assertSafeDevUrl(rawUrl: string, label: string, requireDirect: boolean): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(`${label} must use postgresql:// or postgres://.`);
  }
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error(`ABORT: ${label} targets the forbidden production endpoint.`);
  }
  if (!parsed.hostname.startsWith(REQUIRED_DEV_PREFIX)) {
    throw new Error(
      `ABORT: ${label} does not target approved dev endpoint ${REQUIRED_DEV_PREFIX}.`,
    );
  }
  if (requireDirect && parsed.hostname.includes("-pooler.")) {
    throw new Error(`ABORT: ${label} must target the direct (unpooled) host.`);
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error(`ABORT: ${label} must target database clearcod.`);
  }
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed;
}

function assertTlsVerified(client: Client | { connection?: { stream?: Partial<TLSSocket> } }, label: string): void {
  const stream = (
    client as unknown as { connection?: { stream?: Partial<TLSSocket> } }
  ).connection?.stream;
  assert.equal(stream?.encrypted, true, `${label}: TLS must be encrypted`);
  assert.equal(
    stream?.authorized,
    true,
    `${label}: TLS certificate/hostname must be verified`,
  );
}

function makeDirectUrlForRole(baseDirectUrl: URL, roleName: string, password: string): string {
  const u = new URL(baseDirectUrl.toString());
  u.username = roleName;
  u.password = password;
  u.searchParams.set("sslmode", "verify-full");
  return u.toString();
}

describe("ClearCOD Step 07A — Live Financial Integrity, Concurrency & Write-Gateway Security Suite (dev-migration-test)", () => {
  const runId = `fin-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const tempSqlRole = `clearcod_fin_sql_${randomBytes(4).toString("hex")}`;
  const tempGwRole = `clearcod_fin_gw_${randomBytes(4).toString("hex")}`;
  const tempSqlPass = `SqlTmp!${randomBytes(18).toString("base64url")}`;
  const tempGwPass = `GwTmp!${randomBytes(18).toString("base64url")}`;

  let ownerClient!: Client;
  let appPool!: Pool;
  let authClient!: Client;
  let directBaseUrl!: URL;
  let sqlRoleConnStr!: string;
  let gwRoleConnStr!: string;
  let orgA!: SeededOrg;
  let orgB!: { orgId: string; courier1Id: string; ownerAuthId: string; ownerUserId: string; batchId: string; receiptId: string };

  async function withRoleClient<T>(
    connStr: string,
    label: string,
    fn: (client: Client) => Promise<T>,
  ): Promise<T> {
    const client = new Client({
      connectionString: connStr,
      connectionTimeoutMillis: 15_000,
      query_timeout: 20_000,
    });
    await client.connect();
    try {
      assertTlsVerified(client, label);
      return await fn(client);
    } finally {
      await client.end().catch(() => {});
    }
  }

  async function createReceipt(
    orgId: string,
    courierId: string,
    recordedByUserId: string,
    amountPoisha: bigint,
    refSuffix: string,
  ): Promise<string> {
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const res = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.receipts (
           organization_id, courier_id, recorded_by_user_id, reference,
           received_date, amount_poisha, payment_channel, status
         )
         VALUES ($1, $2, $3, $4, '2026-11-29', $5, 'BANK_TRANSFER', 'RECORDED')
         RETURNING id`,
        [orgId, courierId, recordedByUserId, `RCPT-${runId}-${refSuffix}`, amountPoisha.toString()],
      );
      await ownerClient.query("COMMIT");
      return res.rows[0]!.id;
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  async function createBatch(
    orgId: string,
    courierId: string,
    reportedPoisha: bigint,
    refSuffix: string,
  ): Promise<string> {
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const res = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.settlement_batches (
           organization_id, courier_id, external_batch_ref,
           period_start, period_end, statement_date,
           courier_reported_settlement_poisha, status
         )
         VALUES ($1, $2, $3, '2026-11-01', '2026-11-15', '2026-11-20', $4, 'OPEN')
         RETURNING id`,
        [orgId, courierId, `BATCH-${runId}-${refSuffix}`, reportedPoisha.toString()],
      );
      await ownerClient.query("COMMIT");
      return res.rows[0]!.id;
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  async function seedUserAndMembership(
    orgId: string,
    tag: string,
    role: "OWNER" | "ADMIN" | "FINANCE" | "OPERATIONS" | "VIEWER",
    membershipStatus: "ACTIVE" | "SUSPENDED",
    emailVerified: boolean,
  ): Promise<{ authId: string; userId: string }> {
    const authId = `auth-${runId}-${tag}`;
    const email = `${tag}.${runId}@synthetic.clearcod.invalid`;
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        `INSERT INTO auth."user" (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, $2, $3, $4, now(), now())`,
        [authId, `Synthetic ${tag}`, email, emailVerified],
      );
      const userRes = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.users (auth_user_id, email, full_name, is_active)
         VALUES ($1, $2, $3, true)
         RETURNING id`,
        [authId, email, `Synthetic ${tag}`],
      );
      const userId = userRes.rows[0]!.id;
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      await ownerClient.query(
        `INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
         VALUES ($1, $2, $3, $4)`,
        [orgId, userId, role, membershipStatus],
      );
      await ownerClient.query("COMMIT");
      return { authId, userId };
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }

  before(async () => {
    assert.ok(existsSync(RUNTIME_ENV_FILE), `${RUNTIME_ENV_FILE} must exist`);
    assert.ok(existsSync(MIGRATION_ENV_FILE), `${MIGRATION_ENV_FILE} must exist`);

    process.loadEnvFile(RUNTIME_ENV_FILE);
    process.loadEnvFile(MIGRATION_ENV_FILE);

    const runtimeUrl = assertSafeDevUrl(process.env.DATABASE_URL ?? "", "DATABASE_URL", false);
    const authUrl = assertSafeDevUrl(process.env.AUTH_DATABASE_URL ?? "", "AUTH_DATABASE_URL", false);
    directBaseUrl = assertSafeDevUrl(
      process.env.DATABASE_URL_UNPOOLED ?? "",
      "DATABASE_URL_UNPOOLED",
      true,
    );

    ownerClient = new Client({
      connectionString: directBaseUrl.toString(),
      connectionTimeoutMillis: 15_000,
      query_timeout: 20_000,
    });
    await ownerClient.connect();
    assertTlsVerified(ownerClient, "ownerClient");

    appPool = new Pool({
      connectionString: runtimeUrl.toString(),
      max: 2,
      connectionTimeoutMillis: 15_000,
    });

    authClient = new Client({
      connectionString: authUrl.toString(),
      connectionTimeoutMillis: 15_000,
    });
    await authClient.connect();
    assertTlsVerified(authClient, "authClient");

    // 1. Provision temporary non-owner NOBYPASSRLS direct-SQL writer test role
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query(
        `CREATE ROLE ${tempSqlRole} WITH LOGIN PASSWORD '${tempSqlPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
      );
      await ownerClient.query(`GRANT CONNECT ON DATABASE clearcod TO ${tempSqlRole}`);
      await ownerClient.query(`GRANT USAGE ON SCHEMA public TO ${tempSqlRole}`);
      await ownerClient.query(
        `GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO ${tempSqlRole}`,
      );
      await ownerClient.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON public.receipts, public.settlement_batches, public.receipt_allocations TO ${tempSqlRole}`,
      );
      await ownerClient.query(
        `GRANT SELECT, INSERT ON public.audit_logs TO ${tempSqlRole}`,
      );

      // 2. Provision temporary least-privilege future financial gateway test role
      //    ZERO direct table privileges — EXECUTE strictly on app_allocate_receipt_to_batch!
      await ownerClient.query(
        `CREATE ROLE ${tempGwRole} WITH LOGIN PASSWORD '${tempGwPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
      );
      await ownerClient.query(`GRANT CONNECT ON DATABASE clearcod TO ${tempGwRole}`);
      await ownerClient.query(`GRANT USAGE ON SCHEMA public TO ${tempGwRole}`);
      await ownerClient.query(
        `GRANT EXECUTE ON FUNCTION public.app_current_org_id() TO ${tempGwRole}`,
      );
      await ownerClient.query("GRANT clearcod_financial_definer TO CURRENT_USER");
      await ownerClient.query("SET LOCAL ROLE clearcod_financial_definer");
      await ownerClient.query(
        `GRANT EXECUTE ON FUNCTION public.app_allocate_receipt_to_batch(text, uuid, uuid, uuid, bigint, text, text) TO ${tempGwRole}`,
      );
      await ownerClient.query("RESET ROLE");
      await ownerClient.query("REVOKE clearcod_financial_definer FROM CURRENT_USER");

      await ownerClient.query("COMMIT");
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }

    sqlRoleConnStr = makeDirectUrlForRole(directBaseUrl, tempSqlRole, tempSqlPass);
    gwRoleConnStr = makeDirectUrlForRole(directBaseUrl, tempGwRole, tempGwPass);

    // 3. Seed synthetic Org A and Org B with couriers & all RBAC roles
    const orgAId = randomUUID();
    const orgBId = randomUUID();
    await ownerClient.query("BEGIN");
    try {
      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgAId]);
      await ownerClient.query(
        `INSERT INTO public.organizations (id, name, slug, currency_code, timezone, is_active)
         VALUES ($1, $2, $3, 'BDT', 'Asia/Dhaka', true)`,
        [orgAId, `TEST FinOrg A ${runId}`, `test-fin-a-${runId}`],
      );
      const cA1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'Synthetic Courier A1') RETURNING id`,
        [orgAId, `CA1-${runId}`],
      );
      const cA2 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'Synthetic Courier A2') RETURNING id`,
        [orgAId, `CA2-${runId}`],
      );

      await ownerClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgBId]);
      await ownerClient.query(
        `INSERT INTO public.organizations (id, name, slug, currency_code, timezone, is_active)
         VALUES ($1, $2, $3, 'BDT', 'Asia/Dhaka', true)`,
        [orgBId, `TEST FinOrg B ${runId}`, `test-fin-b-${runId}`],
      );
      const cB1 = await ownerClient.query<{ id: string }>(
        `INSERT INTO public.couriers (organization_id, code, display_name)
         VALUES ($1, $2, 'Synthetic Courier B1') RETURNING id`,
        [orgBId, `CB1-${runId}`],
      );
      await ownerClient.query("COMMIT");

      const ownerA = await seedUserAndMembership(orgAId, "a-owner", "OWNER", "ACTIVE", true);
      const adminA = await seedUserAndMembership(orgAId, "a-admin", "ADMIN", "ACTIVE", true);
      const financeA = await seedUserAndMembership(orgAId, "a-finance", "FINANCE", "ACTIVE", true);
      const opsA = await seedUserAndMembership(orgAId, "a-ops", "OPERATIONS", "ACTIVE", true);
      const viewerA = await seedUserAndMembership(orgAId, "a-viewer", "VIEWER", "ACTIVE", true);
      const suspendedA = await seedUserAndMembership(orgAId, "a-susp", "FINANCE", "SUSPENDED", true);
      const unverifiedA = await seedUserAndMembership(orgAId, "a-unver", "OWNER", "ACTIVE", false);

      orgA = {
        orgId: orgAId,
        courier1Id: cA1.rows[0]!.id,
        courier2Id: cA2.rows[0]!.id,
        ownerAuthId: ownerA.authId,
        ownerUserId: ownerA.userId,
        adminAuthId: adminA.authId,
        adminUserId: adminA.userId,
        financeAuthId: financeA.authId,
        financeUserId: financeA.userId,
        opsAuthId: opsA.authId,
        opsUserId: opsA.userId,
        viewerAuthId: viewerA.authId,
        viewerUserId: viewerA.userId,
        suspendedAuthId: suspendedA.authId,
        suspendedUserId: suspendedA.userId,
        unverifiedAuthId: unverifiedA.authId,
        unverifiedUserId: unverifiedA.userId,
      };

      const ownerB = await seedUserAndMembership(orgBId, "b-owner", "OWNER", "ACTIVE", true);
      const batchBId = await createBatch(orgBId, cB1.rows[0]!.id, BigInt(100_000), "b-main");
      const receiptBId = await createReceipt(orgBId, cB1.rows[0]!.id, ownerB.userId, BigInt(100_000), "b-main");
      orgB = {
        orgId: orgBId,
        courier1Id: cB1.rows[0]!.id,
        ownerAuthId: ownerB.authId,
        ownerUserId: ownerB.userId,
        batchId: batchBId,
        receiptId: receiptBId,
      };
    } catch (err) {
      await ownerClient.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });

  after(async () => {
    try {
      if (ownerClient) {
        await ownerClient.query("BEGIN");
        try {
          // Cleanly revoke and drop both temporary test roles
          await ownerClient.query("GRANT clearcod_financial_definer TO CURRENT_USER");
          await ownerClient.query("SET LOCAL ROLE clearcod_financial_definer");
          await ownerClient.query(
            `REVOKE ALL ON FUNCTION public.app_allocate_receipt_to_batch(text, uuid, uuid, uuid, bigint, text, text) FROM ${tempGwRole}`,
          );
          await ownerClient.query("RESET ROLE");
          await ownerClient.query("REVOKE clearcod_financial_definer FROM CURRENT_USER");

          for (const role of [tempSqlRole, tempGwRole]) {
            await ownerClient.query(
              `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role}`,
            );
            await ownerClient.query(
              `REVOKE ALL ON FUNCTION public.app_current_org_id() FROM ${role}`,
            );
            await ownerClient.query(`REVOKE ALL ON SCHEMA public FROM ${role}`);
            await ownerClient.query(`REVOKE ALL ON DATABASE clearcod FROM ${role}`);
            await ownerClient.query(`DROP ROLE IF EXISTS ${role}`);
          }
          await ownerClient.query("COMMIT");
        } catch (err) {
          await ownerClient.query("ROLLBACK").catch(() => {});
          throw err;
        }

        // Verify temporary test roles are completely removed
        const leftover = await ownerClient.query<{ cnt: number }>(
          "SELECT count(*)::int AS cnt FROM pg_roles WHERE rolname = ANY($1::text[])",
          [[tempSqlRole, tempGwRole]],
        );
        assert.equal(
          leftover.rows[0]?.cnt,
          0,
          "Temporary financial test roles must be completely removed from pg_roles",
        );
      }
    } finally {
      await Promise.all([
        appPool?.end().catch(() => {}),
        authClient?.end().catch(() => {}),
        ownerClient?.end().catch(() => {}),
      ]);
    }
  });

  // =========================================================================
  // GROUP A: Valid Financial Operations (Controlled Gateway Test Role)
  // =========================================================================
  test("FIN-A1: valid partial allocation, full allocation, remaining balances, and duplicate rejection via secure gateway", async () => {
    const r1 = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "a1-r1");
    const r2 = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(60_000), "a1-r2");
    const b1 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "a1-b1");
    const b2 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "a1-b2");

    await withRoleClient(gwRoleConnStr, "gw-a1", async (client) => {
      // 1. Partial allocation: BDT 400 of BDT 1,000 receipt -> BDT 1,000 batch
      const partial = await allocateReceiptViaSecureGateway(client, {
        authUserId: orgA.financeAuthId,
        organizationId: orgA.orgId,
        actorRole: "FINANCE",
        receiptId: r1,
        settlementBatchId: b1,
        allocatedPoisha: BigInt(40_000),
        requestId: `fin-a1-partial-${runId}`,
      });

      assert.equal(partial.allocatedPoisha, BigInt(40_000));
      assert.equal(partial.receiptTotalAllocatedPoisha, BigInt(40_000));
      assert.equal(partial.receiptRemainingPoisha, BigInt(60_000));
      assert.equal(partial.batchTotalAllocatedPoisha, BigInt(40_000));
      assert.equal(partial.batchAwaitingConfirmationPoisha, BigInt(60_000));
      assert.equal(partial.batchStatus, "PARTIALLY_CONFIRMED");

      // 2. Duplicate active allocation on (r1, b1) rejected explicitly
      await assert.rejects(
        () =>
          allocateReceiptViaSecureGateway(client, {
            authUserId: orgA.financeAuthId,
            organizationId: orgA.orgId,
            actorRole: "FINANCE",
            receiptId: r1,
            settlementBatchId: b1,
            allocatedPoisha: BigInt(10_000),
            requestId: `fin-a1-dup-${runId}`,
          }),
        (err: unknown) =>
          err instanceof ReceiptAllocationError &&
          err.code === "DUPLICATE_ACTIVE_ALLOCATION",
      );

      // 3. Complete batch b1 to FULL confirmation using r2 (BDT 600)
      const fullBatch = await allocateReceiptViaSecureGateway(client, {
        authUserId: orgA.ownerAuthId,
        organizationId: orgA.orgId,
        actorRole: "OWNER",
        receiptId: r2,
        settlementBatchId: b1,
        allocatedPoisha: BigInt(60_000),
        requestId: `fin-a1-full-batch-${runId}`,
      });

      assert.equal(fullBatch.batchTotalAllocatedPoisha, BigInt(100_000));
      assert.equal(fullBatch.batchAwaitingConfirmationPoisha, BigInt(0));
      assert.equal(fullBatch.batchStatus, "CONFIRMED");
      assert.equal(fullBatch.receiptRemainingPoisha, BigInt(0));

      // 4. Use r1's exact remaining BDT 600 on b2 -> r1 fully allocated (remaining = 0)
      const fullReceipt = await allocateReceiptViaSecureGateway(client, {
        authUserId: orgA.adminAuthId,
        organizationId: orgA.orgId,
        actorRole: "ADMIN",
        receiptId: r1,
        settlementBatchId: b2,
        allocatedPoisha: BigInt(60_000),
        requestId: `fin-a1-full-receipt-${runId}`,
      });

      assert.equal(fullReceipt.receiptTotalAllocatedPoisha, BigInt(100_000));
      assert.equal(fullReceipt.receiptRemainingPoisha, BigInt(0));
      assert.equal(fullReceipt.batchAwaitingConfirmationPoisha, BigInt(40_000));
      assert.equal(fullReceipt.batchStatus, "PARTIALLY_CONFIRMED");
    });
  });

  // =========================================================================
  // GROUP B: Database-Level Integrity Against Direct SQL Mutations
  // =========================================================================
  test("FIN-B1: direct SQL over-allocation INSERT/UPDATE, multi-row over-allocation, zero/negative, and non-positive batch rejected", async () => {
    const rMain = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "b1-rmain");
    const rExtra = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "b1-rextra");
    const bMain = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "b1-bmain");
    const bSecond = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "b1-bsec");
    const bZero = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(0), "b1-bzero");
    const bNeg = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(-5_000), "b1-bneg");

    await withRoleClient(sqlRoleConnStr, "sql-b1", async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);

      // Positive control: direct SQL INSERT BDT 300 and direct SQL UPDATE within limit (BDT 400) succeed
      const ins = await client.query<{ id: string }>(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 30000, $4) RETURNING id`,
        [orgA.orgId, rMain, bMain, orgA.ownerUserId],
      );
      const alloc1Id = ins.rows[0]!.id;
      assert.ok(alloc1Id);

      const updOk = await client.query(
        `UPDATE public.receipt_allocations SET allocated_poisha = 40000 WHERE id = $1`,
        [alloc1Id],
      );
      assert.equal(updOk.rowCount, 1, "Positive control: valid direct SQL UPDATE within limit must succeed");

      // 1. Direct SQL over-allocation INSERT exceeding receipt balance (400 + 700 > 1000)
      await client.query("SAVEPOINT sp_r_ins");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 70000, $4)`,
            [orgA.orgId, rMain, bSecond, orgA.ownerUserId],
          ),
        (err: unknown) => /RECEIPT_OVER_ALLOCATION/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_r_ins");

      // 2. Direct SQL over-allocation INSERT exceeding batch balance (400 + 700 > 1000 on bMain)
      await client.query("SAVEPOINT sp_b_ins");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 70000, $4)`,
            [orgA.orgId, rExtra, bMain, orgA.ownerUserId],
          ),
        (err: unknown) => /BATCH_OVER_ALLOCATION/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_b_ins");

      // 3. Direct SQL over-allocation UPDATE increasing existing allocation above receipt & batch limit
      await client.query("SAVEPOINT sp_upd_over");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.receipt_allocations SET allocated_poisha = 120000 WHERE id = $1`,
            [alloc1Id],
          ),
        (err: unknown) => /RECEIPT_OVER_ALLOCATION|BATCH_OVER_ALLOCATION/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_upd_over");

      // 4. Multi-row INSERT over-allocation on a single receipt (600 + 600 > 1000 in ONE statement)
      const rMulti = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "b1-rmulti");
      await client.query("SAVEPOINT sp_multi_ins");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 60000, $5), ($1, $2, $4, 60000, $5)`,
            [orgA.orgId, rMulti, bMain, bSecond, orgA.ownerUserId],
          ),
        (err: unknown) => /RECEIPT_OVER_ALLOCATION|BATCH_OVER_ALLOCATION/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_multi_ins");

      // 5. Multi-row UPDATE over-allocation on two active rows of rMulti (400+400 -> 600+600)
      const bMulti1 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "b1-bm1");
      const bMulti2 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "b1-bm2");
      await client.query(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 40000, $5), ($1, $2, $4, 40000, $5)`,
        [orgA.orgId, rMulti, bMulti1, bMulti2, orgA.ownerUserId],
      );
      await client.query("SAVEPOINT sp_multi_upd");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.receipt_allocations
                SET allocated_poisha = allocated_poisha + 20000
              WHERE organization_id = $1 AND receipt_id = $2`,
            [orgA.orgId, rMulti],
          ),
        (err: unknown) => /RECEIPT_OVER_ALLOCATION/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_multi_upd");

      // 6. Zero and negative allocations rejected
      for (const badAmt of [0, -500]) {
        await client.query("SAVEPOINT sp_bad_amt");
        await assert.rejects(
          () =>
            client.query(
              `INSERT INTO public.receipt_allocations (
                 organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
               ) VALUES ($1, $2, $3, $4, $5)`,
              [orgA.orgId, rExtra, bSecond, badAmt, orgA.ownerUserId],
            ),
          (err: unknown) => {
            const code = (err as { code?: string })?.code;
            return code === "23514" || code === "22023";
          },
        );
        await client.query("ROLLBACK TO SAVEPOINT sp_bad_amt");
      }

      // 7. Non-positive settlement batches (0 and -5000 poisha) rejected
      for (const nonPosBatch of [bZero, bNeg]) {
        await client.query("SAVEPOINT sp_nonpos");
        await assert.rejects(
          () =>
            client.query(
              `INSERT INTO public.receipt_allocations (
                 organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
               ) VALUES ($1, $2, $3, 1000, $4)`,
              [orgA.orgId, rExtra, nonPosBatch, orgA.ownerUserId],
            ),
          (err: unknown) => /BATCH_NON_POSITIVE_SETTLEMENT/.test((err as { message?: string })?.message ?? ""),
        );
        await client.query("ROLLBACK TO SAVEPOINT sp_nonpos");
      }

      await client.query("COMMIT");
    });
  });

  test("FIN-B2: parent receipt/batch reductions below allocated balance and invalidating parent edits are rejected", async () => {
    const rParent = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "b2-rp");
    const bParent = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "b2-bp");

    await withRoleClient(sqlRoleConnStr, "sql-b2", async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);

      await client.query(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 60000, $4)`,
        [orgA.orgId, rParent, bParent, orgA.ownerUserId],
      );

      // Positive control: reducing receipt to exact allocated balance (60,000) succeeds
      await client.query(
        `UPDATE public.receipts SET amount_poisha = 60000 WHERE id = $1`,
        [rParent],
      );

      // 1. Reducing receipt amount below allocated balance (59,999 < 60,000) -> rejected
      await client.query("SAVEPOINT sp_r_low");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.receipts SET amount_poisha = 59999 WHERE id = $1`,
            [rParent],
          ),
        (err: unknown) => /RECEIPT_AMOUNT_BELOW_ALLOCATED/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_r_low");

      // 2. Reducing settlement batch balance below allocated balance (50,000 < 60,000) -> rejected
      await client.query("SAVEPOINT sp_b_low");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.settlement_batches SET courier_reported_settlement_poisha = 50000 WHERE id = $1`,
            [bParent],
          ),
        (err: unknown) => /BATCH_BALANCE_BELOW_ALLOCATED/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_b_low");

      // 3. Reducing settlement batch to non-positive (-1000) while active allocation exists -> rejected
      await client.query("SAVEPOINT sp_b_neg");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.settlement_batches SET courier_reported_settlement_poisha = -1000 WHERE id = $1`,
            [bParent],
          ),
        (err: unknown) => /BATCH_NON_POSITIVE_WITH_ACTIVE_ALLOCATIONS/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_b_neg");

      // 4. Changing receipt courier_id while active allocations exist -> rejected
      await client.query("SAVEPOINT sp_r_cour");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.receipts SET courier_id = $1 WHERE id = $2`,
            [orgA.courier2Id, rParent],
          ),
        (err: unknown) => /RECEIPT_COURIER_CHANGE_FORBIDDEN/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_r_cour");

      // 5. Changing batch courier_id while active allocations exist -> rejected
      await client.query("SAVEPOINT sp_b_cour");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.settlement_batches SET courier_id = $1 WHERE id = $2`,
            [orgA.courier2Id, bParent],
          ),
        (err: unknown) => /BATCH_COURIER_CHANGE_FORBIDDEN/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_b_cour");

      // 6. Reversing receipt while active allocations exist -> rejected
      await client.query("SAVEPOINT sp_r_rev");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.receipts SET status = 'REVERSED', reversed_at = now() WHERE id = $1`,
            [rParent],
          ),
        (err: unknown) => /RECEIPT_STATUS_CHANGE_FORBIDDEN/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_r_rev");

      await client.query("COMMIT");
    });
  });

  test("FIN-B3: allocation link immutability, reactivation block, cross-tenant/cross-courier block, and delete protection", async () => {
    const r1 = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "b3-r1");
    const r2 = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "b3-r2");
    const b1 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "b3-b1");
    const b2 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "b3-b2");
    const bCourier2 = await createBatch(orgA.orgId, orgA.courier2Id, BigInt(100_000), "b3-bc2");

    await withRoleClient(sqlRoleConnStr, "sql-b3", async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);

      // 1. Inserting pre-REVERSED allocation rejected
      await client.query("SAVEPOINT sp_pre_rev");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha,
               allocated_by_user_id, status, reversed_at
             ) VALUES ($1, $2, $3, 10000, $4, 'REVERSED', now())`,
            [orgA.orgId, r1, b1, orgA.ownerUserId],
          ),
        (err: unknown) => /ALLOCATION_INITIAL_STATUS_INVALID/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_pre_rev");

      // Insert valid ACTIVE allocation
      const ins = await client.query<{ id: string }>(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 50000, $4) RETURNING id`,
        [orgA.orgId, r1, b1, orgA.ownerUserId],
      );
      const allocId = ins.rows[0]!.id;

      // 2. Moving allocation to another receipt or batch rejected
      await client.query("SAVEPOINT sp_move_r");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.receipt_allocations SET receipt_id = $1 WHERE id = $2`,
            [r2, allocId],
          ),
        (err: unknown) => /ALLOCATION_IMMUTABLE_LINK/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_move_r");

      await client.query("SAVEPOINT sp_move_b");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.receipt_allocations SET settlement_batch_id = $1 WHERE id = $2`,
            [b2, allocId],
          ),
        (err: unknown) => /ALLOCATION_IMMUTABLE_LINK/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_move_b");

      // 3. Reversing ACTIVE allocation then attempting reactivation (REVERSED -> ACTIVE) rejected
      await client.query(
        `UPDATE public.receipt_allocations SET status = 'REVERSED', reversed_at = now() WHERE id = $1`,
        [allocId],
      );

      await client.query("SAVEPOINT sp_reactivate");
      await assert.rejects(
        () =>
          client.query(
            `UPDATE public.receipt_allocations SET status = 'ACTIVE', reversed_at = NULL WHERE id = $1`,
            [allocId],
          ),
        (err: unknown) => /ALLOCATION_REACTIVATION_FORBIDDEN/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_reactivate");

      // 4. Cross-tenant (Org A receipt -> Org B batch) & cross-courier allocations rejected
      await client.query("SAVEPOINT sp_xtenant");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 10000, $4)`,
            [orgA.orgId, r1, orgB.batchId, orgA.ownerUserId],
          ),
        (err: unknown) => /BATCH_NOT_FOUND/.test((err as { message?: string })?.message ?? "") || (err as { code?: string })?.code === "23503",
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_xtenant");

      await client.query("SAVEPOINT sp_xcourier");
      await assert.rejects(
        () =>
          client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 10000, $4)`,
            [orgA.orgId, r1, bCourier2, orgA.ownerUserId],
          ),
        (err: unknown) => /COURIER_MISMATCH/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_xcourier");

      // 5. Destructive DELETE on receipt_allocations, receipts, settlement_batches rejected
      for (const [label, sql, id] of [
        ["sp_del_alloc", "DELETE FROM public.receipt_allocations WHERE id = $1", allocId],
        ["sp_del_rcpt", "DELETE FROM public.receipts WHERE id = $1", r2],
        ["sp_del_batch", "DELETE FROM public.settlement_batches WHERE id = $1", b2],
      ] as const) {
        await client.query(`SAVEPOINT ${label}`);
        await assert.rejects(
          () => client.query(sql, [id]),
          (err: unknown) => /FINANCIAL_DELETE_FORBIDDEN/.test((err as { message?: string })?.message ?? ""),
        );
        await client.query(`ROLLBACK TO SAVEPOINT ${label}`);
      }

      await client.query("COMMIT");
    });
  });

  // =========================================================================
  // GROUP C: Real Concurrency (Direct SQL, Parent Edits, Status, Isolation)
  // =========================================================================
  test("FIN-C1: two concurrent direct-SQL BDT 700 allocations on one BDT 1,000 receipt -> at most one succeeds", async () => {
    const receiptId = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "c1-r");
    const batch1Id = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c1-b1");
    const batch2Id = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c1-b2");

    const c1 = new Client({ connectionString: sqlRoleConnStr, connectionTimeoutMillis: 15_000 });
    const c2 = new Client({ connectionString: sqlRoleConnStr, connectionTimeoutMillis: 15_000 });
    await Promise.all([c1.connect(), c2.connect()]);
    try {
      assertTlsVerified(c1, "c1-conn1");
      assertTlsVerified(c2, "c1-conn2");

      // Deterministic coordination: c1 inserts (acquiring trigger lock on receipt) and holds tx briefly while c2 races
      const runDirectInsert = async (client: Client, batchId: string, holdMs: number) => {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        try {
          await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
          await client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 70000, $4)`,
            [orgA.orgId, receiptId, batchId, orgA.ownerUserId],
          );
          if (holdMs > 0) {
            await new Promise((r) => setTimeout(r, holdMs));
          }
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        }
      };

      const p1 = runDirectInsert(c1, batch1Id, 300);
      await new Promise((r) => setTimeout(r, 80));
      const p2 = runDirectInsert(c2, batch2Id, 0);

      const results = await Promise.allSettled([p1, p2]);
      const ok = results.filter((r) => r.status === "fulfilled");
      const failed = results.filter((r) => r.status === "rejected");

      assert.equal(ok.length, 1, "Exactly one concurrent direct-SQL receipt allocation must succeed");
      assert.equal(failed.length, 1, "Second concurrent direct-SQL allocation must fail");
      assert.match(
        ((failed[0] as PromiseRejectedResult).reason as { message?: string })?.message ?? "",
        /RECEIPT_OVER_ALLOCATION/,
      );

      // Verify persisted total <= BDT 1,000
      const check = await appPool.connect();
      try {
        await check.query("BEGIN");
        await check.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
        const sumRes = await check.query<{ cnt: number; total: string }>(
          `SELECT count(*)::int AS cnt, COALESCE(SUM(allocated_poisha), 0)::text AS total
             FROM public.receipt_allocations
            WHERE receipt_id = $1 AND status = 'ACTIVE'`,
          [receiptId],
        );
        assert.equal(sumRes.rows[0]?.cnt, 1);
        assert.equal(parseDbBigIntPoisha(sumRes.rows[0]?.total ?? "0"), BigInt(70_000));
        await check.query("COMMIT");
      } finally {
        check.release();
      }
    } finally {
      await Promise.all([c1.end().catch(() => {}), c2.end().catch(() => {})]);
    }
  });

  test("FIN-C2: two independent direct-SQL BDT 700 allocations into one BDT 1,000 batch -> at most one succeeds", async () => {
    const r1 = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "c2-r1");
    const r2 = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "c2-r2");
    const batchId = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c2-b");

    const c1 = new Client({ connectionString: sqlRoleConnStr, connectionTimeoutMillis: 15_000 });
    const c2 = new Client({ connectionString: sqlRoleConnStr, connectionTimeoutMillis: 15_000 });
    await Promise.all([c1.connect(), c2.connect()]);
    try {
      const runDirectInsert = async (client: Client, receiptId: string, holdMs: number) => {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        try {
          await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
          await client.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 70000, $4)`,
            [orgA.orgId, receiptId, batchId, orgA.ownerUserId],
          );
          if (holdMs > 0) {
            await new Promise((r) => setTimeout(r, holdMs));
          }
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        }
      };

      const p1 = runDirectInsert(c1, r1, 300);
      await new Promise((r) => setTimeout(r, 80));
      const p2 = runDirectInsert(c2, r2, 0);

      const results = await Promise.allSettled([p1, p2]);
      const ok = results.filter((r) => r.status === "fulfilled");
      const failed = results.filter((r) => r.status === "rejected");

      assert.equal(ok.length, 1);
      assert.equal(failed.length, 1);
      assert.match(
        ((failed[0] as PromiseRejectedResult).reason as { message?: string })?.message ?? "",
        /BATCH_OVER_ALLOCATION/,
      );
    } finally {
      await Promise.all([c1.end().catch(() => {}), c2.end().catch(() => {})]);
    }
  });

  test("FIN-C3: concurrent allocation vs parent receipt/batch amount reduction never violates persisted invariants", async () => {
    const rId = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "c3-r");
    const bId = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c3-b");

    const c1 = new Client({ connectionString: sqlRoleConnStr, connectionTimeoutMillis: 15_000 });
    const c2 = new Client({ connectionString: sqlRoleConnStr, connectionTimeoutMillis: 15_000 });
    await Promise.all([c1.connect(), c2.connect()]);
    try {
      const allocTx = async () => {
        await c1.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        try {
          await c1.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
          await c1.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 70000, $4)`,
            [orgA.orgId, rId, bId, orgA.ownerUserId],
          );
          await new Promise((r) => setTimeout(r, 250));
          await c1.query("COMMIT");
        } catch (err) {
          await c1.query("ROLLBACK").catch(() => {});
          throw err;
        }
      };

      const shrinkReceiptTx = async () => {
        await c2.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        try {
          await c2.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
          await c2.query(`UPDATE public.receipts SET amount_poisha = 50000 WHERE id = $1`, [rId]);
          await c2.query("COMMIT");
        } catch (err) {
          await c2.query("ROLLBACK").catch(() => {});
          throw err;
        }
      };

      const pAlloc = allocTx();
      await new Promise((r) => setTimeout(r, 80));
      const pShrink = shrinkReceiptTx();

      const [rAlloc, rShrink] = await Promise.allSettled([pAlloc, pShrink]);
      const okCount = [rAlloc, rShrink].filter((r) => r.status === "fulfilled").length;
      assert.equal(okCount, 1, "Allocation (700) and receipt shrink (to 500) cannot both succeed");

      // Check persisted DB state strictly satisfies active_sum <= receipt.amount_poisha
      const verify = await appPool.connect();
      try {
        await verify.query("BEGIN");
        await verify.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
        const row = await verify.query<{ amt: string; allocated: string }>(
          `SELECT r.amount_poisha::text AS amt,
                  COALESCE(SUM(a.allocated_poisha), 0)::text AS allocated
             FROM public.receipts r
             LEFT JOIN public.receipt_allocations a
               ON a.organization_id = r.organization_id AND a.receipt_id = r.id AND a.status = 'ACTIVE'
            WHERE r.id = $1
            GROUP BY r.amount_poisha`,
          [rId],
        );
        const amt = parseDbBigIntPoisha(row.rows[0]!.amt);
        const allocated = parseDbBigIntPoisha(row.rows[0]!.allocated);
        assert.ok(allocated <= amt, `Invariant broken: ${allocated} > ${amt}`);
        await verify.query("COMMIT");
      } finally {
        verify.release();
      }
    } finally {
      await Promise.all([c1.end().catch(() => {}), c2.end().catch(() => {})]);
    }
  });

  test("FIN-C4: concurrent status changes and REPEATABLE READ / SERIALIZABLE stale snapshots cannot over-allocate", async () => {
    const rIso = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "c4-riso");
    const bIso1 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c4-biso1");
    const bIso2 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c4-biso2");

    const cStale = new Client({ connectionString: sqlRoleConnStr, connectionTimeoutMillis: 15_000 });
    const cWriter = new Client({ connectionString: sqlRoleConnStr, connectionTimeoutMillis: 15_000 });
    await Promise.all([cStale.connect(), cWriter.connect()]);
    try {
      // 1. Mixed isolation stale-snapshot attack:
      //    cStale starts REPEATABLE READ and pins its snapshot BEFORE cWriter commits BDT 700 under READ COMMITTED!
      await cStale.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await cStale.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
      // Pin snapshot by reading receipts
      const snapCheck = await cStale.query<{ amt: string }>(
        "SELECT amount_poisha::text AS amt FROM public.receipts WHERE id = $1",
        [rIso],
      );
      assert.equal(parseDbBigIntPoisha(snapCheck.rows[0]!.amt), BigInt(100_000));

      // cWriter commits BDT 700 under READ COMMITTED (trigger physically bumps receipts.row_version)
      await cWriter.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await cWriter.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
      await cWriter.query(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 70000, $4)`,
        [orgA.orgId, rIso, bIso1, orgA.ownerUserId],
      );
      await cWriter.query("COMMIT");

      // Now cStale (whose REPEATABLE READ snapshot still sees 0 allocations!) tries to insert BDT 700 -> MUST fail with 40001!
      await assert.rejects(
        () =>
          cStale.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 70000, $4)`,
            [orgA.orgId, rIso, bIso2, orgA.ownerUserId],
          ),
        (err: unknown) => (err as { code?: string })?.code === "40001",
        "Stale REPEATABLE READ snapshot must abort with SQLSTATE 40001 instead of over-allocating",
      );
      await cStale.query("ROLLBACK");

      // 2. Same stale-snapshot check under SERIALIZABLE against a READ COMMITTED writer
      const rSer = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "c4-rser");
      const bSer1 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c4-bser1");
      const bSer2 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c4-bser2");

      await cStale.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await cStale.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
      await cStale.query("SELECT id FROM public.receipts WHERE id = $1", [rSer]);

      await cWriter.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await cWriter.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
      await cWriter.query(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 70000, $4)`,
        [orgA.orgId, rSer, bSer1, orgA.ownerUserId],
      );
      await cWriter.query("COMMIT");

      await assert.rejects(
        () =>
          cStale.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 70000, $4)`,
            [orgA.orgId, rSer, bSer2, orgA.ownerUserId],
          ),
        (err: unknown) => (err as { code?: string })?.code === "40001",
        "Stale SERIALIZABLE snapshot must abort with SQLSTATE 40001 even against READ COMMITTED writer",
      );
      await cStale.query("ROLLBACK");

      // 3. Concurrent status change (ACTIVE -> REVERSED) vs new allocation
      const rStat = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "c4-rstat");
      const bStat1 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c4-bstat1");
      const bStat2 = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "c4-bstat2");

      await cWriter.query("BEGIN");
      await cWriter.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
      const initAlloc = await cWriter.query<{ id: string }>(
        `INSERT INTO public.receipt_allocations (
           organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
         ) VALUES ($1, $2, $3, 70000, $4) RETURNING id`,
        [orgA.orgId, rStat, bStat1, orgA.ownerUserId],
      );
      await cWriter.query("COMMIT");

      // Simultaneously reverse the 700 allocation while another connection inserts a 700 allocation on bStat2
      const reverseTx = async () => {
        await cWriter.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        try {
          await cWriter.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
          await cWriter.query(
            `UPDATE public.receipt_allocations SET status = 'REVERSED', reversed_at = now() WHERE id = $1`,
            [initAlloc.rows[0]!.id],
          );
          await new Promise((r) => setTimeout(r, 200));
          await cWriter.query("COMMIT");
        } catch (err) {
          await cWriter.query("ROLLBACK").catch(() => {});
          throw err;
        }
      };

      const secondAllocTx = async () => {
        await cStale.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        try {
          await cStale.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
          await cStale.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 70000, $4)`,
            [orgA.orgId, rStat, bStat2, orgA.ownerUserId],
          );
          await cStale.query("COMMIT");
        } catch (err) {
          await cStale.query("ROLLBACK").catch(() => {});
          throw err;
        }
      };

      const pRev = reverseTx();
      await new Promise((r) => setTimeout(r, 60));
      const pSecond = secondAllocTx();
      await Promise.allSettled([pRev, pSecond]);

      // Final persisted active sum on rStat MUST be <= 100,000 regardless of race winner
      const check = await appPool.connect();
      try {
        await check.query("BEGIN");
        await check.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);
        const sumRes = await check.query<{ total: string }>(
          `SELECT COALESCE(SUM(allocated_poisha), 0)::text AS total
             FROM public.receipt_allocations
            WHERE receipt_id = $1 AND status = 'ACTIVE'`,
          [rStat],
        );
        const total = parseDbBigIntPoisha(sumRes.rows[0]!.total);
        assert.ok(total <= BigInt(100_000), `Final active sum ${total} exceeded receipt limit`);
        await check.query("COMMIT");
      } finally {
        check.release();
      }
    } finally {
      await Promise.all([cStale.end().catch(() => {}), cWriter.end().catch(() => {})]);
    }
  });

  // =========================================================================
  // GROUP D: Authorization & Least-Privilege Role Boundaries
  // =========================================================================
  test("FIN-D1: gateway allows OWNER/ADMIN/FINANCE and blocks OPERATIONS/VIEWER/SUSPENDED/UNVERIFIED/cross-org/missing context", async () => {
    const rOwner = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "d1-ro");
    const rAdmin = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "d1-ra");
    const rFin = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "d1-rf");
    const bAuth = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(300_000), "d1-ba");

    await withRoleClient(gwRoleConnStr, "gw-d1", async (client) => {
      // 1. Positive controls: OWNER, ADMIN, FINANCE all succeed through gateway
      for (const [role, authId, rId] of [
        ["OWNER", orgA.ownerAuthId, rOwner],
        ["ADMIN", orgA.adminAuthId, rAdmin],
        ["FINANCE", orgA.financeAuthId, rFin],
      ] as const) {
        const res = await withFinancialConcurrencyRetry(() =>
          allocateReceiptViaSecureGateway(client, {
            authUserId: authId,
            organizationId: orgA.orgId,
            actorRole: role,
            receiptId: rId,
            settlementBatchId: bAuth,
            allocatedPoisha: BigInt(10_000),
            requestId: `d1-ok-${role}-${runId}`,
          }),
        );
        assert.equal(res.allocatedPoisha, BigInt(10_000));
      }

      // 2. OPERATIONS and VIEWER rejected BOTH via TS service AND via direct SQL gateway call (bypassing actorRole!)
      for (const [role, authId] of [
        ["OPERATIONS", orgA.opsAuthId],
        ["VIEWER", orgA.viewerAuthId],
      ] as const) {
        await assert.rejects(
          () =>
            allocateReceiptViaSecureGateway(client, {
              authUserId: authId,
              organizationId: orgA.orgId,
              actorRole: role,
              receiptId: rOwner,
              settlementBatchId: bAuth,
              allocatedPoisha: BigInt(5_000),
            }),
          (err: unknown) => err instanceof ReceiptAllocationError && err.code === "FORBIDDEN",
        );

        // Omit actorRole so the call reaches PostgreSQL directly -> DB gateway must still reject!
        await assert.rejects(
          () =>
            allocateReceiptViaSecureGateway(client, {
              authUserId: authId,
              organizationId: orgA.orgId,
              receiptId: rOwner,
              settlementBatchId: bAuth,
              allocatedPoisha: BigInt(5_000),
            }),
          (err: unknown) => err instanceof ReceiptAllocationError && err.code === "FORBIDDEN",
        );
      }

      // 3. SUSPENDED FINANCE member rejected in PostgreSQL
      await assert.rejects(
        () =>
          allocateReceiptViaSecureGateway(client, {
            authUserId: orgA.suspendedAuthId,
            organizationId: orgA.orgId,
            receiptId: rOwner,
            settlementBatchId: bAuth,
            allocatedPoisha: BigInt(5_000),
          }),
        (err: unknown) =>
          err instanceof ReceiptAllocationError &&
          err.code === "MEMBERSHIP_SUSPENDED",
      );

      // 4. Unverified auth user rejected
      await assert.rejects(
        () =>
          allocateReceiptViaSecureGateway(client, {
            authUserId: orgA.unverifiedAuthId,
            organizationId: orgA.orgId,
            receiptId: rOwner,
            settlementBatchId: bAuth,
            allocatedPoisha: BigInt(5_000),
          }),
        (err: unknown) =>
          err instanceof ReceiptAllocationError && err.code === "UNAUTHORIZED",
      );

      // 5. Cross-organization: Org B OWNER targeting Org A rejected
      await assert.rejects(
        () =>
          allocateReceiptViaSecureGateway(client, {
            authUserId: orgB.ownerAuthId,
            organizationId: orgA.orgId,
            receiptId: rOwner,
            settlementBatchId: bAuth,
            allocatedPoisha: BigInt(5_000),
          }),
        (err: unknown) =>
          err instanceof ReceiptAllocationError && err.code === "FORBIDDEN",
      );

      // 6. Missing and invalid tenant context rejected directly by DB gateway
      await client.query("BEGIN");
      await client.query("SAVEPOINT sp_no_ctx");
      await assert.rejects(
        () =>
          client.query(
            "SELECT * FROM public.app_allocate_receipt_to_batch($1, $2, $3, $4, $5, $6)",
            [orgA.ownerAuthId, orgA.orgId, rOwner, bAuth, "5000", "no-ctx"],
          ),
        (err: unknown) => /TENANT_CONTEXT_REQUIRED/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_no_ctx");

      await client.query("SAVEPOINT sp_bad_ctx");
      await client.query("SELECT set_config('app.current_org_id', 'not-a-uuid', true)");
      await assert.rejects(
        () =>
          client.query(
            "SELECT * FROM public.app_allocate_receipt_to_batch($1, $2, $3, $4, $5, $6)",
            [orgA.ownerAuthId, orgA.orgId, rOwner, bAuth, "5000", "bad-ctx"],
          ),
        (err: unknown) => /TENANT_CONTEXT_REQUIRED/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_bad_ctx");

      await client.query("SAVEPOINT sp_mismatch_ctx");
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgB.orgId]);
      await assert.rejects(
        () =>
          client.query(
            "SELECT * FROM public.app_allocate_receipt_to_batch($1, $2, $3, $4, $5, $6)",
            [orgA.ownerAuthId, orgA.orgId, rOwner, bAuth, "5000", "mismatch-ctx"],
          ),
        (err: unknown) => /TENANT_CONTEXT_MISMATCH/.test((err as { message?: string })?.message ?? ""),
      );
      await client.query("ROLLBACK TO SAVEPOINT sp_mismatch_ctx");
      await client.query("ROLLBACK");
    });
  });

  test("FIN-D2: clearcod_app direct financial DML & gateway execution stay blocked; PUBLIC/clearcod_auth revoked; definer role is NOLOGIN NOBYPASSRLS", async () => {
    // 1. Verify clearcod_financial_definer attributes & function privileges in pg_catalog
    const roleRes = await ownerClient.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      "SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'clearcod_financial_definer'",
    );
    assert.equal(roleRes.rows.length, 1);
    assert.equal(roleRes.rows[0]?.rolcanlogin, false);
    assert.equal(roleRes.rows[0]?.rolsuper, false);
    assert.equal(roleRes.rows[0]?.rolbypassrls, false);

    const privRes = await ownerClient.query<{
      proname: string;
      pub: boolean;
      auth: boolean;
      app: boolean;
    }>(
      `SELECT p.proname,
              has_function_privilege('public', p.oid, 'EXECUTE') AS pub,
              has_function_privilege('clearcod_auth', p.oid, 'EXECUTE') AS auth,
              has_function_privilege('clearcod_app', p.oid, 'EXECUTE') AS app
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = ANY($1::text[])`,
      [
        [
          "app_allocate_receipt_to_batch",
          "enforce_receipt_allocation_integrity",
          "enforce_receipt_allocation_balances",
          "enforce_receipt_mutation_integrity",
          "enforce_settlement_batch_mutation_integrity",
          "prevent_financial_record_deletion",
        ],
      ],
    );
    assert.equal(privRes.rows.length, 6);
    for (const row of privRes.rows) {
      assert.equal(row.pub, false, `PUBLIC must NOT execute ${row.proname}`);
      assert.equal(row.auth, false, `clearcod_auth must NOT execute ${row.proname}`);
      if (row.proname === "app_allocate_receipt_to_batch") {
        // Step 07B intentionally granted EXECUTE strictly on the approved financial gateway to clearcod_app
        assert.equal(row.app, true, "clearcod_app must have approved EXECUTE on app_allocate_receipt_to_batch");
      } else {
        assert.equal(row.app, false, `clearcod_app must NOT execute trigger function ${row.proname}`);
      }
    }

    // 2. Live execution attempt as clearcod_app: direct financial DML MUST still fail with 42501,
    //    and invoking gateway for another org / invalid context MUST still fail closed!
    const appClient = await appPool.connect();
    try {
      await appClient.query("BEGIN");
      await appClient.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);

      await appClient.query("SAVEPOINT sp_app_xorg");
      await assert.rejects(
        () =>
          appClient.query(
            "SELECT * FROM public.app_allocate_receipt_to_batch($1, $2, $3, $4, $5, $6)",
            [orgA.ownerAuthId, orgB.orgId, orgB.receiptId, orgB.batchId, "1000", "app-xorg-denied"],
          ),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
      await appClient.query("ROLLBACK TO SAVEPOINT sp_app_xorg");

      await appClient.query("SAVEPOINT sp_app_dml");
      await assert.rejects(
        () =>
          appClient.query(
            `INSERT INTO public.receipt_allocations (
               organization_id, receipt_id, settlement_batch_id, allocated_poisha, allocated_by_user_id
             ) VALUES ($1, $2, $3, 1000, $4)`,
            [orgA.orgId, randomUUID(), randomUUID(), orgA.ownerUserId],
          ),
        (err: unknown) => (err as { code?: string })?.code === "42501",
      );
      await appClient.query("ROLLBACK TO SAVEPOINT sp_app_dml");
      await appClient.query("ROLLBACK");
    } finally {
      appClient.release();
    }

    // 3. Live execution attempt as clearcod_auth fails with 42501
    await assert.rejects(
      () =>
        authClient.query(
          "SELECT * FROM public.app_allocate_receipt_to_batch($1, $2, $3, $4, $5, $6)",
          [orgA.ownerAuthId, orgA.orgId, orgB.receiptId, orgB.batchId, "1000", "auth-denied"],
        ),
      (err: unknown) => (err as { code?: string })?.code === "42501",
    );
  });

  // =========================================================================
  // GROUP E: Transaction Rollback, Audit Integrity & Pooled Context Isolation
  // =========================================================================
  test("FIN-E1: atomic audit log creation, complete rollback on pre-commit failure, audit immutability, and pooled tenant isolation", async () => {
    const rOk = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "e1-rok");
    const bOk = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "e1-bok");
    const rRb = await createReceipt(orgA.orgId, orgA.courier1Id, orgA.ownerUserId, BigInt(100_000), "e1-rrb");
    const bRb = await createBatch(orgA.orgId, orgA.courier1Id, BigInt(100_000), "e1-brb");
    const okReqId = `fin-e1-ok-${runId}`;
    const rbReqId = `fin-e1-rb-${runId}`;

    await withRoleClient(gwRoleConnStr, "gw-e1", async (client) => {
      // 1. Successful allocation creates matching audit record
      const okRes = await allocateReceiptViaSecureGateway(client, {
        authUserId: orgA.financeAuthId,
        organizationId: orgA.orgId,
        actorRole: "FINANCE",
        receiptId: rOk,
        settlementBatchId: bOk,
        allocatedPoisha: BigInt(50_000),
        requestId: okReqId,
      });
      assert.ok(okRes.auditLogId);

      // 2. Intentional pre-commit failure rolls back allocation, batch status, row_version, and audit log together
      await assert.rejects(
        () =>
          allocateReceiptViaSecureGateway(
            client,
            {
              authUserId: orgA.financeAuthId,
              organizationId: orgA.orgId,
              actorRole: "FINANCE",
              receiptId: rRb,
              settlementBatchId: bRb,
              allocatedPoisha: BigInt(50_000),
              requestId: rbReqId,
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

    // 3. Verify via single-connection pooled clearcod_app: audit exists for ok, zero partial state for rollback, and zero context leak
    const singlePool = new Pool({
      connectionString: assertSafeDevUrl(process.env.DATABASE_URL ?? "", "DATABASE_URL", false).toString(),
      max: 1,
      connectionTimeoutMillis: 15_000,
    });
    try {
      const c = await singlePool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.current_org_id', $1, true)", [orgA.orgId]);

        const okAudit = await c.query<{ action: string; entity_id: string }>(
          "SELECT action, entity_id FROM public.audit_logs WHERE request_id = $1",
          [okReqId],
        );
        assert.equal(okAudit.rows.length, 1);
        assert.equal(okAudit.rows[0]?.action, "RECEIPT_ALLOCATED");

        const rbAlloc = await c.query<{ cnt: number }>(
          "SELECT count(*)::int AS cnt FROM public.receipt_allocations WHERE settlement_batch_id = $1",
          [bRb],
        );
        assert.equal(rbAlloc.rows[0]?.cnt, 0);

        const rbBatch = await c.query<{ status: string; row_version: number }>(
          "SELECT status, row_version FROM public.settlement_batches WHERE id = $1",
          [bRb],
        );
        assert.equal(rbBatch.rows[0]?.status, "OPEN");
        assert.equal(rbBatch.rows[0]?.row_version, 1);

        const rbAudit = await c.query<{ cnt: number }>(
          "SELECT count(*)::int AS cnt FROM public.audit_logs WHERE request_id = $1",
          [rbReqId],
        );
        assert.equal(rbAudit.rows[0]?.cnt, 0);

        // Audit immutability enforced for clearcod_app
        await c.query("SAVEPOINT sp_audit_mut");
        await assert.rejects(
          () => c.query("UPDATE public.audit_logs SET action = 'TAMPERED' WHERE request_id = $1", [okReqId]),
          (err: unknown) => (err as { code?: string })?.code === "42501",
        );
        await c.query("ROLLBACK TO SAVEPOINT sp_audit_mut");

        await c.query("COMMIT");
      } finally {
        c.release();
      }

      // Pooled connection reuse WITHOUT app.current_org_id must return 0 rows (no tenant context leakage!)
      const c2 = await singlePool.connect();
      try {
        const leakCheck = await c2.query<{ cnt: number }>(
          "SELECT count(*)::int AS cnt FROM public.receipt_allocations",
        );
        assert.equal(leakCheck.rows[0]?.cnt, 0, "Pooled connection reuse must not leak tenant context");
      } finally {
        c2.release();
      }
    } finally {
      await singlePool.end().catch(() => {});
    }
  });
});
