# ClearCOD Isolated PITR Restore Drill Report (Step 12C.2B)

- **Drill Date:** 2026-12-03
- **Drill Result:** **PASS (13 / 13 checks passed — 11 database recovery integrity checks + 2 PITR marker checks)**
- **Production & Primary Dev Impact:** **ZERO** — `ep-billowing-glade` (production) and `ep-young-thunder-bi5ywtn5` (`dev-migration-test`) remained completely untouched and hard-blocked throughout the drill.

---

## 1. Verified Isolated Branch Topology

| Branch | Sanitized Endpoint Host | Connection Mode | TLS | Status |
| :--- | :--- | :--- | :--- | :--- |
| `dev-migration-test` (untouched dev baseline) | `ep-young-thunder-bi5ywtn5.c-5.ap-southeast-1.aws.neon.tech` | Direct Unpooled | TLSv1.3 `verify-full` | Unchanged (`0` drill markers) |
| `clearcod-dr-source` (isolated drill source) | `ep-sparkling-bird-bips2tdl.c-5.ap-southeast-1.aws.neon.tech` | Direct Unpooled | TLSv1.3 `verify-full` | Preserved (`PRE = 1`, `POST = 1`) |
| `clearcod-dr-recovery-v2` (isolated PITR recovery target) | `ep-broad-cherry-bi978xej.c-5.ap-southeast-1.aws.neon.tech` | Direct Unpooled | TLSv1.3 `verify-full` | **Verified PASS (`PRE = 1`, `POST = 0`)** |

---

## 2. Observed Point-in-Time Recovery Window & Markers

| Event | Marker ID (`audit_logs.request_id`) | UTC Timestamp | Asia/Dhaka (+06:00) | WAL LSN | Observed on `clearcod-dr-recovery-v2` |
| :--- | :--- | :--- | :--- | :--- | :---: |
| **PRE-RECOVERY Marker** | `dr-pitr-pre-9f74cfed` | `2026-12-03T06:34:22.750Z` | `2026-12-03 12:34:22 +06:00` | `0/5A06F10` | **1 (PRESENT — PASS)** |
| **Selected Recovery Point** | — | **`2026-12-03T06:36:00Z`** | **`2026-12-03 12:36:00 +06:00`** | `0/5A0A000` | Target recovery point |
| **POST-RECOVERY Marker** | `dr-pitr-post-9f74cfed` | `2026-12-03T06:37:38.342Z` | `2026-12-03 12:37:38 +06:00` | `0/5A0B860` | **0 (EXCLUDED — PASS)** |

- **Observed Separation:** `195.6 seconds` (`3m 15.6s`) between PRE and POST (`+97.3s` after PRE, `-98.3s` before POST).
- **Observed Automated Verification Duration (`npm.cmd run dr:verify`):** `1,659 ms` (`1.66 seconds`).
- **RTO / RPO Honesty Note:** Branch creation was performed manually via Neon Console; therefore, an end-to-end automated production RTO/RPO SLA is **NOT invented here**. What is proven is sub-minute historical data point accuracy on Neon PITR (PRE included, POST excluded) and `1.66s` automated 13-point recovery validation.

---

## 3. Full `npm.cmd run dr:verify` Results (`allChecksPassed: true`)

| # | Check Name | Status | Observed Result |
| :---: | :--- | :---: | :--- |
| 1 | `schema_tables` | **PASS** | `public=18, auth=5` |
| 2 | `migrations_and_hashes` | **PASS** | `count=28, hashesMatchBaseline=true` |
| 3 | `force_rls` | **PASS** | `nonForceRls=users` (17/17 tenant tables enforced) |
| 4 | `foreign_keys` | **PASS** | `composite=54, cascadeDelete=0` |
| 5 | `roles_and_least_privilege` | **PASS** | `roles=13, temp=0, clearcodAppFinancialDml=0` |
| 6 | `security_definer_functions` | **PASS** | `total=52, violations=0` |
| 7 | `financial_integrity_triggers` | **PASS** | `triggers=41` |
| 8 | `provenance_isolation` | **PASS** | `realBatches=0, realReceipts=0, realRuns=0` |
| 9 | `allocation_balances_and_variance` | **PASS** | `overAllocatedReceipts=0, overAllocatedBatches=0, badVariance=0` (active allocations) |
| 10 | `audit_and_idempotency` | **PASS** | `auditRows=4375, idempotencyIndexes=7` |
| 11 | `auth_identity_mapping` | **PASS** | `mapped=1630, orphans=0` |
| 12 | `pitr_pre_recovery_marker` | **PASS** | `marker=dr-pitr-pre-9f74cfed, count=1` |
| 13 | `pitr_post_recovery_marker_excluded` | **PASS** | `marker=dr-pitr-post-9f74cfed, count=0` |

---

## 4. Lessons Learned & Remaining Production Backup Items
- **Initial Drill Lesson:** An earlier recovery attempt (`ep-autumn-tree-bi3c0jlo`) pointed to an empty branch (`0` tables, LSN `0/1BC2FE0`) and used a `-pooler` endpoint. Recreating `clearcod-dr-recovery-v2` with explicit parent `clearcod-dr-source`, whole-minute timestamp `2026-12-03 12:36 PM Asia/Dhaka` (`06:36 UTC`), and direct unpooled `sslmode=verify-full` succeeded 100%.
- **Remaining PENDING Production Items:** Independent automated encrypted offsite logical backups (`pg_dump` + WORM storage) and production Neon Launch/Scale PITR retention configuration remain **PENDING** before production launch.
