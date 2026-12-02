# ClearCOD Backup Security Policy (Step 12C.2A)

## 1. Encryption & Storage Controls
- **Encryption in Transit:** All PostgreSQL backup and recovery connections MUST enforce TLS 1.3 with `sslmode=verify-full` (`rejectUnauthorized: true`).
- **Encryption at Rest:** Independent logical backups (`pg_dump --format=custom`) MUST be encrypted client-side with strong authenticated encryption (e.g., `age` or KMS-managed AES-256-GCM envelope encryption) BEFORE leaving the backup runner. Unencrypted SQL dumps MUST never be written to shared storage or Git.
- **Offsite Storage Isolation:** Store encrypted backups in a separate cloud account/bucket (e.g., AWS S3 or Cloudflare R2 in `ap-southeast-1`) with **Object Lock / WORM immutability** enabled so compromised application or Neon credentials cannot delete historical backups.

## 2. Backup Frequency & Retention Policy (Production Target)
- **Neon PITR:** Configure Launch (`7 days`) or Scale (`30 days`) restore window for instant operational recovery.
- **Daily Encrypted Logical Backups:** Automated daily at `02:00 UTC` (08:00 BST), retained for `30 days`.
- **Pre-Migration Snapshots:** Mandatory encrypted backup immediately prior to any production schema migration.
- **Monthly / Annual Compliance Archives:** Retained for `12 months` (monthly) and `7 years` (annual) to satisfy Bangladesh financial ledger audit requirements.

## 3. Access Control & Least Privilege
- Backup jobs MUST use a dedicated read-only backup role or strictly scoped secret-manager credential — never embedded in application runtime (`.env.local` / `clearcod_app`).
- Decryption keys MUST be stored in a separate KMS/secret-manager policy from the backup storage bucket (separation of duties).
- Restore drills MUST execute quarterly on isolated non-production branches using `npm.cmd run dr:verify` and log observed RTO/RPO.
