import { existsSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { Client } from "pg";

/**
 * Controlled Development-Only Performance Benchmark for ClearCOD (Step 12C.1).
 *
 * Safety Rules:
 * - Strictly refuses NODE_ENV=production or non-loopback HTTP targets.
 * - Uses bounded concurrency (3) and small sample counts (15) to respect
 *   Upstash Redis and Neon Free/Dev quotas without destructive load.
 * - Never sends email or mutates financial data.
 */

if ((process.env.NODE_ENV ?? "").trim().toLowerCase() === "production") {
  console.error("Refusing to run dev benchmark when NODE_ENV=production.");
  process.exit(1);
}

const BASE_URL = process.env.CLEARCOD_TEST_BASE_URL ?? "http://127.0.0.1:3001";
const parsedBase = new URL(BASE_URL);
if (
  parsedBase.hostname !== "127.0.0.1" &&
  parsedBase.hostname !== "localhost"
) {
  console.error("Benchmark target MUST be a local loopback URL.");
  process.exit(1);
}

if (existsSync(".env.migration.local")) {
  process.loadEnvFile(".env.migration.local");
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

async function benchmarkHttpEndpoint(
  name: string,
  path: string,
  samples: number,
  concurrency: number,
) {
  const latencies: number[] = [];
  let errors = 0;
  let completed = 0;

  const startedAt = performance.now();

  async function worker() {
    while (completed < samples) {
      const idx = completed++;
      if (idx >= samples) break;
      const t0 = performance.now();
      try {
        const res = await fetch(`${BASE_URL}${path}`, { redirect: "manual" });
        await res.text();
        const dt = performance.now() - t0;
        latencies.push(dt);
        if (res.status >= 500) errors++;
      } catch {
        errors++;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const totalSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
  latencies.sort((a, b) => a - b);

  return {
    name,
    path,
    samples,
    concurrency,
    throughputReqPerSec: Math.round((samples / totalSec) * 100) / 100,
    medianMs: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    errorRatePct: Math.round((errors / samples) * 10000) / 100,
  };
}

async function benchmarkDbQueries() {
  const dbUrl = (process.env.DATABASE_URL_UNPOOLED ?? "").trim();
  if (!dbUrl || /ep-billowing-glade/i.test(dbUrl)) {
    return [];
  }

  const client = new Client({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: true },
  });
  await client.connect();
  try {
    const sampleOrgRes = await client.query<{ id: string }>(
      "SELECT id FROM public.organizations ORDER BY created_at DESC LIMIT 1",
    );
    const orgId =
      sampleOrgRes.rows[0]?.id ?? "00000000-0000-4000-8000-000000000000";

    const queries = [
      {
        name: "orders_list_by_org",
        sql: "EXPLAIN (ANALYZE, FORMAT JSON) SELECT id, expected_cod_poisha, created_at FROM public.orders WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 25",
      },
      {
        name: "shipments_list_by_org",
        sql: "EXPLAIN (ANALYZE, FORMAT JSON) SELECT id, created_at FROM public.shipments WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 25",
      },
      {
        name: "settlements_list_by_org",
        sql: "EXPLAIN (ANALYZE, FORMAT JSON) SELECT id, created_at FROM public.settlement_batches WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 25",
      },
      {
        name: "receipts_list_by_org",
        sql: "EXPLAIN (ANALYZE, FORMAT JSON) SELECT id, amount_poisha, created_at FROM public.receipts WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 25",
      },
      {
        name: "reconciliation_runs_by_org",
        sql: "EXPLAIN (ANALYZE, FORMAT JSON) SELECT id, created_at FROM public.reconciliation_runs WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 25",
      },
      {
        name: "discrepancies_by_org",
        sql: "EXPLAIN (ANALYZE, FORMAT JSON) SELECT id, created_at FROM public.discrepancy_cases WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 25",
      },
    ];

    const results = [];
    for (const q of queries) {
      const res = await client.query<{ "QUERY PLAN": Array<{ "Execution Time": number; "Planning Time": number; Plan: { "Node Type": string } }> }>(
        q.sql,
        [orgId],
      );
      const plan = res.rows[0]?.["QUERY PLAN"]?.[0];
      results.push({
        name: q.name,
        planningMs: Math.round((plan?.["Planning Time"] ?? 0) * 100) / 100,
        executionMs: Math.round((plan?.["Execution Time"] ?? 0) * 100) / 100,
        rootNode: plan?.Plan?.["Node Type"] ?? "unknown",
      });
    }
    return results;
  } finally {
    await client.end();
  }
}

async function main() {
  const memBefore = process.memoryUsage();
  const httpResults = [
    await benchmarkHttpEndpoint("health_live", "/api/health/live", 15, 3),
    await benchmarkHttpEndpoint("health_ready", "/api/health/ready", 10, 2),
    await benchmarkHttpEndpoint("home_ssr", "/", 12, 3),
    await benchmarkHttpEndpoint("login_ssr", "/login", 12, 3),
    await benchmarkHttpEndpoint("orders_unauth_guard", "/api/orders", 15, 3),
    await benchmarkHttpEndpoint("reports_unauth_guard", "/api/reports/overview", 15, 3),
  ];
  const dbPlans = await benchmarkDbQueries();
  const memAfter = process.memoryUsage();

  console.log(
    JSON.stringify(
      {
        environment: {
          mode: "local_development_only",
          nodeVersion: process.version,
          platform: `${os.platform()} ${os.arch()}`,
          cpuModel: os.cpus()[0]?.model ?? "unknown",
          cpuCount: os.cpus().length,
          totalMemGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
          benchmarkRssMb: Math.round((memAfter.rss / 1024 ** 2) * 10) / 10,
          benchmarkHeapDeltaMb:
            Math.round(((memAfter.heapUsed - memBefore.heapUsed) / 1024 ** 2) * 100) / 100,
        },
        httpResults,
        dbPlans,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error("Benchmark failed:", err instanceof Error ? err.message : "Unknown error");
  process.exit(1);
});
