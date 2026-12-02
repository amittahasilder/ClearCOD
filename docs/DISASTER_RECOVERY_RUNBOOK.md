# ClearCOD Disaster Recovery Runbook (Step 12C.2A)

## 1. Golden Safety Rules
1. **NEVER** overwrite, reset, or delete the production branch in-place without first verifying recovery on an isolated branch.
2. **NEVER** run recovery verification scripts against production (`ep-billowing-glade`) or primary dev (`ep-young-thunder-bi5ywtn5`).
3. **NEVER** export unencrypted SQL dumps to developer laptops or Git repositories.
4. **ALWAYS** rotate credentials after any suspected credential compromise.

---

## 2. Scenario A — Accidental Deletion or Data Corruption
1. **Freeze Writes:** Enable maintenance mode / pause mutation traffic to stop further divergence.
2. **Identify Recovery Timestamp (`T_recover`):** Inspect `public.audit_logs` and structured logs to determine the last known-good UTC timestamp before the incident.
3. **Create Isolated Recovery Branch:** In Neon Console, create a new branch (e.g., `prod-recovery-<YYYYMMDD-HHMM>`) from the affected branch at timestamp `T_recover` (or LSN).
4. **Verify Recovery Integrity:** Run `DR_RECOVERY_DATABASE_URL="..." npm.cmd run dr:verify` against the isolated recovery branch. Confirm all 11 schema, RLS, role, trigger, provenance, allocation balance, audit, and auth-mapping checks return `allChecksPassed: true`.
5. **Cutover / Reconcile:** Either promote/swap application connection strings in the secret manager to the verified recovery branch (keeping the damaged branch intact for forensic investigation) or surgically reconcile affected records under DBA supervision.

---

## 3. Scenario B — Failed Database Migration
1. **Halt Migration Pipeline:** Stop deployment immediately; do NOT run destructive `DROP` commands to "undo" a partial migration.
2. **Inspect `drizzle.__drizzle_migrations`:** Check which forward-only migration succeeded vs failed.
3. **Branch from Pre-Migration Timestamp:** Create an isolated recovery branch from the pre-migration UTC timestamp captured before running `drizzle-kit migrate`.
4. **Verify & Cutover:** Run `npm.cmd run dr:verify`, confirm exact pre-migration hashes and zero financial corruption, then switch traffic and fix the migration forward-only in `dev-migration-test`.

---

## 4. Scenario C — Database or Provider Credential Compromise
1. **Immediate Rotation:** Rotate all affected credentials in parallel:
   - Neon PostgreSQL roles: `clearcod_owner`, `clearcod_app`, `clearcod_auth` (and terminate active idle sessions via `pg_terminate_backend` if needed).
   - `BETTER_AUTH_SECRET` (invalidates active sessions/signed tokens).
   - `UPSTASH_REDIS_REST_TOKEN` and `RESEND_API_KEY`.
2. **Audit Review:** Query immutable `public.audit_logs` for unauthorized financial writes or role escalations during the exposure window.
3. **Restore if Tampered:** If unauthorized financial mutations occurred, follow Scenario A using a timestamp prior to the first unauthorized `audit_logs` entry.
4. **Post-Incident Verification:** Run `npm.cmd run db:check`, `npm.cmd run db:verify-role`, and `GET /api/health/ready` with the rotated credentials.
