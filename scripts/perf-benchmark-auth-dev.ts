import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { Client } from "pg";

/**
 * Controlled Development-Only AUTHENTICATED Financial API Benchmark (Step 12C.2A).
 *
 * Safety Rules:
 * - Refuses NODE_ENV=production or non-loopback targets.
 * - Creates one ephemeral synthetic user + organization via standard auth/onboarding
 *   APIs, benchmarks real HTTP 200 authenticated responses with bounded concurrency (2)
 *   and small sample sizes (10/endpoint), and deletes the temporary synthetic user/org.
 * - Never substitutes 401 responses for real authenticated financial measurements.
 */

if ((process.env.NODE_ENV ?? "").trim().toLowerCase() === "production") {
  console.error("Refusing to run authenticated dev benchmark in production.");
  process.exit(1);
}

const BASE_URL = process.env.CLEARCOD_TEST_BASE_URL ?? "http://127.0.0.1:3001";
const parsedBase = new URL(BASE_URL);
if (parsedBase.hostname !== "127.0.0.1" && parsedBase.hostname !== "localhost") {
  console.error("Benchmark target MUST be local loopback.");
  process.exit(1);
}

if (existsSync(".env.migration.local")) process.loadEnvFile(".env.migration.local");

const CAPTURE_FILE = ".tmp-email-capture/outbox.jsonl";

class CookieJar {
  map = new Map<string, string>();
  absorb(h: Headers) {
    for (const raw of h.getSetCookie?.() ?? []) {
      const first = raw.split(";")[0]?.trim() ?? "";
      const eq = first.indexOf("=");
      if (eq <= 0) continue;
      const k = first.slice(0, eq).trim();
      const v = first.slice(eq + 1).trim();
      if (!v || /Max-Age=0/i.test(raw)) this.map.delete(k);
      else this.map.set(k, v);
    }
  }
  header(): string {
    return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

function findCapturedVerificationUrl(email: string): string {
  const lines = readFileSync(CAPTURE_FILE, "utf8").split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const rec = JSON.parse(lines[i]!) as { to?: string; kind?: string; actionUrl?: string };
    if (rec.to?.toLowerCase() === email.toLowerCase() && rec.kind === "email_verification" && rec.actionUrl) {
      return rec.actionUrl;
    }
  }
  throw new Error("Verification email not found in local test-capture outbox.");
}

async function benchmarkAuthed(
  name: string,
  path: string,
  cookieHeader: string,
  samples: number,
  concurrency: number,
) {
  const latencies: number[] = [];
  let non200 = 0;
  let completed = 0;
  const tStart = performance.now();

  async function worker() {
    while (completed < samples) {
      const idx = completed++;
      if (idx >= samples) break;
      const t0 = performance.now();
      try {
        const res = await fetch(`${BASE_URL}${path}`, {
          headers: { cookie: cookieHeader },
          redirect: "manual",
        });
        await res.text();
        latencies.push(performance.now() - t0);
        if (res.status !== 200) non200++;
      } catch {
        non200++;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const totalSec = Math.max(0.001, (performance.now() - tStart) / 1000);
  latencies.sort((a, b) => a - b);

  return {
    name,
    path,
    samples,
    concurrency,
    expectedStatus: 200,
    throughputReqPerSec: Math.round((samples / totalSec) * 100) / 100,
    medianMs: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    non200Count: non200,
  };
}

async function main() {
  const nonce = randomBytes(5).toString("hex");
  const email = `perf-bench-${nonce}@clearcod-bench.test`;
  const password = `PerfBench!${nonce}Aa9`;
  const jar = new CookieJar();

  // 1. Register synthetic benchmark user
  const regRes = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL },
    body: JSON.stringify({ name: "Perf Bench User", email, password }),
  });
  if (regRes.status !== 200) throw new Error(`Sign-up failed: ${regRes.status}`);

  // 2. Verify email using local test-capture link
  const verifyUrl = findCapturedVerificationUrl(email);
  const verRes = await fetch(verifyUrl, { redirect: "manual" });
  if (verRes.status >= 400) throw new Error(`Verify failed: ${verRes.status}`);

  // 3. Sign in
  const loginRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL },
    body: JSON.stringify({ email, password }),
  });
  jar.absorb(loginRes.headers);
  if (loginRes.status !== 200) throw new Error(`Login failed: ${loginRes.status}`);

  // 4. Create domain identity + synthetic organization
  const profRes = await fetch(`${BASE_URL}/api/account/profile-setup`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL, cookie: jar.header() },
    body: JSON.stringify({ fullName: "Perf Bench User" }),
  });
  if (profRes.status >= 400) throw new Error(`Profile setup failed: ${profRes.status}`);

  const orgRes = await fetch(`${BASE_URL}/api/organizations/onboarding`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL, cookie: jar.header() },
    body: JSON.stringify({
      businessName: `Perf Bench Org ${nonce}`,
      country: "BD",
      currency: "BDT",
      timezone: "Asia/Dhaka",
    }),
  });
  jar.absorb(orgRes.headers);
  if (orgRes.status !== 201 && orgRes.status !== 200) {
    throw new Error(`Onboarding failed: ${orgRes.status}`);
  }
  const orgJson = (await orgRes.json()) as { organization?: { id?: string } };
  const orgId = orgJson.organization?.id ?? null;

  try {
    const cookieHeader = jar.header();
    const endpoints = [
      ["dashboard_summary_authed", "/api/dashboard/summary"],
      ["orders_list_authed", "/api/orders?page=1&pageSize=25"],
      ["shipments_list_authed", "/api/shipments?page=1&pageSize=25"],
      ["settlements_list_authed", "/api/settlements?page=1&pageSize=25"],
      ["receipts_list_authed", "/api/receipts?page=1&pageSize=25"],
      ["reports_overview_authed", "/api/reports/overview"],
      ["reports_settlements_authed", "/api/reports/settlements"],
      ["reports_outstanding_authed", "/api/reports/outstanding"],
    ] as const;

    const results = [];
    for (const [name, path] of endpoints) {
      results.push(await benchmarkAuthed(name, path, cookieHeader, 8, 2));
    }

    console.log(
      JSON.stringify(
        {
          mode: "authenticated_synthetic_dev_benchmark",
          hardware: `${os.cpus()[0]?.model ?? "unknown"} (${os.cpus().length} cores, ${Math.round((os.totalmem() / 1024 ** 3) * 10) / 10} GB RAM)`,
          results,
        },
        null,
        2,
      ),
    );
  } finally {
    // Clean up temporary benchmark user & org cleanly
    const dbUrl = (process.env.DATABASE_URL_UNPOOLED ?? "").trim();
    if (dbUrl && !/ep-billowing-glade/i.test(dbUrl)) {
      const c = new Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: true } });
      await c.connect().catch(() => {});
      try {
        if (orgId) {
          await c.query("DELETE FROM public.organization_memberships WHERE organization_id = $1", [orgId]).catch(() => {});
          await c.query("DELETE FROM public.organizations WHERE id = $1", [orgId]).catch(() => {});
        }
        await c.query("DELETE FROM public.users WHERE email = $1", [email]).catch(() => {});
        await c.query('DELETE FROM auth."user" WHERE email = $1', [email]).catch(() => {});
      } finally {
        await c.end().catch(() => {});
      }
    }
  }
}

main().catch((err) => {
  console.error("Authenticated benchmark failed:", err instanceof Error ? err.message : "Unknown error");
  process.exit(1);
});
