import { existsSync } from "node:fs";
import type { TLSSocket } from "node:tls";
import { Client } from "pg";

const MIGRATION_ENV_FILE = ".env.migration.local";
const REQUIRED_DEV_PREFIX = "ep-young-thunder-bi5ywtn5";
const FORBIDDEN_PROD_PREFIX = "ep-billowing-glade";

const FINANCIAL_DEFINER = "clearcod_financial_definer";
const SETTLEMENT_DEFINER = "clearcod_settlement_definer";
const RECEIPT_DEFINER = "clearcod_receipt_definer";

const SYNTHETIC_ALLOC_GATEWAY_SIG =
  "public.app_allocate_synthetic_receipt_to_batch(text, uuid, uuid, uuid, bigint, text, text)";
const ALLOC_PROV_TRG_SIG =
  "public.enforce_receipt_allocation_provenance_immutability()";

function assertSafeDevDirectUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("DATABASE_URL_UNPOOLED must use postgresql:// or postgres://.");
  }
  if (parsed.hostname.startsWith(FORBIDDEN_PROD_PREFIX)) {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED targets the forbidden production endpoint.");
  }
  if (!parsed.hostname.startsWith(REQUIRED_DEV_PREFIX)) {
    throw new Error(
      `ABORT: DATABASE_URL_UNPOOLED does not target approved dev endpoint ${REQUIRED_DEV_PREFIX}.`,
    );
  }
  if (parsed.hostname.includes("-pooler.")) {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED must target the direct (unpooled) host.");
  }
  if (parsed.pathname !== "/clearcod") {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED must target database clearcod.");
  }
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed;
}

