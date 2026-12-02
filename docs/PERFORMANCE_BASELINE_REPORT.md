# ClearCOD Performance Baseline Report (Step 12C.1)

- **Date:** 2026-12-02
- **Benchmark Script:** `npm.cmd run perf:benchmark` (`scripts/perf-benchmark-dev.ts`)
- **Mode & Scope:** Local development lab benchmark ONLY (`http://127.0.0.1:3001`, isolated Neon PostgreSQL 18.7 dev branch in Singapore + Upstash Redis `clearcod-dev-redis` in Singapore).
- **Important Disclaimer:** These are **controlled local development lab measurements**, NOT proven production capacity. Production latency and throughput depend on deployment region, Serverless/Container concurrency, connection pooling tier, and real-world traffic shape.

---

## 1. Hardware & Environment

- **CPU:** AMD Ryzen 5 5600G (12 logical cores)
- **Memory:** 15.4 GB RAM (benchmark process RSS: 91.7–92.2 MB, heap delta: +6.38 MB)
- **Runtime:** Node.js `v26.13.1`, Next.js `16.4.6` (Turbopack), Windows x64
- **Remote Dependencies:** Neon PostgreSQL 18.7 (`ap-southeast-1.aws.neon.tech`, TLSv1.3) + Upstash Redis (`clearcod-dev-redis`, Singapore)
- **Limits:** Bounded concurrency (`2–3`), small sample sizes (`10–15` requests/endpoint) to respect Free/Dev tier quotas without destructive stress testing.

---

## 2. Controlled HTTP Endpoint Measurements (Before vs After Confirmed Optimization)

### Confirmed Bottleneck Optimized: Serialized Readiness Dependency Probes
`/api/health/ready` initially executed the Neon `SELECT 1` probe and the Upstash `PING` probe **sequentially**, doubling remote TLS round-trip latency. Refactoring `evaluateSystemReadiness` (`src/server/observability/health.ts`) to execute both bounded probes concurrently via `Promise.all` yielded a verified improvement under identical benchmark conditions:

| Endpoint | Samples / Conc. | Before Median / P95 / Throughput | After Median / P95 / Throughput | Change | Error Rate |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `GET /api/health/ready` | 10 / 2 | 165.49 ms / 715.57 ms / 7.29 req/s | **116.36 ms / 418.47 ms / 11.34 req/s** | **-29.7% median, -41.5% P95, +55.6% throughput** | 0% |
| `GET /api/health/live` | 15 / 3 | 28.42 ms / 132.43 ms / 60.93 req/s | 27.79 ms / 66.33 ms / 84.30 req/s | Baseline (0 external deps) | 0% |
| `GET /` (SSR) | 12 / 3 | 122.93 ms / 137.56 ms / 24.05 req/s | 132.29 ms / 138.21 ms / 22.82 req/s | Baseline (dev Turbopack) | 0% |
| `GET /login` (SSR) | 12 / 3 | 96.54 ms / 105.48 ms / 30.37 req/s | 87.38 ms / 106.61 ms / 32.72 req/s | Baseline (dev Turbopack) | 0% |
| `GET /api/orders` (401 guard) | 15 / 3 | 32.96 ms / 36.29 ms / 89.57 req/s | 31.73 ms / 33.77 ms / 96.13 req/s | Baseline (fast fail-closed) | 0% |
| `GET /api/reports/overview` (401 guard) | 15 / 3 | 40.56 ms / 51.02 ms / 72.35 req/s | 31.58 ms / 57.21 ms / 83.42 req/s | Baseline (fast fail-closed) | 0% |

### Authenticated Financial & Dashboard API Benchmark (`npm.cmd run perf:benchmark:auth` — Real HTTP `200 OK`)
Measured using an ephemeral synthetic verified user + workspace (`concurrency = 2`, `samples = 8` per endpoint, full cleanup afterward, **0 non-200 responses**). Each call includes live Better Auth DB session check + RBAC check + live Upstash Redis rate-limit check + RLS-enforced PostgreSQL query from local Windows to Singapore (`ap-southeast-1`):

| Authenticated Endpoint (`200 OK`) | Samples / Conc. | Median | P95 / P99 | Throughput | Non-200 Count |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `GET /api/dashboard/summary` | 8 / 2 | 982.34 ms | 1683.14 ms | 1.71 req/s | 0 |
| `GET /api/orders?page=1&pageSize=25` | 8 / 2 | 768.07 ms | 801.55 ms | 2.57 req/s | 0 |
| `GET /api/shipments?page=1&pageSize=25` | 8 / 2 | 767.68 ms | 785.97 ms | 2.58 req/s | 0 |
| `GET /api/settlements?page=1&pageSize=25` | 8 / 2 | 709.64 ms | 730.18 ms | 2.81 req/s | 0 |
| `GET /api/receipts?page=1&pageSize=25` | 8 / 2 | 727.27 ms | 748.03 ms | 2.74 req/s | 0 |
| `GET /api/reports/overview` | 8 / 2 | 985.99 ms | 1012.44 ms | 2.02 req/s | 0 |
| `GET /api/reports/settlements` | 8 / 2 | 718.19 ms | 776.05 ms | 2.69 req/s | 0 |
| `GET /api/reports/outstanding` | 8 / 2 | 714.16 ms | 740.39 ms | 2.75 req/s | 0 |

*Note:* The ~700–985 ms local median is dominated by cross-region TLS round-trips from a local workstation to Neon & Upstash in Singapore (whereas warm SQL execution inside PostgreSQL is `0.03–0.05 ms`). Co-locating production app compute in `ap-southeast-1` eliminates cross-region RTT.

---

## 3. PostgreSQL Query Plan & Index Baseline (Isolated Dev Branch)

- **Total Public Indexes:** `103` indexes across 18 public tables (all composite tenant-scoped indexes verified intact; **0 missing indexes**, so **no unnecessary migration** was created).
- **`EXPLAIN (ANALYZE, FORMAT JSON)` Warm Execution Times (`LIMIT 25`, tenant-scoped):**

| Query | Root Plan Node | Warm Planning Time | Warm Execution Time |
| :--- | :--- | :---: | :---: |
| `orders_list_by_org` | `Limit` | 0.56 ms | **0.05 ms** |
| `shipments_list_by_org` | `Limit` | 0.33 ms | **0.04 ms** |
| `settlements_list_by_org` | `Limit` | 0.39 ms | **0.05 ms** |
| `receipts_list_by_org` | `Limit` | 0.34 ms | **0.05 ms** |
| `reconciliation_runs_by_org` | `Limit` | 0.33 ms | **0.03 ms** |
| `discrepancies_by_org` | `Limit` | 0.36 ms | **0.05 ms** |

---

## 4. Limitations
- Dev server measurements reflect Next.js Turbopack dev overhead; production `next start` serves prebuilt static/PPR artifacts faster, but real-world production latency will also depend on user geography and multi-tenant data volume growth.
- Synthetic dataset sizes (~100–4,000 rows per table) do not represent multi-year merchant ledger volumes; re-benchmarking against 100k+ synthetic rows is recommended before high-volume onboarding.
