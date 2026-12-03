import { existsSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { Client } from "pg";

/**
 * ClearCOD Disaster Recovery Verification Script (Step 12C.2A).
 *
 * Strictly validates an isolated Neon PITR recovery branch (e.g. `clearcod-dr-recovery`)
 * without ever connecting to production (`ep-billowing-glade`) or mutating the
 * primary development branch (`ep-young-thunder-bi5ywtn5`).
 *
 * Usage:
 *   DR_RECOVERY_DATABASE_URL="postgresql://clearcod_owner:...@<recovery-host>/clearcod?sslmode=verify-full" \
 *   DR_EXPECTED_PRE_MARKER="dr-pre-..." \
 *   DR_FORBIDDEN_POST_MARKER="dr-post-..." \
 *   npm.cmd run dr:verify
 */

const FORBIDDEN_HOST_PREFIXES = [
  "ep-billowing-glade", // Production endpoint — NEVER touch
  "ep-young-thunder-bi5ywtn5", // Primary dev-migration-test — NEVER treat as recovery target
] as const;

export function assertApprovedRecoveryConnectionString(rawUrl: string | undefined): string {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) {
    throw new Error(
      "DR_RECOVERY_DATABASE_URL is not configured. Provide the isolated recovery branch connection string.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("DR_RECOVERY_DATABASE_URL is not a valid PostgreSQL URL.");
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("DR_RECOVERY_DATABASE_URL must use postgresql:// or postgres://.");
  }

  for (const forbidden of FORBIDDEN_HOST_PREFIXES) {
    if (parsed.hostname.toLowerCase().startsWith(forbidden)) {
      throw new Error(
        `Refusing to run recovery verification against protected endpoint prefix "${forbidden}". Use an isolated recovery branch only.`,
      );
    }
  }

  const sslMode = (parsed.searchParams.get("sslmode") ?? "").toLowerCase();
  if (sslMode && sslMode !== "verify-full" && sslMode !== "require") {
    throw new Error(
      `Insecure sslmode="${sslMode}" is forbidden for DR_RECOVERY_DATABASE_URL.`,
    );
  }

  parsed.searchParams.set("sslmode", "verify-full");
  return parsed.toString();
}

async function main() {
  const startedAt = performance.now();
  if (existsSync(".env.dr.local")) {
    process.loadEnvFile(".env.dr.local");
  }
  const recoveryUrl = assertApprovedRecoveryConnectionString(
    process.env.DR_RECOVERY_DATABASE_URL,
  );
  const sourceUrlRaw = (process.env.DR_SOURCE_DATABASE_URL ?? "").trim();
  if (sourceUrlRaw) {
    const srcHost = new URL(sourceUrlRaw).hostname.toLowerCase();
    const recHost = new URL(recoveryUrl).hostname.toLowerCase();
    if (srcHost === recHost) {
      throw new Error(
        "DR_RECOVERY_DATABASE_URL matches DR_SOURCE_DATABASE_URL host. Recovery verification MUST target the separate clearcod-dr-recovery branch.",
      );
    }
  }

  // Optional read-only baseline hash comparison against dev-migration-test if available
  let baselineMigrationHashes: string[] | null = null;
  if (existsSync(".env.migration.local")) {
    process.loadEnvFile(".env.migration.local");
    const devUrl = (process.env.DATABASE_URL_UNPOOLED ?? "").trim();
    if (devUrl && !/ep-billowing-glade/i.test(devUrl)) {
      const devClient = new Client({
        connectionString: devUrl,
        ssl: { rejectUnauthorized: true },
      });
      await devClient.connect();
      try {
        const res = await devClient.query<{ hash: string }>(
          "SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id",
        );
        baselineMigrationHashes = res.rows.map((r) => r.hash);
      } finally {
        await devClient.end();
      }
    }
  }

  const client = new Client({
    connectionString: recoveryUrl,
    ssl: { rejectUnauthorized: true },
  });
  await client.connect();

  const checks: Array<{ readonly name: string; readonly pass: boolean; readonly detail: string }> = [];
  const record = (name: string, pass: boolean, detail: string) => {
    checks.push({ name, pass, detail });
  };

  try {
    // 1. Application (18 public) & Auth (5 auth) table integrity
    const tablesRes = await client.query<{ nspname: string; cnt: number }>(`
      SELECT n.nspname, count(*)::int AS cnt
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname IN ('public', 'auth')
      GROUP BY n.nspname
    `);
    const pubCount = tablesRes.rows.find((r) => r.nspname === "public")?.cnt ?? 0;
    const authCount = tablesRes.rows.find((r) => r.nspname === "auth")?.cnt ?? 0;
    record("schema_tables", pubCount === 18 && authCount === 5, `public=${pubCount}, auth=${authCount}`);

    // 2. All 28 migrations and exact hashes
    const migRes = await client.query<{ id: number; hash: string }>(
      "SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id",
    );
    const migHashes = migRes.rows.map((r) => r.hash);
    const hashMatch =
      migHashes.length === 28 &&
      (!baselineMigrationHashes ||
        JSON.stringify(migHashes) === JSON.stringify(baselineMigrationHashes));
    record("migrations_and_hashes", hashMatch, `count=${migHashes.length}, hashesMatchBaseline=${hashMatch}`);

    // 3. Tenant isolation & FORCE RLS (17 tenant tables; public.users global)
    const rlsRes = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname
    `);
    const nonRls = rlsRes.rows
      .filter((r) => !r.relrowsecurity || !r.relforcerowsecurity)
      .map((r) => r.relname);
    record("force_rls", nonRls.length === 1 && nonRls[0] === "users", `nonForceRls=${nonRls.join(",")}`);

    // 4. Composite FKs & zero CASCADE DELETE FKs
    const fkRes = await client.query<{ composite_fks: number; cascade_fks: number }>(`
      SELECT
        count(*) FILTER (WHERE array_length(conkey, 1) >= 2)::int AS composite_fks,
        count(*) FILTER (WHERE confdeltype = 'c')::int AS cascade_fks
      FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace
    `);
    const fkRow = fkRes.rows[0] ?? { composite_fks: 0, cascade_fks: 0 };
    record(
      "foreign_keys",
      fkRow.composite_fks >= 54 && fkRow.cascade_fks === 0,
      `composite=${fkRow.composite_fks}, cascadeDelete=${fkRow.cascade_fks}`,
    );

    // 5. Database roles (13 permanent, 0 temporary) & clearcod_app least privilege
    const rolesRes = await client.query<{ rolname: string }>(
      "SELECT rolname FROM pg_roles WHERE rolname LIKE 'clearcod%' ORDER BY rolname",
    );
    const tempRoles = rolesRes.rows.filter((r) => /tmp|temp|test/i.test(r.rolname));
    const appDmlRes = await client.query<{ cnt: number }>(`
      SELECT count(*)::int AS cnt
      FROM information_schema.role_table_grants
      WHERE grantee = 'clearcod_app'
        AND table_schema = 'public'
        AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
        AND table_name IN ('orders','shipments','settlement_batches','settlement_items','receipts','receipt_allocations','audit_logs','reconciliation_runs')
    `);
    const appDmlCount = appDmlRes.rows[0]?.cnt ?? -1;
    record(
      "roles_and_least_privilege",
      rolesRes.rows.length === 13 && tempRoles.length === 0 && appDmlCount === 0,
      `roles=${rolesRes.rows.length}, temp=${tempRoles.length}, clearcodAppFinancialDml=${appDmlCount}`,
    );

    // 6. SECURITY DEFINER functions (52+, dedicated NOLOGIN NOSUPERUSER NOBYPASSRLS, pinned search_path, PUBLIC/auth revoked)
    const secdefRes = await client.query<{ total: number; violations: number }>(`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (
          WHERE r.rolcanlogin = true
             OR r.rolsuper = true
             OR r.rolbypassrls = true
             OR NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) c WHERE c LIKE 'search_path=%')
             OR has_function_privilege('public', p.oid, 'EXECUTE')
             OR has_function_privilege('clearcod_auth', p.oid, 'EXECUTE')
        )::int AS violations
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_roles r ON r.oid = p.proowner
      WHERE n.nspname = 'public' AND p.prosecdef = true
    `);
    const sd = secdefRes.rows[0] ?? { total: 0, violations: 1 };
    record("security_definer_functions", sd.total >= 52 && sd.violations === 0, `total=${sd.total}, violations=${sd.violations}`);

    // 7. Financial integrity triggers
    const trgRes = await client.query<{ cnt: number }>(`
      SELECT count(DISTINCT trigger_name)::int AS cnt
      FROM information_schema.triggers
      WHERE trigger_schema = 'public'
    `);
    const trgCount = trgRes.rows[0]?.cnt ?? 0;
    record("financial_integrity_triggers", trgCount >= 38, `triggers=${trgCount}`);

    // 8. Settlement & receipt provenance isolation
    const provRes = await client.query<{ real_batches: number; real_receipts: number; real_runs: number }>(`
      SELECT
        (SELECT count(*)::int FROM public.settlement_batches WHERE eligible_for_real_settlement = true) AS real_batches,
        (SELECT count(*)::int FROM public.receipts WHERE eligible_for_real_allocation = true) AS real_receipts,
        (SELECT count(*)::int FROM public.reconciliation_runs WHERE eligible_for_real_settlement = true) AS real_runs
    `);
    const pr = provRes.rows[0]!;
    record(
      "provenance_isolation",
      pr.real_batches === 0 && pr.real_receipts === 0 && pr.real_runs === 0,
      `realBatches=${pr.real_batches}, realReceipts=${pr.real_receipts}, realRuns=${pr.real_runs}`,
    );

    // 9. Allocation balances (0 over-allocated receipts or batches) & signed variance invariant
    const balRes = await client.query<{
      over_receipts: number;
      over_batches: number;
      bad_variance: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM public.receipts r
          WHERE COALESCE((SELECT SUM(a.allocated_poisha) FROM public.receipt_allocations a WHERE a.receipt_id = r.id AND a.status = 'ACTIVE'), 0) > r.amount_poisha
        ) AS over_receipts,
        (SELECT count(*)::int FROM public.settlement_batches b
          WHERE b.courier_reported_settlement_poisha > 0
            AND COALESCE((SELECT SUM(a.allocated_poisha) FROM public.receipt_allocations a WHERE a.settlement_batch_id = b.id AND a.status = 'ACTIVE'), 0) > b.courier_reported_settlement_poisha
        ) AS over_batches,
        (SELECT count(*)::int FROM public.settlement_batches b
          WHERE b.signed_variance_poisha <> (b.expected_settlement_poisha - b.courier_reported_settlement_poisha)
        ) AS bad_variance
    `);
    const bal = balRes.rows[0]!;
    record(
      "allocation_balances_and_variance",
      bal.over_receipts === 0 && bal.over_batches === 0 && bal.bad_variance === 0,
      `overAllocatedReceipts=${bal.over_receipts}, overAllocatedBatches=${bal.over_batches}, badVariance=${bal.bad_variance}`,
    );

    // 10. Audit history & idempotency constraints
    const auditRes = await client.query<{ audit_rows: number; idem_indexes: number }>(`
      SELECT
        (SELECT count(*)::int FROM public.audit_logs) AS audit_rows,
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '%idempotency_key%') AS idem_indexes
    `);
    const aud = auditRes.rows[0]!;
    record("audit_and_idempotency", aud.audit_rows >= 0 && aud.idem_indexes >= 4, `auditRows=${aud.audit_rows}, idempotencyIndexes=${aud.idem_indexes}`);

    // 11. Auth identity mapping integrity (zero orphaned auth_user_id mappings)
    const idMapRes = await client.query<{ mapped: number; orphans: number }>(`
      SELECT
        count(*) FILTER (WHERE u.auth_user_id IS NOT NULL)::int AS mapped,
        count(*) FILTER (
          WHERE u.auth_user_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM auth."user" au WHERE au.id = u.auth_user_id)
        )::int AS orphans
      FROM public.users u
    `);
    const idm = idMapRes.rows[0]!;
    record("auth_identity_mapping", idm.orphans === 0, `mapped=${idm.mapped}, orphans=${idm.orphans}`);

    // 12. PITR marker checks (defaults to latest Step 12C.2B drill markers; overridable via env)
    const preMarker =
      (process.env.DR_EXPECTED_PRE_MARKER ?? "").trim() ||
      "dr-pitr-pre-9f74cfed";
    if (preMarker) {
      const preRes = await client.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.audit_logs WHERE request_id = $1",
        [preMarker],
      );
      const cnt = preRes.rows[0]?.cnt ?? 0;
      record("pitr_pre_recovery_marker", cnt === 1, `marker=${preMarker}, count=${cnt}`);
    }

    const postMarker =
      (process.env.DR_FORBIDDEN_POST_MARKER ?? "").trim() ||
      "dr-pitr-post-9f74cfed";
    if (postMarker) {
      const postRes = await client.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.audit_logs WHERE request_id = $1",
        [postMarker],
      );
      const cnt = postRes.rows[0]?.cnt ?? 0;
      record("pitr_post_recovery_marker_excluded", cnt === 0, `marker=${postMarker}, count=${cnt}`);
    }
  } finally {
    await client.end();
  }

  const allPassed = checks.every((c) => c.pass);
  const elapsedMs = Math.round(performance.now() - startedAt);
  console.log(
    JSON.stringify(
      {
        allChecksPassed: allPassed,
        verificationDurationMs: elapsedMs,
        checks,
      },
      null,
      2,
    ),
  );
  if (!allPassed) process.exit(1);
}

// Execute only when run directly as a CLI script
const isDirectRun = process.argv[1]?.endsWith("dr-verify-recovery.ts");
if (isDirectRun) {
  main().catch((err) => {
    console.error("DR verification failed:", err instanceof Error ? err.message : "Unknown error");
    process.exit(1);
  });
}