async function main(): Promise<void> {
  if (!existsSync(MIGRATION_ENV_FILE)) {
    throw new Error(`ABORT: ${MIGRATION_ENV_FILE} is missing.`);
  }
  process.loadEnvFile(MIGRATION_ENV_FILE);

  const rawDirect = (process.env.DATABASE_URL_UNPOOLED ?? "").trim();
  if (!rawDirect) {
    throw new Error("ABORT: DATABASE_URL_UNPOOLED is not set.");
  }

  const directUrl = assertSafeDevDirectUrl(rawDirect);
  const client = new Client({
    connectionString: directUrl.toString(),
    connectionTimeoutMillis: 15_000,
    query_timeout: 30_000,
  });

  try {
    await client.connect();

    const stream = (
      client as unknown as { connection?: { stream?: Partial<TLSSocket> } }
    ).connection?.stream;
    if (!stream?.encrypted || !stream?.authorized) {
      throw new Error("ABORT: TLS certificate/hostname verification failed.");
    }

    await client.query("BEGIN");
    try {
      // 1. Minimal additional column grants for clearcod_financial_definer (synthetic allocation gateway)
      // Keep organization_memberships strictly column-level SELECT only (zero table-level or write grants)
      await client.query(
        `REVOKE SELECT ON public.organization_memberships FROM ${FINANCIAL_DEFINER}`,
      );
      await client.query(
        `GRANT SELECT (organization_id, user_id, role, status)
           ON public.organization_memberships TO ${FINANCIAL_DEFINER}`,
      );
      await client.query(
        `GRANT SELECT (currency_code, provenance_class, eligible_for_real_allocation)
           ON public.receipts TO ${FINANCIAL_DEFINER}`,
      );
      await client.query(
        `GRANT SELECT (currency_code, provenance_class, eligible_for_real_settlement, expected_settlement_poisha, signed_variance_poisha)
           ON public.settlement_batches TO ${FINANCIAL_DEFINER}`,
      );
      await client.query(
        `GRANT SELECT (provenance_class), INSERT (provenance_class)
           ON public.receipt_allocations TO ${FINANCIAL_DEFINER}`,
      );

      // 2. Minimal cross-check SELECT columns for settlement & receipt provenance triggers
      await client.query(
        `GRANT SELECT (id, organization_id, provenance_class, eligible_for_real_allocation, currency_code)
           ON public.receipts TO ${SETTLEMENT_DEFINER}`,
      );
      await client.query(
        `GRANT SELECT (id, organization_id, provenance_class, eligible_for_real_settlement, currency_code)
           ON public.settlement_batches TO ${RECEIPT_DEFINER}`,
      );
      await client.query(
        `GRANT SELECT (currency_code, eligible_for_real_settlement)
           ON public.settlement_batches TO ${SETTLEMENT_DEFINER}`,
      );
      await client.query(
        `GRANT SELECT (currency_code, eligible_for_real_allocation)
           ON public.receipts TO ${RECEIPT_DEFINER}`,
      );

      // 3. Transfer ownership of new gateway & v2 trigger functions to their least-privilege definer roles
      await client.query(`GRANT CREATE ON SCHEMA public TO ${FINANCIAL_DEFINER}, ${SETTLEMENT_DEFINER}, ${RECEIPT_DEFINER}`);
      await client.query(`GRANT ${FINANCIAL_DEFINER}, ${SETTLEMENT_DEFINER}, ${RECEIPT_DEFINER} TO CURRENT_USER`);
      await client.query(`ALTER FUNCTION ${SYNTHETIC_ALLOC_GATEWAY_SIG} OWNER TO ${FINANCIAL_DEFINER}`);
      await client.query(`ALTER FUNCTION ${ALLOC_PROV_TRG_SIG} OWNER TO ${FINANCIAL_DEFINER}`);
      await client.query(`ALTER FUNCTION public.enforce_settlement_batch_provenance_immutability_v2() OWNER TO ${SETTLEMENT_DEFINER}`);
      await client.query(`ALTER FUNCTION public.enforce_synthetic_settlement_allocation_guard() OWNER TO ${SETTLEMENT_DEFINER}`);
      await client.query(`ALTER FUNCTION public.enforce_receipt_provenance_immutability_v2() OWNER TO ${RECEIPT_DEFINER}`);
      await client.query(`ALTER FUNCTION public.enforce_synthetic_receipt_allocation_guard() OWNER TO ${RECEIPT_DEFINER}`);

      await client.query(`SET LOCAL ROLE ${FINANCIAL_DEFINER}`);
      await client.query(`REVOKE ALL ON FUNCTION ${ALLOC_PROV_TRG_SIG} FROM PUBLIC, clearcod_auth, clearcod_app`);
      await client.query(`REVOKE ALL ON FUNCTION ${SYNTHETIC_ALLOC_GATEWAY_SIG} FROM PUBLIC, clearcod_auth`);
      await client.query(`GRANT EXECUTE ON FUNCTION ${SYNTHETIC_ALLOC_GATEWAY_SIG} TO clearcod_app`);
      await client.query("RESET ROLE");

      await client.query(`SET LOCAL ROLE ${SETTLEMENT_DEFINER}`);
      await client.query(`REVOKE ALL ON FUNCTION public.enforce_settlement_batch_provenance_immutability_v2() FROM PUBLIC, clearcod_auth, clearcod_app`);
      await client.query(`REVOKE ALL ON FUNCTION public.enforce_synthetic_settlement_allocation_guard() FROM PUBLIC, clearcod_auth, clearcod_app`);
      await client.query("RESET ROLE");

      await client.query(`SET LOCAL ROLE ${RECEIPT_DEFINER}`);
      await client.query(`REVOKE ALL ON FUNCTION public.enforce_receipt_provenance_immutability_v2() FROM PUBLIC, clearcod_auth, clearcod_app`);
      await client.query(`REVOKE ALL ON FUNCTION public.enforce_synthetic_receipt_allocation_guard() FROM PUBLIC, clearcod_auth, clearcod_app`);
      await client.query("RESET ROLE");

      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${FINANCIAL_DEFINER}, ${SETTLEMENT_DEFINER}, ${RECEIPT_DEFINER}`);
      await client.query(`REVOKE ${FINANCIAL_DEFINER}, ${SETTLEMENT_DEFINER}, ${RECEIPT_DEFINER} FROM CURRENT_USER`);

      // Re-assert clearcod_app remains SELECT-only on receipt_allocations
      await client.query(
        `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.receipt_allocations FROM clearcod_app`,
      );
      await client.query(`GRANT SELECT ON public.receipt_allocations TO clearcod_app`);

      await client.query("COMMIT");

      const fnPrivRes = await client.query(
        `SELECT p.proname,
                pg_get_userbyid(p.proowner) AS owner,
                p.prosecdef AS secdef,
                p.proconfig,
                has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
                has_function_privilege('clearcod_auth', p.oid, 'EXECUTE') AS auth_exec,
                has_function_privilege('clearcod_app', p.oid, 'EXECUTE') AS app_exec
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN (
              'app_allocate_synthetic_receipt_to_batch',
              'enforce_receipt_allocation_provenance_immutability',
              'enforce_settlement_batch_provenance_immutability_v2',
              'enforce_receipt_provenance_immutability_v2',
              'enforce_synthetic_settlement_allocation_guard',
              'enforce_synthetic_receipt_allocation_guard'
            )
          ORDER BY p.proname`,
      );

      console.log(
        JSON.stringify(
          {
            status: "SUCCESS",
            endpointHost: directUrl.hostname,
            functions: fnPrivRes.rows,
          },
          null,
          2,
        ),
      );
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

await main();
