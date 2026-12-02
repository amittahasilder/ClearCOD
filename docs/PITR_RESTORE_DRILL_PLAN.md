# ClearCOD Isolated PITR Restore Drill Plan (Step 12C.2A -> Executed in Step 12C.2B)

- **Current Status:** **PLAN & VERIFICATION SCRIPT READY; ACTUAL DRILL PENDING PROJECT-OWNER BRANCH CREATION**
- **Never touch:** Production (`ep-billowing-glade`) or overwrite/reset `dev-migration-test` (`ep-young-thunder-bi5ywtn5`).

---

## 1. Exact Manual Neon Console Steps for Project Owner (Before Step 12C.2B)

1. Sign in to the [Neon Console](https://console.neon.tech/) and open the ClearCOD project.
2. Confirm your current plan's **Restore Window** (Settings -> Storage / History Retention) and **Branch Quota** (Branches tab — ensure at least 2 free branch slots are available).
3. **Create Isolated Drill Source Branch (`clearcod-dr-source`):**
   - Go to **Branches -> Create Branch**.
   - **Branch name:** `clearcod-dr-source`
   - **Parent branch:** `dev-migration-test`
   - **Include data up to:** `Current point in time`
   - Click **Create new branch**.
   - Copy the direct (unpooled) connection string for `clearcod_owner` on `clearcod-dr-source` into a local Git-ignored env var (`DR_SOURCE_DATABASE_URL`) — **never commit it to Git**.
4. **Confirm approval** to begin Step 12C.2B so the drill can commit synthetic markers, record exact UTC `T_recover` + WAL LSN, and then prompt you to create `clearcod-dr-recovery`.

---

## 2. Drill Execution Flow (Step 12C.2B — After Owner Approval)

1. **Pre-Recovery Synthetic Marker:**
   - Commit a synthetic, labeled audit marker (`DR_EXPECTED_PRE_MARKER = "dr-pre-<nonce>"`) on `clearcod-dr-source`.
   - Record exact PostgreSQL UTC timestamp `T_recover = now() AT TIME ZONE 'UTC'` and `pg_current_wal_lsn()`.
2. **Wait Window:** Wait 10 seconds to ensure clear timestamp separation.
3. **Post-Recovery Synthetic Marker:**
   - Commit a second synthetic marker (`DR_FORBIDDEN_POST_MARKER = "dr-post-<nonce>"`) on `clearcod-dr-source`.
4. **Create Isolated Recovery Branch (`clearcod-dr-recovery`) in Neon Console:**
   - Go to **Branches -> Create Branch**.
   - **Branch name:** `clearcod-dr-recovery`
   - **Parent branch:** `clearcod-dr-source`
   - **Include data up to:** `Time` -> paste exact UTC timestamp `T_recover` (or `LSN` -> paste exact recorded LSN).
   - Start a wall-clock timer to measure **actual RTO**.
5. **Run Automated Verification (`npm.cmd run dr:verify`):**
   - Set `DR_RECOVERY_DATABASE_URL`, `DR_EXPECTED_PRE_MARKER`, and `DR_FORBIDDEN_POST_MARKER`.
   - Run `npm.cmd run dr:verify` (`scripts/dr-verify-recovery.ts`).
   - Confirm:
     - `pitr_pre_recovery_marker: true` (pre-recovery marker PRESENT)
     - `pitr_post_recovery_marker_excluded: true` (post-recovery marker ABSENT)
     - All 11 schema, 28 migration hashes, `FORCE RLS`, 54 composite FKs, 13 roles, 52 `SECURITY DEFINER` functions, triggers, provenance, allocation balances, audit logs, and auth identity mapping checks PASS!
6. **Record Actual Measured RTO & RPO** and delete ONLY the temporary drill branches (`clearcod-dr-recovery`, `clearcod-dr-source`) after sign-off — leaving `dev-migration-test` and production 100% untouched.
