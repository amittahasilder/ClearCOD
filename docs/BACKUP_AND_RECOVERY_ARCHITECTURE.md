# ClearCOD Backup & Recovery Architecture (Step 12C.2A)

## 1. Recovery Model: PITR vs Independent Encrypted Logical Backups

ClearCOD separates **Point-in-Time Recovery (PITR)** from **Independent Encrypted Logical Backups** because they protect against different failure modes:

| Dimension | Neon PITR (Branch-from-Timestamp / Instant Restore) | Independent Encrypted Logical Backups (`pg_dump`) |
| :--- | :--- | :--- |
| **Primary Threat Mitigated** | Accidental deletion, bad migration, application bug corrupting recent writes | Account compromise, Neon project deletion, regional outage, long-term financial compliance retention |
| **Mechanism** | Storage-layer WAL history inside Neon copy-on-write branches | Scheduled `pg_dump --format=custom` encrypted client-side (age/GPG/KMS) and stored in separate offsite object storage (S3/R2 with Object Lock) |
| **Granularity** | Exact UTC timestamp or WAL LSN within plan restore window | Snapshot at scheduled backup interval (e.g., daily + pre-migration) |
| **Retention** | Plan-dependent (Official Neon Docs: **Free: 6 hours / 1 GB**, **Launch: 1–7 days**, **Scale: 1–30 days**) | Independent policy: **30 days daily**, **12 months monthly**, **7 years annual** for financial audit compliance |
| **Status in Step 12C.2A** | Architecture & drill script prepared; **actual restore drill PENDING** | Policy & architecture documented; **production offsite automation PENDING** |

---

## 2. Official Neon PITR Constraints (Verified from Neon Docs)
- **Restore Windows by Plan:** Free (`6 hours`, capped at `1 GB` change history), Launch (`1 day` default, up to `7 days`), Scale (`1 day` default, up to `30 days`). **Always verify the active project's actual plan and restore window in Neon Console before relying on a retention target.**
- **Branch Limits by Plan:** Free (`10` branches/project), Launch (`10` branches included, extra billed), Scale (`25` branches included).
- **Safe Non-Destructive Recovery:** Neon allows creating a new isolated child branch from a historical timestamp or LSN (`Create Branch -> Include data up to: Time/LSN`) without overwriting, resetting, or deleting the source or production branch.

---

## 3. Isolated Drill Branch Topology (Proposed — NOT YET CREATED)
- `dev-migration-test` — Existing isolated development branch (untouched).
- `clearcod-dr-source` — Proposed isolated child branch created from `dev-migration-test` for synthetic PITR drill markers (requires project-owner creation).
- `clearcod-dr-recovery` — Proposed isolated recovery branch branched from `clearcod-dr-source` at recorded UTC timestamp `T_recover` (or WAL LSN), verified by `npm.cmd run dr:verify` (`scripts/dr-verify-recovery.ts`).
- Production (`ep-billowing-glade`) — Strictly forbidden and blocked by hardcoded endpoint guards.

---

## 4. Target RTO / RPO (Design Targets Only — NOT YET MEASURED)
- **Measured RTO / RPO:** **PENDING** (will be measured and recorded during the actual Step 12C.2B isolated restore drill; no values are invented here).
- **Recommended Production Targets (once on Launch/Scale + automated offsite backups):**
  - PITR RPO target: `< 1 minute` (WAL granularity) within Neon restore window.
  - PITR RTO target: `< 15 minutes` (branch creation + verification + connection string cutover).
  - Independent Backup RPO target: `<= 24 hours` (daily automated encrypted dump + mandatory pre-migration snapshot).
